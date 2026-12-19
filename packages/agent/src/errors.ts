import { APICallError } from "ai";
import type { ToolExecutionRecord } from "./history.js";
import type { NormalizedUsage } from "./usage.js";

export type FailureClass =
  | "quota_exhausted"
  | "rate_limited"
  | "authentication"
  | "invalid_request"
  | "provider_unavailable"
  | "timeout"
  | "request_budget_exceeded"
  | "tool_error"
  | "cancelled"
  | "token_budget_exceeded"
  | "tool_budget_exceeded"
  | "workspace_error"
  | "context_error"
  | "provenance_error"
  | "output_limit"
  | "incomplete"
  | "verification_failed"
  | "configuration"
  | "unknown";

export class RequestBudgetExceededError extends Error {
  constructor(readonly limit: number) {
    super(`Model request budget of ${limit} exceeded`);
    this.name = "RequestBudgetExceededError";
  }
}

/** Wraps any failure of an agent run together with its classification. */
export class AgentError extends Error {
  /** Provider requests issued before the failure, when known. */
  readonly modelCalls: number | undefined;
  /** Tool history recorded before the failure, when the failure happened inside a run. */
  readonly toolHistory: readonly ToolExecutionRecord[] | undefined;
  readonly usage: NormalizedUsage | undefined;
  /** Deliberate pacing wait accumulated before the failure, when known. */
  readonly pacingWaitMs: number | undefined;
  /** Time spent inside provider calls before the failure, when known. */
  readonly modelCallMs: number | undefined;
  constructor(
    readonly failureClass: FailureClass,
    message: string,
    options?: {
      cause?: unknown;
      modelCalls?: number;
      toolHistory?: readonly ToolExecutionRecord[];
      usage?: NormalizedUsage;
      pacingWaitMs?: number;
      modelCallMs?: number;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AgentError";
    this.modelCalls = options?.modelCalls;
    this.toolHistory = options?.toolHistory;
    this.usage = options?.usage;
    this.pacingWaitMs = options?.pacingWaitMs;
    this.modelCallMs = options?.modelCallMs;
  }
}

const QUOTA_PATTERN = /quota|resource[_ ]exhausted|exceeded your current|billing/i;
const TOOL_ERROR_NAMES = new Set([
  "AI_NoSuchToolError",
  "AI_InvalidToolInputError",
  "AI_ToolExecutionError",
  "AI_ToolCallRepairError",
]);

function* causeChain(error: unknown): Generator<unknown> {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    yield current;
    current = current instanceof Error ? current.cause : undefined;
  }
}

/** Maps an error to a failure class. The result never depends on message text except for 429s. */
export function classifyError(error: unknown): FailureClass {
  if (error instanceof AgentError) return error.failureClass;
  for (const candidate of causeChain(error)) {
    if (candidate instanceof RequestBudgetExceededError) return "request_budget_exceeded";
    if (APICallError.isInstance(candidate)) {
      const status = candidate.statusCode;
      if (status === 429) {
        const text = `${candidate.message} ${candidate.responseBody ?? ""}`;
        return QUOTA_PATTERN.test(text) ? "quota_exhausted" : "rate_limited";
      }
      if (status === 401 || status === 403) return "authentication";
      if (status !== undefined && status >= 400 && status < 500) return "invalid_request";
      if (status !== undefined && status >= 500) return "provider_unavailable";
      return "provider_unavailable";
    }
    if (candidate instanceof Error) {
      if (candidate.name === "TimeoutError" || candidate.name === "AbortError") return "timeout";
      if (TOOL_ERROR_NAMES.has(candidate.name)) return "tool_error";
    }
  }
  return "unknown";
}
