export type WorkspaceErrorCode =
  | "invalid_path"
  | "not_found"
  | "forbidden_entry"
  | "forbidden_type"
  | "too_large"
  | "limit_exceeded"
  | "already_exists"
  | "not_text"
  | "patch_no_match"
  | "patch_ambiguous"
  | "invalid_request"
  | "workspace_setup"
  | "write_scope_denied"
  | "cancelled";

/**
 * Raised by workspace operations. Messages are safe to return to the model: they never contain
 * absolute paths or file contents.
 */
export class WorkspaceError extends Error {
  constructor(
    readonly code: WorkspaceErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "WorkspaceError";
  }
}
