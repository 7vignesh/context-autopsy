import type { ToolSummary } from "./tools.js";

export interface ToolExecutionRecord {
  /** 1-based position in the order calls started. */
  readonly index: number;
  readonly toolCallId: string | undefined;
  readonly toolName: string;
  /** The model request whose response asked for this call, when a request observer was used. */
  readonly requestId: string | undefined;
  /**
   * `rejected`: the call never ran (invalid arguments, or a budget was exhausted).
   * `cancelled`: it was refused or stopped because the run was cancelled or timed out.
   */
  readonly status: "success" | "error" | "rejected" | "cancelled";
  readonly errorCode: string | undefined;
  readonly durationMs: number;
  /** Scalar description of the arguments (paths, counts). Never file contents. */
  readonly summary: ToolSummary;
}

export type StopReason =
  "completed" | "model_call_budget" | "token_budget" | "tool_budget" | "output_limit" | "other";
