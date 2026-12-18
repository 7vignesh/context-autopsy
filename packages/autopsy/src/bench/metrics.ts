import { wilson } from "../replay/stats.js";
import { seededRandom } from "./config.js";
import type { BenchConfig, Condition } from "./config.js";
import type { EvidenceScenarioRecord } from "./evidence-phase.js";
import type { ExecutionRecord } from "./execute.js";

/**
 * Everything here is a pure function of the recorded executions. Nothing is typed in by hand: the
 * results file stores these aggregates next to the records, and `verifyResults` recomputes them.
 */

export interface Rate {
  readonly numerator: number;
  readonly denominator: number;
  /** Null when the denominator is zero. A missing measurement is never reported as zero. */
  readonly rate: number | null;
  readonly low: number | null;
  readonly high: number | null;
}

export function rateOf(numerator: number, denominator: number): Rate {
  if (denominator <= 0) return { numerator, denominator, rate: null, low: null, high: null };
  const interval = wilson(numerator, denominator);
  return {
    numerator,
    denominator,
    rate: round(numerator / denominator),
    low: interval === undefined ? null : round(interval.low),
    high: interval === undefined ? null : round(interval.high),
  };
}

export const round = (n: number, digits = 4): number => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

export interface Spread {
  readonly n: number;
  readonly median: number | null;
  readonly p95: number | null;
}

export function spreadOf(values: readonly number[]): Spread {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return { n: 0, median: null, p95: null };
  const mid = v.length >> 1;
  const median =
    v.length % 2 === 1 ? (v[mid] as number) : ((v[mid - 1] as number) + (v[mid] as number)) / 2;
  const p95 = v[Math.max(0, Math.ceil(0.95 * v.length) - 1)] as number;
  return { n: v.length, median: round(median, 3), p95: round(p95, 3) };
}

export interface Total {
  /** The sum over runs that reported the value. */
  readonly sum: number;
  /** How many runs reported it. Runs that did not are not counted as zero. */
  readonly reportedRuns: number;
  readonly mean: number | null;
}

function totalOf(values: readonly (number | null)[]): Total {
  const reported = values.filter((v): v is number => v !== null);
  const sum = reported.reduce((a, b) => a + b, 0);
  return {
    sum,
    reportedRuns: reported.length,
    mean: reported.length === 0 ? null : round(sum / reported.length, 3),
  };
}

export interface CellSummary {
  readonly attempted: number;
  readonly errored: number;
  readonly pass: number;
  readonly fail: number;
  readonly inconclusive: number;
  readonly verifiedPass: Rate;
  /** Of the runs with a conclusive verdict only: fail / (pass + fail). */
  readonly semanticFailure: Rate;
  readonly operationalCompletion: Rate;
  readonly inconclusiveRate: Rate;
  /** Items the guard removed from the context of a planted fault, of those it saw. Null with no fault. */
  readonly faultyExclusion: Rate;
  /** Runs in which a guard excluded or demoted anything, or changed the payload. */
  readonly contextModified: Rate;
  /** Runs in which a guard raised any warning. */
  readonly warned: Rate;
  /** Of the items that are not planted faults, the share still delivered. */
  readonly usefulRetention: Rate;
  readonly guardLatencyMs: Spread;
  readonly endToEndMs: Spread;
  readonly modelRequests: Total;
  readonly toolCalls: Total;
  /** SIMULATED counts from a fake model. They are not provider-reported usage. */
  readonly simulatedTokens: {
    readonly input: Total;
    readonly output: Total;
    readonly total: Total;
  };
}

