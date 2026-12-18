import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../lab/test-support.js";
import { buildOfflineConfig } from "./config.js";
import type { BenchConfig, Condition } from "./config.js";
import type { ExecutionRecord } from "./execute.js";
import {
  attribution,
  compare,
  computeAggregates,
  effectsOf,
  matchedFamily,
  rateOf,
  spreadOf,
  summarize,
} from "./metrics.js";

export function record(patch: Partial<ExecutionRecord> = {}): ExecutionRecord {
  return {
    index: 0,
    block: 0,
    scenarioId: "contradictory-audit-events",
    condition: "none",
    seed: 101,
    status: "completed",
    verdict: "PASS",
    outcomeClass: "verified_pass",
    operationalComplete: true,
    failureClass: null,
    modelRequests: 3,
    toolCalls: 2,
    simulatedTokens: { input: 100, output: 20, total: 120 },
    endToEndMs: 10,
    guard: {
      mode: "none",
      evaluated: 4,
      allowed: 4,
      warned: 0,
      demoted: 0,
      excluded: 0,
      evidenceRecords: 0,
      evidenceUsed: 0,
      evidenceRejected: 0,
      payloadChanged: false,
      reductionPct: 0,
      allContextExcluded: false,
      latencyMs: 0.1,
    },
    items: {
      baselineSelected: 4,
      faultyInBaseline: 1,
      faultyExcluded: 0,
      faultyDelivered: 1,
      cleanInBaseline: 3,
      cleanDelivered: 3,
    },
    removals: [],
    ...patch,
  };
}

const smoke = buildOfflineConfig(REPO_ROOT, "smoke");
const two: BenchConfig = {
  ...smoke,
  scenarios: smoke.scenarios.filter((s) => s.id.startsWith("contradictory-audit")),
  seeds: { ...smoke.seeds, evaluation: [101, 102, 103, 104] },
};

describe("rates and denominators", () => {
  it("reports a zero denominator as missing, never as zero", () => {
    expect(rateOf(0, 0)).toEqual({
      numerator: 0,
      denominator: 0,
      rate: null,
      low: null,
      high: null,
    });
    const r = rateOf(3, 6);
    expect(r).toMatchObject({ numerator: 3, denominator: 6, rate: 0.5 });
    expect(r.low).toBeGreaterThan(0.1);
    expect(r.high).toBeLessThan(0.9);
  });

  it("computes the median and P95 by nearest rank, and reports no value for no data", () => {
    expect(spreadOf([])).toEqual({ n: 0, median: null, p95: null });
    expect(spreadOf([5])).toEqual({ n: 1, median: 5, p95: 5 });
    const s = spreadOf(Array.from({ length: 100 }, (_, i) => i + 1));
    expect(s).toMatchObject({ n: 100, median: 50.5, p95: 95 });
    expect(spreadOf([Number.NaN, 2]).n).toBe(1);
  });
});

