import { afterEach, describe, expect, it } from "vitest";
import { initTelemetry } from "@context-autopsy/telemetry";
import { DEMO_FIXTURE_DIR, DEMO_TASK_INSTRUCTIONS } from "./demo.js";
import { DEFAULT_SYSTEM_INSTRUCTIONS, runAgentTask } from "./runtime.js";
import type { AgentTaskOptions } from "./runtime.js";
import { quotaError, scriptedModel } from "./test-helpers.js";
import type { ScriptedResponse } from "./test-helpers.js";
import { cleanupTempDirs, hashTree, isEmptyDir, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});

/**
 * A deliberately simple check for runtime tests. It is test scaffolding for the plumbing, not the
 * semantic verifier (see packages/verifier).
 */
function verifyDemoResult(files: Readonly<Record<string, string>>) {
  const text = files["src/text.ts"] ?? "";
  const body =
    text.split("export function normalizeTag(")[1]?.split("export function slugify")[0] ?? "";
  const checks = {
    functionExported: body !== "",
    usesProjectErrorConvention: /throw new ValidationError\("E_EMPTY_INPUT"/.test(body),
  };
  return { passed: Object.values(checks).every(Boolean), checks };
}
const SLUGIFY_SIGNATURE = "export function slugify(input: string): string {";

export const correctPatch = {
  path: "src/text.ts",
  edits: [
    {
      oldText: SLUGIFY_SIGNATURE,
      newText: `export function normalizeTag(tag: string): string {
  if (tag.trim().length === 0) {
    throw new ValidationError("E_EMPTY_INPUT", "input must not be empty");
  }
  return tag.trim().toLowerCase();
}

${SLUGIFY_SIGNATURE}`,
    },
  ],
};

export const wrongPatch = {
  path: "src/text.ts",
  edits: [
    {
      oldText: SLUGIFY_SIGNATURE,
      newText: `export function normalizeTag(tag: string): string {
  if (!tag) {
    throw new Error("empty");
  }
  return tag.trim().toLowerCase();
}

${SLUGIFY_SIGNATURE}`,
    },
  ],
};

const u = { input: 100, output: 20 };
const goodScript: ScriptedResponse[] = [
  { toolCall: { name: "list_files", input: { recursive: true } }, usage: u },
  { toolCall: { name: "read_file", input: { path: "src/text.ts" } }, usage: u },
  { toolCall: { name: "apply_patch", input: correctPatch }, usage: u },
  { text: "Added normalizeTag.", usage: u },
];

async function run(
  model: ReturnType<typeof scriptedModel>,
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
    verify: verifyDemoResult,
    ...overrides,
  });
  return { result, parent };
}

describe("successful execution", () => {
  it("inspects the project, patches it, passes deterministic verification, and cleans up", async () => {
    const before = await hashTree(DEMO_FIXTURE_DIR);
    const model = scriptedModel(goodScript);
    const { result, parent } = await run(model, { runId: "run-demo", conversationId: "conv-demo" });

    expect(result).toMatchObject({
      runId: "run-demo",
      conversationId: "conv-demo",
      status: "completed",
      failureClass: undefined,
      stopReason: "completed",
      modelCalls: 4,
      filesChanged: ["src/text.ts"],
      workspaceCleanedUp: true,
      finalText: "Added normalizeTag.",
    });
    expect(result.verification?.passed).toBe(true);
    expect(result.usage).toEqual({ inputTokens: 400, outputTokens: 80, totalTokens: 480 });
    expect(result.tokens).toMatchObject({ used: 480, overshoot: false });
    expect(result.toolHistory.map((h) => [h.index, h.toolName, h.status])).toEqual([
      [1, "list_files", "success"],
      [2, "read_file", "success"],
      [3, "apply_patch", "success"],
    ]);
    expect(result.toolHistory[1]?.summary).toEqual({ path: "src/text.ts" });
    expect(result.toolHistory[2]?.summary).toEqual({
      path: "src/text.ts",
      edits: 1,
      createsFile: false,
    });
    expect(JSON.stringify(result.toolHistory)).not.toContain("E_EMPTY_INPUT");
    expect(await isEmptyDir(parent)).toBe(true);
    expect(await hashTree(DEMO_FIXTURE_DIR)).toBe(before);
  });

  it("does not expose the expected answer in the task, system instructions, or first request", async () => {
    for (const text of [DEMO_TASK_INSTRUCTIONS, DEFAULT_SYSTEM_INSTRUCTIONS]) {
      expect(text).not.toMatch(/E_EMPTY_INPUT|ValidationError|throw/);
    }
    const model = scriptedModel(goodScript);
    await run(model);
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).not.toMatch(
      /E_EMPTY_INPUT|ValidationError/,
    );
  });

  it("fails verification when the change ignores the project convention", async () => {
    const model = scriptedModel([
      { toolCall: { name: "apply_patch", input: wrongPatch }, usage: u },
      { text: "done", usage: u },
    ]);
    const { result } = await run(model);
    expect(result).toMatchObject({
      status: "failed",
      failureClass: "verification_failed",
      stopReason: "completed",
    });
    expect(result.verification?.checks["usesProjectErrorConvention"]).toBe(false);
    expect(result.verification?.checks["functionExported"]).toBe(true);
  });

  it("fails verification when the agent changes nothing", async () => {
    const { result } = await run(scriptedModel([{ text: "I did nothing", usage: u }]));
    expect(result.verification?.passed).toBe(false);
    expect(result.filesChanged).toEqual([]);
  });

  it("passes the configured system instructions to the model", async () => {
    const model = scriptedModel([{ text: "ok", usage: u }]);
    await run(model, {
      task: {
        instructions: "Do a thing.",
        systemInstructions: "CUSTOM-SYSTEM",
        fixtureDir: DEMO_FIXTURE_DIR,
      },
    });
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("CUSTOM-SYSTEM");
  });
});

