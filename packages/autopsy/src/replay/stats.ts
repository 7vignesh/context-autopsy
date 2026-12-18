/**
 * Plain, dependency-free statistics for investigations.
 *
 * Method: each pass rate is a proportion with a Wilson score interval (95%). The difference
 * between an intervention and the baseline is reported in percentage points with Newcombe's
 * hybrid score interval, which combines the two Wilson intervals. There are no p-values. The
 * intervals describe sampling uncertainty over the runs that were made. They do not account for
 * a model that changes over time, for a different task, or for the simulated or real nature of the
 * model. Small samples give wide intervals, and the assessment says so.
 */

export const Z_95 = 1.959963984540054;
/** Minimum conclusive runs on each side before any effect is called supported or uncertain. */
export const MIN_CONCLUSIVE_PER_SIDE = 3;

export type RunVerdict = "PASS" | "FAIL" | "INCONCLUSIVE";
export type RunOutcomeClass =
  "verified_pass" | "semantic_failure" | "incomplete_run" | "infrastructure_error";

/** What the statistics need to know about one finished run. */
export interface RunSample {
  readonly verdict: RunVerdict;
  readonly outcomeClass: RunOutcomeClass;
  readonly modelRequests?: number | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly latencyMs?: number | undefined;
}

export interface Interval {
  readonly low: number;
  readonly high: number;
}

export interface Proportion {
  readonly successes: number;
  readonly total: number;
  /** Undefined when there are no trials. */
  readonly rate: number | undefined;
  readonly interval: Interval | undefined;
}

export interface ConditionStats {
  readonly planned: number;
  /** Runs that started. */
  readonly attempted: number;
  /** Runs that finished on their own: a verified pass or a semantic failure. */
  readonly completed: number;
  readonly pass: number;
  readonly fail: number;
  readonly inconclusive: number;
  readonly incompleteRuns: number;
  readonly infrastructureErrors: number;
  /** Passes over all attempted runs. Includes runs that did not finish. */
  readonly operationalPassRate: Proportion;
  /** Passes over runs with a PASS or FAIL verdict. Excludes inconclusive runs. */
  readonly conclusivePassRate: Proportion;
  readonly meanInputTokens: number | undefined;
  readonly meanOutputTokens: number | undefined;
  readonly meanLatencyMs: number | undefined;
  readonly totalModelRequests: number;
}

export type Assessment =
  | "supported_improvement"
  | "supported_decline"
  | "observed_improvement_uncertain"
  | "observed_decline_uncertain"
  | "no_difference_observed"
  | "insufficient_data";

export interface Difference {
  /** Intervention minus baseline, in percentage points. */
  readonly effectPp: number | undefined;
  readonly intervalPp: Interval | undefined;
  readonly assessment: Assessment;
}

export interface Comparison {
  /** Effect on finishing with a verified pass, counting unfinished runs as not passing. */
  readonly operational: Difference;
  /** Effect on correctness among runs that gave a conclusive verdict. */
  readonly semantic: Difference;
  /** True when either side has fewer conclusive runs than planned or none at all. */
  readonly caveats: readonly string[];
}

/** Wilson score interval for a proportion. Undefined when there are no trials. */
export function wilson(successes: number, total: number, z = Z_95): Interval | undefined {
  if (total <= 0) return undefined;
  const p = successes / total;
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const centre = (p + z2 / (2 * total)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

function proportion(successes: number, total: number): Proportion {
  return {
    successes,
    total,
    rate: total > 0 ? successes / total : undefined,
    interval: wilson(successes, total),
  };
}

const mean = (values: readonly number[]): number | undefined =>
  values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0) / values.length;

const present = (values: readonly (number | undefined)[]): number[] =>
  values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));

/** Summarizes the runs of one condition. `planned` may exceed the number of samples. */
export function summarizeCondition(planned: number, samples: readonly RunSample[]): ConditionStats {
  const count = (test: (s: RunSample) => boolean): number => samples.filter(test).length;
  const pass = count((s) => s.verdict === "PASS");
  const fail = count((s) => s.verdict === "FAIL");
  return {
    planned,
    attempted: samples.length,
    completed: count(
      (s) => s.outcomeClass === "verified_pass" || s.outcomeClass === "semantic_failure",
    ),
    pass,
    fail,
    inconclusive: count((s) => s.verdict === "INCONCLUSIVE"),
    incompleteRuns: count((s) => s.outcomeClass === "incomplete_run"),
    infrastructureErrors: count((s) => s.outcomeClass === "infrastructure_error"),
    operationalPassRate: proportion(pass, samples.length),
    conclusivePassRate: proportion(pass, pass + fail),
    meanInputTokens: mean(present(samples.map((s) => s.inputTokens))),
    meanOutputTokens: mean(present(samples.map((s) => s.outputTokens))),
    meanLatencyMs: mean(present(samples.map((s) => s.latencyMs))),
    totalModelRequests: present(samples.map((s) => s.modelRequests)).reduce((a, b) => a + b, 0),
  };
}

