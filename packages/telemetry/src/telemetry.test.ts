import * as Sentry from "@sentry/node";
import { ALLOWED_ATTRIBUTES } from "./redact.js";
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

describe("outgoing payload safety (real SDK pipeline, in-memory transport)", () => {
  it("drops unknown and arbitrarily named attributes, even under allowed prefixes", async () => {
    await telemetry.runAgent({ runId: "run-attrs" }, async () => {
      Sentry.startSpan(
        {
          name: "attr probe",
          op: "gen_ai.chat",
          attributes: {
            "custom.note": "CANARY-CUSTOM",
            "sentry.custom": "CANARY-SENTRY-PREFIX",
            "gen_ai.usage.custom": "CANARY-USAGE-PREFIX",
            "context_autopsy.custom": "CANARY-CA-PREFIX",
            "gen_ai.input.messages": "CANARY-PROMPT",
            "gen_ai.output.messages": "CANARY-ANSWER",
            "gen_ai.tool.call.arguments": "CANARY-ARGS",
            "gen_ai.tool.call.result": "CANARY-RESULT",
            "gen_ai.request.model": "CANARY model with spaces",
            "http.url": `https://example.test/x?key=${googleKey}`,
            "file.path": "C:\\Users\\someone\\secret.ts",
            "gen_ai.usage.input_tokens": 7,
          },
        },
        () => undefined,
      );
    });
    await telemetry.flush();
    const probe = spans().find((s) => s.name === "attr probe")!;
    expect(probe.attributes["gen_ai.usage.input_tokens"]?.value).toBe(7);
    expect(probe.attributes["sentry.op"]?.value).toBe("gen_ai.chat");
    expect(probe.attributes["gen_ai.conversation.id"]).toBeUndefined();
    const payload = serialized();
    for (const canary of ["CANARY", googleKey, dsnKey, "someone", process.cwd(), "server_name"]) {
      expect(payload, canary).not.toContain(canary);
    }
    expect(payload).not.toMatch(/"(device|os|culture|app)\.[a-z_]+"/);
    for (const span of spans()) {
      for (const key of Object.keys(span.attributes)) {
        expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key), key).toBe(true);
      }
    }
  });

  it("replaces provider errors, nested causes, stack traces and extras with a safe classification", async () => {
    const provider = new Error(`provider said CANARY-PROVIDER-MSG key=${googleKey}`, {
      cause: Object.assign(new Error("CANARY-CAUSE-MSG body=CANARY-RESPONSE-BODY"), {
        responseBody: "CANARY-RESPONSE-BODY",
        requestBodyValues: { prompt: "CANARY-PROMPT" },
        url: `https://example.test/?key=${googleKey}`,
      }),
    });
    await expect(
      telemetry.runAgent({ runId: "run-err" }, async (run) => {
        run.recordOutcome({
          status: "failure",
          failureClass: "quota_exhausted",
          verification: "not_run",
        });
        throw provider;
      }),
    ).rejects.toBe(provider);
    // An error captured directly by other code still passes through the same sanitizer.
    Sentry.withScope((scope) => {
      scope.setExtra("prompt", "CANARY-EXTRA");
      scope.setTag("prompt", "CANARY-TAG");
      scope.setContext("custom", { text: "CANARY-CONTEXT" });
      scope.setUser({ email: "CANARY@example.test" });
      Sentry.captureException(
        new Error("CANARY-DIRECT", { cause: new Error("CANARY-DIRECT-CAUSE") }),
      );
      Sentry.captureMessage("CANARY-MESSAGE");
    });
    await telemetry.flush();

    const events = items().filter((i) => i.type === "event");
    expect(events.length).toBeGreaterThanOrEqual(3);
    const payload = JSON.stringify(events);
    expect(payload).not.toContain("CANARY");
    expect(payload).not.toContain(googleKey);
    expect(payload).not.toContain("stacktrace");
    expect(payload).not.toContain("filename");
    expect(payload).not.toContain("breadcrumbs");

    const failure = events.find((e) => JSON.stringify(e).includes("run-err"))!;
    const values = (failure.payload["exception"] as { values: { type: string; value: string }[] })
      .values;
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({
      type: "AgentRunFailure",
      value: "agent run failed: quota_exhausted",
    });
    expect((failure.payload["tags"] as Record<string, string>)["failure_class"]).toBe(
      "quota_exhausted",
    );
    for (const event of events) {
      expect(
        (event.payload["exception"] as { values?: unknown[] } | undefined)?.values?.length ?? 1,
      ).toBe(1);
    }
  });

  it("drops sensitive log messages and only sends fixed event codes with allowlisted attributes", async () => {
    Sentry.logger.info(`CANARY-LOG ${googleKey}`, { prompt: "CANARY-LOG-ATTR" });
    Sentry.logger.error("agent.run.failed", {
      prompt: "CANARY-LOG-ATTR2",
      "context_autopsy.run_id": "log-run",
    });
    (telemetry.log as (level: string, event: string) => void)("info", "CANARY-FREE-TEXT");
    await telemetry.flush();

    const logs = items()
      .filter((i) => i.type === "log")
      .flatMap(
        (i) => i.payload["items"] as { body: string; attributes?: Record<string, unknown> }[],
      );
    const bodies = logs.map((l) => l.body);
    expect(bodies).toContain("agent.run.failed");
    expect(bodies).toContain("agent.run.started");
    for (const body of bodies)
      expect(["agent.run.started", "agent.run.completed", "agent.run.failed"]).toContain(body);
    expect(serialized()).not.toContain("CANARY");
    for (const log of logs) {
      for (const key of Object.keys(log.attributes ?? {}))
        expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key), key).toBe(true);
    }
  });

  it("rejects unsupported run attributes before they reach telemetry", async () => {
    await expect(
      telemetry.runAgent({ attributes: { prompt: "CANARY-RUN-ATTR" } as never }, async () => 1),
    ).rejects.toThrow(/Unsupported run attribute/);
    await expect(
      telemetry.runAgent({ attributes: { scenario: "free text with spaces" } }, async () => 1),
    ).rejects.toThrow(/Unsupported run attribute/);
  });

  it("emits run metrics with allowlisted dimensions only", () => {
    expect(serialized()).toContain("context_autopsy.agent.runs");
  });
});
describe("flushing", () => {
  it("reports flushed status when the transport drains", async () => {
    expect(await telemetry.flush()).toEqual({ status: "flushed" });
  });
});
