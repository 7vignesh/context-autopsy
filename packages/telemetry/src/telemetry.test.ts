import * as Sentry from "@sentry/node";
import { describe, expect, it } from "vitest";
import {
  createCaptureTransport,
  getTelemetry,
  initTelemetry,
  outcomeAttributes,
} from "./telemetry.js";

const capture = createCaptureTransport();
const googleKey = `AIza${"q".repeat(35)}`;
const dsnKey = "ef56".repeat(8);
const config = {
  enabled: true,
  dsn: `https://${dsnKey}@o0.ingest.sentry.io/1`,
  tracesSampleRate: 1,
  environment: "test-env",
  release: "test-release",
} as const;
const telemetry = initTelemetry(config, {
  transport: capture.transport,
  env: { GOOGLE_GENERATIVE_AI_API_KEY: googleKey },
});

interface Item {
  type: string;
  payload: Record<string, unknown>;
}

function items(): Item[] {
  const out: Item[] = [];
  for (const envelope of capture.envelopes as [
    unknown,
    [{ type: string }, Record<string, unknown>][],
  ][]) {
    for (const [header, payload] of envelope[1]) out.push({ type: header.type, payload });
  }
  return out;
}

type Span = { name: string; attributes: Record<string, { value: unknown }> };
const spans = (): Span[] =>
  items()
    .filter((i) => i.type === "span")
    .flatMap((i) => i.payload["items"] as Span[]);
const find = (runId: string) =>
  spans().find((s) => s.attributes["context_autopsy.run_id"]?.value === runId);
const serialized = () => JSON.stringify(items());

describe("telemetry initialization", () => {
  it("initializes Sentry once with the configured metadata and returns the same instance", () => {
    expect(telemetry.enabled).toBe(true);
    expect(initTelemetry({ ...config, environment: "ignored" })).toBe(telemetry);
    expect(getTelemetry()).toBe(telemetry);
    const client = Sentry.getClient();
    expect(client?.getOptions()).toMatchObject({
      environment: "test-env",
      release: "test-release",
      tracesSampleRate: 1,
      includeServerName: false,
    });
    expect(client?.getOptions().dataCollection).toMatchObject({
      userInfo: false,
      genAI: { inputs: false, outputs: false },
      frameContextLines: 0,
    });
  });
});

describe("run correlation", () => {
  it("attaches run and conversation IDs and returns a trace ID", async () => {
    const traceId = await telemetry.runAgent(
      { runId: "run-a", conversationId: "conv-a" },
      async (run) => {
        run.recordOutcome({
          status: "success",
          verification: "passed",
          modelCalls: 2,
          inputTokens: 3,
          outputTokens: 4,
        });
        return run.traceId;
      },
    );
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    await telemetry.flush();
    const span = find("run-a")!;
    expect(span.attributes["context_autopsy.conversation_id"]?.value).toBe("conv-a");
    expect(span.attributes["context_autopsy.outcome"]?.value).toBe("success");
    expect(span.attributes["context_autopsy.usage.input_tokens"]?.value).toBe(3);
  });

  it("keeps concurrent runs isolated", async () => {
    const seen: Array<string | undefined> = [];
    await Promise.all(
      ["x1", "x2", "x3"].map((id) =>
        telemetry.runAgent({ runId: `run-${id}`, conversationId: `conv-${id}` }, async () => {
          await new Promise((resolve) => setTimeout(resolve, 10 * Math.random()));
          Sentry.startSpan({ name: "child", op: "gen_ai.chat" }, () => undefined);
          seen.push(Sentry.getIsolationScope().getScopeData().tags["run_id"] as string | undefined);
        }),
      ),
    );
    expect(seen.sort()).toEqual(["run-x1", "run-x2", "run-x3"]);
    await telemetry.flush();
    for (const id of ["x1", "x2", "x3"]) {
      const children = spans().filter(
        (s) => s.name === "child" && s.attributes["gen_ai.conversation.id"]?.value === `conv-${id}`,
      );
      expect(children, id).toHaveLength(1);
    }
  });

  it("outside any run, no run ID leaks onto the global scope", () => {
    expect(Sentry.getIsolationScope().getScopeData().tags["run_id"]).toBeUndefined();
  });
});

describe("unknown metrics", () => {
  it("omits unknown usage and flags it, never writing zero", () => {
    const attrs = outcomeAttributes({ status: "failure", failureClass: "timeout" });
    expect(attrs["context_autopsy.usage.known"]).toBe(false);
    expect(attrs).not.toHaveProperty("context_autopsy.usage.input_tokens");
    expect(attrs).not.toHaveProperty("context_autopsy.model_calls");
    expect(attrs).not.toHaveProperty("context_autopsy.cost.estimated_usd");
    expect(attrs["context_autopsy.verification"]).toBe("not_run");
  });

  it("labels cost as an estimate and never sets a billed amount", () => {
    const attrs = outcomeAttributes({ status: "success", estimatedCostUsd: 0.5 });
    expect(attrs["context_autopsy.cost.kind"]).toBe("estimated");
    expect(attrs).not.toHaveProperty("context_autopsy.cost.billed_usd");
  });
});

describe("outgoing payload safety", () => {
  it("drops content attributes, host fingerprints, secrets and paths from spans, logs and errors", async () => {
    await telemetry.runAgent({ runId: "run-priv" }, async () => {
      Sentry.startSpan(
        {
          name: `call with ${googleKey}`,
          attributes: {
            "gen_ai.input.messages": "CANARY-PROMPT",
            "gen_ai.output.messages": "CANARY-ANSWER",
            "gen_ai.tool.call.arguments": "CANARY-ARGS",
            "gen_ai.tool.call.result": "CANARY-RESULT",
            "http.url": `https://example.test/x?key=${googleKey}`,
            "file.path": "C:\\Users\\someone\\secret.ts",
          },
        },
        () => undefined,
      );
      telemetry.log("info", `note ${googleKey}`, {
        detail: `Bearer ${"t".repeat(20)}`,
        "gen_ai.input.messages": "CANARY-LOG",
      });
      Sentry.captureException(
        new Error(`failed with ${googleKey} at ${process.cwd()} ${"CANARY-LONG".repeat(100)}`),
      );
    });
    await telemetry.flush();

    const payload = serialized();
    for (const canary of [
      "CANARY-PROMPT",
      "CANARY-ANSWER",
      "CANARY-ARGS",
      "CANARY-RESULT",
      "CANARY-LOG",
    ]) {
      expect(payload).not.toContain(canary);
    }
    expect(payload).not.toContain(googleKey);
    expect(payload).not.toContain(dsnKey);
    expect(payload).not.toContain("someone");
    expect(payload).not.toContain(process.cwd());
    expect(payload).not.toMatch(/"(device|os|culture|app)\.[a-z_]+"/);
    expect(payload).not.toContain("server_name");
    expect(items().some((i) => i.type === "event")).toBe(true);
    expect(items().some((i) => i.type === "log")).toBe(true);
  });

  it("emits run metrics", () => {
    expect(serialized()).toContain("context_autopsy.agent.runs");
  });
});

describe("flushing", () => {
  it("reports flushed status when the transport drains", async () => {
    expect(await telemetry.flush()).toEqual({ status: "flushed" });
  });
});
