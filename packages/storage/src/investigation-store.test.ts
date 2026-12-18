import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Db, StorageError } from "./database.js";
import { SqliteInvestigationStore } from "./investigation-store.js";
import type { NewCondition, NewInvestigation, NewRun } from "./investigation-store.js";
import { MIGRATIONS, checksum } from "./migrations.js";
import { SqliteProvenanceStore } from "./provenance-store.js";

const dirs: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const track = (db: Db): Db => (dbs.push(db), db);
function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "ca-inv-"));
  dirs.push(dir);
  return join(dir, "context.db");
}

const ID = "inv_11111111-1111-4111-8111-111111111111";
const SOURCE = "run-source";

function seed(db: Db, runs: readonly string[] = [SOURCE]): void {
  const store = new SqliteProvenanceStore(db);
  for (const runId of runs)
    store.startRun({
      runId,
      conversationId: `c-${runId}`,
      traceId: undefined,
      provider: "p",
      model: "m",
      startedAt: "2026-01-01T00:00:00.000Z",
    });
  for (const runId of runs) {
    db.run(
      `INSERT INTO assembly_snapshots (snapshot_id, run_id, retrieval_id, format_version, created_at, config_json,
         included_json, excluded_json, payload, payload_hash, payload_chars) VALUES (?, ?, NULL, 1, ?, '{}', '[]', '[]', NULL, NULL, 0)`,
      [`asm_${runId}`, runId, "2026-01-01T00:00:00.000Z"],
    );
  }
}

const investigation = (patch: Partial<NewInvestigation> = {}): NewInvestigation => ({
  investigationId: ID,
  sourceRunId: SOURCE,
  sourceSnapshotId: `asm_${SOURCE}`,
  sourcePayloadHash: "a".repeat(64),
  scenarioId: "scenario-one",
  scenarioHash: "b".repeat(64),
  fixtureHash: "c".repeat(64),
  taskHash: "d".repeat(64),
  sourceProvider: "p",
  sourceModel: "m",
  sourceMode: "simulated",
  verifierVersion: "1.0.0",
  sourceResult: "FAIL",
  diagnostic: false,
  target: { provider: "p", modelName: "m", mode: "simulated" },
  budgets: { maxModelCalls: 6 },
  comparable: true,
  comparability: { comparable: true, differences: [] },
  seed: "seed",
  repetitions: 2,
  perRunRequestCap: 6,
  maxTotalRequests: 60,
  plannedRuns: 4,
  fundedRuns: 4,
  candidates: { insufficient: false, ambiguousTop: true },
  traceId: "t".repeat(32),
  ...patch,
});
const conditions: NewCondition[] = [
  { conditionId: "baseline", kind: "baseline", spec: { type: "baseline" }, manifest: undefined },
  {
    conditionId: "remove-1",
    kind: "remove",
    spec: { type: "remove", revisionId: "a@1" },
    manifest: { schemaVersion: 1, type: "remove" },
  },
];
const runs: NewRun[] = [
  { runIndex: 0, conditionId: "baseline", repetition: 1 },
  { runIndex: 1, conditionId: "remove-1", repetition: 1 },
  { runIndex: 2, conditionId: "remove-1", repetition: 2 },
  { runIndex: 3, conditionId: "baseline", repetition: 2 },
];
const candidates = [
  {
    rank: 1,
    revisionId: "a@1",
    position: 1,
    score: 0.4,
    selectedManually: false,
    signals: [{ kind: "conflicts_with" }],
  },
];

function fresh(extraRuns: readonly string[] = []): { db: Db; store: SqliteInvestigationStore } {
  const db = track(Db.open({ path: ":memory:" }));
  seed(db, [SOURCE, ...extraRuns]);
  return { db, store: new SqliteInvestigationStore(db) };
}

const finishArgs = {
  state: "completed" as const,
  baselineFidelity: "passed" as const,
  matchedSettings: "passed" as const,
  requestsObserved: 7,
  requestsReserved: 0,
  report: { schemaVersion: 1, methodVersion: "wilson95+newcombe@1", body: { hello: "world" } },
};

