import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/node";
import type { NodeOptions } from "@sentry/node";
import type { TelemetryConfig } from "./config.js";
import {
  REDACTED,
  RUN_ATTRIBUTE_KEYS,
  collectSecretValues,
  createScrubber,
  isValidRunAttribute,
  type Scrubber,
} from "./redact.js";

export type FlushStatus = "flushed" | "timeout" | "disabled";

export interface FlushResult {
  readonly status: FlushStatus;
}

export interface RunContext {
  /** Identifier for this execution. Generated when omitted. */
  readonly runId?: string;
  /** Groups multi-turn activity in Sentry Conversations. */
  readonly conversationId?: string;
  /** Short labels. Only these keys are accepted, and values must be plain identifiers. */
  readonly attributes?: Readonly<Partial<Record<(typeof RUN_ATTRIBUTE_KEYS)[number], string>>>;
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
  readonly filesChanged?: number;
  /** Why the run stopped. Must be one of the fixed values accepted by the attribute allowlist. */
  readonly stopReason?:
    | "completed"
    | "model_call_budget"
    | "token_budget"
    | "tool_budget"
    | "output_limit"
    | "other"
    | "error";
  /** True when the final request pushed total tokens past the configured budget. */
  readonly tokenBudgetOvershoot?: boolean;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  /** An estimate from a caller-supplied price table. It is not a billed amount. */
  readonly estimatedCostUsd?: number;
  readonly context?: ContextStats;
  readonly lab?: LabOutcome;
}

/** Counts and opaque IDs describing context handling for one run. No content, names or hashes. */
export interface ContextStats {
  readonly candidates?: number;
  readonly included?: number;
  readonly excluded?: number;
  readonly deduplicated?: number;
  readonly assemblyChars?: number;
  readonly retrievalMs?: number;
  readonly requestsWithContext?: number;
  /** `asm_<uuid>` */
  readonly snapshotId?: string;
  /** `ret_<uuid>` */
  readonly retrievalId?: string;
}

export const RUN_STAGES = ["retrieval", "assembly", "verification"] as const;
export type RunStage = (typeof RUN_STAGES)[number];
const STAGE_NAMES: Record<RunStage, string> = {
  retrieval: "context retrieval",
  assembly: "context assembly",
  verification: "verification",
};

export const LAB_FAMILIES = ["stale", "contradictory", "cross_project", "clean_control"] as const;
export type LabFamily = (typeof LAB_FAMILIES)[number];
export type LabOutcomeClass =
  "verified_pass" | "semantic_failure" | "incomplete_run" | "infrastructure_error";
export type FaultExposure =
  "none" | "not_retrieved" | "retrieved_excluded" | "selected" | "attempted" | "response_received";

/** Identifies a laboratory scenario without naming it. `scenarioId` is the opaque `scn_` ID. */
export interface LabLabels {
  readonly family: LabFamily;
  readonly scenarioId: string;
}

/** Verification and exposure facts for a laboratory run. No expected values, content or paths. */
export interface LabOutcome extends LabLabels {
  readonly outcomeClass: LabOutcomeClass;
  readonly faultExposure: FaultExposure;
  /** True when a tracked faulty revision was in a request whose provider call was started. */
  readonly faultAttempted: boolean;
  readonly verification?: "PASS" | "FAIL" | "INCONCLUSIVE";
  readonly checksPassed?: number;
  readonly checksFailed?: number;
  readonly verificationMs?: number;
  /** Primary semantic failure category, for example `convention_violation`. */
  readonly failureCategory?: string;
  readonly verifierVersion?: string;
}

export interface RunHandle {
  readonly runId: string;
  readonly conversationId?: string;
  /** Sentry trace ID when telemetry is enabled and the run is sampled. */
  readonly traceId?: string;
  recordOutcome(outcome: RunOutcome): void;
  /**
   * Runs a context stage inside its own span under the run span. `describe` maps the result to
   * counts and opaque IDs, which pass through the attribute allowlist like everything else.
   */
  stage<T>(
    stage: RunStage,
    fn: () => Promise<T> | T,
    describe?: (result: T) => Record<string, string | number | boolean>,
  ): Promise<T>;
}

