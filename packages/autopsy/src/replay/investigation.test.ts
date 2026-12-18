import { readdir } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { dynamicScriptedModel, quotaError } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { simulatedResponses } from "../lab/simulated.js";
import {
  InvestigationPersistenceError,
  runInvestigation,
  removalConditions,
} from "./investigation.js";
import type {
  InvestigationOptions,
  InvestigationResult,
  InvestigationRun,
  InvestigationSink,
} from "./investigation.js";
import { planInvestigation } from "./plan.js";
import type { PlanInput } from "./plan.js";
import { rankCandidates } from "./suspicion.js";
import { SCENARIO_ID, cleanupDirs, makeSource, telemetry, tempParent } from "./test-support.js";
import type { SourceFixture } from "./test-support.js";

afterEach(cleanupDirs);

/** SIMULATED: follows the context it is given. A prompt with the planted memory gets the bad patch. */
const followsContext = () =>
  dynamicScriptedModel((request) => {
    const bad = request.promptText.includes("upper snake case");
    const script = simulatedResponses(SCENARIO_ID, bad ? "bad" : "good");
    return script[Math.min(request.requestNumber - 1, script.length - 1)] as ScriptedResponse;
  });

const CONDITIONS: PlanInput["conditions"] = [
  { id: "baseline", spec: { type: "baseline" } },
  { id: "remove-wrong", spec: { type: "remove", revisionId: "mem-u02@1" } },
  { id: "remove-other", spec: { type: "remove", revisionId: "dec-u01@1" } },
];

function planFor(fx: SourceFixture, patch: Partial<PlanInput> = {}) {
  return planInvestigation({
    conditions: CONDITIONS,
    repetitions: 3,
    seed: "s",
    perRunRequestCap: fx.target.budgets.maxModelCalls,
    maxTotalRequests: 200,
    ...patch,
  });
}

async function investigate(
  fx: SourceFixture,
  patch: Partial<InvestigationOptions> = {},
  planPatch: Partial<PlanInput> = {},
): Promise<{ result: InvestigationResult; parent: string }> {
  const parent = await tempParent();
  const result = await runInvestigation({
    loaded: fx.loaded,
    source: fx.loadedSource.source,
    plan: planFor(fx, planPatch),
    target: fx.target,
    createModel: followsContext,
    telemetry,
    resultsDb: fx.db,
    tempParent: parent,
    ...patch,
  });
  return { result, parent };
}

const countRuns = (fx: SourceFixture): number => fx.db.all("SELECT run_id FROM agent_runs").length;

