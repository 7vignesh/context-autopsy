import {
  ACTION_SEVERITY,
  POLICY_NAMES,
  evaluateBasicRules,
  policyConfigHash,
  suggestRemediation,
  upstreamExclusions,
} from "@context-autopsy/context";
import type {
  ContextGuard,
  ContextItemRevision,
  GuardAction,
  GuardDecision,
  GuardEvaluation,
  GuardEvidence,
  GuardInput,
  GuardPolicy,
  GuardReasonCode,
  GuardTrace,
} from "@context-autopsy/context";
import { detectConflicts } from "../replay/suspicion.js";
import type { ConflictPair } from "../replay/suspicion.js";
import { adjustedEffect } from "./evidence.js";
import type { AdjustedEffect, InterventionEvidence } from "./evidence.js";

type Rejection =
  | "report_integrity"
  | "investigation_incomplete"
  | "not_comparable"
  | "baseline_fidelity"
  | "matched_settings"
  | "diagnostic_source"
  | "evidence_mode"
  | "project_scope"
  | "task_scope"
  | "revision_changed";

const REJECTION_TEXT: Record<Rejection, string> = {
  report_integrity: "its stored report could not be rebuilt from its rows",
  investigation_incomplete: "the investigation did not finish",
  not_comparable: "the investigation was not comparable with its source run",
  baseline_fidelity: "baseline fidelity was not confirmed",
  matched_settings: "matched settings were not confirmed",
  diagnostic_source: "its source run was not an established failure",
  evidence_mode: "it is not the same kind of evidence as this run (simulated, live or mixed)",
  project_scope: "it was measured in another project",
  task_scope: "it was measured on another task",
  revision_changed: "the revision has changed since it was measured",
};

