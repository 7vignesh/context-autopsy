import type {
  AssemblySnapshot,
  ProvenanceStore,
  RequestRecord,
  RequestStatus,
  RequestTransition,
  RetrievalResult,
  RunFinish,
  RunRecord,
  GuardExecutionRecord,
  ToolExecutionRow,
} from "@context-autopsy/context";
import { ContextError } from "@context-autopsy/context";
import type { Db, Row } from "./database.js";
import { SqliteGuardStore } from "./guard-store.js";

function parseJson<T>(value: unknown, what: string): T {
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    throw new ContextError("invalid_snapshot", `Stored ${what} is not valid JSON`);
  }
}

export interface StoredRequest {
  readonly requestId: string;
  readonly runId: string;
  readonly conversationId: string;
  readonly requestIndex: number;
  readonly provider: string;
  readonly model: string;
  readonly traceId: string | undefined;
  readonly snapshotId: string | undefined;
  readonly deliveredRevisionIds: readonly string[];
  readonly contextPayloadHash: string | undefined;
  readonly status: RequestStatus;
  readonly preparedAt: string;
  readonly attemptedAt: string | undefined;
  readonly finishedAt: string | undefined;
  readonly failureClass: string | undefined;
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  /** True once the provider call was started, whatever its outcome. */
  readonly attempted: boolean;
}

const text = (value: unknown): string | undefined =>
  value === null || value === undefined ? undefined : String(value);
const num = (value: unknown): number | undefined =>
  value === null || value === undefined ? undefined : Number(value);

function toRequest(row: Row): StoredRequest {
  return {
    requestId: String(row["request_id"]),
    runId: String(row["run_id"]),
    conversationId: String(row["conversation_id"]),
    requestIndex: Number(row["request_index"]),
    provider: String(row["provider"]),
    model: String(row["model"]),
    traceId: text(row["trace_id"]),
    snapshotId: text(row["snapshot_id"]),
    deliveredRevisionIds: parseJson<string[]>(row["delivered_revision_ids_json"], "revision list"),
    contextPayloadHash: text(row["context_payload_hash"]),
    status: String(row["status"]) as RequestStatus,
    preparedAt: String(row["prepared_at"]),
    attemptedAt: text(row["attempted_at"]),
    finishedAt: text(row["finished_at"]),
    failureClass: text(row["failure_class"]),
    inputTokens: num(row["input_tokens"]),
    outputTokens: num(row["output_tokens"]),
    attempted: row["attempted_at"] !== null,
  };
}

/** Argument summary keys that may be stored, each with the one kind of value it may hold. */
const SUMMARY_RULES: Readonly<Record<string, "path" | "count" | "flag">> = {
  path: "path",
  recursive: "flag",
  queryLength: "count",
  edits: "count",
  createsFile: "flag",
  files: "count",
};
const SAFE_TEXT = /^[A-Za-z0-9._@+/-]{1,200}$/;
const MAX_SUMMARY_JSON = 512;

/**
 * Reduces a tool argument summary to bounded scalar facts. Only known keys survive, and each must
 * hold the right kind of value: a plain relative path, a small integer, or a boolean. Anything else
 * is dropped, so file contents, patch text and free text can never be stored through this field.
 */
export function sanitizeToolSummary(
  summary: Readonly<Record<string, unknown>>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(summary)) {
    const rule = Object.hasOwn(SUMMARY_RULES, key) ? SUMMARY_RULES[key] : undefined;
    if (
      rule === "path" &&
      typeof value === "string" &&
      SAFE_TEXT.test(value) &&
      !value.split("/").includes("..")
    )
      out[key] = value;
    else if (
      rule === "count" &&
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= 1_000_000
    )
      out[key] = value;
    else if (rule === "flag" && typeof value === "boolean") out[key] = value;
  }
  return JSON.stringify(out).length <= MAX_SUMMARY_JSON ? out : {};
}
export interface StoredToolExecution {
  readonly runId: string;
  readonly callIndex: number;
  readonly requestId: string | undefined;
  readonly toolName: string;
  readonly status: ToolExecutionRow["status"];
  readonly errorCode: string | undefined;
  readonly durationMs: number;
  readonly summary: Readonly<Record<string, string | number | boolean>>;
}

