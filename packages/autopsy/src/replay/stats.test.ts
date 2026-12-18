import { describe, expect, it } from "vitest";
import {
  compareConditions,
  describeAssessment,
  newcombe,
  summarizeCondition,
  wilson,
} from "./stats.js";
import type { RunSample } from "./stats.js";

const pass: RunSample = {
  verdict: "PASS",
  outcomeClass: "verified_pass",
  latencyMs: 10,
  inputTokens: 100,
  outputTokens: 10,
  modelRequests: 3,
};
const fail: RunSample = {
  verdict: "FAIL",
  outcomeClass: "semantic_failure",
  latencyMs: 20,
  inputTokens: 200,
  outputTokens: 30,
  modelRequests: 3,
};
const incomplete: RunSample = {
  verdict: "INCONCLUSIVE",
  outcomeClass: "incomplete_run",
  modelRequests: 6,
};
const infra: RunSample = {
  verdict: "INCONCLUSIVE",
  outcomeClass: "infrastructure_error",
  modelRequests: 1,
};
const many = (sample: RunSample, n: number): RunSample[] => Array.from({ length: n }, () => sample);

describe("wilson", () => {
  it("matches published values", () => {
    const w = wilson(8, 10)!;
    expect(w.low).toBeCloseTo(0.4902, 3);
    expect(w.high).toBeCloseTo(0.9433, 3);
    expect(wilson(0, 10)!.low).toBeCloseTo(0, 10);
    expect(wilson(0, 10)!.high).toBeCloseTo(0.2775, 3);
    expect(wilson(10, 10)!.low).toBeCloseTo(0.7225, 3);
    expect(wilson(10, 10)!.high).toBeCloseTo(1, 10);
    expect(wilson(1, 1)!.low).toBeCloseTo(0.2065, 3);
  });
  it("has no interval without trials", () => {
    expect(wilson(0, 0)).toBeUndefined();
  });
});

describe("newcombe", () => {
  it("matches the worked example from the original paper (56/70 vs 48/80)", () => {
    const a = summarizeCondition(70, [...many(pass, 56), ...many(fail, 14)]).conclusivePassRate;
    const b = summarizeCondition(80, [...many(pass, 48), ...many(fail, 32)]).conclusivePassRate;
    const d = newcombe(a, b)!;
    expect(d.effectPp).toBeCloseTo(20, 5);
    expect(d.intervalPp.low).toBeCloseTo(5.24, 1);
    expect(d.intervalPp.high).toBeCloseTo(33.39, 1);
  });
});

describe("summarizeCondition", () => {
  it("counts verdicts and separates operational from conclusive pass rates", () => {
    const s = summarizeCondition(10, [...many(pass, 4), ...many(fail, 2), incomplete, infra]);
    expect(s).toMatchObject({
      planned: 10,
      attempted: 8,
      completed: 6,
      pass: 4,
      fail: 2,
      inconclusive: 2,
      incompleteRuns: 1,
      infrastructureErrors: 1,
      totalModelRequests: 4 * 3 + 2 * 3 + 6 + 1,
    });
    expect(s.operationalPassRate.rate).toBeCloseTo(4 / 8);
    expect(s.conclusivePassRate.rate).toBeCloseTo(4 / 6);
    expect(s.meanLatencyMs).toBeCloseTo((4 * 10 + 2 * 20) / 6);
  });

  it("handles N=0", () => {
    const s = summarizeCondition(0, []);
    expect(s.attempted).toBe(0);
    expect(s.operationalPassRate).toEqual({
      successes: 0,
      total: 0,
      rate: undefined,
      interval: undefined,
    });
    expect(s.meanLatencyMs).toBeUndefined();
  });

  it("handles N=1, zero successes, zero failures and all-inconclusive", () => {
    expect(summarizeCondition(1, [pass]).conclusivePassRate.rate).toBe(1);
    expect(summarizeCondition(3, many(fail, 3)).conclusivePassRate.rate).toBe(0);
    expect(summarizeCondition(3, many(pass, 3)).conclusivePassRate.rate).toBe(1);
    const none = summarizeCondition(3, many(incomplete, 3));
    expect(none.conclusivePassRate.rate).toBeUndefined();
    expect(none.operationalPassRate.rate).toBe(0);
    expect(none.inconclusive).toBe(3);
  });

  it("reports a partial investigation with fewer attempts than planned", () => {
    const s = summarizeCondition(10, many(pass, 4));
    expect(s.planned).toBe(10);
    expect(s.attempted).toBe(4);
  });
});

