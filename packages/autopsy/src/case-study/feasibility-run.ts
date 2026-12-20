import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import {
  LlmConfigError,
  RequestPacer,
  checkPacing,
  createLanguageModel,
  loadLlmConfig as loadRealLlmConfig,
} from "@context-autopsy/agent";
import type { AgentModel, LlmConfig } from "@context-autopsy/agent";
import { Db, defaultDatabasePath } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import {
  experimentalProtocolBudgets,
  FEASIBILITY_PROTOCOL_ID,
  FEASIBILITY_PROTOCOL_VERSION,
} from "../lab/budgets.js";
import type { Budgets } from "../lab/budgets.js";
import { previewContext } from "../lab/preview.js";
import { runScenario } from "../lab/runner.js";
import type { ScenarioRunResult } from "../lab/runner.js";
import { loadHistoricalSource } from "../replay/source.js";
import type { ReplayTarget } from "../replay/source.js";
import {
  FEASIBILITY_RUN_BUDGETS,
  FeasibilityProtocolError,
  loadFosselFeasibility,
} from "./feasibility.js";
import type { FosselFeasibilityConfig, LoadedFosselFeasibility } from "./feasibility.js";

export const FEASIBILITY_DEFAULT_DB = ".context-autopsy/p11-feasibility/pilot.db";

export interface FeasibilityArgs {
  readonly confirmLive: boolean;
  readonly db: string | undefined;
  readonly problems: readonly string[];
}

/** Strict parsing: an unknown flag, a repeated flag or a missing value is an error, never a guess. */
export function parseFeasibilityArgs(argv: readonly string[]): FeasibilityArgs {
  const problems: string[] = [];
  const seen = new Set<string>();
  let confirmLive = false;
  let db: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--confirm-live") {
      if (seen.has(arg)) problems.push(`${arg} may be given only once`);
      seen.add(arg);
      confirmLive = true;
    } else if (arg === "--db") {
      if (seen.has(arg)) problems.push(`${arg} may be given only once`);
      seen.add(arg);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) problems.push(`${arg} needs a value`);
      else {
        i += 1;
        db = value;
      }
    } else problems.push(`unknown option "${arg.slice(0, 40)}"`);
  }
  return { confirmLive, db, problems };
}

export function buildFeasibilityLiveCommand(
  db: string | undefined,
  platform: string = process.platform,
): string {
  const path = db ?? FEASIBILITY_DEFAULT_DB;
  const portable = platform === "win32" ? path.replaceAll("\\", "/") : path;
  return `pnpm lab:feasibility --db ${portable} --confirm-live`;
}

type Env = Readonly<Record<string, string | undefined>>;

export interface FeasibilityRunContext {
  readonly root: string;
  readonly env: Env;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** Initialized by the entry point only for a live run, before model packages load. */
  readonly telemetry: Telemetry | undefined;
  /** Replaceable so tests can exercise the live path with fakes and no network. */
  readonly loadLlmConfig?: (env: Env) => { config?: LlmConfig; issues: readonly string[] };
  readonly createModel?: (config: LlmConfig) => AgentModel;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly signal?: AbortSignal;
  readonly tempParent?: string;
}

function realLoadLlmConfig(env: Env): { config?: LlmConfig; issues: readonly string[] } {
  try {
    return { config: loadRealLlmConfig(env), issues: [] };
  } catch (error) {
    if (error instanceof LlmConfigError) return { issues: error.issues };
    throw error;
  }
}

function unknown(value: number | undefined): string {
  return value === undefined ? "unknown" : String(value);
}

function protocolBudgets(config: FosselFeasibilityConfig): Budgets {
  return {
    maxModelCalls: config.budgets.maxModelCalls,
    maxToolCalls: config.budgets.maxToolCalls,
    maxTotalTokens: config.budgets.maxTotalTokens,
    maxOutputTokens: config.budgets.maxOutputTokens,
    timeoutMs: config.budgets.timeoutMs,
  };
}

interface ProvenanceCheck {
  readonly eligible: boolean;
  readonly reasons: readonly string[];
  readonly notes: readonly string[];
}

