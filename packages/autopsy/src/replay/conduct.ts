import { randomUUID } from "node:crypto";
import type { AgentModel, RequestPacer } from "@context-autopsy/agent";
import type { Db } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import type { LoadedScenario } from "../lab/load.js";
import type { ExperimentalProtocolBudget } from "../lab/budgets.js";
import { executeInvestigation, removalConditions } from "./investigation.js";
import type { InvestigationResult, InvestigationSink } from "./investigation.js";
import { planInvestigation } from "./plan.js";
import type { ConditionSpec, PlannedRun } from "./plan.js";
import { ReplayError, loadHistoricalSource } from "./source.js";
import type { ReplayTarget } from "./source.js";
import { MIN_SUSPICION_SCORE, metadataFromCorpus, rankCandidates } from "./suspicion.js";

export interface ConductOptions {
  readonly loaded: LoadedScenario;
  readonly resultsDb: Db;
  /** The recorded run to investigate. It is only read. */
  readonly sourceRunId: string;
  readonly target: ReplayTarget;
  readonly telemetry: Telemetry;
  readonly createModel: (run: PlannedRun) => AgentModel;
  readonly repetitions: number;
  readonly seed: string | number;
  readonly maxTotalRequests: number;
  readonly allowPartial?: boolean;
  /** Explicit conditions. When absent, removal conditions are made for the top suspects. */
  readonly conditions?: readonly ConditionSpec[];
  /** How many suspects get a removal condition when the conditions are not explicit. */
  readonly topCandidates?: number;
  /** Revisions to test whatever the rules say. */
  readonly selected?: readonly string[];
  /** Age signals are measured against this time. Defaults to when the source run finished. */
  readonly referenceTime?: string;
  readonly allowNonComparable?: boolean;
  readonly signal?: AbortSignal;
  readonly tempParent?: string;
  readonly sink?: InvestigationSink;
  readonly investigationId?: string;
  /** Optional pacer shared by every replay; the caller may share it with the source run too. */
  readonly pacing?: RequestPacer;
  /** Experimental-only budget protocol; omitted for all historical investigations. */
  readonly experimentalProtocolBudget?: ExperimentalProtocolBudget;
}

/**
 * Runs a whole investigation under one trace: reconstruct the source, rank suspects, prepare
 * the interventions, replay every condition, and calculate the attribution. Each step is its own
 * span. The replays, and the agent, model and tool spans inside them, nest under the same
 * investigation, so one trace shows everything.
 */
export async function conductInvestigation(options: ConductOptions): Promise<InvestigationResult> {
  const investigationId = options.investigationId ?? `inv_${randomUUID()}`;
  return options.telemetry.investigate({ investigationId }, async (handle) => {
    const { source } = await handle.phase(
      "source_reconstruction",
      () =>
        loadHistoricalSource({
          resultsDb: options.resultsDb,
          loaded: options.loaded,
          runId: options.sourceRunId,
          target: options.target,
        }),
      (loaded) => ({
        comparable: loaded.comparability.comparable,
        diagnostic: loaded.source.diagnostic,
      }),
    );

    // The ranking sees the delivered items and corpus metadata only: never the ground truth.
    const ranking = await handle.phase(
      "candidate_analysis",
      () =>
        rankCandidates({
          items: source.items,
          taskProject: options.loaded.scenario.context.project,
          metadata: metadataFromCorpus(options.loaded.scenario.context.items),
          referenceTime: options.referenceTime ?? source.finishedAt,
          failedObservations: source.failedObservations,
          ...(options.selected !== undefined ? { selected: options.selected } : {}),
        }),
      (report) => ({
        candidates: report.candidates.length,
        candidatesInsufficient: report.insufficient,
      }),
    );

    let conditions: readonly ConditionSpec[];
    if (options.conditions !== undefined) conditions = options.conditions;
    else {
      const suspects = ranking.candidates.filter(
        (c) => c.selectedManually || c.score >= MIN_SUSPICION_SCORE,
      );
      if (suspects.length === 0)
        throw new ReplayError(
          "invalid_input",
          "No candidate has enough evidence. Select the items to test explicitly.",
        );
      conditions = [
        { id: "baseline", spec: { type: "baseline" } },
        ...removalConditions(suspects, options.topCandidates ?? 2),
      ];
    }
    const plan = planInvestigation({
      conditions,
      repetitions: options.repetitions,
      seed: options.seed,
      perRunRequestCap: options.target.budgets.maxModelCalls,
      maxTotalRequests: options.maxTotalRequests,
      ...(options.allowPartial !== undefined ? { allowPartial: options.allowPartial } : {}),
      ...(options.experimentalProtocolBudget !== undefined
        ? { experimentalProtocolBudget: options.experimentalProtocolBudget }
        : {}),
    });
    return executeInvestigation(
      {
        investigationId,
        loaded: options.loaded,
        source,
        plan,
        target: options.target,
        createModel: options.createModel,
        telemetry: options.telemetry,
        resultsDb: options.resultsDb,
        candidates: ranking,
        ...(options.allowNonComparable !== undefined
          ? { allowNonComparable: options.allowNonComparable }
          : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
        ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
        ...(options.sink !== undefined ? { sink: options.sink } : {}),
        ...(options.pacing !== undefined ? { pacing: options.pacing } : {}),
        ...(options.experimentalProtocolBudget !== undefined
          ? { experimentalProtocolBudget: options.experimentalProtocolBudget }
          : {}),
      },
      handle,
      handle.traceId,
    );
  });
}
