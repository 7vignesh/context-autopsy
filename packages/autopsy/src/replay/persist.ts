import { SqliteInvestigationStore } from "@context-autopsy/storage";
import type {
  NewCondition,
  NewInvestigation,
  RunUpdate,
  StoredInvestigation,
} from "@context-autopsy/storage";
import type { ConditionSpec } from "./plan.js";
import type { InvestigationRun, InvestigationSink } from "./investigation.js";
import { STATS_METHOD_VERSION, buildAttributionReport } from "./report.js";
import type { AttributionReport } from "./report.js";
import { sha256 } from "./source.js";

/**
 * What a condition looks like in storage: the target revision and the IDs and hashes of any
 * supplied item. The text of a replacement or added item is never stored with the condition.
 */
export function storableSpec(spec: ConditionSpec["spec"]): Record<string, unknown> {
  switch (spec.type) {
    case "baseline":
      return { type: "baseline" };
    case "remove":
      return { type: "remove", revisionId: spec.revisionId };
    case "replace":
      return {
        type: "replace",
        revisionId: spec.revisionId,
        replacement: {
          itemId: spec.replacement.itemId,
          sourceType: spec.replacement.sourceType,
          contentHash: sha256(spec.replacement.content),
        },
      };
    case "add":
      return {
        type: "add",
        ...(spec.position !== undefined ? { position: spec.position } : {}),
        item: {
          itemId: spec.item.itemId,
          sourceType: spec.item.sourceType,
          contentHash: sha256(spec.item.content),
        },
      };
  }
}

function runUpdate(run: InvestigationRun): RunUpdate {
  return {
    runIndex: run.index,
    status: run.status,
    replayRunId: run.replayRunId,
    snapshotId: run.snapshotId,
    payloadHash: run.payloadHash,
    manifest: run.manifest,
    verdict: run.verdict,
    outcomeClass: run.outcomeClass,
    requestsObserved: run.modelRequests,
    requestsReserved: run.reservedRequests,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    latencyMs: run.latencyMs === undefined ? undefined : Math.round(run.latencyMs),
    pacingWaitMs: run.pacingWaitMs,
    modelCallMs: run.modelCallMs,
    traceId: run.traceId,
    errorCode: run.errorCode,
  };
}

/**
 * Connects the investigation runner to storage. The plan is stored before the first run starts,
 * every state change is written as it happens, and the report is stored with the final state.
 * Storage errors propagate to the runner, which stops and reports them as persistence failures.
 */
export function createStoreSink(
  store: SqliteInvestigationStore,
  options: { readonly protocol?: { readonly id: string; readonly version: string } } = {},
): InvestigationSink {
  return {
    started: (info) => {
      const { plan, source, target } = info;
      const investigation: NewInvestigation = {
        investigationId: info.investigationId,
        sourceRunId: source.runId,
        sourceSnapshotId: source.snapshotId,
        sourcePayloadHash: source.payloadHash,
        scenarioId: source.scenarioId,
        scenarioHash: source.scenarioHash,
        fixtureHash: source.fixtureHash,
        taskHash: source.taskHash,
        sourceProvider: source.provider,
        sourceModel: source.model,
        sourceMode: source.mode === "live" ? "live" : "simulated",
        verifierVersion: source.verifierVersion,
        sourceResult: source.result,
        diagnostic: source.diagnostic,
        target: {
          provider: target.provider,
          modelName: target.modelName,
          mode: target.mode,
          budgets: target.budgets,
        },
        budgets: target.budgets,
        comparable: info.comparability.comparable,
        comparability: info.comparability,
        seed: plan.seed,
        repetitions: plan.repetitions,
        perRunRequestCap: plan.perRunRequestCap,
        maxTotalRequests: plan.maxTotalRequests,
        plannedRuns: plan.plannedRuns,
        fundedRuns: plan.fundedRuns,
        candidates:
          info.candidates === undefined
            ? undefined
            : {
                insufficient: info.candidates.insufficient,
                ambiguousTop: info.candidates.ambiguousTop,
                notice: info.candidates.notice,
              },
        traceId: info.traceId,
        ...(options.protocol !== undefined ? { protocol: options.protocol } : {}),
      };
      const conditions: NewCondition[] = plan.conditions.map((c, ordinal) => ({
        conditionId: c.id,
        kind: c.spec.type,
        ordinal,
        spec: storableSpec(c.spec),
        manifest: info.manifests[c.id],
      }));
      store.begin(
        investigation,
        (info.candidates?.candidates ?? []).map((c, i) => ({
          rank: i + 1,
          revisionId: c.revisionId,
          position: c.position,
          score: c.score,
          selectedManually: c.selectedManually,
          signals: c.signals,
        })),
        conditions,
        plan.schedule.map((r) => ({
          runIndex: r.index,
          conditionId: r.conditionId,
          repetition: r.repetition,
        })),
      );
    },
    runChanged: (investigationId, run) => {
      if (run.status === "planned") return;
      store.updateRun(investigationId, runUpdate(run));
    },
    finished: (result) => {
      store.finish(result.investigationId, {
        state: result.state,
        baselineFidelity: result.baselineFidelity,
        matchedSettings: result.matchedSettings,
        requestsObserved: result.requestsObserved,
        requestsReserved: result.requestsReserved,
        report: {
          schemaVersion: result.report.schemaVersion,
          methodVersion: result.report.methodVersion,
          body: result.report,
        },
      });
    },
  };
}