export type LogLevel = "info" | "warn" | "error";

/**
 * Logs carry a fixed event code instead of free text, so a log can never contain prompts,
 * secrets or provider messages. Anything else is dropped before sending.
 */
export const LOG_EVENTS = ["agent.run.started", "agent.run.completed", "agent.run.failed"] as const;
export type LogEvent = (typeof LOG_EVENTS)[number];

export interface Telemetry {
  readonly enabled: boolean;
  readonly config: TelemetryConfig;
  runAgent<T>(context: RunContext, fn: (run: RunHandle) => Promise<T>): Promise<T>;
  log(
    level: LogLevel,
    event: LogEvent,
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

/**
 * Carries only a failure classification. Original provider errors, their messages, causes
 * and stack traces are never handed to Sentry.
 */
class AgentRunFailure extends Error {
  constructor(failureClass: string) {
    super(`agent run failed: ${failureClass}`);
    this.name = "AgentRunFailure";
  }
}

// Integrations that would add URLs, console output, module lists, or local source context.
const EXCLUDED_INTEGRATIONS = new Set([
  "Http",
  "NodeFetch",
  "Console",
  "Modules",
  "ContextLines",
  "LocalVariables",
  "LocalVariablesAsync",
  "VercelAI",
]);

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const FAILURE_CLASS_PATTERN = /^[a-z_]{1,40}$/;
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
  instance = createTelemetry(config);
  return instance;
}

function initSentry(config: TelemetryConfig, scrubber: Scrubber, options: InitOptions): void {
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
    integrations: (defaults) => [
      ...defaults.filter((integration) => !EXCLUDED_INTEGRATIONS.has(integration.name)),
      Sentry.vercelAIIntegration({ recordInputs: false, recordOutputs: false }),
    ],
    // Breadcrumbs can contain console output, which may include prompts or secrets.
    beforeBreadcrumb: () => null,
    beforeSend: (event) => sanitizeEvent(event, scrubber),
    beforeSendSpan: (span) => {
      const sanitized = { ...span, name: scrubber.sanitizeSpanName(span.name) };
      if (span.attributes !== undefined) {
        sanitized.attributes = scrubber.sanitizeAttributes(
          span.attributes as Record<string, unknown>,
        ) as typeof span.attributes;
      }
      return sanitized;
    },
    beforeSendLog: (log) => {
      if (!(LOG_EVENTS as readonly string[]).includes(String(log.message))) return null;
      const sanitized = { ...log };
      sanitized.attributes = scrubber.sanitizeAttributes(log.attributes ?? {}) as NonNullable<
        typeof log.attributes
      >;
      return sanitized;
    },
    beforeSendMetric: (metric) => {
      if (!/^context_autopsy\.[a-z_.]{1,60}$/.test(metric.name)) return null;
      const sanitized = { ...metric };
      sanitized.attributes = scrubber.sanitizeAttributes(metric.attributes ?? {}) as NonNullable<
        typeof metric.attributes
      >;
      return sanitized;
    },
    ...(options.transport !== undefined ? { transport: options.transport } : {}),
  });
}

const SAFE_TYPE = /^[A-Za-z0-9_]{1,60}$/;
const SAFE_MESSAGE = /^agent run failed: [a-z_]{1,40}$/;

/**
 * Rebuilds an error event from scratch with only safe fields. Exception messages, nested
 * causes, stack traces, extra data, breadcrumbs, request and user data are never copied.
 * Exported for tests.
 */
