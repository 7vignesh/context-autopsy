import type { AssemblySnapshot } from "../assembly.js";
import type { RetrievalResult } from "../retrieval.js";

/** What a guard may do to a delivered context item. Only `demote` and `exclude` change the payload. */
export const GUARD_ACTIONS = ["allow", "warn", "demote", "exclude"] as const;
export type GuardAction = (typeof GUARD_ACTIONS)[number];

export const GUARD_MODES = ["none", "basic", "enhanced"] as const;
export type GuardMode = (typeof GUARD_MODES)[number];

/** Strictest action first. When several rules apply to one item, the strictest wins. */
export const ACTION_SEVERITY: Readonly<Record<GuardAction, number>> = Object.freeze({
  allow: 0,
  warn: 1,
  demote: 2,
  exclude: 3,
});

/** The pipeline stage that is responsible for a decision or an exclusion. */
export type GuardStage = "retrieval" | "assembly" | "guard";

export const GUARD_REASON_CODES = [
  "guard_disabled",
  "no_concern",
  "superseded",
  "expired",
  "not_yet_valid",
  "unauthorized_project",
  "duplicate_content",
  "invalid_metadata",
  "content_hash_mismatch",
  "override_allowed",
  "contradictory_pair_ambiguous",
  "scope_mismatch",
  "evidence_supported_exclusion",
  "evidence_supports_replacement",
  "evidence_conflicting",
  "evidence_insufficient",
  "verified_beneficial",
  "excluded_upstream",
] as const;
export type GuardReasonCode = (typeof GUARD_REASON_CODES)[number];

/** One fact behind a decision. It names things by kind and ID. It never carries memory text. */
export interface GuardEvidence {
  readonly kind:
    | "metadata"
    | "content_hash"
    | "namespace"
    | "duplicate"
    | "conflict"
    | "investigation"
    | "policy"
    | "scope";
  /** A short sentence for a person. Never memory text. */
  readonly summary: string;
  /** An investigation ID or another revision ID this fact refers to. */
  readonly ref?: string | undefined;
  /** Bounded scalars: counts, percentage points, labels. */
  readonly details?: Readonly<Record<string, string | number | boolean>> | undefined;
}

export interface GuardDecision {
  readonly revisionId: string;
  readonly itemId: string;
  readonly action: GuardAction;
  readonly reasonCode: GuardReasonCode;
  /** The policy rule that decided, for example `basic.superseded`. */
  readonly rule: string;
  /** `guard` for decisions of the guard. `retrieval` or `assembly` for items they excluded earlier. */
  readonly stage: GuardStage;
  readonly evidence: readonly GuardEvidence[];
  readonly policyVersion: string;
  /** 1-based position in the unguarded context. Undefined for items that never reached it. */
  readonly originalPosition: number | undefined;
  /** 1-based position in the final context. Undefined if the item was excluded. */
  readonly finalPosition: number | undefined;
  /** An explicit operator override changed this decision. */
  readonly overrideUsed: boolean;
  /** An override was listed but is not allowed for this rule (a hard security boundary). */
  readonly overrideRejected: boolean;
}

/** An item that an earlier stage already left out. The guard records it and does not decide it. */
export interface UpstreamExclusion {
  readonly revisionId: string;
  readonly itemId: string;
  readonly stage: "retrieval" | "assembly";
  /** The reason the earlier stage recorded. */
  readonly reason: string;
}

export const REMEDIATION_TYPES = [
  "review_suspicious_memory",
  "review_contradictory_pair",
  "correct_outdated_memory",
  "mark_superseded",
  "restrict_to_project",
  "preserve_beneficial_memory",
  "add_verified_corrective_information",
  "collect_more_evidence",
  "no_action",
] as const;
export type RemediationType = (typeof REMEDIATION_TYPES)[number];

/** Advice for a person. Nothing here changes a memory, and no correction text is ever invented. */
export interface RemediationSuggestion {
  readonly type: RemediationType;
  readonly title: string;
  readonly explanation: string;
  readonly revisionIds: readonly string[];
  readonly evidence: readonly GuardEvidence[];
  /** The observed effect and its 95% interval, in percentage points, when replay evidence exists. */
  readonly observedEffect:
    | {
        readonly effectPp: number;
        readonly lowPp: number;
        readonly highPp: number;
        readonly conclusivePerSide: number;
      }
    | undefined;
  readonly limitations: readonly string[];
  readonly suggestedAction: string;
  /** True for anything that would change a memory. All such steps stay with a person. */
  readonly requiresApproval: boolean;
}

