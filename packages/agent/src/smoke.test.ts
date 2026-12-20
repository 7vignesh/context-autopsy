import { describe, expect, it } from "vitest";
import { initTelemetry } from "@context-autopsy/telemetry";
import { SMOKE_FIXTURE, SMOKE_TOOL_NAME, runSmoke, verifySmokeRun } from "./smoke.js";
import type { AgentRunResult } from "./runner.js";
import { quotaError, scriptedModel } from "./test-helpers.js";

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "test",
});
const base = {
  provider: "mock.provider",
  modelName: "mock-model",
  telemetry,
  maxOutputTokens: 256,
  timeoutMs: 5_000,
};
const call = { name: SMOKE_TOOL_NAME, input: { project: SMOKE_FIXTURE.project } };
const version = SMOKE_FIXTURE.architectureVersion;

function fakeRun(overrides: Partial<AgentRunResult>): AgentRunResult {
  return {
    text: version,
    finishReason: "stop",
    stopReason: "completed",
    toolHistory: [],
    tokens: { limit: undefined, used: 2, overshoot: false },
    modelCalls: 2,
    pacingWaitMs: 0,
    modelCallMs: 1,
    toolCalls: [{ toolCallId: "1", toolName: SMOKE_TOOL_NAME, status: "success" }],
    toolOutputs: [{ toolName: SMOKE_TOOL_NAME, output: { architectureVersion: version } }],
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    latencyMs: 1,
    ...overrides,
  };
}

describe("verifySmokeRun", () => {
  it("passes only when the tool ran, succeeded and the answer matches the fixture", () => {
    expect(verifySmokeRun(fakeRun({})).passed).toBe(true);
    expect(verifySmokeRun(fakeRun({ text: `The version is \`${version}\`.` })).passed).toBe(true);
  });

  it("fails when the tool was never invoked, even if the answer is right", () => {
    const result = verifySmokeRun(fakeRun({ toolCalls: [], toolOutputs: [] }));
    expect(result).toMatchObject({ passed: false, toolInvoked: false, answerMatches: true });
  });

  it("fails on a wrong, missing, or mixed answer", () => {
    expect(verifySmokeRun(fakeRun({ text: "ARCH-1999.1-AAA" })).answerMatches).toBe(false);
    expect(verifySmokeRun(fakeRun({ text: "I don't know" })).answerMatches).toBe(false);
    expect(verifySmokeRun(fakeRun({ text: `${version} or ARCH-1999.1-AAA` })).answerMatches).toBe(
      false,
    );
  });

  it("fails when the tool errored", () => {
    const result = verifySmokeRun(
      fakeRun({
        toolCalls: [{ toolCallId: "1", toolName: SMOKE_TOOL_NAME, status: "error" }],
        toolOutputs: [],
      }),
    );
    expect(result.toolSucceeded).toBe(false);
    expect(result.passed).toBe(false);
  });
});

describe("runSmoke", () => {
  it("succeeds with a mock model that calls the tool and answers correctly", async () => {
    const model = scriptedModel([
      { toolCall: call, usage: { input: 10, output: 5 } },
      { text: version, usage: { input: 20, output: 4 } },
    ]);
    const summary = await runSmoke({ ...base, model, runId: "run-1", conversationId: "conv-1" });
    expect(summary).toMatchObject({
      ok: true,
      runId: "run-1",
      conversationId: "conv-1",
      modelCalls: 2,
      toolCalls: 1,
      inputTokens: 30,
      outputTokens: 9,
      estimatedCostUsd: undefined,
    });
    expect(summary.verification?.passed).toBe(true);
  });

  it("fails explicitly when the model skips the tool", async () => {
    const model = scriptedModel([{ text: version, usage: { input: 1, output: 1 } }]);
    const summary = await runSmoke({ ...base, model });
    expect(summary.ok).toBe(false);
    expect(summary.failureClass).toBe("verification_failed");
    expect(summary.verification?.toolInvoked).toBe(false);
  });

  it("fails explicitly when the answer is wrong", async () => {
    const model = scriptedModel([
      { toolCall: call, usage: { input: 1, output: 1 } },
      { text: "ARCH-1999.1-AAA", usage: { input: 1, output: 1 } },
    ]);
    const summary = await runSmoke({ ...base, model });
    expect(summary).toMatchObject({ ok: false, failureClass: "verification_failed" });
  });

  it("reports quota exhaustion, makes one request, and does not throw", async () => {
    const model = scriptedModel([{ error: quotaError() }]);
    const summary = await runSmoke({ ...base, model });
    expect(summary).toMatchObject({ ok: false, failureClass: "quota_exhausted", modelCalls: 1 });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("reports unknown token usage as undefined", async () => {
    const model = scriptedModel([{ toolCall: call }, { text: version }]);
    const summary = await runSmoke({ ...base, model });
    expect(summary.ok).toBe(true);
    expect(summary.inputTokens).toBeUndefined();
    expect(summary.totalTokens).toBeUndefined();
  });
});