function checkSourceEligibility(options: {
  readonly study: LoadedFosselFeasibility;
  readonly db: Db;
  readonly result: ScenarioRunResult;
  readonly budgets: Budgets;
}): ProvenanceCheck {
  const { study, db, result, budgets } = options;
  const { config } = study;
  const reasons: string[] = [];
  const notes: string[] = [];
  const verdict = result.verdict;
  const conclusive =
    (verdict.result === "PASS" || verdict.result === "FAIL") &&
    verdict.checks.length > 0 &&
    verdict.errored === 0 &&
    verdict.inconclusiveReason === undefined &&
    (result.agent.outcomeClass === "verified_pass" ||
      result.agent.outcomeClass === "semantic_failure");
  if (!conclusive)
    reasons.push(
      `verdict is ${verdict.result} (${verdict.checks.length} checks, outcome ${result.agent.outcomeClass})`,
    );

  const stored = result.stored;
  if (stored === undefined) reasons.push("no laboratory execution was stored");
  else {
    if (stored.scenarioId !== config.scenarioId) reasons.push("stored scenario ID differs");
    if (stored.scenarioHash !== config.scenarioHash) reasons.push("stored scenario hash differs");
    if (stored.fixtureHash !== config.fixtureHash) reasons.push("stored fixture hash differs");
    if (stored.mode !== "live") reasons.push("stored mode is not live");
    if (JSON.stringify(stored.budgets) !== JSON.stringify(budgets))
      reasons.push("stored budgets differ from the protocol budgets");
    if (stored.verdict.result !== verdict.result)
      reasons.push("stored verdict differs from the returned verdict");
    if (stored.verdict.verifierVersion !== config.verifier.version)
      reasons.push("stored verifier version differs from the protocol verifier");
  }

  const target: ReplayTarget = {
    provider: config.model.provider,
    modelName: config.model.model,
    mode: "live",
    budgets,
  };
  try {
    const historical = loadHistoricalSource({
      resultsDb: db,
      loaded: study.loaded.loaded,
      runId: result.agent.runId,
      target,
    });
    const source = historical.source;
    if (!historical.comparability.comparable)
      reasons.push(
        `source is not comparable with the protocol target: ${historical.comparability.differences.join("; ")}`,
      );
    if (source.sourceResult !== verdict.result)
      reasons.push("reconstructed source verdict differs");
    if (source.writeScope !== undefined)
      reasons.push("source unexpectedly has an operator write scope");
    const delivered = source.items.map((item) => item.revisionId).sort();
    const expected = [...config.expectedBaselineRevisionIds].sort();
    if (JSON.stringify(delivered) !== JSON.stringify(expected))
      reasons.push(
        "delivered baseline items differ from the predeclared original baseline context",
      );
    if (result.agent.modelCalls !== undefined && result.agent.modelCalls > budgets.maxModelCalls)
      reasons.push("model calls exceed the protocol request budget");
    notes.push(
      `snapshot ${source.snapshot.snapshotId}, payload hash ${source.snapshot.payloadHash ?? "none"}`,
    );
    notes.push(`delivered items ${delivered.join(", ")}`);
  } catch (error) {
    reasons.push(
      `provenance reconstruction failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
  return { eligible: reasons.length === 0, reasons, notes };
}

function printRunSummary(
  out: (line: string) => void,
  result: ScenarioRunResult,
  maxCalls: number,
): void {
  const { agent, verdict } = result;
  out("");
  out("Pilot run summary");
  out(`  Run ID:             ${agent.runId}`);
  out(`  Trace ID:           ${agent.traceId ?? "unavailable"}`);
  out(`  Model calls:        ${unknown(agent.modelCalls)} (cap ${maxCalls})`);
  out(`  Tool calls:         ${agent.toolHistory.length}`);
  out(`  Input tokens:       ${unknown(agent.usage?.inputTokens)}`);
  out(`  Output tokens:      ${unknown(agent.usage?.outputTokens)}`);
  out(`  Wall latency:       ${agent.latencyMs} ms (includes deliberate pacing wait)`);
  out(`  Pacing wait:        ${agent.pacingWaitMs} ms (deliberate)`);
  out(`  Model call time:    ${agent.modelCallMs} ms (inside provider calls)`);
  out(
    `  Verdict:            ${verdict.result} (${verdict.passed} passed, ${verdict.failed} failed, ${verdict.errored} errored; ${verdict.checks.length} checks)`,
  );
  if (verdict.failureCategories.length > 0)
    out(`  Failure categories: ${verdict.failureCategories.join(", ")}`);
  if (verdict.inconclusiveReason !== undefined)
    out(`  Inconclusive reason: ${verdict.inconclusiveReason}`);
  out(
    `  Outcome class:      ${agent.outcomeClass}${agent.failureClass !== undefined ? ` (${agent.failureClass})` : ""}`,
  );
  out(
    `  Files changed:      ${agent.filesChanged.length === 0 ? "none" : agent.filesChanged.join(", ")}`,
  );
  if (verdict.checks.length > 0) {
    out("  Independent checks:");
    for (const check of verdict.checks)
      out(
        `    ${check.id}: ${check.outcome}${check.category !== undefined ? ` (${check.category})` : ""} — expected: ${check.expected}; observed: ${check.observed}`,
      );
  }
  out("  Tool sequence:");
  if (agent.toolHistory.length === 0) out("    (none)");
  for (const record of agent.toolHistory)
    out(
      `    #${String(record.index).padStart(2, "0")} ${record.toolName} ${record.status}${record.errorCode !== undefined ? ` (${record.errorCode})` : ""} ${record.durationMs} ms summary=${JSON.stringify(record.summary)}`,
    );
  if (agent.outcomeClass === "incomplete_run" || agent.outcomeClass === "infrastructure_error")
    out(
      "  INCOMPLETE: the run did not reach an independent verdict. This is not a semantic result.",
    );
}

/**
 * Runs the versioned single-baseline feasibility pilot. The default is a DRY RUN: no credentials,
 * no database and no model request. A live run requires --confirm-live and a new isolated --db
 * file. It runs exactly one baseline run with at most 12 requests under the p11-feasibility-v1
 * protocol; no controlled investigation or retry is performed.
 */
export async function runFosselFeasibility(
  argv: readonly string[],
  ctx: FeasibilityRunContext,
): Promise<number> {
  const { out } = ctx;
  const fail = (message: string, issues: readonly string[] = []): number => {
    ctx.err(`lab:feasibility failed: ${message}`);
    for (const issue of issues) ctx.err(`  - ${issue}`);
    return 2;
  };
  const parsed = parseFeasibilityArgs(argv);
  if (parsed.problems.length > 0)
    return fail("invalid command line; nothing was run", parsed.problems);
  const live = parsed.confirmLive;

  let study: LoadedFosselFeasibility;
  try {
    study = loadFosselFeasibility(ctx.root);
  } catch (error) {
    if (error instanceof FeasibilityProtocolError)
      return fail("the feasibility protocol configuration is not valid", [error.message]);
    throw error;
  }
  const { config } = study;
  if (
    config.protocol.id !== FEASIBILITY_PROTOCOL_ID ||
    config.protocol.version !== FEASIBILITY_PROTOCOL_VERSION ||
    config.protocol.kind !== "single-baseline-feasibility-pilot" ||
    config.protocol.maxModelRequests !== 12
  )
    return fail("the feasibility protocol version/kind is not the predeclared one");

  const preview = await previewContext(study.loaded.loaded.scenario);
  const included = preview.snapshot.included.map((entry) => entry.revisionId).sort();
  if (JSON.stringify(included) !== JSON.stringify([...config.expectedBaselineRevisionIds].sort()))
    return fail("the baseline context does not match the predeclared original baseline context", [
      `included: ${included.join(", ")}`,
    ]);

  out(
    live
      ? "P11C FOSSEL FEASIBILITY PILOT: LIVE RUN REQUESTED"
      : "P11C FOSSEL FEASIBILITY PILOT: DRY RUN",
  );
  if (!live)
    out(
      "  No model request, no network access, no Sentry event, no credentials read and no database file opened.",
    );
  out("");
  out(`Protocol ${config.protocol.id} / ${config.protocol.version} (${config.protocol.kind})`);
  out(
    `  historical P11/P11B protocol and databases are untouched; historical six-request ceiling remains 6`,
  );
  out(`  experiment       ${config.experimentId}`);
  out(
    `  source revision  ${config.source.repository} @ ${config.source.revision} (${config.source.tag}, ${config.source.license})`,
  );
  out(
    `  verifier         ${config.verifier.version} (${config.verifier.revision}), spec sha256 ${config.verifier.specSha256}`,
  );
  out(`  fixture hash     ${config.fixtureHash}`);
  out(`  scenario         ${config.scenarioId}  ${config.scenarioHash}`);
  out(`  task hash        ${config.taskSha256}`);
  out(`  baseline items   ${included.join(", ")}`);
  out(`  model            ${config.model.provider} / ${config.model.model}`);
  out(
    `  run plan         exactly ONE baseline run of the original baseline context; never run as a controlled investigation or counted as a baseline repetition`,
  );
  out("");
  out("Protocol budgets (experimental-only, not applied to historical scenarios)");
  out(`  model requests   ${config.budgets.maxModelCalls} maximum (historical ceiling stays 6)`);
  out(`  tool calls       ${config.budgets.maxToolCalls} maximum`);
  out(
    `  total tokens     ${config.budgets.maxTotalTokens} maximum (input + provider-reported output)`,
  );
  out(`  output tokens    ${config.budgets.maxOutputTokens} per request`);
  out(
    `  timeout          base ${config.budgets.baseTimeoutMs} ms + pacing allowance ${config.pacing.allowanceMs} ms = ${config.budgets.timeoutMs} ms wall-clock`,
  );
  out(
    `  pacing           at most ${config.pacing.maxRequestsPerMinute} requests per ${config.pacing.windowMs} ms (minimum spacing ${config.pacing.minIntervalMs} ms) at the model-request boundary`,
  );
  out(
    "  controls         zero retries; no provider or model fallback; no billing change; no rerun",
  );
  out(
    "  source policy    eligible as a future investigation source only with a conclusive PASS/FAIL verdict and all provenance checks; never counted as a baseline repetition",
  );
  if (!live) {
    out("");
    out(
      "This was a dry run. The live command makes real model requests and sends a trace to Sentry:",
    );
    out(`  ${buildFeasibilityLiveCommand(parsed.db)}`);
    return 0;
  }

  const dbArg = parsed.db;
  if (dbArg === undefined) return fail("--db <new isolated file> is required for a live run");
  const dbPath = resolve(dbArg);
  if (dbPath === resolve(defaultDatabasePath(ctx.root)))
    return fail("--db must name an isolated experiment database, not the shared local database");
  if (existsSync(dbPath))
    return fail("--db must be a new file: it already exists and will not be overwritten", [
      basename(dbPath),
    ]);

  const loadConfig = ctx.loadLlmConfig ?? realLoadLlmConfig;
  const { config: llmConfig, issues: llmIssues } = loadConfig(ctx.env);
  const issues: string[] = [...llmIssues];
  if (ctx.telemetry?.enabled !== true)
    issues.push("SENTRY_DSN is required: the run must be traced");
  const providerEnv = ctx.env["LLM_PROVIDER"]?.trim();
  if (providerEnv !== undefined && providerEnv !== "" && providerEnv !== config.model.provider)
    issues.push(
      `LLM_PROVIDER must be ${config.model.provider} (got "${providerEnv.slice(0, 20)}"); there is no provider fallback`,
    );
  if (llmConfig !== undefined) {
    if (llmConfig.provider !== config.model.provider)
      issues.push(`the configured provider must be ${config.model.provider}`);
    if (llmConfig.model !== config.model.model)
      issues.push(`the configured model must be ${config.model.model}`);
    if (llmConfig.maxOutputTokens < config.budgets.maxOutputTokens)
      issues.push(
        `LLM_MAX_OUTPUT_TOKENS (${llmConfig.maxOutputTokens}) is below the protocol budget ${config.budgets.maxOutputTokens}; environment caps must not lower it`,
      );
    if (llmConfig.timeoutMs < config.budgets.baseTimeoutMs)
      issues.push(
        `LLM_TIMEOUT_MS (${llmConfig.timeoutMs}) is below the protocol base timeout ${config.budgets.baseTimeoutMs} ms; environment caps must not lower it`,
      );
  }
  if (issues.length > 0 || ctx.telemetry === undefined || llmConfig === undefined)
    return fail("configuration is incomplete; no model request was made", issues);

  const budgets = protocolBudgets(config);
  let validatedBudgets: Budgets;
  try {
    validatedBudgets = experimentalProtocolBudgets({
      protocolId: FEASIBILITY_PROTOCOL_ID,
      protocolVersion: FEASIBILITY_PROTOCOL_VERSION,
      budgets,
    });
  } catch (error) {
    return fail("the protocol budgets were rejected before any request", [
      error instanceof Error ? error.message : "unknown error",
    ]);
  }
  if (
    JSON.stringify(validatedBudgets) !== JSON.stringify(FEASIBILITY_RUN_BUDGETS) ||
    JSON.stringify(budgets) !== JSON.stringify(FEASIBILITY_RUN_BUDGETS)
  )
    return fail("the effective protocol budgets do not match the predeclared feasibility budgets");
  const pacer = new RequestPacer({
    maxRequestsPerMinute: config.pacing.maxRequestsPerMinute,
    windowMs: config.pacing.windowMs,
    ...(ctx.now !== undefined ? { now: ctx.now } : {}),
    ...(ctx.sleep !== undefined ? { sleep: ctx.sleep } : {}),
  });
  const telemetry = ctx.telemetry;
  const create = ctx.createModel ?? createLanguageModel;

  out("");
  out(
    `Environment checks passed: provider=${llmConfig.provider}, model=${llmConfig.model}, maxOutputTokens=${llmConfig.maxOutputTokens} (protocol ${config.budgets.maxOutputTokens}), timeoutMs=${llmConfig.timeoutMs} (protocol base ${config.budgets.baseTimeoutMs}, protocol wall ${config.budgets.timeoutMs}).`,
  );
  out("All checks passed. Making live model requests now, within the protocol limits above.");
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = Db.open({ path: dbPath });
  try {
    const result = await runScenario({
      loaded: study.loaded.loaded,
      model: create(llmConfig),
      provider: llmConfig.provider,
      modelName: llmConfig.model,
      mode: "live",
      telemetry,
      resultsDb: db,
      experimentalProtocolBudget: {
        protocolId: FEASIBILITY_PROTOCOL_ID,
        protocolVersion: FEASIBILITY_PROTOCOL_VERSION,
        budgets: validatedBudgets,
      },
      pacing: pacer,
      ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
      ...(ctx.tempParent !== undefined ? { tempParent: ctx.tempParent } : {}),
    });
    printRunSummary(out, result, budgets.maxModelCalls);
    const requests = result.agent.requests.filter((request) => request.attempted).length;
    const pacingCheck = checkPacing(pacer.starts, {
      maxRequestsPerMinute: config.pacing.maxRequestsPerMinute,
      windowMs: config.pacing.windowMs,
      minIntervalMs: config.pacing.minIntervalMs,
    });
    const eligibility = checkSourceEligibility({ study, db, result, budgets });
    const flush = await telemetry.flush();
    out("");
    out("Requests and pacing actuals");
    out(`  requests used ${requests} of the protocol maximum ${budgets.maxModelCalls}`);
    out(
      `  pacing ${pacingCheck.requests} measured starts; largest count in any ${pacingCheck.windowMs} ms window ${pacingCheck.maxInWindow} (limit ${pacingCheck.maxRequestsPerMinute}); minimum spacing ${String(pacingCheck.minSpacingMs)} ms (required ${config.pacing.minIntervalMs} ms); compliant: ${pacingCheck.ok ? "yes" : "NO"}`,
    );
    out(`  trace ID: ${result.agent.traceId ?? "unavailable"}`);
    out(`  telemetry flush: ${flush.status}. A successful flush does not prove ingestion.`);
    out(
      "  Sentry dashboard: PENDING (confirm ingestion manually; never send paths or credentials)",
    );
    out("");
    out("Source eligibility (future investigation source only; never a baseline repetition)");
    out(`  conclusive independent verdict (PASS or FAIL): ${eligibility.eligible ? "yes" : "no"}`);
    for (const note of eligibility.notes) out(`  provenance note: ${note}`);
    for (const reason of eligibility.reasons) out(`  not eligible: ${reason}`);
    out(
      eligibility.eligible
        ? "  ELIGIBLE as a future investigation source under a separately approved protocol; this pilot is not a baseline repetition."
        : "  NOT eligible as an investigation source. The run and its outcome are preserved; stop.",
    );
    out(
      "  Note: the independent verifier is static and parse-only; PASS is not demonstrated runtime correctness.",
    );
    const ok =
      eligibility.eligible &&
      pacingCheck.ok &&
      requests <= budgets.maxModelCalls &&
      result.agent.modelCalls === requests;
    return ok ? 0 : 1;
  } finally {
    db.close();
  }
}
