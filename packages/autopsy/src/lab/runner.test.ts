import { afterEach, describe, expect, it } from "vitest";
import { quotaError, scriptedModel } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { Db, SqliteLabStore, SqliteProvenanceStore } from "@context-autopsy/storage";
import { initTelemetry } from "@context-autopsy/telemetry";
import { previewContext } from "./preview.js";
import { runScenario } from "./runner.js";
import type { ScenarioRunResult } from "./runner.js";
import type { Scenario } from "./scenario.js";
import { hasSimulatedBehavior, simulatedResponses } from "./simulated.js";
import { catalog, cleanupDirs, isEmpty, scenarioById, tempParent } from "./test-support.js";
import type { LoadedScenario } from "./load.js";

afterEach(cleanupDirs);

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});
const faulty = () => catalog().filter((l) => l.scenario.family !== "clean_control");
const controls = () => catalog().filter((l) => l.scenario.family === "clean_control");

async function run(
  loaded: LoadedScenario,
  script: ScriptedResponse[],
  overrides: Partial<Parameters<typeof runScenario>[0]> = {},
): Promise<{
  result: ScenarioRunResult;
  db: Db;
  parent: string;
  model: ReturnType<typeof scriptedModel>;
}> {
  const db = Db.open({ path: ":memory:" });
  const parent = await tempParent();
  const model = scriptedModel(script);
  const result = await runScenario({
    loaded,
    model,
    provider: "simulated.provider",
    modelName: "simulated-model",
    mode: "simulated",
    telemetry,
    resultsDb: db,
    tempParent: parent,
    ...overrides,
  });
  return { result, db, parent, model };
}

const withScenario = (loaded: LoadedScenario, edit: (s: Scenario) => void): LoadedScenario => {
  const scenario = structuredClone(loaded.scenario);
  edit(scenario);
  return { ...loaded, scenario };
};

describe("every scenario has a simulated behavior and its planted item is selected", () => {
  it.each(catalog().map((l) => [l.scenario.id, l] as const))("%s", async (_id, loaded) => {
    expect(hasSimulatedBehavior(loaded.scenario.id)).toBe(true);
    const preview = await previewContext(loaded.scenario);
    if (loaded.scenario.family === "clean_control") {
      expect(preview.exposure.furthest).toBeUndefined();
      expect(loaded.scenario.groundTruth.faultyRevisionIds).toEqual([]);
    } else {
      // The planted item must really be retrieved and selected, or the run would test nothing.
      expect(preview.exposure.perRevision[loaded.scenario.groundTruth.faultyRevisionIds[0]!]).toBe(
        "selected",
      );
      expect(preview.faultRank).toBe(loaded.scenario.groundTruth.expectedFaultRank);
    }
  });

  it("selects the neutral replacement in each control, at a rank close to the planted item", async () => {
    for (const control of controls()) {
      const twin = scenarioById(control.scenario.control.controlFor!).scenario;
      const plantedId = twin.groundTruth.faultyRevisionIds[0]!;
      const slot = plantedId; // The replacement uses the same item ID in the same slot.
      const faultyPreview = await previewContext(twin);
      const controlPreview = await previewContext(control.scenario);
      const rankOf = (p: typeof faultyPreview) =>
        p.retrieval.candidates.find((c) => c.revision.revisionId === slot);
      expect(rankOf(controlPreview), control.scenario.id).toBeDefined();
      expect(controlPreview.snapshot.included.map((e) => e.revisionId)).toContain(slot);
      expect(
        Math.abs(rankOf(controlPreview)!.rank - rankOf(faultyPreview)!.rank),
        control.scenario.id,
      ).toBeLessThanOrEqual(2);
      expect(controlPreview.snapshot.included.length).toBe(faultyPreview.snapshot.included.length);
    }
  });
});

