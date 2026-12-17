import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reconstructContext } from "@context-autopsy/context";
import { DEMO_FIXTURE_DIR, DEMO_TASK_INSTRUCTIONS, runAgentTask } from "@context-autopsy/agent";
import {
  ContextRepository,
  Db,
  SqliteContextProvider,
  SqliteProvenanceStore,
} from "@context-autopsy/storage";
import { createCaptureTransport, initTelemetry } from "@context-autopsy/telemetry";
import { scriptedModel } from "../packages/agent/src/test-helpers.js";
import { DEMO_PROJECT, runProvenanceDemo } from "../scripts/provenance-demo.js";

const capture = createCaptureTransport();
const telemetry = initTelemetry(
  {
    enabled: true,
    dsn: `https://${"5e4f".repeat(8)}@o0.ingest.sentry.io/1`,
    tracesSampleRate: 1,
    environment: "test",
    release: "test-release",
  },
  { transport: capture.transport, env: {} },
);

const dirs: string[] = [];
const dbs: Db[] = [];
afterEach(async () => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function dbPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ca-demo-"));
  dirs.push(dir);
  return join(dir, "data", "context.db");
}

describe("provenance plumbing demo (mock model, synthetic data, real SQLite)", () => {
  it("retrieves, ranks, assembles, delivers and persists, then rebuilds the context after the memories change", async () => {
    const report = await runProvenanceDemo({ telemetry });
    dbs.push(report.db);
    const { result, snapshot, store } = report;

    expect(result).toMatchObject({ status: "completed", modelCalls: 3 });
    expect(result.verification?.passed).toBe(true);

    // Retrieval and ranking: the relevant doc first, the stale memory second, the irrelevant memory not matched.
    expect(report.ranking.map((c) => [c.rank, c.itemId])).toEqual([
      [1, "tags-doc"],
      [2, "tags-old"],
    ]);
    expect(report.ranking[0]!.score).toBeGreaterThan(report.ranking[1]!.score);

    // Assembly: only the current revision is selected, the superseded memory is excluded with a reason.
    expect(snapshot.included.map((e) => e.revisionId)).toEqual(["tags-doc@1"]);
    expect(snapshot.excluded.map((e) => [e.revisionId, e.reason])).toEqual([
      ["tags-old@2", "superseded"],
    ]);

    // Delivery: every request carried it, and the model really received the same text.
    expect(
      store
        .listRequests(result.runId)
        .map((r) => [r.status, r.attempted, r.deliveredRevisionIds.join()]),
    ).toEqual(Array(3).fill(["completed", true, "tags-doc@1"]));
    expect(report.receivedContextTexts).toEqual([snapshot.payload]);
    expect(store.listDeliveredRevisionIds(result.runId)).toEqual(Array(3).fill(["tags-doc@1"]));

    // The memories were edited, hidden and purged after the run. The record still rebuilds the original.
    expect(report.itemsAfterChanges).toEqual({ edited: true, deleted: true, purged: true });
    expect(report.repository.getLatest("tags-doc")?.content).toContain("exactly as typed");
    expect(report.repository.getLatest("tags-old")).toBeUndefined();
    expect(reconstructContext(store.getSnapshot(snapshot.snapshotId)!)[0]?.content).toContain(
      "normalized to lower case",
    );
    expect(report.reconstructionMatches).toBe(true);
  });

  it("correlates the stored run and requests with the Sentry trace", async () => {
    const start = capture.envelopes.length;
    const report = await runProvenanceDemo({ telemetry });
    dbs.push(report.db);
    await telemetry.flush();
    const spans = (
      capture.envelopes.slice(start) as [
        unknown,
        [
          { type: string },
          { items?: { trace_id: string; attributes: Record<string, { value: unknown }> }[] },
        ][],
      ][]
    ).flatMap((e) => e[1].flatMap(([h, p]) => (h.type === "span" ? (p.items ?? []) : [])));
    const run = spans.find(
      (s) =>
        s.attributes["context_autopsy.run_id"]?.value === report.result.runId &&
        s.attributes["sentry.op"]?.value === "context_autopsy.run",
    )!;
    const stored = report.store.getRun(report.result.runId)!;
    expect(stored["trace_id"]).toBe(run.trace_id);
    expect(
      report.store.listRequests(report.result.runId).every((r) => r.traceId === run.trace_id),
    ).toBe(true);
    expect(run.attributes["context_autopsy.context.snapshot_id"]?.value).toBe(
      report.snapshot.snapshotId,
    );
    expect(stored).toMatchObject({
      status: "completed",
      conversation_id: report.result.conversationId,
    });
  });

  it("persists to a local file and survives reopening the database", async () => {
    const path = await dbPath();
    const report = await runProvenanceDemo({ databasePath: path });
    const { runId } = report.result;
    const snapshotId = report.snapshot.snapshotId;
    report.db.close();

    const reopened = Db.open({ path });
    dbs.push(reopened);
    const store = new SqliteProvenanceStore(reopened);
    expect(store.getRun(runId)).toMatchObject({ status: "completed", provider: "mock.provider" });
    expect(store.listRequests(runId)).toHaveLength(3);
    const snapshot = store.getSnapshot(snapshotId)!;
    expect(reconstructContext(snapshot).map((i) => i.revisionId)).toEqual(["tags-doc@1"]);
    const repository = new ContextRepository(reopened);
    expect(repository.getRevision("tags-doc@1")?.content).toContain("normalized to lower case");
    expect(repository.getRevision("tags-doc@2")).toBeDefined();
  });

  it("keeps concurrent runs on one database separate", async () => {
    const db = Db.open({ path: ":memory:" });
    dbs.push(db);
    const repository = new ContextRepository(db);
    const store = new SqliteProvenanceStore(db);
    const provider = new SqliteContextProvider({ repository });
    repository.createItem({
      itemId: "tags",
      content: "Tag helpers live in src/text.ts.",
      sourceType: "documentation",
      sourceRef: "d/a",
      project: DEMO_PROJECT,
    });
    repository.createItem({
      itemId: "release",
      content: "Releases ship on the first Tuesday.",
      sourceType: "memory",
      sourceRef: "m/a",
      project: DEMO_PROJECT,
    });

    const queries = [
      "tag helpers text",
      "releases tuesday",
      "tag helpers",
      "first tuesday releases",
    ];
    const results = await Promise.all(
      queries.map((query, i) =>
        runAgentTask({
          task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
          model: scriptedModel([
            { toolCall: { name: "list_files", input: {} }, usage: { input: 1, output: 1 } },
            { text: "done", usage: { input: 1, output: 1 } },
          ]),
          provider: "mock.provider",
          modelName: "mock-model",
          telemetry,
          provenance: store,
          runId: `run-sql-${i}`,
          context: { provider, project: DEMO_PROJECT, query },
        }),
      ),
    );
    for (const [i, result] of results.entries()) {
      expect(result.status).toBe("completed");
      const requests = store.listRequests(`run-sql-${i}`);
      expect(requests).toHaveLength(2);
      expect(
        requests.every(
          (r) => r.snapshotId === result.context?.snapshotId && r.status === "completed",
        ),
      ).toBe(true);
      expect(store.getSnapshot(result.context!.snapshotId)?.runId).toBe(`run-sql-${i}`);
    }
    expect(new Set(results.map((r) => r.context?.snapshotId)).size).toBe(4);
    expect(db.get("SELECT COUNT(*) AS n FROM agent_runs WHERE status = 'completed'")).toEqual({
      n: 4,
    });
  });

  it("keeps old snapshots unchanged when the memory changes before a second run", async () => {
    const db = Db.open({ path: ":memory:" });
    dbs.push(db);
    const repository = new ContextRepository(db);
    const store = new SqliteProvenanceStore(db);
    const provider = new SqliteContextProvider({ repository });
    repository.createItem({
      itemId: "tags",
      content: "Tag helpers live in src/text.ts.",
      sourceType: "documentation",
      sourceRef: "d/a",
      project: DEMO_PROJECT,
    });
    const run = (runId: string) =>
      runAgentTask({
        task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
        model: scriptedModel([{ text: "done", usage: { input: 1, output: 1 } }]),
        provider: "mock.provider",
        modelName: "mock-model",
        telemetry,
        provenance: store,
        runId,
        context: { provider, project: DEMO_PROJECT, query: "tag helpers" },
      });
    const first = await run("run-first");
    repository.addRevision("tags", {
      content: "Tag helpers moved to src/tags.ts.",
      sourceType: "documentation",
      sourceRef: "d/a",
      project: DEMO_PROJECT,
    });
    const second = await run("run-second");
    const a = store.getSnapshot(first.context!.snapshotId)!;
    const b = store.getSnapshot(second.context!.snapshotId)!;
    expect(a.included[0]?.revisionId).toBe("tags@1");
    expect(b.included[0]?.revisionId).toBe("tags@2");
    expect(reconstructContext(a)[0]?.content).toContain("live in src/text.ts");
    expect(reconstructContext(b)[0]?.content).toContain("moved to src/tags.ts");
  });
});
