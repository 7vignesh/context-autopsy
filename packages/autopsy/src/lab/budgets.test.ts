import { afterEach, describe, expect, it } from "vitest";
import { scriptedModel } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { Db, SqliteProvenanceStore } from "@context-autopsy/storage";
import { initTelemetry } from "@context-autopsy/telemetry";
import { effectiveBudgets } from "./budgets.js";
import type { BudgetCaps } from "./budgets.js";
import type { LoadedScenario } from "./load.js";
import { ScenarioError } from "./load.js";
import { runScenario } from "./runner.js";
import { simulatedResponses } from "./simulated.js";
import { cleanupDirs, isEmpty, scenarioById, tempParent } from "./test-support.js";

afterEach(cleanupDirs);

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});
const base = scenarioById("stale-api-version");
const withBudgets = (patch: Partial<LoadedScenario["scenario"]["budgets"]>): LoadedScenario => ({
  ...base,
  scenario: { ...structuredClone(base.scenario), budgets: { ...base.scenario.budgets, ...patch } },
});

describe("effectiveBudgets", () => {
  const scenario = {
    maxModelCalls: 6,
    maxToolCalls: 14,
    maxTotalTokens: 60_000,
    maxOutputTokens: 2048,
    timeoutMs: 120_000,
  };

  it("uses the scenario values when there are no caps", () => {
    expect(effectiveBudgets(scenario)).toEqual(scenario);
    expect(effectiveBudgets(scenario, {})).toEqual(scenario);
  });

  it("takes the lower of the scenario value and each cap, and never raises a limit", () => {
    expect(
      effectiveBudgets(scenario, {
        maxOutputTokens: 300,
        timeoutMs: 90_000,
        maxToolCalls: 3,
        maxTotalTokens: 5000,
        maxModelCalls: 2,
      }),
    ).toEqual({
      maxModelCalls: 2,
      maxToolCalls: 3,
      maxTotalTokens: 5000,
      maxOutputTokens: 300,
      timeoutMs: 90_000,
    });
    expect(
      effectiveBudgets(scenario, {
        maxOutputTokens: 100_000,
        timeoutMs: 999_999_999,
        maxModelCalls: 50,
      }),
    ).toEqual(scenario);
  });

  it("never allows more than six model requests, whatever the inputs say", () => {
    expect(effectiveBudgets({ ...scenario, maxModelCalls: 40 }).maxModelCalls).toBe(6);
    expect(
      effectiveBudgets({ ...scenario, maxModelCalls: 40 }, { maxModelCalls: 1000 }).maxModelCalls,
    ).toBe(6);
  });

  it.each([
    ["zero", 0],
    ["negative", -5],
    ["fractional", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a string", "100"],
    ["a huge unsafe integer", 2 ** 60],
  ])("rejects a cap that is %s", (_label, value) => {
    expect(() => effectiveBudgets(scenario, { timeoutMs: value as never })).toThrow(ScenarioError);
    expect(() => effectiveBudgets(scenario, { maxOutputTokens: value as never })).toThrow(
      /positive integer/,
    );
  });

  it("rejects unknown cap names, so a typo cannot leave a limit uncapped", () => {
    expect(() => effectiveBudgets(scenario, { maxOutputToken: 10 } as never)).toThrow(
      /Unknown budget cap/,
    );
  });
});

async function run(
  loaded: LoadedScenario,
  script: ScriptedResponse[],
  caps?: BudgetCaps,
  model = scriptedModel(script),
) {
  const db = Db.open({ path: ":memory:" });
  const parent = await tempParent();
  const result = await runScenario({
    loaded,
    model,
    provider: "simulated.provider",
    modelName: "simulated-model",
    mode: "simulated",
    telemetry,
    resultsDb: db,
    tempParent: parent,
    ...(caps !== undefined ? { budgetCaps: caps } : {}),
  });
  return { result, db, parent, model };
}

describe("caps are applied to the real run", () => {
  it("passes the lower output-token limit to the model request", async () => {
    const good = simulatedResponses(base.scenario.id, "good");
    const capped = await run(base, good, { maxOutputTokens: 300 });
    expect(capped.model.doGenerateCalls.length).toBeGreaterThan(0);
    expect(capped.model.doGenerateCalls.every((call) => call.maxOutputTokens === 300)).toBe(true);
    const uncapped = await run(base, good);
    expect(
      uncapped.model.doGenerateCalls.every(
        (call) => call.maxOutputTokens === base.scenario.budgets.maxOutputTokens,
      ),
    ).toBe(true);
    // A cap above the scenario value does not raise it.
    const higher = await run(base, good, { maxOutputTokens: 4000 });
    expect(
      higher.model.doGenerateCalls.every(
        (call) => call.maxOutputTokens === base.scenario.budgets.maxOutputTokens,
      ),
    ).toBe(true);
  });

  it("stops at the lower model-request cap", async () => {
    const looping: ScriptedResponse[] = [
      { toolCall: { name: "list_files", input: {} }, usage: { input: 10, output: 5 } },
    ];
    const { result, model } = await run(base, looping, { maxModelCalls: 2 });
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(result.agent.failureClass).toBe("request_budget_exceeded");
    expect(result.effectiveBudgets.maxModelCalls).toBe(2);
  });

  it("stops at the lower tool cap", async () => {
    const looping: ScriptedResponse[] = [
      { toolCall: { name: "list_files", input: {} }, usage: { input: 10, output: 5 } },
    ];
    const { result } = await run(base, looping, { maxToolCalls: 1 });
    expect(result.agent.failureClass).toBe("tool_budget_exceeded");
    expect(result.agent.toolHistory.map((h) => h.status)).toEqual(["success", "rejected"]);
  });

  it("stops at the lower token cap", async () => {
    const heavy: ScriptedResponse[] = [
      { toolCall: { name: "list_files", input: {} }, usage: { input: 900, output: 200 } },
    ];
    const { result, model } = await run(base, heavy, { maxTotalTokens: 1000 });
    expect(result.agent.failureClass).toBe("token_budget_exceeded");
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result.agent.tokens?.limit).toBe(1000);
  });

  it("persists the limits that were actually used, not the scenario defaults", async () => {
    const caps = {
      maxOutputTokens: 512,
      maxToolCalls: 3,
      maxTotalTokens: 5000,
      timeoutMs: 40_000,
      maxModelCalls: 4,
    };
    const { result } = await run(base, simulatedResponses(base.scenario.id, "good"), caps);
    expect(result.effectiveBudgets).toEqual({
      maxModelCalls: 4,
      maxToolCalls: 3,
      maxTotalTokens: 5000,
      maxOutputTokens: 512,
      timeoutMs: 40_000,
    });
    expect(result.stored?.budgets).toEqual(result.effectiveBudgets);
    expect(result.stored?.budgets).not.toEqual(base.scenario.budgets);
    // Without caps the effective budgets equal the scenario's.
    const plain = await run(base, simulatedResponses(base.scenario.id, "good"));
    expect(plain.result.stored?.budgets).toEqual(base.scenario.budgets);
  });
});

