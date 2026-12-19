import { randomUUID } from "node:crypto";
import { ContextError, applyIntervention } from "@context-autopsy/context";
import type { InterventionManifest } from "@context-autopsy/context";
import type { AgentModel, RequestPacer } from "@context-autopsy/agent";
import type { Db } from "@context-autopsy/storage";
import type {
  InvestigationAttrs,
  InvestigationHandle,
  Telemetry,
} from "@context-autopsy/telemetry";
import type { LoadedScenario } from "../lab/load.js";
import { MAX_RUN_REQUESTS } from "./plan.js";
import type { ConditionSpec, InvestigationPlan, PlannedRun } from "./plan.js";
import { experimentalProtocolBudgets } from "../lab/budgets.js";
import type { ExperimentalProtocolBudget } from "../lab/budgets.js";
import { runReplay } from "./replay-run.js";
import { ReplayError, compareWithSource, sameBudgets, scopedReplayReason } from "./source.js";
import type { Comparability, HistoricalSource, ReplayTarget } from "./source.js";
import { compareConditions, summarizeCondition } from "./stats.js";
import type { Comparison, ConditionStats, RunOutcomeClass, RunVerdict } from "./stats.js";
import {
  PROVIDER_STOP_CLASSES,
  buildAttributionReport,
  evidenceKind,
  runSample,
} from "./report.js";
import type { AttributionReport } from "./report.js";
import type { Candidate, SuspicionReport } from "./suspicion.js";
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
  | "skipped_cancelled"
  /** Found still running when the investigation was reopened. Written only by recovery. */
  | "interrupted"
  /** Never started because the investigation was found abandoned. Written only by recovery. */
  | "skipped_interrupted"
  /** Not started because an earlier live run hit quota, a rate limit or an authentication error. */
  | "skipped_provider_failure";

/** `not_evaluated` means no run was available to check. It is never reported as success. */
export type CheckState = "passed" | "failed" | "not_evaluated";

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
  /** Requests seen to reach a provider. Undefined when this is not known (after a crash). */
  readonly modelRequests?: number | undefined;
  /**
   * Requests set aside against the cap because the real number is unknown. Only a crash after
   * the run started sets it, to the per-run cap. It is a limit, not an observation.
   */
  readonly reservedRequests?: number | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly latencyMs?: number | undefined;
  /** Deliberate pacing wait before provider requests, when measured. */
  readonly pacingWaitMs?: number | undefined;
  /** Time spent inside provider calls, excluding pacing wait, when measured. */
  readonly modelCallMs?: number | undefined;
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

/**
 * Receives every state change, so a store can keep planned and actual executions. A sink that
 * throws stops the investigation with an {@link InvestigationPersistenceError}. That is never
 * counted as a failure of the run it was recording.
 */
export interface InvestigationSink {
  started?(info: {
    investigationId: string;
    plan: InvestigationPlan;
    source: SourceSummary;
    comparability: Comparability;
    target: ReplayTarget;
    runs: readonly InvestigationRun[];
    candidates: SuspicionReport | undefined;
    traceId: string | undefined;
    /** The intervention planned for each condition, without a result snapshot ID. */
    manifests: Readonly<Record<string, PlannedManifest>>;
  }): void;
  runChanged?(investigationId: string, run: InvestigationRun): void;
  finished?(result: InvestigationResult): void;
}

/** The manifest of a planned condition. The result snapshot does not exist yet, so it is absent. */
export type PlannedManifest = Omit<InterventionManifest, "resultSnapshotId"> & {
  readonly resultSnapshotId?: undefined;
};

/** Structural subset of the telemetry handle that the runner needs. */
export type InvestigationTrace = Pick<InvestigationHandle, "phase" | "replay" | "recordOutcome">;