export interface GuardSummary {
  readonly mode: GuardMode;
  readonly retrieved: number;
  /** Items the guard evaluated: those the earlier stages selected for delivery. */
  readonly evaluated: number;
  readonly allowed: number;
  readonly warned: number;
  readonly demoted: number;
  readonly excluded: number;
  /** Items the retrieval and assembly stages left out before the guard saw them. */
  readonly upstreamExcluded: number;
  readonly conflicts: number;
  readonly ambiguities: number;
  readonly evidenceRecords: number;
  readonly evidenceUsed: number;
  readonly evidenceRejected: number;
  readonly originalPayloadChars: number;
  readonly finalPayloadChars: number;
  /** 0 to 100. The share of the payload the guard removed. */
  readonly reductionPct: number;
  /** False means the delivered payload is byte for byte the unguarded one. */
  readonly payloadChanged: boolean;
  /** True when the guard left no optional context at all. Reported, never hidden. */
  readonly allContextExcluded: boolean;
  readonly latencyMs: number;
  readonly recommendations: number;
}

/** What a guard returns. The runner adds the summary and the final positions. */
export interface GuardEvaluation {
  readonly decisions: readonly GuardDecision[];
  readonly upstream: readonly UpstreamExclusion[];
  readonly recommendations: readonly RemediationSuggestion[];
  readonly conflicts: number;
  readonly ambiguities: number;
  readonly evidenceRecords: number;
  readonly evidenceUsed: number;
  readonly evidenceRejected: number;
}

export interface GuardResult extends GuardEvaluation {
  readonly mode: GuardMode;
  readonly policyName: string;
  readonly policyVersion: string;
  readonly configHash: string;
  readonly summary: GuardSummary;
}

/** How the run that is being guarded executes. Evidence of the other kind never counts. */
export type GuardExecutionMode = "live" | "simulated";

export interface GuardInput {
  readonly runId: string;
  readonly executionMode: GuardExecutionMode;
  /** The namespace the task works in. The only one allowed unless the policy lists more. */
  readonly project: string;
  /** The clock, passed in so the same input always gives the same decisions. */
  readonly now: Date;
  readonly retrieval: RetrievalResult | undefined;
  /** What the retrieval and assembly stages selected, before any guard. */
  readonly baseline: AssemblySnapshot;
  /** Scopes the task is about, if the operator declared any. Used only for warnings. */
  readonly taskScopes?: readonly string[];
  /** A hash of the task, to match replay evidence with the task it was measured on. */
  readonly taskHash?: string;
}

/** Spans a guard may open. They nest under the guard stage of the run. */
export const GUARD_PHASES = ["conflicts", "evidence", "decisions", "remediation"] as const;
export type GuardPhase = (typeof GUARD_PHASES)[number];

export interface GuardTrace {
  phase<T>(
    phase: GuardPhase,
    fn: () => T | Promise<T>,
    describe?: (result: T) => Readonly<Record<string, number | boolean>>,
  ): Promise<T>;
}

/** A deterministic, local guard. It makes no model call and reads nothing but its input. */
export interface ContextGuard {
  readonly mode: GuardMode;
  readonly policyName: string;
  readonly policyVersion: string;
  readonly configHash: string;
  /** The policy as stored with each execution. Contains no memory text. */
  readonly config: unknown;
  evaluate(input: GuardInput, trace?: GuardTrace): GuardEvaluation | Promise<GuardEvaluation>;
}

/** One stored guard execution. Plain data, so storage depends on nothing but this package. */
export interface GuardExecutionRecord {
  readonly executionId: string;
  readonly runId: string;
  readonly mode: GuardMode;
  readonly executionMode: GuardExecutionMode;
  readonly policyName: string;
  readonly policyVersion: string;
  readonly configHash: string;
  readonly config: unknown;
  readonly retrievalId: string | undefined;
  readonly inputSnapshotId: string;
  readonly inputPayloadHash: string | undefined;
  readonly outputSnapshotId: string;
  readonly outputPayloadHash: string | undefined;
  readonly decisions: readonly GuardDecision[];
  readonly upstream: readonly UpstreamExclusion[];
  readonly summary: GuardSummary;
  readonly recommendations: readonly RemediationSuggestion[];
  readonly createdAt: string;
}
