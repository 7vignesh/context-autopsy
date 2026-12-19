/**
 * Live pilot: runs exactly ONE synthetic scenario against the configured Gemini model.
 *
 *   pnpm lab:pilot --scenario <id> --confirm-live [--db <file>] [--write-scope <path>]...
 *
 * Limits: at most 6 model requests, no retries (quota errors are never retried), no provider or
 * model fallback, no other scenario. A single run is one sample from a stochastic model. It is not
 * a failure rate and says nothing about causes. Use --db to write an isolated experiment database
 * instead of the shared local database.
 *
 * Telemetry is initialized before the agent package (and `ai`) is loaded.
 */
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  initTelemetry,
  loadTelemetryConfig,
  TelemetryConfigError,
} from "@context-autopsy/telemetry";
import type { LlmConfig } from "@context-autopsy/agent";
import { defaultDatabasePath } from "@context-autopsy/storage";
import { pilotPreflightIssues, parsePilotArgs } from "./lab-pilot-preflight.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const scenarioDir = resolve(root, "benchmarks", "scenarios");

function fail(message: string, issues: readonly string[] = []): never {
  console.error(`lab:pilot failed: ${message}`);
  for (const issue of issues) console.error(`  - ${issue}`);
  process.exit(2);
}

if (existsSync(".env")) process.loadEnvFile(".env");

const args = parsePilotArgs(process.argv.slice(2));
const scenarioIds = existsSync(scenarioDir)
  ? readdirSync(scenarioDir)
      .filter((n) => n.endsWith(".json"))
      .map((n) => n.slice(0, -".json".length))
  : [];

let telemetryConfig;
try {
  telemetryConfig = loadTelemetryConfig(process.env);
} catch (error) {
  if (error instanceof TelemetryConfigError) fail("invalid telemetry configuration", error.issues);
  throw error;
}
const telemetry = telemetryConfig.enabled ? initTelemetry(telemetryConfig) : undefined;

const agent = await import("@context-autopsy/agent");
const autopsy = await import("@context-autopsy/autopsy");
const storage = await import("@context-autopsy/storage");

let config: LlmConfig | undefined;
let llmIssues: readonly string[] = [];
try {
  config = agent.loadLlmConfig(process.env);
} catch (error) {
  if (!(error instanceof agent.LlmConfigError)) throw error;
  llmIssues = error.issues;
}

// No model request may be made unless this list is empty.
const issues = pilotPreflightIssues({
  args,
  scenarioIds,
  sentryEnabled: telemetryConfig.enabled,
  llmIssues,
  provider: (process.env["LLM_PROVIDER"]?.trim() || undefined) ?? "google",
});
if (
  issues.length > 0 ||
  telemetry === undefined ||
  config === undefined ||
  args.scenario === undefined
) {
  await telemetry?.shutdown(1000);
  fail("configuration is incomplete; no model request was made", issues);
}

if (args.writeScope.length > 0) {
  const scopeProblems: string[] = [];
  for (const candidate of args.writeScope) {
    try {
      if (agent.validateRelativePath(candidate).length === 0)
        scopeProblems.push(
          `--write-scope ${candidate.slice(0, 60)} must name a file, not the project root`,
        );
    } catch {
      scopeProblems.push(
        `--write-scope ${candidate.slice(0, 60)} is not a valid relative file path`,
      );
    }
  }
  if (scopeProblems.length > 0) {
    await telemetry?.shutdown(1000);
    fail("invalid write scope; no model request was made", scopeProblems);
  }
}

const loaded = autopsy.loadScenarioFile(resolve(scenarioDir, `${args.scenario}.json`), root);
const dbPath = args.db === undefined ? defaultDatabasePath(root) : resolve(args.db);
const resultsDb = storage.Db.open({ path: dbPath });
const maxCalls = Math.min(loaded.scenario.budgets.maxModelCalls, autopsy.MAX_SCENARIO_MODEL_CALLS);

console.log("LIVE PILOT: one scenario, one real model, up to " + maxCalls + " model requests.");
console.log(`Database: ${args.db === undefined ? "default local database" : args.db}`);
console.log(
  `Write scope: ${args.writeScope.length === 0 ? "default (workspace files are writable)" : `${args.writeScope.join(", ")} (operator-defined)`}`,
);
console.log(
  `Scenario: ${loaded.scenario.id} (${loaded.scenario.family}). Model: ${config.provider} / ${config.model}`,
);

const result = await autopsy.runScenario({
  loaded,
  model: agent.createLanguageModel(config),
  provider: config.provider,
  modelName: config.model,
  mode: "live",
  telemetry,
  resultsDb,
  budgetCaps: { maxOutputTokens: config.maxOutputTokens, timeoutMs: config.timeoutMs },
  ...(args.writeScope.length > 0 ? { writeScope: args.writeScope } : {}),
});
const flush = await telemetry.flush();

const { agent: run, verdict } = result;
const unknown = (value: number | undefined): string =>
  value === undefined ? "unknown" : String(value);
const incomplete =
  run.outcomeClass === "incomplete_run" || run.outcomeClass === "infrastructure_error";
console.log("");
console.log("Live pilot summary");
console.log(`  Run ID:             ${run.runId}`);
console.log(`  Trace ID:           ${run.traceId ?? "unavailable"}`);
console.log(`  Model calls:        ${unknown(run.modelCalls)} (cap ${maxCalls})`);
console.log(`  Tool calls:         ${run.toolHistory.length}`);
console.log(`  Input tokens:       ${unknown(run.usage?.inputTokens)}`);
console.log(`  Output tokens:      ${unknown(run.usage?.outputTokens)}`);
console.log(`  Latency:            ${run.latencyMs} ms`);
console.log(
  `  Fault exposure:     ${run.exposure?.furthest ?? "none"} (attempted in a request: ${run.exposure?.attempted ?? false})`,
);
console.log(
  `  Verdict:            ${verdict.result} (${verdict.passed} passed, ${verdict.failed} failed)`,
);
if (verdict.failureCategories.length > 0)
  console.log(`  Failure categories: ${verdict.failureCategories.join(", ")}`);
console.log(
  `  Outcome class:      ${run.outcomeClass}${run.failureClass !== undefined ? ` (${run.failureClass})` : ""}`,
);
if (incomplete)
  console.log(
    "  INCOMPLETE: the run did not reach an independent verdict. This is not a semantic result.",
  );
console.log(`  Telemetry flush:    ${flush.status}`);
console.log("  Sentry dashboard:   PENDING (a successful flush does not prove ingestion)");
console.log("  Note: this is one sample from a stochastic model, not a failure rate.");

resultsDb.close();
await telemetry.shutdown(2000);
process.exit(incomplete ? 1 : 0);