/** Rebuilds the report inputs from storage alone. */
export function reportFromStored(stored: StoredInvestigation): AttributionReport {
  const comparability = stored.comparability as { comparable: boolean; differences: string[] };
  const candidates = stored.candidates as
    { insufficient: boolean; ambiguousTop: boolean; notice: string } | undefined;
  return buildAttributionReport({
    investigationId: stored.investigationId,
    state: stored.state === "running" ? "partial" : stored.state,
    seed: stored.seed,
    repetitions: stored.repetitions,
    conditions: stored.conditions.map((c) => {
      const spec = c.spec as { revisionId?: string };
      return {
        id: c.conditionId,
        type: c.kind,
        targetRevisionId: c.kind === "remove" || c.kind === "replace" ? spec.revisionId : undefined,
      };
    }),
    runs: stored.runs.map((r) => ({
      conditionId: r.conditionId,
      status: r.status,
      verdict: r.verdict,
      outcomeClass: r.outcomeClass,
      modelRequests: r.requestsObserved,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      latencyMs: r.latencyMs,
      errorCode: r.errorCode,
    })),
    source: {
      scenarioId: stored.scenarioId,
      result: stored.sourceResult,
      diagnostic: stored.diagnostic,
      mode: stored.sourceMode,
    },
    targetMode: (stored.target as { mode?: string }).mode ?? "unknown",
    comparability,
    baselineFidelity: stored.baselineFidelity ?? "not_evaluated",
    matchedSettings: stored.matchedSettings ?? "not_evaluated",
    requestsObserved: stored.requestsObserved,
    requestsReserved: stored.requestsReserved,
    maxTotalRequests: stored.maxTotalRequests,
    candidates:
      candidates === undefined
        ? undefined
        : {
            insufficient: candidates.insufficient,
            ambiguousTop: candidates.ambiguousTop,
            notice: candidates.notice,
            candidates: stored.candidateRows.map((c) => ({
              revisionId: c.revisionId,
              position: c.position,
              score: c.score,
              selectedManually: c.selectedManually,
              signals: c.signals as never,
            })),
          },
  });
}

/**
 * Recomputes the report from the stored runs and compares it with the stored one. A mismatch
 * means the stored rows, the method or the code changed since the report was written.
 */
export function verifyStoredReport(stored: StoredInvestigation): {
  readonly reproducible: boolean;
  readonly methodVersion: string | undefined;
  readonly currentMethodVersion: string;
} {
  const current = STATS_METHOD_VERSION;
  if (stored.report === undefined)
    return { reproducible: false, methodVersion: undefined, currentMethodVersion: current };
  const rebuilt = JSON.stringify(reportFromStored(stored));
  return {
    reproducible: rebuilt === JSON.stringify(stored.report.body),
    methodVersion: stored.report.methodVersion,
    currentMethodVersion: current,
  };
}
