import { createHash } from "node:crypto";
import { reconstructContext } from "@context-autopsy/context";
import type { AssemblySnapshot, ReconstructedItem } from "@context-autopsy/context";
import { SqliteLabStore, SqliteProvenanceStore } from "@context-autopsy/storage";
import { VERIFIER_VERSION } from "@context-autopsy/verifier";
import type { Db } from "@context-autopsy/storage";
import type { Budgets } from "../lab/budgets.js";
import type { LoadedScenario } from "../lab/load.js";
import type { RunMode } from "../lab/runner.js";

export type ReplayErrorCode =
  | "source_not_found"
  | "no_delivered_context"
  | "evidence_missing"
  | "evidence_corrupted"
  | "scenario_mismatch"
  | "fixture_mismatch"
  | "invalid_input"
  | "incompatible";

export class ReplayError extends Error {
  constructor(
    readonly code: ReplayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ReplayError";
  }
}

/** The settings a replay will run with. They are compared with what the source run used. */
export interface ReplayTarget {
  readonly provider: string;
  readonly modelName: string;
  readonly mode: RunMode;
  /** Effective budgets: the scenario budgets after any caps. */
  readonly budgets: Budgets;
}

export interface Comparability {
  readonly comparable: boolean;
  /** Plain-language differences. Empty when comparable. */
  readonly differences: readonly string[];
}

/** A historical run, loaded and checked. Everything here comes from records, never from current memory. */
export interface HistoricalSource {
  readonly runId: string;
  readonly scenarioId: string;
  readonly scenarioHash: string;
  readonly fixtureHash: string;
  /** SHA-256 of the task instructions the run was given. */
  readonly taskHash: string;
  readonly snapshot: AssemblySnapshot;
  /** The delivered items, rebuilt from the snapshot alone. */
  readonly items: readonly ReconstructedItem[];
  readonly provider: string;
  readonly model: string;
  readonly mode: RunMode;
  readonly verifierVersion: string;
  readonly sourceResult: "PASS" | "FAIL" | "INCONCLUSIVE";
  readonly sourceOutcomeClass: string;
  readonly budgets: Budgets;
  /**
   * The operator-defined write scope recorded for the source run. Undefined means the default
   * workspace-wide writes. Scoped runs cannot be replayed yet.
   */
  readonly writeScope: readonly string[] | undefined;
  /** When the source run finished. Used as the reference time for age signals. */
  readonly finishedAt: string;
  /**
   * True unless the source run was a verified semantic failure. A diagnostic replay can still be
   * run, but the source is not presented as an established failure.
   */
  readonly diagnostic: boolean;
  /** The `observed` text of failed checks. Local only. Never contains expected values. */
  readonly failedObservations: readonly string[];
}

export interface LoadedHistoricalSource {
  readonly source: HistoricalSource;
  readonly comparability: Comparability;
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Clear refusal reason for a run whose writes were restricted by the operator. */
export function scopedReplayReason(scope: readonly string[]): string {
  const label =
    scope.length === 0
      ? "an empty operator-defined write scope (read-only)"
      : `operator-defined write scope [${scope.join(", ")}]`;
  return `The source run used ${label}; replaying a scoped run is not implemented, and it will not be replayed as an unrestricted or comparable run`;
}

/** Field-by-field comparison, so a reordered or extended object can never compare equal by accident. */
export function sameBudgets(a: Budgets, b: Budgets): boolean {
  return (
    a.maxModelCalls === b.maxModelCalls &&
    a.maxToolCalls === b.maxToolCalls &&
    a.maxTotalTokens === b.maxTotalTokens &&
    a.maxOutputTokens === b.maxOutputTokens &&
    a.timeoutMs === b.timeoutMs
  );
}

function parseBudgets(value: unknown): Budgets | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const keys = ["maxModelCalls", "maxToolCalls", "maxTotalTokens", "maxOutputTokens", "timeoutMs"];
  if (!keys.every((k) => typeof v[k] === "number" && Number.isSafeInteger(v[k]))) return undefined;
  return {
    maxModelCalls: v["maxModelCalls"] as number,
    maxToolCalls: v["maxToolCalls"] as number,
    maxTotalTokens: v["maxTotalTokens"] as number,
    maxOutputTokens: v["maxOutputTokens"] as number,
    timeoutMs: v["timeoutMs"] as number,
  };
}

function failedObservations(checks: unknown): string[] {
  if (!Array.isArray(checks)) return [];
  const out: string[] = [];
  for (const check of checks) {
    if (check === null || typeof check !== "object") continue;
    const c = check as Record<string, unknown>;
    if (c["outcome"] !== "pass" && typeof c["observed"] === "string")
      out.push(c["observed"].slice(0, 200));
  }
  return out;
}

/** Compares what the source used with what the replay will use. */
export function compareWithSource(
  source: Pick<
    HistoricalSource,
    "provider" | "model" | "mode" | "verifierVersion" | "budgets" | "writeScope"
  >,
  target: ReplayTarget,
): Comparability {
  const differences: string[] = [];
  if (source.provider !== target.provider) differences.push("provider differs from the source run");
  if (source.model !== target.modelName) differences.push("model differs from the source run");
  if (source.mode !== target.mode)
    differences.push(`source run was ${source.mode}, replay is ${target.mode}`);
  if (source.verifierVersion !== VERIFIER_VERSION)
    differences.push("verifier version differs from the one that judged the source run");
  if (!sameBudgets(source.budgets, target.budgets))
    differences.push("effective budgets differ from the source run");
  if (source.writeScope !== undefined) differences.push(scopedReplayReason(source.writeScope));
  return { comparable: differences.length === 0, differences };
}