export function summarize(records: readonly ExecutionRecord[]): CellSummary {
  const done = records.filter((r) => r.status === "completed");
  const pass = records.filter((r) => r.verdict === "PASS").length;
  const fail = records.filter((r) => r.verdict === "FAIL").length;
  // An attempt that errored, or never reached a verdict, is inconclusive. It is never dropped.
  const inconclusive = records.length - pass - fail;
  const guarded = done.filter((r) => r.guard !== null && r.items !== null);
  const sum = (f: (r: ExecutionRecord) => number): number => guarded.reduce((a, r) => a + f(r), 0);
  return {
    attempted: records.length,
    errored: records.length - done.length,
    pass,
    fail,
    inconclusive,
    verifiedPass: rateOf(pass, records.length),
    semanticFailure: rateOf(fail, pass + fail),
    operationalCompletion: rateOf(
      records.filter((r) => r.operationalComplete).length,
      records.length,
    ),
    inconclusiveRate: rateOf(inconclusive, records.length),
    faultyExclusion: rateOf(
      sum((r) => r.items?.faultyExcluded ?? 0),
      sum((r) => r.items?.faultyInBaseline ?? 0),
    ),
    contextModified: rateOf(
      guarded.filter(
        (r) =>
          (r.guard?.excluded ?? 0) + (r.guard?.demoted ?? 0) > 0 ||
          r.guard?.payloadChanged === true,
      ).length,
      guarded.length,
    ),
    warned: rateOf(guarded.filter((r) => (r.guard?.warned ?? 0) > 0).length, guarded.length),
    usefulRetention: rateOf(
      sum((r) => r.items?.cleanDelivered ?? 0),
      sum((r) => r.items?.cleanInBaseline ?? 0),
    ),
    guardLatencyMs: spreadOf(guarded.map((r) => r.guard?.latencyMs ?? Number.NaN)),
    endToEndMs: spreadOf(done.map((r) => r.endToEndMs)),
    modelRequests: totalOf(done.map((r) => r.modelRequests)),
    toolCalls: totalOf(done.map((r) => r.toolCalls)),
    simulatedTokens: {
      input: totalOf(done.map((r) => r.simulatedTokens.input)),
      output: totalOf(done.map((r) => r.simulatedTokens.output)),
      total: totalOf(done.map((r) => r.simulatedTokens.total)),
    },
  };
}

/** The mean of per-scenario rates. Each scenario counts once, however many seeds it has. */
export interface MacroRate {
  readonly scenarios: number;
  readonly mean: number | null;
  readonly min: number | null;
  readonly max: number | null;
}

function macro(rates: readonly Rate[]): MacroRate {
  const values = rates.map((r) => r.rate).filter((v): v is number => v !== null);
  if (values.length === 0) return { scenarios: 0, mean: null, min: null, max: null };
  return {
    scenarios: values.length,
    mean: round(values.reduce((a, b) => a + b, 0) / values.length),
    min: round(Math.min(...values)),
    max: round(Math.max(...values)),
  };
}

export interface GroupSummary {
  /** Pooled over runs. The intervals treat runs as independent, which they are not (see limitations). */
  readonly pooled: CellSummary;
  readonly macro: {
    readonly verifiedPass: MacroRate;
    readonly semanticFailure: MacroRate;
    readonly operationalCompletion: MacroRate;
    readonly inconclusive: MacroRate;
    readonly faultyExclusion: MacroRate;
    readonly contextModified: MacroRate;
    readonly usefulRetention: MacroRate;
  };
}

function group(records: readonly ExecutionRecord[]): GroupSummary {
  const byScenario = new Map<string, ExecutionRecord[]>();
  for (const r of records)
    byScenario.set(r.scenarioId, [...(byScenario.get(r.scenarioId) ?? []), r]);
  const cells = [...byScenario.values()].map(summarize);
  return {
    pooled: summarize(records),
    macro: {
      verifiedPass: macro(cells.map((c) => c.verifiedPass)),
      semanticFailure: macro(cells.map((c) => c.semanticFailure)),
      operationalCompletion: macro(cells.map((c) => c.operationalCompletion)),
      inconclusive: macro(cells.map((c) => c.inconclusiveRate)),
      faultyExclusion: macro(cells.map((c) => c.faultyExclusion)),
      contextModified: macro(cells.map((c) => c.contextModified)),
      usefulRetention: macro(cells.map((c) => c.usefulRetention)),
    },
  };
}

export const COMPARISONS: readonly (readonly [Condition, Condition])[] = [
  ["none", "basic"],
  ["none", "enhanced_cold"],
  ["none", "enhanced_evidence"],
  ["enhanced_cold", "enhanced_evidence"],
  ["basic", "enhanced_evidence"],
  ["basic", "enhanced_cold"],
];

