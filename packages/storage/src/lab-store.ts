import { randomUUID } from "node:crypto";
import type { Db, Row } from "./database.js";

export type LabMode = "simulated" | "live";

/** One scenario run. Plain data, so storage does not depend on the verifier or the lab. */
export interface LabExecutionRecord {
  readonly runId: string;
  readonly scenarioId: string;
  readonly telemetryId: string;
  readonly family: "stale" | "contradictory" | "cross_project" | "clean_control";
  readonly controlOf: string | undefined;
  readonly scenarioHash: string;
  readonly fixtureHash: string;
  readonly mode: LabMode;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outcomeClass:
    "verified_pass" | "semantic_failure" | "incomplete_run" | "infrastructure_error";
  readonly faultExposure:
    | "none"
    | "not_retrieved"
    | "retrieved_excluded"
    | "selected"
    | "attempted"
    | "response_received";
  readonly faultAttempted: boolean;
  readonly faultyRevisionIds: readonly string[];
  readonly retrieval: unknown;
  readonly selection: unknown;
  readonly budgets: unknown;
  /**
   * Operator-defined write scope for the run. Undefined means the default workspace-wide writes;
   * an empty list is read-only. Local metadata only; never sent to Sentry.
   */
  readonly writeScope?: readonly string[] | undefined;
  /** Deliberate pacing wait before provider requests, when measured. */
  readonly pacingWaitMs?: number | undefined;
  /** Time spent inside provider calls, excluding pacing wait, when measured. */
  readonly modelCallMs?: number | undefined;
}

export interface VerdictRecord {
  readonly verifierVersion: string;
  readonly result: "PASS" | "FAIL" | "INCONCLUSIVE";
  /** Full per-check detail, including expected and observed values. Local only. */
  readonly checks: unknown;
  readonly failureCategories: readonly string[];
  readonly passed: number;
  readonly failed: number;
  readonly errored: number;
  readonly verificationMs: number | undefined;
  readonly inconclusiveReason: string | undefined;
}

export interface StoredExecution extends LabExecutionRecord {
  readonly executionId: string;
  readonly verdict: VerdictRecord & { readonly verdictId: string; readonly createdAt: string };
}

const text = (v: unknown): string | undefined =>
  v === null || v === undefined ? undefined : String(v);
const optionalNumber = (v: unknown): number | undefined =>
  v === null || v === undefined ? undefined : Number(v);
const json = (v: unknown): unknown => JSON.parse(String(v));

/** Historical rows have no column or a NULL value; both mean the default unrestricted writes. */
function parseWriteScope(value: unknown): readonly string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = json(value);
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string"))
    throw new Error("The stored write scope is not valid");
  return parsed as readonly string[];
}

function toStored(row: Row, verdictRow: Row): StoredExecution {
  return {
    executionId: String(row["execution_id"]),
    runId: String(row["run_id"]),
    scenarioId: String(row["scenario_id"]),
    telemetryId: String(row["telemetry_id"]),
    family: row["family"] as StoredExecution["family"],
    controlOf: text(row["control_of"]),
    scenarioHash: String(row["scenario_hash"]),
    fixtureHash: String(row["fixture_hash"]),
    mode: row["mode"] as LabMode,
    startedAt: String(row["started_at"]),
    finishedAt: String(row["finished_at"]),
    outcomeClass: row["outcome_class"] as StoredExecution["outcomeClass"],
    faultExposure: row["fault_exposure"] as StoredExecution["faultExposure"],
    faultAttempted: Number(row["fault_attempted"]) === 1,
    faultyRevisionIds: json(row["faulty_revision_ids_json"]) as string[],
    retrieval: json(row["retrieval_json"]),
    selection: json(row["selection_json"]),
    budgets: json(row["budgets_json"]),
    writeScope: parseWriteScope(row["write_scope_json"]),
    pacingWaitMs: optionalNumber(row["pacing_wait_ms"]),
    modelCallMs: optionalNumber(row["model_call_ms"]),
    verdict: {
      verdictId: String(verdictRow["verdict_id"]),
      verifierVersion: String(verdictRow["verifier_version"]),
      result: verdictRow["result"] as VerdictRecord["result"],
      checks: json(verdictRow["checks_json"]),
      failureCategories: json(verdictRow["failure_categories_json"]) as string[],
      passed: Number(verdictRow["passed"]),
      failed: Number(verdictRow["failed"]),
      errored: Number(verdictRow["errored"]),
      verificationMs:
        verdictRow["verification_ms"] === null ? undefined : Number(verdictRow["verification_ms"]),
      inconclusiveReason: text(verdictRow["inconclusive_reason"]),
      createdAt: String(verdictRow["created_at"]),
    },
  };
}

