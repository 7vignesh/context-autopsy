import { createHash, randomUUID } from "node:crypto";
import { StorageError } from "./database.js";
import type { Db, Row } from "./database.js";
import { SqliteProvenanceStore } from "./provenance-store.js";
import type { StoredToolExecution } from "./provenance-store.js";

/** Bump when the stored shape of an investigation changes. */
export const INVESTIGATION_SCHEMA_VERSION = 1;

export type StoredRunStatus =
  | "planned"
  | "running"
  | "completed"
  | "cancelled"
  | "failed_to_run"
  | "skipped_budget"
  | "skipped_cancelled"
  | "interrupted"
  | "skipped_interrupted"
  | "skipped_provider_failure";
export type StoredInvestigationState =
  "running" | "completed" | "partial" | "cancelled" | "abandoned";
export type FinalInvestigationState = "completed" | "partial" | "cancelled";
export type StoredCheck = "passed" | "failed" | "not_evaluated";

const RUN_STATUSES: readonly StoredRunStatus[] = [
  "planned",
  "running",
  "completed",
  "cancelled",
  "failed_to_run",
  "skipped_budget",
  "skipped_cancelled",
  "interrupted",
  "skipped_interrupted",
  "skipped_provider_failure",
];
const TRANSITIONS: Record<string, readonly StoredRunStatus[]> = {
  planned: [
    "running",
    "failed_to_run",
    "skipped_budget",
    "skipped_cancelled",
    "skipped_interrupted",
    "skipped_provider_failure",
  ],
  running: ["completed", "cancelled", "failed_to_run", "interrupted"],
};

/** Plain data, so storage depends on neither the verifier nor the replay code. */
export interface NewInvestigation {
  readonly investigationId: string;
  readonly sourceRunId: string;
  readonly sourceSnapshotId: string;
  readonly sourcePayloadHash: string | undefined;
  readonly scenarioId: string;
  readonly scenarioHash: string;
  readonly fixtureHash: string;
  readonly taskHash: string;
  readonly sourceProvider: string;
  readonly sourceModel: string;
  readonly sourceMode: "simulated" | "live";
  readonly verifierVersion: string;
  readonly sourceResult: "PASS" | "FAIL" | "INCONCLUSIVE";
  readonly diagnostic: boolean;
  /** Provider, model, mode and effective budgets of the replays. */
  readonly target: unknown;
  readonly budgets: unknown;
  readonly comparable: boolean;
  readonly comparability: unknown;
  readonly seed: string;
  readonly repetitions: number;
  readonly perRunRequestCap: number;
  readonly maxTotalRequests: number;
  readonly plannedRuns: number;
  readonly fundedRuns: number;
  /** Ranking summary: insufficiency, ambiguity and notice. Local only. */
  readonly candidates: unknown;
  readonly traceId: string | undefined;
  /** Present only for an explicitly recorded experimental protocol. */
  readonly protocol?: { readonly id: string; readonly version: string } | undefined;
}

export interface NewCandidate {
  readonly rank: number;
  readonly revisionId: string;
  readonly position: number;
  readonly score: number;
  readonly selectedManually: boolean;
  /** Explanations and evidence. Local only. */
  readonly signals: unknown;
}

export interface NewCondition {
  readonly conditionId: string;
  readonly kind: "baseline" | "remove" | "replace" | "add";
  /** Position in the plan, so conditions read back in the order they were planned. */
  readonly ordinal: number;
  /** Target revision and the IDs and hashes of supplied items. Never their content. */
  readonly spec: unknown;
  readonly manifest: unknown;
}

export interface NewRun {
  readonly runIndex: number;
  readonly conditionId: string;
  readonly repetition: number;
}

export interface RunUpdate {
  readonly runIndex: number;
  readonly status: StoredRunStatus;
  readonly replayRunId?: string | undefined;
  readonly snapshotId?: string | undefined;
  readonly payloadHash?: string | undefined;
  readonly manifest?: unknown;
  readonly verdict?: "PASS" | "FAIL" | "INCONCLUSIVE" | undefined;
  readonly outcomeClass?:
    "verified_pass" | "semantic_failure" | "incomplete_run" | "infrastructure_error" | undefined;
  readonly requestsObserved?: number | undefined;
  readonly requestsReserved?: number | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly latencyMs?: number | undefined;
  /** Deliberate pacing wait before provider requests, when measured. */
  readonly pacingWaitMs?: number | undefined;
  /** Time spent inside provider calls, excluding pacing wait, when measured. */
  readonly modelCallMs?: number | undefined;
  readonly traceId?: string | undefined;
  readonly errorCode?: string | undefined;
}

