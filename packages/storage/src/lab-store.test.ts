import { afterEach, describe, expect, it } from "vitest";
import { Db } from "./database.js";
import { MIGRATIONS } from "./migrations.js";
import { SqliteLabStore } from "./lab-store.js";
import type { LabExecutionRecord, VerdictRecord } from "./lab-store.js";
import { cleanup, setup, tempDbPath, track } from "./test-support.js";

afterEach(cleanup);

const hash = "a".repeat(64);
const execution = (
  runId: string,
  overrides: Partial<LabExecutionRecord> = {},
): LabExecutionRecord => ({
  runId,
  scenarioId: "stale-api-version",
  telemetryId: "scn_b7m2x4",
  family: "stale",
  controlOf: undefined,
  scenarioHash: hash,
  fixtureHash: hash,
  mode: "simulated",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:05.000Z",
  outcomeClass: "semantic_failure",
  faultExposure: "response_received",
  faultAttempted: true,
  faultyRevisionIds: ["mem-a01@1"],
  retrieval: { topK: 5 },
  selection: {},
  budgets: { maxModelCalls: 6 },
  ...overrides,
});
const verdict: VerdictRecord = {
  verifierVersion: "1.0.0",
  result: "FAIL",
  checks: [{ id: "c1", outcome: "fail", expected: "calls buildUrl", observed: "calls seen: none" }],
  failureCategories: ["missing_required_pattern"],
  passed: 2,
  failed: 1,
  errored: 0,
  verificationMs: 3.5,
  inconclusiveReason: undefined,
};
const run = (runId: string) => ({
  runId,
  conversationId: "c",
  traceId: undefined,
  provider: "p",
  model: "m",
  startedAt: "2026-01-01T00:00:00.000Z",
});

