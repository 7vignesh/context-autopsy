import { scriptedModel } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { Db } from "@context-autopsy/storage";
import { initTelemetry } from "@context-autopsy/telemetry";
import { effectiveBudgets } from "../lab/budgets.js";
import type { LoadedScenario } from "../lab/load.js";
import { runScenario } from "../lab/runner.js";
import type { RunMode, ScenarioRunResult } from "../lab/runner.js";
import { simulatedResponses } from "../lab/simulated.js";
import { scenarioById, tempParent } from "../lab/test-support.js";
import { loadHistoricalSource } from "./source.js";
import type { LoadedHistoricalSource, ReplayTarget } from "./source.js";

export { cleanupDirs, tempParent, scenarioById } from "../lab/test-support.js";

export const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});

export const SCENARIO_ID = "contradictory-audit-events";
export const PROVIDER = "simulated.provider";
export const MODEL = "simulated-model";

export function targetFor(loaded: LoadedScenario): ReplayTarget {
  return {
    provider: PROVIDER,
    modelName: MODEL,
    mode: "simulated",
    budgets: effectiveBudgets(loaded.scenario.budgets),
  };
}

export interface SourceFixture {
  readonly db: Db;
  readonly loaded: LoadedScenario;
  readonly run: ScenarioRunResult;
  readonly target: ReplayTarget;
  readonly loadedSource: LoadedHistoricalSource;
}

/** A stored SIMULATED original run, made with the real retrieval, runtime and verifier. */
export async function makeSource(
  script?: ScriptedResponse[],
  loaded: LoadedScenario = scenarioById(SCENARIO_ID),
  existingDb?: Db,
  mode: RunMode = "simulated",
): Promise<SourceFixture> {
  const db = existingDb ?? Db.open({ path: ":memory:" });
  const run = await runScenario({
    loaded,
    model: scriptedModel(script ?? simulatedResponses(loaded.scenario.id, "bad")),
    provider: PROVIDER,
    modelName: MODEL,
    mode,
    telemetry,
    resultsDb: db,
    tempParent: await tempParent(),
  });
  const target = { ...targetFor(loaded), mode };
  const loadedSource = loadHistoricalSource({
    resultsDb: db,
    loaded,
    runId: run.agent.runId,
    target,
  });
  return { db, loaded, run, target, loadedSource };
}
