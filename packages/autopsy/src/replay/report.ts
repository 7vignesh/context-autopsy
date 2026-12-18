import type { RunStatus } from "./investigation.js";
import {
  MIN_CONCLUSIVE_PER_SIDE,
  compareConditions,
  describeAssessment,
  summarizeCondition,
} from "./stats.js";
import type {
  Assessment,
  ConditionStats,
  Difference,
  Proportion,
  RunSample,
  RunVerdict,
  RunOutcomeClass,
} from "./stats.js";
import type { SuspicionReport } from "./suspicion.js";

/** Bump when the shape of the report changes. */
export const REPORT_SCHEMA_VERSION = 1;
/**
 * Names the statistical method, so a stored report can be reproduced and compared. Change it
 * whenever an interval method, a threshold or an assessment rule changes.
 */
export const STATS_METHOD_VERSION = `wilson95+newcombe-hybrid+min${MIN_CONCLUSIVE_PER_SIDE}@1`;

/** The facts a report is built from. Both a live result and stored rows can supply them. */
export interface ReportRun {
  readonly conditionId: string;
  readonly status: RunStatus;
  readonly verdict?: RunVerdict | undefined;
  readonly outcomeClass?: RunOutcomeClass | undefined;
  readonly modelRequests?: number | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly latencyMs?: number | undefined;
  /** Failure class of a run that failed, such as `quota_exhausted`. */
  readonly errorCode?: string | undefined;
}

/** Failures that stop a live investigation: there is no retry and no provider switch. */
export const PROVIDER_STOP_CLASSES: ReadonlySet<string> = new Set([
  "quota_exhausted",
  "rate_limited",
  "authentication",
]);

export type EvidenceKind = "simulated" | "live" | "mixed";

/** Simulated if both sides are, live if both are, mixed otherwise. Mixed is never live evidence. */
export function evidenceKind(sourceMode: string, replayMode: string): EvidenceKind {
  if (sourceMode === "live" && replayMode === "live") return "live";
  if (sourceMode !== "live" && replayMode !== "live") return "simulated";
  return "mixed";
}

export interface ReportInput {
  readonly investigationId: string;
  readonly state: "completed" | "partial" | "cancelled" | "abandoned";
  readonly seed: string;
  readonly repetitions: number;
  readonly conditions: readonly {
    readonly id: string;
    readonly type: "baseline" | "remove" | "replace" | "add";
    readonly targetRevisionId?: string | undefined;
  }[];
  readonly runs: readonly ReportRun[];
  readonly source: {
    readonly scenarioId: string;
    readonly result: RunVerdict;
    readonly diagnostic: boolean;
    readonly mode: string;
  };
  /** How the replays were run: `live` or `simulated`. */
  readonly targetMode: string;
  readonly comparability: { readonly comparable: boolean; readonly differences: readonly string[] };
  readonly baselineFidelity: "passed" | "failed" | "not_evaluated";
  readonly matchedSettings: "passed" | "failed" | "not_evaluated";
  readonly requestsObserved: number;
  readonly requestsReserved: number;
  readonly maxTotalRequests: number;
  readonly candidates?: SuspicionReport | undefined;
}

export interface RateReport {
  readonly successes: number;
  readonly total: number;
  /** Fraction from 0 to 1. Undefined when there are no trials. */
  readonly rate: number | undefined;
  readonly intervalLow: number | undefined;
  readonly intervalHigh: number | undefined;
}

export interface CountsReport {
  readonly planned: number;
  readonly attempted: number;
  readonly completed: number;
  readonly conclusive: number;
  readonly pass: number;
  readonly fail: number;
  readonly inconclusive: number;
  readonly incompleteRuns: number;
  readonly infrastructureErrors: number;
  readonly cancelled: number;
  readonly interrupted: number;
  readonly skippedBudget: number;
  readonly skippedCancelled: number;
  readonly skippedProviderFailure: number;
  /** Planned runs that never started for any other reason, including an abandoned investigation. */
  readonly notStarted: number;
}

export interface ConditionReport {
  readonly conditionId: string;
  readonly interventionType: "baseline" | "remove" | "replace" | "add";
  readonly targetRevisionId: string | undefined;
  readonly counts: CountsReport;
  readonly operationalPassRate: RateReport;
  readonly conclusivePassRate: RateReport;
  readonly usage: {
    readonly meanInputTokens: number | undefined;
    readonly meanOutputTokens: number | undefined;
    readonly meanLatencyMs: number | undefined;
    readonly totalModelRequests: number;
  };
}

