import { tool } from "ai";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { initTelemetry } from "@context-autopsy/telemetry";
import { runToolAgent } from "./runner.js";
import type { AgentLimits } from "./runner.js";
import { runAgentTask } from "./runtime.js";
import { scriptedModel } from "./test-helpers.js";
import { cleanupTempDirs, isEmptyDir, makeFixture, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});
const limits: AgentLimits = { maxModelCalls: 5, maxOutputTokens: 256, timeoutMs: 10_000 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function countingTools() {
  const executed: string[] = [];
  const make = (name: string, delayMs: number) =>
    tool({
      description: name,
      inputSchema: z.object({}),
      execute: async () => {
        executed.push(name);
        await sleep(delayMs);
        return { name };
      },
    });
  return {
    executed,
    tools: { slow: make("slow", 60), fast: make("fast", 0), other: make("other", 10) },
  };
}

describe("tool history indices", () => {
  it("assigns indices when calls start, not when they finish", async () => {
    const { tools } = countingTools();
    const model = scriptedModel([
      {
        toolCalls: [
          { name: "slow", input: {} },
          { name: "fast", input: {} },
          { name: "other", input: {} },
        ],
        usage: { input: 1, output: 1 },
      },
      { text: "done", usage: { input: 1, output: 1 } },
    ]);
    const result = await runToolAgent({ model, prompt: "go", tools, limits });
    expect(result.toolHistory.map((h) => [h.index, h.toolName, h.status])).toEqual([
      [1, "slow", "success"],
      [2, "fast", "success"],
      [3, "other", "success"],
    ]);
    // The slow call finished last but kept index 1, so durations are not in index order.
    expect(result.toolHistory[0]?.durationMs).toBeGreaterThan(
      result.toolHistory[1]?.durationMs ?? 0,
    );
  });

  it("keeps indices unique and strictly increasing for many parallel calls", async () => {
    const { tools } = countingTools();
    const calls = Array.from({ length: 12 }, (_, i) => ({
      name: ["slow", "fast", "other"][i % 3] ?? "fast",
      input: {},
    }));
    const model = scriptedModel([
      { toolCalls: calls, usage: { input: 1, output: 1 } },
      { text: "done", usage: { input: 1, output: 1 } },
    ]);
    const result = await runToolAgent({ model, prompt: "go", tools, limits });
    expect(result.toolHistory.map((h) => h.index)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
    expect(result.toolHistory.map((h) => h.toolName)).toEqual(calls.map((c) => c.name));
  });

  it("indexes calls that never started after those that did", async () => {
    const { tools } = countingTools();
    const model = scriptedModel([
      {
        toolCalls: [
          { name: "fast", input: {} },
          { name: "fast", input: { unexpected: 1 } },
          { name: "other", input: {} },
        ],
        usage: { input: 1, output: 1 },
      },
      { text: "done", usage: { input: 1, output: 1 } },
    ]);
    const strict = {
      ...tools,
      fast: tool({ description: "f", inputSchema: z.strictObject({}), execute: async () => ({}) }),
    };
    const result = await runToolAgent({ model, prompt: "go", tools: strict, limits });
    const indices = result.toolHistory.map((h) => h.index);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
    expect(new Set(indices).size).toBe(indices.length);
    expect(result.toolHistory.at(-1)).toMatchObject({
      status: "rejected",
      errorCode: "invalid_arguments",
    });
  });
});

describe("no new tools after exhaustion or cancellation", () => {
  it("enforces the tool budget within one model response", async () => {
    const { tools, executed } = countingTools();
    const model = scriptedModel([
      {
        toolCalls: Array.from({ length: 5 }, () => ({ name: "fast", input: {} })),
        usage: { input: 1, output: 1 },
      },
    ]);
    const result = await runToolAgent({
      model,
      prompt: "go",
      tools,
      limits: { ...limits, maxToolCalls: 2 },
    });
    expect(executed).toHaveLength(2);
    expect(result.toolHistory.map((h) => h.status)).toEqual([
      "success",
      "success",
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(result.stopReason).toBe("tool_budget");
  });

  it("does not execute the tools requested by the response that exhausted the token budget", async () => {
    const { tools, executed } = countingTools();
    const model = scriptedModel([
      { toolCall: { name: "fast", input: {} }, usage: { input: 400, output: 100 } },
      {
        toolCalls: [
          { name: "slow", input: {} },
          { name: "other", input: {} },
        ],
        usage: { input: 600, output: 100 },
      },
    ]);
    const result = await runToolAgent({
      model,
      prompt: "go",
      tools,
      limits: { ...limits, maxTotalTokens: 1000 },
    });
    expect(executed).toEqual(["fast"]);
    expect(result.stopReason).toBe("token_budget");
    expect(result.tokens).toMatchObject({ used: 1200, overshoot: true });
    expect(result.toolHistory.map((h) => [h.toolName, h.status, h.errorCode])).toEqual([
      ["fast", "success", undefined],
      ["slow", "rejected", "token_budget"],
      ["other", "rejected", "token_budget"],
    ]);
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("does not execute tools requested in a response that arrives after cancellation", async () => {
    const { tools, executed } = countingTools();
    const controller = new AbortController();
    const model = scriptedModel([
      {
        toolCalls: [
          { name: "fast", input: {} },
          { name: "slow", input: {} },
        ],
        usage: { input: 1, output: 1 },
        beforeReturn: () => controller.abort(),
      },
    ]);
    const error = await runToolAgent({
      model,
      prompt: "go",
      tools,
      limits,
      signal: controller.signal,
    }).catch((e: unknown) => e);
    expect(executed).toEqual([]);
    expect((error as { failureClass?: string }).failureClass).toBe("cancelled");
  });
});

describe("parallel tool calls against a real workspace", () => {
  it("applies the write limit exactly across several patch calls in one response", async () => {
    const fixture = await makeFixture({ "src/a.ts": "export {};\n" });
    const parent = await tempDir("ca-parent-");
    const model = scriptedModel([
      {
        toolCalls: Array.from({ length: 6 }, (_, i) => ({
          name: "apply_patch",
          input: { path: `src/new${i}.ts`, newFileContent: `export const n = ${i};\n` },
        })),
        usage: { input: 1, output: 1 },
      },
      { text: "done", usage: { input: 1, output: 1 } },
    ]);
    const result = await runAgentTask({
      task: { instructions: "create files", fixtureDir: fixture },
      model,
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      tempParent: parent,
      workspaceLimits: { maxWrites: 3 },
      verify: (files) => ({
        passed: Object.keys(files).filter((f) => f.startsWith("src/new")).length === 3,
        checks: {},
      }),
    });
    expect(result.filesChanged).toHaveLength(3);
    expect(result.toolHistory.filter((h) => h.status === "success")).toHaveLength(3);
    expect(result.toolHistory.filter((h) => h.errorCode === "limit_exceeded")).toHaveLength(3);
    expect(result.toolHistory.map((h) => h.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result.verification?.passed).toBe(true);
    expect(await isEmptyDir(parent)).toBe(true);
  });
});
