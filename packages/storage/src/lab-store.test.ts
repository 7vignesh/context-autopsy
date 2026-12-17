import { afterEach, describe, expect, it } from "vitest";
import { SqliteLabStore } from "./lab-store.js";
import type { LabExecutionRecord, VerdictRecord } from "./lab-store.js";
import { cleanup, setup } from "./test-support.js";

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
