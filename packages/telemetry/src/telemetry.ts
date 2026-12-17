import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/node";
import type { NodeOptions } from "@sentry/node";
import type { TelemetryConfig } from "./config.js";
import { collectSecretValues, createScrubber, type Scrubber } from "./redact.js";

export type FlushStatus = "flushed" | "timeout" | "disabled";

export interface FlushResult {
  readonly status: FlushStatus;
}

export interface RunContext {
  /** Identifier for this execution. Generated when omitted. */
  readonly runId?: string;
  /** Groups multi-turn activity in Sentry Conversations. */
  readonly conversationId?: string;
  /** Short, non-sensitive labels, such as the scenario name. Values are scrubbed. */
  readonly attributes?: Readonly<Record<string, string | number | boolean>>;
}

/**
 * Aggregate result of a run. Any metric left undefined is recorded as unknown, never as zero.
 */
export interface RunOutcome {
  readonly status: "success" | "failure";
  readonly failureClass?: string;
  readonly verification?: "passed" | "failed" | "not_run";
  readonly modelCalls?: number;
  readonly toolCalls?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  /** An estimate from a caller-supplied price table. It is not a billed amount. */
  readonly estimatedCostUsd?: number;
}

export interface RunHandle {
  readonly runId: string;
  readonly conversationId?: string;
  /** Sentry trace ID when telemetry is enabled and the run is sampled. */
  readonly traceId?: string;
  recordOutcome(outcome: RunOutcome): void;
}

export type LogLevel = "info" | "warn" | "error";

export interface Telemetry {
  readonly enabled: boolean;
  readonly config: TelemetryConfig;
  runAgent<T>(context: RunContext, fn: (run: RunHandle) => Promise<T>): Promise<T>;
  log(
    level: LogLevel,
    message: string,
    attributes?: Record<string, string | number | boolean>,
  ): void;
  flush(timeoutMs?: number): Promise<FlushResult>;
  shutdown(timeoutMs?: number): Promise<FlushResult>;
}

export interface InitOptions {
  /** Replaces the network transport. Used by tests to intercept outgoing payloads. */
  readonly transport?: NodeOptions["transport"];
  /** Environment used to find secret values to mask. Defaults to process.env. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_TIMEOUT_MS = 5000;

let instance: Telemetry | undefined;
let closed = false;

export function getTelemetry(): Telemetry | undefined {
  return instance;
}

/**
 * Initializes telemetry exactly once per process. Later calls return the existing instance
 * and ignore their arguments. Call this before loading `ai` or provider modules.
 */
export function initTelemetry(config: TelemetryConfig, options: InitOptions = {}): Telemetry {
  if (instance !== undefined) return instance;
  if (closed) throw new Error("Telemetry was shut down in this process and cannot be restarted.");

  const scrubber = createScrubber(collectSecretValues(options.env ?? process.env));
  if (config.enabled) initSentry(config, scrubber, options);
  instance = createTelemetry(config, scrubber);
  return instance;
}

function initSentry(config: TelemetryConfig, scrubber: Scrubber, options: InitOptions): void {
  const clean = <T>(value: T): T => scrubber.scrubDeep(value);

  Sentry.init({
    ...(config.dsn !== undefined ? { dsn: config.dsn } : {}),
    tracesSampleRate: config.tracesSampleRate,
    environment: config.environment,
    release: config.release,
    includeServerName: false,
    // SDK v11 replaced sendDefaultPii with dataCollection. Turn off every category explicitly.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
    },
    integrations: [Sentry.vercelAIIntegration({ recordInputs: false, recordOutputs: false })],
    // Breadcrumbs can contain console output, which may include prompts or secrets.
    beforeBreadcrumb: () => null,
    beforeSend: (event) => scrubEvent(event, scrubber),
    beforeSendSpan: (span) => {
      const scrubbed = { ...span, name: scrubber.scrubString(span.name) };
      if (span.attributes !== undefined) {
        scrubbed.attributes = scrubber.scrubAttributes(
          span.attributes as Record<string, unknown>,
        ) as typeof span.attributes;
      }
      return scrubbed;
    },
    beforeSendLog: (log) => {
      const scrubbed = { ...log, message: scrubber.scrubString(String(log.message)) };
      if (log.attributes !== undefined) {
        scrubbed.attributes = scrubber.scrubAttributes(log.attributes) as typeof log.attributes;
      }
      return scrubbed;
    },
    beforeSendMetric: (metric) => {
      const scrubbed = { ...metric, name: clean(metric.name) };
      if (metric.attributes !== undefined) {
        scrubbed.attributes = scrubber.scrubAttributes(
          metric.attributes,
        ) as typeof metric.attributes;
      }
      return scrubbed;
    },
    ...(options.transport !== undefined ? { transport: options.transport } : {}),
  });
}

