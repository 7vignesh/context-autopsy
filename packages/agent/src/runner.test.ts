import { describe, expect, it } from "vitest";
import { AgentError } from "./errors.js";
import { runToolAgent } from "./runner.js";
import { SMOKE_FIXTURE, SMOKE_TOOL_NAME, createSmokeTools } from "./smoke.js";
import { quotaError, scriptedModel } from "./test-helpers.js";

const limits = { maxModelCalls: 3, maxOutputTokens: 256, timeoutMs: 5_000 };
const call = { name: SMOKE_TOOL_NAME, input: { project: SMOKE_FIXTURE.project } };

function run(model: ReturnType<typeof scriptedModel>, overrides: Partial<typeof limits> = {}) {
  return runToolAgent({
    model,
    prompt: "task",
    tools: createSmokeTools(),
    limits: { ...limits, ...overrides },
  });
}

describe("runToolAgent", () => {
  it("executes a tool and a follow-up model call and sums provider usage", async () => {
    const model = scriptedModel([
      { toolCall: call, usage: { input: 10, output: 5 } },
      { text: SMOKE_FIXTURE.architectureVersion, usage: { input: 20, output: 4 } },
    ]);
    const result = await run(model);
    expect(result.modelCalls).toBe(2);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(result.toolCalls).toEqual([
      { toolCallId: "call-1", toolName: SMOKE_TOOL_NAME, status: "success" },
    ]);
    expect(result.toolOutputs[0]?.output).toMatchObject({
      architectureVersion: SMOKE_FIXTURE.architectureVersion,
    });
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 9, totalTokens: 39 });
    expect(result.text).toBe(SMOKE_FIXTURE.architectureVersion);
  });

  it("reports missing token metadata as unknown", async () => {
    const result = await run(scriptedModel([{ text: "done" }]));
    expect(result.usage).toEqual({
      inputTokens: undefined,
      outputTokens: undefined,
      totalTokens: undefined,
    });
  });

  it("records a failing tool as an error and still returns", async () => {
    const model = scriptedModel([
      {
        toolCall: { name: SMOKE_TOOL_NAME, input: { project: "other" } },
        usage: { input: 1, output: 1 },
      },
      { text: "I could not find it", usage: { input: 1, output: 1 } },
    ]);
    const result = await run(model);
    expect(result.toolCalls.map((c) => c.status)).toEqual(["error"]);
    expect(result.toolOutputs).toEqual([]);
  });

  it("never exceeds the model request budget", async () => {
    const model = scriptedModel([{ toolCall: call, usage: { input: 1, output: 1 } }]);
    const result = await run(model, { maxModelCalls: 2 });
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(result.modelCalls).toBe(2);
  });

  it("does not retry quota exhaustion", async () => {
    const model = scriptedModel([{ error: quotaError() }]);
    const error = await run(model).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentError);
    expect((error as AgentError).failureClass).toBe("quota_exhausted");
    expect((error as AgentError).modelCalls).toBe(1);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("times out a hung model call", async () => {
    const model = scriptedModel([{ text: "unused" }]);
    model.doGenerate = async ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        abortSignal?.addEventListener("abort", () => reject(abortSignal.reason));
      });
    const error = await run(model, { timeoutMs: 50 }).catch((e: unknown) => e);
    expect((error as AgentError).failureClass).toBe("timeout");
  });

  it("rejects non-positive limits before any request", async () => {
    const model = scriptedModel([{ text: "x" }]);
    const error = await run(model, { maxModelCalls: 0 }).catch((e: unknown) => e);
    expect((error as AgentError).failureClass).toBe("configuration");
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