export function sanitizeEvent<T extends object>(event: T, scrubber: Scrubber): T {
  const source = event as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of [
    "event_id",
    "timestamp",
    "platform",
    "level",
    "type",
    "release",
    "environment",
    "sdk",
  ]) {
    if (source[key] !== undefined) out[key] = source[key];
  }

  const tags = (source["tags"] ?? {}) as Record<string, unknown>;
  const safeTags: Record<string, string> = {};
  if (typeof tags["run_id"] === "string" && ID_PATTERN.test(tags["run_id"]))
    safeTags["run_id"] = tags["run_id"];
  if (
    typeof tags["failure_class"] === "string" &&
    FAILURE_CLASS_PATTERN.test(tags["failure_class"])
  ) {
    safeTags["failure_class"] = tags["failure_class"];
  }
  out["tags"] = safeTags;

  const trace = ((source["contexts"] as Record<string, unknown> | undefined)?.["trace"] ??
    {}) as Record<string, unknown>;
  const safeTrace: Record<string, unknown> = {};
  for (const key of ["trace_id", "span_id", "parent_span_id", "op", "status"]) {
    if (typeof trace[key] === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(trace[key]))
      safeTrace[key] = trace[key];
  }
  out["contexts"] = { trace: safeTrace };

  const values = (source["exception"] as { values?: Array<Record<string, unknown>> } | undefined)
    ?.values;
  const last = values?.[values.length - 1]; // The outermost error, not its causes.
  if (last !== undefined) {
    const type =
      typeof last["type"] === "string" && SAFE_TYPE.test(last["type"]) ? last["type"] : "Error";
    const value =
      typeof last["value"] === "string" && SAFE_MESSAGE.test(last["value"])
        ? last["value"]
        : REDACTED;
    const mechanism = last["mechanism"] as { type?: unknown; handled?: unknown } | undefined;
    out["exception"] = {
      values: [
        {
          type,
          value: scrubber.scrubString(value),
          ...(typeof mechanism?.type === "string" && SAFE_TYPE.test(mechanism.type)
            ? { mechanism: { type: mechanism.type, handled: mechanism.handled === true } }
            : {}),
        },
      ],
    };
  }
  if (typeof source["message"] === "string") out["message"] = REDACTED;
  return out as T;
}