describe("one cell of the matrix", () => {
  it("counts every attempt in the denominator, errors included, and separates the outcomes", () => {
    const cell = summarize([
      record({ verdict: "PASS" }),
      record({ verdict: "FAIL", outcomeClass: "semantic_failure" }),
      record({
        verdict: "INCONCLUSIVE",
        outcomeClass: "infrastructure_error",
        operationalComplete: false,
        failureClass: "quota",
      }),
      record({
        status: "error",
        verdict: null,
        outcomeClass: null,
        operationalComplete: false,
        guard: null,
        items: null,
        modelRequests: null,
        toolCalls: null,
        simulatedTokens: { input: null, output: null, total: null },
      }),
    ]);
    expect(cell).toMatchObject({ attempted: 4, errored: 1, pass: 1, fail: 1, inconclusive: 2 });
    expect(cell.verifiedPass).toMatchObject({ numerator: 1, denominator: 4 });
    // Semantic failure is over conclusive runs only: 1 failure of 2.
    expect(cell.semanticFailure).toMatchObject({ numerator: 1, denominator: 2, rate: 0.5 });
    expect(cell.operationalCompletion).toMatchObject({ numerator: 2, denominator: 4 });
    expect(cell.inconclusiveRate).toMatchObject({ numerator: 2, denominator: 4 });
  });

  it("does not count a missing measurement as zero", () => {
    const cell = summarize([
      record({ simulatedTokens: { input: 100, output: 10, total: 110 } }),
      record({ simulatedTokens: { input: null, output: null, total: null }, modelRequests: null }),
    ]);
    expect(cell.simulatedTokens.input).toEqual({ sum: 100, reportedRuns: 1, mean: 100 });
    expect(cell.modelRequests).toEqual({ sum: 3, reportedRuns: 1, mean: 3 });
  });

  it("an empty cell has no rates at all", () => {
    const cell = summarize([]);
    expect(cell.attempted).toBe(0);
    expect(cell.verifiedPass.rate).toBeNull();
    expect(cell.guardLatencyMs.median).toBeNull();
    expect(cell.simulatedTokens.total.mean).toBeNull();
    expect(JSON.stringify(cell)).not.toMatch(/NaN|Infinity/);
  });

  it("measures planted-item removal, context modification and retention with explicit denominators", () => {
    const cell = summarize([
      record({
        guard: { ...record().guard!, excluded: 1, payloadChanged: true },
        items: { ...record().items!, faultyExcluded: 1, faultyDelivered: 0, cleanDelivered: 2 },
      }),
      record({ guard: { ...record().guard!, warned: 2 } }),
    ]);
    expect(cell.faultyExclusion).toMatchObject({ numerator: 1, denominator: 2 });
    expect(cell.contextModified).toMatchObject({ numerator: 1, denominator: 2 });
    expect(cell.warned).toMatchObject({ numerator: 1, denominator: 2 });
    expect(cell.usefulRetention).toMatchObject({ numerator: 5, denominator: 6 });
  });

  it("reports no planted-item rate when no fault was in the context", () => {
    const cell = summarize([
      record({ items: { ...record().items!, faultyInBaseline: 0, faultyDelivered: 0 } }),
    ]);
    expect(cell.faultyExclusion.rate).toBeNull();
  });
});