export interface FinishInvestigation {
  readonly state: FinalInvestigationState;
  readonly baselineFidelity: StoredCheck;
  readonly matchedSettings: StoredCheck;
  readonly requestsObserved: number;
  readonly requestsReserved: number;
  readonly report: {
    readonly schemaVersion: number;
    /** Names the statistical method, so a report can be reproduced and compared. */
    readonly methodVersion: string;
    readonly body: unknown;
  };
}

export interface StoredRun extends Required<Pick<RunUpdate, "runIndex" | "status">> {
  readonly conditionId: string;
  readonly repetition: number;
  readonly replayRunId: string | undefined;
  readonly snapshotId: string | undefined;
  readonly payloadHash: string | undefined;
  readonly manifest: unknown;
  readonly verdict: RunUpdate["verdict"];
  readonly outcomeClass: RunUpdate["outcomeClass"];
  readonly requestsObserved: number | undefined;
  readonly requestsReserved: number | undefined;
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly latencyMs: number | undefined;
  readonly pacingWaitMs: number | undefined;
  readonly modelCallMs: number | undefined;
  readonly traceId: string | undefined;
  readonly errorCode: string | undefined;
  readonly updatedAt: string;
  /** Tool history that was really recorded for the replay run. Empty means none was stored. */
  readonly toolExecutions: readonly StoredToolExecution[];
}

export interface StoredInvestigation extends NewInvestigation {
  readonly schemaVersion: number;
  readonly state: StoredInvestigationState;
  readonly baselineFidelity: StoredCheck | undefined;
  readonly matchedSettings: StoredCheck | undefined;
  readonly requestsObserved: number;
  readonly requestsReserved: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | undefined;
  readonly candidateRows: readonly (NewCandidate & { readonly investigationId: string })[];
  readonly conditions: readonly NewCondition[];
  readonly runs: readonly StoredRun[];
  readonly report:
    | {
        readonly reportId: string;
        readonly schemaVersion: number;
        readonly methodVersion: string;
        readonly reportHash: string;
        readonly body: unknown;
        readonly createdAt: string;
      }
    | undefined;
}

export interface AbandonedInvestigation {
  readonly investigationId: string;
  readonly runsInterrupted: number;
  readonly runsNotStarted: number;
}

export interface RecoveryResult {
  /** Investigations whose owner stopped renewing its lease, now marked abandoned. */
  readonly recovered: readonly AbandonedInvestigation[];
  /** Investigations left alone because another process still holds a live lease. */
  readonly skipped: readonly {
    readonly investigationId: string;
    readonly reason: "lease_active";
    readonly leaseExpiresAt: string;
  }[];
}

export interface StoreOptions {
  /** Identifies this process as the owner of the investigations it begins. Random by default. */
  readonly ownerId?: string;
  /** How long a lease lasts without a heartbeat. Every write by the owner renews it. */
  readonly leaseMs?: number;
}

/** Ten minutes: longer than any single run, which is capped at the run timeout. */
export const DEFAULT_LEASE_MS = 600_000;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CODE = /^[a-z_]{1,40}$/;
const MAX_JSON = 200_000;

function bad(message: string): never {
  throw new StorageError("constraint", message);
}

function json(value: unknown, what: string): string {
  const text = JSON.stringify(value ?? null);
  if (text.length > MAX_JSON) bad(`${what} is too large`);
  return text;
}

/** Correction text must never be stored with a condition. Hashes and IDs are enough. */
function assertNoContent(value: unknown, depth = 0): void {
  if (depth > 6 || value === null || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "content" || key === "text" || key === "prompt")
      bad("Condition specs must not carry content");
    assertNoContent(child, depth + 1);
  }
}

const num = (value: unknown): number | undefined =>
  value === null || value === undefined ? undefined : Number(value);
const str = (value: unknown): string | undefined =>
  value === null || value === undefined ? undefined : String(value);
