import type {
  GuardDecision,
  GuardExecutionRecord,
  GuardSummary,
  RemediationSuggestion,
  UpstreamExclusion,
} from "@context-autopsy/context";
import { StorageError } from "./database.js";
import type { Db, Row } from "./database.js";

const MAX_JSON = 200_000;
const json = (value: unknown, what: string): string => {
  const text = JSON.stringify(value ?? null);
  if (text.length > MAX_JSON) throw new StorageError("constraint", `${what} is too large`);
  return text;
};
const num = (v: unknown): number | undefined =>
  v === null || v === undefined ? undefined : Number(v);
const str = (v: unknown): string | undefined =>
  v === null || v === undefined ? undefined : String(v);

/** Memory text must never be stored with a guard record. Only IDs, labels and numbers. */
function assertNoText(value: unknown, depth = 0): void {
  if (depth > 6 || value === null || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "content" || key === "text" || key === "prompt" || key === "payload")
      throw new StorageError("constraint", "Guard records must not carry content");
    assertNoText(child, depth + 1);
  }
}

export interface StoredGuardExecution extends Omit<
  GuardExecutionRecord,
  "decisions" | "upstream" | "recommendations" | "summary"
> {
  readonly decisions: readonly GuardDecision[];
  readonly upstream: readonly UpstreamExclusion[];
  readonly recommendations: readonly RemediationSuggestion[];
  readonly summary: GuardSummary;
}

export interface DecisionDifference {
  readonly revisionId: string;
  readonly a: { readonly action: string; readonly reasonCode: string } | undefined;
  readonly b: { readonly action: string; readonly reasonCode: string } | undefined;
}

/** Stores what each guard decided. Records are written once, in one transaction, and never change. */
export class SqliteGuardStore {
  constructor(private readonly db: Db) {}

