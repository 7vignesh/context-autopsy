import { randomUUID } from "node:crypto";
import { ContextError, applyIntervention } from "@context-autopsy/context";
import type { InterventionResult, InterventionSpec } from "@context-autopsy/context";
import type { AgentModel, RequestPacer } from "@context-autopsy/agent";
import type { Db } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import type { LoadedScenario } from "../lab/load.js";
import { runScenario } from "../lab/runner.js";
import type { ScenarioRunResult } from "../lab/runner.js";
import { experimentalProtocolBudgets } from "../lab/budgets.js";
import type { ExperimentalProtocolBudget } from "../lab/budgets.js";
import { ReplayError, sameBudgets, scopedReplayReason } from "./source.js";
import type { HistoricalSource, ReplayTarget } from "./source.js";

export interface ReplayRunOptions {
  readonly loaded: LoadedScenario;
  readonly source: HistoricalSource;
  readonly spec: InterventionSpec;
  readonly model: AgentModel;
  readonly target: ReplayTarget;
  readonly telemetry: Telemetry;
  readonly resultsDb: Db;
  readonly signal?: AbortSignal;
  readonly tempParent?: string;
  readonly runId?: string;
  /** Optional shared pacer applied at the model-request boundary. Omitted: no pacing. */
  readonly pacing?: RequestPacer;
  /** Experimental-only budget protocol; omitted for all historical replays. */
  readonly experimentalProtocolBudget?: ExperimentalProtocolBudget;
}

export interface ReplayRunResult {
  /** The new run. Never the source run. */
  readonly runId: string;
  readonly conversationId: string;
  readonly intervention: InterventionResult;
  readonly run: ScenarioRunResult;
}

/**
 * Runs one replay condition from a recorded snapshot.
 *
 * The intervention is applied to the verified snapshot, then the existing runtime delivers the
 * result unchanged. There is no retrieval. Each replay gets a new run ID, a new conversation and
 * a fresh disposable copy of the fixture. The source run's records are never written to. The
 * ground truth is used only by the independent verifier, never to build or choose context.
 */
export async function runReplay(options: ReplayRunOptions): Promise<ReplayRunResult> {
  const { loaded, source, target } = options;
  if (source.writeScope !== undefined)
    throw new ReplayError("incompatible", scopedReplayReason(source.writeScope));
  if (
    loaded.scenario.id !== source.scenarioId ||
    loaded.scenario.hashes.scenario !== source.scenarioHash
  )
    throw new ReplayError("scenario_mismatch", "The scenario does not match the source run");
  if (loaded.scenario.fixture.hash !== source.fixtureHash)
    throw new ReplayError("fixture_mismatch", "The fixture does not match the source run");
  if (options.experimentalProtocolBudget !== undefined) {
    const protocol = experimentalProtocolBudgets(options.experimentalProtocolBudget);
    if (!sameBudgets(protocol, target.budgets))
      throw new ReplayError(
        "incompatible",
        "The experimental protocol budgets do not match the replay target budgets",
      );
  }

  const runId = options.runId ?? randomUUID();
  if (runId === source.runId)
    throw new ReplayError("invalid_input", "A replay needs its own run ID");
  let intervention: InterventionResult;
  try {
    intervention = applyIntervention(source.snapshot, options.spec, {
      runId,
      project: loaded.scenario.context.project,
    });
  } catch (error) {
    if (error instanceof ContextError) {
      if (error.code === "hash_mismatch" || error.code === "invalid_snapshot")
        throw new ReplayError("evidence_corrupted", "The source snapshot failed verification");
      throw new ReplayError("invalid_input", `Intervention rejected: ${error.code}`);
    }
    throw error;
  }
  const conversationId = `replay-${runId}`;
  const run = await runScenario({
    loaded,
    model: options.model,
    provider: target.provider,
    modelName: target.modelName,
    mode: target.mode,
    telemetry: options.telemetry,
    resultsDb: options.resultsDb,
    ...(options.experimentalProtocolBudget !== undefined
      ? { experimentalProtocolBudget: options.experimentalProtocolBudget }
      : { budgetCaps: target.budgets }),
    fixedContext: { snapshot: intervention.snapshot },
    runId,
    conversationId,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
    ...(options.pacing !== undefined ? { pacing: options.pacing } : {}),
  });
  return { runId, conversationId, intervention, run };
}
