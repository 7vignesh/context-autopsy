import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import {
  LlmConfigError,
  RequestPacer,
  checkPacing,
  createLanguageModel,
  loadLlmConfig as loadRealLlmConfig,
} from "@context-autopsy/agent";
import type { AgentExecutionResult, AgentModel, LlmConfig } from "@context-autopsy/agent";
import { Db, SqliteInvestigationStore, defaultDatabasePath } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import type { Verdict } from "@context-autopsy/verifier";
import { effectiveBudgets } from "../lab/budgets.js";
import { previewContext } from "../lab/preview.js";
import { runScenario } from "../lab/runner.js";
import { conductInvestigation } from "../replay/conduct.js";
import { formatReport } from "../replay/format.js";
import { createStoreSink } from "../replay/persist.js";
import { loadHistoricalSource } from "../replay/source.js";
import type { ReplayTarget } from "../replay/source.js";
import { PROVIDER_STOP_CLASSES } from "../replay/report.js";
import type { InvestigationResult } from "../replay/investigation.js";
import {
  CaseStudyError,
  FOSSEL_NEGATIVE_CONTROL_REVISION_ID,
  FOSSEL_SUSPECTED_REVISION_ID,
  fosselConditionsSpec,
  loadFosselCaseStudy,
} from "./fossel.js";
import type { LoadedFosselCaseStudy } from "./fossel.js";

export interface FosselCaseStudyArgs {
  readonly confirmLive: boolean;
  readonly db: string | undefined;
  readonly problems: readonly string[];
}

