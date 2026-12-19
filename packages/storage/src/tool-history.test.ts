import { afterEach, describe, expect, it } from "vitest";
import { sanitizeToolSummary } from "./provenance-store.js";
import { cleanup, setup } from "./test-support.js";

afterEach(cleanup);
const T0 = "2026-01-01T00:00:00.000Z";
const run = (runId: string) => ({
  runId,
  conversationId: "c",
  traceId: undefined,
  provider: "p",
  model: "m",
  startedAt: T0,
});
const request = (runId: string, requestId: string) => ({
  requestId,
  runId,
  conversationId: "c",
  requestIndex: 1,
  provider: "p",
  model: "m",
  traceId: undefined,
  preparedAt: T0,
  snapshotId: undefined,
  deliveredRevisionIds: [],
  contextPayloadHash: undefined,
});
const row = (callIndex: number, overrides = {}) => ({
  callIndex,
  requestId: undefined,
  toolName: "read_file",
  status: "success" as const,
  errorCode: undefined,
  durationMs: 4,
  summary: { path: "src/a.ts" },
  ...overrides,
});

describe("sanitizeToolSummary", () => {
  it("keeps only known keys with safe, bounded values", () => {
    expect(
      sanitizeToolSummary({
        path: "src/a.ts",
        recursive: true,
        queryLength: 7,
        edits: 2,
        createsFile: false,
        files: 2,
      }),
    ).toEqual({
      path: "src/a.ts",
      recursive: true,
      queryLength: 7,
      edits: 2,
      createsFile: false,
      files: 2,
    });
  });

  it("drops contents, free text, traversal, oversized and unknown values", () => {
    expect(
      sanitizeToolSummary({
        content: "SECRET",
        newText: "SECRET",
        oldText: "SECRET",
        query: "SECRET",
        path: "has spaces and SECRET text",
        edits: -1,
        queryLength: 1.5,
        recursive: "yes",
        files: -1,
      }),
    ).toEqual({});
    expect(sanitizeToolSummary({ path: "../outside.ts" })).toEqual({});
    expect(sanitizeToolSummary({ path: `${"a".repeat(201)}` })).toEqual({});
    expect(sanitizeToolSummary({ edits: 2_000_000 })).toEqual({});
  });
});

describe("tool_executions", () => {
  it("stores rows in start order and reads them back", () => {
    const { store } = setup();
    store.startRun(run("r1"));
    store.prepareRequest(request("r1", "req-1"));
    store.recordToolExecutions("r1", [
      row(2, { toolName: "list_files", requestId: "req-1" }),
      row(1, { requestId: "req-1" }),
      row(3, { status: "rejected", errorCode: "tool_budget", summary: {} }),
    ]);
    const stored = store.listToolExecutions("r1");
    expect(
      stored.map((r) => [r.callIndex, r.toolName, r.status, r.errorCode, r.requestId]),
    ).toEqual([
      [1, "read_file", "success", undefined, "req-1"],
      [2, "list_files", "success", undefined, "req-1"],
      [3, "read_file", "rejected", "tool_budget", undefined],
    ]);
    expect(stored[0]?.summary).toEqual({ path: "src/a.ts" });
  });

  it("stores nothing unsafe even if a caller supplies it", () => {
    const { store, db } = setup();
    store.startRun(run("r1"));
    store.recordToolExecutions("r1", [
      row(1, {
        summary: { path: "src/a.ts", newText: "SECRET-PATCH", content: "SECRET-FILE" },
        errorCode: "Raw Error: /home/someone/file",
        toolName: "weird tool name!",
      }),
    ]);
    const raw = JSON.stringify(db.all("SELECT * FROM tool_executions"));
    expect(raw).not.toContain("SECRET");
    expect(raw).not.toContain("someone");
    expect(store.listToolExecutions("r1")[0]).toMatchObject({
      errorCode: "unexpected",
      toolName: "unknown_tool",
    });
  });

  it("is atomic, unique per call, tied to real runs and requests, and immutable", () => {
    const { store, db } = setup();
    expect(() => store.recordToolExecutions("missing", [row(1)])).toThrow(/FOREIGN KEY/i);
    store.startRun(run("r1"));
    expect(() => store.recordToolExecutions("r1", [row(1), row(1)])).toThrow();
    expect(store.listToolExecutions("r1")).toEqual([]); // The failed batch left nothing behind.
    expect(() =>
      store.recordToolExecutions("r1", [row(1, { requestId: "no-such-request" })]),
    ).toThrow(/FOREIGN KEY/i);
    store.recordToolExecutions("r1", [row(1)]);
    expect(() => db.run("UPDATE tool_executions SET status = 'error'")).toThrow(/immutable/);
    expect(() => store.recordToolExecutions("r1", [row(0)])).toThrow();
  });

  it("returns no history for a run recorded without it, and invents nothing", () => {
    const { store } = setup();
    store.startRun(run("old-run"));
    expect(store.listToolExecutions("old-run")).toEqual([]);
  });
});
