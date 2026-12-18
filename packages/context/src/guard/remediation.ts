import type {
  GuardDecision,
  GuardEvidence,
  GuardReasonCode,
  RemediationSuggestion,
  RemediationType,
} from "./types.js";

const OBSERVATIONAL =
  "Replay evidence is observational. It shows an association under controlled replays, not that an item caused a failure.";
const NO_TEXT =
  "No correction text is suggested. Any new text must come from a person who has verified it.";

interface Mapping {
  readonly type: RemediationType;
  readonly title: (id: string) => string;
  readonly explanation: (d: GuardDecision) => string;
  readonly action: string;
  readonly approval: boolean;
  readonly limitations: readonly string[];
}

const act = (d: GuardDecision): string =>
  d.action === "exclude"
    ? "The guard left it out of this run's context."
    : d.action === "demote"
      ? "The guard moved it to the end of this run's context."
      : d.action === "warn"
        ? "The guard delivered it unchanged and flagged it."
        : "The guard delivered it unchanged.";

const MAPPINGS: Partial<Record<GuardReasonCode, Mapping>> = {
  superseded: {
    type: "correct_outdated_memory",
    title: (id) => `Outdated memory was delivered: ${id}`,
    explanation: (d) =>
      `Its own metadata marks ${d.revisionId} as superseded, but the pipeline delivered it. ${act(d)}`,
    action:
      "Find out why a superseded revision was delivered (the selection policy may include superseded items) and check that its successor is current. Memories are never edited in place: a correction is a new revision made by a person.",
    approval: true,
    limitations: [
      "The guard trusts the supersession metadata. It does not check that the successor is correct.",
    ],
  },
  expired: {
    type: "correct_outdated_memory",
    title: (id) => `Expired memory was delivered: ${id}`,
    explanation: (d) => `The validity window of ${d.revisionId} had ended. ${act(d)}`,
    action:
      "Check whether the memory is still true. If it is, a person can publish a new revision with a new validity window.",
    approval: true,
    limitations: ["Expiry is metadata. A memory can be expired and still correct."],
  },
  not_yet_valid: {
    type: "correct_outdated_memory",
    title: (id) => `Memory is not valid yet: ${id}`,
    explanation: (d) => `The validity window of ${d.revisionId} had not started. ${act(d)}`,
    action: "Check the validity dates of the memory and why it was retrieved before they began.",
    approval: true,
    limitations: ["Validity dates are metadata and can themselves be wrong."],
  },
  unauthorized_project: {
    type: "restrict_to_project",
    title: (id) => `Memory from another namespace was delivered: ${id}`,
    explanation: (d) =>
      `${d.revisionId} belongs to a namespace the task may not read. This is a hard boundary and no override applies. ${act(d)}`,
    action:
      "Find out why retrieval returned another namespace and restrict the retrieval request to the task's namespace.",
    approval: true,
    limitations: ["The namespace is taken from the item's own record."],
  },
  duplicate_content: {
    type: "review_suspicious_memory",
    title: (id) => `Duplicate content: ${id}`,
    explanation: (d) =>
      `${d.revisionId} has exactly the same content as an item delivered earlier. ${act(d)}`,
    action: "Check why two revisions hold identical content. Keeping one is enough.",
    approval: false,
    limitations: ["Only exact duplicates are detected. Near duplicates are not."],
  },
  invalid_metadata: {
    type: "review_suspicious_memory",
    title: (id) => `Inconsistent metadata: ${id}`,
    explanation: (d) =>
      `The metadata of ${d.revisionId} is inconsistent or has no retrieval record. ${act(d)}`,
    action:
      "Inspect the revision record and the retrieval record. Do not rely on this memory until the record is consistent.",
    approval: false,
    limitations: ["The guard cannot tell which field is wrong."],
  },
  content_hash_mismatch: {
    type: "review_suspicious_memory",
    title: (id) => `Content does not match its hash: ${id}`,
    explanation: (d) =>
      `The content of ${d.revisionId} does not match its recorded hash, so it may be corrupted. This cannot be overridden. ${act(d)}`,
    action: "Restore the memory from a trusted source. Do not edit it in place.",
    approval: true,
    limitations: ["A mismatch shows a record is inconsistent, not which side is right."],
  },
  override_allowed: {
    type: "review_suspicious_memory",
    title: (id) => `An override is in force: ${id}`,
    explanation: (d) =>
      `An operator override lets ${d.revisionId} through despite a rule that would have acted. ${act(d)}`,
    action: "Check that the override is still needed and remove it from the policy when it is not.",
    approval: false,
    limitations: ["An override cannot lift a security boundary."],
  },
  scope_mismatch: {
    type: "review_suspicious_memory",
    title: (id) => `Scope does not match the task: ${id}`,
    explanation: (d) => `${d.revisionId} is tagged for a scope the task did not declare. ${act(d)}`,
    action:
      "Check whether the memory applies to this task and fix its scope tags in a new revision if it does not.",
    approval: false,
    limitations: ["Scope comes from tags that a person wrote."],
  },
  evidence_supported_exclusion: {
    type: "mark_superseded",
    title: (id) => `Replay evidence repeatedly favors removing: ${id}`,
    explanation: (d) =>
      `Repeated replay investigations found that removing ${d.revisionId} improved verified outcomes, with intervals that exclude no change. ${act(d)}`,
    action:
      "Review the memory. If you confirm it is obsolete, mark it as superseded with a new revision. The guard has not changed the memory.",
    approval: true,
    limitations: [
      OBSERVATIONAL,
      "The evidence applies to this revision, this project and this task.",
    ],
  },
  evidence_supports_replacement: {
    type: "correct_outdated_memory",
    title: (id) => `Replay evidence favors a corrected version of: ${id}`,
    explanation: (d) =>
      `A replay investigation found that replacing ${d.revisionId} improved verified outcomes. Replacement evidence does not justify deletion, so the guard did not remove it. ${act(d)}`,
    action: `Review the memory and write a corrected revision if the replacement text was verified. ${NO_TEXT}`,
    approval: true,
    limitations: [OBSERVATIONAL, "The replacement that was tested is not stored as text."],
  },
  verified_beneficial: {
    type: "preserve_beneficial_memory",
    title: (id) => `Replay evidence says to keep: ${id}`,
    explanation: (d) =>
      `Replay investigations found that removing ${d.revisionId} made verified outcomes worse, so it is kept even though other signals flagged it. ${act(d)}`,
    action: "Keep the memory. Do not delete or weaken it without new evidence.",
    approval: false,
    limitations: [OBSERVATIONAL],
  },
  evidence_conflicting: {
    type: "collect_more_evidence",
    title: (id) => `Replay evidence conflicts for: ${id}`,
    explanation: (d) =>
      `Replay investigations disagree about ${d.revisionId}, so the guard took no destructive action. ${act(d)}`,
    action: "Run more replays on the same task and settings, then compare the investigations.",
    approval: false,
    limitations: [
      OBSERVATIONAL,
      "Several investigations are compared without further adjustment beyond the guard's own rule.",
    ],
  },
  evidence_insufficient: {
    type: "collect_more_evidence",
    title: (id) => `Not enough replay evidence for: ${id}`,
    explanation: (d) =>
      `There is some evidence about ${d.revisionId}, but it is not enough to act on. ${act(d)}`,
    action:
      "Run a replay investigation that removes this item, with enough fresh runs on each side, and repeat it.",
    approval: false,
    limitations: ["Small samples give wide intervals."],
  },
};

