import { afterEach, describe, expect, it } from "vitest";
import { initTelemetry } from "@context-autopsy/telemetry";
import { runAgentTask } from "./runtime.js";
import { InMemoryProvenanceStore, scriptedModel } from "./test-helpers.js";
import type { ScriptedResponse } from "./test-helpers.js";
import { cleanupTempDirs, makeFixture, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 0,
  environment: "test",
  release: "test",
});
const usage = { input: 10, output: 5 };

describe("write scope through the apply_patch tool", () => {
  it("rejects an out-of-scope edit, records it as rejected, and keeps reads available", async () => {
    const fixture = await makeFixture({
      "src/api.ts": "export const api = 1;\n",
      "src/index.ts": "export const index = 1;\n",
    });
    const parent = await tempDir("ca-parent-");
    const provenance = new InMemoryProvenanceStore();
    const script: ScriptedResponse[] = [
      { toolCall: { name: "read_file", input: { path: "src/index.ts" } }, usage },
      {
        toolCall: {
          name: "apply_patch",
          input: { path: "src/api.ts", edits: [{ oldText: "api = 1", newText: "api = 2" }] },
        },
        usage,
      },
      {
        toolCall: {
          name: "apply_patch",
          input: { path: "src/index.ts", edits: [{ oldText: "index = 1", newText: "index = 2" }] },
        },
        usage,
      },
      { text: "Done.", usage },
    ];
    const result = await runAgentTask({
      task: { instructions: "change api only", fixtureDir: fixture },
      model: scriptedModel(script),
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      tempParent: parent,
      provenance,
      writeScope: ["src/api.ts"],
      verify: () => ({ passed: true, checks: { api: true } }),
    });
    expect(result.status).toBe("completed");
    expect(result.filesChanged).toEqual(["src/api.ts"]);
    expect(
      result.toolHistory.map((h) => [h.toolName, h.status, h.errorCode, h.summary.path]),
    ).toEqual([
      ["read_file", "success", undefined, "src/index.ts"],
      ["apply_patch", "success", undefined, "src/api.ts"],
      ["apply_patch", "rejected", "write_scope_denied", "src/index.ts"],
    ]);
    expect(result.verification).toEqual({ passed: true, checks: { api: true } });
    expect(provenance.toolExecutions).toHaveLength(1);
    expect(
      provenance.toolExecutions[0]?.rows.map((row) => [
        row.toolName,
        row.status,
        row.errorCode,
        row.summary["path"],
      ]),
    ).toEqual([
      ["read_file", "success", undefined, "src/index.ts"],
      ["apply_patch", "success", undefined, "src/api.ts"],
      ["apply_patch", "rejected", "write_scope_denied", "src/index.ts"],
    ]);
  });

  it("records a failed single-file patch and leaves the file unchanged", async () => {
    const fixture = await makeFixture({
      "src/api.ts": "export const api = 1;\n",
      "src/index.ts": "export const index = 1;\n",
    });
    const parent = await tempDir("ca-parent-");
    const provenance = new InMemoryProvenanceStore();
    const script: ScriptedResponse[] = [
      { toolCall: { name: "read_file", input: { path: "src/api.ts" } }, usage },
      {
        toolCall: {
          name: "apply_patch",
          input: {
            path: "src/api.ts",
            edits: [
              { oldText: "api = 1", newText: "api = 2" },
              { oldText: "missing text", newText: "x" },
            ],
          },
        },
        usage,
      },
      { text: "Done.", usage },
    ];
    const result = await runAgentTask({
      task: { instructions: "change api", fixtureDir: fixture },
      model: scriptedModel(script),
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      tempParent: parent,
      provenance,
      writeScope: ["src/api.ts"],
      verify: (files) => ({
        passed: files["src/api.ts"] === "export const api = 1;\n",
        checks: { unchanged: files["src/api.ts"] === "export const api = 1;\n" },
      }),
    });
    expect(result.filesChanged).toEqual([]);
    expect(result.verification).toEqual({ passed: true, checks: { unchanged: true } });
    expect(
      result.toolHistory.map((h) => [h.toolName, h.status, h.errorCode, h.summary.path]),
    ).toEqual([
      ["read_file", "success", undefined, "src/api.ts"],
      ["apply_patch", "error", "patch_no_match", "src/api.ts"],
    ]);
    expect(
      provenance.toolExecutions[0]?.rows.map((row) => [row.toolName, row.status, row.errorCode]),
    ).toEqual([
      ["read_file", "success", undefined],
      ["apply_patch", "error", "patch_no_match"],
    ]);
  });

  it("rejects the removed multi-file files shape as invalid arguments", async () => {
    const fixture = await makeFixture({
      "src/api.ts": "export const api = 1;\n",
      "src/index.ts": "export const index = 1;\n",
    });
    const parent = await tempDir("ca-parent-");
    const result = await runAgentTask({
      task: { instructions: "batch edit", fixtureDir: fixture },
      model: scriptedModel([
        {
          toolCall: {
            name: "apply_patch",
            input: {
              files: [
                { path: "src/api.ts", edits: [{ oldText: "api = 1", newText: "api = 2" }] },
                { path: "src/index.ts", edits: [{ oldText: "index = 1", newText: "index = 2" }] },
              ],
            },
          },
          usage,
        },
        { text: "Done.", usage },
      ]),
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      tempParent: parent,
      writeScope: ["src/api.ts"],
      verify: (files) => ({
        passed:
          files["src/api.ts"] === "export const api = 1;\n" &&
          files["src/index.ts"] === "export const index = 1;\n",
        checks: { unchanged: true },
      }),
    });
    expect(result.filesChanged).toEqual([]);
    expect(result.verification).toEqual({ passed: true, checks: { unchanged: true } });
    expect(result.toolHistory.map((h) => [h.toolName, h.status, h.errorCode])).toEqual([
      ["apply_patch", "rejected", "invalid_arguments"],
    ]);
  });
});