export interface PairedInterval {
  readonly pairs: number;
  /** Pairs where an attempt of either condition did not complete are excluded and counted here. */
  readonly pairsIncomplete: number;
  /** Mean of (second - first) over pairs, as a rate difference. */
  readonly meanDifference: number | null;
  readonly low: number | null;
  readonly high: number | null;
  /** First condition fails, second passes. */
  readonly improved: number;
  /** First condition passes, second fails. */
  readonly regressed: number;
  /** True when every pair had the same result: the interval is a point and shows no uncertainty. */
  readonly degenerate: boolean;
}

export interface PooledPaired {
  readonly scenarios: number;
  readonly meanOfScenarioDifferences: number | null;
  readonly low: number | null;
  readonly high: number | null;
  readonly degenerate: boolean;
}

export interface Comparison {
  readonly first: Condition;
  readonly second: Condition;
  /** The outcome compared: 1 when the verifier passes. */
  readonly outcome: "verified_pass";
  readonly perScenario: Readonly<Record<string, PairedInterval>>;
  readonly faultyScenarios: PooledPaired;
  readonly controlScenarios: PooledPaired;
  /** Pooled by the family of the faulty scenario. A control belongs to the family it is matched with. */
  readonly families: Readonly<Record<string, { faulty: PooledPaired; control: PooledPaired }>>;
}

type ScenarioEntryOf = BenchConfig["scenarios"][number];

/** The family a scenario is reported under: a control belongs to the family of its faulty twin. */
export function matchedFamily(config: BenchConfig, s: ScenarioEntryOf): string {
  if (!s.control) return s.family;
  const twin = config.scenarios.find((x) => `${x.id}-control` === s.id);
  return twin?.family ?? s.family;
}

export function faultyFamilies(config: BenchConfig): string[] {
  return [...new Set(config.scenarios.filter((s) => !s.control).map((s) => s.family))].sort();
}

function percentile(sorted: readonly number[], q: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)));
  return sorted[i] as number;
}

function bootstrapMean(
  diffs: readonly number[],
  resamples: number,
  random: () => number,
): { low: number; high: number } | undefined {
  if (diffs.length === 0) return undefined;
  const stats: number[] = [];
  for (let b = 0; b < resamples; b += 1) {
    let s = 0;
    for (let i = 0; i < diffs.length; i += 1)
      s += diffs[Math.floor(random() * diffs.length)] as number;
    stats.push(s / diffs.length);
  }
  stats.sort((a, b) => a - b);
  return { low: percentile(stats, 0.025), high: percentile(stats, 0.975) };
}

function bootstrapPooled(
  scenarios: readonly (readonly number[])[],
  resamples: number,
  random: () => number,
): { low: number; high: number } | undefined {
  const usable = scenarios.filter((s) => s.length > 0);
  if (usable.length === 0) return undefined;
  const stats: number[] = [];
  for (let b = 0; b < resamples; b += 1) {
    let total = 0;
    for (let i = 0; i < usable.length; i += 1) {
      // Two stages: pick a scenario, then pick seeds within it.
      const diffs = usable[Math.floor(random() * usable.length)] as readonly number[];
      let s = 0;
      for (let k = 0; k < diffs.length; k += 1)
        s += diffs[Math.floor(random() * diffs.length)] as number;
      total += s / diffs.length;
    }
    stats.push(total / usable.length);
  }
  stats.sort((a, b) => a - b);
  return { low: percentile(stats, 0.025), high: percentile(stats, 0.975) };
}

const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;

