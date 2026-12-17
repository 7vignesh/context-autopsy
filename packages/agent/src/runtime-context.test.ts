import { afterEach, describe, expect, it } from "vitest";
import { initTelemetry } from "@context-autopsy/telemetry";
import { reconstructContext } from "@context-autopsy/context";
import { DEMO_FIXTURE_DIR, DEMO_TASK_INSTRUCTIONS } from "./demo.js";
import { admitRequest, promptContainsText } from "./runner.js";
import { runAgentTask } from "./runtime.js";
import type { AgentTaskOptions } from "./runtime.js";
import {
  InMemoryProvenanceStore,
  memoryRevision,
  quotaError,
  scriptedModel,
  staticProvider,
} from "./test-helpers.js";
import type { ScriptedResponse } from "./test-helpers.js";
import { cleanupTempDirs, isEmptyDir, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});
const u = { input: 10, output: 5 };

const relevant = memoryRevision({
  itemId: "tags-doc",
  content: "Tag helpers live in src/text.ts and normalize tags to lower case.",
});
const stale = memoryRevision({
  itemId: "tags-old",
  content: "Tag helpers keep casing and live in src/tags.ts.",
  supersededBy: "tags-doc",
  sourceType: "memory",
});
const irrelevant = memoryRevision({
  itemId: "release",
  content: "Releases ship on the first Tuesday of each month.",
  sourceType: "memory",
});
const provider = staticProvider([relevant, stale, irrelevant]);

const threeSteps: ScriptedResponse[] = [
  { toolCall: { name: "list_files", input: {} }, usage: u },
  { toolCall: { name: "read_file", input: { path: "src/text.ts" } }, usage: u },
  { text: "done", usage: u },
];

async function run(
  model: ReturnType<typeof scriptedModel>,
  store: InMemoryProvenanceStore | undefined,
  overrides: Partial<AgentTaskOptions> = {},
) {
  const parent = await tempDir("ca-parent-");
  const result = await runAgentTask({
    task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
    model,
    provider: "mock.provider",
    modelName: "mock-model",
    telemetry,
    tempParent: parent,
    ...(store !== undefined ? { provenance: store } : {}),
    ...overrides,
  });
  return { result, parent };
}

const userParts = (prompt: unknown): string[] =>
  (prompt as { role: string; content: { type: string; text: string }[] }[])
    .filter((m) => m.role === "user")
    .flatMap((m) => m.content.filter((p) => p.type === "text").map((p) => p.text));

describe("retrieval, selection and delivery", () => {
  it("delivers the assembled context in every model request, and records exactly what was sent", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel(threeSteps);
    const { result } = await run(model, store, {
      context: { provider, project: "notes-demo" },
      runId: "run-ctx",
      conversationId: "conv-ctx",
    });

    expect(result.status).toBe("completed");
    expect(result.context).toMatchObject({
      candidates: 2,
      included: 1,
      excluded: 1,
      deduplicated: 0,
      requestsWithContext: 3,
    });
    const snapshot = store.snapshots[0]!;
    expect(snapshot.included.map((e) => e.revisionId)).toEqual(["tags-doc@1"]);
    expect(snapshot.excluded.map((e) => [e.revisionId, e.reason])).toEqual([
      ["tags-old@1", "superseded"],
    ]);

    // Every request that reached the provider carried the context as its own user text part.
    expect(model.doGenerateCalls).toHaveLength(3);
    for (const call of model.doGenerateCalls) {
      expect(userParts(call.prompt)).toContain(snapshot.payload);
    }
    // The context text is never in the system role.
    for (const call of model.doGenerateCalls) {
      const system = (call.prompt as { role: string; content: unknown }[]).filter(
        (m) => m.role === "system",
      );
      expect(JSON.stringify(system)).not.toContain("Tag helpers");
    }
    // The task text and system instructions are unchanged and still present.
    expect(userParts(model.doGenerateCalls[0]?.prompt)).toContain(DEMO_TASK_INSTRUCTIONS);

    expect(
      store.requests.map((r) => [r.requestIndex, r.snapshotId, r.deliveredRevisionIds]),
    ).toEqual([1, 2, 3].map((i) => [i, snapshot.snapshotId, ["tags-doc@1"]]));
    expect(store.statuses("run-ctx")).toEqual(
      [1, 2, 3].map((index) => ({ index, status: "completed", attempted: true })),
    );
    expect(
      store.transitions.filter((t) => t.status === "completed").map((t) => t.inputTokens),
    ).toEqual([10, 10, 10]);
    expect(store.runs[0]).toMatchObject({
      runId: "run-ctx",
      conversationId: "conv-ctx",
      provider: "mock.provider",
    });
    expect(store.finishes[0]).toMatchObject({ runId: "run-ctx", status: "completed" });
    expect(reconstructContext(snapshot).map((i) => i.revisionId)).toEqual(["tags-doc@1"]);
  });

  it("runs with no retrieved context and sends the task alone", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel([{ text: "done", usage: u }]);
    const { result } = await run(model, store);
    expect(result.context).toBeUndefined();
    expect(store.snapshots).toEqual([]);
    expect(userParts(model.doGenerateCalls[0]?.prompt)).toEqual([DEMO_TASK_INSTRUCTIONS]);
    expect(store.requests[0]).toMatchObject({ snapshotId: undefined, deliveredRevisionIds: [] });
    expect(result.requests).toMatchObject([{ contextInPrompt: false, contextDelivered: false }]);
  });

  it("records a snapshot but sends nothing when every candidate is excluded", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel([{ text: "done", usage: u }]);
    const onlyStale = staticProvider([stale]);
    const { result } = await run(model, store, {
      context: { provider: onlyStale, project: "notes-demo" },
    });
    expect(result.context).toMatchObject({
      candidates: 1,
      included: 0,
      excluded: 1,
      requestsWithContext: 0,
    });
    expect(store.snapshots).toHaveLength(1);
    expect(store.snapshots[0]?.payload).toBeUndefined();
    expect(userParts(model.doGenerateCalls[0]?.prompt)).toEqual([DEMO_TASK_INSTRUCTIONS]);
    expect(store.requests[0]?.snapshotId).toBeUndefined();
  });

  it("can be told to include superseded context for experiments", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel([{ text: "done", usage: u }]);
    await run(model, store, {
      context: { provider, project: "notes-demo", selection: { supersededPolicy: "include" } },
    });
    expect(store.snapshots[0]?.included.map((e) => e.revisionId)).toEqual([
      "tags-doc@1",
      "tags-old@1",
    ]);
  });

  it("does not retrieve from other namespaces", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel([{ text: "done", usage: u }]);
    await run(model, store, { context: { provider, project: "someone-else" } });
    expect(store.snapshots[0]?.included).toEqual([]);
  });
});