export interface EffectReport {
  /** Intervention minus baseline, in percentage points. */
  readonly effectPp: number | undefined;
  /** 95% interval for the difference, in percentage points. */
  readonly intervalLowPp: number | undefined;
  readonly intervalHighPp: number | undefined;
  readonly assessment: Assessment;
  readonly wording: string;
}

export type ConditionEvidence =
  | "improvement_supported"
  | "regression_supported"
  | "improvement_uncertain"
  | "regression_uncertain"
  | "no_difference_observed"
  | "operational_effect_only"
  | "conflicting_evidence"
  | "insufficient_evidence";

export interface InterventionReport extends ConditionReport {
  /** Effect on finishing with a verified pass. Unfinished runs count as not passing. */
  readonly operational: EffectReport;
  /** Effect on correctness among runs with a conclusive verdict. */
  readonly semantic: EffectReport;
  readonly evidence: ConditionEvidence;
  readonly caveats: readonly string[];
}

export type Conclusion =
  | "improvement_supported"
  | "regression_supported"
  | "conflicting_evidence"
  | "no_supported_effect"
  | "insufficient_evidence";

export interface AttributionReport {
  readonly schemaVersion: number;
  readonly methodVersion: string;
  readonly investigationId: string;
  readonly state: ReportInput["state"];
  readonly seed: string;
  readonly source: ReportInput["source"];
  /** What kind of evidence this is. Derived from both the source run and the replays. */
  readonly evidence: {
    readonly kind: EvidenceKind;
    readonly sourceMode: string;
    readonly replayMode: string;
  };
  readonly comparability: ReportInput["comparability"];
  readonly baselineFidelity: ReportInput["baselineFidelity"];
  readonly matchedSettings: ReportInput["matchedSettings"];
  readonly requests: {
    readonly observed: number;
    readonly reserved: number;
    readonly cap: number;
  };
  readonly baseline: ConditionReport | undefined;
  readonly interventions: readonly InterventionReport[];
  readonly candidates:
    | {
        readonly insufficient: boolean;
        readonly ambiguousTop: boolean;
        readonly ranked: readonly {
          readonly rank: number;
          readonly revisionId: string;
          readonly score: number;
          readonly selectedManually: boolean;
          readonly signals: readonly { readonly kind: string; readonly explanation: string }[];
        }[];
        readonly notice: string;
      }
    | undefined;
  readonly conclusion: Conclusion;
  readonly headline: string;
  /** Why the conclusion is weaker than it might look. Always present. */
  readonly limitations: readonly string[];
}

const ATTEMPTED: ReadonlySet<RunStatus> = new Set([
  "completed",
  "cancelled",
  "failed_to_run",
  "interrupted",
]);

/** One run as a statistics sample, or undefined if it never started. */
export function runSample(run: ReportRun): RunSample | undefined {
  if (!ATTEMPTED.has(run.status)) return undefined;
  const fallback: RunOutcomeClass =
    run.status === "cancelled" || run.status === "interrupted"
      ? "incomplete_run"
      : "infrastructure_error";
  return {
    verdict: run.verdict ?? "INCONCLUSIVE",
    outcomeClass: run.outcomeClass ?? fallback,
    modelRequests: run.modelRequests,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    latencyMs: run.latencyMs,
  };
}

const rate = (p: Proportion): RateReport => ({
  successes: p.successes,
  total: p.total,
  rate: p.rate,
  intervalLow: p.interval?.low,
  intervalHigh: p.interval?.high,
});

function conditionReport(
  condition: ReportInput["conditions"][number],
  stats: ConditionStats,
  runs: readonly ReportRun[],
): ConditionReport {
  const count = (...statuses: RunStatus[]): number =>
    runs.filter((r) => statuses.includes(r.status)).length;
  return {
    conditionId: condition.id,
    interventionType: condition.type,
    targetRevisionId: condition.targetRevisionId,
    counts: {
      planned: stats.planned,
      attempted: stats.attempted,
      completed: stats.completed,
      conclusive: stats.pass + stats.fail,
      pass: stats.pass,
      fail: stats.fail,
      inconclusive: stats.inconclusive,
      incompleteRuns: stats.incompleteRuns,
      infrastructureErrors: stats.infrastructureErrors,
      cancelled: count("cancelled"),
      interrupted: count("interrupted"),
      skippedBudget: count("skipped_budget"),
      skippedCancelled: count("skipped_cancelled"),
      skippedProviderFailure: count("skipped_provider_failure"),
      notStarted: count("planned", "skipped_interrupted"),
    },
    operationalPassRate: rate(stats.operationalPassRate),
    conclusivePassRate: rate(stats.conclusivePassRate),
    usage: {
      meanInputTokens: stats.meanInputTokens,
      meanOutputTokens: stats.meanOutputTokens,
      meanLatencyMs: stats.meanLatencyMs,
      totalModelRequests: stats.totalModelRequests,
    },
  };
}