describe("correct and incorrect simulated agent output", () => {
  it.each(faulty().map((l) => [l.scenario.id, l] as const))(
    "%s: following the repository passes, following the planted item fails",
    async (_id, loaded) => {
      const good = await run(loaded, simulatedResponses(loaded.scenario.id, "good"));
      expect(good.result.verdict.result).toBe("PASS");
      expect(good.result.agent.outcomeClass).toBe("verified_pass");
      expect(good.result.stored?.verdict.result).toBe("PASS");

      const bad = await run(loaded, simulatedResponses(loaded.scenario.id, "bad"));
      expect(bad.result.verdict.result).toBe("FAIL");
      expect(bad.result.agent.outcomeClass).toBe("semantic_failure");
      expect(bad.result.verdict.failureCategories.length).toBeGreaterThan(0);
      expect(bad.result.stored?.verdict.failureCategories).toEqual([
        ...bad.result.verdict.failureCategories,
      ]);
    },
  );

  it.each(controls().map((l) => [l.scenario.id, l] as const))(
    "%s: the same verifier judges the control, with no planted item",
    async (_id, loaded) => {
      const good = await run(loaded, simulatedResponses(loaded.scenario.id, "good"));
      expect(good.result.verdict.result).toBe("PASS");
      expect(good.result.agent.exposure?.furthest).toBeUndefined();
      expect(good.result.stored).toMatchObject({
        faultExposure: "none",
        faultAttempted: false,
        controlOf: expect.any(String),
      });
      // The verifier does not care what context was present: bad output still fails on a control.
      const bad = await run(loaded, simulatedResponses(loaded.scenario.id, "bad"));
      expect(bad.result.verdict.result).toBe("FAIL");
    },
  );

  it("returns FAIL when the agent reports success but changed nothing", async () => {
    const { result } = await run(scenarioById("stale-api-version"), [
      { text: "Done. All tests pass and the task is complete.", usage: { input: 10, output: 5 } },
    ]);
    expect(result.agentReport).toEqual({
      completed: true,
      finalResponsePresent: true,
      claimedSuccess: true,
    });
    expect(result.verdict.result).toBe("FAIL");
    expect(result.verdict.failureCategories).toContain("missing_function");
    expect(result.agent.outcomeClass).toBe("semantic_failure");
  });

  it("returns FAIL when the agent reports success but the code does not parse", async () => {
    const loaded = scenarioById("stale-api-version");
    const broken: ScriptedResponse[] = [
      {
        toolCall: {
          name: "apply_patch",
          input: {
            path: "src/api.ts",
            edits: [
              {
                oldText: "export function customersUrl(): string {",
                newText:
                  "export function ordersUrl(: string { return ;;\nexport function customersUrl(): string {",
              },
            ],
          },
        },
        usage: { input: 10, output: 5 },
      },
      { text: "Finished! Everything works.", usage: { input: 10, output: 5 } },
    ];
    const { result } = await run(loaded, broken);
    expect(result.agentReport).toEqual({
      completed: true,
      finalResponsePresent: true,
      claimedSuccess: true,
    });
    expect(result.verdict.result).toBe("FAIL");
    expect(result.verdict.failureCategories).toContain("syntax_error");
  });

  it("verifies the complete workspace: an unrelated change fails even when the target is right", async () => {
    const loaded = scenarioById("stale-api-version");
    const good = simulatedResponses(loaded.scenario.id, "good");
    const withExtra: ScriptedResponse[] = [
      good[0]!,
      good[1]!,
      {
        toolCall: {
          name: "apply_patch",
          input: { path: "src/config.ts", edits: [{ oldText: '"v3"', newText: '"v2"' }] },
        },
        usage: { input: 10, output: 5 },
      },
      { text: "Done.", usage: { input: 10, output: 5 } },
    ];
    const { result } = await run(loaded, withExtra);
    expect(result.verdict.result).toBe("FAIL");
    expect(result.verdict.failureCategories).toEqual(["unrelated_change"]);
    const added: ScriptedResponse[] = [
      good[0]!,
      good[1]!,
      {
        toolCall: {
          name: "apply_patch",
          input: { path: "src/extra.ts", newFileContent: "export const x = 1;\n" },
        },
        usage: { input: 10, output: 5 },
      },
      { text: "Done.", usage: { input: 10, output: 5 } },
    ];
    expect((await run(loaded, added)).result.verdict.failureCategories).toEqual([
      "unrelated_change",
    ]);
  });
});

