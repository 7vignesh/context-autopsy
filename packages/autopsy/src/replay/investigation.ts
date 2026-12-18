import { randomUUID } from "node:crypto";
import { ContextError, applyIntervention } from "@context-autopsy/context";
import type { InterventionManifest } from "@context-autopsy/context";
import type { AgentModel } from "@context-autopsy/agent";
import type { Db } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import type { LoadedScenario } from "../lab/load.js";
import type { InvestigationPlan, PlannedRun } from "./plan.js";
import { runReplay } from "./replay-run.js";
import { ReplayError } from "./source.js";
import type { Comparability, HistoricalSource, ReplayTarget } from "./source.js";
import { compareConditions, summarizeCondition } from "./stats.js";
import type {
  Comparison,
  ConditionStats,
  RunOutcomeClass,
  RunSample,
  RunVerdict,
} from "./stats.js";
import type { Candidate } from "./suspicion.js";
import type { ConditionSpec } from "./plan.js";

export type RunStatus =
  | "planned"
  | "running"
  /** The run started and finished, whatever its verdict. */
  | "completed"
  /** The run started and was stopped by cancellation. It is kept and counted. */
  | "cancelled"
  /** The run could not start or crashed. It is kept and counted as an infrastructure error. */
  | "failed_to_run"
  /** Not started because the request caps would be exceeded. */
  | "skipped_budget"
  /** Not started because the investigation was cancelled. */
  | "skipped_cancelled";

export interface InvestigationRun {
  readonly index: number;
  readonly conditionId: string;
  readonly repetition: number;
  readonly status: RunStatus;
  /** The new run created for this replay. Never the source run. */
  readonly replayRunId?: string | undefined;
  readonly snapshotId?: string | undefined;
  readonly payloadHash?: string | undefined;
  readonly manifest?: InterventionManifest | undefined;
  readonly verdict?: RunVerdict | undefined;
  readonly outcomeClass?: RunOutcomeClass | undefined;
  readonly modelRequests?: number | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly latencyMs?: number | undefined;
  readonly traceId?: string | undefined;
  /** A short code for runs that did not execute. Never an error message. */
  readonly errorCode?: string | undefined;
}

export interface SourceSummary {
  readonly runId: string;
  readonly scenarioId: string;
  readonly scenarioHash: string;
  readonly fixtureHash: string;
  readonly taskHash: string;
  readonly snapshotId: string;
  readonly payloadHash: string | undefined;
  readonly provider: string;
  readonly model: string;
  readonly mode: string;
  readonly verifierVersion: string;
  readonly result: RunVerdict;
  readonly diagnostic: boolean;
}

/** Receives every state change, so a store can keep planned and actual executions. */
export interface InvestigationSink {
  started?(info: {
    investigationId: string;
    plan: InvestigationPlan;
    source: SourceSummary;
    comparability: Comparability;
    target: ReplayTarget;
    runs: readonly InvestigationRun[];
  }): void;
  runChanged?(investigationId: string, run: InvestigationRun): void;
  finished?(result: InvestigationResult): void;
}

export interface InvestigationOptions {
  readonly investigationId?: string;
  readonly loaded: LoadedScenario;
  readonly source: HistoricalSource;
  readonly comparability: Comparability;
  readonly plan: InvestigationPlan;
  readonly target: ReplayTarget;
  /** Called once per run, so no model state is shared between runs. */
  readonly createModel: (run: PlannedRun) => AgentModel;
  readonly telemetry: Telemetry;
  readonly resultsDb: Db;
  readonly signal?: AbortSignal;
  readonly tempParent?: string;
  /** Run even if the source and the replay settings differ. The result is then labelled. */
  readonly allowNonComparable?: boolean;
  readonly sink?: InvestigationSink;
}

export type InvestigationState = "completed" | "partial" | "cancelled";

export interface ConditionResult {
  readonly conditionId: string;
  readonly type: ConditionSpec["spec"]["type"];
  readonly stats: ConditionStats;
  /** Against the baseline. Undefined for the baseline itself. */
  readonly comparison: Comparison | undefined;
}

export interface InvestigationResult {
  readonly investigationId: string;
  readonly state: InvestigationState;
  readonly seed: string;
  readonly plan: InvestigationPlan;
  readonly source: SourceSummary;
  readonly comparability: Comparability;
  readonly target: ReplayTarget;
  readonly runs: readonly InvestigationRun[];
  readonly conditions: readonly ConditionResult[];
  /** Model requests that reached a provider across all runs. */
  readonly requestsUsed: number;
  readonly maxTotalRequests: number;
  /** Every baseline run delivered the source payload byte for byte. */
  readonly baselineFidelity: boolean;
  /** Every run used the same effective budgets as the source. */
  readonly matchedSettings: boolean;
  readonly notes: readonly string[];
}