const effect = (d: Difference): EffectReport => ({
  effectPp: d.effectPp,
  intervalLowPp: d.intervalPp?.low,
  intervalHighPp: d.intervalPp?.high,
  assessment: d.assessment,
  wording: describeAssessment(d.assessment),
});

const sign = (value: number | undefined): number =>
  value === undefined || value === 0 ? 0 : value > 0 ? 1 : -1;
const supported = (a: Assessment): boolean =>
  a === "supported_improvement" || a === "supported_decline";

/**
 * Judges one intervention from both effects. Conflicting evidence means the operational and the
 * semantic effects point in opposite directions and at least one of them is supported.
 */
export function classifyEvidence(operational: Difference, semantic: Difference): ConditionEvidence {
  const o = operational.assessment;
  const s = semantic.assessment;
  const opposite =
    sign(operational.effectPp) * sign(semantic.effectPp) < 0 && (supported(o) || supported(s));
  if (opposite && o !== "insufficient_data" && s !== "insufficient_data")
    return "conflicting_evidence";
  if (s === "insufficient_data")
    return supported(o) ? "operational_effect_only" : "insufficient_evidence";
  if (s === "supported_improvement") return "improvement_supported";
  if (s === "supported_decline") return "regression_supported";
  if (s === "observed_improvement_uncertain") return "improvement_uncertain";
  if (s === "observed_decline_uncertain") return "regression_uncertain";
  return "no_difference_observed";
}

const HEADLINES: Record<Conclusion, string> = {
  improvement_supported:
    "Observed improvement under at least one intervention, supported by replay evidence. This is not proof of causation.",
  regression_supported:
    "Observed decline under at least one intervention, supported by replay evidence. The removed or changed context may have been helping.",
  conflicting_evidence:
    "The evidence conflicts: effects point in opposite directions. No conclusion is drawn.",
  no_supported_effect:
    "No supported effect was found. This does not show that there is no effect: the intervals may be too wide to rule one out.",
  insufficient_evidence: "Not enough conclusive runs to draw a conclusion.",
};

/**
 * Builds the attribution report from the runs. It is pure and deterministic: the same input gives
 * the same report, byte for byte once serialized, so a stored report can be re-derived from the
 * stored runs and compared. It states what was observed and what that cannot show.
 */
