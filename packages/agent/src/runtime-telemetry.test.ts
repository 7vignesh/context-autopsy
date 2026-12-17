import { afterEach, describe, expect, it } from "vitest";
import {
  ALLOWED_ATTRIBUTES,
  createCaptureTransport,
  initTelemetry,
} from "@context-autopsy/telemetry";
import { runAgentTask } from "./runtime.js";
import type { AgentTaskOptions } from "./runtime.js";
import { scriptedModel } from "./test-helpers.js";
import type { ScriptedResponse } from "./test-helpers.js";
import { cleanupTempDirs, isEmptyDir, makeFixture, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);

const capture = createCaptureTransport();
const fakeKey = `AIza${"w".repeat(35)}`;
const telemetry = initTelemetry(
  {
    enabled: true,
    dsn: `https://${"9a8b".repeat(8)}@o0.ingest.sentry.io/1`,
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

const spansSince = (start: number): SpanJson[] =>
  (
    capture.envelopes.slice(start) as [unknown, [{ type: string }, { items?: SpanJson[] }][]][]
  ).flatMap((envelope) =>
    envelope[1].flatMap(([header, payload]) =>
      header.type === "span" ? (payload.items ?? []) : [],
    ),
  );
const itemsSince = (start: number): string =>
  JSON.stringify((capture.envelopes.slice(start) as [unknown, unknown][]).map((e) => e[1]));
const op = (s: SpanJson) => String(s.attributes["sentry.op"]?.value);
const attr = (s: SpanJson, key: string) => s.attributes[key]?.value;

const u = { input: 10, output: 5 };

async function runCanary(script: ScriptedResponse[], overrides: Partial<AgentTaskOptions> = {}) {
  const fixture = await makeFixture({
    "src/CANARY-file.ts": "export const secret = 'CANARY-SOURCE-CONTENT';\n",
  });
  const parent = await tempDir("ca-parent-");
  const start = capture.envelopes.length;
  const result = await runAgentTask({
    task: {
      instructions: "CANARY-TASK: read the file and change it.",
      systemInstructions: "CANARY-SYSTEM",
      fixtureDir: fixture,
    },
    model: scriptedModel(script),
    provider: "mock.provider",
    modelName: "mock-model",
    telemetry,
    tempParent: parent,
    ...overrides,
  });
  await telemetry.flush();
  return { result, start, parent };
}

describe("agent runtime telemetry (real SDK pipeline, in-memory transport)", () => {
  it("keeps the agent trace hierarchy and tool metadata, with no content leaving the process", async () => {
    const { result, start, parent } = await runCanary(
      [
        { toolCall: { name: "list_files", input: { recursive: true } }, usage: u },
        { toolCall: { name: "read_file", input: { path: "src/CANARY-file.ts" } }, usage: u },
        {
          toolCall: {
            name: "apply_patch",
            input: {
              path: "src/CANARY-file.ts",
              edits: [{ oldText: "CANARY-SOURCE-CONTENT", newText: "CANARY-PATCH-TEXT" }],
            },
          },
          usage: u,
        },
        { text: "CANARY-FINAL-ANSWER", usage: u },
      ],
      { runId: "run-rt-1", conversationId: "conv-rt-1" },
    );
    expect(result).toMatchObject({
      status: "completed",
      modelCalls: 4,
      filesChanged: ["src/CANARY-file.ts"],
    });
    expect(await isEmptyDir(parent)).toBe(true);

    const spans = spansSince(start);
    const run = spans.find((s) => op(s) === "context_autopsy.run");
    const agent = spans.filter((s) => op(s) === "gen_ai.invoke_agent");
    const models = spans.filter((s) => op(s) === "gen_ai.generate_content");
    const tools = spans.filter((s) => op(s) === "gen_ai.execute_tool");
    expect(run).toBeDefined();
    expect(agent).toHaveLength(1);
    expect(models).toHaveLength(4);
    expect(tools.map((s) => attr(s, "gen_ai.tool.name"))).toEqual([
      "list_files",
      "read_file",
      "apply_patch",
    ]);
    expect(agent[0]?.parent_span_id).toBe(run?.span_id);
    for (const child of [...models, ...tools]) expect(child.parent_span_id).toBe(agent[0]?.span_id);
    expect(models.map((s) => attr(s, "gen_ai.usage.input_tokens"))).toEqual([10, 10, 10, 10]);
    expect(attr(models[0]!, "gen_ai.conversation.id")).toBe("conv-rt-1");

    expect(attr(run!, "context_autopsy.run_id")).toBe("run-rt-1");
    expect(attr(run!, "context_autopsy.outcome")).toBe("success");
    expect(attr(run!, "context_autopsy.stop_reason")).toBe("completed");
    expect(attr(run!, "context_autopsy.tool_calls")).toBe(3);
    expect(attr(run!, "context_autopsy.files_changed")).toBe(1);
    expect(attr(run!, "context_autopsy.token_budget_overshoot")).toBe(false);
    expect(attr(run!, "context_autopsy.usage.input_tokens")).toBe(40);

    for (const span of spans) {
      for (const key of Object.keys(span.attributes))
        expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key), key).toBe(true);
    }
    const payload = itemsSince(start);
    for (const canary of ["CANARY", fakeKey, "9a8b9a8b", parent, "ca-ws-"]) {
      expect(payload, canary).not.toContain(canary);
    }
  });

  it("reports budget stops as a classification only, with no content or paths", async () => {
    const { result, start } = await runCanary(
      [{ toolCall: { name: "read_file", input: { path: "src/CANARY-file.ts" } }, usage: u }],
      { limits: { maxToolCalls: 1, maxModelCalls: 5 }, runId: "run-rt-budget" },
    );
    expect(result).toMatchObject({
      failureClass: "tool_budget_exceeded",
      stopReason: "tool_budget",
    });
    const run = spansSince(start).find(
      (s) => attr(s, "context_autopsy.run_id") === "run-rt-budget",
    );
    expect(attr(run!, "context_autopsy.failure_class")).toBe("tool_budget_exceeded");
    expect(attr(run!, "context_autopsy.stop_reason")).toBe("tool_budget");
    const payload = itemsSince(start);
    expect(payload).toContain("agent run failed: tool_budget_exceeded");
    expect(payload).not.toContain("CANARY");
    expect(payload).not.toContain("stacktrace");
  });

  it("records an unusable fixture without leaking its path", async () => {
    const dir = await tempDir("CANARY-nomarker-");
    const start = capture.envelopes.length;
    const result = await runAgentTask({
      task: { instructions: "go", fixtureDir: dir },
      model: scriptedModel([{ text: "x" }]),
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
    });
    await telemetry.flush();
    expect(result.failureClass).toBe("workspace_error");
    const payload = itemsSince(start);
    expect(payload).toContain("agent run failed: workspace_error");
    expect(payload).not.toContain("CANARY");
  });
});
