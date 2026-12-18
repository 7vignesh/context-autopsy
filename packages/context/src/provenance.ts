import type { AssemblySnapshot } from "./assembly.js";
import type { GuardExecutionRecord } from "./guard/types.js";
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
 * One tool call of a run, for the execution history. `summary` holds bounded scalar facts such as a
 * validated relative path or a count. It never holds file contents, patch text or raw arguments.
 */
export interface ToolExecutionRow {
  /** 1-based, in the order calls started (not the order they finished). */
  readonly callIndex: number;
  /** The model request whose response asked for this call, when that is known. */
  readonly requestId: string | undefined;
  readonly toolName: string;
  /**
   * `success` and `error` ran. `rejected` never ran (invalid arguments or an exhausted budget).
   * `cancelled` was stopped or refused because the run was cancelled or timed out.
   */
  readonly status: "success" | "error" | "rejected" | "cancelled";
  readonly errorCode: string | undefined;
  readonly durationMs: number;
  readonly summary: Readonly<Record<string, string | number | boolean>>;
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
  /** Stores the tool history of a run. Rows are exactly what happened: nothing is invented. */
  recordToolExecutions(runId: string, rows: readonly ToolExecutionRow[]): void;
  /**
   * Stores what a context guard decided for a run. Absent for stores that predate guards. A run
   * that was not guarded has no record, and none is ever made up for it.
   */
  recordGuardExecution?(record: GuardExecutionRecord): void;
}