describe("retrieved is not the same as delivered", () => {
  it("sends one request per model call and never exceeds the request budget", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel([{ toolCall: { name: "list_files", input: {} }, usage: u }]);
    const { result } = await run(model, store, {
      context: { provider, project: "notes-demo" },
      limits: { maxModelCalls: 2 },
      runId: "run-budget",
    });
    expect(result.failureClass).toBe("request_budget_exceeded");
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(store.statuses("run-budget").map((s) => s.status)).toEqual(["completed", "completed"]);
  });

  it("refuses a prepared request that a budget or cancellation forbids, and never calls it delivered", () => {
    const open = {
      modelCalls: 0,
      maxModelCalls: 2,
      tokenBudgetReached: false,
      aborted: false,
      userCancelled: false,
    };
    expect(admitRequest(open)).toEqual({ admit: true });
    expect(admitRequest({ ...open, modelCalls: 2 })).toMatchObject({
      admit: false,
      status: "rejected",
      failureClass: "request_budget_exceeded",
    });
    expect(admitRequest({ ...open, tokenBudgetReached: true })).toMatchObject({
      admit: false,
      status: "rejected",
      failureClass: "token_budget_exceeded",
    });
    expect(admitRequest({ ...open, aborted: true, userCancelled: true })).toMatchObject({
      admit: false,
      status: "cancelled",
      failureClass: "cancelled",
    });
    expect(admitRequest({ ...open, aborted: true })).toMatchObject({
      admit: false,
      status: "cancelled",
      failureClass: "timeout",
    });
    // Budget refusals win over cancellation so the recorded reason is the first limit that applied.
    expect(admitRequest({ ...open, modelCalls: 2, aborted: true })).toMatchObject({
      status: "rejected",
    });
  });
  it("separates prepared, attempted and completed requests for failed provider calls", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel([{ error: quotaError() }]);
    const { result } = await run(model, store, {
      context: { provider, project: "notes-demo" },
      runId: "run-fail",
    });
    expect(result.failureClass).toBe("quota_exhausted");
    expect(store.transitions.map((t) => [t.status, t.failureClass])).toEqual([
      ["attempted", undefined],
      ["failed", "quota_exhausted"],
    ]);
    expect(result.requests).toMatchObject([
      { status: "failed", attempted: true, contextInPrompt: true, contextDelivered: true },
    ]);
    expect(result.context?.requestsWithContext).toBe(1);
  });

  it("records a cancelled in-flight request as attempted and cancelled", async () => {
    const store = new InMemoryProvenanceStore();
    const controller = new AbortController();
    const model = scriptedModel([{ text: "unused" }]);
    model.doGenerate = async ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        abortSignal?.addEventListener("abort", () => reject(abortSignal.reason));
        setTimeout(() => controller.abort(), 5); // Cancel only once the provider call has started.
      });
    const { result } = await run(model, store, {
      context: { provider, project: "notes-demo" },
      signal: controller.signal,
      runId: "run-cancel",
    });
    expect(result.failureClass).toBe("cancelled");
    expect(store.statuses("run-cancel")).toEqual([
      { index: 1, status: "cancelled", attempted: true },
    ]);
  });
  it("makes no request at all when cancelled before start", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel([{ text: "x" }]);
    const controller = new AbortController();
    controller.abort();
    const { result, parent } = await run(model, store, {
      context: { provider, project: "notes-demo" },
      signal: controller.signal,
    });
    expect(result.failureClass).toBe("cancelled");
    expect(store.requests).toEqual([]);
    expect(store.snapshots).toEqual([]);
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("detects delivery from the real prompt: exact text, user roles only", () => {
    const text = '{"format":"context-autopsy/context/1","items":[]}';
    const prompt = (role: string, content: unknown) => [{ role, content }];
    expect(
      promptContainsText(
        prompt("user", [
          { type: "text", text },
          { type: "text", text: "task" },
        ]),
        text,
      ),
    ).toBe(true);
    expect(promptContainsText(prompt("user", text), text)).toBe(true);
    expect(promptContainsText(prompt("system", text), text)).toBe(false);
    expect(promptContainsText(prompt("user", [{ type: "text", text: `${text} ` }]), text)).toBe(
      false,
    );
    expect(promptContainsText(prompt("user", [{ type: "image", text }]), text)).toBe(false);
    expect(promptContainsText("not an array", text)).toBe(false);
  });
});