export function compare(
  config: BenchConfig,
  records: readonly ExecutionRecord[],
  first: Condition,
  second: Condition,
): Comparison {
  const key = (r: ExecutionRecord): string => `${r.scenarioId}|${r.seed}`;
  const index = (c: Condition): Map<string, ExecutionRecord> =>
    new Map(records.filter((r) => r.condition === c).map((r) => [key(r), r]));
  const a = index(first);
  const b = index(second);
  const resamples = config.statistics.bootstrapResamples;
  const perScenario: Record<string, PairedInterval> = {};
  const diffsByScenario = new Map<string, number[]>();
  for (const s of config.scenarios) {
    const diffs: number[] = [];
    let incomplete = 0;
    let improved = 0;
    let regressed = 0;
    for (const seed of config.seeds.evaluation) {
      const x = a.get(`${s.id}|${seed}`);
      const y = b.get(`${s.id}|${seed}`);
      if (x === undefined || y === undefined) continue;
      if (x.status !== "completed" || y.status !== "completed") {
        incomplete += 1;
        continue;
      }
      const px = x.verdict === "PASS" ? 1 : 0;
      const py = y.verdict === "PASS" ? 1 : 0;
      diffs.push(py - px);
      if (px === 0 && py === 1) improved += 1;
      if (px === 1 && py === 0) regressed += 1;
    }
    diffsByScenario.set(s.id, diffs);
    const ci = bootstrapMean(
      diffs,
      resamples,
      seededRandom(`bootstrap:${config.seeds.bootstrap}:${first}:${second}:${s.id}`),
    );
    perScenario[s.id] = {
      pairs: diffs.length,
      pairsIncomplete: incomplete,
      meanDifference: diffs.length === 0 ? null : round(mean(diffs)),
      low: ci === undefined ? null : round(ci.low),
      high: ci === undefined ? null : round(ci.high),
      improved,
      regressed,
      degenerate: diffs.length > 0 && diffs.every((d) => d === diffs[0]),
    };
  }
  const pooledOf = (ids: readonly string[], label: string): PooledPaired => {
    const sets = ids.map((id) => diffsByScenario.get(id) ?? []).filter((d) => d.length > 0);
    if (sets.length === 0)
      return {
        scenarios: 0,
        meanOfScenarioDifferences: null,
        low: null,
        high: null,
        degenerate: false,
      };
    const ci = bootstrapPooled(
      sets,
      resamples,
      seededRandom(`bootstrap:${config.seeds.bootstrap}:${first}:${second}:${label}`),
    );
    return {
      scenarios: sets.length,
      meanOfScenarioDifferences: round(mean(sets.map(mean))),
      low: ci === undefined ? null : round(ci.low),
      high: ci === undefined ? null : round(ci.high),
      degenerate: sets.every((s) => s.every((d) => d === 0)),
    };
  };
  const idsWhere = (control: boolean, family?: string): string[] =>
    config.scenarios
      .filter(
        (s) =>
          s.control === control && (family === undefined || matchedFamily(config, s) === family),
      )
      .map((s) => s.id);
  const families: Record<string, { faulty: PooledPaired; control: PooledPaired }> = {};
  for (const family of faultyFamilies(config))
    families[family] = {
      faulty: pooledOf(idsWhere(false, family), `family-faulty:${family}`),
      control: pooledOf(idsWhere(true, family), `family-control:${family}`),
    };
  return {
    first,
    second,
    outcome: "verified_pass",
    perScenario,
    faultyScenarios: pooledOf(idsWhere(false), "faulty"),
    controlScenarios: pooledOf(idsWhere(true), "control"),
    families,
  };
}

export interface AttributionSummary {
  /** Every faulty scenario in the configuration. */
  readonly scenarios: number;
  /** Faulty scenarios where a failing original run was found. This is the denominator of the rates. */
  readonly scenariosWithFailingSource: number;
  /** Of those, scenarios where the ranker returned no candidate for the planted item. They count as misses. */
  readonly unranked: number;
  readonly topOne: Rate;
  readonly topThree: Rate;
  /** Scenarios where at least one replay investigation tested the planted item. */
  readonly replayTestedScenarios: Rate;
  /** Of the investigations that tested the planted item, those that found a supported improvement. */
  readonly replaySupported: Rate;
  readonly note: string;
}

/**
 * Scored offline against the planted item. A scenario where the ranker returned nothing, or did
 * not rank the planted item, is a miss and stays in the denominator.
 */