describe("compareConditions", () => {
  const stats = (samples: RunSample[], planned = samples.length) =>
    summarizeCondition(planned, samples);

  it("supports an improvement only when the interval excludes no change", () => {
    const c = compareConditions(
      stats([...many(pass, 2), ...many(fail, 18)]),
      stats([...many(pass, 18), ...many(fail, 2)]),
    );
    expect(c.semantic.assessment).toBe("supported_improvement");
    expect(c.semantic.effectPp).toBeCloseTo(80);
    expect(c.semantic.intervalPp!.low).toBeGreaterThan(0);
  });

  it("calls a small difference uncertain", () => {
    const c = compareConditions(
      stats([...many(pass, 2), ...many(fail, 3)]),
      stats([...many(pass, 4), fail]),
    );
    expect(c.semantic.assessment).toBe("observed_improvement_uncertain");
    expect(describeAssessment(c.semantic.assessment)).toMatch(/includes no change/);
  });

  it("reports a null effect honestly", () => {
    const c = compareConditions(
      stats([...many(pass, 5), ...many(fail, 5)]),
      stats([...many(pass, 5), ...many(fail, 5)]),
    );
    expect(c.semantic.assessment).toBe("no_difference_observed");
    expect(c.semantic.effectPp).toBe(0);
  });

  it("reports a decline, supported and uncertain", () => {
    const worse = compareConditions(
      stats([...many(pass, 18), ...many(fail, 2)]),
      stats([...many(pass, 2), ...many(fail, 18)]),
    );
    expect(worse.semantic.assessment).toBe("supported_decline");
    expect(worse.semantic.effectPp).toBeLessThan(0);
    const slight = compareConditions(
      stats([...many(pass, 4), fail]),
      stats([...many(pass, 2), ...many(fail, 3)]),
    );
    expect(slight.semantic.assessment).toBe("observed_decline_uncertain");
  });

  it("is insufficient with N=1, N=0 or fewer than three conclusive runs a side", () => {
    expect(compareConditions(stats([fail]), stats([pass])).semantic.assessment).toBe(
      "insufficient_data",
    );
    expect(compareConditions(stats([]), stats([])).semantic.assessment).toBe("insufficient_data");
    expect(compareConditions(stats([pass, fail]), stats([pass, pass])).semantic.assessment).toBe(
      "insufficient_data",
    );
  });

  it("does not compare when one side is all inconclusive, and says so", () => {
    const c = compareConditions(stats(many(incomplete, 4)), stats([...many(pass, 4)]));
    expect(c.semantic.assessment).toBe("insufficient_data");
    expect(c.semantic.effectPp).toBeUndefined();
    expect(c.caveats.join(" ")).toMatch(/no conclusive runs/);
    // Operationally the unfinished runs still count as not passing.
    expect(c.operational.effectPp).toBeCloseTo(100);
  });

  it("separates an operational effect from a semantic one", () => {
    // The intervention finishes more often but is no more correct when it finishes.
    const baseline = stats([...many(incomplete, 6), ...many(pass, 2), ...many(fail, 2)]);
    const intervention = stats([...many(pass, 5), ...many(fail, 5)]);
    const c = compareConditions(baseline, intervention);
    expect(c.operational.effectPp).toBeCloseTo(30);
    expect(c.semantic.effectPp).toBeCloseTo(0);
    expect(c.semantic.assessment).toBe("no_difference_observed");
  });

  it("flags partial investigations and inconclusive runs", () => {
    const c = compareConditions(stats(many(pass, 3), 5), stats([...many(pass, 3), incomplete], 5));
    expect(c.caveats.join(" ")).toMatch(/partial/);
    expect(c.caveats.join(" ")).toMatch(/inconclusive/);
  });

  it("never uses the word cause or proof in its wording", () => {
    for (const a of [
      "supported_improvement",
      "supported_decline",
      "observed_improvement_uncertain",
      "observed_decline_uncertain",
      "no_difference_observed",
      "insufficient_data",
    ] as const) {
      expect(describeAssessment(a)).not.toMatch(/\bproves?\b(?! causation)|\bcaused\b/i);
    }
  });
});
