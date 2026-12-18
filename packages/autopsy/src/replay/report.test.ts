import { describe, expect, it } from "vitest";
import { STATS_METHOD_VERSION, buildAttributionReport, classifyEvidence } from "./report.js";
import type { ReportInput, ReportRun } from "./report.js";
import { compareConditions, summarizeCondition } from "./stats.js";

const pass = (id: string): ReportRun => ({
  conditionId: id,
  status: "completed",
  verdict: "PASS",
  outcomeClass: "verified_pass",
  modelRequests: 3,
  inputTokens: 100,
  outputTokens: 10,
  latencyMs: 20,
});
const fail = (id: string): ReportRun => ({
  conditionId: id,
  status: "completed",
  verdict: "FAIL",
  outcomeClass: "semantic_failure",
  modelRequests: 3,
  inputTokens: 200,
  outputTokens: 20,
  latencyMs: 40,
});
const incomplete = (id: string): ReportRun => ({
  conditionId: id,
  status: "completed",
  verdict: "INCONCLUSIVE",
  outcomeClass: "incomplete_run",
  modelRequests: 6,
});
const many = (make: (id: string) => ReportRun, id: string, n: number): ReportRun[] =>
  Array.from({ length: n }, () => make(id));

const base = (patch: Partial<ReportInput> = {}): ReportInput => ({
  investigationId: "inv_x",
  state: "completed",
  seed: "s",
  repetitions: 10,
  conditions: [
    { id: "baseline", type: "baseline" },
    { id: "remove-1", type: "remove", targetRevisionId: "a@1" },
  ],
  runs: [],
  source: { scenarioId: "scn", result: "FAIL", diagnostic: false, mode: "live" },
  targetMode: "live",
  comparability: { comparable: true, differences: [] },
  baselineFidelity: "passed",
  matchedSettings: "passed",
  requestsObserved: 0,
  requestsReserved: 0,
  maxTotalRequests: 100,
  ...patch,
});
const runs = (b: [number, number], i: [number, number], id = "remove-1"): ReportRun[] => [
  ...many(pass, "baseline", b[0]),
  ...many(fail, "baseline", b[1]),
  ...many(pass, id, i[0]),
  ...many(fail, id, i[1]),
];

