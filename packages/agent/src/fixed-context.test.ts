import { afterEach, describe, expect, it } from "vitest";
import { assembleContext } from "@context-autopsy/context";
import type { AssemblySnapshot } from "@context-autopsy/context";
import { initTelemetry } from "@context-autopsy/telemetry";
import { DEMO_FIXTURE_DIR, DEMO_TASK_INSTRUCTIONS } from "./demo.js";
import { runAgentTask } from "./runtime.js";
import type { AgentTaskOptions } from "./runtime.js";
import {
  InMemoryProvenanceStore,
  memoryRevision,
  scriptedModel,
  staticProvider,
} from "./test-helpers.js";
import { cleanupTempDirs, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});

async function snapshotFor(runId: string): Promise<AssemblySnapshot> {
  const provider = staticProvider([
    memoryRevision({ itemId: "tags-doc", content: "Tag helpers live in src/text.ts." }),
  ]);
  const retrieval = await provider.retrieve({ project: "notes-demo", query: "tag helpers" });
  return assembleContext({ runId, taskInstructions: DEMO_TASK_INSTRUCTIONS, retrieval });
}

async function run(overrides: Partial<AgentTaskOptions>, store?: InMemoryProvenanceStore) {
  const model = scriptedModel([{ text: "done", usage: { input: 10, output: 5 } }]);
  const result = await runAgentTask({
    task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
    model,
    provider: "mock.provider",
    modelName: "mock-model",
    telemetry,
    tempParent: await tempDir("ca-parent-"),
    ...(store !== undefined ? { provenance: store } : {}),
    ...overrides,
  });
  return { result, model };
}

describe("fixedContext", () => {
  it("delivers the given snapshot as is, records it, and runs no retrieval", async () => {
    const snapshot = await snapshotFor("r-fixed");
    const store = new InMemoryProvenanceStore();
    const { result, model } = await run({ runId: "r-fixed", fixedContext: { snapshot } }, store);
    expect(result.status).toBe("completed");
    expect(result.context?.snapshotId).toBe(snapshot.snapshotId);
    expect(result.context?.retrievalId).toBeUndefined();
    expect(store.retrievals).toHaveLength(0);
    expect(store.snapshots).toEqual([snapshot]);
    expect(store.requests[0]?.contextPayloadHash).toBe(snapshot.payloadHash);
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("Tag helpers live in");
  });

  it("cannot be combined with retrieval", async () => {
    const snapshot = await snapshotFor("r-both");
    const provider = staticProvider([]);
    const { result, model } = await run({
      runId: "r-both",
      fixedContext: { snapshot },
      context: { provider, project: "notes-demo" },
    });
    expect(result.failureClass).toBe("configuration");
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("rejects a snapshot from another run before any request", async () => {
    const snapshot = await snapshotFor("someone-else");
    const { result, model } = await run({ runId: "r-mine", fixedContext: { snapshot } });
    expect(result.failureClass).toBe("configuration");
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("rejects a tampered snapshot before any request", async () => {
    const snapshot = await snapshotFor("r-bad");
    const tampered = { ...snapshot, payload: `${snapshot.payload ?? ""} ` };
    const { result, model } = await run({ runId: "r-bad", fixedContext: { snapshot: tampered } });
    expect(result.failureClass).toBe("context_error");
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