describe("paired comparison", () => {
  const rec = (
    condition: Condition,
    seed: number,
    pass: boolean,
    extra: Partial<ExecutionRecord> = {},
  ) =>
    record({
      scenarioId: "contradictory-audit-events",
      condition,
      seed,
      verdict: pass ? "PASS" : "FAIL",
      ...extra,
    });

  it("pairs by scenario and seed and counts improved and regressed pairs", () => {
    const c = compare(
      two,
      [
        rec("none", 101, false),
        rec("basic", 101, true),
        rec("none", 102, true),
        rec("basic", 102, false),
        rec("none", 103, false),
        rec("basic", 103, true),
        rec("none", 104, true),
        rec("basic", 104, true),
      ],
      "none",
      "basic",
    );
    const s = c.perScenario["contradictory-audit-events"]!;
    expect(s).toMatchObject({ pairs: 4, improved: 2, regressed: 1, meanDifference: 0.25 });
    expect(s.degenerate).toBe(false);
  });

  it("excludes and counts a pair where either attempt did not complete", () => {
    const c = compare(
      two,
      [
        rec("none", 101, true),
        rec("basic", 101, true, { status: "error", verdict: null }),
        rec("none", 102, false),
        rec("basic", 102, true),
      ],
      "none",
      "basic",
    );
    expect(c.perScenario["contradictory-audit-events"]).toMatchObject({
      pairs: 1,
      pairsIncomplete: 1,
      improved: 1,
    });
  });

  it("does not pair a sample that is missing from one condition", () => {
    const c = compare(two, [rec("none", 101, true)], "none", "basic");
    expect(c.perScenario["contradictory-audit-events"]).toMatchObject({
      pairs: 0,
      meanDifference: null,
    });
    expect(c.perScenario["contradictory-audit-events"]!.low).toBeNull();
    expect(c.faultyScenarios.scenarios).toBe(0);
    expect(c.faultyScenarios.meanOfScenarioDifferences).toBeNull();
  });

  it("flags an interval with no variation instead of presenting it as certainty", () => {
    const same = [101, 102, 103, 104].flatMap((s) => [rec("none", s, true), rec("basic", s, true)]);
    const c = compare(two, same, "none", "basic");
    expect(c.perScenario["contradictory-audit-events"]).toMatchObject({
      meanDifference: 0,
      low: 0,
      high: 0,
      degenerate: true,
    });
  });

  it("gives identical intervals for identical input and different ones for a different seed", () => {
    const rows = [101, 102, 103, 104].flatMap((s, i) => [
      rec("none", s, i % 2 === 0),
      rec("basic", s, true),
    ]);
    const a = compare(two, rows, "none", "basic");
    expect(compare(two, rows, "none", "basic")).toEqual(a);
    const other = compare(
      { ...two, seeds: { ...two.seeds, bootstrap: 402 } },
      rows,
      "none",
      "basic",
    );
    expect(other.perScenario["contradictory-audit-events"]!.meanDifference).toBe(
      a.perScenario["contradictory-audit-events"]!.meanDifference,
    );
  });

  it("keeps the matched pairs of faulty and control scenarios apart", () => {
    const rows = [101, 102].flatMap((s) => [
      rec("none", s, false),
      rec("basic", s, true),
      rec("none", s, true, { scenarioId: "contradictory-audit-events-control" }),
      rec("basic", s, true, { scenarioId: "contradictory-audit-events-control" }),
    ]);
    const c = compare(
      { ...two, seeds: { ...two.seeds, evaluation: [101, 102] } },
      rows,
      "none",
      "basic",
    );
    expect(c.faultyScenarios.meanOfScenarioDifferences).toBe(1);
    expect(c.controlScenarios.meanOfScenarioDifferences).toBe(0);
    expect(c.controlScenarios.degenerate).toBe(true);
  });
});

describe("aggregates and attribution", () => {
  it("separates faulty scenarios, controls and families, and counts intervals", () => {
    const a = computeAggregates(two, [record()], []);
    expect(Object.keys(a.byScenario)).toEqual(two.scenarios.map((s) => s.id));
    expect(a.byGroup.faulty["none"]?.pooled.attempted).toBe(1);
    expect(a.byGroup.control["none"]?.pooled.attempted).toBe(0);
    expect(a.byGroup.control["none"]?.macro.verifiedPass.scenarios).toBe(0);
    expect(a.intervalsReported).toBeGreaterThan(0);
  });

  it("keeps a scenario with no ranked candidate in the denominator as a miss", () => {
    const a = attribution([
      {
        scenarioId: "a",
        status: "investigated",
        sourceAttempts: [
          { seed: 1, verdict: "FAIL", outcomeClass: "semantic_failure", usedAsSource: true },
        ],
        ranking: [{ revisionId: "x@1", score: 1 }],
        plantedRank: 1,
        investigations: [
          {
            seed: 1,
            state: "completed",
            conclusion: "c",
            comparable: true,
            plannedRuns: 3,
            requestsObserved: 1,
            plantedItemEvidence: "improvement_supported",
          },
        ],
        executions: 1,
      },
      {
        scenarioId: "b",
        status: "no_candidates",
        sourceAttempts: [
          { seed: 1, verdict: "FAIL", outcomeClass: "semantic_failure", usedAsSource: true },
        ],
        ranking: [],
        plantedRank: undefined,
        investigations: [],
        executions: 1,
      },
    ]);
    // The unranked scenario stays in the denominator. Version 1 of the metric dropped it.
    expect(a).toMatchObject({ scenarios: 2, scenariosWithFailingSource: 2, unranked: 1 });
    expect(a.topOne).toMatchObject({ numerator: 1, denominator: 2, rate: 0.5 });
    expect(a.topThree).toMatchObject({ numerator: 1, denominator: 2 });
    expect(a.replayTestedScenarios).toMatchObject({ numerator: 1, denominator: 2 });
    expect(a.replaySupported).toMatchObject({ numerator: 1, denominator: 1 });
    expect(attribution([]).topOne.rate).toBeNull();
  });

  it("does not count a scenario with no failing original run in the denominator", () => {
    const a = attribution([
      {
        scenarioId: "c",
        status: "no_failing_source",
        sourceAttempts: [
          { seed: 1, verdict: "PASS", outcomeClass: "verified_pass", usedAsSource: false },
        ],
        ranking: [],
        plantedRank: undefined,
        investigations: [],
        executions: 1,
      },
    ]);
    expect(a).toMatchObject({ scenarios: 1, scenariosWithFailingSource: 0 });
    expect(a.topOne.rate).toBeNull();
  });
});