const PAIR_LIMITS = [
  "The rules see two items that cover one topic and name different identifiers. They cannot tell which one is right.",
  "The newer item is not assumed to be correct, and neither is documentation or an older decision.",
];

function effectOf(evidence: readonly GuardEvidence[]): RemediationSuggestion["observedEffect"] {
  for (const e of evidence) {
    const d = e.details;
    if (
      e.kind === "investigation" &&
      d !== undefined &&
      typeof d["effectPp"] === "number" &&
      typeof d["lowPp"] === "number" &&
      typeof d["highPp"] === "number"
    )
      return {
        effectPp: d["effectPp"],
        lowPp: d["lowPp"],
        highPp: d["highPp"],
        conclusivePerSide: typeof d["conclusivePerSide"] === "number" ? d["conclusivePerSide"] : 0,
      };
  }
  return undefined;
}

/**
 * Turns decisions into advice for a person. It is deterministic and advisory: it changes no memory,
 * it invents no correction text, and anything that would change a memory needs a person's approval.
 * Items with nothing to report give no suggestion. If there is nothing at all, it says so.
 */
export function suggestRemediation(
  decisions: readonly GuardDecision[],
  extras: {
    readonly additions?: readonly GuardEvidence[];
    /** Items for which replay evidence exists but does not settle the question. */
    readonly moreEvidence?: readonly {
      readonly revisionIds: readonly string[];
      readonly evidence: readonly GuardEvidence[];
    }[];
  } = {},
): RemediationSuggestion[] {
  const out: RemediationSuggestion[] = [];
  const pairs = new Set<string>();
  for (const d of decisions) {
    if (d.reasonCode === "contradictory_pair_ambiguous") {
      const other = d.evidence.find((e) => e.kind === "conflict")?.ref;
      const key = [d.revisionId, other ?? ""].sort().join("|");
      if (pairs.has(key)) continue;
      pairs.add(key);
      const ids = other === undefined ? [d.revisionId] : [d.revisionId, other].sort();
      out.push({
        type: "review_contradictory_pair",
        title: `Contradictory memories: ${ids.join(" and ")}`,
        explanation: `${ids.join(" and ")} cover the same topic and name different identifiers. The evidence does not say which is right, so the guard delivered both and flagged them.`,
        revisionIds: ids,
        evidence: d.evidence,
        observedEffect: undefined,
        limitations: PAIR_LIMITS,
        suggestedAction:
          "Decide which statement is correct, then supersede or correct the other with a new revision. A replay that removes each in turn can help.",
        requiresApproval: true,
      });
      continue;
    }
    const mapping = MAPPINGS[d.reasonCode];
    if (mapping === undefined) continue;
    out.push({
      type: mapping.type,
      title: mapping.title(d.revisionId),
      explanation: mapping.explanation(d),
      revisionIds: [d.revisionId],
      evidence: d.evidence,
      observedEffect: effectOf(d.evidence),
      limitations: mapping.limitations,
      suggestedAction: mapping.action,
      requiresApproval: mapping.approval,
    });
  }
  for (const e of extras.additions ?? []) {
    out.push({
      type: "add_verified_corrective_information",
      title: "Replay evidence favors adding corrective context",
      explanation:
        "A replay investigation found that adding an operator-supplied item improved verified outcomes. The guard cannot add context and does not know its text.",
      revisionIds: [],
      evidence: [e],
      observedEffect: effectOf([e]),
      limitations: [OBSERVATIONAL, NO_TEXT],
      suggestedAction:
        "If the added information is independently verified, publish it as a memory yourself.",
      requiresApproval: true,
    });
  }
  for (const m of extras.moreEvidence ?? []) {
    out.push({
      type: "collect_more_evidence",
      title: `More replay evidence is needed for: ${m.revisionIds.join(", ")}`,
      explanation:
        "Some replay evidence exists, but it is too small, too narrow or too mixed to act on, so the guard took no destructive action.",
      revisionIds: m.revisionIds,
      evidence: m.evidence,
      observedEffect: effectOf(m.evidence),
      limitations: [
        "Small samples give wide intervals, and a single investigation can be wrong by chance.",
      ],
      suggestedAction:
        "Repeat a replay investigation that removes each candidate in turn, with more fresh runs on every condition, on the same task and settings.",
      requiresApproval: false,
    });
  }
  if (out.length === 0)
    out.push({
      type: "no_action",
      title: "Nothing to act on",
      explanation: "No rule found a concern in the delivered context.",
      revisionIds: [],
      evidence: [],
      observedEffect: undefined,
      limitations: ["Absence of a finding is not proof that the context is correct."],
      suggestedAction: "No action needed.",
      requiresApproval: false,
    });
  return out;
}
