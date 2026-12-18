import type { InvestigationSummary } from "@context-autopsy/dashboard-schema";

export type Tone = "neutral" | "fail" | "warn" | "ok" | "accent";

export const FAMILY_LABEL: Record<InvestigationSummary["family"], string> = {
  stale: "Stale context",
  contradictory: "Contradictory context",
  cross_project: "Cross-project",
  clean_control: "Clean control",
  unknown: "Unclassified",
};

export const VERDICT_LABEL: Record<InvestigationSummary["sourceVerdict"], string> = {
  FAIL: "Verified failure",
  PASS: "Verified pass",
  INCONCLUSIVE: "Inconclusive",
};

export const VERDICT_TONE: Record<InvestigationSummary["sourceVerdict"], Tone> = {
  FAIL: "fail",
  PASS: "ok",
  INCONCLUSIVE: "warn",
};

export const MODE_LABEL: Record<InvestigationSummary["evidenceMode"], string> = {
  simulated: "Simulated",
  live: "Live",
  mixed: "Mixed",
};

export const STATE_LABEL: Record<InvestigationSummary["state"], string> = {
  completed: "Completed",
  partial: "Partial",
  cancelled: "Interrupted",
  abandoned: "Abandoned",
  running: "Running",
};

/** Words for the attribution report's conclusion. They describe an observed effect, never a cause. */
export const EVIDENCE_LABEL: Record<string, { text: string; tone: Tone }> = {
  improvement_supported: { text: "Improvement observed", tone: "ok" },
  regression_supported: { text: "Regression observed", tone: "fail" },
  conflicting_evidence: { text: "Conflicting evidence", tone: "warn" },
  no_supported_effect: { text: "No supported effect", tone: "neutral" },
  insufficient_evidence: { text: "Insufficient evidence", tone: "warn" },
  improvement_uncertain: { text: "Improvement, uncertain", tone: "warn" },
  regression_uncertain: { text: "Regression, uncertain", tone: "warn" },
  no_difference_observed: { text: "No difference observed", tone: "neutral" },
  operational_effect_only: { text: "Operational effect only", tone: "warn" },
};

export function evidenceLabel(cls: string | null): { text: string; tone: Tone } {
  if (cls === null) return { text: "No report", tone: "neutral" };
  return EVIDENCE_LABEL[cls] ?? { text: cls.replaceAll("_", " "), tone: "neutral" };
}

export const CONDITION_LABEL: Record<string, string> = {
  baseline: "Original baseline",
  remove: "Remove",
  replace: "Replace",
  add: "Add",
};

export const ACTION_LABEL: Record<string, string> = {
  allow: "Allowed",
  warn: "Warned",
  demote: "Demoted",
  exclude: "Excluded",
};

export const ACTION_TONE: Record<string, Tone> = {
  allow: "neutral",
  warn: "warn",
  demote: "warn",
  exclude: "fail",
};

export const GUARD_MODE_LABEL: Record<string, string> = {
  none: "NoGuard",
  basic: "BasicGuard",
  enhanced: "EnhancedGuard",
};

export const STAGE_LABEL: Record<string, string> = {
  retrieval: "Retrieval",
  assembly: "Assembly",
  model_request: "Model request",
  tool: "Tool",
  verification: "Verification",
  investigation: "Investigation",
};
