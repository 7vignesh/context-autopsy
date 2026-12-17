import type { ToolSummary } from "./tools.js";

export interface ToolExecutionRecord {
  /** 1-based position in the order calls started. */
  readonly index: number;
  readonly toolCallId: string | undefined;
  readonly toolName: string;
  /** `rejected` means the call never ran: invalid arguments or an exhausted tool budget. */
  readonly status: "success" | "error" | "rejected";
  readonly errorCode: string | undefined;
  readonly durationMs: number;
  /** Scalar description of the arguments (paths, counts). Never file contents. */
  readonly summary: ToolSummary;
}

export type StopReason =
  "completed" | "model_call_budget" | "token_budget" | "tool_budget" | "output_limit" | "other";