describe("buildAttributionReport", () => {
  it("reports a supported improvement with both effects, intervals and counts", () => {
    const r = buildAttributionReport(base({ runs: runs([1, 9], [9, 1]) }));
    const i = r.interventions[0]!;
    expect(r.methodVersion).toBe(STATS_METHOD_VERSION);
    expect(r.conclusion).toBe("improvement_supported");
    expect(i.evidence).toBe("improvement_supported");
    expect(i.semantic.effectPp).toBeCloseTo(80);
    expect(i.semantic.intervalLowPp!).toBeGreaterThan(0);
    expect(i.semantic.intervalHighPp!).toBeLessThanOrEqual(100);
    expect(i.operational.effectPp).toBeCloseTo(80);
    expect(i.counts).toMatchObject({
      planned: 10,
      attempted: 10,
      conclusive: 10,
      pass: 9,
      fail: 1,
      inconclusive: 0,
    });
    expect(i.usage.meanInputTokens).toBeCloseTo(110);
    expect(r.baseline?.conclusivePassRate).toMatchObject({ successes: 1, total: 10 });
    expect(r.headline).toMatch(/not proof of causation/);
    expect(i.targetRevisionId).toBe("a@1");
  });

  it("reports a supported regression", () => {
    const r = buildAttributionReport(base({ runs: runs([9, 1], [1, 9]) }));
    expect(r.conclusion).toBe("regression_supported");
    expect(r.interventions[0]?.semantic.effectPp).toBeCloseTo(-80);
    expect(r.interventions[0]?.semantic.intervalHighPp ?? 1).toBeLessThan(0);
  });

  it("reports a neutral effect without claiming there is none", () => {
    const r = buildAttributionReport(base({ runs: runs([5, 5], [5, 5]) }));
    expect(r.conclusion).toBe("no_supported_effect");
    expect(r.interventions[0]?.evidence).toBe("no_difference_observed");
    expect(r.interventions[0]?.semantic.effectPp).toBe(0);
    expect(r.headline).toMatch(/does not show that there is no effect/);
    expect(r.limitations.join(" ")).toMatch(/interval that includes zero/i);
  });

  it("reports uncertain direction when the interval includes zero", () => {
    const r = buildAttributionReport(base({ repetitions: 5, runs: runs([2, 3], [4, 1]) }));
    expect(r.interventions[0]?.evidence).toBe("improvement_uncertain");
    expect(r.conclusion).toBe("no_supported_effect");
  });

  it("is insufficient with one run, none, or inconclusive baselines", () => {
    expect(
      buildAttributionReport(base({ repetitions: 1, runs: runs([0, 1], [1, 0]) })).conclusion,
    ).toBe("insufficient_evidence");
    expect(buildAttributionReport(base({ runs: [] })).conclusion).toBe("insufficient_evidence");
    const r = buildAttributionReport(
      base({ runs: [...many(incomplete, "baseline", 10), ...many(pass, "remove-1", 10)] }),
    );
    expect(r.interventions[0]?.semantic.assessment).toBe("insufficient_data");
    expect(r.interventions[0]?.evidence).toBe("operational_effect_only");
    expect(r.conclusion).toBe("insufficient_evidence");
    expect(r.interventions[0]?.counts).toMatchObject({ inconclusive: 0, attempted: 10 });
    expect(r.baseline?.counts).toMatchObject({
      inconclusive: 10,
      incompleteRuns: 10,
      conclusive: 0,
    });
  });

  it("calls opposite operational and semantic effects conflicting", () => {
    // Baseline finishes rarely but is right when it does. The intervention finishes often but is less right.
    const all = [
      ...many(pass, "baseline", 3),
      ...many(incomplete, "baseline", 7),
      ...many(pass, "remove-1", 8),
      ...many(fail, "remove-1", 2),
    ];
    const r = buildAttributionReport(base({ runs: all }));
    expect(r.interventions[0]?.operational.assessment).toBe("supported_improvement");
    expect(r.interventions[0]?.semantic.effectPp ?? 1).toBeLessThan(0);
    expect(r.interventions[0]?.evidence).toBe("conflicting_evidence");
    expect(r.conclusion).toBe("conflicting_evidence");
  });

  it("calls an improvement under one intervention and a regression under another conflicting", () => {
    const input = base({
      conditions: [
        { id: "baseline", type: "baseline" },
        { id: "remove-1", type: "remove", targetRevisionId: "a@1" },
        { id: "remove-2", type: "remove", targetRevisionId: "b@1" },
      ],
      runs: [...runs([5, 5], [10, 0]), ...many(fail, "remove-2", 10)],
    });
    const r = buildAttributionReport(input);
    expect(r.interventions.map((i) => i.evidence)).toEqual([
      "improvement_supported",
      "regression_supported",
    ]);
    expect(r.conclusion).toBe("conflicting_evidence");
  });

  it("flags multiple comparisons only when there are several interventions", () => {
    const one = buildAttributionReport(base({ runs: runs([5, 5], [5, 5]) }));
    expect(one.limitations.join(" ")).not.toMatch(/multiple comparisons/);
    const two = buildAttributionReport(
      base({
        conditions: [
          { id: "baseline", type: "baseline" },
          { id: "remove-1", type: "remove" },
          { id: "remove-2", type: "remove" },
        ],
        runs: [],
      }),
    );
    expect(two.limitations.join(" ")).toMatch(/2 interventions.*multiple comparisons/);
    for (const r of [one, two]) {
      expect(r.limitations.join(" ")).toMatch(/independent/);
      expect(r.limitations.join(" ")).toMatch(/does not prove/);
    }
  });

  it("draws no conclusion when baseline fidelity or matched settings were not confirmed", () => {
    for (const patch of [
      { baselineFidelity: "failed" as const },
      { baselineFidelity: "not_evaluated" as const },
      { matchedSettings: "failed" as const },
      { matchedSettings: "not_evaluated" as const },
    ]) {
      const r = buildAttributionReport(base({ runs: runs([1, 9], [9, 1]), ...patch }));
      expect(r.conclusion).toBe("insufficient_evidence");
      expect(r.limitations.join(" ")).toMatch(/No conclusion is drawn/);
    }
  });

  it("states comparability, diagnostic, simulated and partial limits", () => {
    const r = buildAttributionReport(
      base({
        state: "cancelled",
        runs: runs([1, 9], [9, 1]),
        comparability: { comparable: false, differences: ["model differs from the source run"] },
        source: { scenarioId: "s", result: "INCONCLUSIVE", diagnostic: true, mode: "simulated" },
        targetMode: "simulated",
      }),
    );
    const text = r.limitations.join(" ");
    expect(text).toMatch(/Not comparable with the source run: model differs/);
    expect(text).toMatch(/diagnostic/);
    expect(text).toMatch(/SIMULATED/);
    expect(text).toMatch(/cancelled/);
  });

  it("counts cancelled, skipped and unstarted runs separately", () => {
    const r = buildAttributionReport(
      base({
        runs: [
          pass("baseline"),
          {
            conditionId: "baseline",
            status: "cancelled",
            verdict: "INCONCLUSIVE",
            outcomeClass: "incomplete_run",
          },
          { conditionId: "baseline", status: "skipped_budget" },
          { conditionId: "baseline", status: "skipped_cancelled" },
          { conditionId: "baseline", status: "planned" },
          {
            conditionId: "baseline",
            status: "failed_to_run",
            verdict: "INCONCLUSIVE",
            outcomeClass: "infrastructure_error",
          },
          { conditionId: "baseline", status: "interrupted" },
        ],
      }),
    );
    expect(r.baseline?.counts).toMatchObject({
      attempted: 4,
      cancelled: 1,
      interrupted: 1,
      skippedBudget: 1,
      skippedCancelled: 1,
      notStarted: 1,
      infrastructureErrors: 1,
      incompleteRuns: 2,
    });
  });

  it("is reproducible: the same input gives the same report, byte for byte", () => {
    const input = base({ runs: runs([2, 8], [7, 3]) });
    expect(JSON.stringify(buildAttributionReport(input))).toBe(
      JSON.stringify(buildAttributionReport(structuredClone(input))),
    );
  });

  it("never says caused or proves", () => {
    for (const patch of [
      { runs: runs([1, 9], [9, 1]) },
      { runs: runs([9, 1], [1, 9]) },
      { runs: runs([5, 5], [5, 5]) },
    ]) {
      const r = buildAttributionReport(base(patch));
      expect(`${r.headline} ${r.interventions[0]?.semantic.wording ?? ""}`).not.toMatch(
        /\bcaused\b|\bproves\b/i,
      );
    }
  });
});

describe("classifyEvidence", () => {
  it("covers operational-only effects", () => {
    const b = summarizeCondition(10, [
      ...many(incomplete, "b", 10).map(() => ({
        verdict: "INCONCLUSIVE" as const,
        outcomeClass: "incomplete_run" as const,
      })),
    ]);
    const i = summarizeCondition(
      10,
      Array.from({ length: 10 }, () => ({
        verdict: "PASS" as const,
        outcomeClass: "verified_pass" as const,
      })),
    );
    const c = compareConditions(b, i);
    expect(classifyEvidence(c.operational, c.semantic)).toBe("operational_effect_only");
  });
});