/**
 * Loads a recorded run for replay. The delivered context is rebuilt from the stored snapshot and
 * checked against its hashes, the recorded request, and the scenario and fixture hashes. No
 * retrieval runs and the current memory state is not read, so this still works after the original
 * items were edited, superseded or deleted.
 *
 * Throws {@link ReplayError} for evidence that is missing, corrupted or for a different scenario.
 * Differences in provider, model, mode, budgets or verifier version do not throw: they are
 * returned as a non-comparable label.
 */
export function loadHistoricalSource(options: {
  readonly resultsDb: Db;
  readonly loaded: LoadedScenario;
  readonly runId: string;
  readonly target: ReplayTarget;
}): LoadedHistoricalSource {
  const { resultsDb, loaded, runId, target } = options;
  const { scenario } = loaded;
  const provenance = new SqliteProvenanceStore(resultsDb);
  const labStore = new SqliteLabStore(resultsDb);

  const run = provenance.getRun(runId);
  if (run === undefined) throw new ReplayError("source_not_found", "No such source run");
  const execution = labStore.getExecutionByRun(runId);
  if (execution === undefined)
    throw new ReplayError("evidence_missing", "The source run has no recorded laboratory result");
  if (execution.scenarioId !== scenario.id || execution.scenarioHash !== scenario.hashes.scenario)
    throw new ReplayError("scenario_mismatch", "The source run used a different scenario");
  if (execution.fixtureHash !== scenario.fixture.hash)
    throw new ReplayError("fixture_mismatch", "The source run used a different fixture");
  // Replaying with a write scope is not implemented. Refuse explicitly rather than silently
  // running unrestricted or labelling the result comparable.
  if (execution.writeScope !== undefined)
    throw new ReplayError("incompatible", scopedReplayReason(execution.writeScope));

  const requests = provenance.listRequests(runId);
  // Every request that mentions a snapshot must point at the same one. An attempted request with
  // no snapshot beside others that have one is also inconsistent: the runtime always delivers it.
  const referenced = requests.filter((request) => request.snapshotId !== undefined);
  const delivered = requests.filter((request) => request.attempted);
  const first = delivered.find((request) => request.snapshotId !== undefined);
  if (first === undefined || first.snapshotId === undefined)
    throw new ReplayError(
      "no_delivered_context",
      "The source run never delivered context to a model, so there is nothing to replay",
    );
  if (referenced.some((request) => request.snapshotId !== first.snapshotId))
    throw new ReplayError("evidence_corrupted", "The source run references more than one snapshot");
  if (delivered.some((request) => request.snapshotId === undefined))
    throw new ReplayError(
      "evidence_corrupted",
      "An attempted request of the source run has no snapshot while others do",
    );

  const snapshot = provenance.getSnapshot(first.snapshotId);
  if (snapshot === undefined) throw new ReplayError("evidence_missing", "The snapshot is missing");
  if (snapshot.runId !== runId)
    throw new ReplayError("evidence_corrupted", "The snapshot belongs to a different run");
  const snapshotRevisions = snapshot.included.map((entry) => entry.revisionId);
  for (const request of referenced) {
    if (request.contextPayloadHash !== snapshot.payloadHash)
      throw new ReplayError(
        "evidence_corrupted",
        "A request's payload hash does not match the snapshot",
      );
    if (
      request.deliveredRevisionIds.length !== snapshotRevisions.length ||
      request.deliveredRevisionIds.some((id, i) => id !== snapshotRevisions[i])
    )
      throw new ReplayError(
        "evidence_corrupted",
        "A request's delivered items do not match the snapshot",
      );
  }
  let items: ReconstructedItem[];
  try {
    items = reconstructContext(snapshot);
  } catch {
    throw new ReplayError("evidence_corrupted", "The snapshot failed hash verification");
  }

  const budgets = parseBudgets(execution.budgets);
  if (budgets === undefined)
    throw new ReplayError("evidence_corrupted", "The recorded budgets are not valid");

  const source: HistoricalSource = {
    runId,
    scenarioId: scenario.id,
    scenarioHash: execution.scenarioHash,
    fixtureHash: execution.fixtureHash,
    taskHash: sha256(scenario.task.instructions),
    snapshot,
    items,
    provider: String(run["provider"]),
    model: String(run["model"]),
    mode: execution.mode,
    verifierVersion: execution.verdict.verifierVersion,
    sourceResult: execution.verdict.result,
    sourceOutcomeClass: execution.outcomeClass,
    budgets,
    writeScope: execution.writeScope,
    finishedAt: execution.finishedAt,
    diagnostic: !(
      execution.verdict.result === "FAIL" && execution.outcomeClass === "semantic_failure"
    ),
    failedObservations: failedObservations(execution.verdict.checks),
  };
  return { source, comparability: compareWithSource(source, target) };
}
