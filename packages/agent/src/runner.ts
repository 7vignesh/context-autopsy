import { generateText, stepCountIs, tool, wrapLanguageModel } from "ai";
import type { LanguageModel, Tool, ToolSet } from "ai";
import { AgentError, RequestBudgetExceededError, classifyError } from "./errors.js";
import type { StopReason, ToolExecutionRecord } from "./history.js";
import type { ToolSummary } from "./tools.js";
import { WorkspaceError } from "./workspace/errors.js";
import { normalizeUsage, sumUsage } from "./usage.js";
import type { NormalizedUsage } from "./usage.js";
import type { RequestPacer } from "./pacing.js";

export interface AgentLimits {
  /** Hard cap on provider requests. Enforced at the model boundary, not only by the step loop. */
  readonly maxModelCalls: number;
  readonly maxOutputTokens: number;
  /** Wall-clock limit for the whole run. */
  readonly timeoutMs: number;
  /**
   * Cap on total (input plus output) tokens as reported by the provider. See the overshoot
   * rules in docs/ARCHITECTURE.md. Unset means no token cap.
   */
  readonly maxTotalTokens?: number;
  /** Cap on tool executions. Unset means no cap. */
  readonly maxToolCalls?: number;
}

export interface ToolCallRecord {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly status: "success" | "error";
}

export interface TokenBudgetReport {
  readonly limit: number | undefined;
  /** Sum of provider-reported tokens, or undefined if any request did not report usage. */
  readonly used: number | undefined;
  /** True when the final request pushed the total past the limit. */
  readonly overshoot: boolean;
}

export interface AgentRunResult {
  readonly text: string;
  readonly finishReason: string;
  readonly stopReason: StopReason;
  /** Provider requests actually issued, counted at the model boundary. */
  readonly modelCalls: number;
  /** Deliberate pacing wait before provider requests, when a pacer is configured. */
  readonly pacingWaitMs: number;
  /** Time spent inside provider calls, measured around each call; excludes pacing wait. */
  readonly modelCallMs: number;
  readonly toolCalls: readonly ToolCallRecord[];
  /** Tool outputs as returned by the tools themselves, for independent verification. */
  readonly toolOutputs: readonly { readonly toolName: string; readonly output: unknown }[];
  readonly toolHistory: readonly ToolExecutionRecord[];
  readonly tokens: TokenBudgetReport;
  readonly usage: NormalizedUsage;
  readonly latencyMs: number;
}

/** Retrieved context that is placed in the first user message, as its own text part. */
export interface ContextDelivery {
  /** The exact text that is sent. The request boundary checks for this exact string. */
  readonly text: string;
  readonly snapshotId: string;
  readonly payloadHash: string;
  readonly revisionIds: readonly string[];
}

export interface PreparedRequestInfo {
  readonly requestIndex: number;
  /** Present only when the prompt of this request really contains the context text. */
  readonly delivered: ContextDelivery | undefined;
}