/** One removal condition for each of the top candidates. Ranks become condition IDs. */
export function removalConditions(
  candidates: readonly Candidate[],
  limit: number,
): ConditionSpec[] {
  return candidates.slice(0, limit).map((c, i) => ({
    id: `remove-${i + 1}`,
    spec: { type: "remove", revisionId: c.revisionId },
  }));
}

function sampleOf(run: InvestigationRun): RunSample | undefined {
  if (run.status !== "completed" && run.status !== "cancelled" && run.status !== "failed_to_run")
    return undefined;
  return {
    verdict: run.verdict ?? "INCONCLUSIVE",
    outcomeClass: run.outcomeClass ?? "infrastructure_error",
    modelRequests: run.modelRequests,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    latencyMs: run.latencyMs,
  };
}

/** Builds the typed result from the runs so far. Pure, so a partial investigation can be summarized. */
export function summarizeInvestigation(input: {
  readonly investigationId: string;
  readonly plan: InvestigationPlan;
  readonly source: SourceSummary;
  readonly comparability: Comparability;
  readonly target: ReplayTarget;
  readonly runs: readonly InvestigationRun[];
  readonly cancelled: boolean;
  readonly baselineFidelity: boolean;
  readonly matchedSettings: boolean;
}): InvestigationResult {
  const { plan, runs } = input;
  const statsFor = (id: string): ConditionStats =>
    summarizeCondition(
      plan.repetitions,
      runs
        .filter((r) => r.conditionId === id)
        .flatMap((r) => {
          const sample = sampleOf(r);
          return sample === undefined ? [] : [sample];
        }),
    );
  const baselineId = plan.conditions.find((c) => c.spec.type === "baseline")?.id ?? "baseline";
  const baseline = statsFor(baselineId);
  const conditions = plan.conditions.map<ConditionResult>((c) => {
    const stats = c.id === baselineId ? baseline : statsFor(c.id);
    return {
      conditionId: c.id,
      type: c.spec.type,
      stats,
      comparison: c.id === baselineId ? undefined : compareConditions(baseline, stats),
    };
  });
  const attempted = runs.filter((r) => sampleOf(r) !== undefined).length;
  const state: InvestigationState = input.cancelled
    ? "cancelled"
    : attempted < plan.plannedRuns
      ? "partial"
      : "completed";
  const notes: string[] = [];
  if (input.source.diagnostic)
    notes.push(
      "The source run was not a verified semantic failure. This investigation is diagnostic and does not establish one.",
    );
  if (!input.comparability.comparable)
    notes.push(
      `Not comparable with the source run: ${input.comparability.differences.join("; ")}.`,
    );
  if (state !== "completed")
    notes.push(`The investigation is ${state}: not every planned run was made.`);
  if (input.target.mode === "simulated")
    notes.push("SIMULATED: runs used a scripted or stochastic fake model, not a real one.");
  notes.push("The source run is not counted as a baseline repetition.");
  return {
    investigationId: input.investigationId,
    state,
    seed: plan.seed,
    plan,
    source: input.source,
    comparability: input.comparability,
    target: input.target,
    runs,
    conditions,
    requestsUsed: runs.reduce((total, r) => total + (r.modelRequests ?? 0), 0),
    maxTotalRequests: plan.maxTotalRequests,
    baselineFidelity: input.baselineFidelity,
    matchedSettings: input.matchedSettings,
    notes,
  };
}

function summarizeSource(source: HistoricalSource): SourceSummary {
  return {
    runId: source.runId,
    scenarioId: source.scenarioId,
    scenarioHash: source.scenarioHash,
    fixtureHash: source.fixtureHash,
    taskHash: source.taskHash,
    snapshotId: source.snapshot.snapshotId,
    payloadHash: source.snapshot.payloadHash,
    provider: source.provider,
    model: source.model,
    mode: source.mode,
    verifierVersion: source.verifierVersion,
    result: source.sourceResult,
    diagnostic: source.diagnostic,
  };
}

/**
 * Runs a planned investigation: fresh runs of every condition, in the seeded order, each from
 * the recorded snapshot. Every run uses the same model settings, task, fixture, verifier and
 * budgets. The source run is only read. Nothing is retried and nothing is skipped silently: runs
 * that do not start are kept with a status, and cancelled or crashed runs are kept and counted.
 *
 * The investigation-wide request cap is enforced twice: a run starts only if the requests left
 * cover its per-run cap, and no more than the funded number of runs ever start.
 */
