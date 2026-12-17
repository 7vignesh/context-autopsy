import { afterEach, describe, expect, it } from "vitest";
import { assembleContext, reconstructContext } from "@context-autopsy/context";
import type { RequestRecord } from "@context-autopsy/context";
import { cleanup, setup } from "./test-support.js";

afterEach(cleanup);

const T0 = new Date("2026-01-01T00:00:00.000Z");
const run = {
  runId: "run-1",
  conversationId: "conv-1",
  traceId: "a".repeat(32),
  provider: "mock",
  model: "m",
  startedAt: T0.toISOString(),
};
const request = (overrides: Partial<RequestRecord> = {}): RequestRecord => ({
  requestId: "req-1",
  runId: "run-1",
  conversationId: "conv-1",
  requestIndex: 1,
  provider: "mock",
  model: "m",
  traceId: run.traceId,
  preparedAt: T0.toISOString(),
  snapshotId: undefined,
  deliveredRevisionIds: [],
  contextPayloadHash: undefined,
  ...overrides,
});

describe("runs and request lifecycle", () => {
  it("requires a run before anything that refers to it", () => {
    const { store } = setup();
    expect(() => store.prepareRequest(request())).toThrow(/FOREIGN KEY/i);
  });

  it("records prepared, attempted and completed as separate states with token counts", () => {
    const { store } = setup();
    store.startRun(run);
    store.prepareRequest(request());
    expect(store.listRequests("run-1")[0]).toMatchObject({
      status: "prepared",
      attempted: false,
      attemptedAt: undefined,
    });
    store.transitionRequest({
      requestId: "req-1",
      status: "attempted",
      at: "2026-01-01T00:00:01.000Z",
    });
    expect(store.listRequests("run-1")[0]).toMatchObject({ status: "attempted", attempted: true });
    store.transitionRequest({
      requestId: "req-1",
      status: "completed",
      at: "2026-01-01T00:00:02.000Z",
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(store.listRequests("run-1")[0]).toMatchObject({
      status: "completed",
      attempted: true,
      inputTokens: 10,
      outputTokens: 5,
      finishedAt: "2026-01-01T00:00:02.000Z",
      traceId: run.traceId,
    });
  });

  it("keeps rejected, cancelled-before-attempt and failed requests distinct", () => {
    const { store } = setup();
    store.startRun(run);
    for (const [i, status] of (["rejected", "cancelled"] as const).entries()) {
      store.prepareRequest(request({ requestId: `r${i}`, requestIndex: i + 1 }));
      store.transitionRequest({
        requestId: `r${i}`,
        status,
        at: "2026-01-01T00:00:01.000Z",
        failureClass: "x",
      });
    }
    store.prepareRequest(request({ requestId: "r2", requestIndex: 3 }));
    store.transitionRequest({
      requestId: "r2",
      status: "attempted",
      at: "2026-01-01T00:00:01.000Z",
    });
    store.transitionRequest({
      requestId: "r2",
      status: "failed",
      at: "2026-01-01T00:00:02.000Z",
      failureClass: "quota_exhausted",
    });
    const rows = store.listRequests("run-1");
    expect(rows.map((r) => [r.status, r.attempted, r.failureClass])).toEqual([
      ["rejected", false, "x"],
      ["cancelled", false, "x"],
      ["failed", true, "quota_exhausted"],
    ]);
  });

  it("rejects impossible or repeated transitions and edits to fixed columns", () => {
    const { store, db } = setup();
    store.startRun(run);
    store.prepareRequest(request());
    expect(() =>
      store.transitionRequest({
        requestId: "req-1",
        status: "completed",
        at: "2026-01-01T00:00:01.000Z",
      }),
    ).toThrow(/cannot move/);
    store.transitionRequest({
      requestId: "req-1",
      status: "rejected",
      at: "2026-01-01T00:00:01.000Z",
    });
    expect(() =>
      store.transitionRequest({
        requestId: "req-1",
        status: "attempted",
        at: "2026-01-01T00:00:02.000Z",
      }),
    ).toThrow(/cannot move/);
    expect(() =>
      db.run("UPDATE model_requests SET status = 'completed' WHERE request_id = 'req-1'"),
    ).toThrow(/finished/);
    store.prepareRequest(request({ requestId: "req-2", requestIndex: 2 }));
    expect(() =>
      db.run(
        "UPDATE model_requests SET snapshot_id = NULL, delivered_revision_ids_json = '[\"x\"]' WHERE request_id = 'req-2'",
      ),
    ).toThrow(/immutable/);
    expect(() => store.prepareRequest(request({ requestId: "req-3", requestIndex: 2 }))).toThrow();
  });

  it("finishes runs", () => {
    const { store } = setup();
    store.startRun(run);
    store.finishRun({
      runId: "run-1",
      finishedAt: "2026-01-01T00:01:00.000Z",
      status: "failed",
      failureClass: "timeout",
    });
    expect(store.getRun("run-1")).toMatchObject({ status: "failed", failure_class: "timeout" });
  });
});

describe("snapshots survive changes to the source memories", () => {
  async function recordRun() {
    const ctx = setup();
    const { repository, provider, store } = ctx;
    repository.createItem(
      {
        itemId: "doc",
        content: "Tag helpers live in src/text.ts.",
        sourceType: "documentation",
        sourceRef: "docs/a.md",
        project: "notes-demo",
      },
      T0,
    );
    repository.createItem(
      {
        itemId: "mem",
        content: "Tag helpers were once in src/tags.ts.",
        sourceType: "memory",
        sourceRef: "m/a",
        project: "notes-demo",
      },
      T0,
    );
    store.startRun(run);
    const retrieval = await provider.retrieve({ project: "notes-demo", query: "tag helpers" });
    store.recordRetrieval("run-1", retrieval);
    const snapshot = assembleContext({
      runId: "run-1",
      taskInstructions: "Do it.",
      retrieval,
      now: T0,
    });
    store.recordSnapshot(snapshot);
    return { ...ctx, retrieval, snapshot };
  }

  it("round-trips the snapshot exactly", async () => {
    const { store, snapshot } = await recordRun();
    expect(store.getSnapshot(snapshot.snapshotId)).toEqual(snapshot);
  });

  it("rebuilds the original context after the memory is edited, deleted, and purged", async () => {
    const { store, repository, snapshot } = await recordRun();
    const before = reconstructContext(snapshot);
    repository.addRevision(
      "doc",
      {
        content: "Completely different text.",
        sourceType: "documentation",
        sourceRef: "docs/a.md",
        project: "notes-demo",
      },
      T0,
    );
    repository.deleteItem("mem");
    repository.purgeItem("doc");
    repository.purgeItem("mem");
    expect(repository.getLatest("doc")).toBeUndefined();
    const stored = store.getSnapshot(snapshot.snapshotId)!;
    expect(reconstructContext(stored)).toEqual(before);
    expect(stored.payload).toBe(snapshot.payload);
    expect(before.map((i) => i.content)).toContain("Tag helpers live in src/text.ts.");
  });

  it("makes stored snapshots immutable", async () => {
    const { db, snapshot } = await recordRun();
    expect(() =>
      db.run("UPDATE assembly_snapshots SET payload = 'x' WHERE snapshot_id = ?", [
        snapshot.snapshotId,
      ]),
    ).toThrow(/immutable/);
  });

  it("lists delivered revisions only for requests that were actually attempted", async () => {
    const { store, snapshot } = await recordRun();
    const ids = snapshot.included.map((e) => e.revisionId);
    const delivered = {
      snapshotId: snapshot.snapshotId,
      deliveredRevisionIds: ids,
      contextPayloadHash: snapshot.payloadHash,
    };
    store.prepareRequest(request({ requestId: "a", requestIndex: 1, ...delivered }));
    store.transitionRequest({ requestId: "a", status: "attempted", at: T0.toISOString() });
    store.transitionRequest({ requestId: "a", status: "completed", at: T0.toISOString() });
    store.prepareRequest(request({ requestId: "b", requestIndex: 2, ...delivered }));
    store.transitionRequest({
      requestId: "b",
      status: "rejected",
      at: T0.toISOString(),
      failureClass: "request_budget_exceeded",
    });
    store.prepareRequest(request({ requestId: "c", requestIndex: 3 }));
    expect(
      store
        .listRequests("run-1")
        .map((r) => [r.requestIndex, r.snapshotId !== undefined, r.attempted]),
    ).toEqual([
      [1, true, true],
      [2, true, false],
      [3, false, false],
    ]);
    expect(store.listDeliveredRevisionIds("run-1")).toEqual([ids]);
  });
});
