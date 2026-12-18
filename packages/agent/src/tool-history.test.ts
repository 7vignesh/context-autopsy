import { afterEach, describe, expect, it } from "vitest";
import { initTelemetry } from "@context-autopsy/telemetry";
import { DEMO_FIXTURE_DIR, DEMO_TASK_INSTRUCTIONS } from "./demo.js";
import { runAgentTask } from "./runtime.js";
import { InMemoryProvenanceStore, scriptedModel } from "./test-helpers.js";
import type { ScriptedResponse } from "./test-helpers.js";
import { cleanupTempDirs, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);
const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});
const u = { input: 10, output: 5 };

async function run(
  script: ScriptedResponse[],
  extra: Partial<Parameters<typeof runAgentTask>[0]> = {},
) {
  const store = new InMemoryProvenanceStore();
  const parent = await tempDir("ca-parent-");
  const result = await runAgentTask({
    task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
    model: scriptedModel(script),
    provider: "mock.provider",
    modelName: "mock-model",
    telemetry,
    tempParent: parent,
    provenance: store,
    runId: "run-tools",
    ...extra,
  });
  return { result, store };
}

describe("tool execution history is persisted through the provenance store", () => {
  it("records every call in start order, linked to the request that asked for it", async () => {
    const { store } = await run([
      {
        toolCalls: [
          { name: "list_files", input: { recursive: true } },
          { name: "read_file", input: { path: "src/text.ts" } },
          { name: "search_files", input: { query: "ValidationError" } },
        ],
        usage: u,
      },
      { toolCall: { name: "read_file", input: { path: "../outside.ts" } }, usage: u },
      { text: "done", usage: u },
    ]);
    const rows = store.toolExecutions.find((t) => t.runId === "run-tools")!.rows;
    expect(rows.map((r) => [r.callIndex, r.toolName, r.status, r.errorCode])).toEqual([
      [1, "list_files", "success", undefined],
      [2, "read_file", "success", undefined],
      [3, "search_files", "success", undefined],
      [4, "read_file", "error", "invalid_path"],
    ]);
    const [first, second] = store.requests.filter((r) => r.runId === "run-tools");
    expect(rows.slice(0, 3).every((r) => r.requestId === first?.requestId)).toBe(true);
    expect(rows[3]?.requestId).toBe(second?.requestId);
    expect(rows[1]?.summary).toEqual({ path: "src/text.ts" });
    expect(rows[2]?.summary).toEqual({ path: ".", queryLength: 15 });
  });

  it("never stores arguments, patch text or file contents", async () => {
    const { store } = await run([
      {
        toolCall: {
          name: "apply_patch",
          input: {
            path: "src/text.ts",
            edits: [{ oldText: "SECRET-OLD-TEXT", newText: "SECRET-NEW-TEXT" }],
          },
        },
        usage: u,
      },
      { text: "done", usage: u },
    ]);
    const serialized = JSON.stringify(store.toolExecutions);
    expect(serialized).not.toContain("SECRET");
    expect(store.toolExecutions[0]?.rows[0]?.summary).toEqual({
      path: "src/text.ts",
      edits: 1,
      createsFile: false,
    });
  });

  it("records invalid arguments as rejected and calls after cancellation as cancelled", async () => {
    const invalid = await run([
      { toolCall: { name: "read_file", input: { path: 5 } }, usage: u },
      { text: "done", usage: u },
    ]);
    expect(invalid.store.toolExecutions[0]?.rows.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "invalid_arguments"],
    ]);

    const controller = new AbortController();
    const cancelled = await run(
      [
        {
          toolCalls: [
            { name: "list_files", input: {} },
            { name: "read_file", input: { path: "src/text.ts" } },
          ],
          usage: u,
          beforeReturn: () => controller.abort(),
        },
      ],
      { signal: controller.signal },
    );
    expect(cancelled.result.failureClass).toBe("cancelled");
    const rows = cancelled.store.toolExecutions[0]?.rows ?? [];
    expect(rows.every((r) => r.status === "cancelled")).toBe(true);
    expect(rows.map((r) => r.callIndex)).toEqual([1, 2]);
  });

  it("records a budget-rejected call and still persists a run that failed", async () => {
    const { result, store } = await run(
      [{ toolCall: { name: "list_files", input: {} }, usage: u }],
      { limits: { maxToolCalls: 1, maxModelCalls: 5 } },
    );
    expect(result.failureClass).toBe("tool_budget_exceeded");
    expect(store.toolExecutions[0]?.rows.map((r) => [r.status, r.errorCode])).toEqual([
      ["success", undefined],
      ["rejected", "tool_budget"],
    ]);
  });

  it("keeps start order even when parallel calls finish out of order", async () => {
    const { store } = await run([
      {
        toolCalls: Array.from({ length: 6 }, (_, i) => ({
          name: i % 2 === 0 ? "search_files" : "list_files",
          input: i % 2 === 0 ? { query: "export" } : {},
        })),
        usage: u,
      },
      { text: "done", usage: u },
    ]);
    const rows = store.toolExecutions[0]?.rows ?? [];
    expect(rows.map((r) => r.callIndex)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rows.map((r) => r.toolName)).toEqual([
      "search_files",
      "list_files",
      "search_files",
      "list_files",
      "search_files",
      "list_files",
    ]);
  });
});