/** Local persistence of runs, retrievals, assembly snapshots and model request provenance. */
export class SqliteProvenanceStore implements ProvenanceStore {
  constructor(private readonly db: Db) {}

  startRun(run: RunRecord): void {
    this.db.run(
      "INSERT INTO agent_runs (run_id, conversation_id, trace_id, provider, model, started_at, status) VALUES (?, ?, ?, ?, ?, ?, 'running')",
      [run.runId, run.conversationId, run.traceId, run.provider, run.model, run.startedAt],
    );
  }

  finishRun(finish: RunFinish): void {
    this.db.run(
      "UPDATE agent_runs SET finished_at = ?, status = ?, failure_class = ? WHERE run_id = ?",
      [finish.finishedAt, finish.status, finish.failureClass, finish.runId],
    );
  }

  recordRetrieval(runId: string, retrieval: RetrievalResult): void {
    this.db.run(
      `INSERT INTO retrievals (retrieval_id, run_id, project, projects_json, query, top_k, algorithm, algorithm_version,
         retrieved_at, duration_ms, considered, candidates_json, deduplicated_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        retrieval.retrievalId,
        runId,
        retrieval.project,
        JSON.stringify(retrieval.projects),
        retrieval.query,
        retrieval.topK,
        retrieval.algorithm,
        retrieval.algorithmVersion,
        retrieval.retrievedAt,
        retrieval.durationMs,
        retrieval.considered,
        JSON.stringify(
          retrieval.candidates.map((c) => ({
            revisionId: c.revision.revisionId,
            itemId: c.revision.itemId,
            contentHash: c.revision.contentHash,
            rank: c.rank,
            score: c.score,
            matchedTerms: c.matchedTerms,
          })),
        ),
        JSON.stringify(
          retrieval.deduplicated.map((d) => ({
            revisionId: d.revision.revisionId,
            itemId: d.revision.itemId,
            contentHash: d.revision.contentHash,
            score: d.score,
            duplicateOfRevisionId: d.duplicateOfRevisionId,
          })),
        ),
      ],
    );
  }

  recordSnapshot(snapshot: AssemblySnapshot): void {
    this.db.run(
      `INSERT INTO assembly_snapshots (snapshot_id, run_id, retrieval_id, format_version, created_at, config_json,
         included_json, excluded_json, payload, payload_hash, payload_chars)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        snapshot.snapshotId,
        snapshot.runId,
        snapshot.retrievalId,
        snapshot.formatVersion,
        snapshot.createdAt,
        JSON.stringify(snapshot.config),
        JSON.stringify(snapshot.included),
        JSON.stringify(snapshot.excluded),
        snapshot.payload,
        snapshot.payloadHash,
        snapshot.payloadChars,
      ],
    );
  }

  prepareRequest(request: RequestRecord): void {
    this.db.run(
      `INSERT INTO model_requests (request_id, run_id, conversation_id, request_index, provider, model, trace_id,
         snapshot_id, delivered_revision_ids_json, context_payload_hash, status, prepared_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?)`,
      [
        request.requestId,
        request.runId,
        request.conversationId,
        request.requestIndex,
        request.provider,
        request.model,
        request.traceId,
        request.snapshotId,
        JSON.stringify(request.deliveredRevisionIds),
        request.contextPayloadHash,
        request.preparedAt,
      ],
    );
  }

  transitionRequest(t: RequestTransition): void {
    const current = this.db.get(
      "SELECT status, attempted_at FROM model_requests WHERE request_id = ?",
      [t.requestId],
    );
    if (current === undefined) throw new ContextError("invalid_input", "Unknown model request");
    const from = String(current["status"]);
    const allowed: Record<string, readonly string[]> = {
      prepared: ["rejected", "cancelled", "attempted"],
      attempted: ["completed", "failed", "cancelled"],
    };
    if (!(allowed[from] ?? []).includes(t.status)) {
      throw new ContextError("invalid_input", `Request cannot move from ${from} to ${t.status}`);
    }
    const attemptedAt = t.status === "attempted" ? t.at : (text(current["attempted_at"]) ?? null);
    const finishedAt = t.status === "attempted" ? null : t.at;
    this.db.run(
      `UPDATE model_requests SET status = ?, attempted_at = ?, finished_at = ?, failure_class = ?,
         input_tokens = ?, output_tokens = ? WHERE request_id = ?`,
      [
        t.status,
        attemptedAt,
        finishedAt,
        t.failureClass,
        t.inputTokens,
        t.outputTokens,
        t.requestId,
      ],
    );
  }

  recordGuardExecution(record: GuardExecutionRecord): void {
    new SqliteGuardStore(this.db).record(record);
  }

  recordToolExecutions(runId: string, rows: readonly ToolExecutionRow[]): void {
    this.db.transaction(() => {
      for (const row of rows) {
        this.db.run(
          `INSERT INTO tool_executions (run_id, call_index, request_id, tool_name, status, error_code, duration_ms, summary_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            runId,
            row.callIndex,
            row.requestId,
            /^[A-Za-z0-9_.-]{1,64}$/.test(row.toolName) ? row.toolName : "unknown_tool",
            row.status,
            row.errorCode === undefined
              ? undefined
              : /^[a-z_]{1,40}$/.test(row.errorCode)
                ? row.errorCode
                : "unexpected",
            Math.max(0, Math.min(3_600_000, Math.round(row.durationMs))),
            JSON.stringify(sanitizeToolSummary(row.summary)),
          ],
        );
      }
    });
  }

  /** Tool calls of a run in start order. Runs recorded before this table existed have none. */
  listToolExecutions(runId: string): StoredToolExecution[] {
    return this.db
      .all("SELECT * FROM tool_executions WHERE run_id = ? ORDER BY call_index", [runId])
      .map((row) => ({
        runId: String(row["run_id"]),
        callIndex: Number(row["call_index"]),
        requestId: text(row["request_id"]),
        toolName: String(row["tool_name"]),
        status: String(row["status"]) as ToolExecutionRow["status"],
        errorCode: text(row["error_code"]),
        durationMs: Number(row["duration_ms"]),
        summary: parseJson<Record<string, string | number | boolean>>(
          row["summary_json"],
          "tool summary",
        ),
      }));
  }

  getSnapshot(snapshotId: string): AssemblySnapshot | undefined {
    const row = this.db.get("SELECT * FROM assembly_snapshots WHERE snapshot_id = ?", [snapshotId]);
    if (row === undefined) return undefined;
    return Object.freeze({
      snapshotId: String(row["snapshot_id"]),
      runId: String(row["run_id"]),
      retrievalId: text(row["retrieval_id"]),
      formatVersion: Number(row["format_version"]),
      createdAt: String(row["created_at"]),
      config: parseJson(row["config_json"], "config"),
      included: parseJson(row["included_json"], "included list"),
      excluded: parseJson(row["excluded_json"], "excluded list"),
      payload: text(row["payload"]),
      payloadHash: text(row["payload_hash"]),
      payloadChars: Number(row["payload_chars"]),
    }) as AssemblySnapshot;
  }

  getRetrieval(retrievalId: string): Row | undefined {
    return this.db.get("SELECT * FROM retrievals WHERE retrieval_id = ?", [retrievalId]);
  }

  getRun(runId: string): Row | undefined {
    return this.db.get("SELECT * FROM agent_runs WHERE run_id = ?", [runId]);
  }

  listRequests(runId: string): StoredRequest[] {
    return this.db
      .all("SELECT * FROM model_requests WHERE run_id = ? ORDER BY request_index", [runId])
      .map(toRequest);
  }

  /** Revisions that were part of a request whose provider call was actually started. */
  listDeliveredRevisionIds(runId: string): string[][] {
    return this.listRequests(runId)
      .filter((request) => request.attempted)
      .map((request) => [...request.deliveredRevisionIds]);
  }
}
