import { describe, expect, it } from "vitest";
import { APICallError } from "ai";
import {
  ALLOWED_ATTRIBUTES,
  createCaptureTransport,
  initTelemetry,
} from "@context-autopsy/telemetry";
import { SMOKE_FIXTURE, SMOKE_TOOL_NAME, runSmoke } from "./smoke.js";
import { scriptedModel } from "./test-helpers.js";

const capture = createCaptureTransport();
const fakeKey = `AIza${"x".repeat(35)}`;
const dsnKey = "a1b2c3d4".repeat(4);
const telemetry = initTelemetry(
  {
    enabled: true,
    dsn: `https://${dsnKey}@o0.ingest.sentry.io/1`,
    tracesSampleRate: 1,
    environment: "test",
    release: "test-release",
  },
  { transport: capture.transport, env: { GOOGLE_GENERATIVE_AI_API_KEY: fakeKey } },
);

interface SpanJson {
  name: string;
  span_id: string;
  parent_span_id?: string;
  attributes: Record<string, { value: unknown }>;
}

function spans(): SpanJson[] {
  const out: SpanJson[] = [];
  for (const envelope of capture.envelopes as [
    unknown,
    [{ type: string }, { items?: SpanJson[] }][],
  ][]) {
    for (const [header, payload] of envelope[1]) {
      if (header.type === "span" && payload.items !== undefined) out.push(...payload.items);
    }
  }
  return out;
}

const op = (span: SpanJson) => String(span.attributes["sentry.op"]?.value);
const attr = (span: SpanJson, key: string) => span.attributes[key]?.value;

