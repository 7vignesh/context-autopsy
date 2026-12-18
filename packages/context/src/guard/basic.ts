import { sha256Hex } from "../revision.js";
import type { ContextItemRevision } from "../schema.js";
import { POLICY_NAMES, policyConfigHash } from "./policy.js";
import type { GuardPolicy } from "./policy.js";
import { suggestRemediation } from "./remediation.js";
import { ACTION_SEVERITY } from "./types.js";
import type {
  ContextGuard,
  GuardAction,
  GuardDecision,
  GuardEvaluation,
  GuardEvidence,
  GuardInput,
  GuardReasonCode,
  UpstreamExclusion,
} from "./types.js";

interface Trigger {
  readonly rule: string;
  readonly reason: GuardReasonCode;
  readonly action: GuardAction;
  /** A security or integrity boundary. An override can never lift it. */
  readonly hard: boolean;
  readonly evidence: GuardEvidence;
}

/** When several rules fire on one item, this order picks the one that is reported. */
const PRIORITY: readonly GuardReasonCode[] = [
  "unauthorized_project",
  "content_hash_mismatch",
  "invalid_metadata",
  "superseded",
  "expired",
  "not_yet_valid",
  "duplicate_content",
];

/** Items an earlier stage already left out. Duplicates are removed by retrieval, the rest by assembly. */
export function upstreamExclusions(input: GuardInput): UpstreamExclusion[] {
  return input.baseline.excluded.map((e) => ({
    revisionId: e.revisionId,
    itemId: e.itemId,
    stage: e.reason === "duplicate" ? "retrieval" : "assembly",
    reason: e.reason,
  }));
}

function inconsistencies(rev: ContextItemRevision, entryItemId: string): string[] {
  const problems: string[] = [];
  if (rev.revisionId !== `${rev.itemId}@${rev.revisionNumber}`)
    problems.push("revision_id_mismatch");
  if (entryItemId !== rev.itemId) problems.push("item_id_mismatch");
  if (rev.supersededBy === rev.itemId) problems.push("superseded_by_itself");
  if (rev.validFrom !== undefined && rev.validUntil !== undefined && rev.validFrom > rev.validUntil)
    problems.push("validity_window_reversed");
  return problems;
}

/**
 * The inexpensive, metadata-only rules. They look only at the items that the retrieval and
 * assembly stages selected for delivery, and never at anything they already excluded. Age alone
 * never excludes anything. Items outside the task's namespace, and items whose content does not
 * match its hash, are excluded and cannot be overridden.
 */
