import { generateText, stepCountIs, wrapLanguageModel } from "ai";
import type { LanguageModel, ToolSet } from "ai";
import { AgentError, RequestBudgetExceededError, classifyError } from "./errors.js";
import { normalizeUsage, sumUsage } from "./usage.js";
import type { NormalizedUsage } from "./usage.js";

export interface AgentLimits {
  /** Hard cap on provider requests. Enforced at the model boundary, not only by the step loop. */
  readonly maxModelCalls: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
}

export interface ToolCallRecord {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly status: "success" | "error";
}

export interface AgentRunResult {
  readonly text: string;
  readonly finishReason: string;
  /** Provider requests actually issued, counted at the model boundary. */
  readonly modelCalls: number;
  readonly toolCalls: readonly ToolCallRecord[];
  /** Tool outputs as returned by the tools themselves, for independent verification. */
  readonly toolOutputs: readonly { readonly toolName: string; readonly output: unknown }[];
  readonly usage: NormalizedUsage;
  readonly latencyMs: number;
}

export interface AgentRunOptions {
  readonly model: LanguageModel;
  readonly prompt: string;
  readonly system?: string;
  readonly tools: ToolSet;
  readonly limits: AgentLimits;
}

function assertLimits(limits: AgentLimits): void {
  const ok = (n: number): boolean => Number.isSafeInteger(n) && n > 0;
  if (!ok(limits.maxModelCalls) || !ok(limits.maxOutputTokens) || !ok(limits.timeoutMs)) {
    throw new AgentError("configuration", "Agent limits must be positive integers");
  }
}

/**
 * Runs a bounded model and tool loop. Retries are disabled so every provider request is
 * counted, and quota errors are never retried. Failures are thrown as AgentError.
 *
 * Telemetry spans come from the Sentry Vercel AI integration. No manual model or tool spans
 * are created here.
 */
export async function runToolAgent(options: AgentRunOptions): Promise<AgentRunResult> {
  const { limits } = options;
  assertLimits(limits);

  let modelCalls = 0;
  const model = wrapLanguageModel({
    model: options.model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: {
      wrapGenerate: async ({ doGenerate }) => {
        if (modelCalls >= limits.maxModelCalls)
          throw new RequestBudgetExceededError(limits.maxModelCalls);
        modelCalls += 1;
        return doGenerate();
      },
      wrapStream: async ({ doStream }) => {
        if (modelCalls >= limits.maxModelCalls)
          throw new RequestBudgetExceededError(limits.maxModelCalls);
        modelCalls += 1;
        return doStream();
      },
    },
  });

  const started = performance.now();
  try {
    const result = await generateText({
      model,
      prompt: options.prompt,
      ...(options.system !== undefined ? { system: options.system } : {}),
      tools: options.tools,
      stopWhen: stepCountIs(limits.maxModelCalls),
      maxOutputTokens: limits.maxOutputTokens,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(limits.timeoutMs),
      telemetry: { recordInputs: false, recordOutputs: false },
    });

    const toolCalls: ToolCallRecord[] = [];
    const toolOutputs: { toolName: string; output: unknown }[] = [];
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
        }
      }
    }

    return {
      text: result.text,
      finishReason: result.finishReason,
      modelCalls,
      toolCalls,
      toolOutputs,
      usage: sumUsage(result.steps.map((step) => normalizeUsage(step.usage))),
      latencyMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    const failureClass = classifyError(error);
    throw new AgentError(failureClass, `Agent run failed: ${failureClass}`, {
      cause: error,
      modelCalls,
    });
  }
}