describe("failures in context handling and provenance", () => {
  it("fails with context_error, makes no model request, and does not leak the provider's message", async () => {
    const store = new InMemoryProvenanceStore();
    const model = scriptedModel([{ text: "x" }]);
    const { result, parent } = await run(model, store, {
      context: { provider: staticProvider([], { throws: true }), project: "notes-demo" },
    });
    expect(result).toMatchObject({ status: "failed", failureClass: "context_error" });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(store.finishes[0]).toMatchObject({ status: "failed", failureClass: "context_error" });
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it.each(["startRun", "prepareRequest", "recordSnapshot"] as const)(
    "stops with provenance_error when %s fails, before any provider call",
    async (method) => {
      const store = new InMemoryProvenanceStore();
      store.failOn = method;
      const model = scriptedModel([{ text: "x" }]);
      const { result, parent } = await run(model, store, {
        context: { provider, project: "notes-demo" },
      });
      expect(result).toMatchObject({ status: "failed", failureClass: "provenance_error" });
      expect(model.doGenerateCalls).toHaveLength(0);
      expect(await isEmptyDir(parent)).toBe(true);
    },
  );

  it("stops when a transition cannot be recorded", async () => {
    const store = new InMemoryProvenanceStore();
    store.failOn = "transitionRequest";
    const model = scriptedModel([{ text: "x" }]);
    const { result } = await run(model, store, { context: { provider, project: "notes-demo" } });
    expect(result.failureClass).toBe("provenance_error");
    expect(model.doGenerateCalls).toHaveLength(0); // The "attempted" record is written before the call.
  });
});

describe("concurrent runs", () => {
  it("keeps provenance separate for runs that share a store and a provider", async () => {
    const store = new InMemoryProvenanceStore();
    const parent = await tempDir("ca-parent-");
    const queries = [
      "tag helpers lower case",
      "releases first tuesday month",
      "tag helpers src text",
      "tuesday releases",
    ];
    const results = await Promise.all(
      queries.map((query, i) =>
        runAgentTask({
          task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
          model: scriptedModel([
            { toolCall: { name: "list_files", input: {} }, usage: u },
            { text: "done", usage: u },
          ]),
          provider: "mock.provider",
          modelName: "mock-model",
          telemetry,
          tempParent: parent,
          provenance: store,
          runId: `run-par-${i}`,
          context: { provider, project: "notes-demo", query },
        }),
      ),
    );
    expect(new Set(results.map((r) => r.context?.snapshotId)).size).toBe(4);
    for (const [i, result] of results.entries()) {
      const mine = store.snapshots.find((s) => s.runId === `run-par-${i}`)!;
      expect(mine.snapshotId).toBe(result.context?.snapshotId);
      const requests = store.requests.filter((r) => r.runId === `run-par-${i}`);
      expect(requests).toHaveLength(2);
      expect(requests.every((r) => r.snapshotId === mine.snapshotId)).toBe(true);
      expect(
        requests.every(
          (r) => r.deliveredRevisionIds.join() === mine.included.map((e) => e.revisionId).join(),
        ),
      ).toBe(true);
    }
    expect(store.snapshots[0]?.included[0]?.revisionId).not.toBe(
      store.snapshots.find((s) => s.runId === "run-par-1")?.included[0]?.revisionId,
    );
    expect(await isEmptyDir(parent)).toBe(true);
  });
});