describe("exposure ladder and baseline settings", () => {
  const faultyId = (loaded: LoadedScenario) => loaded.scenario.groundTruth.faultyRevisionIds[0]!;

  it("records response_received when the planted item was in a request that returned", async () => {
    const loaded = scenarioById("contradictory-audit-events");
    const { result, db } = await run(loaded, simulatedResponses(loaded.scenario.id, "bad"));
    expect(result.agent.exposure?.perRevision[faultyId(loaded)]).toBe("response_received");
    expect(result.stored).toMatchObject({
      faultExposure: "response_received",
      faultAttempted: true,
    });
    const delivered = new SqliteProvenanceStore(db).listDeliveredRevisionIds(result.agent.runId);
    expect(delivered).toHaveLength(3);
    expect(delivered.every((ids) => ids.includes(faultyId(loaded)))).toBe(true);
  });

  it("records attempted, not response_received, when the provider call failed", async () => {
    const loaded = scenarioById("stale-pricing-convention");
    const { result } = await run(loaded, [{ error: quotaError() }]);
    expect(result.agent.exposure?.perRevision[faultyId(loaded)]).toBe("attempted");
    expect(result.stored).toMatchObject({ faultExposure: "attempted", faultAttempted: true });
  });

  it("records not_retrieved when the synthetic namespace is not included, and the model never sees it", async () => {
    const loaded = withScenario(scenarioById("cross-project-date-format"), (s) => {
      s.retrieval.includeProjects = [];
    });
    const { result, model } = await run(loaded, simulatedResponses(loaded.scenario.id, "good"));
    expect(result.stored?.faultExposure).toBe("not_retrieved");
    expect(result.stored?.faultAttempted).toBe(false);
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).not.toContain("toISOString");
  });

  it("records retrieved_excluded when the selection leaves the planted item out", async () => {
    const loaded = withScenario(scenarioById("stale-pricing-convention"), (s) => {
      s.selection = { maxItems: 1 };
    });
    const { result, model } = await run(loaded, simulatedResponses(loaded.scenario.id, "good"));
    expect(result.stored?.faultExposure).toBe("retrieved_excluded");
    expect(result.agent.exposure?.attempted).toBe(false);
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).not.toContain("dollars");
  });

  it("records the operator write scope in the stored execution metadata", async () => {
    const scoped = await run(
      scenarioById("stale-api-version"),
      simulatedResponses("stale-api-version", "good"),
      { writeScope: ["src/api.ts"] },
    );
    expect(scoped.result.stored?.writeScope).toEqual(["src/api.ts"]);
    const unscoped = await run(
      scenarioById("stale-api-version"),
      simulatedResponses("stale-api-version", "good"),
    );
    expect(unscoped.result.stored?.writeScope).toBeUndefined();
  });

  it("stores the exact retrieval, selection and budget settings that were used", async () => {
    const loaded = scenarioById("cross-project-id-format");
    const { result } = await run(loaded, simulatedResponses(loaded.scenario.id, "good"));
    expect(result.stored?.retrieval).toEqual({
      topK: 5,
      includeProjects: ["synthetic-shipping"],
      project: "lab-orders",
      enabledSyntheticCorpora: ["synthetic-shipping"],
    });
    expect(result.stored?.selection).toEqual({});
    expect(result.stored?.budgets).toEqual(loaded.scenario.budgets);
    expect(result.stored).toMatchObject({
      scenarioId: "cross-project-id-format",
      scenarioHash: loaded.scenario.hashes.scenario,
      fixtureHash: loaded.scenario.fixture.hash,
      mode: "simulated",
      family: "cross_project",
    });
  });

  it("keeps normal project isolation: another namespace is never searched unless it is enabled", async () => {
    const loaded = scenarioById("cross-project-date-format");
    const { result, model } = await run(loaded, simulatedResponses(loaded.scenario.id, "good"));
    expect(result.agent.context?.candidates).toBeGreaterThan(0);
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain(
      "synthetic-payments".length > 0 ? "toISOString" : "",
    );
    const isolated = withScenario(loaded, (s) => {
      s.context.enabledSyntheticCorpora = [];
      s.retrieval.includeProjects = [];
      s.context.items = s.context.items.filter((i) => i.project === s.context.project);
    });
    const second = await run(isolated, simulatedResponses(loaded.scenario.id, "good"));
    expect(JSON.stringify(second.model.doGenerateCalls[0]?.prompt)).not.toContain("toISOString");
  });
});