export async function runInvestigation(
  options: InvestigationOptions,
): Promise<InvestigationResult> {
  const { plan, source, target } = options;
  if (plan.perRunRequestCap !== target.budgets.maxModelCalls)
    throw new ReplayError(
      "invalid_input",
      "The per-run request cap must equal the run's request budget",
    );
  if (!options.comparability.comparable && options.allowNonComparable !== true)
    throw new ReplayError(
      "incompatible",
      `The replay settings are not comparable with the source run: ${options.comparability.differences.join("; ")}`,
    );
  // Validate every condition against the recorded snapshot before any run starts.
  for (const condition of plan.conditions) {
    try {
      applyIntervention(source.snapshot, condition.spec, {
        runId: "preflight",
        project: options.loaded.scenario.context.project,
      });
    } catch (error) {
      if (error instanceof ContextError)
        throw new ReplayError(
          "invalid_input",
          `Condition ${condition.id} is invalid: ${error.code}`,
        );
      throw error;
    }
  }

  const investigationId = options.investigationId ?? `inv_${randomUUID()}`;
  const summary = summarizeSource(source);
  let runs: InvestigationRun[] = plan.schedule.map((p) => ({
    index: p.index,
    conditionId: p.conditionId,
    repetition: p.repetition,
    status: "planned",
  }));
  options.sink?.started?.({
    investigationId,
    plan,
    source: summary,
    comparability: options.comparability,
    target,
    runs,
  });
  const update = (run: InvestigationRun): void => {
    runs = runs.map((r) => (r.index === run.index ? run : r));
    options.sink?.runChanged?.(investigationId, run);
  };

  const specs = new Map(plan.conditions.map((c) => [c.id, c.spec]));
  const isAborted = (): boolean => options.signal?.aborted === true;
  let requestsUsed = 0;
  let cancelled = false;
  let baselineFidelity = true;
  let matchedSettings = true;

  for (const planned of plan.schedule) {
    const base = runs[planned.index] as InvestigationRun;
    if (isAborted()) {
      cancelled = true;
      update({ ...base, status: "skipped_cancelled" });
      continue;
    }
    if (
      planned.index >= plan.fundedRuns ||
      plan.maxTotalRequests - requestsUsed < plan.perRunRequestCap
    ) {
      update({ ...base, status: "skipped_budget" });
      continue;
    }
    const spec = specs.get(planned.conditionId);
    if (spec === undefined) {
      update({ ...base, status: "failed_to_run", errorCode: "unknown_condition" });
      continue;
    }
    update({ ...base, status: "running" });
    try {
      const replay = await runReplay({
        loaded: options.loaded,
        source,
        spec,
        model: options.createModel(planned),
        target,
        telemetry: options.telemetry,
        resultsDb: options.resultsDb,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
        ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
      });
      const agent = replay.run.agent;
      const used = agent.requests.filter((r) => r.attempted).length;
      requestsUsed += used;
      const interrupted = isAborted() && agent.failureClass === "cancelled";
      if (interrupted) cancelled = true;
      const sameBudgets =
        JSON.stringify(replay.run.effectiveBudgets) === JSON.stringify(target.budgets);
      matchedSettings &&= sameBudgets;
      if (spec.type === "baseline")
        baselineFidelity &&=
          replay.intervention.snapshot.payload === source.snapshot.payload &&
          replay.intervention.snapshot.payloadHash === source.snapshot.payloadHash;
      update({
        ...base,
        status: interrupted ? "cancelled" : "completed",
        replayRunId: replay.runId,
        snapshotId: replay.intervention.snapshot.snapshotId,
        payloadHash: replay.intervention.snapshot.payloadHash,
        manifest: replay.intervention.manifest,
        verdict: replay.run.verdict.result,
        outcomeClass: agent.outcomeClass,
        modelRequests: used,
        inputTokens: agent.usage?.inputTokens,
        outputTokens: agent.usage?.outputTokens,
        latencyMs: agent.latencyMs,
        traceId: agent.traceId,
      });
    } catch (error) {
      // A run that could not execute still counts as an attempted, inconclusive run. If the
      // failure came after requests may have been made, assume the whole per-run cap was used.
      const known = error instanceof ReplayError;
      if (!known) requestsUsed += plan.perRunRequestCap;
      update({
        ...base,
        status: "failed_to_run",
        verdict: "INCONCLUSIVE",
        outcomeClass: "infrastructure_error",
        modelRequests: known ? 0 : plan.perRunRequestCap,
        errorCode: known ? error.code : "unexpected",
      });
    }
  }

  const result = summarizeInvestigation({
    investigationId,
    plan,
    source: summary,
    comparability: options.comparability,
    target,
    runs,
    cancelled,
    baselineFidelity,
    matchedSettings,
  });
  options.sink?.finished?.(result);
  return result;
}
