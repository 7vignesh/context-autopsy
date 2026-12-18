import { describe, expect, it } from "vitest";
import { MAX_RUN_REQUESTS, planInvestigation } from "./plan.js";
import type { PlanInput } from "./plan.js";

const input = (patch: Partial<PlanInput> = {}): PlanInput => ({
  conditions: [
    { id: "baseline", spec: { type: "baseline" } },
    { id: "remove-1", spec: { type: "remove", revisionId: "a@1" } },
    { id: "remove-2", spec: { type: "remove", revisionId: "b@1" } },
  ],
  repetitions: 4,
  seed: "seed-1",
  perRunRequestCap: 6,
  maxTotalRequests: 100,
  ...patch,
});

describe("planInvestigation", () => {
  it("plans N fresh baseline runs and N runs of each intervention", () => {
    const plan = planInvestigation(input());
    expect(plan.plannedRuns).toBe(12);
    for (const id of ["baseline", "remove-1", "remove-2"]) {
      const runs = plan.schedule.filter((r) => r.conditionId === id);
      expect(runs.map((r) => r.repetition).sort()).toEqual([1, 2, 3, 4]);
    }
    expect(plan.schedule.map((r) => r.index)).toEqual([...Array(12).keys()]);
  });

  it("is reproducible from the seed and differs for another seed", () => {
    expect(planInvestigation(input()).schedule).toEqual(planInvestigation(input()).schedule);
    const other = planInvestigation(
      input({ seed: "seed-2", repetitions: 20, maxTotalRequests: 1000 }),
    ).schedule;
    const same = planInvestigation(input({ repetitions: 20, maxTotalRequests: 1000 })).schedule;
    expect(other.map((r) => r.conditionId)).not.toEqual(same.map((r) => r.conditionId));
  });

  it("randomizes the order inside each round", () => {
    const plan = planInvestigation(input({ repetitions: 30, maxTotalRequests: 1000 }));
    const firsts = new Set<string>();
    for (let round = 0; round < 30; round += 1)
      firsts.add(plan.schedule[round * 3]?.conditionId ?? "");
    expect(firsts.size).toBeGreaterThan(1);
    // Every round holds one run of every condition, so a cut schedule stays balanced.
    for (let round = 0; round < 30; round += 1) {
      const ids = plan.schedule.slice(round * 3, round * 3 + 3).map((r) => r.conditionId);
      expect(new Set(ids).size).toBe(3);
    }
  });

  it("reports the dry-run numbers", () => {
    const plan = planInvestigation(input({ perRunRequestCap: 4, maxTotalRequests: 100 }));
    expect(plan).toMatchObject({
      plannedRuns: 12,
      fundedRuns: 12,
      maxPossibleRequests: 48,
      underfunded: false,
    });
  });

  it("rejects a total cap that cannot fund the plan unless a partial plan is allowed", () => {
    expect(() => planInvestigation(input({ maxTotalRequests: 30 }))).toThrowError(/funds 5 of 12/);
    const plan = planInvestigation(input({ maxTotalRequests: 30, allowPartial: true }));
    expect(plan.fundedRuns).toBe(5);
    expect(plan.maxPossibleRequests).toBe(30);
    expect(plan.underfunded).toBe(true);
    expect(() => planInvestigation(input({ maxTotalRequests: 5, allowPartial: true }))).toThrow(
      /cannot fund a single run/,
    );
  });

  it("never allows more than the six-request per-run ceiling", () => {
    expect(MAX_RUN_REQUESTS).toBe(6);
    expect(() => planInvestigation(input({ perRunRequestCap: 7 }))).toThrow();
    expect(() => planInvestigation(input({ perRunRequestCap: 0 }))).toThrow();
  });

  it.each([
    ["no repetitions", { repetitions: 0 }],
    ["too many repetitions", { repetitions: 51 }],
    ["fractional repetitions", { repetitions: 1.5 }],
    ["no total cap", { maxTotalRequests: 0 }],
    ["empty seed", { seed: "" }],
    ["only a baseline", { conditions: [{ id: "baseline", spec: { type: "baseline" as const } }] }],
    [
      "two baselines",
      {
        conditions: [
          { id: "baseline", spec: { type: "baseline" as const } },
          { id: "again", spec: { type: "baseline" as const } },
        ],
      },
    ],
    [
      "no baseline",
      {
        conditions: [
          { id: "one", spec: { type: "remove" as const, revisionId: "a@1" } },
          { id: "two", spec: { type: "remove" as const, revisionId: "b@1" } },
        ],
      },
    ],
    [
      "duplicate IDs",
      {
        conditions: [
          { id: "baseline", spec: { type: "baseline" as const } },
          { id: "baseline", spec: { type: "remove" as const, revisionId: "a@1" } },
        ],
      },
    ],
  ])("rejects %s", (_name, patch) => {
    expect(() => planInvestigation(input(patch))).toThrowError(
      expect.objectContaining({ code: "invalid_input" }) as Error,
    );
  });
});