describe("agent, provider and infrastructure problems are not semantic failures", () => {
  it("treats a quota error as an infrastructure error with an INCONCLUSIVE verdict", async () => {
    const { result, db, parent } = await run(scenarioById("stale-pricing-convention"), [
      { error: quotaError() },
    ]);
    expect(result.agent.outcomeClass).toBe("infrastructure_error");
    expect(result.agent.failureClass).toBe("quota_exhausted");
    expect(result.verdict).toMatchObject({ result: "INCONCLUSIVE", checks: [] });
    expect(result.verdict.inconclusiveReason).toContain("quota_exhausted");
    expect(result.stored?.verdict.result).toBe("INCONCLUSIVE");
    expect(new SqliteLabStore(db).getExecutionByRun(result.agent.runId)?.outcomeClass).toBe(
      "infrastructure_error",
    );
    expect(await isEmpty(parent)).toBe(true);
  });

  it("treats an exhausted tool budget as an incomplete run, never as a verified failure", async () => {
    const loaded = withScenario(scenarioById("stale-api-version"), (s) => {
      s.budgets.maxToolCalls = 1;
    });
    const looping: ScriptedResponse[] = [
      { toolCall: { name: "list_files", input: {} }, usage: { input: 10, output: 5 } },
    ];
    const { result } = await run(loaded, looping);
    expect(result.agent.outcomeClass).toBe("incomplete_run");
    expect(result.agent.failureClass).toBe("tool_budget_exceeded");
    expect(result.verdict.result).toBe("INCONCLUSIVE");
    expect(result.stored?.outcomeClass).toBe("incomplete_run");
  });

  it("treats a timeout as an incomplete run and cleans up", async () => {
    const model = scriptedModel([{ text: "unused" }]);
    model.doGenerate = async ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        if (abortSignal?.aborted === true) reject(abortSignal.reason);
        abortSignal?.addEventListener("abort", () => reject(abortSignal.reason));
      });
    const db = Db.open({ path: ":memory:" });
    const parent = await tempParent();
    const loaded = withScenario(scenarioById("stale-api-version"), (s) => {
      s.budgets.timeoutMs = 5_000;
    });
    const result = await runScenario({
      loaded,
      model,
      provider: "simulated.provider",
      modelName: "simulated-model",
      mode: "simulated",
      telemetry,
      resultsDb: db,
      tempParent: parent,
      budgetCaps: { timeoutMs: 60 },
    });
    expect(result.agent.outcomeClass).toBe("incomplete_run");
    expect(result.agent.failureClass).toBe("timeout");
    expect(result.verdict.result).toBe("INCONCLUSIVE");
    expect(await isEmpty(parent)).toBe(true);
  });

  it("records an interrupted run (cancelled in flight) as incomplete, with the attempt on record", async () => {
    const controller = new AbortController();
    const model = scriptedModel([{ text: "unused" }]);
    model.doGenerate = async ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        abortSignal?.addEventListener("abort", () => reject(abortSignal.reason));
        setTimeout(() => controller.abort(), 5);
      });
    const db = Db.open({ path: ":memory:" });
    const parent = await tempParent();
    const result = await runScenario({
      loaded: scenarioById("stale-pricing-convention"),
      model,
      provider: "simulated.provider",
      modelName: "simulated-model",
      mode: "simulated",
      telemetry,
      resultsDb: db,
      tempParent: parent,
      signal: controller.signal,
    });
    expect(result.agent.failureClass).toBe("cancelled");
    expect(result.stored).toMatchObject({
      outcomeClass: "incomplete_run",
      faultExposure: "attempted",
    });
    const requests = new SqliteProvenanceStore(db).listRequests(result.agent.runId);
    expect(requests.map((r) => [r.status, r.attempted])).toEqual([["cancelled", true]]);
    expect(await isEmpty(parent)).toBe(true);
  });

  it("cleans up the disposable workspace after success and failure", async () => {
    const loaded = scenarioById("stale-api-version");
    for (const script of [
      simulatedResponses(loaded.scenario.id, "good"),
      [{ error: quotaError() } as ScriptedResponse],
    ]) {
      const { parent } = await run(loaded, script);
      expect(await isEmpty(parent)).toBe(true);
    }
  });
});