describe("agent telemetry through the Sentry Vercel AI integration", () => {
  it("produces the expected agent trace hierarchy without duplicate spans", async () => {
    const model = scriptedModel([
      {
        toolCall: { name: SMOKE_TOOL_NAME, input: { project: SMOKE_FIXTURE.project } },
        usage: { input: 10, output: 5 },
      },
      { text: SMOKE_FIXTURE.architectureVersion, usage: { input: 20, output: 4 } },
    ]);
    const summary = await runSmoke({
      model,
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      maxOutputTokens: 256,
      timeoutMs: 5_000,
      runId: "run-tele-1",
      conversationId: "conv-tele-1",
    });
    expect(summary.ok).toBe(true);
    expect(summary.traceId).toMatch(/^[0-9a-f]{32}$/);
    await telemetry.flush();

    const all = spans();
    const run = all.find((s) => op(s) === "context_autopsy.run");
    const agent = all.filter((s) => op(s) === "gen_ai.invoke_agent");
    const models = all.filter((s) => op(s) === "gen_ai.generate_content");
    const tools = all.filter((s) => op(s) === "gen_ai.execute_tool");

    expect(run).toBeDefined();
    expect(agent).toHaveLength(1);
    expect(models).toHaveLength(2);
    expect(tools).toHaveLength(1);

    expect(agent[0]?.parent_span_id).toBe(run?.span_id);
    for (const child of [...models, ...tools]) expect(child.parent_span_id).toBe(agent[0]?.span_id);

    expect(models.map((s) => attr(s, "gen_ai.usage.input_tokens"))).toEqual([10, 20]);
    expect(models.map((s) => attr(s, "gen_ai.usage.output_tokens"))).toEqual([5, 4]);
    expect(attr(models[0]!, "gen_ai.request.model")).toBe("mock-model");
    expect(attr(models[0]!, "gen_ai.provider.name")).toBe("mock.provider");
    expect(attr(tools[0]!, "gen_ai.tool.name")).toBe(SMOKE_TOOL_NAME);

    expect(attr(run!, "context_autopsy.run_id")).toBe("run-tele-1");
    expect(attr(run!, "context_autopsy.conversation_id")).toBe("conv-tele-1");
    expect(attr(run!, "context_autopsy.outcome")).toBe("success");
    expect(attr(run!, "context_autopsy.verification")).toBe("passed");
    expect(attr(run!, "context_autopsy.model_calls")).toBe(2);
    expect(attr(run!, "context_autopsy.usage.input_tokens")).toBe(30);
    expect(attr(run!, "context_autopsy.cost.estimated_usd")).toBeUndefined();
    expect(attr(run!, "context_autopsy.cost.billed_usd")).toBeUndefined();
  });

  it("sends no prompt, tool argument, tool result, key, DSN or local path to Sentry", async () => {
    const before = capture.envelopes.length;
    const model = scriptedModel([
      {
        toolCall: { name: SMOKE_TOOL_NAME, input: { project: SMOKE_FIXTURE.project } },
        usage: { input: 1, output: 1 },
      },
      { text: SMOKE_FIXTURE.architectureVersion, usage: { input: 1, output: 1 } },
    ]);
    await runSmoke({
      model,
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      maxOutputTokens: 256,
      timeoutMs: 5_000,
    });
    await telemetry.flush();
    expect(capture.envelopes.length).toBeGreaterThan(before);

    // Envelope headers carry the DSN public key by protocol design; assert on the items.
    const payload = JSON.stringify(
      (capture.envelopes as [unknown, unknown][]).map((envelope) => envelope[1]),
    );
    expect(payload).not.toContain(SMOKE_FIXTURE.architectureVersion);
    expect(payload).not.toContain(SMOKE_FIXTURE.project);
    expect(payload).not.toContain("architecture version");
    expect(payload).not.toContain(fakeKey);
    expect(payload).not.toContain(dsnKey);
    expect(payload).not.toContain(process.cwd());
    expect(payload).not.toContain(process.cwd().replaceAll("\\", "\\\\"));
    for (const span of spans()) {
      for (const key of Object.keys(span.attributes)) {
        expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key), key).toBe(true);
      }
    }
  });

  it("records a failure class and unknown usage without zeros", async () => {
    const model = scriptedModel([{ text: "no tool used" }]);
    const summary = await runSmoke({
      model,
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      maxOutputTokens: 256,
      timeoutMs: 5_000,
      runId: "run-tele-fail",
    });
    expect(summary.ok).toBe(false);
    await telemetry.flush();
    const run = spans().find((s) => attr(s, "context_autopsy.run_id") === "run-tele-fail");
    expect(attr(run!, "context_autopsy.outcome")).toBe("failure");
    expect(attr(run!, "context_autopsy.failure_class")).toBe("verification_failed");
    expect(attr(run!, "context_autopsy.usage.known")).toBe(false);
    expect(attr(run!, "context_autopsy.usage.input_tokens")).toBeUndefined();
  });

  it("replaces nested provider errors with a failure classification in the real pipeline", async () => {
    const providerError = new APICallError({
      message: `You exceeded your current quota. CANARY-PROVIDER-MSG ${fakeKey}`,
      url: `https://example.invalid/v1?key=${fakeKey}`,
      requestBodyValues: { contents: "CANARY-PROMPT-BODY" },
      statusCode: 429,
      responseBody: '{"error":{"message":"CANARY-RESPONSE-BODY","status":"RESOURCE_EXHAUSTED"}}',
      isRetryable: true,
      cause: new Error("CANARY-NESTED-CAUSE"),
    });
    const before = capture.envelopes.length;
    const summary = await runSmoke({
      model: scriptedModel([{ error: providerError }]),
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      maxOutputTokens: 256,
      timeoutMs: 5_000,
      runId: "run-tele-quota",
    });
    expect(summary).toMatchObject({ ok: false, failureClass: "quota_exhausted", modelCalls: 1 });
    await telemetry.flush();

    const payload = JSON.stringify(
      (capture.envelopes.slice(before) as [unknown, unknown][]).map((e) => e[1]),
    );
    expect(payload).not.toContain("CANARY");
    expect(payload).not.toContain(fakeKey);
    expect(payload).not.toContain("exceeded your current quota");
    expect(payload).not.toContain("stacktrace");
    expect(payload).toContain("agent run failed: quota_exhausted");
    const run = spans().find((s) => attr(s, "context_autopsy.run_id") === "run-tele-quota");
    expect(attr(run!, "context_autopsy.failure_class")).toBe("quota_exhausted");
  });
});