export interface RequestFinish {
  readonly status: "rejected" | "cancelled" | "attempted" | "failed" | "completed";
  readonly failureClass?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

/**
 * Called at the model request boundary: when a request is built, when the provider call starts,
 * and when it ends. Methods must be synchronous and durable. If one throws, no provider call is
 * made for that step, and the run fails with `provenance_error`.
 */
export interface RequestObserver {
  prepared(info: PreparedRequestInfo): string;
  transition(requestId: string, finish: RequestFinish): void;
}

export type Admission =
  | { readonly admit: true }
  | {
      readonly admit: false;
      /** `rejected` requests were refused by a budget. `cancelled` ones by cancellation or timeout. */
      readonly status: "rejected" | "cancelled";
      readonly failureClass: string;
      readonly reason: "request_budget" | "token_budget" | "aborted";
    };

/**
 * Decides whether a prepared request may be sent. The step loop normally stops before a refused
 * request can happen, so this is a second line of defense at the model boundary.
 */
export function admitRequest(state: {
  modelCalls: number;
  maxModelCalls: number;
  tokenBudgetReached: boolean;
  aborted: boolean;
  userCancelled: boolean;
}): Admission {
  if (state.modelCalls >= state.maxModelCalls) {
    return {
      admit: false,
      status: "rejected",
      failureClass: "request_budget_exceeded",
      reason: "request_budget",
    };
  }
  if (state.tokenBudgetReached) {
    return {
      admit: false,
      status: "rejected",
      failureClass: "token_budget_exceeded",
      reason: "token_budget",
    };
  }
  if (state.aborted) {
    return {
      admit: false,
      status: "cancelled",
      failureClass: state.userCancelled ? "cancelled" : "timeout",
      reason: "aborted",
    };
  }
  return { admit: true };
}

/** True when some text part of the request prompt is exactly `expected`. */
export function promptContainsText(prompt: unknown, expected: string): boolean {
  if (!Array.isArray(prompt)) return false;
  for (const message of prompt as { role?: unknown; content?: unknown }[]) {
    if (message.role === "system") continue; // Retrieved context is never accepted in the system role.
    if (typeof message.content === "string") {
      if (message.content === expected) return true;
    } else if (Array.isArray(message.content)) {
      for (const part of message.content as { type?: unknown; text?: unknown }[]) {
        if (part.type === "text" && part.text === expected) return true;
      }
    }
  }
  return false;
}

export interface AgentRunOptions {
  readonly model: LanguageModel;
  readonly prompt: string;
  readonly system?: string;
  readonly tools: ToolSet;
  /** Optional scalar summaries of tool input, recorded in the execution history. */
  readonly summaries?: Readonly<Record<string, (input: never) => ToolSummary>>;
  readonly limits: AgentLimits;
  /** Cooperative cancellation. Aborting fails the run with failure class `cancelled`. */
  readonly signal?: AbortSignal;
  /** Retrieved context to send with the task. It is never placed in the system instructions. */
  readonly context?: ContextDelivery;
  readonly requestObserver?: RequestObserver;
  /**
   * Optional shared pacer applied at the model boundary before each admitted request starts.
   * Omitted by default: no pacing and no change to timeouts or latency.
   */
  readonly pacing?: RequestPacer;
}

function assertLimits(limits: AgentLimits): void {
  const ok = (n: number): boolean => Number.isSafeInteger(n) && n > 0;
  const optional = (n: number | undefined): boolean => n === undefined || ok(n);
  if (
    !ok(limits.maxModelCalls) ||
    !ok(limits.maxOutputTokens) ||
    !ok(limits.timeoutMs) ||
    !optional(limits.maxTotalTokens) ||
    !optional(limits.maxToolCalls)
  ) {
    throw new AgentError("configuration", "Agent limits must be positive integers");
  }
}

/** The model is told only that the call was refused. */
class ToolRejectedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ToolRejectedError";
  }
}

function tokensFromProvider(usage: unknown): { input?: number; output?: number } {
  const pick = (value: unknown): number | undefined => {
    const candidate =
      typeof value === "object" && value !== null ? (value as { total?: unknown }).total : value;
    return typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0
      ? candidate
      : undefined;
  };
  const u = (usage ?? {}) as { inputTokens?: unknown; outputTokens?: unknown };
  const input = pick(u.inputTokens);
  const output = pick(u.outputTokens);
  return { ...(input !== undefined ? { input } : {}), ...(output !== undefined ? { output } : {}) };
}

/**
 * Runs a bounded model and tool loop. Retries are disabled so every provider request is counted,
 * and quota errors are never retried. Failures are thrown as AgentError. Budget exhaustion that
 * leaves the run unfinished is reported through `stopReason`, not thrown.
 *
 * Telemetry spans come from the Sentry Vercel AI integration. No manual model or tool spans
 * are created here.
 */
