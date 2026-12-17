/**
 * Live smoke test. Makes at most 3 model requests against the configured provider.
 * Run explicitly with `pnpm smoke:agent`. It is never part of lint, typecheck, test or CI.
 *
 * Telemetry is initialized before the agent package (and therefore `ai`) is loaded.
 */
import { existsSync } from "node:fs";
import {
  initTelemetry,
  loadTelemetryConfig,
  TelemetryConfigError,
} from "@context-autopsy/telemetry";
import type { Telemetry, TelemetryConfig } from "@context-autopsy/telemetry";
import { smokePreflightIssues } from "./smoke-preflight.js";
import type { LlmConfigCheck } from "./smoke-preflight.js";
import type { LlmConfig } from "@context-autopsy/agent";

const ENV_FILE = ".env";

function fail(message: string, issues: readonly string[] = []): never {
  console.error(`smoke:agent failed: ${message}`);
  for (const issue of issues) console.error(`  - ${issue}`);
  process.exit(2);
}

// loadEnvFile never overrides variables that are already set in the environment.
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

let telemetryConfig: TelemetryConfig;
try {
  telemetryConfig = loadTelemetryConfig(process.env);
} catch (error) {
  if (error instanceof TelemetryConfigError) fail("invalid telemetry configuration", error.issues);
  throw error;
}

// With no DSN, telemetry stays uninitialized. The agent package is still loaded so that the
// provider credentials can be validated and every missing item is reported together.
const telemetry: Telemetry | undefined = telemetryConfig.enabled
  ? initTelemetry(telemetryConfig)
  : undefined;

const { LlmConfigError, SMOKE_MAX_MODEL_CALLS, createLanguageModel, loadLlmConfig, runSmoke } =
  await import("@context-autopsy/agent");

let config: LlmConfig | undefined;
let llmCheck: LlmConfigCheck = { ok: true };
try {
  config = loadLlmConfig(process.env);
} catch (error) {
  if (!(error instanceof LlmConfigError)) throw error;
  llmCheck = { ok: false, issues: error.issues };
}

// No model request may be made unless this list is empty.
const issues = smokePreflightIssues(telemetryConfig, llmCheck);
if (issues.length > 0 || telemetry === undefined || config === undefined) {
  await telemetry?.shutdown(1000);
  fail("configuration is incomplete; no model request was made", issues);
}
const unknown = (value: number | undefined): string =>
  value === undefined ? "unknown" : String(value);

console.log(`Running smoke test (budget: at most ${SMOKE_MAX_MODEL_CALLS} model requests)...`);
const summary = await runSmoke({
  model: createLanguageModel(config),
  provider: config.provider,
  modelName: config.model,
  telemetry,
  maxOutputTokens: config.maxOutputTokens,
  timeoutMs: config.timeoutMs,
});
const flush = await telemetry.flush();

console.log("");
console.log("Smoke test summary");
console.log(`  Run ID:             ${summary.runId}`);
console.log(`  Trace ID:           ${summary.traceId ?? "unavailable"}`);
console.log(`  Provider / model:   ${summary.provider} / ${summary.model}`);
console.log(`  Model calls:        ${unknown(summary.modelCalls)}`);
console.log(`  Tool calls:         ${unknown(summary.toolCalls)}`);
console.log(`  Input tokens:       ${unknown(summary.inputTokens)}`);
console.log(`  Output tokens:      ${unknown(summary.outputTokens)}`);
console.log(`  Latency:            ${summary.latencyMs} ms`);
console.log(
  `  Estimated cost:     ${summary.estimatedCostUsd ?? "unknown (no price table configured)"}`,
);
console.log("  Billed cost:        not measured");
const v = summary.verification;
console.log(
  `  Verification:       ${summary.ok ? "PASSED" : "FAILED"}` +
    (v
      ? ` (tool invoked: ${v.toolInvoked}, tool succeeded: ${v.toolSucceeded}, answer matches fixture: ${v.answerMatches})`
      : ""),
);
if (summary.failureClass !== undefined)
  console.log(`  Failure class:      ${summary.failureClass}`);
console.log(`  Telemetry flush:    ${flush.status}`);
console.log(
  "  Sentry dashboard:   PENDING (a successful flush does not prove ingestion; confirm the trace in Sentry)",
);

await telemetry.shutdown(2000);
process.exit(summary.ok ? 0 : 1);