export interface InvestigationOptions {
  readonly investigationId?: string;
  readonly loaded: LoadedScenario;
  readonly source: HistoricalSource;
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
  /** The ranking the conditions came from, kept with the result. Optional. */
  readonly candidates?: SuspicionReport;
  /** Used internally to nest spans under an investigation that is already open. */
  readonly trace?: InvestigationTrace;
  /**
   * Optional pacer shared by every replay of the investigation (and, by the caller, with the
   * source run). Omitted: no pacing.
   */
  readonly pacing?: RequestPacer;
  /** Experimental-only budget protocol; omitted for all historical investigations. */
  readonly experimentalProtocolBudget?: ExperimentalProtocolBudget;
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
  /** Computed from the source and the actual replay target, never taken from the caller. */
  readonly comparability: Comparability;
  readonly target: ReplayTarget;
  readonly runs: readonly InvestigationRun[];
  readonly conditions: readonly ConditionResult[];
  /** Requests seen to reach a provider. */
  readonly requestsObserved: number;
  /** Requests set aside for runs that crashed, where the real number is unknown. */
  readonly requestsReserved: number;
  /** What counts against the cap: observed plus reserved. */
  readonly requestsCharged: number;
  readonly maxTotalRequests: number;
  /** Baseline runs delivered the source payload byte for byte. `not_evaluated` if none ran. */
  readonly baselineFidelity: CheckState;
  /** Every executed run used the source's effective budgets. `not_evaluated` if none ran. */
  readonly matchedSettings: CheckState;
  readonly notes: readonly string[];
  /** Versioned, reproducible attribution report. Built from the runs alone. */
  readonly report: AttributionReport;
}

