import { afterEach, describe, expect, it } from "vitest";
import {
  ALLOWED_ATTRIBUTES,
  createCaptureTransport,
  initTelemetry,
} from "@context-autopsy/telemetry";
import { DEMO_FIXTURE_DIR } from "./demo.js";
import { runAgentTask } from "./runtime.js";
import {
  InMemoryProvenanceStore,
  memoryRevision,
  scriptedModel,
  staticProvider,
} from "./test-helpers.js";
import { cleanupTempDirs, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);

const capture = createCaptureTransport();
const telemetry = initTelemetry(
  {
    enabled: true,
    dsn: `https://${"7c6d".repeat(8)}@o0.ingest.sentry.io/1`,
    tracesSampleRate: 1,
    environment: "test",
    release: "test-release",
  },
  { transport: capture.transport, env: {} },
);

interface SpanJson {
  name: string;
  span_id: string;
  trace_id: string;
  parent_span_id?: string;
  attributes: Record<string, { value: unknown }>;
}

const spansSince = (start: number): SpanJson[] =>
  (
    capture.envelopes.slice(start) as [unknown, [{ type: string }, { items?: SpanJson[] }][]][]
  ).flatMap((e) =>
    e[1].flatMap(([header, payload]) => (header.type === "span" ? (payload.items ?? []) : [])),
  );
const itemsSince = (start: number): string =>
  JSON.stringify((capture.envelopes.slice(start) as [unknown, unknown][]).map((e) => e[1]));
const op = (s: SpanJson) => String(s.attributes["sentry.op"]?.value);
const attr = (s: SpanJson, key: string) => s.attributes[key]?.value;

const u = { input: 10, output: 5 };

describe("context telemetry (real SDK pipeline, in-memory transport)", () => {
  async function runWithCanaries() {
    const memory = memoryRevision({
      itemId: "canary-item",
      content: "CANARY-MEMORY-TEXT: tag helpers live in src/text.ts.",
      sourceRef: "docs/CANARY-source.md",
      project: "canary-project",
      tags: ["canary-tag"],
    });
    const store = new InMemoryProvenanceStore();
    const parent = await tempDir("ca-parent-");
    const start = capture.envelopes.length;
    const model = scriptedModel([
      { toolCall: { name: "list_files", input: {} }, usage: u },
      { text: "done", usage: u },
    ]);
    const result = await runAgentTask({
      task: { instructions: "CANARY-TASK tag helpers in text files", fixtureDir: DEMO_FIXTURE_DIR },
      model,
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      tempParent: parent,
      provenance: store,
      runId: "run-ctx-tele",
      conversationId: "conv-ctx-tele",
      context: {
        provider: staticProvider([memory]),
        project: "canary-project",
        query: "CANARY-QUERY tag helpers",
      },
    });
    await telemetry.flush();
    return { result, store, start, parent, memory };
  }

  it("adds retrieval and assembly spans to the existing run trace without duplicating model spans", async () => {
    const { result, start } = await runWithCanaries();
    const spans = spansSince(start);
    const run = spans.find((s) => op(s) === "context_autopsy.run")!;
    const retrieval = spans.filter((s) => op(s) === "context_autopsy.retrieval");
    const assembly = spans.filter((s) => op(s) === "context_autopsy.assembly");
    expect(retrieval).toHaveLength(1);
    expect(assembly).toHaveLength(1);
    expect(retrieval[0]?.parent_span_id).toBe(run.span_id);
    expect(assembly[0]?.parent_span_id).toBe(run.span_id);
    expect(retrieval[0]?.name).toBe("context retrieval");

    // One model span per real model call, one agent span: nothing was added by the context code.
    expect(spans.filter((s) => op(s) === "gen_ai.generate_content")).toHaveLength(
      result.modelCalls ?? -1,
    );
    expect(spans.filter((s) => op(s) === "gen_ai.invoke_agent")).toHaveLength(1);
    expect(new Set(spans.map((s) => s.trace_id)).size).toBe(1);

    expect(attr(retrieval[0]!, "context_autopsy.context.candidates")).toBe(1);
    expect(attr(retrieval[0]!, "context_autopsy.context.retrieval_id")).toBe(
      result.context?.retrievalId,
    );
    expect(attr(assembly[0]!, "context_autopsy.context.included")).toBe(1);
    expect(attr(assembly[0]!, "context_autopsy.context.excluded")).toBe(0);
    expect(attr(assembly[0]!, "context_autopsy.context.snapshot_id")).toBe(
      result.context?.snapshotId,
    );
    expect(attr(assembly[0]!, "context_autopsy.context.assembly_chars")).toBe(
      result.context?.assemblyChars,
    );

    expect(attr(run, "context_autopsy.context.requests_with_context")).toBe(2);
    expect(attr(run, "context_autopsy.context.snapshot_id")).toBe(result.context?.snapshotId);
    expect(attr(run, "context_autopsy.run_id")).toBe("run-ctx-tele");
  });

  it("links the stored request records to the Sentry trace without storing a model span ID", async () => {
    const { result, store, start } = await runWithCanaries();
    const run = spansSince(start).find((s) => op(s) === "context_autopsy.run")!;
    expect(result.traceId).toBe(run.trace_id);
    expect(store.runs[0]?.traceId).toBe(run.trace_id);
    expect(store.requests.every((r) => r.traceId === run.trace_id)).toBe(true);
    expect(Object.keys(store.requests[0] ?? {})).not.toContain("spanId");
  });

  it("sends no memory text, source reference, project name, query, task text, hash or path to Sentry", async () => {
    const { store, start, parent, memory } = await runWithCanaries();
    const payload = itemsSince(start);
    for (const secret of [
      "CANARY",
      "canary-project",
      "canary-item",
      "canary-tag",
      "tag helpers live",
      memory.contentHash,
      store.snapshots[0]!.payloadHash!,
      parent,
      "ca-ws-",
    ]) {
      expect(payload, secret).not.toContain(secret);
    }
    expect(payload).not.toMatch(/[0-9a-f]{64}/); // No SHA-256 digest of any kind leaves the process.
    for (const span of spansSince(start)) {
      for (const key of Object.keys(span.attributes))
        expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key), key).toBe(true);
    }
  });

  it("uses opaque random IDs for correlation", async () => {
    const { result } = await runWithCanaries();
    expect(result.context?.snapshotId).toMatch(/^asm_[0-9a-f-]{36}$/);
    expect(result.context?.retrievalId).toMatch(/^ret_[0-9a-f-]{36}$/);
  });

  it("reports a context failure as a classification only", async () => {
    const start = capture.envelopes.length;
    const result = await runAgentTask({
      task: { instructions: "go", fixtureDir: DEMO_FIXTURE_DIR },
      model: scriptedModel([{ text: "x" }]),
      provider: "mock.provider",
      modelName: "mock-model",
      telemetry,
      context: { provider: staticProvider([], { throws: true }), project: "canary-project" },
    });
    await telemetry.flush();
    expect(result.failureClass).toBe("context_error");
    const payload = itemsSince(start);
    expect(payload).toContain("agent run failed: context_error");
    expect(payload).not.toContain("SECRET-DETAIL");
    expect(payload).not.toContain("canary-project");
  });
});