const parse = (value: unknown): unknown =>
  value === null || value === undefined ? undefined : JSON.parse(String(value));
const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

function parseProtocol(value: unknown): { id: string; version: string } | undefined {
  const parsed = parse(value);
  if (parsed === undefined) return undefined;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    bad("The stored investigation protocol is not valid");
  const record = parsed as Record<string, unknown>;
  if (typeof record["id"] !== "string" || typeof record["version"] !== "string")
    bad("The stored investigation protocol is not valid");
  return { id: record["id"], version: record["version"] };
}

function checkInt(value: number | undefined, what: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
    bad(`${what} must be a non-negative whole number`);
}

/**
 * Stores investigations. Every write is one transaction. Planned runs are written before any run
 * starts. Terminal states are immutable, repeating a write is harmless, and nothing is deleted.
 * Recovery after a crash only marks what was left unfinished: it never starts a run.
 */
export class SqliteInvestigationStore {
  readonly ownerId: string;
  private readonly leaseMs: number;

  constructor(
    private readonly db: Db,
    options: StoreOptions = {},
  ) {
    this.ownerId = options.ownerId ?? `owner_${randomUUID()}`;
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    if (!ID.test(this.ownerId)) bad("Invalid owner ID");
    if (!Number.isSafeInteger(this.leaseMs) || this.leaseMs < 1) bad("Invalid lease length");
  }

  /** Renews this owner lease. Throws if another process owns the investigation. */
  private holdLease(investigationId: string, now: Date): void {
    const lease = this.db.get(
      "SELECT owner_id FROM investigation_leases WHERE investigation_id = ?",
      [investigationId],
    );
    if (lease === undefined || String(lease["owner_id"]) !== this.ownerId)
      throw new StorageError("not_owner", "This process does not own that investigation");
    this.db.run(
      "UPDATE investigation_leases SET heartbeat_at = ?, expires_at = ? WHERE investigation_id = ?",
      [now.toISOString(), new Date(now.getTime() + this.leaseMs).toISOString(), investigationId],
    );
  }

