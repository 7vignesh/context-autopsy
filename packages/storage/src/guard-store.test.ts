import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GuardDecision, GuardExecutionRecord, GuardSummary } from "@context-autopsy/context";
import { Db, StorageError } from "./database.js";
import { SqliteGuardStore } from "./guard-store.js";
import { MIGRATIONS } from "./migrations.js";
import { SqliteProvenanceStore } from "./provenance-store.js";

const dirs: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const track = (db: Db): Db => (dbs.push(db), db);

function seed(db: Db, runId: string): void {
  new SqliteProvenanceStore(db).startRun({
    runId,
    conversationId: `c-${runId}`,
    traceId: undefined,
    provider: "p",
    model: "m",
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  for (const suffix of ["in", "out"])
    db.run(
      `INSERT INTO assembly_snapshots (snapshot_id, run_id, retrieval_id, format_version, created_at, config_json, included_json, excluded_json, payload, payload_hash, payload_chars)
       VALUES (?, ?, NULL, 1, 't', '{}', '[]', '[]', NULL, NULL, 0)`,
      [`asm_${runId}_${suffix}`, runId],
    );
}
const decision = (
  id: string,
  action: GuardDecision["action"] = "allow",
  reason: GuardDecision["reasonCode"] = "no_concern",
): GuardDecision => ({
  revisionId: id,
  itemId: id.split("@")[0] as string,
  action,
  reasonCode: reason,
  rule: "basic.test",
  stage: "guard",
  evidence: [{ kind: "metadata", summary: "a fact", details: { n: 1 } }],
  policyVersion: "guard-policy@1",
  originalPosition: 1,
  finalPosition: action === "exclude" ? undefined : 1,
  overrideUsed: false,
  overrideRejected: false,
});
const summary = (patch: Partial<GuardSummary> = {}): GuardSummary => ({
  mode: "basic",
  retrieved: 3,
  evaluated: 2,
  allowed: 1,
  warned: 0,
  demoted: 0,
  excluded: 1,
  upstreamExcluded: 1,
  conflicts: 0,
  ambiguities: 0,
  evidenceRecords: 0,
  evidenceUsed: 0,
  evidenceRejected: 0,
  originalPayloadChars: 400,
  finalPayloadChars: 200,
  reductionPct: 50,
  payloadChanged: true,
  allContextExcluded: false,
  latencyMs: 0.4,
  recommendations: 1,
  ...patch,
});
const record = (
  runId: string,
  id: string,
  patch: Partial<GuardExecutionRecord> = {},
): GuardExecutionRecord => ({
  executionId: `gex_${id}`,
  runId,
  mode: "basic",
  executionMode: "simulated",
  policyName: "basic-guard",
  policyVersion: "guard-policy@1",
  configHash: "c".repeat(64),
  config: { version: "guard-policy@1" },
  retrievalId: undefined,
  inputSnapshotId: `asm_${runId}_in`,
  inputPayloadHash: "i".repeat(64),
  outputSnapshotId: `asm_${runId}_out`,
  outputPayloadHash: "o".repeat(64),
  decisions: [decision("a@1"), decision("b@1", "exclude", "superseded")],
  upstream: [{ revisionId: "z@1", itemId: "z", stage: "assembly", reason: "max_items" }],
  summary: summary(),
  recommendations: [
    {
      type: "correct_outdated_memory",
      title: "t",
      explanation: "e",
      revisionIds: ["b@1"],
      evidence: [],
      observedEffect: undefined,
      limitations: ["l"],
      suggestedAction: "do it",
      requiresApproval: true,
    },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});

describe("migration 6", () => {
  it("upgrades a version 5 database without touching its records", () => {
    const dir = mkdtempSync(join(tmpdir(), "ca-guard-"));
    dirs.push(dir);
    const path = join(dir, "x.db");
    const old = Db.open({ path, migrations: MIGRATIONS.filter((m) => m.version <= 5) });
    seed(old, "r1");
    const before = JSON.stringify(old.all("SELECT * FROM agent_runs"));
    old.close();
    const db = track(Db.open({ path }));
    expect(JSON.stringify(db.all("SELECT * FROM agent_runs"))).toBe(before);
    expect(db.get("SELECT COUNT(*) AS n FROM guard_executions")?.["n"]).toBe(0);
    // No guard record is made up for a run from before guards existed.
    expect(new SqliteGuardStore(db).getForRun("r1")).toBeUndefined();
  });
});

describe("SqliteGuardStore", () => {
  const fresh = () => {
    const db = track(Db.open({ path: ":memory:" }));
    for (const r of ["r1", "r2", "r3"]) seed(db, r);
    return { db, store: new SqliteGuardStore(db) };
  };

  it("stores and reads back the decisions, the upstream exclusions, the summary and the recommendations", () => {
    const { store } = fresh();
    store.record(record("r1", "1"));
    const got = store.getForRun("r1")!;
    expect(got).toMatchObject({
      executionId: "gex_1",
      mode: "basic",
      executionMode: "simulated",
      policyName: "basic-guard",
      configHash: "c".repeat(64),
      inputSnapshotId: "asm_r1_in",
      outputSnapshotId: "asm_r1_out",
    });
    expect(
      got.decisions.map((d) => [
        d.revisionId,
        d.action,
        d.reasonCode,
        d.originalPosition,
        d.finalPosition,
      ]),
    ).toEqual([
      ["a@1", "allow", "no_concern", 1, 1],
      ["b@1", "exclude", "superseded", 1, undefined],
    ]);
    expect(got.decisions[0]?.evidence[0]).toMatchObject({ kind: "metadata", details: { n: 1 } });
    expect(got.upstream).toEqual([
      { revisionId: "z@1", itemId: "z", stage: "assembly", reason: "max_items" },
    ]);
    expect(got.summary).toEqual(summary());
    expect(got.recommendations[0]).toMatchObject({
      type: "correct_outdated_memory",
      requiresApproval: true,
    });
    expect(store.get("gex_1")).toEqual(got);
  });

  it("is atomic: a failure part-way leaves nothing behind", () => {
    const { db, store } = fresh();
    expect(() => store.record(record("r1", "1", { outputSnapshotId: "asm_missing" }))).toThrow();
    expect(() =>
      store.record(record("r1", "2", { decisions: [decision("a@1"), decision("a@1")] })),
    ).toThrow();
    for (const t of ["guard_executions", "guard_decisions", "guard_recommendations"])
      expect(db.get(`SELECT COUNT(*) AS n FROM ${t}`)?.["n"]).toBe(0);
  });

  it("keeps foreign keys and allows one guard record per run", () => {
    const { store } = fresh();
    expect(() => store.record(record("nope", "1"))).toThrow();
    store.record(record("r1", "1"));
    expect(() => store.record(record("r1", "2"))).toThrow();
  });

  it("makes guard records immutable and permanent", () => {
    const { db, store } = fresh();
    store.record(record("r1", "1"));
    for (const [t, set] of [
      ["guard_executions", "mode = 'none'"],
      ["guard_decisions", "action = 'allow'"],
      ["guard_recommendations", "type = 'no_action'"],
    ])
      expect(() => db.run(`UPDATE ${t} SET ${set}`)).toThrow(/immutable/);
    for (const t of ["guard_executions", "guard_decisions", "guard_recommendations"])
      expect(() => db.run(`DELETE FROM ${t}`)).toThrow(/never deleted/);
  });

  it("refuses to store memory text", () => {
    const { store } = fresh();
    const leaky = record("r1", "1", {
      decisions: [
        {
          ...decision("a@1"),
          evidence: [{ kind: "metadata", summary: "x", details: { content: "secret" } } as never],
        },
      ],
    });
    expect(() => store.record(leaky)).toThrow(StorageError);
    expect(() => store.record(record("r1", "2", { config: { prompt: "hello" } }))).toThrow(
      /content/,
    );
  });

  it("tells guarded runs from unguarded ones", () => {
    const { store } = fresh();
    store.record(record("r1", "1", { mode: "none", policyName: "no-guard" }));
    expect(store.getForRun("r1")?.mode).toBe("none");
    expect(store.getForRun("r2")).toBeUndefined();
  });

  it("compares policies on exactly the same input", () => {
    const { store } = fresh();
    const input = "9".repeat(64);
    store.record(
      record("r1", "none", {
        mode: "none",
        policyName: "no-guard",
        inputPayloadHash: input,
        decisions: [decision("a@1"), decision("b@1", "allow", "guard_disabled")],
      }),
    );
    store.record(record("r2", "basic", { inputPayloadHash: input }));
    store.record(record("r3", "other", { inputPayloadHash: "8".repeat(64) }));
    expect(
      store
        .listByInput(input)
        .map((e) => e.mode)
        .sort(),
    ).toEqual(["basic", "none"]);
    expect(store.compare("gex_none", "gex_basic")).toEqual([
      {
        revisionId: "b@1",
        a: { action: "allow", reasonCode: "guard_disabled" },
        b: { action: "exclude", reasonCode: "superseded" },
      },
    ]);
    expect(store.compare("gex_basic", "gex_basic")).toEqual([]);
    expect(() => store.compare("gex_basic", "nope")).toThrow(StorageError);
  });

  it("is reachable through the provenance store", () => {
    const { db } = fresh();
    new SqliteProvenanceStore(db).recordGuardExecution(record("r1", "1"));
    expect(new SqliteGuardStore(db).getForRun("r1")?.executionId).toBe("gex_1");
  });
});