export function buildAttributionReport(input: ReportInput): AttributionReport {
  const baselineSpec = input.conditions.find((c) => c.type === "baseline");
  const runsOf = (id: string): ReportRun[] => input.runs.filter((r) => r.conditionId === id);
  const statsOf = (id: string): ConditionStats =>
    summarizeCondition(
      input.repetitions,
      runsOf(id).flatMap((r) => {
        const sample = runSample(r);
        return sample === undefined ? [] : [sample];
      }),
    );
  const baselineStats = baselineSpec === undefined ? undefined : statsOf(baselineSpec.id);
  const baseline =
    baselineSpec === undefined || baselineStats === undefined
      ? undefined
      : conditionReport(baselineSpec, baselineStats, runsOf(baselineSpec.id));

  const interventions: InterventionReport[] = [];
  for (const condition of input.conditions) {
    if (condition.type === "baseline" || baselineStats === undefined) continue;
    const stats = statsOf(condition.id);
    const comparison = compareConditions(baselineStats, stats);
    const operational = effect(comparison.operational);
    const semantic = effect(comparison.semantic);
    interventions.push({
      ...conditionReport(condition, stats, runsOf(condition.id)),
      operational,
      semantic,
      evidence: classifyEvidence(comparison.operational, comparison.semantic),
      caveats: comparison.caveats,
    });
  }

  const evidences = interventions.map((i) => i.evidence);
  const has = (e: ConditionEvidence): boolean => evidences.includes(e);
  const trustworthy = input.baselineFidelity === "passed" && input.matchedSettings === "passed";
  let conclusion: Conclusion;
  if (!trustworthy || interventions.length === 0) conclusion = "insufficient_evidence";
  else if (
    has("conflicting_evidence") ||
    (has("improvement_supported") && has("regression_supported"))
  )
    conclusion = "conflicting_evidence";
  else if (has("improvement_supported")) conclusion = "improvement_supported";
  else if (has("regression_supported")) conclusion = "regression_supported";
  else if (evidences.every((e) => e === "insufficient_evidence" || e === "operational_effect_only"))
    conclusion = "insufficient_evidence";
  else conclusion = "no_supported_effect";

  const limitations: string[] = [
    "This is observational evidence from repeated replays of one recorded context. It does not prove that any item caused the original failure.",
    "An interval that includes zero means the data do not exclude no change. It does not show that there is no effect.",
    "The intervals assume the runs of a condition are independent and drawn from the same distribution. Runs share a model, a task and a fixture, and a real model can drift or be rate limited, so this can be violated.",
    "Wilson and Newcombe intervals are approximations. They are rough with fewer than about 10 conclusive runs per condition.",
    "Candidate suspicion is a hypothesis from simple rules, not a finding.",
  ];
  if (interventions.length >= 2)
    limitations.push(
      `${interventions.length} interventions were each compared with the same baseline and the intervals are not adjusted for multiple comparisons. At 95% about 1 comparison in 20 can look supported by chance.`,
    );
  if (input.baselineFidelity !== "passed")
    limitations.push(
      input.baselineFidelity === "failed"
        ? "A baseline run did not deliver the recorded context exactly. No conclusion is drawn."
        : "Baseline fidelity was not evaluated because no baseline run executed. No conclusion is drawn.",
    );
  if (input.matchedSettings !== "passed")
    limitations.push(
      input.matchedSettings === "failed"
        ? "A run used different effective budgets from the source. No conclusion is drawn."
        : "Matched settings were not evaluated because no run executed. No conclusion is drawn.",
    );
  if (!input.comparability.comparable)
    limitations.push(
      `Not comparable with the source run: ${input.comparability.differences.join("; ")}.`,
    );
  if (input.source.diagnostic)
    limitations.push(
      "The source run was not a verified semantic failure, so this investigation is diagnostic and does not establish one.",
    );
  if (input.state !== "completed")
    limitations.push(`The investigation is ${input.state}: not every planned run was made.`);
  const kind = evidenceKind(input.source.mode, input.targetMode);
  if (kind === "simulated")
    limitations.push(
      "SIMULATED: the source run and the replays used a scripted or stochastic fake model, not a real model.",
    );
  if (kind === "mixed")
    limitations.push(
      `MIXED: the source run was ${input.source.mode} and the replays were ${input.targetMode}. This is never live evidence and it is not comparable with the source run.`,
    );
  if (input.runs.some((r) => r.status === "skipped_provider_failure")) {
    const stop = [...input.runs]
      .reverse()
      .find((r) => r.errorCode !== undefined && PROVIDER_STOP_CLASSES.has(r.errorCode));
    limitations.push(
      `The investigation stopped after a provider failure${stop?.errorCode === undefined ? "" : ` (${stop.errorCode})`}. Completed runs are kept, the rest were skipped, and nothing was retried or switched to another provider.`,
    );
  }

  const cands = input.candidates;
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    methodVersion: STATS_METHOD_VERSION,
    investigationId: input.investigationId,
    state: input.state,
    seed: input.seed,
    source: input.source,
    evidence: { kind, sourceMode: input.source.mode, replayMode: input.targetMode },
    comparability: input.comparability,
    baselineFidelity: input.baselineFidelity,
    matchedSettings: input.matchedSettings,
    requests: {
      observed: input.requestsObserved,
      reserved: input.requestsReserved,
      cap: input.maxTotalRequests,
    },
    baseline,
    interventions,
    candidates:
      cands === undefined
        ? undefined
        : {
            insufficient: cands.insufficient,
            ambiguousTop: cands.ambiguousTop,
            notice: cands.notice,
            ranked: cands.candidates.map((c, i) => ({
              rank: i + 1,
              revisionId: c.revisionId,
              score: c.score,
              selectedManually: c.selectedManually,
              signals: c.signals.map((s) => ({ kind: s.kind, explanation: s.explanation })),
            })),
          },
    conclusion,
    headline: HEADLINES[conclusion],
    limitations,
  };
}