  /** Writes the investigation, its candidates, conditions and planned runs together, or nothing. */
  begin(
    investigation: NewInvestigation,
    candidates: readonly NewCandidate[],
    conditions: readonly NewCondition[],
    runs: readonly NewRun[],
    now: Date = new Date(),
  ): void {
    if (!ID.test(investigation.investigationId)) bad("Invalid investigation ID");
    if (investigation.protocol !== undefined) {
      if (typeof investigation.protocol.id !== "string" || !ID.test(investigation.protocol.id))
        bad("Invalid investigation protocol ID");
      if (
        typeof investigation.protocol.version !== "string" ||
        !ID.test(investigation.protocol.version)
      )
        bad("Invalid investigation protocol version");
    }
    if (investigation.perRunRequestCap > 6 && investigation.protocol === undefined)
      bad("A per-run request cap above six requires a recorded experimental protocol");
    const at = now.toISOString();
    const known = new Set(conditions.map((c) => c.conditionId));
    for (const run of runs)
      if (!known.has(run.conditionId)) bad("A planned run names an unknown condition");
    this.db.transaction(() => {
      if (
        this.db.get("SELECT 1 AS found FROM investigations WHERE investigation_id = ?", [
          investigation.investigationId,
        ]) !== undefined
      )
        throw new StorageError("constraint", "That investigation already exists");
      this.db.run(
        `INSERT INTO investigations (investigation_id, schema_version, source_run_id, source_snapshot_id,
           source_payload_hash, scenario_id, scenario_hash, fixture_hash, task_hash, source_provider, source_model,
           source_mode, verifier_version, source_result, diagnostic, target_json, budgets_json, comparable,
           comparability_json, seed, repetitions, per_run_request_cap, max_total_requests, planned_runs, funded_runs,
           candidates_json, state, trace_id, protocol_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
        [
          investigation.investigationId,
          INVESTIGATION_SCHEMA_VERSION,
          investigation.sourceRunId,
          investigation.sourceSnapshotId,
          investigation.sourcePayloadHash,
          investigation.scenarioId,
          investigation.scenarioHash,
          investigation.fixtureHash,
          investigation.taskHash,
          investigation.sourceProvider,
          investigation.sourceModel,
          investigation.sourceMode,
          investigation.verifierVersion,
          investigation.sourceResult,
          investigation.diagnostic ? 1 : 0,
          json(investigation.target, "target"),
          json(investigation.budgets, "budgets"),
          investigation.comparable ? 1 : 0,
          json(investigation.comparability, "comparability"),
          investigation.seed,
          investigation.repetitions,
          investigation.perRunRequestCap,
          investigation.maxTotalRequests,
          investigation.plannedRuns,
          investigation.fundedRuns,
          investigation.candidates === undefined
            ? undefined
            : json(investigation.candidates, "candidates"),
          investigation.traceId,
          investigation.protocol === undefined
            ? undefined
            : json(investigation.protocol, "protocol"),
          at,
          at,
        ],
      );
      for (const c of candidates) {
        this.db.run(
          `INSERT INTO investigation_candidates (investigation_id, rank, revision_id, position, score, selected_manually, signals_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            investigation.investigationId,
            c.rank,
            c.revisionId,
            c.position,
            c.score,
            c.selectedManually ? 1 : 0,
            json(c.signals, "signals"),
          ],
        );
      }
      for (const c of conditions) {
        assertNoContent(c.spec);
        this.db.run(
          `INSERT INTO investigation_conditions (investigation_id, condition_id, kind, ordinal, spec_json, manifest_json)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            investigation.investigationId,
            c.conditionId,
            c.kind,
            c.ordinal,
            json(c.spec, "spec"),
            c.manifest === undefined ? undefined : json(c.manifest, "manifest"),
          ],
        );
      }
      this.db.run(
        "INSERT INTO investigation_leases (investigation_id, owner_id, acquired_at, heartbeat_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        [
          investigation.investigationId,
          this.ownerId,
          at,
          at,
          new Date(now.getTime() + this.leaseMs).toISOString(),
        ],
      );
      for (const r of runs) {
        this.db.run(
          `INSERT INTO investigation_runs (investigation_id, run_index, condition_id, repetition, status, updated_at)
           VALUES (?, ?, ?, ?, 'planned', ?)`,
          [investigation.investigationId, r.runIndex, r.conditionId, r.repetition, at],
        );
      }
    });
  }

  /**
   * Records one state change of a run. Repeating the same change is a no-op. A change out of a
   * terminal state, or one that skips a step, is rejected.
   */
  updateRun(investigationId: string, update: RunUpdate, now: Date = new Date()): void {
    if (!RUN_STATUSES.includes(update.status)) bad("Unknown run status");
    if (update.errorCode !== undefined && !CODE.test(update.errorCode)) bad("Invalid error code");
    for (const [value, what] of [
      [update.requestsObserved, "requests"],
      [update.requestsReserved, "reserved requests"],
      [update.inputTokens, "input tokens"],
      [update.outputTokens, "output tokens"],
      [update.latencyMs, "latency"],
      [update.pacingWaitMs, "pacing wait"],
      [update.modelCallMs, "model call time"],
    ] as const)
      checkInt(value, what);
    this.db.transaction(() => {
      const inv = this.db.get("SELECT state FROM investigations WHERE investigation_id = ?", [
        investigationId,
      ]);
      if (inv === undefined) throw new StorageError("not_found", "No such investigation");
      const row = this.db.get(
        "SELECT * FROM investigation_runs WHERE investigation_id = ? AND run_index = ?",
        [investigationId, update.runIndex],
      );
      if (row === undefined) throw new StorageError("not_found", "No such planned run");
      const current = String(row["status"]);
      const next = canonicalRun(update);
      if (current === update.status) {
        // The same update again changes nothing. A different one for a finished run is an error.
        if (canonicalRow(row) === next) return;
        if (current !== "planned" && current !== "running")
          throw new StorageError("invalid_transition", "A finished run cannot be changed");
        if (current === "planned") return;
      }
      this.holdLease(investigationId, now);
      if (String(inv["state"]) !== "running")
        throw new StorageError("invalid_transition", "The investigation is no longer running");
      if (!(TRANSITIONS[current] ?? []).includes(update.status))
        throw new StorageError(
          "invalid_transition",
          `A run cannot go from ${current} to ${update.status}`,
        );
      if (update.manifest !== undefined) assertNoContent(update.manifest);
      this.db.run(
        `UPDATE investigation_runs SET status = ?, replay_run_id = ?, snapshot_id = ?, payload_hash = ?,
           manifest_json = ?, verdict = ?, outcome_class = ?, requests_observed = ?, requests_reserved = ?,
           input_tokens = ?, output_tokens = ?, latency_ms = ?, pacing_wait_ms = ?, model_call_ms = ?,
           trace_id = ?, error_code = ?, updated_at = ?
         WHERE investigation_id = ? AND run_index = ?`,
        [
          update.status,
          update.replayRunId,
          update.snapshotId,
          update.payloadHash,
          update.manifest === undefined ? undefined : json(update.manifest, "manifest"),
          update.verdict,
          update.outcomeClass,
          update.requestsObserved,
          update.requestsReserved,
          update.inputTokens,
          update.outputTokens,
          update.latencyMs,
          update.pacingWaitMs,
          update.modelCallMs,
          update.traceId,
          update.errorCode,
          now.toISOString(),
          investigationId,
          update.runIndex,
        ],
      );
    });
  }

  /** Ends the investigation and stores its report in one transaction. Repeating it is a no-op. */
  finish(investigationId: string, finish: FinishInvestigation, now: Date = new Date()): void {
    checkInt(finish.requestsObserved, "requests");
    checkInt(finish.requestsReserved, "reserved requests");
    const body = json(finish.report.body, "report");
    const reportHash = hashOf(body);
    this.db.transaction(() => {
      const inv = this.db.get("SELECT state FROM investigations WHERE investigation_id = ?", [
        investigationId,
      ]);
      if (inv === undefined) throw new StorageError("not_found", "No such investigation");
      const state = String(inv["state"]);
      if (state !== "running") {
        const existing = this.db.get(
          "SELECT report_hash FROM investigation_reports WHERE investigation_id = ? AND schema_version = ? AND method_version = ?",
          [investigationId, finish.report.schemaVersion, finish.report.methodVersion],
        );
        if (state === finish.state && existing?.["report_hash"] === reportHash) return;
        throw new StorageError("invalid_transition", "The investigation is already finished");
      }
      this.holdLease(investigationId, now);
      const open = this.db.get(
        "SELECT COUNT(*) AS n FROM investigation_runs WHERE investigation_id = ? AND status = 'running'",
        [investigationId],
      );
      if (Number(open?.["n"]) > 0)
        throw new StorageError("invalid_transition", "A run is still running");
      this.db.run(
        `UPDATE investigations SET state = ?, baseline_fidelity = ?, matched_settings = ?, requests_observed = ?,
           requests_reserved = ?, updated_at = ?, finished_at = ? WHERE investigation_id = ?`,
        [
          finish.state,
          finish.baselineFidelity,
          finish.matchedSettings,
          finish.requestsObserved,
          finish.requestsReserved,
          now.toISOString(),
          now.toISOString(),
          investigationId,
        ],
      );
      // The investigation is over, so the lease ends with it.
      this.db.run("UPDATE investigation_leases SET expires_at = ? WHERE investigation_id = ?", [
        now.toISOString(),
        investigationId,
      ]);
      this.db.run(
        `INSERT INTO investigation_reports (report_id, investigation_id, schema_version, method_version, report_hash, report_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          `rep_${randomUUID()}`,
          investigationId,
          finish.report.schemaVersion,
          finish.report.methodVersion,
          reportHash,
          body,
          now.toISOString(),
        ],
      );
    });
  }