describe("the timeout cap is the limit that fires", () => {
  /** A model that never answers. It records when the run was aborted. */
  function hangingModel() {
    const model = scriptedModel([{ text: "unused" }]);
    const times: { calledAt?: number; abortedAt?: number } = {};
    model.doGenerate = async ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        times.calledAt = performance.now();
        const onAbort = (): void => {
          times.abortedAt = performance.now();
          reject(abortSignal?.reason);
        };
        if (abortSignal?.aborted === true) onAbort();
        else abortSignal?.addEventListener("abort", onAbort);
      });
    return { model, times };
  }

  it("aborts after the lower cap, not after the scenario timeout", async () => {
    const { model, times } = hangingModel();
    expect(base.scenario.budgets.timeoutMs).toBeGreaterThanOrEqual(60_000);
    const { result } = await run(base, [], { timeoutMs: 200 }, model);
    expect(result.agent.failureClass).toBe("timeout");
    expect(result.effectiveBudgets.timeoutMs).toBe(200);
    expect(result.stored?.budgets).toMatchObject({ timeoutMs: 200 });
    // The run-wide timer starts before the model is called, so the model sees an abort roughly 200 ms
    // after the run began. It is far below the scenario's timeout, and not before the cap elapsed.
    const waited = (times.abortedAt ?? 0) - (times.calledAt ?? 0);
    expect(waited).toBeGreaterThan(0);
    expect(waited).toBeLessThan(2_000);
    expect(result.agent.latencyMs).toBeGreaterThanOrEqual(150);
    expect(result.agent.latencyMs).toBeLessThan(5_000);
  });

  it("keeps the scenario's own, lower timeout when the cap is higher", async () => {
    const { model, times } = hangingModel();
    const short = withBudgets({ timeoutMs: 200 }); // Not a sealed file: edited in memory only.
    const { result } = await run(short, [], { timeoutMs: 60_000 }, model);
    expect(result.agent.failureClass).toBe("timeout");
    expect(result.effectiveBudgets.timeoutMs).toBe(200);
    expect((times.abortedAt ?? 0) - (times.calledAt ?? 0)).toBeLessThan(2_000);
    expect(result.agent.latencyMs).toBeLessThan(5_000);
  });

  it("does not time out a fast run under a generous cap", async () => {
    const { result } = await run(base, simulatedResponses(base.scenario.id, "good"), {
      timeoutMs: 60_000,
    });
    expect(result.agent.failureClass).toBeUndefined();
    expect(result.verdict.result).toBe("PASS");
  });
});

describe("invalid caps are rejected before anything runs", () => {
  it.each([
    { timeoutMs: 0 },
    { maxOutputTokens: -1 },
    { maxToolCalls: 1.5 },
    { maxModelCalls: Number.NaN },
    { maxTotalTokens: Number.POSITIVE_INFINITY },
  ])("rejects %j", async (caps) => {
    const db = Db.open({ path: ":memory:" });
    const parent = await tempParent();
    const model = scriptedModel([{ text: "never called" }]);
    await expect(
      runScenario({
        loaded: base,
        model,
        provider: "p",
        modelName: "m",
        mode: "simulated",
        telemetry,
        resultsDb: db,
        tempParent: parent,
        budgetCaps: caps as BudgetCaps,
      }),
    ).rejects.toThrow(ScenarioError);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(db.get("SELECT COUNT(*) AS n FROM agent_runs")).toEqual({ n: 0 });
    expect(db.get("SELECT COUNT(*) AS n FROM lab_executions")).toEqual({ n: 0 });
    expect(await isEmpty(parent)).toBe(true);
    expect(new SqliteProvenanceStore(db).listRequests("none")).toEqual([]);
  });
});