/** Strict parsing: an unknown flag, a repeated flag or a missing value is an error, never a guess. */
export function parseFosselCaseStudyArgs(argv: readonly string[]): FosselCaseStudyArgs {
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

export function buildFosselLiveCommand(
  db: string | undefined,
  platform: string = process.platform,
): string {
  const path = db ?? ".context-autopsy/p11-fossel/experiment.db";
  const portable = platform === "win32" ? path.replaceAll("\\", "/") : path;
  return `pnpm lab:case-study --db ${portable} --confirm-live`;
}

type Env = Readonly<Record<string, string | undefined>>;

export interface FosselRunContext {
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

function printRunSummary(
  out: (line: string) => void,
  label: string,
  agent: AgentExecutionResult,
  verdict: Verdict,
  maxCalls: number,
): void {
  out("");
  out(`${label} summary`);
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
    `  Verdict:            ${verdict.result} (${verdict.passed} passed, ${verdict.failed} failed)`,
  );
  if (verdict.failureCategories.length > 0)
    out(`  Failure categories: ${verdict.failureCategories.join(", ")}`);
  out(
    `  Outcome class:      ${agent.outcomeClass}${agent.failureClass !== undefined ? ` (${agent.failureClass})` : ""}`,
  );
  if (agent.outcomeClass === "incomplete_run" || agent.outcomeClass === "infrastructure_error")
    out(
      "  INCOMPLETE: the run did not reach an independent verdict. This is not a semantic result.",
    );
}

/**
 * Runs the P11 Fossel case study. The default is a DRY RUN: no credentials are read, no database
 * is opened and no model request is made. A live run requires --confirm-live and a new isolated
 * --db file; it shares one pacer and one 96-request ceiling across the source run and all replays.
 */
export async function runFosselCaseStudy(
  argv: readonly string[],
  ctx: FosselRunContext,
): Promise<number> {
  const { out } = ctx;
  const fail = (message: string, issues: readonly string[] = []): number => {
    ctx.err(`lab:case-study failed: ${message}`);
    for (const issue of issues) ctx.err(`  - ${issue}`);
    return 2;
  };
  const parsed = parseFosselCaseStudyArgs(argv);
  if (parsed.problems.length > 0)
    return fail("invalid command line; nothing was run", parsed.problems);
  const live = parsed.confirmLive;

  let study: LoadedFosselCaseStudy;
  try {
    study = loadFosselCaseStudy(ctx.root);
  } catch (error) {
    if (error instanceof CaseStudyError)
      return fail("the experiment configuration or fixture is not valid", [error.message]);
    throw error;
  }
  const { config, loaded } = study;

  const preview = await previewContext(loaded.scenario);
  const included = preview.snapshot.included.map((entry) => entry.revisionId);
  const previewProblems: string[] = [];
  if (!included.includes(FOSSEL_SUSPECTED_REVISION_ID))
    previewProblems.push("the suspected item is not selected in the baseline context");
  if (!included.includes(FOSSEL_NEGATIVE_CONTROL_REVISION_ID))
    previewProblems.push("the negative-control item is not selected in the baseline context");
  if (preview.faultRank !== loaded.scenario.groundTruth.expectedFaultRank)
    previewProblems.push("the suspected item's retrieval rank differs from the sealed scenario");
  if (previewProblems.length > 0)
    return fail("the sealed fixture and context do not match the frozen plan", previewProblems);

  const plan = config.schedule;
  out(live ? "P11 FOSSEL CASE STUDY: LIVE RUN REQUESTED" : "P11 FOSSEL CASE STUDY: DRY RUN");
  if (!live)
    out(
      "  No model request, no network access, no Sentry event, no credentials read and no database file opened.",
    );
  out("");
  out(
    `Experiment ${config.experimentId}  (Fossel issue #${config.issue}; prepared, not yet executed live)`,
  );
  out(
    `  source revision  ${config.source.repository} @ ${config.source.revision} (${config.source.tag}, ${config.source.license})`,
  );
  out(
    `  verifier         ${config.verifier.version} (${config.verifier.revision}), spec sha256 ${config.verifier.specSha256}`,
  );
  out(`  fixture hash     ${config.fixtureHash}`);
  out(`  scenario         ${config.scenarioId}  ${config.scenarioHash}`);
  out(`  matched control  ${config.controlScenarioId}  ${config.controlScenarioHash}`);
  out(`  baseline items   ${included.join(", ")}`);
  out(`  suspected item   ${FOSSEL_SUSPECTED_REVISION_ID} (rank ${String(preview.faultRank)})`);
  out(`  negative control ${FOSSEL_NEGATIVE_CONTROL_REVISION_ID}`);
  out("");
  out(
    "Conditions (each replay starts from the recorded source snapshot; the source is not a baseline)",
  );
  for (const condition of config.conditions)
    out(
      `  ${condition.id.padEnd(17)} ${condition.type}${condition.revisionId === null ? "" : ` ${condition.revisionId}`}  — ${condition.title}`,
    );
  out("");
  out("Frozen schedule (one source run, then seeded replay order)");
  out(`  #00  source (${config.scenarioId})  run 1 of 1`);
  for (const run of plan)
    out(
      `  #${String(run.index + 1).padStart(2, "0")}  ${run.conditionId}#${run.repetition}  (condition repetition ${run.repetition})`,
    );
  out(
    `  seed ${config.seed}; ${config.repetitions} repetitions per condition; ${plan.length} replays + ${config.sourceRuns} source run = ${plan.length + config.sourceRuns} runs`,
  );
  out("");
  out("Effective budgets of every run (identical for source and replays)");
  out(
    `  model requests ${config.budgets.maxModelCalls} (hard maximum 6), tool calls ${config.budgets.maxToolCalls}, total tokens ${config.budgets.maxTotalTokens}, output tokens ${config.budgets.maxOutputTokens}`,
  );
  out(
    `  base timeout ${config.budgets.baseTimeoutMs} ms + pacing allowance ${config.pacing.allowanceMs} ms = ${config.budgets.timeoutMs} ms wall-clock`,
  );
  out(
    `  model ${config.model.provider} / ${config.model.model}; zero retries; no provider or model fallback`,
  );
  out("");
  out("Request pacing and ceiling");
  out(
    `  pacing opt-in for this experiment only: at most ${config.pacing.maxRequestsPerMinute} requests per ${config.pacing.windowMs} ms (minimum spacing ${config.pacing.minIntervalMs} ms) at the actual model-request boundary`,
  );
  out(
    "  one shared pacer covers the source run and every replay, so the limit holds across the entire experiment",
  );
  out(
    `  source run 1 x ${config.runRequestCap} = ${config.sourceRuns * config.runRequestCap} maximum requests`,
  );
  out(
    `  replays ${plan.length} x ${config.runRequestCap} = ${plan.length * config.runRequestCap} maximum requests (investigation ceiling ${config.investigationRequestCap})`,
  );
  out(
    `  combined ceiling ${config.combinedRequestCap} requests; no retries; a provider failure stops the experiment`,
  );

  if (!live) {
    out("");
    out(
      "This was a dry run. The live command below needs explicit approval; it makes real model requests and sends traces to Sentry:",
    );
    out(`  ${buildFosselLiveCommand(parsed.db)}`);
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
        `LLM_MAX_OUTPUT_TOKENS (${llmConfig.maxOutputTokens}) is below the frozen ${config.budgets.maxOutputTokens}`,
      );
    if (llmConfig.timeoutMs < config.budgets.baseTimeoutMs)
      issues.push(
        `LLM_TIMEOUT_MS (${llmConfig.timeoutMs}) is below the frozen base timeout ${config.budgets.baseTimeoutMs} ms`,
      );
  }
  if (issues.length > 0 || ctx.telemetry === undefined || llmConfig === undefined)
    return fail("configuration is incomplete; no model request was made", issues);

  const caps = {
    maxOutputTokens: Math.min(loaded.scenario.budgets.maxOutputTokens, llmConfig.maxOutputTokens),
    timeoutMs: Math.min(
      loaded.scenario.budgets.timeoutMs,
      llmConfig.timeoutMs + config.pacing.allowanceMs,
    ),
  };
  const budgets = effectiveBudgets(loaded.scenario.budgets, caps);
  if (
    budgets.maxModelCalls !== config.budgets.maxModelCalls ||
    budgets.maxToolCalls !== config.budgets.maxToolCalls ||
    budgets.maxTotalTokens !== config.budgets.maxTotalTokens ||
    budgets.maxOutputTokens !== config.budgets.maxOutputTokens ||
    budgets.timeoutMs !== config.budgets.timeoutMs
  )
    return fail("the effective budgets do not match the frozen experiment configuration", [
      JSON.stringify(budgets),
    ]);
  const target: ReplayTarget = {
    provider: llmConfig.provider,
    modelName: llmConfig.model,
    mode: "live",
    budgets,
  };
  const pacer = new RequestPacer({
    maxRequestsPerMinute: config.pacing.maxRequestsPerMinute,
    windowMs: config.pacing.windowMs,
    ...(ctx.now !== undefined ? { now: ctx.now } : {}),
    ...(ctx.sleep !== undefined ? { sleep: ctx.sleep } : {}),
  });
  const telemetry = ctx.telemetry;
  const create = ctx.createModel ?? createLanguageModel;

  out("");
  out("All checks passed. Making live model requests now, within the ceilings above.");
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = Db.open({ path: dbPath });
  try {
    const source = await runScenario({
      loaded,
      model: create(llmConfig),
      provider: llmConfig.provider,
      modelName: llmConfig.model,
      mode: "live",
      telemetry,
      resultsDb: db,
      budgetCaps: caps,
      pacing: pacer,
      ...(ctx.tempParent !== undefined ? { tempParent: ctx.tempParent } : {}),
    });
    printRunSummary(out, "Source run", source.agent, source.verdict, budgets.maxModelCalls);
    const sourceRequests = source.agent.requests.filter((request) => request.attempted).length;
    if (
      source.agent.failureClass !== undefined &&
      PROVIDER_STOP_CLASSES.has(source.agent.failureClass)
    ) {
      const flush = await telemetry.flush();
      out("");
      out(
        `Stopped after a provider failure (${source.agent.failureClass}). Nothing was retried and no replay was started.`,
      );
      out(`Telemetry flush: ${flush.status}. A successful flush does not prove ingestion.`);
      return 1;
    }
    let historical;
    try {
      historical = loadHistoricalSource({
        resultsDb: db,
        loaded,
        runId: source.agent.runId,
        target,
      });
    } catch (error) {
      const flush = await telemetry.flush();
      out("");
      out(
        `Stopped: the source run cannot be replayed (${error instanceof Error ? error.message : "unknown error"}). No replay was started and nothing was retried.`,
      );
      out(`Telemetry flush: ${flush.status}. A successful flush does not prove ingestion.`);
      return 1;
    }
    out("");
    out(
      `Source delivered items: ${historical.source.items.map((entry) => entry.revisionId).join(", ")}`,
    );
    out(
      historical.source.diagnostic
        ? "DIAGNOSTIC: the source is not a verified semantic failure; the replays are kept diagnostic and never described as a failure."
        : "The source is a verified semantic failure; the source is not counted as a baseline repetition.",
    );

    const store = new SqliteInvestigationStore(db);
    let result: InvestigationResult;
    try {
      result = await conductInvestigation({
        loaded,
        resultsDb: db,
        sourceRunId: source.agent.runId,
        target,
        telemetry,
        createModel: () => create(llmConfig),
        repetitions: config.repetitions,
        seed: config.seed,
        maxTotalRequests: config.investigationRequestCap,
        conditions: fosselConditionsSpec().map((condition) => ({
          id: condition.id,
          spec: condition.spec,
        })),
        referenceTime: historical.source.finishedAt,
        pacing: pacer,
        sink: createStoreSink(store),
        ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
        ...(ctx.tempParent !== undefined ? { tempParent: ctx.tempParent } : {}),
      });
    } catch (error) {
      const flush = await telemetry.flush();
      out("");
      out(
        `The investigation could not be completed: ${error instanceof Error ? error.message : "unknown error"}. Partial records, if any, are kept.`,
      );
      out(`Telemetry flush: ${flush.status}. A successful flush does not prove ingestion.`);
      return 1;
    }
    const flush = await telemetry.flush();
    out("");
    for (const line of formatReport(result.report, result.investigationId)) out(line);
    out("");
    out("Per-run pacing accounting (wall latency includes deliberate pacing wait)");
    out(
      `  source              wall ${source.agent.latencyMs} ms  pacingWait ${source.agent.pacingWaitMs} ms  modelCall ${source.agent.modelCallMs} ms  requests ${sourceRequests}/${budgets.maxModelCalls}`,
    );
    for (const run of result.runs)
      out(
        `  #${String(run.index).padStart(2, "0")} ${`${run.conditionId}#${run.repetition}`.padEnd(20)} status ${run.status.padEnd(10)} wall ${String(run.latencyMs ?? "unknown")} ms  pacingWait ${String(run.pacingWaitMs ?? "unknown")} ms  modelCall ${String(run.modelCallMs ?? "unknown")} ms  requests ${String(run.modelRequests ?? "unknown")}`,
      );
    const replayPacing = result.runs.reduce((total, run) => total + (run.pacingWaitMs ?? 0), 0);
    const replayModelCalls = result.runs.reduce((total, run) => total + (run.modelCallMs ?? 0), 0);
    out(`  replays total       pacingWait ${replayPacing} ms  modelCall ${replayModelCalls} ms`);
    const pacingCheck = checkPacing(pacer.starts, {
      maxRequestsPerMinute: config.pacing.maxRequestsPerMinute,
      windowMs: config.pacing.windowMs,
      minIntervalMs: config.pacing.minIntervalMs,
    });
    out("");
    out("Requests and pacing actuals");
    out(
      `  source requests ${sourceRequests} of ${config.sourceRuns * config.runRequestCap}; replay requests ${result.requestsObserved} observed, ${result.requestsReserved} reserved, ceiling ${config.investigationRequestCap}`,
    );
    out(
      `  combined requests ${sourceRequests + result.requestsCharged} of the experiment ceiling ${config.combinedRequestCap}`,
    );
    out(
      `  pacing: ${pacingCheck.requests} measured starts; largest count in any ${pacingCheck.windowMs} ms window ${pacingCheck.maxInWindow} (limit ${pacingCheck.maxRequestsPerMinute}); minimum spacing ${String(pacingCheck.minSpacingMs)} ms (required ${config.pacing.minIntervalMs} ms); compliant: ${pacingCheck.ok ? "yes" : "NO"}`,
    );
    const storedInvestigation = store.get(result.investigationId);
    out(
      `  trace IDs: source ${source.agent.traceId ?? "unavailable"}; investigation ${storedInvestigation?.traceId ?? "unavailable"}`,
    );
    out(`  telemetry flush: ${flush.status}. A successful flush does not prove ingestion.`);
    out(
      "  Sentry dashboard: PENDING (confirm ingestion manually; never send paths or credentials)",
    );
    out(
      "  Note: one case study, one model, one task. It is not a failure rate and one replay never proves causation.",
    );
    const combined = sourceRequests + result.requestsCharged;
    return result.state === "completed" && pacingCheck.ok && combined <= config.combinedRequestCap
      ? 0
      : 1;
  } finally {
    db.close();
  }
}