  /**
   * Recovery for investigations still marked running, for example after a crash. It only touches
   * investigations whose owner stopped renewing its lease. An investigation with a live lease is
   * left alone and reported as skipped, so a second process can never abandon work that another
   * process is still doing. Recovered investigations are marked abandoned, their running runs
   * interrupted and their unstarted runs skipped. It writes records only: it never starts a run
   * and never makes a model request.
   */
  recoverStale(now: Date = new Date()): RecoveryResult {
    return this.db.transaction(() => {
      const at = now.toISOString();
      const recovered: AbandonedInvestigation[] = [];
      const skipped: { investigationId: string; reason: "lease_active"; leaseExpiresAt: string }[] =
        [];
      for (const row of this.db.all(
        "SELECT investigation_id FROM investigations WHERE state = 'running' ORDER BY created_at",
      )) {
        const id = String(row["investigation_id"]);
        const lease = this.db.get(
          "SELECT expires_at FROM investigation_leases WHERE investigation_id = ?",
          [id],
        );
        if (lease !== undefined && String(lease["expires_at"]) > at) {
          skipped.push({
            investigationId: id,
            reason: "lease_active",
            leaseExpiresAt: String(lease["expires_at"]),
          });
          continue;
        }
        const interrupted = this.db.run(
          "UPDATE investigation_runs SET status = 'interrupted', updated_at = ? WHERE investigation_id = ? AND status = 'running'",
          [at, id],
        ).changes;
        const notStarted = this.db.run(
          "UPDATE investigation_runs SET status = 'skipped_interrupted', updated_at = ? WHERE investigation_id = ? AND status = 'planned'",
          [at, id],
        ).changes;
        this.db.run(
          "UPDATE investigations SET state = 'abandoned', updated_at = ?, finished_at = ? WHERE investigation_id = ?",
          [at, at, id],
        );
        recovered.push({
          investigationId: id,
          runsInterrupted: interrupted,
          runsNotStarted: notStarted,
        });
      }
      return { recovered, skipped };
    });
  }
  /** Investigations that are still marked running. */
  listRunning(): string[] {
    return this.db
      .all(
        "SELECT investigation_id FROM investigations WHERE state = 'running' ORDER BY created_at",
      )
      .map((row) => String(row["investigation_id"]));
  }