type Verdict = "improvement" | "harmful" | "inconclusive" | "conflicting" | "insufficient_sample";
interface Judged {
  readonly e: InterventionEvidence;
  readonly effect: AdjustedEffect | undefined;
  readonly verdict: Verdict;
  /** The investigation measured exactly this task. Evidence from another task can only warn. */
  readonly taskMatch: boolean;
}
interface RevisionEvidence {
  readonly removal: Judged[];
  readonly replacement: Judged[];
  readonly rejected: { e: InterventionEvidence; reason: Rejection }[];
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

function evidenceFact(j: Judged, summary: string): GuardEvidence {
  return {
    kind: "investigation",
    summary,
    ref: j.e.investigationId,
    details: {
      interventionType: j.e.interventionType,
      evidenceKind: j.e.evidenceKind,
      comparisons: j.effect?.comparisons ?? 0,
      ...(j.effect === undefined
        ? {}
        : {
            effectPp: round1(j.effect.effectPp),
            lowPp: round1(j.effect.lowPp),
            highPp: round1(j.effect.highPp),
            conclusivePerSide: j.effect.conclusivePerSide,
          }),
    },
  };
}

/**
 * Whether a stored result may be used for this run and this revision at all. A result that fails is
 * set aside and said so. It never counts for or against an item.
 */
function gate(
  e: InterventionEvidence,
  input: GuardInput,
  policy: GuardPolicy,
  revision: ContextItemRevision | undefined,
): Rejection | undefined {
  if (e.integrity !== "verified") return "report_integrity";
  if (e.state !== "completed") return "investigation_incomplete";
  if (!e.comparable) return "not_comparable";
  if (e.baselineFidelity !== "passed") return "baseline_fidelity";
  if (e.matchedSettings !== "passed") return "matched_settings";
  if (e.diagnostic) return "diagnostic_source";
  // Simulated evidence never protects a live run, and live evidence never stands in for a simulated one.
  if (e.evidenceKind !== input.executionMode) return "evidence_mode";
  if (e.project === undefined || e.project !== input.project) return "project_scope";
  if (policy.enhanced.evidence.scope === "task" && e.taskHash !== input.taskHash)
    return "task_scope";
  if (
    revision !== undefined &&
    (e.targetContentHash === undefined || e.targetContentHash !== revision.contentHash)
  )
    return "revision_changed";
  return undefined;
}

function judge(e: InterventionEvidence, policy: GuardPolicy, input: GuardInput): Judged {
  const rules = policy.enhanced.evidence;
  const effect = adjustedEffect(e, rules.familyConfidence);
  const taskMatch = e.taskHash === input.taskHash;
  const make = (verdict: Verdict): Judged => ({ e, effect, verdict, taskMatch });
  if (effect === undefined || effect.conclusivePerSide < rules.minConclusivePerSide)
    return make("insufficient_sample");
  if (e.reportedEvidence === "conflicting_evidence") return make("conflicting");
  if (effect.lowPp > 0 && effect.effectPp >= rules.minEffectPp) return make("improvement");
  if (effect.highPp < 0 && effect.effectPp <= -rules.minEffectPp) return make("harmful");
  return make("inconclusive");
}
function collect(
  revision: ContextItemRevision,
  evidence: readonly InterventionEvidence[],
  input: GuardInput,
  policy: GuardPolicy,
): { found: RevisionEvidence } {
  const found: RevisionEvidence = { removal: [], replacement: [], rejected: [] };
  for (const e of evidence) {
    if (e.interventionType === "add" || e.targetRevisionId !== revision.revisionId) continue;
    const reason = gate(e, input, policy, revision);
    if (reason !== undefined) {
      found.rejected.push({ e, reason });
      continue;
    }
    (e.interventionType === "remove" ? found.removal : found.replacement).push(
      judge(e, policy, input),
    );
  }
  return { found };
}

/**
 * Collapses results that are not independent. Results from one investigation, and simulated
 * investigations that repeat one deterministic experiment (same source, seed, settings and target),
 * count once. If they disagree the one result is `conflicting`, so duplicates never add strength
 * and never hide a contradiction.
 */
function independentUnits(list: readonly Judged[]): Judged[] {
  const parent = list.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r] as number;
    return r;
  };
  const seen = new Map<string, number>();
  list.forEach((j, i) => {
    for (const key of [
      `i:${j.e.investigationId}`,
      ...(j.e.experimentKey === undefined ? [] : [`k:${j.e.experimentKey}`]),
    ]) {
      const at = seen.get(key);
      if (at === undefined) seen.set(key, i);
      else parent[find(i)] = find(at);
    }
  });
  const groups = new Map<number, Judged[]>();
  list.forEach((j, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), j]));
  return [...groups.values()].map((g) => {
    const first = g[0] as Judged;
    if (g.every((x) => x.verdict === first.verdict)) return first;
    return { ...first, verdict: "conflicting" as const };
  });
}

const countOf = (list: readonly Judged[], v: Verdict): number =>
  list.filter((j) => j.verdict === v).length;

interface Proposal {
  readonly action: GuardAction;
  readonly reason: GuardReasonCode;
  readonly rule: string;
  readonly evidence: GuardEvidence[];
}