/** The run happened or was recorded in memory, but a store failed to keep it. */
export class InvestigationPersistenceError extends Error {
  readonly code = "persistence_failed";
  constructor(
    /** What is known in memory, including every run that already executed. */
    readonly partial: InvestigationResult,
    options?: { cause?: unknown },
  ) {
    super("The investigation could not be stored", options);
    this.name = "InvestigationPersistenceError";
  }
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

/** Builds the typed result from the runs so far. Pure, so a partial investigation can be summarized. */
export function summarizeInvestigation(input: {
  readonly investigationId: string;
  readonly plan: InvestigationPlan;
  readonly source: SourceSummary;
  readonly comparability: Comparability;
  readonly target: ReplayTarget;
  readonly runs: readonly InvestigationRun[];
  readonly cancelled: boolean;
  readonly baselineFidelity: CheckState;
  readonly matchedSettings: CheckState;
  readonly candidates?: SuspicionReport | undefined;
}): InvestigationResult {
  const { plan, runs } = input;
  const statsFor = (id: string): ConditionStats =>
    summarizeCondition(
      plan.repetitions,
      runs
        .filter((r) => r.conditionId === id)
        .flatMap((r) => {
          const sample = runSample(r);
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
  const attempted = runs.filter((r) => runSample(r) !== undefined).length;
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
  const kind = evidenceKind(input.source.mode, input.target.mode);
  if (kind === "simulated")
    notes.push(
      "SIMULATED: the source run and the replays used a scripted or stochastic fake model, not a real one.",
    );
  if (kind === "mixed")
    notes.push(
      `MIXED: the source run was ${input.source.mode} and the replays were ${input.target.mode}. This is never live evidence, and it is not comparable with the source run.`,
    );
  if (runs.some((r) => r.status === "skipped_provider_failure"))
    notes.push(
      "Stopped after a provider failure: completed runs are kept, the rest were skipped, and nothing was retried.",
    );
  notes.push("The source run is not counted as a baseline repetition.");
  const observed = runs.reduce((total, r) => total + (r.modelRequests ?? 0), 0);
  const reserved = runs.reduce((total, r) => total + (r.reservedRequests ?? 0), 0);
  const report = buildAttributionReport({
    investigationId: input.investigationId,
    state,
    seed: plan.seed,
    repetitions: plan.repetitions,
    conditions: plan.conditions.map((c) => ({
      id: c.id,
      type: c.spec.type,
      targetRevisionId:
        c.spec.type === "remove" || c.spec.type === "replace" ? c.spec.revisionId : undefined,
    })),
    runs,
    source: {
      scenarioId: input.source.scenarioId,
      result: input.source.result,
      diagnostic: input.source.diagnostic,
      mode: input.source.mode,
    },
    targetMode: input.target.mode,
    comparability: input.comparability,
    baselineFidelity: input.baselineFidelity,
    matchedSettings: input.matchedSettings,
    requestsObserved: observed,
    requestsReserved: reserved,
    maxTotalRequests: plan.maxTotalRequests,
    candidates: input.candidates,
  });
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
    requestsObserved: observed,
    requestsReserved: reserved,
    requestsCharged: observed + reserved,
    maxTotalRequests: plan.maxTotalRequests,
    baselineFidelity: input.baselineFidelity,
    matchedSettings: input.matchedSettings,
    notes,
    report,
  };
}

export function summarizeSource(source: HistoricalSource): SourceSummary {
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

const NO_TRACE: InvestigationTrace = {
  phase: async (_phase, fn) => fn(),
  replay: async (_info, fn) => fn(),
  recordOutcome: () => undefined,
};

/** Aggregate, content-free facts about a result, for telemetry. */
export function outcomeAttributes(result: InvestigationResult): InvestigationAttrs {
  const sum = (pick: (c: ConditionStats) => number): number =>
    result.conditions.reduce((n, c) => n + pick(c.stats), 0);
  const cancelledRuns = result.runs.filter(
    (r) => r.status === "cancelled" || r.status === "interrupted",
  ).length;
  const interventions = result.report.interventions;
  const single = interventions.length === 1 ? interventions[0] : undefined;
  const sumTokens = (key: "inputTokens" | "outputTokens"): number | undefined => {
    const values = result.runs.flatMap((r) => (r[key] === undefined ? [] : [r[key] as number]));
    return values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0);
  };
  return {
    state: result.state,
    plannedRuns: result.plan.plannedRuns,
    attemptedRuns: sum((c) => c.attempted),
    completedRuns: sum((c) => c.completed),
    conclusiveRuns: sum((c) => c.pass + c.fail),
    inconclusiveRuns: sum((c) => c.inconclusive),
    infrastructureErrors: sum((c) => c.infrastructureErrors),
    cancelledRuns,
    conditions: result.plan.conditions.length,
    ...(result.report.candidates !== undefined
      ? {
          candidates: result.report.candidates.ranked.length,
          candidatesInsufficient: result.report.candidates.insufficient,
        }
      : {}),
    comparable: result.comparability.comparable,
    evidence: result.report.evidence.kind,
    diagnostic: result.source.diagnostic,
    baselineFidelity: result.baselineFidelity,
    matchedSettings: result.matchedSettings,
    // One aggregate effect is only meaningful with a single intervention.
    ...(single?.semantic.effectPp !== undefined ? { effectPp: single.semantic.effectPp } : {}),
    ...(single?.operational.effectPp !== undefined
      ? { operationalEffectPp: single.operational.effectPp }
      : {}),
    ...(single !== undefined ? { assessment: single.semantic.assessment } : {}),
    modelRequests: result.requestsObserved,
    ...(sumTokens("inputTokens") !== undefined
      ? { inputTokens: sumTokens("inputTokens") as number }
      : {}),
    ...(sumTokens("outputTokens") !== undefined
      ? { outputTokens: sumTokens("outputTokens") as number }
      : {}),
  };
}
class ModelUnavailable extends Error {}

/**
 * Runs a planned investigation: fresh runs of every condition, in the seeded order, each from
 * the recorded snapshot. Every run uses the same model settings, task, fixture, verifier and
 * budgets. The source run is only read. Nothing is retried and nothing is skipped silently: runs
 * that do not start are kept with a status, and cancelled or crashed runs are kept and counted.
 *
 * The investigation-wide request cap is enforced twice: a run starts only if the requests left
 * cover its per-run cap, and no more than the funded number of runs ever start. Requests are
 * charged once, when a run finishes executing, before anything is persisted.
 */
export async function runInvestigation(
  options: InvestigationOptions,
): Promise<InvestigationResult> {
  if (options.trace !== undefined) return executeInvestigation(options, options.trace);
  const investigationId = options.investigationId ?? `inv_${randomUUID()}`;
  return options.telemetry.investigate({ investigationId }, (handle) =>
    executeInvestigation({ ...options, investigationId }, handle, handle.traceId),
  );
}

export async function executeInvestigation(
  options: InvestigationOptions,
  trace: InvestigationTrace = NO_TRACE,
  traceId?: string,
): Promise<InvestigationResult> {
  const { plan, source, target } = options;
  if (source.writeScope !== undefined)
    throw new ReplayError("incompatible", scopedReplayReason(source.writeScope));
  if (plan.perRunRequestCap > MAX_RUN_REQUESTS && options.experimentalProtocolBudget === undefined)
    throw new ReplayError(
      "invalid_input",
      "A per-run cap above six requires an explicit experimental protocol",
    );
  if (options.experimentalProtocolBudget !== undefined) {
    const protocol = experimentalProtocolBudgets(options.experimentalProtocolBudget);
    if (!sameBudgets(protocol, target.budgets))
      throw new ReplayError(
        "incompatible",
        "The experimental protocol budgets do not match the investigation target budgets",
      );
    if (plan.perRunRequestCap > protocol.maxModelCalls)
      throw new ReplayError(
        "invalid_input",
        "The per-run request cap exceeds the experimental protocol budget",
      );
  }
  if (plan.perRunRequestCap !== target.budgets.maxModelCalls)
    throw new ReplayError(
      "invalid_input",
      "The per-run request cap must equal the run's request budget",
    );
  // Comparability is judged against the settings this investigation will actually use.
  const comparability = compareWithSource(source, target);
  if (!comparability.comparable && options.allowNonComparable !== true)
    throw new ReplayError(
      "incompatible",
      `The replay settings are not comparable with the source run: ${comparability.differences.join("; ")}`,
    );
  // Validate every condition against the recorded snapshot before any run starts.
  const manifests: Record<string, PlannedManifest> = {};
  await trace.phase("intervention_preparation", () => {
    for (const condition of plan.conditions) {
      try {
        const prepared = applyIntervention(source.snapshot, condition.spec, {
          runId: "preflight",
          project: options.loaded.scenario.context.project,
        });
        manifests[condition.id] = { ...prepared.manifest, resultSnapshotId: undefined };
      } catch (error) {
        if (error instanceof ContextError)
          throw new ReplayError(
            "invalid_input",
            `Condition ${condition.id} is invalid: ${error.code}`,
          );
        throw error;
      }
    }
  });

  const investigationId = options.investigationId ?? `inv_${randomUUID()}`;
  const summary = summarizeSource(source);
  let runs: InvestigationRun[] = plan.schedule.map((p) => ({
    index: p.index,
    conditionId: p.conditionId,
    repetition: p.repetition,
    status: "planned",
  }));
  let persistenceFailure: { cause: unknown } | undefined;
  /** Runs a sink call. After the first failure nothing more is written and no run starts. */
  const persist = (write: () => void): boolean => {
    if (persistenceFailure !== undefined) return false;
    try {
      write();
      return true;
    } catch (cause) {
      persistenceFailure = { cause };
      return false;
    }
  };
  persist(() =>
    options.sink?.started?.({
      investigationId,
      plan,
      source: summary,
      comparability,
      target,
      runs,
      candidates: options.candidates,
      traceId,
      manifests,
    }),
  );
  const update = (run: InvestigationRun): boolean => {
    runs = runs.map((r) => (r.index === run.index ? run : r));
    return persist(() => options.sink?.runChanged?.(investigationId, run));
  };

  const specs = new Map(plan.conditions.map((c) => [c.id, c.spec]));
  let charged = 0;
  let cancelled = false;
  /** Set by a live run that failed on quota, rate limit or authentication. */
  let providerStop: string | undefined;
  let baselineChecked = 0;
  let baselineFaulty = 0;
  let settingsChecked = 0;
  let settingsFaulty = 0;
  const isAborted = (): boolean => options.signal?.aborted === true;

  for (const planned of plan.schedule) {
    if (persistenceFailure !== undefined) break;
    const base = runs[planned.index] as InvestigationRun;
    if (isAborted()) {
      cancelled = true;
      update({ ...base, status: "skipped_cancelled" });
      continue;
    }
    if (providerStop !== undefined) {
      update({ ...base, status: "skipped_provider_failure" });
      continue;
    }
    if (
      planned.index >= plan.fundedRuns ||
      plan.maxTotalRequests - charged < plan.perRunRequestCap
    ) {
      update({ ...base, status: "skipped_budget" });
      continue;
    }
    const spec = specs.get(planned.conditionId);
    if (spec === undefined) {
      update({ ...base, status: "failed_to_run", errorCode: "unknown_condition" });
      continue;
    }
    if (!update({ ...base, status: "running" })) break;

    // Execution. Only what happens in here can make a run fail.
    let finished: InvestigationRun;
    try {
      finished = await trace.replay(
        { interventionType: spec.type, repetition: planned.repetition, runIndex: planned.index },
        async () => {
          let model: AgentModel;
          try {
            model = options.createModel(planned);
          } catch {
            throw new ModelUnavailable();
          }
          const replay = await runReplay({
            loaded: options.loaded,
            source,
            spec,
            model,
            target,
            telemetry: options.telemetry,
            resultsDb: options.resultsDb,
            ...(options.signal !== undefined ? { signal: options.signal } : {}),
            ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
            ...(options.pacing !== undefined ? { pacing: options.pacing } : {}),
            ...(options.experimentalProtocolBudget !== undefined
              ? { experimentalProtocolBudget: options.experimentalProtocolBudget }
              : {}),
          });
          const agent = replay.run.agent;
          const used = agent.requests.filter((r) => r.attempted).length;
          const interrupted = isAborted() && agent.failureClass === "cancelled";
          settingsChecked += 1;
          if (!sameBudgets(replay.run.effectiveBudgets, target.budgets)) settingsFaulty += 1;
          if (spec.type === "baseline") {
            baselineChecked += 1;
            if (
              replay.intervention.snapshot.payload !== source.snapshot.payload ||
              replay.intervention.snapshot.payloadHash !== source.snapshot.payloadHash
            )
              baselineFaulty += 1;
          }
          return {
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
            pacingWaitMs: agent.pacingWaitMs,
            modelCallMs: agent.modelCallMs,
            traceId: agent.traceId,
            errorCode:
              agent.failureClass !== undefined && agent.failureClass !== "verification_failed"
                ? agent.failureClass
                : undefined,
          } satisfies InvestigationRun;
        },
        (run) => ({
          verdict: run.verdict ?? "INCONCLUSIVE",
          outcomeClass: run.outcomeClass ?? "infrastructure_error",
          modelRequests: run.modelRequests ?? 0,
        }),
      );
    } catch (error) {
      const failed = (patch: Partial<InvestigationRun>): InvestigationRun => ({
        ...base,
        status: "failed_to_run",
        verdict: "INCONCLUSIVE",
        outcomeClass: "infrastructure_error",
        ...patch,
      });
      if (error instanceof ModelUnavailable) {
        // Nothing was sent: the request count is known to be zero.
        finished = failed({ errorCode: "model_unavailable", modelRequests: 0 });
      } else if (error instanceof ReplayError) {
        finished = failed({ errorCode: error.code, modelRequests: 0 });
      } else {
        // The run may have sent requests before it crashed. The real number is unknown, so the
        // whole per-run cap is set aside. It is a reservation, not an observation.
        finished = failed({ errorCode: "unexpected", reservedRequests: plan.perRunRequestCap });
      }
    }
    if (finished.status === "cancelled") cancelled = true;
    // A live run that hit quota, a rate limit or bad credentials ends the investigation. The next
    // run would fail the same way and cost another request. Nothing is retried or switched.
    if (
      target.mode === "live" &&
      finished.errorCode !== undefined &&
      PROVIDER_STOP_CLASSES.has(finished.errorCode)
    )
      providerStop = finished.errorCode;
    // Charge once, here. A failed write below must not charge again or lose the charge.
    charged += (finished.modelRequests ?? 0) + (finished.reservedRequests ?? 0);
    update(finished);
  }

  const result = await trace.phase(
    "attribution",
    () =>
      summarizeInvestigation({
        investigationId,
        plan,
        source: summary,
        comparability,
        target,
        runs,
        cancelled,
        baselineFidelity:
          baselineChecked === 0 ? "not_evaluated" : baselineFaulty === 0 ? "passed" : "failed",
        matchedSettings:
          settingsChecked === 0 ? "not_evaluated" : settingsFaulty === 0 ? "passed" : "failed",
        candidates: options.candidates,
      }),
    (r) => outcomeAttributes(r),
  );
  trace.recordOutcome(outcomeAttributes(result));
  if (persistenceFailure !== undefined)
    throw new InvestigationPersistenceError(result, { cause: persistenceFailure.cause });
  const saved = persist(() => options.sink?.finished?.(result));
  if (!saved && persistenceFailure !== undefined)
    throw new InvestigationPersistenceError(result, {
      cause: (persistenceFailure as { cause: unknown }).cause,
    });
  return result;
}