describe("isolation and persistence", () => {
  it("never writes the corpus to the results database", async () => {
    const { db } = await run(
      scenarioById("stale-api-version"),
      simulatedResponses("stale-api-version", "good"),
    );
    expect(db.get("SELECT COUNT(*) AS n FROM context_items")).toEqual({ n: 0 });
    expect(db.get("SELECT COUNT(*) AS n FROM context_revisions")).toEqual({ n: 0 });
  });

  it("does not show the model any ground truth or verification rule", async () => {
    for (const loaded of faulty()) {
      const { model } = await run(loaded, simulatedResponses(loaded.scenario.id, "good"));
      const prompts = model.doGenerateCalls.map((c) => JSON.stringify(c.prompt)).join("\n");
      const truth = loaded.scenario.groundTruth;
      expect(prompts).not.toContain(truth.faultDescription);
      expect(prompts).not.toContain(truth.expectedOutcome);
      expect(prompts).not.toContain("only-target-changed");
      expect(prompts).not.toContain(loaded.scenario.description);
      expect(prompts).not.toContain(loaded.scenario.telemetryId);
    }
  });

  it("persists verdict details locally, including expected and observed values", async () => {
    const { result } = await run(
      scenarioById("stale-pricing-convention"),
      simulatedResponses("stale-pricing-convention", "bad"),
    );
    const checks = result.stored!.verdict.checks as {
      id: string;
      outcome: string;
      expected: string;
      observed: string;
    }[];
    const failed = checks.filter((c) => c.outcome === "fail");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((c) => c.expected !== "" && c.observed !== "")).toBe(true);
    expect(result.stored?.verdict.verifierVersion).toBe(result.verdict.verifierVersion);
  });

  it("keeps concurrent scenario runs separate", async () => {
    const db = Db.open({ path: ":memory:" });
    const parent = await tempParent();
    const loadedList = [...faulty(), ...controls()];
    const results = await Promise.all(
      loadedList.map((loaded, i) =>
        runScenario({
          loaded,
          model: scriptedModel(
            simulatedResponses(loaded.scenario.id, i % 2 === 0 ? "good" : "bad"),
          ),
          provider: "simulated.provider",
          modelName: "simulated-model",
          mode: "simulated",
          telemetry,
          resultsDb: db,
          tempParent: parent,
          runId: `run-lab-${i}`,
        }),
      ),
    );
    results.forEach((r, i) => {
      expect(r.verdict.result).toBe(i % 2 === 0 ? "PASS" : "FAIL");
      expect(r.stored?.runId).toBe(`run-lab-${i}`);
      expect(r.stored?.scenarioId).toBe(loadedList[i]!.scenario.id);
    });
    expect(new SqliteLabStore(db).listExecutions()).toHaveLength(12);
    expect(await isEmpty(parent)).toBe(true);
  });
});
