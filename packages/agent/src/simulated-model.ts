import { APICallError } from "ai";
import { MockLanguageModelV3 } from "ai/test";

/**
 * Scripted model for offline demonstrations and tests. Everything it returns is SIMULATED model
 * behavior written by a person. It says nothing about how a real model behaves.
 */ export interface ScriptedResponse {
  readonly toolCall?: { readonly name: string; readonly input: unknown };
  /** Several tool calls in one model response. Takes precedence over `toolCall`. */
  readonly toolCalls?: readonly { readonly name: string; readonly input: unknown }[];
  /** Runs after the response is produced and before it is returned, for example to abort a signal. */
  readonly beforeReturn?: () => void;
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

type Generated = Awaited<ReturnType<MockLanguageModelV3["doGenerate"]>>;

function generate(response: ScriptedResponse, callNumber: number): Generated {
  if (response.error !== undefined) throw response.error;
  const calls =
    response.toolCalls ?? (response.toolCall !== undefined ? [response.toolCall] : undefined);
  response.beforeReturn?.();
  if (calls !== undefined) {
    return {
      content: calls.map((call, i) => ({
        type: "tool-call" as const,
        toolCallId: calls.length === 1 ? `call-${callNumber}` : `call-${callNumber}-${i + 1}`,
        toolName: call.name,
        input: JSON.stringify(call.input),
      })),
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
      return generate(response, index);
    },
  });
}

/** What a dynamic simulated model can see when it chooses its next response. */
export interface DynamicRequest {
  /** 1-based number of this request within the run. */
  readonly requestNumber: number;
  /** The whole prompt of this request as text, including any delivered context. */
  readonly promptText: string;
}

/**
 * A simulated model whose responses depend on the prompt it receives, for example on the context
 * that was delivered. The function is written by a person. Its behavior is SIMULATED and says
 * nothing about a real model. Use one function call per run: state belongs to the closure.
 */
export function dynamicScriptedModel(
  respond: (request: DynamicRequest) => ScriptedResponse,
  modelId = "mock-model",
) {
  let count = 0;
  return new MockLanguageModelV3({
    provider: "mock.provider",
    modelId,
    doGenerate: async (options) => {
      count += 1;
      return generate(
        respond({ requestNumber: count, promptText: JSON.stringify(options.prompt) }),
        count,
      );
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

/** A simulated 401, to test that a live investigation stops on bad credentials. */
export function authenticationError(): APICallError {
  return new APICallError({
    message: "API key not valid",
    url: "https://example.invalid/v1",
    requestBodyValues: {},
    statusCode: 401,
    responseBody: '{"error":{"status":"UNAUTHENTICATED"}}',
    isRetryable: false,
  });
}

/** A simulated 429 that is a rate limit and not an exhausted quota. */
export function rateLimitError(): APICallError {
  return new APICallError({
    message: "Too many requests, slow down",
    url: "https://example.invalid/v1",
    requestBodyValues: {},
    statusCode: 429,
    responseBody: '{"error":{"status":"TOO_MANY_REQUESTS"}}',
    isRetryable: true,
  });
}

/** A simulated 503, which is a provider failure that does not stop an investigation. */
export function providerUnavailableError(): APICallError {
  return new APICallError({
    message: "The service is temporarily unavailable",
    url: "https://example.invalid/v1",
    requestBodyValues: {},
    statusCode: 503,
    responseBody: '{"error":{"status":"UNAVAILABLE"}}',
    isRetryable: true,
  });
}