export async function runToolAgent(options: AgentRunOptions): Promise<AgentRunResult> {
  const { limits } = options;
  assertLimits(limits);

  let modelCalls = 0;
  let pacingWaitMs = 0;
  let modelCallMs = 0;
  let requestCounter = 0;
  let lastRequestId: string | undefined;
  const perCallUsage: NormalizedUsage[] = [];
  // Slots are claimed in the order tool calls start, so indices are stable even when parallel
  // calls finish out of order.
  const slots: (ToolExecutionRecord | undefined)[] = [];
  let nextIndex = 0;
  let toolStarts = 0;
  let toolBudgetHit = false;
  const currentHistory = (): ToolExecutionRecord[] =>
    slots.filter((record): record is ToolExecutionRecord => record !== undefined);

  const timeoutSignal = AbortSignal.timeout(limits.timeoutMs);
  const signal =
    options.signal === undefined ? timeoutSignal : AbortSignal.any([timeoutSignal, options.signal]);

  const knownTokens = (): number | undefined => {
    const total = sumUsage(perCallUsage).totalTokens;
    return perCallUsage.length === 0 ? 0 : total;
  };
  const tokenBudgetReached = (): boolean => {
    const used = knownTokens();
    return (
      limits.maxTotalTokens !== undefined && used !== undefined && used >= limits.maxTotalTokens
    );
  };

  const model = wrapLanguageModel({
    model: options.model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: {
      transformParams: async ({ params }) => {
        const used = knownTokens();
        if (limits.maxTotalTokens === undefined || used === undefined) return params;
        const remaining = Math.max(1, limits.maxTotalTokens - used);
        return {
          ...params,
          maxOutputTokens: Math.min(params.maxOutputTokens ?? remaining, remaining),
        };
      },
      wrapGenerate: async ({ doGenerate, params }) => {
        const observer = options.requestObserver;
        const requestIndex = ++requestCounter;
        const record = (finish: RequestFinish, requestId: string | undefined): void => {
          if (observer === undefined || requestId === undefined) return;
          try {
            observer.transition(requestId, finish);
          } catch (error) {
            throw new AgentError("provenance_error", "Could not record request provenance", {
              cause: error,
            });
          }
        };

        // Provenance is taken from the prompt that is actually about to be sent, not from what
        // was retrieved or assembled earlier.
        let requestId: string | undefined;
        if (observer !== undefined) {
          const delivered =
            options.context !== undefined && promptContainsText(params.prompt, options.context.text)
              ? options.context
              : undefined;
          try {
            requestId = observer.prepared({ requestIndex, delivered });
            // Tools of this step start after this response and before the next request is prepared.
            lastRequestId = requestId;
          } catch (error) {
            throw new AgentError("provenance_error", "Could not record request provenance", {
              cause: error,
            });
          }
        }

        const admission = admitRequest({
          modelCalls,
          maxModelCalls: limits.maxModelCalls,
          tokenBudgetReached: tokenBudgetReached(),
          aborted: signal.aborted,
          userCancelled: options.signal?.aborted === true,
        });
        if (!admission.admit) {
          record({ status: admission.status, failureClass: admission.failureClass }, requestId);
          if (admission.reason === "request_budget")
            throw new RequestBudgetExceededError(limits.maxModelCalls);
          if (admission.reason === "token_budget")
            throw new AgentError("token_budget_exceeded", "Token budget reached");
          throw signal.reason ?? new Error("aborted");
        }
        if (options.pacing !== undefined) {
          try {
            const acquired = await options.pacing.acquire(signal);
            pacingWaitMs += acquired.waitMs;
          } catch (error) {
            const cancelled = options.signal?.aborted === true;
            const timedOut = timeoutSignal.aborted;
            record(
              {
                status: cancelled || timedOut ? "cancelled" : "failed",
                failureClass: cancelled ? "cancelled" : timedOut ? "timeout" : classifyError(error),
              },
              requestId,
            );
            throw signal.reason ?? error;
          }
          if (signal.aborted) {
            const cancelled = options.signal?.aborted === true;
            record(
              { status: "cancelled", failureClass: cancelled ? "cancelled" : "timeout" },
              requestId,
            );
            throw signal.reason ?? new Error("aborted");
          }
        }
        modelCalls += 1;
        record({ status: "attempted" }, requestId);
        let result: Awaited<ReturnType<typeof doGenerate>>;
        const callStarted = performance.now();
        try {
          result = await doGenerate();
          modelCallMs += performance.now() - callStarted;
        } catch (error) {
          modelCallMs += performance.now() - callStarted;
          const cancelled = options.signal?.aborted === true;
          record(
            {
              status: cancelled ? "cancelled" : "failed",
              failureClass: cancelled
                ? "cancelled"
                : timeoutSignal.aborted
                  ? "timeout"
                  : classifyError(error),
            },
            requestId,
          );
          throw error;
        }
        const { input, output } = tokensFromProvider(result.usage);
        perCallUsage.push(
          normalizeUsage({
            ...(input !== undefined ? { inputTokens: input } : {}),
            ...(output !== undefined ? { outputTokens: output } : {}),
          }),
        );
        record(
          {
            status: "completed",
            ...(input !== undefined ? { inputTokens: input } : {}),
            ...(output !== undefined ? { outputTokens: output } : {}),
          },
          requestId,
        );
        return result;
      },
      wrapStream: async ({ doStream }) => {
        if (modelCalls >= limits.maxModelCalls)
          throw new RequestBudgetExceededError(limits.maxModelCalls);
        modelCalls += 1;
        return doStream();
      },
    },
  });

  const tools: ToolSet = {};
  for (const [name, original] of Object.entries(options.tools)) {
    const execute = original.execute;
    if (execute === undefined) continue; // A tool the runtime cannot execute is not exposed.
    const summarize = options.summaries?.[name];
    tools[name] = tool({
      ...original,
      execute: async (input: never, callOptions: never) => {
        const started = performance.now();
        const index = ++nextIndex; // Claimed synchronously at start.
        const toolCallId = (callOptions as { toolCallId?: string }).toolCallId;
        const toolRequestId = lastRequestId;
        let summary: ToolSummary = {};
        try {
          summary = summarize?.(input) ?? {};
        } catch {
          summary = {};
        }
        const record = (status: ToolExecutionRecord["status"], errorCode?: string): void => {
          slots[index - 1] = {
            index,
            toolCallId,
            requestId: toolRequestId,
            toolName: name,
            status,
            errorCode,
            durationMs: Math.round(performance.now() - started),
            summary,
          };
        };
        // No tool starts after cancellation, timeout, or token exhaustion, even if the model
        // asked for it in a response that was already received.
        if (signal.aborted) {
          record("cancelled", "cancelled");
          throw new ToolRejectedError("cancelled", "The run was cancelled");
        }
        if (tokenBudgetReached()) {
          record("rejected", "token_budget");
          throw new ToolRejectedError("token_budget", "Token budget exhausted; no more tool calls");
        }
        if (limits.maxToolCalls !== undefined && toolStarts >= limits.maxToolCalls) {
          toolBudgetHit = true;
          record("rejected", "tool_budget");
          throw new ToolRejectedError(
            "tool_budget",
            "Tool call budget exhausted; finish without more tool calls",
          );
        }
        toolStarts += 1;
        try {
          const output: unknown = await (
            execute as (i: never, o: never) => PromiseLike<unknown> | unknown
          )(input, callOptions);
          record("success");
          return output;
        } catch (error) {
          if (error instanceof WorkspaceError) {
            const status =
              error.code === "cancelled"
                ? "cancelled"
                : error.code === "write_scope_denied"
                  ? "rejected"
                  : "error";
            record(status, error.code);
            throw error;
          }
          record("error", "unexpected");
          // Raw error text could contain host paths or other details. The model gets a fixed message.
          throw new Error("Tool failed unexpectedly", { cause: error });
        }
      },
    } as unknown as Tool) as Tool;
  }

  const started = performance.now();
  try {
    const result = await generateText({
      model,
      ...(options.context === undefined
        ? { prompt: options.prompt }
        : {
            messages: [
              {
                role: "user" as const,
                // Context is a separate text part of a user message, after the system
                // instructions and before the task, and never part of the system role.
                content: [
                  { type: "text" as const, text: options.context.text },
                  { type: "text" as const, text: options.prompt },
                ],
              },
            ],
          }),
      ...(options.system !== undefined ? { system: options.system } : {}),
      tools,
      stopWhen: [
        stepCountIs(limits.maxModelCalls),
        () => tokenBudgetReached(),
        () => toolBudgetHit,
      ],
      maxOutputTokens: limits.maxOutputTokens,
      maxRetries: 0,
      abortSignal: signal,
      telemetry: { recordInputs: false, recordOutputs: false },
    });

    const toolCalls: ToolCallRecord[] = [];
    const toolOutputs: { toolName: string; output: unknown }[] = [];
    const seen = new Set(currentHistory().map((h) => h.toolCallId));
    for (const step of result.steps) {
      for (const part of step.content) {
        if (part.type === "tool-result") {
          toolCalls.push({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            status: "success",
          });
          toolOutputs.push({ toolName: part.toolName, output: part.output });
        } else if (part.type === "tool-error") {
          toolCalls.push({ toolCallId: part.toolCallId, toolName: part.toolName, status: "error" });
          if (!seen.has(part.toolCallId)) {
            // The call never reached our wrapper: unknown tool or arguments that failed validation.
            // Never started, so indexed after every call that did start, in discovery order.
            const index = ++nextIndex;
            slots[index - 1] = {
              index,
              toolCallId: part.toolCallId,
              requestId: undefined,
              toolName: part.toolName,
              status: "rejected",
              errorCode: "invalid_arguments",
              durationMs: 0,
              summary: {},
            };
          }
        }
      }
    }

    const used = knownTokens();
    const overshoot =
      limits.maxTotalTokens !== undefined && used !== undefined && used > limits.maxTotalTokens;
    let stopReason: StopReason = "completed";
    if (result.finishReason === "tool-calls") {
      stopReason = toolBudgetHit
        ? "tool_budget"
        : tokenBudgetReached()
          ? "token_budget"
          : modelCalls >= limits.maxModelCalls
            ? "model_call_budget"
            : "other";
    } else if (result.finishReason === "length") {
      stopReason = "output_limit";
    } else if (result.finishReason !== "stop") {
      stopReason = "other";
    }

    return {
      text: result.text,
      finishReason: result.finishReason,
      stopReason,
      modelCalls,
      pacingWaitMs: Math.round(pacingWaitMs),
      modelCallMs: Math.round(modelCallMs),
      toolCalls,
      toolOutputs,
      toolHistory: currentHistory(),
      tokens: { limit: limits.maxTotalTokens, used, overshoot },
      usage: sumUsage(perCallUsage),
      latencyMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    const failureClass = options.signal?.aborted
      ? "cancelled"
      : timeoutSignal.aborted
        ? "timeout"
        : classifyError(error);
    throw new AgentError(failureClass, `Agent run failed: ${failureClass}`, {
      cause: error,
      modelCalls,
      toolHistory: currentHistory(),
      usage: sumUsage(perCallUsage),
      pacingWaitMs: Math.round(pacingWaitMs),
      modelCallMs: Math.round(modelCallMs),
    });
  }
}