  record(record: GuardExecutionRecord): void {
    assertNoText(record.config);
    for (const d of record.decisions) assertNoText(d.evidence);
    for (const r of record.recommendations) assertNoText(r.evidence);
    const s = record.summary;
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO guard_executions (execution_id, run_id, mode, execution_mode, policy_name, policy_version,
           config_hash, config_json, retrieval_id, input_snapshot_id, input_payload_hash, output_snapshot_id,
           output_payload_hash, payload_changed, retrieved, evaluated, allowed, warned, demoted, excluded,
           upstream_excluded, conflicts, ambiguities, evidence_records, evidence_used, evidence_rejected,
           original_chars, final_chars, reduction_pct, all_context_excluded, latency_ms, recommendations, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.executionId,
          record.runId,
          record.mode,
          record.executionMode,
          record.policyName,
          record.policyVersion,
          record.configHash,
          json(record.config, "config"),
          record.retrievalId,
          record.inputSnapshotId,
          record.inputPayloadHash,
          record.outputSnapshotId,
          record.outputPayloadHash,
          s.payloadChanged ? 1 : 0,
          s.retrieved,
          s.evaluated,
          s.allowed,
          s.warned,
          s.demoted,
          s.excluded,
          s.upstreamExcluded,
          s.conflicts,
          s.ambiguities,
          s.evidenceRecords,
          s.evidenceUsed,
          s.evidenceRejected,
          s.originalPayloadChars,
          s.finalPayloadChars,
          s.reductionPct,
          s.allContextExcluded ? 1 : 0,
          s.latencyMs,
          s.recommendations,
          record.createdAt,
        ],
      );
      let ordinal = 0;
      const insertDecision = (d: GuardDecision): void => {
        this.db.run(
          `INSERT INTO guard_decisions (execution_id, ordinal, revision_id, item_id, stage, action, reason_code, rule,
             policy_version, original_position, final_position, override_used, override_rejected, evidence_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            record.executionId,
            ordinal,
            d.revisionId,
            d.itemId,
            d.stage,
            d.action,
            d.reasonCode,
            d.rule,
            d.policyVersion,
            d.originalPosition,
            d.finalPosition,
            d.overrideUsed ? 1 : 0,
            d.overrideRejected ? 1 : 0,
            json(d.evidence, "evidence"),
          ],
        );
        ordinal += 1;
      };
      record.decisions.forEach(insertDecision);
      // Items an earlier stage excluded are stored with that stage, so the stage is never lost.
      for (const u of record.upstream)
        insertDecision({
          revisionId: u.revisionId,
          itemId: u.itemId,
          action: "exclude",
          reasonCode: "excluded_upstream",
          rule: `${u.stage}.${u.reason}`,
          stage: u.stage,
          evidence: [],
          policyVersion: record.policyVersion,
          originalPosition: undefined,
          finalPosition: undefined,
          overrideUsed: false,
          overrideRejected: false,
        });
      record.recommendations.forEach((r, i) => {
        this.db.run(
          `INSERT INTO guard_recommendations (execution_id, ordinal, type, requires_approval, revision_ids_json, body_json)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            record.executionId,
            i,
            r.type,
            r.requiresApproval ? 1 : 0,
            json(r.revisionIds, "revisions"),
            json(r, "recommendation"),
          ],
        );
      });
    });
  }

  /** The guard record of a run, or undefined if the run was not guarded (or predates guards). */
  getForRun(runId: string): StoredGuardExecution | undefined {
    const row = this.db.get("SELECT * FROM guard_executions WHERE run_id = ?", [runId]);
    return row === undefined ? undefined : this.read(row);
  }

  get(executionId: string): StoredGuardExecution | undefined {
    const row = this.db.get("SELECT * FROM guard_executions WHERE execution_id = ?", [executionId]);
    return row === undefined ? undefined : this.read(row);
  }

  /** Executions that saw exactly the same unguarded context, to compare policies on one input. */
  listByInput(inputPayloadHash: string): {
    executionId: string;
    runId: string;
    mode: string;
    policyName: string;
    configHash: string;
  }[] {
    return this.db
      .all(
        "SELECT execution_id, run_id, mode, policy_name, config_hash FROM guard_executions WHERE input_payload_hash = ? ORDER BY created_at, execution_id",
        [inputPayloadHash],
      )
      .map((r) => ({
        executionId: String(r["execution_id"]),
        runId: String(r["run_id"]),
        mode: String(r["mode"]),
        policyName: String(r["policy_name"]),
        configHash: String(r["config_hash"]),
      }));
  }

  /** Where two executions decided differently on the same revisions. Equal decisions are left out. */
  compare(executionA: string, executionB: string): DecisionDifference[] {
    const a = this.get(executionA);
    const b = this.get(executionB);
    if (a === undefined || b === undefined)
      throw new StorageError("not_found", "No such guard execution");
    const view = (e: StoredGuardExecution) =>
      new Map(
        e.decisions.map((d) => [d.revisionId, { action: d.action, reasonCode: d.reasonCode }]),
      );
    const left = view(a);
    const right = view(b);
    return [...new Set([...left.keys(), ...right.keys()])].sort().flatMap((revisionId) => {
      const x = left.get(revisionId);
      const y = right.get(revisionId);
      return x?.action === y?.action && x?.reasonCode === y?.reasonCode
        ? []
        : [{ revisionId, a: x, b: y }];
    });
  }

  private read(row: Row): StoredGuardExecution {
    const id = String(row["execution_id"]);
    const decisionRows = this.db.all(
      "SELECT * FROM guard_decisions WHERE execution_id = ? ORDER BY ordinal",
      [id],
    );
    const decisions: GuardDecision[] = [];
    const upstream: UpstreamExclusion[] = [];
    for (const r of decisionRows) {
      const stage = String(r["stage"]) as GuardDecision["stage"];
      if (stage !== "guard") {
        upstream.push({
          revisionId: String(r["revision_id"]),
          itemId: String(r["item_id"]),
          stage,
          reason: String(r["rule"]).slice(stage.length + 1),
        });
        continue;
      }
      decisions.push({
        revisionId: String(r["revision_id"]),
        itemId: String(r["item_id"]),
        action: String(r["action"]) as GuardDecision["action"],
        reasonCode: String(r["reason_code"]) as GuardDecision["reasonCode"],
        rule: String(r["rule"]),
        stage,
        evidence: JSON.parse(String(r["evidence_json"])) as GuardDecision["evidence"],
        policyVersion: String(r["policy_version"]),
        originalPosition: num(r["original_position"]),
        finalPosition: num(r["final_position"]),
        overrideUsed: Number(r["override_used"]) === 1,
        overrideRejected: Number(r["override_rejected"]) === 1,
      });
    }
    const recommendations = this.db
      .all("SELECT body_json FROM guard_recommendations WHERE execution_id = ? ORDER BY ordinal", [
        id,
      ])
      .map((r) => JSON.parse(String(r["body_json"])) as RemediationSuggestion);
    const n = (k: string): number => Number(row[k]);
    return {
      executionId: id,
      runId: String(row["run_id"]),
      mode: String(row["mode"]) as StoredGuardExecution["mode"],
      executionMode: String(row["execution_mode"]) as StoredGuardExecution["executionMode"],
      policyName: String(row["policy_name"]),
      policyVersion: String(row["policy_version"]),
      configHash: String(row["config_hash"]),
      config: JSON.parse(String(row["config_json"])),
      retrievalId: str(row["retrieval_id"]),
      inputSnapshotId: String(row["input_snapshot_id"]),
      inputPayloadHash: str(row["input_payload_hash"]),
      outputSnapshotId: String(row["output_snapshot_id"]),
      outputPayloadHash: str(row["output_payload_hash"]),
      decisions,
      upstream,
      recommendations,
      createdAt: String(row["created_at"]),
      summary: {
        mode: String(row["mode"]) as GuardSummary["mode"],
        retrieved: n("retrieved"),
        evaluated: n("evaluated"),
        allowed: n("allowed"),
        warned: n("warned"),
        demoted: n("demoted"),
        excluded: n("excluded"),
        upstreamExcluded: n("upstream_excluded"),
        conflicts: n("conflicts"),
        ambiguities: n("ambiguities"),
        evidenceRecords: n("evidence_records"),
        evidenceUsed: n("evidence_used"),
        evidenceRejected: n("evidence_rejected"),
        originalPayloadChars: n("original_chars"),
        finalPayloadChars: n("final_chars"),
        reductionPct: n("reduction_pct"),
        payloadChanged: Number(row["payload_changed"]) === 1,
        allContextExcluded: Number(row["all_context_excluded"]) === 1,
        latencyMs: n("latency_ms"),
        recommendations: n("recommendations"),
      },
    };
  }
}