const MAX_EXCEPTION_CHARS = 300;

/** Scrubs an error or transaction event. Exported for tests. */
export function scrubEvent<T extends object>(event: T, scrubber: Scrubber): T {
  const out: Record<string, unknown> = { ...(event as Record<string, unknown>) };
  delete out["request"];
  delete out["user"];
  delete out["server_name"];
  delete out["modules"];

  const exception = out["exception"] as { values?: Array<{ value?: string }> } | undefined;
  if (exception?.values !== undefined) {
    for (const entry of exception.values) {
      if (typeof entry.value === "string" && entry.value.length > MAX_EXCEPTION_CHARS) {
        entry.value = `${entry.value.slice(0, MAX_EXCEPTION_CHARS)}…`;
      }
    }
  }

  const contexts = out["contexts"] as
    Record<string, { data?: Record<string, unknown> }> | undefined;
  if (contexts?.["trace"]?.data !== undefined) {
    contexts["trace"].data = scrubber.scrubAttributes(contexts["trace"].data);
  }
  const spans = out["spans"] as Array<{ data?: Record<string, unknown> }> | undefined;
  if (Array.isArray(spans)) {
    for (const span of spans) {
      if (span.data !== undefined) span.data = scrubber.scrubAttributes(span.data);
    }
  }
  return scrubber.scrubDeep(out) as T;
}

function createTelemetry(config: TelemetryConfig, scrubber: Scrubber): Telemetry {
  const enabled = config.enabled;

  async function runAgent<T>(context: RunContext, fn: (run: RunHandle) => Promise<T>): Promise<T> {
    const runId = context.runId ?? randomUUID();
    if (!ID_PATTERN.test(runId)) throw new Error("runId must match [A-Za-z0-9_-]{1,64}");
    const conversationId = context.conversationId;
    if (conversationId !== undefined && !ID_PATTERN.test(conversationId)) {
      throw new Error("conversationId must match [A-Za-z0-9_-]{1,64}");
    }

    const attributes: Record<string, string | number | boolean> = {
      "context_autopsy.run_id": runId,
    };
    for (const [key, value] of Object.entries(context.attributes ?? {})) {
      attributes[`context_autopsy.${key}`] =
        typeof value === "string" ? scrubber.scrubString(value) : value;
    }

    // Each run gets its own isolation scope so concurrent runs never share IDs.
    return Sentry.withIsolationScope(async (scope) => {
      scope.setTag("run_id", runId);
      if (conversationId !== undefined) {
        attributes["context_autopsy.conversation_id"] = conversationId;
        Sentry.setConversationId(conversationId);
      }
      const startedAt = performance.now();
      return Sentry.startSpan(
        { name: "agent run", op: "context_autopsy.run", attributes },
        async (span) => {
          const traceId = enabled ? span.spanContext().traceId : undefined;
          const handle: RunHandle = {
            runId,
            ...(conversationId !== undefined ? { conversationId } : {}),
            ...(traceId !== undefined ? { traceId } : {}),
            recordOutcome(outcome) {
              span.setAttributes(outcomeAttributes(outcome));
              if (enabled) emitMetrics(outcome, performance.now() - startedAt);
            },
          };
          try {
            return await fn(handle);
          } catch (error) {
            if (enabled) {
              Sentry.captureException(error, { tags: { run_id: runId } });
            }
            throw error;
          }
        },
      );
    });
  }

  return {
    enabled,
    config,
    runAgent,
    log(level, message, attributes = {}) {
      if (!enabled) return;
      Sentry.logger[level](scrubber.scrubString(message), attributes);
    },
    async flush(timeoutMs = DEFAULT_TIMEOUT_MS) {
      if (!enabled) return { status: "disabled" };
      return { status: (await Sentry.flush(timeoutMs)) ? "flushed" : "timeout" };
    },
    async shutdown(timeoutMs = DEFAULT_TIMEOUT_MS) {
      if (!enabled) {
        closed = true;
        instance = undefined;
        return { status: "disabled" };
      }
      const ok = await Sentry.close(timeoutMs);
      closed = true;
      instance = undefined;
      return { status: ok ? "flushed" : "timeout" };
    },
  };
}

