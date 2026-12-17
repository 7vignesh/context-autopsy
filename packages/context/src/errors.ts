export type ContextErrorCode =
  | "invalid_input"
  | "invalid_revision"
  | "hash_mismatch"
  | "no_change"
  | "namespace_not_allowed"
  | "invalid_snapshot";

export class ContextError extends Error {
  constructor(
    readonly code: ContextErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ContextError";
  }
}