describe("budgets", () => {
  const looping = (name = "list_files"): ScriptedResponse[] => [
    { toolCall: { name, input: {} }, usage: u },
  ];

  it("stops at the model request budget without issuing more requests", async () => {
    const model = scriptedModel(looping());
    const { result, parent } = await run(model, { limits: { maxModelCalls: 3 } });
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(result).toMatchObject({
      status: "failed",
      failureClass: "request_budget_exceeded",
      stopReason: "model_call_budget",
      modelCalls: 3,
    });
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("stops when the total token budget is reached and flags the overshoot", async () => {
    const model = scriptedModel([
      { toolCall: { name: "list_files", input: {} }, usage: { input: 500, output: 100 } },
    ]);
    const { result } = await run(model, { limits: { maxTotalTokens: 1000 } });
    expect(model.doGenerateCalls).toHaveLength(2); // 600, then 1200 >= 1000: no third request.
    expect(result).toMatchObject({
      failureClass: "token_budget_exceeded",
      stopReason: "token_budget",
      modelCalls: 2,
    });
    expect(result.tokens).toMatchObject({ limit: 1000, used: 1200, overshoot: true });
  });

  it("lets the final request exceed the budget, reports it, and still completes", async () => {
    const model = scriptedModel([
      { toolCall: { name: "list_files", input: {} }, usage: { input: 300, output: 100 } },
      { text: "done", usage: { input: 800, output: 100 } },
    ]);
    const { result } = await run(model, {
      limits: { maxTotalTokens: 1000 },
      verify: () => ({ passed: true, checks: {} }),
    });
    expect(result).toMatchObject({ status: "completed", stopReason: "completed" });
    expect(result.tokens).toMatchObject({ used: 1300, overshoot: true });
    // The second request was capped to the remaining budget (1000 - 400) for output tokens.
    expect(model.doGenerateCalls[1]?.maxOutputTokens).toBe(600);
  });

  it("does not enforce the token budget when the provider reports no usage, and says so", async () => {
    const model = scriptedModel([
      { toolCall: { name: "list_files", input: {} } },
      { text: "done" },
    ]);
    const { result } = await run(model, {
      limits: { maxTotalTokens: 10 },
      verify: () => ({ passed: true, checks: {} }),
    });
    expect(result.status).toBe("completed");
    expect(result.tokens).toMatchObject({ limit: 10, used: undefined, overshoot: false });
  });

  it("stops at the tool execution budget and rejects the extra call", async () => {
    const model = scriptedModel(looping());
    const { result } = await run(model, { limits: { maxToolCalls: 2, maxModelCalls: 10 } });
    expect(result).toMatchObject({
      failureClass: "tool_budget_exceeded",
      stopReason: "tool_budget",
      modelCalls: 3,
    });
    expect(result.toolHistory.map((h) => h.status)).toEqual(["success", "success", "rejected"]);
    expect(result.toolHistory[2]?.errorCode).toBe("tool_budget");
  });

  it("rejects invalid limits before doing any work", async () => {
    const model = scriptedModel([{ text: "x" }]);
    const { result, parent } = await run(model, { limits: { maxToolCalls: 0 } });
    expect(result.failureClass).toBe("configuration");
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await isEmptyDir(parent)).toBe(true);
  });
});

describe("tool errors the model can see", () => {
  it("records invalid arguments as rejected without running the tool", async () => {
    const model = scriptedModel([
      { toolCall: { name: "read_file", input: { path: 5 } }, usage: u },
      {
        toolCall: { name: "apply_patch", input: { path: "src/text.ts", surprise: true } },
        usage: u,
      },
      { toolCall: { name: "search_files", input: { query: "x".repeat(101) } }, usage: u },
      { text: "gave up", usage: u },
    ]);
    const { result } = await run(model);
    expect(result.toolHistory.map((h) => [h.toolName, h.status, h.errorCode])).toEqual([
      ["read_file", "rejected", "invalid_arguments"],
      ["apply_patch", "rejected", "invalid_arguments"],
      ["search_files", "rejected", "invalid_arguments"],
    ]);
    expect(result.filesChanged).toEqual([]);
  });

  it("records traversal and absolute-path attempts as errors and keeps going", async () => {
    const model = scriptedModel([
      { toolCall: { name: "read_file", input: { path: "../../etc/passwd" } }, usage: u },
      { toolCall: { name: "read_file", input: { path: "C:\\Windows\\win.ini" } }, usage: u },
      { toolCall: { name: "list_files", input: { path: "/" } }, usage: u },
      {
        toolCall: { name: "apply_patch", input: { path: "..\\evil.ts", newFileContent: "x" } },
        usage: u,
      },
      { text: "stopped", usage: u },
    ]);
    const { result } = await run(model);
    expect(result.toolHistory.map((h) => h.errorCode)).toEqual([
      "invalid_path",
      "invalid_path",
      "invalid_path",
      "invalid_path",
    ]);
    expect(result.status).toBe("failed"); // Verification fails, but the run itself completed.
    expect(result.stopReason).toBe("completed");
  });

  it("does not expose tools that are not in the registry", async () => {
    const model = scriptedModel([
      { toolCall: { name: "run_shell", input: { command: "whoami" } }, usage: u },
      { text: "done", usage: u },
    ]);
    const { result } = await run(model);
    const names = (model.doGenerateCalls[0]?.tools ?? [])
      .map((t) => (t as { name: string }).name)
      .sort();
    expect(names).toEqual(["apply_patch", "list_files", "read_file", "search_files"]);
    expect(result.filesChanged).toEqual([]);
    expect(result.toolHistory.every((h) => h.status !== "success")).toBe(true);
  });
});

describe("timeout, cancellation and failure cleanup", () => {
  const hanging = () => {
    const model = scriptedModel([{ text: "unused" }]);
    model.doGenerate = async ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        if (abortSignal?.aborted === true) reject(abortSignal.reason);
        abortSignal?.addEventListener("abort", () => reject(abortSignal.reason));
      });
    return model;
  };

  it("times out a hung model and removes the workspace", async () => {
    const { result, parent } = await run(hanging(), { limits: { timeoutMs: 80 } });
    expect(result).toMatchObject({
      status: "failed",
      failureClass: "timeout",
      workspaceCleanedUp: true,
    });
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("cancels cooperatively while a request is in flight", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);
    const { result, parent } = await run(hanging(), { signal: controller.signal });
    expect(result).toMatchObject({ status: "failed", failureClass: "cancelled" });
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("does not start work when already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const model = scriptedModel([{ text: "x" }]);
    const { result, parent } = await run(model, { signal: controller.signal });
    expect(result.failureClass).toBe("cancelled");
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("cleans up after a provider failure and never retries quota errors", async () => {
    const model = scriptedModel([{ error: quotaError() }]);
    const { result, parent } = await run(model);
    expect(result).toMatchObject({
      status: "failed",
      failureClass: "quota_exhausted",
      modelCalls: 1,
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("reports unusable fixtures and task input as typed failures", async () => {
    const noMarker = await tempDir("ca-nomarker-");
    const bad = await run(scriptedModel([{ text: "x" }]), {
      task: { instructions: "go", fixtureDir: noMarker },
    });
    expect(bad.result.failureClass).toBe("workspace_error");
    const empty = await run(scriptedModel([{ text: "x" }]), {
      task: { instructions: "  ", fixtureDir: DEMO_FIXTURE_DIR },
    });
    expect(empty.result.failureClass).toBe("configuration");
    const huge = await run(scriptedModel([{ text: "x" }]), {
      task: { instructions: "x".repeat(9000), fixtureDir: DEMO_FIXTURE_DIR },
    });
    expect(huge.result.failureClass).toBe("configuration");
  });
});

describe("concurrency", () => {
  it("isolates concurrent runs that edit the same fixture", async () => {
    const before = await hashTree(DEMO_FIXTURE_DIR);
    const parent = await tempDir("ca-parent-");
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        runAgentTask({
          task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
          model: scriptedModel([
            {
              toolCall: {
                name: "apply_patch",
                input: { path: `src/note-${n}.ts`, newFileContent: `export const n = ${n};\n` },
              },
              usage: u,
            },
            { text: `run ${n}`, usage: u },
          ]),
          provider: "mock.provider",
          modelName: "mock-model",
          telemetry,
          tempParent: parent,
          runId: `run-c${n}`,
          verify: (files) => ({
            passed: Object.keys(files).filter((f) => f.startsWith("src/note-")).length === 1,
            checks: {},
          }),
        }),
      ),
    );
    for (const [i, result] of results.entries()) {
      expect(result.filesChanged).toEqual([`src/note-${i + 1}.ts`]);
      expect(result.verification?.passed).toBe(true);
      expect(result.finalText).toBe(`run ${i + 1}`);
    }
    expect(await isEmptyDir(parent)).toBe(true);
    expect(await hashTree(DEMO_FIXTURE_DIR)).toBe(before);
  });
});
