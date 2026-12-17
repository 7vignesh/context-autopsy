import { randomUUID } from "node:crypto";
import { APICallError } from "ai";
import {
  RETRIEVAL_ALGORITHM,
  RETRIEVAL_ALGORITHM_VERSION,
  createRevision,
  rankRevisions,
} from "@context-autopsy/context";
import type {
  AssemblySnapshot,
  ContextItemInput,
  ContextItemRevision,
  ContextProvider,
  ProvenanceStore,
  RequestRecord,
  RequestTransition,
  RetrievalRequest,
  RetrievalResult,
  RunFinish,
  RunRecord,
} from "@context-autopsy/context";
import { MockLanguageModelV3 } from "ai/test";

export interface ScriptedResponse {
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
      const calls =
        response.toolCalls ?? (response.toolCall !== undefined ? [response.toolCall] : undefined);
      response.beforeReturn?.();
      if (calls !== undefined) {
        return {
          content: calls.map((call, i) => ({
            type: "tool-call" as const,
            toolCallId: calls.length === 1 ? `call-${index}` : `call-${index}-${i + 1}`,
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

/** An in-memory stand-in for the SQLite store, so agent tests do not depend on the storage package. */
export class InMemoryProvenanceStore implements ProvenanceStore {
  readonly runs: RunRecord[] = [];
  readonly finishes: RunFinish[] = [];
  readonly retrievals: { runId: string; retrieval: RetrievalResult }[] = [];
  readonly snapshots: AssemblySnapshot[] = [];
  readonly requests: RequestRecord[] = [];
  readonly transitions: RequestTransition[] = [];
  /** Make a method throw, to test that provenance failures stop the run. */
  failOn: "startRun" | "prepareRequest" | "transitionRequest" | "recordSnapshot" | undefined;

  private maybeFail(method: NonNullable<InMemoryProvenanceStore["failOn"]>): void {
    if (this.failOn === method) throw new Error(`injected ${method} failure with SECRET-DETAIL`);
  }
  startRun(run: RunRecord): void {
    this.maybeFail("startRun");
    this.runs.push(run);
  }
  finishRun(finish: RunFinish): void {
    this.finishes.push(finish);
  }
  recordRetrieval(runId: string, retrieval: RetrievalResult): void {
    this.retrievals.push({ runId, retrieval });
  }
  recordSnapshot(snapshot: AssemblySnapshot): void {
    this.maybeFail("recordSnapshot");
    this.snapshots.push(snapshot);
  }
  prepareRequest(request: RequestRecord): void {
    this.maybeFail("prepareRequest");
    this.requests.push(request);
  }
  transitionRequest(transition: RequestTransition): void {
    this.maybeFail("transitionRequest");
    this.transitions.push(transition);
  }
  /** Final status of each request of a run, in request order. */
  statuses(runId: string): { index: number; status: string; attempted: boolean }[] {
    return this.requests
      .filter((r) => r.runId === runId)
      .map((request) => {
        const own = this.transitions.filter((t) => t.requestId === request.requestId);
        return {
          index: request.requestIndex,
          status: own.at(-1)?.status ?? "prepared",
          attempted: own.some((t) => t.status === "attempted"),
        };
      });
  }
}

/** A context provider over a fixed list of revisions. It uses the same ranking as the real one. */
export function staticProvider(
  revisions: readonly ContextItemRevision[],
  options: { throws?: boolean } = {},
): ContextProvider {
  return {
    name: "static-test",
    async retrieve(request: RetrievalRequest): Promise<RetrievalResult> {
      if (options.throws === true) throw new Error("provider exploded with SECRET-DETAIL");
      const pool = revisions.filter((r) => r.project === request.project);
      const ranking = rankRevisions(request.query, pool, request.topK ?? 5);
      return {
        retrievalId: `ret_${randomUUID()}`,
        algorithm: RETRIEVAL_ALGORITHM,
        algorithmVersion: RETRIEVAL_ALGORITHM_VERSION,
        project: request.project,
        projects: [request.project],
        query: request.query,
        topK: request.topK ?? 5,
        retrievedAt: new Date().toISOString(),
        durationMs: 1,
        considered: ranking.considered,
        candidates: ranking.candidates,
        deduplicated: ranking.deduplicated,
      };
    },
  };
}

export function memoryRevision(
  input: Partial<ContextItemInput> & { content: string },
): ContextItemRevision {
  return createRevision({
    sourceType: "documentation",
    sourceRef: "docs/x.md",
    project: "notes-demo",
    ...input,
  });
}