export function evaluateBasicRules(
  input: GuardInput,
  policy: GuardPolicy,
): { decisions: GuardDecision[]; upstream: UpstreamExclusion[] } {
  const nowIso = input.now.toISOString();
  const revisions = new Map<string, ContextItemRevision>();
  for (const c of input.retrieval?.candidates ?? [])
    revisions.set(c.revision.revisionId, c.revision);
  const allowedProjects = new Set([input.project, ...policy.basic.additionalAllowedProjects]);
  const overrides = new Set(policy.basic.allowRevisions);
  const firstWithHash = new Map<string, string>();
  const decisions: GuardDecision[] = [];

  for (const entry of input.baseline.included) {
    const rev = revisions.get(entry.revisionId);
    const triggers: Trigger[] = [];
    const add = (t: Trigger): void => void triggers.push(t);

    if (rev === undefined) {
      add({
        rule: "basic.invalidMetadata",
        reason: "invalid_metadata",
        action: policy.basic.invalidMetadata,
        hard: false,
        evidence: {
          kind: "metadata",
          summary: "A delivered item has no retrieval record to check it against.",
        },
      });
    } else {
      if (!allowedProjects.has(rev.project))
        add({
          rule: "basic.project",
          reason: "unauthorized_project",
          action: "exclude",
          hard: true,
          evidence: {
            kind: "namespace",
            summary: "The item belongs to a namespace the task is not allowed to read.",
            details: { itemProject: rev.project, taskProject: input.project },
          },
        });
      if (sha256Hex(rev.content) !== rev.contentHash || rev.contentHash !== entry.contentHash)
        add({
          rule: "basic.contentHash",
          reason: "content_hash_mismatch",
          action: "exclude",
          hard: true,
          evidence: {
            kind: "content_hash",
            summary: "The item's content does not match its recorded hash.",
          },
        });
      const problems = inconsistencies(rev, entry.itemId);
      if (problems.length > 0)
        add({
          rule: "basic.invalidMetadata",
          reason: "invalid_metadata",
          action: policy.basic.invalidMetadata,
          hard: false,
          evidence: {
            kind: "metadata",
            summary: "The item's metadata is inconsistent.",
            details: { problems: problems.join(" ") },
          },
        });
      if (rev.supersededBy !== undefined)
        add({
          rule: "basic.superseded",
          reason: "superseded",
          action: policy.basic.superseded,
          hard: false,
          evidence: {
            kind: "metadata",
            summary: "The item is explicitly marked as superseded.",
            ref: rev.supersededBy,
          },
        });
      if (rev.validUntil !== undefined && rev.validUntil < nowIso)
        add({
          rule: "basic.expired",
          reason: "expired",
          action: policy.basic.expired,
          hard: false,
          evidence: {
            kind: "metadata",
            summary: "The item's validity window had ended.",
            details: { validUntil: rev.validUntil },
          },
        });
      if (rev.validFrom !== undefined && rev.validFrom > nowIso)
        add({
          rule: "basic.notYetValid",
          reason: "not_yet_valid",
          action: policy.basic.notYetValid,
          hard: false,
          evidence: {
            kind: "metadata",
            summary: "The item's validity window had not started.",
            details: { validFrom: rev.validFrom },
          },
        });
    }
    const earlier = firstWithHash.get(entry.contentHash);
    if (earlier === undefined) firstWithHash.set(entry.contentHash, entry.revisionId);
    else
      add({
        rule: "basic.duplicate",
        reason: "duplicate_content",
        action: policy.basic.duplicate,
        hard: false,
        evidence: {
          kind: "duplicate",
          summary: "An earlier delivered item has exactly the same content.",
          ref: earlier,
        },
      });

    let action: GuardAction = "allow";
    let reason: GuardReasonCode = "no_concern";
    let rule = "basic.none";
    let overrideUsed = false;
    let overrideRejected = false;
    const evidence = triggers.map((t) => t.evidence);
    if (triggers.length > 0) {
      const strictest = Math.max(...triggers.map((t) => ACTION_SEVERITY[t.action]));
      const chosen =
        [...triggers]
          .filter((t) => ACTION_SEVERITY[t.action] === strictest)
          .sort((a, b) => PRIORITY.indexOf(a.reason) - PRIORITY.indexOf(b.reason))[0] ??
        triggers[0];
      action = chosen?.action ?? "warn";
      reason = chosen?.reason ?? "invalid_metadata";
      rule = chosen?.rule ?? "basic.invalidMetadata";
      if (overrides.has(entry.revisionId)) {
        if (triggers.some((t) => t.hard)) overrideRejected = true;
        else {
          action = "allow";
          reason = "override_allowed";
          rule = "basic.override";
          overrideUsed = true;
          evidence.push({
            kind: "policy",
            summary: "An explicit operator override allows this revision despite the rules above.",
          });
        }
      }
    }
    decisions.push({
      revisionId: entry.revisionId,
      itemId: entry.itemId,
      action,
      reasonCode: reason,
      rule,
      stage: "guard",
      evidence,
      policyVersion: policy.version,
      originalPosition: entry.position,
      finalPosition: undefined,
      overrideUsed,
      overrideRejected,
    });
  }
  return { decisions, upstream: upstreamExclusions(input) };
}

function identity(
  policy: GuardPolicy,
): Pick<ContextGuard, "mode" | "policyName" | "policyVersion" | "configHash" | "config"> {
  return {
    mode: policy.mode,
    policyName: POLICY_NAMES[policy.mode],
    policyVersion: policy.version,
    configHash: policyConfigHash(policy),
    config: policy,
  };
}

const EMPTY = {
  conflicts: 0,
  ambiguities: 0,
  evidenceRecords: 0,
  evidenceUsed: 0,
  evidenceRejected: 0,
};

/** The unchanged baseline. It records every delivered item as allowed and changes nothing. */
export function createNoGuard(policy: GuardPolicy): ContextGuard {
  if (policy.mode !== "none") throw new Error("NoGuard needs a policy in mode none");
  return {
    ...identity(policy),
    evaluate(input): GuardEvaluation {
      return {
        decisions: input.baseline.included.map((entry) => ({
          revisionId: entry.revisionId,
          itemId: entry.itemId,
          action: "allow" as const,
          reasonCode: "guard_disabled" as const,
          rule: "none",
          stage: "guard" as const,
          evidence: [],
          policyVersion: policy.version,
          originalPosition: entry.position,
          finalPosition: undefined,
          overrideUsed: false,
          overrideRejected: false,
        })),
        upstream: upstreamExclusions(input),
        recommendations: [],
        ...EMPTY,
      };
    },
  };
}

/** Deterministic, metadata-only protection. It makes no model call and reads only its input. */
export function createBasicGuard(policy: GuardPolicy): ContextGuard {
  if (policy.mode !== "basic") throw new Error("BasicGuard needs a policy in mode basic");
  return {
    ...identity(policy),
    async evaluate(input, trace): Promise<GuardEvaluation> {
      const run = async <T>(phase: "decisions" | "remediation", fn: () => T): Promise<T> =>
        trace === undefined ? fn() : trace.phase(phase, fn);
      const { decisions, upstream } = await run("decisions", () =>
        evaluateBasicRules(input, policy),
      );
      const recommendations = await run("remediation", () => suggestRemediation(decisions));
      return { decisions, upstream, recommendations, ...EMPTY };
    },
  };
}