  list(): { investigationId: string; state: StoredInvestigationState; createdAt: string }[] {
    return this.db
      .all(
        "SELECT investigation_id, state, created_at FROM investigations ORDER BY created_at, investigation_id",
      )
      .map((row) => ({
        investigationId: String(row["investigation_id"]),
        state: row["state"] as StoredInvestigationState,
        createdAt: String(row["created_at"]),
      }));
  }

  /** Rebuilds an investigation from storage alone. Returns tool history only where it was recorded. */
  get(investigationId: string): StoredInvestigation | undefined {
    const row = this.db.get("SELECT * FROM investigations WHERE investigation_id = ?", [
      investigationId,
    ]);
    if (row === undefined) return undefined;
    const provenance = new SqliteProvenanceStore(this.db);
    const runs = this.db
      .all("SELECT * FROM investigation_runs WHERE investigation_id = ? ORDER BY run_index", [
        investigationId,
      ])
      .map<StoredRun>((r) => ({
        runIndex: Number(r["run_index"]),
        conditionId: String(r["condition_id"]),
        repetition: Number(r["repetition"]),
        status: r["status"] as StoredRunStatus,
        replayRunId: str(r["replay_run_id"]),
        snapshotId: str(r["snapshot_id"]),
        payloadHash: str(r["payload_hash"]),
        manifest: parse(r["manifest_json"]),
        verdict: str(r["verdict"]) as RunUpdate["verdict"],
        outcomeClass: str(r["outcome_class"]) as RunUpdate["outcomeClass"],
        requestsObserved: num(r["requests_observed"]),
        requestsReserved: num(r["requests_reserved"]),
        inputTokens: num(r["input_tokens"]),
        outputTokens: num(r["output_tokens"]),
        latencyMs: num(r["latency_ms"]),
        pacingWaitMs: num(r["pacing_wait_ms"]),
        modelCallMs: num(r["model_call_ms"]),
        traceId: str(r["trace_id"]),
        errorCode: str(r["error_code"]),
        updatedAt: String(r["updated_at"]),
        toolExecutions:
          r["replay_run_id"] === null
            ? []
            : provenance.listToolExecutions(String(r["replay_run_id"])),
      }));
    const rep = this.db.get(
      "SELECT * FROM investigation_reports WHERE investigation_id = ? ORDER BY created_at DESC LIMIT 1",
      [investigationId],
    );
    return {
      investigationId,
      schemaVersion: Number(row["schema_version"]),
      sourceRunId: String(row["source_run_id"]),
      sourceSnapshotId: String(row["source_snapshot_id"]),
      sourcePayloadHash: str(row["source_payload_hash"]),
      scenarioId: String(row["scenario_id"]),
      scenarioHash: String(row["scenario_hash"]),
      fixtureHash: String(row["fixture_hash"]),
      taskHash: String(row["task_hash"]),
      sourceProvider: String(row["source_provider"]),
      sourceModel: String(row["source_model"]),
      sourceMode: row["source_mode"] as "simulated" | "live",
      verifierVersion: String(row["verifier_version"]),
      sourceResult: row["source_result"] as NewInvestigation["sourceResult"],
      diagnostic: Number(row["diagnostic"]) === 1,
      target: parse(row["target_json"]),
      budgets: parse(row["budgets_json"]),
      comparable: Number(row["comparable"]) === 1,
      comparability: parse(row["comparability_json"]),
      seed: String(row["seed"]),
      repetitions: Number(row["repetitions"]),
      perRunRequestCap: Number(row["per_run_request_cap"]),
      maxTotalRequests: Number(row["max_total_requests"]),
      plannedRuns: Number(row["planned_runs"]),
      fundedRuns: Number(row["funded_runs"]),
      candidates: parse(row["candidates_json"]),
      traceId: str(row["trace_id"]),
      protocol: parseProtocol(row["protocol_json"]),
      state: row["state"] as StoredInvestigationState,
      baselineFidelity: str(row["baseline_fidelity"]) as StoredCheck | undefined,
      matchedSettings: str(row["matched_settings"]) as StoredCheck | undefined,
      requestsObserved: Number(row["requests_observed"]),
      requestsReserved: Number(row["requests_reserved"]),
      createdAt: String(row["created_at"]),
      updatedAt: String(row["updated_at"]),
      finishedAt: str(row["finished_at"]),
      candidateRows: this.db
        .all("SELECT * FROM investigation_candidates WHERE investigation_id = ? ORDER BY rank", [
          investigationId,
        ])
        .map((c: Row) => ({
          investigationId,
          rank: Number(c["rank"]),
          revisionId: String(c["revision_id"]),
          position: Number(c["position"]),
          score: Number(c["score"]),
          selectedManually: Number(c["selected_manually"]) === 1,
          signals: parse(c["signals_json"]),
        })),
      conditions: this.db
        .all(
          "SELECT * FROM investigation_conditions WHERE investigation_id = ? ORDER BY ordinal, condition_id",
          [investigationId],
        )
        .map((c: Row) => ({
          conditionId: String(c["condition_id"]),
          kind: c["kind"] as NewCondition["kind"],
          ordinal: Number(c["ordinal"]),
          spec: parse(c["spec_json"]),
          manifest: parse(c["manifest_json"]),
        })),
      runs,
      report:
        rep === undefined
          ? undefined
          : {
              reportId: String(rep["report_id"]),
              schemaVersion: Number(rep["schema_version"]),
              methodVersion: String(rep["method_version"]),
              reportHash: String(rep["report_hash"]),
              body: parse(rep["report_json"]),
              createdAt: String(rep["created_at"]),
            },
    };
  }
}