describe("SqliteLabStore", () => {
  it("stores and reads back an execution with its verdict", () => {
    const { db, store } = setup();
    store.startRun(run("run-1"));
    const labs = new SqliteLabStore(db);
    const id = labs.recordExecution(
      execution("run-1"),
      verdict,
      new Date("2026-01-01T00:01:00.000Z"),
    );
    const stored = labs.getExecution(id)!;
    expect(stored).toMatchObject({
      runId: "run-1",
      scenarioId: "stale-api-version",
      faultAttempted: true,
      outcomeClass: "semantic_failure",
      faultyRevisionIds: ["mem-a01@1"],
    });
    expect(stored.verdict).toMatchObject({
      result: "FAIL",
      failureCategories: ["missing_required_pattern"],
      verificationMs: 3.5,
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    expect(stored.verdict.checks).toEqual(verdict.checks);
    expect(labs.getExecutionByRun("run-1")?.executionId).toBe(id);
    expect(labs.listExecutions("stale-api-version")).toHaveLength(1);
    expect(labs.listExecutions("other")).toEqual([]);
  });

  it("requires an existing run and writes nothing when the run is unknown", () => {
    const { db } = setup();
    const labs = new SqliteLabStore(db);
    expect(() => labs.recordExecution(execution("missing"), verdict)).toThrow(/FOREIGN KEY/i);
    expect(db.get("SELECT COUNT(*) AS n FROM lab_executions")).toEqual({ n: 0 });
    expect(db.get("SELECT COUNT(*) AS n FROM verdicts")).toEqual({ n: 0 });
  });

  it("rolls back the execution when the verdict is invalid", () => {
    const { db, store } = setup();
    store.startRun(run("run-1"));
    const labs = new SqliteLabStore(db);
    expect(() =>
      labs.recordExecution(execution("run-1"), { ...verdict, result: "MAYBE" as never }),
    ).toThrow();
    expect(db.get("SELECT COUNT(*) AS n FROM lab_executions")).toEqual({ n: 0 });
  });

  it("allows one execution per run and enforces enumerated values", () => {
    const { db, store } = setup();
    store.startRun(run("run-1"));
    const labs = new SqliteLabStore(db);
    labs.recordExecution(execution("run-1"), verdict);
    expect(() => labs.recordExecution(execution("run-1"), verdict)).toThrow();
    store.startRun(run("run-2"));
    expect(() =>
      labs.recordExecution(execution("run-2", { family: "other" as never }), verdict),
    ).toThrow();
    expect(() =>
      labs.recordExecution(execution("run-2", { faultExposure: "somewhere" as never }), verdict),
    ).toThrow();
    expect(() =>
      labs.recordExecution(execution("run-2", { scenarioHash: "short" }), verdict),
    ).toThrow();
  });

  it("stores pacing wait and model call time separately from wall latency", () => {
    const { db, store } = setup();
    store.startRun(run("run-1"));
    store.startRun(run("run-2"));
    const labs = new SqliteLabStore(db);
    const paced = labs.recordExecution(
      execution("run-1", { pacingWaitMs: 15000, modelCallMs: 420 }),
      verdict,
    );
    const unpaced = labs.recordExecution(execution("run-2"), verdict);
    expect(labs.getExecution(paced)).toMatchObject({ pacingWaitMs: 15000, modelCallMs: 420 });
    expect(labs.getExecution(unpaced)?.pacingWaitMs).toBeUndefined();
    expect(labs.getExecution(unpaced)?.modelCallMs).toBeUndefined();
    expect(
      db.get("SELECT pacing_wait_ms, model_call_ms FROM lab_executions WHERE execution_id = ?", [
        paced,
      ]),
    ).toEqual({ pacing_wait_ms: 15000, model_call_ms: 420 });
  });

  it("keeps executions and verdicts immutable", () => {
    const { db, store } = setup();
    store.startRun(run("run-1"));
    const labs = new SqliteLabStore(db);
    labs.recordExecution(execution("run-1"), verdict);
    expect(() => db.run("UPDATE verdicts SET result = 'PASS'")).toThrow(/immutable/);
    expect(() => db.run("UPDATE lab_executions SET outcome_class = 'verified_pass'")).toThrow(
      /immutable/,
    );
  });

  it("records the operator write scope without changing unscoped or historical reads", () => {
    const { db, store } = setup();
    store.startRun(run("run-1"));
    store.startRun(run("run-2"));
    store.startRun(run("run-3"));
    const labs = new SqliteLabStore(db);
    const unscoped = labs.recordExecution(execution("run-1"), verdict);
    const scoped = labs.recordExecution(
      execution("run-2", { writeScope: ["src/api.ts"] }),
      verdict,
    );
    const readOnly = labs.recordExecution(execution("run-3", { writeScope: [] }), verdict);
    expect(labs.getExecution(unscoped)?.writeScope).toBeUndefined();
    expect(labs.getExecution(scoped)?.writeScope).toEqual(["src/api.ts"]);
    expect(labs.getExecution(readOnly)?.writeScope).toEqual([]);
    expect(
      db.get("SELECT write_scope_json FROM lab_executions WHERE execution_id = ?", [unscoped])?.[
        "write_scope_json"
      ],
    ).toBeNull();
    expect(
      db.get("SELECT write_scope_json FROM lab_executions WHERE execution_id = ?", [scoped])?.[
        "write_scope_json"
      ],
    ).toBe('["src/api.ts"]');
    expect(
      db.get("SELECT write_scope_json FROM lab_executions WHERE execution_id = ?", [readOnly])?.[
        "write_scope_json"
      ],
    ).toBe("[]");
  });

  it("keeps a pre-write-scope database readable read-only and after migration", async () => {
    const path = await tempDbPath();
    const old = track(
      Db.open({ path, migrations: MIGRATIONS.filter((migration) => migration.version <= 6) }),
    );
    old.run(
      "INSERT INTO agent_runs (run_id, conversation_id, provider, model, started_at, status) VALUES ('legacy','c','p','m','2026-01-01T00:00:00.000Z','completed')",
    );
    old.run(
      `INSERT INTO lab_executions (execution_id, run_id, scenario_id, telemetry_id, family, control_of,
         scenario_hash, fixture_hash, mode, started_at, finished_at, outcome_class, fault_exposure,
         fault_attempted, faulty_revision_ids_json, retrieval_json, selection_json, budgets_json)
       VALUES ('exe_legacy','legacy','stale-api-version','scn_b7m2x4','stale',NULL,?,?,'simulated',
         '2026-01-01T00:00:00.000Z','2026-01-01T00:00:01.000Z','semantic_failure','none',0,'[]','{}','{}','{}')`,
      [hash, hash],
    );
    old.run(
      `INSERT INTO verdicts (verdict_id, execution_id, verifier_version, result, checks_json,
         failure_categories_json, passed, failed, errored, verification_ms, inconclusive_reason, created_at)
       VALUES ('vrd_legacy','exe_legacy','1.0.0','FAIL','[]','[]',0,1,0,1.5,NULL,'2026-01-01T00:00:01.000Z')`,
    );
    old.close();

    const readOnly = Db.openReadOnly(path, 5);
    expect(readOnly.schemaVersion()).toBe(6);
    expect(new SqliteLabStore(readOnly).getExecution("exe_legacy")).toMatchObject({
      executionId: "exe_legacy",
      writeScope: undefined,
      verdict: { result: "FAIL" },
    });
    readOnly.close();

    const migrated = track(Db.open({ path }));
    expect(migrated.schemaVersion()).toBe(8);
    const legacy = new SqliteLabStore(migrated).getExecution("exe_legacy");
    expect(legacy?.writeScope).toBeUndefined();
    expect(legacy?.pacingWaitMs).toBeUndefined();
    expect(legacy?.modelCallMs).toBeUndefined();
    expect(
      migrated.get(
        "SELECT write_scope_json FROM lab_executions WHERE execution_id = 'exe_legacy'",
      )?.["write_scope_json"],
    ).toBeNull();
  });

  it("stores hostile text as data", () => {
    const { db, store } = setup();
    store.startRun(run("run-1"));
    const labs = new SqliteLabStore(db);
    const evil = "'); DROP TABLE verdicts; --";
    const id = labs.recordExecution(execution("run-1", { scenarioId: evil.slice(0, 40) }), {
      ...verdict,
      inconclusiveReason: evil,
    });
    expect(labs.getExecution(id)?.verdict.inconclusiveReason).toBe(evil);
    expect(db.get("SELECT COUNT(*) AS n FROM verdicts")).toEqual({ n: 1 });
  });
});