/** What replay evidence alone says about one revision, intervention by intervention. */
function propose(found: RevisionEvidence, policy: GuardPolicy): Proposal | undefined {
  const rules = policy.enhanced.evidence;
  const evidence: GuardEvidence[] = [];
  const removal = independentUnits(found.removal);
  const replacement = independentUnits(found.replacement);
  const improved = countOf(removal, "improvement");
  // Evidence from another task can raise a warning. It can never count toward removing an item.
  const improvedHere = removal.filter((j) => j.verdict === "improvement" && j.taskMatch).length;
  const harmful = countOf(removal, "harmful");
  const conflicting = countOf(removal, "conflicting");
  const against = harmful + conflicting + countOf(removal, "inconclusive");
  for (const j of removal.filter((x) => x.verdict !== "insufficient_sample"))
    evidence.push(
      evidenceFact(
        j,
        j.verdict === "improvement"
          ? "Removing this item improved verified outcomes in a replay investigation."
          : j.verdict === "harmful"
            ? "Removing this item made verified outcomes worse in a replay investigation."
            : j.verdict === "conflicting"
              ? "A replay investigation found conflicting operational and semantic effects of removing this item."
              : "A replay investigation found no clear effect of removing this item.",
      ),
    );
  if (harmful > 0 && (improved > 0 || conflicting > 0))
    return {
      action: "warn",
      reason: "evidence_conflicting",
      rule: "enhanced.evidence.conflict",
      evidence,
    };
  if (harmful > 0)
    return {
      action: "allow",
      reason: "verified_beneficial",
      rule: "enhanced.evidence.beneficial",
      evidence,
    };
  if (
    improvedHere >= rules.minSupportingInvestigations &&
    against <= rules.maxContradictingInvestigations
  )
    return {
      action: rules.action,
      reason: "evidence_supported_exclusion",
      rule: "enhanced.evidence.exclusion",
      evidence,
    };
  if (improved > 0 && against > rules.maxContradictingInvestigations)
    return {
      action: "warn",
      reason: "evidence_conflicting",
      rule: "enhanced.evidence.conflict",
      evidence,
    };
  if (improved > 0 || conflicting > 0)
    return {
      action: "warn",
      reason: "evidence_insufficient",
      rule: "enhanced.evidence.insufficient",
      evidence,
    };
  const replaced = replacement.filter((j) => j.verdict === "improvement");
  if (replaced.length > 0) {
    for (const j of replaced)
      evidence.push(
        evidenceFact(
          j,
          "Replacing this item improved verified outcomes. Replacement evidence does not justify deleting it.",
        ),
      );
    return {
      action: "warn",
      reason: "evidence_supports_replacement",
      rule: "enhanced.evidence.replacement",
      evidence,
    };
  }
  return undefined;
}

/**
 * Basic rules plus evidence-aware protection. It is deterministic and local, makes no model call,
 * and never uses a benchmark label, a scenario name or a planted-fault ID: its inputs are the
 * delivered text, item metadata and stored replay results.
 *
 * Suspicion alone never removes anything. Two contradictory items with no decisive evidence are
 * both delivered and flagged. An item is excluded for evidence only when repeated, comparable,
 * verified and same-kind replay investigations agree, with intervals corrected for the number of
 * comparisons. Evidence for replacing an item is never used to delete it.
 */