/** A stable text form of the fields of an update, to compare a repeated update with what is stored. */
function canonicalRun(u: RunUpdate): string {
  return JSON.stringify([
    u.status,
    u.replayRunId ?? null,
    u.snapshotId ?? null,
    u.payloadHash ?? null,
    u.manifest === undefined ? null : JSON.stringify(u.manifest),
    u.verdict ?? null,
    u.outcomeClass ?? null,
    u.requestsObserved ?? null,
    u.requestsReserved ?? null,
    u.inputTokens ?? null,
    u.outputTokens ?? null,
    u.latencyMs ?? null,
    u.pacingWaitMs ?? null,
    u.modelCallMs ?? null,
    u.traceId ?? null,
    u.errorCode ?? null,
  ]);
}

function canonicalRow(r: Row): string {
  const n = (v: unknown): unknown => (v === undefined ? null : v);
  return JSON.stringify([
    n(r["status"]),
    n(r["replay_run_id"]),
    n(r["snapshot_id"]),
    n(r["payload_hash"]),
    n(r["manifest_json"]),
    n(r["verdict"]),
    n(r["outcome_class"]),
    n(r["requests_observed"]),
    n(r["requests_reserved"]),
    n(r["input_tokens"]),
    n(r["output_tokens"]),
    n(r["latency_ms"]),
    n(r["pacing_wait_ms"]),
    n(r["model_call_ms"]),
    n(r["trace_id"]),
    n(r["error_code"]),
  ]);
}