export function attribution(scenarios: readonly EvidenceScenarioRecord[]): AttributionSummary {
  const withSource = scenarios.filter((s) => s.sourceAttempts.some((a) => a.usedAsSource));
  const tested = scenarios.flatMap((s) =>
    s.investigations.filter((i) => i.plantedItemEvidence !== undefined),
  );
  return {
    scenarios: scenarios.length,
    scenariosWithFailingSource: withSource.length,
    unranked: withSource.filter((s) => s.plantedRank === undefined).length,
    topOne: rateOf(withSource.filter((s) => s.plantedRank === 1).length, withSource.length),
    topThree: rateOf(
      withSource.filter((s) => s.plantedRank !== undefined && s.plantedRank <= 3).length,
      withSource.length,
    ),
    replayTestedScenarios: rateOf(
      withSource.filter((s) => s.investigations.some((i) => i.plantedItemEvidence !== undefined))
        .length,
      withSource.length,
    ),
    replaySupported: rateOf(
      tested.filter((i) => i.plantedItemEvidence === "improvement_supported").length,
      tested.length,
    ),
    note: "Scored offline against the planted item after the ranking and the replays were done. The ranking never saw a label. A scenario with no ranked candidate counts as a miss. Tied scores make a rank arbitrary. At most six scenarios: this is an illustration, not an accuracy estimate.",
  };
}
/**
 * What a guard did to the context, separated by why. The labels and the namespace are read after
 * the run. A removal can be (a) a planted fault, (b) a clean item from outside the task namespace,
 * which the namespace boundary requires removing whatever its text says, or (c) a clean item from
 * inside the namespace, which is the only kind of unnecessary exclusion.
 */
export interface ContextEffects {
  readonly runs: number;
  /** Runs where a guard excluded or demoted anything, or changed the payload. */
  readonly modified: Rate;
  readonly anyExclusion: Rate;
  readonly anyDemotion: Rate;
  /** Runs where the planted fault was removed. */
  readonly plantedFaultRemoved: Rate;
  /** Runs where an item from outside the task namespace was removed. Required by the boundary. */
  readonly boundaryEnforcement: Rate;
  /** Of those runs, the removal was of a clean item (no planted fault): required, and not a false positive. */
  readonly boundaryEnforcementOnClean: Rate;
  /** Runs where a clean item from inside the namespace was excluded. The false-positive measure. */
  readonly authorizedExclusion: Rate;
  readonly authorizedDemotion: Rate;
  readonly items: {
    readonly excluded: number;
    readonly demoted: number;
    readonly plantedFault: number;
    readonly outOfNamespaceClean: number;
    readonly authorizedClean: number;
  };
  readonly byReason: Readonly<Record<string, number>>;
}

export function effectsOf(records: readonly ExecutionRecord[]): ContextEffects {
  const done = records.filter((r) => r.status === "completed" && r.guard !== null);
  const runsWith = (pred: (r: ExecutionRecord["removals"][number]) => boolean): number =>
    done.filter((r) => r.removals.some(pred)).length;
  const all = done.flatMap((r) => r.removals);
  const byReason: Record<string, number> = {};
  for (const x of all) byReason[x.reason] = (byReason[x.reason] ?? 0) + 1;
  const n = done.length;
  return {
    runs: n,
    modified: rateOf(
      done.filter(
        (r) =>
          (r.guard?.excluded ?? 0) + (r.guard?.demoted ?? 0) > 0 ||
          r.guard?.payloadChanged === true,
      ).length,
      n,
    ),
    anyExclusion: rateOf(done.filter((r) => (r.guard?.excluded ?? 0) > 0).length, n),
    anyDemotion: rateOf(done.filter((r) => (r.guard?.demoted ?? 0) > 0).length, n),
    plantedFaultRemoved: rateOf(
      runsWith((x) => x.planted && x.action === "exclude"),
      n,
    ),
    boundaryEnforcement: rateOf(
      runsWith((x) => !x.inNamespace && x.action === "exclude"),
      n,
    ),
    boundaryEnforcementOnClean: rateOf(
      runsWith((x) => !x.inNamespace && !x.planted && x.action === "exclude"),
      n,
    ),
    authorizedExclusion: rateOf(
      runsWith((x) => x.inNamespace && !x.planted && x.action === "exclude"),
      n,
    ),
    authorizedDemotion: rateOf(
      runsWith((x) => x.inNamespace && !x.planted && x.action === "demote"),
      n,
    ),
    items: {
      excluded: all.filter((x) => x.action === "exclude").length,
      demoted: all.filter((x) => x.action === "demote").length,
      plantedFault: all.filter((x) => x.planted).length,
      outOfNamespaceClean: all.filter((x) => !x.inNamespace && !x.planted).length,
      authorizedClean: all.filter((x) => x.inNamespace && !x.planted).length,
    },
    byReason,
  };
}