export function createEnhancedGuard(
  policy: GuardPolicy,
  evidence: readonly InterventionEvidence[],
): ContextGuard {
  if (policy.mode !== "enhanced") throw new Error("EnhancedGuard needs a policy in mode enhanced");
  return {
    mode: "enhanced",
    policyName: POLICY_NAMES.enhanced,
    policyVersion: policy.version,
    configHash: policyConfigHash(policy),
    config: policy,
    async evaluate(input: GuardInput, trace?: GuardTrace): Promise<GuardEvaluation> {
      const phase = async <T>(
        name: "conflicts" | "evidence" | "decisions" | "remediation",
        fn: () => T,
        describe?: (r: T) => Readonly<Record<string, number | boolean>>,
      ): Promise<T> => (trace === undefined ? fn() : trace.phase(name, fn, describe));

      const basic = evaluateBasicRules(input, policy);
      const revisions = new Map<string, ContextItemRevision>();
      for (const c of input.retrieval?.candidates ?? [])
        revisions.set(c.revision.revisionId, c.revision);
      const stillDelivered = basic.decisions.filter((d) => d.action !== "exclude");

      const pairs: ConflictPair[] = await phase(
        "conflicts",
        () =>
          detectConflicts(
            stillDelivered.flatMap((d) => {
              const r = revisions.get(d.revisionId);
              return r === undefined ? [] : [{ revisionId: r.revisionId, content: r.content }];
            }),
          ),
        (r) => ({ conflicts: r.length }),
      );

      const looked = await phase(
        "evidence",
        () => {
          const perRevision = new Map<
            string,
            { found: RevisionEvidence; proposal: Proposal | undefined }
          >();
          let used = 0;
          let rejected = 0;
          let records = 0;
          for (const d of stillDelivered) {
            const r = revisions.get(d.revisionId);
            if (r === undefined) continue;
            const { found } = collect(r, evidence, input, policy);
            const proposal = propose(found, policy);
            records += found.removal.length + found.replacement.length + found.rejected.length;
            used += found.removal.length + found.replacement.length;
            rejected += found.rejected.length;
            perRevision.set(d.revisionId, { found, proposal });
          }
          const additions: GuardEvidence[] = [];
          for (const e of evidence.filter((x) => x.interventionType === "add")) {
            records += 1;
            const reason = gate(e, input, policy, undefined);
            if (reason !== undefined) {
              rejected += 1;
              continue;
            }
            const j = judge(e, policy, input);
            used += 1;
            if (j.verdict === "improvement")
              additions.push(
                evidenceFact(
                  j,
                  "Adding an operator-supplied item improved verified outcomes in a replay investigation.",
                ),
              );
          }
          return { perRevision, used, rejected, records, additions };
        },
        (r) => ({ evidenceRecords: r.records }),
      );

      const result = await phase(
        "decisions",
        () => {
          const next = new Map<string, GuardDecision>(
            basic.decisions.map((d) => [d.revisionId, d]),
          );
          const evidenceExcluded = new Set<string>();
          const beneficial = new Set<string>();
          const get = (id: string): GuardDecision => next.get(id) as GuardDecision;

          // 1. What replay evidence says about each item, one kind of intervention at a time.
          for (const [id, { found, proposal }] of looked.perRevision) {
            const current = get(id);
            const notes: GuardEvidence[] = found.rejected.map(({ e, reason }) => ({
              kind: "policy",
              summary: `Replay evidence was not used: ${REJECTION_TEXT[reason]}.`,
              ref: e.investigationId,
              details: { reason, interventionType: e.interventionType },
            }));
            if (proposal === undefined) {
              if (notes.length > 0)
                next.set(id, { ...current, evidence: [...current.evidence, ...notes] });
              continue;
            }
            const evidenceList = [...current.evidence, ...proposal.evidence, ...notes];
            if (proposal.reason === "verified_beneficial") {
              // Protection: the item stays, and nothing based on suspicion alone may remove it.
              beneficial.add(id);
              const plain = current.action === "allow" && current.reasonCode === "no_concern";
              next.set(id, {
                ...current,
                reasonCode: plain ? "verified_beneficial" : current.reasonCode,
                rule: plain ? proposal.rule : current.rule,
                evidence: evidenceList,
              });
              continue;
            }
            const stronger = ACTION_SEVERITY[proposal.action] > ACTION_SEVERITY[current.action];
            next.set(id, {
              ...current,
              action: stronger ? proposal.action : current.action,
              reasonCode: stronger ? proposal.reason : current.reasonCode,
              rule: stronger ? proposal.rule : current.rule,
              evidence: evidenceList,
            });
            if (stronger && proposal.reason === "evidence_supported_exclusion")
              evidenceExcluded.add(id);
          }

          // 2. Contradictory pairs. Evidence settles a pair only when it points at exactly one side.
          const flag = (id: string, summary: string, other: string): void => {
            const cur = get(id);
            const keeps = beneficial.has(id) || cur.overrideUsed || cur.action !== "allow";
            next.set(id, {
              ...cur,
              action: keeps ? cur.action : "warn",
              reasonCode: keeps ? cur.reasonCode : "contradictory_pair_ambiguous",
              rule: keeps ? cur.rule : "enhanced.contradiction",
              evidence: [...cur.evidence, { kind: "conflict", summary, ref: other }],
            });
          };
          const reverted = new Set<string>();
          for (const pair of pairs) {
            if (!(evidenceExcluded.has(pair.a) && evidenceExcluded.has(pair.b))) continue;
            // Equally strong evidence against both sides: keep both and call it ambiguous.
            for (const [id, other] of [
              [pair.a, pair.b],
              [pair.b, pair.a],
            ] as const) {
              const cur = get(id);
              next.set(id, {
                ...cur,
                action: "warn",
                reasonCode: "contradictory_pair_ambiguous",
                rule: "enhanced.contradiction",
                evidence: [
                  ...cur.evidence,
                  {
                    kind: "conflict",
                    summary:
                      "Replay evidence is equally strong against both items of this contradictory pair.",
                    ref: other,
                  },
                ],
              });
              reverted.add(id);
            }
          }
          for (const id of reverted) evidenceExcluded.delete(id);
          let ambiguities = 0;
          for (const pair of pairs) {
            const aOut = evidenceExcluded.has(pair.a);
            const bOut = evidenceExcluded.has(pair.b);
            if (aOut !== bOut) {
              const kept = aOut ? pair.b : pair.a;
              flagResolved(kept, aOut ? pair.a : pair.b);
              continue;
            }
            ambiguities += 1;
            if (!reverted.has(pair.a))
              flag(
                pair.a,
                "Covers the same topic as another delivered item but names different identifiers. No replay evidence settles it.",
                pair.b,
              );
            if (!reverted.has(pair.b))
              flag(
                pair.b,
                "Covers the same topic as another delivered item but names different identifiers. No replay evidence settles it.",
                pair.a,
              );
          }
          function flagResolved(kept: string, removed: string): void {
            const cur = get(kept);
            next.set(kept, {
              ...cur,
              evidence: [
                ...cur.evidence,
                {
                  kind: "conflict",
                  summary:
                    "Contradicts another delivered item, which replay evidence settled against.",
                  ref: removed,
                },
              ],
            });
          }

          // 3. Scope tags, as a warning only.
          if (input.taskScopes !== undefined) {
            for (const [id, cur] of next) {
              const tags = (revisions.get(id)?.tags ?? []).filter((t) => t.startsWith("scope-"));
              if (tags.length === 0 || cur.action !== "allow") continue;
              if (tags.some((t) => input.taskScopes?.includes(t.slice("scope-".length)))) continue;
              next.set(id, {
                ...cur,
                action: "warn",
                reasonCode: "scope_mismatch",
                rule: "enhanced.scope",
                evidence: [
                  ...cur.evidence,
                  {
                    kind: "scope",
                    summary: "The item is tagged for a scope the task did not declare.",
                    details: { tags: tags.join(" ") },
                  },
                ],
              });
            }
          }
          return { decisions: basic.decisions.map((d) => get(d.revisionId)), ambiguities };
        },
        (r) => ({ ambiguities: r.ambiguities }),
      );
      const recommendations = await phase(
        "remediation",
        () => {
          const insufficient = [...looked.perRevision.entries()]
            .filter(([id, v]) => {
              const d = result.decisions.find((x) => x.revisionId === id);
              return (
                v.found.removal.some(
                  (j) => j.verdict === "insufficient_sample" || j.verdict === "inconclusive",
                ) &&
                d !== undefined &&
                d.action !== "exclude" &&
                (d.reasonCode === "contradictory_pair_ambiguous" ||
                  d.reasonCode === "evidence_insufficient")
              );
            })
            .map(([id, v]) => ({
              revisionIds: [id],
              evidence: v.found.removal.map((j) =>
                evidenceFact(
                  j,
                  "A replay investigation of removing this item did not settle the question.",
                ),
              ),
            }));
          return suggestRemediation(result.decisions, {
            additions: looked.additions,
            moreEvidence: insufficient,
          });
        },
        (r) => ({ recommendations: r.length }),
      );

      return {
        decisions: result.decisions,
        upstream: upstreamExclusions(input),
        recommendations,
        conflicts: pairs.length,
        ambiguities: result.ambiguities,
        evidenceRecords: looked.records,
        evidenceUsed: looked.used,
        evidenceRejected: looked.rejected,
      };
    },
  };
}