function createTelemetry(config: TelemetryConfig): Telemetry {
  const enabled = config.enabled;

  function log(
    level: LogLevel,
    event: LogEvent,
    attributes: Record<string, string | number | boolean> = {},
  ): void {
    if (!enabled || !(LOG_EVENTS as readonly string[]).includes(event)) return;
    Sentry.logger[level](event, attributes);
  }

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
      if (!isValidRunAttribute(key, value)) {
        throw new Error(`Unsupported run attribute "${key.slice(0, 40)}" or invalid value`);
      }
      attributes[`context_autopsy.${key}`] = value as string;
    }

    // Each run gets its own isolation scope so concurrent runs never share IDs.
    return Sentry.withIsolationScope(async (scope) => {
      scope.setTag("run_id", runId);
      if (conversationId !== undefined) {
        attributes["context_autopsy.conversation_id"] = conversationId;
        Sentry.setConversationId(conversationId);
      }
      const startedAt = performance.now();
      let failureClass: string | undefined;
      return Sentry.startSpan(
        { name: "agent run", op: "context_autopsy.run", attributes },
        async (span) => {
          const traceId = enabled ? span.spanContext().traceId : undefined;
          log("info", "agent.run.started", { "context_autopsy.run_id": runId });
          const handle: RunHandle = {
            runId,
            ...(conversationId !== undefined ? { conversationId } : {}),
            ...(traceId !== undefined ? { traceId } : {}),
            stage: (stage, fn, describe) => {
              if (!(RUN_STAGES as readonly string[]).includes(stage)) {
                throw new Error("Unsupported run stage");
              }
              return Sentry.startSpan(
                {
                  name: STAGE_NAMES[stage],
                  op: `context_autopsy.${stage}`,
                  attributes: { "context_autopsy.run_id": runId },
                },
                async (span) => {
                  const result = await fn();
                  if (describe !== undefined) span.setAttributes(describe(result));
                  return result;
                },
              );
            },
            recordOutcome(outcome) {
              if (outcome.failureClass !== undefined) failureClass = outcome.failureClass;
              span.setAttributes(outcomeAttributes(outcome));
              if (!enabled) return;
              emitMetrics(outcome, performance.now() - startedAt);
              log(
                outcome.status === "success" ? "info" : "error",
                outcome.status === "success" ? "agent.run.completed" : "agent.run.failed",
                {
                  "context_autopsy.run_id": runId,
                },
              );
            },
          };
          try {
            return await fn(handle);
          } catch (error) {
            if (enabled) {
              const safeClass =
                failureClass !== undefined && FAILURE_CLASS_PATTERN.test(failureClass)
                  ? failureClass
                  : "unknown";
              // The original error is deliberately not passed to Sentry.
              void error;
              Sentry.captureException(new AgentRunFailure(safeClass), {
                tags: { run_id: runId, failure_class: safeClass },
              });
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
    log,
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
  if (outcome.failureClass !== undefined) {
    attrs["context_autopsy.failure_class"] = FAILURE_CLASS_PATTERN.test(outcome.failureClass)
      ? outcome.failureClass
      : "unknown";
  }
  if (outcome.modelCalls !== undefined) attrs["context_autopsy.model_calls"] = outcome.modelCalls;
  if (outcome.toolCalls !== undefined) attrs["context_autopsy.tool_calls"] = outcome.toolCalls;
  if (outcome.filesChanged !== undefined)
    attrs["context_autopsy.files_changed"] = outcome.filesChanged;
  if (outcome.stopReason !== undefined) attrs["context_autopsy.stop_reason"] = outcome.stopReason;
  if (outcome.tokenBudgetOvershoot !== undefined) {
    attrs["context_autopsy.token_budget_overshoot"] = outcome.tokenBudgetOvershoot;
  }

  const tokensKnown = outcome.inputTokens !== undefined && outcome.outputTokens !== undefined;
  attrs["context_autopsy.usage.known"] = tokensKnown;
  if (outcome.inputTokens !== undefined)
    attrs["context_autopsy.usage.input_tokens"] = outcome.inputTokens;
  if (outcome.outputTokens !== undefined)
    attrs["context_autopsy.usage.output_tokens"] = outcome.outputTokens;
  if (outcome.totalTokens !== undefined)
    attrs["context_autopsy.usage.total_tokens"] = outcome.totalTokens;

  if (outcome.context !== undefined) Object.assign(attrs, contextAttributes(outcome.context));
  if (outcome.lab !== undefined) Object.assign(attrs, labAttributes(outcome.lab));
  if (outcome.estimatedCostUsd !== undefined) {
    attrs["context_autopsy.cost.estimated_usd"] = outcome.estimatedCostUsd;
    attrs["context_autopsy.cost.kind"] = "estimated";
  }
  return attrs;
}

/** Maps context stats to allowlisted attribute names. Unknown values are omitted, never zero. */
export function contextAttributes(stats: ContextStats): Record<string, string | number | boolean> {
  const attrs: Record<string, string | number | boolean> = {};
  const set = (key: string, value: string | number | undefined): void => {
    if (value !== undefined) attrs[`context_autopsy.context.${key}`] = value;
  };
  set("candidates", stats.candidates);
  set("included", stats.included);
  set("excluded", stats.excluded);
  set("deduplicated", stats.deduplicated);
  set("assembly_chars", stats.assemblyChars);
  set("retrieval_ms", stats.retrievalMs === undefined ? undefined : Math.round(stats.retrievalMs));
  set("requests_with_context", stats.requestsWithContext);
  set("snapshot_id", stats.snapshotId);
  set("retrieval_id", stats.retrievalId);
  return attrs;
}

/** Maps laboratory facts to allowlisted attribute names. Unknown values are omitted, never zero. */
export function labAttributes(lab: Partial<LabOutcome>): Record<string, string | number | boolean> {
  const attrs: Record<string, string | number | boolean> = {};
  const set = (key: string, value: string | number | boolean | undefined): void => {
    if (value !== undefined) attrs[`context_autopsy.lab.${key}`] = value;
  };
  set("family", lab.family);
  set("scenario_id", lab.scenarioId);
  set("verification", lab.verification);
  set("checks_passed", lab.checksPassed);
  set("checks_failed", lab.checksFailed);
  set(
    "verification_ms",
    lab.verificationMs === undefined ? undefined : Math.round(lab.verificationMs),
  );
  set("failure_category", lab.failureCategory);
  set("outcome_class", lab.outcomeClass);
  set("fault_exposure", lab.faultExposure);
  set("fault_attempted", lab.faultAttempted);
  set("verifier_version", lab.verifierVersion);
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