/** Stores scenario executions and their verdicts. Rows are immutable once written. */
export class SqliteLabStore {
  constructor(private readonly db: Db) {}

  /** Writes the execution and its verdict together, or neither. */
  recordExecution(
    execution: LabExecutionRecord,
    verdict: VerdictRecord,
    now: Date = new Date(),
  ): string {
    const executionId = `exe_${randomUUID()}`;
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO lab_executions (execution_id, run_id, scenario_id, telemetry_id, family, control_of, scenario_hash,
           fixture_hash, mode, started_at, finished_at, outcome_class, fault_exposure, fault_attempted,
           faulty_revision_ids_json, retrieval_json, selection_json, budgets_json, write_scope_json,
           pacing_wait_ms, model_call_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          executionId,
          execution.runId,
          execution.scenarioId,
          execution.telemetryId,
          execution.family,
          execution.controlOf,
          execution.scenarioHash,
          execution.fixtureHash,
          execution.mode,
          execution.startedAt,
          execution.finishedAt,
          execution.outcomeClass,
          execution.faultExposure,
          execution.faultAttempted ? 1 : 0,
          JSON.stringify(execution.faultyRevisionIds),
          JSON.stringify(execution.retrieval),
          JSON.stringify(execution.selection),
          JSON.stringify(execution.budgets),
          execution.writeScope === undefined ? null : JSON.stringify(execution.writeScope),
          execution.pacingWaitMs ?? null,
          execution.modelCallMs ?? null,
        ],
      );
      this.db.run(
        `INSERT INTO verdicts (verdict_id, execution_id, verifier_version, result, checks_json, failure_categories_json,
           passed, failed, errored, verification_ms, inconclusive_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `vrd_${randomUUID()}`,
          executionId,
          verdict.verifierVersion,
          verdict.result,
          JSON.stringify(verdict.checks),
          JSON.stringify(verdict.failureCategories),
          verdict.passed,
          verdict.failed,
          verdict.errored,
          verdict.verificationMs,
          verdict.inconclusiveReason,
          now.toISOString(),
        ],
      );
    });
    return executionId;
  }

  getExecution(executionId: string): StoredExecution | undefined {
    const row = this.db.get("SELECT * FROM lab_executions WHERE execution_id = ?", [executionId]);
    if (row === undefined) return undefined;
    const verdict = this.db.get("SELECT * FROM verdicts WHERE execution_id = ?", [executionId]);
    return verdict === undefined ? undefined : toStored(row, verdict);
  }

  getExecutionByRun(runId: string): StoredExecution | undefined {
    const row = this.db.get("SELECT execution_id FROM lab_executions WHERE run_id = ?", [runId]);
    return row === undefined ? undefined : this.getExecution(String(row["execution_id"]));
  }

  listExecutions(scenarioId?: string): StoredExecution[] {
    const rows =
      scenarioId === undefined
        ? this.db.all("SELECT execution_id FROM lab_executions ORDER BY started_at, execution_id")
        : this.db.all(
            "SELECT execution_id FROM lab_executions WHERE scenario_id = ? ORDER BY started_at, execution_id",
            [scenarioId],
          );
    return rows.flatMap((row) => {
      const stored = this.getExecution(String(row["execution_id"]));
      return stored === undefined ? [] : [stored];
    });
  }
}
