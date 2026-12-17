import type { AssemblySnapshot } from "./assembly.js";
import type { RetrievalResult } from "./retrieval.js";

export interface RunRecord {
  readonly runId: string;
  readonly conversationId: string;
  /** Sentry trace ID when telemetry is enabled. Otherwise undefined. */
  readonly traceId: string | undefined;
  readonly provider: string;
  readonly model: string;
  readonly startedAt: string;
}

export interface RunFinish {
  readonly runId: string;
  readonly finishedAt: string;
  readonly status: "completed" | "failed";
  readonly failureClass: string | undefined;
}

/**
 * The life of one model request, in order:
 *
 * - `prepared`: the request was built and recorded. Nothing has been sent.
 * - `rejected`: a budget stopped it before sending. Never attempted.
 * - `cancelled`: cancelled. It was attempted only if `attemptedAt` is set.
 * - `attempted`: the provider call was started. The outcome is not known yet.
 * - `failed`: the provider call was started and did not return a response.
 * - `completed`: a response was received.
 *
 * "Delivered to the model" means the request reached `attempted` or later. For `failed` requests
 * the provider may or may not have processed the prompt: the record can only say it was sent.
 */
export type RequestStatus =
  "prepared" | "rejected" | "cancelled" | "attempted" | "failed" | "completed";

export interface RequestRecord {
  readonly requestId: string;
  readonly runId: string;
  readonly conversationId: string;
  /** 1-based, in the order requests were prepared. Includes rejected requests. */
  readonly requestIndex: number;
  readonly provider: string;
  readonly model: string;
  readonly traceId: string | undefined;
  readonly preparedAt: string;
  /** Set only when the prompt of this request really contained the assembled context. */
  readonly snapshotId: string | undefined;
  readonly deliveredRevisionIds: readonly string[];
  readonly contextPayloadHash: string | undefined;
}

export interface RequestTransition {
  readonly requestId: string;
  readonly status: Exclude<RequestStatus, "prepared">;
  readonly at: string;
  readonly failureClass?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

/**
 * Persistence for provenance. Methods are synchronous so a record is durable before the next
 * step happens. A failure to record must stop the run: provenance is never silently dropped.
 */
export interface ProvenanceStore {
  startRun(run: RunRecord): void;
  finishRun(finish: RunFinish): void;
  recordRetrieval(runId: string, retrieval: RetrievalResult): void;
  recordSnapshot(snapshot: AssemblySnapshot): void;
  prepareRequest(request: RequestRecord): void;
  transitionRequest(transition: RequestTransition): void;
}