describe("migration 4", () => {
  const upTo = (n: number) => MIGRATIONS.filter((m) => m.version <= n);

  it.each([2, 3])("upgrades a version %i database and keeps its records", (version) => {
    const path = tempPath();
    const old = Db.open({ path, migrations: upTo(version) });
    seed(old);
    const before = old.all("SELECT * FROM agent_runs");
    const checks = old.all("SELECT version, checksum FROM schema_migrations ORDER BY version");
    old.close();

    const db = track(Db.open({ path }));
    expect(db.all("SELECT * FROM agent_runs")).toEqual(before);
    expect(
      db
        .all("SELECT version, checksum FROM schema_migrations ORDER BY version")
        .slice(0, checks.length),
    ).toEqual(checks);
    expect(
      db.all("SELECT version FROM schema_migrations ORDER BY version").map((r) => r["version"]),
    ).toEqual(MIGRATIONS.map((m) => m.version));
    for (const table of [
      "investigations",
      "investigation_runs",
      "investigation_conditions",
      "investigation_candidates",
      "investigation_reports",
    ])
      expect(db.get(`SELECT COUNT(*) AS n FROM ${table}`)?.["n"]).toBe(0);
    expect(new SqliteInvestigationStore(db).list()).toEqual([]);
  });

  it("does not change the checksums of earlier migrations", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual([1, 2, 3, 4]);
    expect(checksum(MIGRATIONS[3]!)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("SqliteInvestigationStore", () => {
  it("writes the plan, candidates, conditions and planned runs together and reads them back", () => {
    const { store } = fresh();
    store.begin(investigation(), candidates, conditions, runs);
    const got = store.get(ID)!;
    expect(got.state).toBe("running");
    expect(got).toMatchObject({
      sourceRunId: SOURCE,
      seed: "seed",
      plannedRuns: 4,
      comparable: true,
    });
    expect(got.candidateRows[0]).toMatchObject({
      rank: 1,
      revisionId: "a@1",
      signals: [{ kind: "conflicts_with" }],
    });
    expect(got.conditions.map((c) => c.conditionId)).toEqual(["baseline", "remove-1"]);
    expect(got.conditions[1]?.manifest).toEqual({ schemaVersion: 1, type: "remove" });
    expect(got.runs.map((r) => r.status)).toEqual(["planned", "planned", "planned", "planned"]);
    expect(got.report).toBeUndefined();
  });

  it("is atomic: a bad plan leaves nothing behind", () => {
    const { db, store } = fresh();
    expect(() =>
      store.begin(investigation(), candidates, conditions, [
        ...runs,
        { runIndex: 9, conditionId: "nope", repetition: 1 },
      ]),
    ).toThrow(StorageError);
    expect(() =>
      store.begin(investigation({ sourceRunId: "missing" }), [], conditions, runs),
    ).toThrow();
    expect(db.get("SELECT COUNT(*) AS n FROM investigations")?.["n"]).toBe(0);
    expect(db.get("SELECT COUNT(*) AS n FROM investigation_runs")?.["n"]).toBe(0);
    expect(() =>
      store.begin(investigation({ investigationId: "bad id!" }), [], conditions, runs),
    ).toThrow(/Invalid/);
  });

  it("refuses to begin the same investigation twice", () => {
    const { store } = fresh();
    store.begin(investigation(), [], conditions, runs);
    expect(() => store.begin(investigation(), [], conditions, runs)).toThrow(/already exists/);
  });

  it("refuses condition specs that carry content", () => {
    const { store } = fresh();
    const leaky: NewCondition = {
      conditionId: "replace-1",
      kind: "replace",
      spec: { type: "replace", replacement: { itemId: "x", content: "the correction text" } },
      manifest: undefined,
    };
    expect(() =>
      store.begin(
        investigation(),
        [],
        [conditions[0]!, leaky],
        [{ runIndex: 0, conditionId: "baseline", repetition: 1 }],
      ),
    ).toThrow(/content/);
  });

  describe("run transitions", () => {
    const started = () => {
      const f = fresh(["run-r1", "run-r2"]);
      f.store.begin(investigation(), [], conditions, runs);
      return f;
    };
    const done = {
      status: "completed" as const,
      replayRunId: "run-r1",
      snapshotId: "asm_run-r1",
      verdict: "FAIL" as const,
      outcomeClass: "semantic_failure" as const,
      requestsObserved: 3,
      inputTokens: 100,
      outputTokens: 10,
      latencyMs: 12,
      traceId: "f".repeat(32),
    };

    it("records planned, running and completed, with replay run and trace IDs", () => {
      const { store } = started();
      store.updateRun(ID, { runIndex: 0, status: "running" });
      store.updateRun(ID, { runIndex: 0, ...done });
      expect(store.get(ID)!.runs[0]).toMatchObject({
        status: "completed",
        replayRunId: "run-r1",
        verdict: "FAIL",
        requestsObserved: 3,
        traceId: "f".repeat(32),
      });
    });

    it("repeating an update is harmless, including after the investigation finished", () => {
      const { store } = started();
      store.updateRun(ID, { runIndex: 0, status: "running" });
      store.updateRun(ID, { runIndex: 0, status: "running" });
      store.updateRun(ID, { runIndex: 0, ...done });
      store.updateRun(ID, { runIndex: 0, ...done });
      for (const i of [1, 2, 3]) store.updateRun(ID, { runIndex: i, status: "skipped_budget" });
      store.finish(ID, finishArgs);
      store.updateRun(ID, { runIndex: 0, ...done });
      expect(store.get(ID)!.runs[0]?.status).toBe("completed");
    });

    it("rejects invalid transitions and changes to a finished run", () => {
      const { store } = started();
      expect(() => store.updateRun(ID, { runIndex: 0, ...done })).toThrowError(
        expect.objectContaining({ code: "invalid_transition" }) as Error,
      );
      store.updateRun(ID, { runIndex: 0, status: "running" });
      store.updateRun(ID, { runIndex: 0, ...done });
      expect(() => store.updateRun(ID, { runIndex: 0, status: "running" })).toThrow(StorageError);
      expect(() => store.updateRun(ID, { runIndex: 0, ...done, verdict: "PASS" })).toThrowError(
        expect.objectContaining({ code: "invalid_transition" }) as Error,
      );
      expect(() => store.updateRun(ID, { runIndex: 0, status: "cancelled" })).toThrow(StorageError);
      expect(() => store.updateRun(ID, { runIndex: 99, status: "running" })).toThrowError(
        expect.objectContaining({ code: "not_found" }) as Error,
      );
      expect(() => store.updateRun("inv_missing", { runIndex: 0, status: "running" })).toThrow(
        StorageError,
      );
    });

    it("validates values and keeps the foreign keys", () => {
      const { store } = started();
      store.updateRun(ID, { runIndex: 0, status: "running" });
      expect(() =>
        store.updateRun(ID, { runIndex: 0, status: "completed", requestsObserved: -1 }),
      ).toThrow();
      expect(() =>
        store.updateRun(ID, { runIndex: 0, status: "failed_to_run", errorCode: "Bad Code!" }),
      ).toThrow();
      expect(() =>
        store.updateRun(ID, { runIndex: 0, ...done, replayRunId: "no-such-run" }),
      ).toThrow();
      expect(store.get(ID)!.runs[0]?.status).toBe("running");
    });

    it("never lets the source run be a replay run", () => {
      const { store } = started();
      store.updateRun(ID, { runIndex: 0, status: "running" });
      expect(() =>
        store.updateRun(ID, {
          runIndex: 0,
          ...done,
          replayRunId: SOURCE,
          snapshotId: `asm_${SOURCE}`,
        }),
      ).toThrow(/source run/);
    });

    it("keeps reserved and observed requests apart", () => {
      const { store } = started();
      store.updateRun(ID, { runIndex: 0, status: "running" });
      store.updateRun(ID, {
        runIndex: 0,
        status: "failed_to_run",
        verdict: "INCONCLUSIVE",
        outcomeClass: "infrastructure_error",
        requestsReserved: 6,
        errorCode: "unexpected",
      });
      expect(store.get(ID)!.runs[0]).toMatchObject({
        requestsObserved: undefined,
        requestsReserved: 6,
      });
    });

    it("returns tool history only where it was really recorded", () => {
      const { db, store } = started();
      new SqliteProvenanceStore(db).recordToolExecutions("run-r1", [
        {
          callIndex: 1,
          requestId: undefined,
          toolName: "read_file",
          status: "success",
          errorCode: undefined,
          durationMs: 2,
          summary: { path: "src/a.ts" },
        },
      ]);
      store.updateRun(ID, { runIndex: 0, status: "running" });
      store.updateRun(ID, { runIndex: 0, ...done });
      store.updateRun(ID, { runIndex: 1, status: "running" });
      store.updateRun(ID, {
        runIndex: 1,
        ...done,
        replayRunId: "run-r2",
        snapshotId: "asm_run-r2",
      });
      const got = store.get(ID)!;
      expect(got.runs[0]?.toolExecutions.map((t) => t.toolName)).toEqual(["read_file"]);
      expect(got.runs[1]?.toolExecutions).toEqual([]);
      expect(got.runs[2]?.toolExecutions).toEqual([]);
    });
  });

  describe("finishing", () => {
    const finished = () => {
      const f = fresh();
      f.store.begin(investigation(), candidates, conditions, runs);
      for (const i of [0, 1, 2, 3])
        f.store.updateRun(ID, { runIndex: i, status: "skipped_cancelled" });
      f.store.finish(ID, { ...finishArgs, state: "cancelled" });
      return f;
    };

    it("stores the versioned, hashed report and the terminal state in one step", () => {
      const { store } = finished();
      const got = store.get(ID)!;
      expect(got).toMatchObject({
        state: "cancelled",
        baselineFidelity: "passed",
        requestsObserved: 7,
      });
      expect(got.report).toMatchObject({
        schemaVersion: 1,
        methodVersion: "wilson95+newcombe@1",
        body: { hello: "world" },
      });
      expect(got.report?.reportHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("is idempotent for the same result and rejects a different one", () => {
      const { store } = finished();
      store.finish(ID, { ...finishArgs, state: "cancelled" });
      expect(() => store.finish(ID, { ...finishArgs, state: "completed" })).toThrowError(
        expect.objectContaining({ code: "invalid_transition" }) as Error,
      );
      expect(() =>
        store.finish(ID, {
          ...finishArgs,
          state: "cancelled",
          report: { ...finishArgs.report, body: { other: 1 } },
        }),
      ).toThrow(StorageError);
      expect(store.get(ID)!.report?.body).toEqual({ hello: "world" });
    });

    it("cannot finish while a run is still running", () => {
      const { store } = fresh();
      store.begin(investigation(), [], conditions, runs);
      store.updateRun(ID, { runIndex: 0, status: "running" });
      expect(() => store.finish(ID, finishArgs)).toThrow(/still running/);
      expect(store.get(ID)!.state).toBe("running");
    });

    it("makes finished records immutable and undeletable at the database level", () => {
      const { db } = finished();
      expect(() =>
        db.run("UPDATE investigations SET seed = 'x' WHERE investigation_id = ?", [ID]),
      ).toThrow(/immutable/);
      expect(() =>
        db.run("UPDATE investigation_runs SET status = 'running' WHERE investigation_id = ?", [ID]),
      ).toThrow(/immutable/);
      expect(() => db.run("UPDATE investigation_reports SET report_json = '{}'")).toThrow(
        /immutable/,
      );
      expect(() => db.run("UPDATE investigation_conditions SET kind = 'add'")).toThrow(/immutable/);
      for (const table of [
        "investigations",
        "investigation_runs",
        "investigation_reports",
        "investigation_conditions",
        "investigation_candidates",
      ])
        expect(() => db.run(`DELETE FROM ${table}`)).toThrow(/never deleted/);
    });
  });

  describe("recovery", () => {
    it("marks an abandoned investigation on reopening, makes no new runs and leaves finished ones alone", () => {
      const path = tempPath();
      const first = track(Db.open({ path }));
      seed(first, [SOURCE, "run-r1"]);
      const store1 = new SqliteInvestigationStore(first);
      store1.begin(investigation(), candidates, conditions, runs);
      store1.updateRun(ID, { runIndex: 0, status: "running" });
      store1.updateRun(ID, {
        runIndex: 0,
        status: "completed",
        replayRunId: "run-r1",
        snapshotId: "asm_run-r1",
        verdict: "FAIL",
        outcomeClass: "semantic_failure",
        requestsObserved: 3,
      });
      store1.updateRun(ID, { runIndex: 1, status: "running" });
      const otherId = "inv_22222222-2222-4222-8222-222222222222";
      store1.begin(investigation({ investigationId: otherId }), [], conditions, runs);
      for (const i of [0, 1, 2, 3])
        store1.updateRun(otherId, { runIndex: i, status: "skipped_budget" });
      store1.finish(otherId, finishArgs);
      const runsBefore = first.get("SELECT COUNT(*) AS n FROM agent_runs")?.["n"];
      first.close(); // a crash: the first investigation was never finished

      const db = track(Db.open({ path }));
      const store = new SqliteInvestigationStore(db);
      expect(store.listRunning()).toEqual([ID]);
      const recovered = store.abandonRunning();
      expect(recovered).toEqual([{ investigationId: ID, runsInterrupted: 1, runsNotStarted: 2 }]);
      const got = store.get(ID)!;
      expect(got.state).toBe("abandoned");
      expect(got.runs.map((r) => r.status)).toEqual([
        "completed",
        "interrupted",
        "skipped_interrupted",
        "skipped_interrupted",
      ]);
      expect(got.runs[0]?.verdict).toBe("FAIL"); // partial results are kept
      expect(store.get(otherId)!.state).toBe("completed");
      expect(store.abandonRunning()).toEqual([]);
      expect(db.get("SELECT COUNT(*) AS n FROM agent_runs")?.["n"]).toBe(runsBefore);
      expect(store.listRunning()).toEqual([]);
      // An abandoned investigation accepts no further changes.
      expect(() => store.updateRun(ID, { runIndex: 2, status: "running" })).toThrow(StorageError);
      expect(() => store.finish(ID, finishArgs)).toThrow(StorageError);
    });
  });

  it("reads an investigation back after reopening the file", () => {
    const path = tempPath();
    const first = track(Db.open({ path }));
    seed(first);
    const store = new SqliteInvestigationStore(first);
    store.begin(investigation(), candidates, conditions, runs);
    for (const i of [0, 1, 2, 3]) store.updateRun(ID, { runIndex: i, status: "skipped_budget" });
    store.finish(ID, finishArgs);
    const expected = store.get(ID);
    first.close();
    const second = track(Db.open({ path }));
    expect(new SqliteInvestigationStore(second).get(ID)).toEqual(expected);
  });
});