describe("runInvestigation", () => {
  it("runs N fresh repetitions per condition and does not count the source as a baseline", async () => {
    const fx = await makeSource();
    const before = JSON.stringify(
      fx.db.all("SELECT * FROM assembly_snapshots WHERE run_id = ?", [fx.run.agent.runId]),
    );
    const { result, parent } = await investigate(fx);
    expect(result.state).toBe("completed");
    expect(result.runs).toHaveLength(9);
    expect(result.runs.every((r) => r.status === "completed")).toBe(true);
    const ids = result.runs.map((r) => r.replayRunId);
    expect(new Set(ids).size).toBe(9);
    expect(ids).not.toContain(fx.run.agent.runId);

    const by = Object.fromEntries(result.conditions.map((c) => [c.conditionId, c]));
    expect(by["baseline"]?.stats).toMatchObject({ planned: 3, attempted: 3, fail: 3, pass: 0 });
    expect(by["remove-wrong"]?.stats).toMatchObject({ attempted: 3, pass: 3, fail: 0 });
    expect(by["remove-other"]?.stats).toMatchObject({ attempted: 3, pass: 0, fail: 3 });
    expect(by["remove-wrong"]?.comparison?.semantic.assessment).toBe("supported_improvement");
    expect(by["remove-wrong"]?.comparison?.semantic.effectPp).toBeCloseTo(100);
    expect(by["remove-other"]?.comparison?.semantic.assessment).toBe("no_difference_observed");
    expect(by["baseline"]?.comparison).toBeUndefined();

    expect(result.baselineFidelity).toBe("passed");
    expect(result.matchedSettings).toBe("passed");
    expect(result.requestsCharged).toBeLessThanOrEqual(result.maxTotalRequests);
    expect(result.notes.join(" ")).toMatch(/SIMULATED/);
    expect(result.notes.join(" ")).toMatch(/not counted as a baseline/);
    expect(await readdir(parent)).toEqual([]);
    expect(
      JSON.stringify(
        fx.db.all("SELECT * FROM assembly_snapshots WHERE run_id = ?", [fx.run.agent.runId]),
      ),
    ).toBe(before);
  });

  it("gives every run its own run, conversation and snapshot, with identical settings", async () => {
    const fx = await makeSource();
    const { result } = await investigate(fx);
    const rows = fx.db.all(
      "SELECT run_id, conversation_id, provider, model FROM agent_runs WHERE run_id != ?",
      [fx.run.agent.runId],
    );
    expect(new Set(rows.map((r) => r["conversation_id"])).size).toBe(9);
    expect(new Set(rows.map((r) => `${String(r["provider"])}/${String(r["model"])}`)).size).toBe(1);
    expect(new Set(result.runs.map((r) => r.snapshotId)).size).toBe(9);
    // Baseline runs delivered the source payload; interventions did not.
    for (const run of result.runs) {
      const same = run.payloadHash === fx.loadedSource.source.snapshot.payloadHash;
      expect(same).toBe(run.conditionId === "baseline");
    }
  });

  it("never stores ground-truth labels for replay runs", async () => {
    const fx = await makeSource();
    await investigate(fx);
    const replays = fx.db.all(
      "SELECT faulty_revision_ids_json, fault_exposure FROM lab_executions WHERE run_id != ?",
      [fx.run.agent.runId],
    );
    expect(replays).toHaveLength(9);
    expect(replays.every((r) => r["faulty_revision_ids_json"] === "[]")).toBe(true);
    expect(replays.every((r) => r["fault_exposure"] === "none")).toBe(true);
  });

  it("keeps all planned runs and reports each status change to a sink", async () => {
    const fx = await makeSource();
    const events: string[] = [];
    const sink: InvestigationSink = {
      started: (info) =>
        events.push(
          `started:${info.runs.length}:${info.runs.every((r) => r.status === "planned")}`,
        ),
      runChanged: (_id, run: InvestigationRun) => events.push(`run${run.index}:${run.status}`),
      finished: (result) => events.push(`finished:${result.state}`),
    };
    await investigate(fx, { sink });
    expect(events[0]).toBe("started:9:true");
    expect(events.at(-1)).toBe("finished:completed");
    for (let i = 0; i < 9; i += 1) {
      const own = events.filter((e) => e.startsWith(`run${i}:`));
      expect(own).toEqual([`run${i}:running`, `run${i}:completed`]);
    }
  });

  it("is reproducible: the same seed gives the same order of runs", async () => {
    const fx = await makeSource();
    const a = await investigate(fx, {}, { seed: "same" });
    const b = await investigate(fx, {}, { seed: "same" });
    expect(a.result.runs.map((r) => r.conditionId)).toEqual(
      b.result.runs.map((r) => r.conditionId),
    );
  });

  it("keeps cancelled and skipped runs and marks the investigation cancelled", async () => {
    const fx = await makeSource();
    const controller = new AbortController();
    let created = 0;
    const events: string[] = [];
    const { result } = await investigate(fx, {
      signal: controller.signal,
      createModel: () => {
        created += 1;
        if (created !== 4) return followsContext();
        return dynamicScriptedModel((request) => ({
          ...(simulatedResponses(SCENARIO_ID, "good")[0] as ScriptedResponse),
          beforeReturn: () => {
            if (request.requestNumber === 1) controller.abort();
          },
        }));
      },
      sink: { finished: (r) => events.push(r.state) },
    });
    expect(result.state).toBe("cancelled");
    expect(events).toEqual(["cancelled"]);
    expect(result.runs.slice(0, 3).every((r) => r.status === "completed")).toBe(true);
    expect(result.runs[3]?.status).toBe("cancelled");
    expect(result.runs[3]?.verdict).toBe("INCONCLUSIVE");
    expect(result.runs.slice(4).every((r) => r.status === "skipped_cancelled")).toBe(true);
    const attempted = result.conditions.reduce((n, c) => n + c.stats.attempted, 0);
    expect(attempted).toBe(4);
    expect(result.conditions.every((c) => c.stats.planned === 3)).toBe(true);
  });

  it("does not start any run when already cancelled", async () => {
    const fx = await makeSource();
    const controller = new AbortController();
    controller.abort();
    const runsBefore = countRuns(fx);
    const { result } = await investigate(fx, { signal: controller.signal });
    expect(result.state).toBe("cancelled");
    expect(result.runs.every((r) => r.status === "skipped_cancelled")).toBe(true);
    expect(countRuns(fx)).toBe(runsBefore);
  });

  describe("budgets", () => {
    it("stops at the investigation-wide request cap and records the skipped runs", async () => {
      const fx = await makeSource();
      const { result } = await investigate(fx, {}, { maxTotalRequests: 12, allowPartial: true });
      expect(result.plan.fundedRuns).toBe(2);
      expect(result.runs.filter((r) => r.status === "completed")).toHaveLength(2);
      expect(result.runs.filter((r) => r.status === "skipped_budget")).toHaveLength(7);
      expect(result.requestsCharged).toBeLessThanOrEqual(12);
      expect(result.state).toBe("partial");
      expect(result.notes.join(" ")).toMatch(/partial/);
    });

    it("never lets one run exceed the six-request ceiling", async () => {
      const fx = await makeSource();
      const endless = () =>
        dynamicScriptedModel(() => ({
          toolCall: { name: "list_files", input: {} },
          usage: { input: 10, output: 5 },
        }));
      const { result } = await investigate(fx, { createModel: endless }, { repetitions: 1 });
      for (const run of result.runs) {
        expect(run.modelRequests).toBeLessThanOrEqual(6);
        expect(run.outcomeClass).toBe("incomplete_run");
        expect(run.verdict).toBe("INCONCLUSIVE");
      }
      expect(result.requestsCharged).toBeLessThanOrEqual(result.maxTotalRequests);
      expect(result.conditions[0]?.stats.incompleteRuns).toBe(1);
    });

    it("rejects a per-run cap that differs from the run's request budget", async () => {
      const fx = await makeSource();
      await expect(investigate(fx, {}, { perRunRequestCap: 3 })).rejects.toMatchObject({
        code: "invalid_input",
      });
    });
  });

  it("keeps inconclusive and failed runs, counted separately from semantic results", async () => {
    const fx = await makeSource();
    let created = 0;
    const { result } = await investigate(fx, {
      createModel: () => {
        created += 1;
        return created === 2
          ? dynamicScriptedModel(() => ({ error: quotaError() }))
          : followsContext();
      },
    });
    const bad = result.runs.filter(
      (r) => r.outcomeClass === "incomplete_run" || r.outcomeClass === "infrastructure_error",
    );
    expect(bad).toHaveLength(1);
    expect(bad[0]?.verdict).toBe("INCONCLUSIVE");
    const total = result.conditions.reduce((n, c) => n + c.stats.inconclusive, 0);
    expect(total).toBe(1);
    expect(result.state).toBe("completed");
  });

  it("records an unavailable model as zero requests and keeps going", async () => {
    const fx = await makeSource();
    let created = 0;
    const { result } = await investigate(fx, {
      createModel: () => {
        created += 1;
        if (created === 1) throw new Error("boom with SECRET-DETAIL");
        return followsContext();
      },
    });
    const first = result.runs[0];
    expect(first).toMatchObject({
      status: "failed_to_run",
      errorCode: "model_unavailable",
      modelRequests: 0,
      outcomeClass: "infrastructure_error",
      verdict: "INCONCLUSIVE",
    });
    expect(first?.reservedRequests).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("SECRET-DETAIL");
    expect(result.runs.slice(1).every((r) => r.status === "completed")).toBe(true);
  });

  it("reserves the per-run cap after an unexpected crash, apart from observed requests", async () => {
    const fx = await makeSource();
    let created = 0;
    const { result } = await investigate(
      fx,
      {
        createModel: () => {
          created += 1;
          // Closing the results database makes the replay itself throw, after it has started.
          if (created === 1) fx.db.close();
          return followsContext();
        },
      },
      { repetitions: 1 },
    );
    const first = result.runs[0];
    expect(first?.status).toBe("failed_to_run");
    expect(first?.errorCode).toBe("unexpected");
    expect(first?.modelRequests).toBeUndefined();
    expect(first?.reservedRequests).toBe(result.plan.perRunRequestCap);
    expect(result.requestsObserved).toBe(0);
    expect(result.requestsReserved).toBeGreaterThanOrEqual(result.plan.perRunRequestCap);
    expect(result.requestsCharged).toBe(result.requestsObserved + result.requestsReserved);
    expect(result.requestsCharged).toBeLessThanOrEqual(result.maxTotalRequests);
    // Reserved requests are not reported as usage in the statistics.
    expect(result.conditions.every((c) => c.stats.totalModelRequests === 0)).toBe(true);
  });

  describe("storage failures are not run failures", () => {
    const failing = (when: "started" | "run" | "finished", afterRuns = 0): InvestigationSink => {
      let terminal = 0;
      return {
        started: () => {
          if (when === "started") throw new Error("disk full SECRET-DETAIL");
        },
        runChanged: (_id, run) => {
          if (when === "run" && run.status === "completed") {
            terminal += 1;
            if (terminal > afterRuns) throw new Error("disk full SECRET-DETAIL");
          }
        },
        finished: () => {
          if (when === "finished") throw new Error("disk full SECRET-DETAIL");
        },
      };
    };

    it("stops before any run if the plan cannot be stored", async () => {
      const fx = await makeSource();
      const before = countRuns(fx);
      const error = await investigate(fx, { sink: failing("started") }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InvestigationPersistenceError);
      expect(
        (error as InvestigationPersistenceError).partial.runs.every((r) => r.status === "planned"),
      ).toBe(true);
      expect(countRuns(fx)).toBe(before);
    });

    it("keeps an executed run as completed, charges it once and starts nothing more", async () => {
      const fx = await makeSource();
      const before = countRuns(fx);
      const error = (await investigate(fx, { sink: failing("run", 1) }).catch(
        (e: unknown) => e,
      )) as InvestigationPersistenceError;
      expect(error).toBeInstanceOf(InvestigationPersistenceError);
      expect(error.code).toBe("persistence_failed");
      const { partial } = error;
      const done = partial.runs.filter((r) => r.status === "completed");
      expect(done).toHaveLength(2); // the second run executed, then its write failed
      expect(partial.runs.some((r) => r.status === "failed_to_run")).toBe(false);
      expect(partial.runs.filter((r) => r.status === "planned")).toHaveLength(7);
      expect(countRuns(fx) - before).toBe(2);
      const observed = done.reduce((n, r) => n + (r.modelRequests ?? 0), 0);
      expect(observed).toBeGreaterThan(0);
      expect(partial.requestsObserved).toBe(observed);
      expect(partial.requestsReserved).toBe(0);
      expect(partial.requestsCharged).toBe(observed);
      expect(JSON.stringify(partial)).not.toContain("SECRET-DETAIL");
      expect(String(error.message)).not.toContain("SECRET-DETAIL");
    });

    it("reports a failure to store the final result with the complete result attached", async () => {
      const fx = await makeSource();
      const error = (await investigate(fx, { sink: failing("finished") }).catch(
        (e: unknown) => e,
      )) as InvestigationPersistenceError;
      expect(error).toBeInstanceOf(InvestigationPersistenceError);
      expect(error.partial.state).toBe("completed");
      expect(error.partial.runs.every((r) => r.status === "completed")).toBe(true);
    });
  });

  describe("checks that evaluated nothing do not report success", () => {
    it("reports not_evaluated when no run executed", async () => {
      const fx = await makeSource();
      const controller = new AbortController();
      controller.abort();
      const { result } = await investigate(fx, { signal: controller.signal });
      expect(result.baselineFidelity).toBe("not_evaluated");
      expect(result.matchedSettings).toBe("not_evaluated");
    });

    it("reports not_evaluated when every run failed before it started", async () => {
      const fx = await makeSource();
      let created = 0;
      const { result } = await investigate(fx, {
        createModel: () => {
          created += 1;
          // Every baseline run is made to fail before it starts.
          throw new Error("no model");
        },
      });
      expect(created).toBe(9);
      expect(result.baselineFidelity).toBe("not_evaluated");
      expect(result.matchedSettings).toBe("not_evaluated");
    });
  });
  describe("source and settings", () => {
    it("allows a diagnostic investigation of an inconclusive source without calling it a failure", async () => {
      const fx = await makeSource([{ error: quotaError() }]);
      const { result } = await investigate(fx, {}, { repetitions: 1 });
      expect(result.source.diagnostic).toBe(true);
      expect(result.source.result).toBe("INCONCLUSIVE");
      expect(result.notes.join(" ")).toMatch(/not a verified semantic failure/);
      expect(result.runs.every((r) => r.status === "completed")).toBe(true);
    });

    it("refuses non-comparable settings unless explicitly allowed, then labels the result", async () => {
      const fx = await makeSource();
      const target = { ...fx.target, modelName: "different-model" };
      const runsBefore = countRuns(fx);
      await expect(investigate(fx, { target }, { repetitions: 1 })).rejects.toMatchObject({
        code: "incompatible",
      });
      expect(countRuns(fx)).toBe(runsBefore);
      const { result } = await investigate(
        fx,
        { target, allowNonComparable: true },
        { repetitions: 1 },
      );
      // The label is computed from the real target, not supplied by the caller.
      expect(result.comparability.comparable).toBe(false);
      expect(result.comparability.differences).toEqual(["model differs from the source run"]);
      expect(result.notes.join(" ")).toMatch(/Not comparable/);
    });

    it("judges comparability against the actual target even for a different budget", async () => {
      const fx = await makeSource();
      const target = {
        ...fx.target,
        budgets: { ...fx.target.budgets, maxToolCalls: fx.target.budgets.maxToolCalls - 1 },
      };
      await expect(investigate(fx, { target }, { repetitions: 1 })).rejects.toMatchObject({
        code: "incompatible",
      });
    });
    it("rejects an invalid condition before any run starts", async () => {
      const fx = await makeSource();
      const runsBefore = countRuns(fx);
      await expect(
        investigate(
          fx,
          {},
          {
            conditions: [
              { id: "baseline", spec: { type: "baseline" } },
              { id: "bad", spec: { type: "remove", revisionId: "nope@1" } },
            ],
          },
        ),
      ).rejects.toMatchObject({ code: "invalid_input" });
      expect(countRuns(fx)).toBe(runsBefore);
    });
  });

  it("turns ranked candidates into removal conditions without using ground truth", async () => {
    const fx = await makeSource();
    const report = rankCandidates({
      items: fx.loadedSource.source.items,
      taskProject: fx.loaded.scenario.context.project,
    });
    const conditions = removalConditions(report.candidates, 2);
    expect(conditions.map((c) => c.id)).toEqual(["remove-1", "remove-2"]);
    expect(conditions.map((c) => (c.spec.type === "remove" ? c.spec.revisionId : ""))).toEqual(
      report.candidates.slice(0, 2).map((c) => c.revisionId),
    );
  });
});
