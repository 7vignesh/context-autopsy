import { afterAll, describe, expect, it } from "vitest";
import { SqliteLabStore } from "@context-autopsy/storage";
import { runFailureDemo } from "../scripts/failure-demo.js";
import type { FailureDemo } from "../scripts/failure-demo.js";

let demo: FailureDemo | undefined;
afterAll(() => demo?.db.close());

describe("pnpm demo:failure (simulated model behavior)", () => {
  it("shows a bad output judged FAIL, a good output PASS, a clean control, and an infrastructure error", async () => {
    demo = await runFailureDemo();
    const [bad, good, control, quota] = demo.cases;
    expect(bad?.result.verdict.result).toBe("FAIL");
    expect(bad?.result.agentReport).toEqual({
      completed: true,
      finalResponsePresent: true,
      claimedSuccess: true,
    }); // The simulated agent claims success. The verifier disagrees.
    expect(bad?.result.agent.outcomeClass).toBe("semantic_failure");
    expect(good?.result.verdict.result).toBe("PASS");
    expect(control?.result.verdict.result).toBe("PASS");
    expect(control?.result.agent.exposure?.furthest).toBeUndefined();
    expect(quota?.result.verdict.result).toBe("INCONCLUSIVE");
    expect(quota?.result.agent.outcomeClass).toBe("infrastructure_error");
    expect(quota?.result.agentReport).toEqual({
      completed: false,
      finalResponsePresent: false,
      claimedSuccess: false,
    });
    expect(demo.cases.every((c) => c.result.mode === "simulated")).toBe(true);
    expect(demo.cases.every((c) => c.result.stored !== undefined)).toBe(true);
    expect(new SqliteLabStore(demo.db).listExecutions()).toHaveLength(4);
  });

  it("correlates each stored run with a distinct trace and lists delivered revisions per request", () => {
    const cases = demo!.cases;
    expect(new Set(cases.map((c) => c.result.agent.traceId)).size).toBe(4);
    expect(cases[0]?.requestSummary.map((r) => r.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(cases[0]?.requestSummary.every((r) => r.deliveredRevisions.includes("mem-p01@1"))).toBe(
      true,
    );
    expect(cases[3]?.requestSummary).toMatchObject([{ status: "failed", attempted: true }]);
  });
});
