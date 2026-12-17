import { APICallError } from "ai";
import { MockLanguageModelV3 } from "ai/test";

export interface ScriptedResponse {
  readonly toolCall?: { readonly name: string; readonly input: unknown };
  readonly text?: string;
  /** Omit to report no token usage at all. */
  readonly usage?: { readonly input: number; readonly output: number };
  readonly error?: Error;
}

function usageOf(usage: ScriptedResponse["usage"]) {
  return {
    inputTokens: {
      total: usage?.input,
      noCache: usage?.input,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: usage?.output, text: usage?.output, reasoning: undefined },
  };
}

/** A mock model that replays the given responses in order. It never touches the network. */
export function scriptedModel(responses: readonly ScriptedResponse[], modelId = "mock-model") {
  let index = 0;
  return new MockLanguageModelV3({
    provider: "mock.provider",
    modelId,
    doGenerate: async () => {
      const response = responses[Math.min(index, responses.length - 1)];
      index += 1;
      if (response === undefined) throw new Error("scriptedModel needs at least one response");
      if (response.error !== undefined) throw response.error;
      if (response.toolCall !== undefined) {
        return {
          content: [
            {
              type: "tool-call" as const,
              toolCallId: `call-${index}`,
              toolName: response.toolCall.name,
              input: JSON.stringify(response.toolCall.input),
            },
          ],
          finishReason: { unified: "tool-calls" as const, raw: undefined },
          usage: usageOf(response.usage),
          warnings: [],
        };
      }
      return {
        content: [{ type: "text" as const, text: response.text ?? "" }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: usageOf(response.usage),
        warnings: [],
      };
    },
  });
}

export function quotaError(): APICallError {
  return new APICallError({
    message: "You exceeded your current quota",
    url: "https://example.invalid/v1",
    requestBodyValues: {},
    statusCode: 429,
    responseBody: '{"error":{"status":"RESOURCE_EXHAUSTED"}}',
    isRetryable: true,
  });
}
