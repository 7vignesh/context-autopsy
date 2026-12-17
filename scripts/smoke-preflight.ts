import type { TelemetryConfig } from "@context-autopsy/telemetry";

export const DSN_REQUIRED_MESSAGE =
  "SENTRY_DSN is required: the live smoke test must be traced, so telemetry cannot be disabled";

export type LlmConfigCheck =
  { readonly ok: true } | { readonly ok: false; readonly issues: readonly string[] };

/**
 * Lists everything that must be fixed before the live smoke test may make a model request.
 * Both the selected provider's credentials and a Sentry DSN are required. An empty result
 * is the only case in which a request may be made. Offline code paths, which use disabled
 * telemetry, never go through this check.
 */
export function smokePreflightIssues(telemetry: TelemetryConfig, llm: LlmConfigCheck): string[] {
  const issues: string[] = [];
  if (!telemetry.enabled) issues.push(DSN_REQUIRED_MESSAGE);
  if (!llm.ok) issues.push(...llm.issues);
  return issues;
}