/** Builds span attributes. Unknown metrics are omitted and flagged, never written as zero. */
export function outcomeAttributes(outcome: RunOutcome): Record<string, string | number | boolean> {
  const attrs: Record<string, string | number | boolean> = {
    "context_autopsy.outcome": outcome.status,
    "context_autopsy.verification": outcome.verification ?? "not_run",
  };
  if (outcome.failureClass !== undefined)
    attrs["context_autopsy.failure_class"] = outcome.failureClass;
  if (outcome.modelCalls !== undefined) attrs["context_autopsy.model_calls"] = outcome.modelCalls;
  if (outcome.toolCalls !== undefined) attrs["context_autopsy.tool_calls"] = outcome.toolCalls;

  const tokensKnown = outcome.inputTokens !== undefined && outcome.outputTokens !== undefined;
  attrs["context_autopsy.usage.known"] = tokensKnown;
  if (outcome.inputTokens !== undefined)
    attrs["context_autopsy.usage.input_tokens"] = outcome.inputTokens;
  if (outcome.outputTokens !== undefined)
    attrs["context_autopsy.usage.output_tokens"] = outcome.outputTokens;
  if (outcome.totalTokens !== undefined)
    attrs["context_autopsy.usage.total_tokens"] = outcome.totalTokens;

  if (outcome.estimatedCostUsd !== undefined) {
    attrs["context_autopsy.cost.estimated_usd"] = outcome.estimatedCostUsd;
    attrs["context_autopsy.cost.kind"] = "estimated";
  }
  return attrs;
}

function emitMetrics(outcome: RunOutcome, durationMs: number): void {
  const attributes = {
    status: outcome.status,
    verification: outcome.verification ?? "not_run",
  };
  Sentry.metrics.count("context_autopsy.agent.runs", 1, { attributes });
  Sentry.metrics.distribution("context_autopsy.agent.duration", durationMs, {
    unit: "millisecond",
    attributes,
  });
  if (outcome.inputTokens !== undefined) {
    Sentry.metrics.distribution("context_autopsy.agent.input_tokens", outcome.inputTokens, {
      attributes,
    });
  }
  if (outcome.outputTokens !== undefined) {
    Sentry.metrics.distribution("context_autopsy.agent.output_tokens", outcome.outputTokens, {
      attributes,
    });
  }
}
/** Test helper: an in-memory transport that records every envelope instead of sending it. */
export function createCaptureTransport(): {
  readonly transport: NonNullable<NodeOptions["transport"]>;
  readonly envelopes: unknown[];
} {
  const envelopes: unknown[] = [];
  return {
    envelopes,
    transport: () => ({
      send: async (envelope: unknown) => {
        envelopes.push(envelope);
        return {};
      },
      flush: async () => true,
    }),
  };
}