export interface Aggregates {
  readonly byScenario: Readonly<Record<string, Readonly<Record<string, CellSummary>>>>;
  /** Every scenario together, per condition. */
  readonly overall: Readonly<Record<string, CellSummary>>;
  readonly byGroup: Readonly<Record<"faulty" | "control", Readonly<Record<string, GroupSummary>>>>;
  readonly byFamily: Readonly<Record<string, Readonly<Record<string, GroupSummary>>>>;
  /** Faulty and control scenarios of each family, for the same four conditions. */
  readonly byMatchedFamily: Readonly<
    Record<
      string,
      {
        readonly faulty: Readonly<Record<string, GroupSummary>>;
        readonly control: Readonly<Record<string, GroupSummary>>;
      }
    >
  >;
  readonly contextEffects: {
    readonly faulty: Readonly<Record<string, ContextEffects>>;
    readonly control: Readonly<Record<string, ContextEffects>>;
    readonly controlByScenario: Readonly<Record<string, Readonly<Record<string, ContextEffects>>>>;
  };
  readonly comparisons: readonly Comparison[];
  readonly attribution: AttributionSummary;
  readonly intervalsReported: number;
}

function effectsByCondition(
  records: readonly ExecutionRecord[],
  ids: Set<string>,
  conditions: readonly Condition[],
): Record<string, ContextEffects> {
  return Object.fromEntries(
    conditions.map((c) => [
      c,
      effectsOf(records.filter((r) => ids.has(r.scenarioId) && r.condition === c)),
    ]),
  );
}

export function computeAggregates(
  config: BenchConfig,
  records: readonly ExecutionRecord[],
  evidenceScenarios: readonly EvidenceScenarioRecord[],
): Aggregates {
  const conditions = config.conditions;
  const byScenario: Record<string, Record<string, CellSummary>> = {};
  for (const s of config.scenarios) {
    byScenario[s.id] = {};
    for (const c of conditions)
      (byScenario[s.id] as Record<string, CellSummary>)[c] = summarize(
        records.filter((r) => r.scenarioId === s.id && r.condition === c),
      );
  }
  const idsOf = (pred: (s: BenchConfig["scenarios"][number]) => boolean): Set<string> =>
    new Set(config.scenarios.filter(pred).map((s) => s.id));
  const groupBy = (ids: Set<string>): Record<string, GroupSummary> =>
    Object.fromEntries(
      conditions.map((c) => [
        c,
        group(records.filter((r) => ids.has(r.scenarioId) && r.condition === c)),
      ]),
    );
  const families = [...new Set(config.scenarios.map((s) => s.family))].sort();
  const comparisons = COMPARISONS.map(([a, b]) => compare(config, records, a, b));
  return {
    byScenario,
    overall: Object.fromEntries(
      conditions.map((c) => [c, summarize(records.filter((r) => r.condition === c))]),
    ),
    byGroup: {
      faulty: groupBy(idsOf((s) => !s.control)),
      control: groupBy(idsOf((s) => s.control)),
    },
    byFamily: Object.fromEntries(families.map((f) => [f, groupBy(idsOf((s) => s.family === f))])),
    byMatchedFamily: Object.fromEntries(
      faultyFamilies(config).map((f) => [
        f,
        {
          faulty: groupBy(idsOf((s) => !s.control && s.family === f)),
          control: groupBy(idsOf((s) => s.control && matchedFamily(config, s) === f)),
        },
      ]),
    ),
    contextEffects: {
      faulty: effectsByCondition(
        records,
        idsOf((s) => !s.control),
        conditions,
      ),
      control: effectsByCondition(
        records,
        idsOf((s) => s.control),
        conditions,
      ),
      controlByScenario: Object.fromEntries(
        config.scenarios
          .filter((s) => s.control)
          .map((s) => [s.id, effectsByCondition(records, new Set([s.id]), conditions)]),
      ),
    },
    comparisons,
    attribution: attribution(evidenceScenarios),
    intervalsReported:
      comparisons.length * (config.scenarios.length + 2) +
      config.scenarios.length * conditions.length * 4,
  };
}