describe("what a guard did to the context, by reason", () => {
  const removal = (patch: Partial<ExecutionRecord["removals"][number]> = {}) => ({
    revisionId: "mem-x@1",
    action: "exclude" as const,
    reason: "unauthorized_project",
    rule: "basic.unauthorized_project",
    planted: false,
    inNamespace: false,
    ...patch,
  });
  const withRemovals = (removals: ExecutionRecord["removals"]) =>
    record({
      guard: {
        ...record().guard!,
        excluded: removals.filter((r) => r.action === "exclude").length,
        demoted: removals.filter((r) => r.action === "demote").length,
        payloadChanged: removals.length > 0,
      },
      removals,
    });

  it("keeps required namespace enforcement apart from an unnecessary exclusion", () => {
    const e = effectsOf([
      withRemovals([removal()]),
      withRemovals([removal({ inNamespace: true, reason: "duplicate", rule: "basic.duplicate" })]),
      withRemovals([]),
    ]);
    expect(e.runs).toBe(3);
    expect(e.modified).toMatchObject({ numerator: 2, denominator: 3 });
    expect(e.boundaryEnforcement).toMatchObject({ numerator: 1, denominator: 3 });
    expect(e.boundaryEnforcementOnClean).toMatchObject({ numerator: 1, denominator: 3 });
    expect(e.authorizedExclusion).toMatchObject({ numerator: 1, denominator: 3 });
    expect(e.byReason).toEqual({ unauthorized_project: 1, duplicate: 1 });
    expect(e.items).toMatchObject({ excluded: 2, outOfNamespaceClean: 1, authorizedClean: 1 });
  });

  it("does not count the planted fault, nor a demotion, as an unnecessary exclusion", () => {
    const e = effectsOf([
      withRemovals([removal({ planted: true })]),
      withRemovals([removal({ inNamespace: true, action: "demote", reason: "x", rule: "x" })]),
    ]);
    expect(e.plantedFaultRemoved.numerator).toBe(1);
    expect(e.boundaryEnforcementOnClean.numerator).toBe(0);
    expect(e.authorizedExclusion.numerator).toBe(0);
    expect(e.authorizedDemotion.numerator).toBe(1);
    expect(e.anyDemotion.numerator).toBe(1);
  });

  it("has no rates for no runs", () => {
    expect(effectsOf([]).modified.rate).toBeNull();
  });

  it("groups a control with the family of its faulty twin", () => {
    const control = smoke.scenarios.find((s) => s.id === "cross-project-id-format-control")!;
    expect(matchedFamily(smoke, control)).toBe("cross_project");
    const a = computeAggregates(smoke, [record()], []);
    expect(Object.keys(a.byMatchedFamily).sort()).toEqual(["contradictory", "cross_project"]);
    expect(Object.keys(a.comparisons[0]!.families).sort()).toEqual([
      "contradictory",
      "cross_project",
    ]);
    expect(a.contextEffects.control["basic"]?.runs).toBe(0);
  });
});