/** Newcombe's hybrid score interval for the difference of two proportions, in percentage points. */
export function newcombe(
  a: Proportion,
  b: Proportion,
): { effectPp: number; intervalPp: Interval } | undefined {
  if (
    a.rate === undefined ||
    b.rate === undefined ||
    a.interval === undefined ||
    b.interval === undefined
  )
    return undefined;
  const d = a.rate - b.rate;
  const low = d - Math.sqrt((a.rate - a.interval.low) ** 2 + (b.interval.high - b.rate) ** 2);
  const high = d + Math.sqrt((a.interval.high - a.rate) ** 2 + (b.rate - b.interval.low) ** 2);
  return { effectPp: d * 100, intervalPp: { low: low * 100, high: high * 100 } };
}

function difference(intervention: Proportion, baseline: Proportion, min: number): Difference {
  const diff = newcombe(intervention, baseline);
  if (diff === undefined || intervention.total < min || baseline.total < min) {
    return {
      effectPp: diff?.effectPp,
      intervalPp: diff?.intervalPp,
      assessment: "insufficient_data",
    };
  }
  const { effectPp, intervalPp } = diff;
  let assessment: Assessment;
  if (intervalPp.low > 0) assessment = "supported_improvement";
  else if (intervalPp.high < 0) assessment = "supported_decline";
  else if (effectPp > 0) assessment = "observed_improvement_uncertain";
  else if (effectPp < 0) assessment = "observed_decline_uncertain";
  else assessment = "no_difference_observed";
  return { effectPp, intervalPp, assessment };
}

/**
 * Compares one intervention with the baseline. The operational comparison counts unfinished runs
 * as not passing. The semantic comparison uses only runs with a conclusive verdict. They answer
 * different questions and are never merged.
 */
export function compareConditions(
  baseline: ConditionStats,
  intervention: ConditionStats,
  minConclusive = MIN_CONCLUSIVE_PER_SIDE,
): Comparison {
  const caveats: string[] = [];
  if (baseline.attempted < baseline.planned || intervention.attempted < intervention.planned)
    caveats.push("The investigation is partial: not every planned run was made.");
  if (baseline.conclusivePassRate.total === 0 || intervention.conclusivePassRate.total === 0)
    caveats.push("One side has no conclusive runs, so no semantic comparison is possible.");
  else if (
    baseline.conclusivePassRate.total < minConclusive ||
    intervention.conclusivePassRate.total < minConclusive
  )
    caveats.push(
      `Fewer than ${minConclusive} conclusive runs on one side: the estimate is unreliable.`,
    );
  if (baseline.inconclusive + intervention.inconclusive > 0)
    caveats.push("Some runs were inconclusive and are excluded from the semantic comparison.");
  return {
    operational: difference(
      intervention.operationalPassRate,
      baseline.operationalPassRate,
      minConclusive,
    ),
    semantic: difference(
      intervention.conclusivePassRate,
      baseline.conclusivePassRate,
      minConclusive,
    ),
    caveats,
  };
}

const WORDING: Record<Assessment, string> = {
  supported_improvement:
    "Observed improvement under this intervention. The interval excludes no change, which supports a contribution of the context item. It does not prove causation.",
  supported_decline:
    "Observed decline under this intervention. The interval excludes no change. It does not prove causation.",
  observed_improvement_uncertain:
    "A higher pass rate was observed under this intervention, but the interval includes no change.",
  observed_decline_uncertain:
    "A lower pass rate was observed under this intervention, but the interval includes no change.",
  no_difference_observed: "No difference in pass rate was observed under this intervention.",
  insufficient_data: "Not enough conclusive runs to compare. No conclusion is drawn.",
};

export function describeAssessment(assessment: Assessment): string {
  return WORDING[assessment];
}
