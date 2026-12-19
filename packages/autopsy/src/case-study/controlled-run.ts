import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  LlmConfigError,
  RequestPacer,
  checkPacing,
  createLanguageModel,
  loadLlmConfig as loadRealLlmConfig,
} from "@context-autopsy/agent";
import type { AgentModel, LlmConfig } from "@context-autopsy/agent";
import {
  CONTROLLED_PROTOCOL_ID,
  CONTROLLED_PROTOCOL_VERSION,
  experimentalProtocolBudgets,
} from "../lab/budgets.js";
import type { Budgets } from "../lab/budgets.js";
import { canonicalJson } from "../lab/scenario.js";
import { Db, defaultDatabasePath, snapshotDatabase } from "@context-autopsy/storage";
import { SqliteInvestigationStore } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import { conductInvestigation } from "../replay/conduct.js";
import { formatReport } from "../replay/format.js";
import { createStoreSink, verifyStoredReport } from "../replay/persist.js";
import { planInvestigation } from "../replay/plan.js";
import { loadHistoricalSource } from "../replay/source.js";
import type { ReplayTarget } from "../replay/source.js";
import { ControlledProtocolError, controlledPolicy, loadFosselControlled } from "./controlled.js";
import type { ControlledSourceConfig, FosselControlledConfig } from "./controlled.js";
import { fosselConditionsSpec } from "./fossel.js";
import type { InvestigationResult } from "../replay/investigation.js";
import type { LoadedFosselControlled } from "./controlled.js";

export interface ControlledArgs {
  readonly confirmLive: boolean;
  readonly db: string | undefined;
  readonly problems: readonly string[];
}

export function parseControlledArgs(argv: readonly string[]): ControlledArgs {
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

export function buildControlledLiveCommand(
  db: string | undefined,
  platform: string = process.platform,
): string {
  const path = db ?? ".context-autopsy/p11-controlled/investigation.db";
  const portable = platform === "win32" ? path.replaceAll("\\", "/") : path;
  return `pnpm lab:controlled --db ${portable} --confirm-live`;
}

type Env = Readonly<Record<string, string | undefined>>;

export interface ControlledRunContext {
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
  /** Test-only source substitution. The CLI never sets this; live uses the frozen config source. */
  readonly sourceOverride?: ControlledSourceConfig;
}

function realLoadLlmConfig(env: Env): { config?: LlmConfig; issues: readonly string[] } {
  try {
    return { config: loadRealLlmConfig(env), issues: [] };
  } catch (error) {
    if (error instanceof LlmConfigError) return { issues: error.issues };
    throw error;
  }
}

function fileSha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function budgetsOf(config: FosselControlledConfig): Budgets {
  return controlledPolicy(config).budgets;
}

interface SourceCheck {
  readonly issues: readonly string[];
  readonly notes: readonly string[];
}

function verifySource(options: {
  readonly study: LoadedFosselControlled;
  readonly source: ControlledSourceConfig;
  readonly root: string;
  readonly strictPath: boolean;
}): SourceCheck {
  const { study, source, root, strictPath } = options;
  const issues: string[] = [];
  const notes: string[] = [];
  const sourcePath = resolve(root, source.database);
  if (!existsSync(sourcePath)) {
    return {
      issues: strictPath ? [`source database does not exist at ${source.database}`] : [],
      notes: [`source database not present locally at ${source.database}`],
    };
  }
  try {
    if (statSync(sourcePath).size === 0) issues.push("source database is empty");
    const wal = `${sourcePath}-wal`;
    const journal = `${sourcePath}-journal`;
    if (
      (existsSync(wal) && statSync(wal).size > 0) ||
      (existsSync(journal) && statSync(journal).size > 0)
    )
      issues.push("source database has an unexpected write-ahead log or journal; refusing");
    const digest = fileSha256(sourcePath);
    if (digest !== source.databaseSha256)
      issues.push(
        `source database SHA-256 ${digest} differs from the predeclared ${source.databaseSha256}`,
      );
    else notes.push(`source database SHA-256 ${digest}`);

    const read = Db.openReadOnly(sourcePath, 8);
    try {
      const target: ReplayTarget = {
        provider: study.config.model.provider,
        modelName: study.config.model.model,
        mode: "live",
        budgets: budgetsOf(study.config),
      };
      const loaded = loadHistoricalSource({
        resultsDb: read,
        loaded: study.base.loaded,
        runId: source.runId,
        target,
      });
      const historical = loaded.source;
      if (!loaded.comparability.comparable)
        issues.push(`source is not comparable: ${loaded.comparability.differences.join("; ")}`);
      if (historical.runId !== source.runId) issues.push("source run ID differs");
      if (historical.sourceResult !== source.verdict)
        issues.push(`source verdict is ${historical.sourceResult}, expected ${source.verdict}`);
      if (historical.diagnostic)
        issues.push("source is diagnostic, not a verified semantic failure");
      if (historical.provider !== study.config.model.provider)
        issues.push("source provider differs");
      if (historical.model !== study.config.model.model) issues.push("source model differs");
      if (historical.mode !== "live") issues.push("source mode is not live");
      if (historical.verifierVersion !== study.config.verifier.version)
        issues.push("source verifier version differs");
      if (historical.writeScope !== undefined) issues.push("source has an operator write scope");
      if (canonicalJson(historical.budgets) !== canonicalJson(budgetsOf(study.config)))
        issues.push("source effective budgets differ from the protocol budgets");
      if (historical.snapshot.snapshotId !== source.snapshotId)
        issues.push("source snapshot ID differs");
      if (historical.snapshot.payloadHash !== source.payloadHash)
        issues.push("source payload hash differs");
      const delivered = historical.items.map((item) => item.revisionId).sort();
      const expected = [...study.config.expectedBaselineRevisionIds].sort();
      if (canonicalJson(delivered) !== canonicalJson(expected))
        issues.push("source delivered items differ from the original baseline context");
      const traceRow = read.get("SELECT trace_id FROM agent_runs WHERE run_id = ?", [source.runId]);
      if (String(traceRow?.["trace_id"] ?? "") !== source.traceId)
        issues.push("source trace ID differs from the predeclared pilot trace");
      notes.push(`source run ${historical.runId}, snapshot ${historical.snapshot.snapshotId}`);
      notes.push(`source verdict ${historical.sourceResult}, delivered ${delivered.join(", ")}`);
      notes.push(`source trace ${source.traceId}, source protocol ${source.protocol}`);
    } finally {
      read.close();
    }
  } catch (error) {
    issues.push(
      `source verification failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
  return { issues, notes };
}

/**
 * Runs the single predeclared controlled investigation from the P11C pilot source. Dry run by
 * default. A live run requires --confirm-live and a new isolated --db file; it snapshots the
 * pilot database first, never modifies it, and runs the frozen 15-run schedule once.
 */
export async function runFosselControlled(
  argv: readonly string[],
  ctx: ControlledRunContext,
): Promise<number> {
  const { out } = ctx;
  const fail = (message: string, issues: readonly string[] = []): number => {
    ctx.err(`lab:controlled failed: ${message}`);
    for (const issue of issues) ctx.err(`  - ${issue}`);
    return 2;
  };
  const parsed = parseControlledArgs(argv);
  if (parsed.problems.length > 0)
    return fail("invalid command line; nothing was run", parsed.problems);
  const live = parsed.confirmLive;

  let study: LoadedFosselControlled;
  try {
    study = loadFosselControlled(ctx.root);
  } catch (error) {
    if (error instanceof ControlledProtocolError)
      return fail("the controlled investigation protocol is not valid", [error.message]);
    throw error;
  }
  const { config } = study;
  const source = ctx.sourceOverride ?? config.source;
  const sourcePath = resolve(ctx.root, source.database);

  let plan;
  try {
    plan = planInvestigation({
      conditions: fosselConditionsSpec().map((condition) => ({
        id: condition.id,
        spec: condition.spec,
      })),
      repetitions: config.repetitions,
      seed: config.seed,
      perRunRequestCap: config.protocol.maxRequestsPerRun,
      maxTotalRequests: config.investigationRequestCap,
      experimentalProtocolBudget: controlledPolicy(config),
    });
  } catch (error) {
    return fail("the frozen investigation plan is invalid", [
      error instanceof Error ? error.message : "unknown error",
    ]);
  }
  if (
    canonicalJson(plan.schedule) !== canonicalJson(config.schedule) ||
    plan.plannedRuns !== 15 ||
    plan.maxPossibleRequests !== config.investigationRequestCap
  )
    return fail("the frozen schedule does not match the predeclared protocol");

  const shownSource =
    live || existsSync(sourcePath)
      ? verifySource({ study, source, root: ctx.root, strictPath: live })
      : { issues: [], notes: [`source database not present locally at ${source.database}`] };
  if (shownSource.issues.length > 0)
    return fail("the P11C pilot source failed verification", shownSource.issues);

  out(
    live
      ? "P11D FOSSEL CONTROLLED INVESTIGATION: LIVE RUN REQUESTED"
      : "P11D FOSSEL CONTROLLED INVESTIGATION: DRY RUN",
  );
  if (!live)
    out(
      "  No model request, no network access, no Sentry event, no credentials read and no new database created.",
    );
  out("");
  out(`Protocol ${config.protocol.id} / ${config.protocol.version} (${config.protocol.kind})`);
  out(`  experiment       ${config.experimentId}`);
  out(`  source database  ${source.database} (SHA-256 ${source.databaseSha256})`);
  out(`  source run       ${source.runId} (${source.verdict}; ${source.protocol})`);
  out(`  source trace     ${source.traceId}`);
  out(`  source snapshot  ${source.snapshotId} (payload ${source.payloadHash})`);
  for (const note of shownSource.notes) out(`  source check     ${note}`);
  out(
    `  verifier         ${config.verifier.version} (${config.verifier.revision}), spec sha256 ${config.verifier.specSha256}`,
  );
  out(`  fixture hash     ${config.fixtureHash}`);
  out(`  scenario         ${config.scenarioId}  ${config.scenarioHash}`);
  out(`  task hash        ${config.taskSha256}`);
  out(`  model            ${config.model.provider} / ${config.model.model}`);
  out("");
  out(
    "Conditions and frozen balanced schedule (15 fresh runs; source is never a baseline repetition)",
  );
  for (const condition of config.conditions)
    out(
      `  ${condition.id.padEnd(17)} ${condition.type}${condition.revisionId === null ? "" : ` ${condition.revisionId}`}`,
    );
  for (const run of plan.schedule)
    out(`  #${String(run.index).padStart(2, "0")}  ${run.conditionId}#${run.repetition}`);
  out(
    `  seed ${config.seed}; ${config.repetitions} repetitions per condition; ${plan.plannedRuns} runs; source run excluded from baseline`,
  );
  out("");
  out("Matched execution settings for every replay run");
  out(
    `  model requests ${config.budgets.maxModelCalls} per run; tool calls ${config.budgets.maxToolCalls}; total tokens ${config.budgets.maxTotalTokens}; output tokens ${config.budgets.maxOutputTokens}`,
  );
  out(
    `  timeout base ${config.budgets.baseTimeoutMs} ms + pacing allowance ${config.pacing.allowanceMs} ms = ${config.budgets.timeoutMs} ms wall-clock; no operator write scope`,
  );
  out(
    `  pacing at most ${config.pacing.maxRequestsPerMinute} requests per ${config.pacing.windowMs} ms (minimum spacing ${config.pacing.minIntervalMs} ms) at the model-request boundary, one shared pacer across the whole investigation`,
  );
  out(
    `  combined ceiling ${config.investigationRequestCap} requests (${plan.fundedRuns} runs x ${plan.perRunRequestCap}); zero retries; no fallback; provider failure stops`,
  );
  if (!live) {
    out("");
    out(
      "This was a dry run. The live command makes real model requests and sends traces to Sentry:",
    );
    out(`  ${buildControlledLiveCommand(parsed.db)}`);
    return 0;
  }

  const dbArg = parsed.db;
  if (dbArg === undefined) return fail("--db <new isolated investigation file> is required");
  const dbPath = resolve(dbArg);
  if (dbPath === resolve(defaultDatabasePath(ctx.root)))
    return fail("--db must name an isolated investigation database, not the shared local database");
  if (dbPath === sourcePath)
    return fail("--db must be a new investigation database, not the source database");
  if (existsSync(dbPath))
    return fail("--db must be a new file: it already exists and will not be overwritten", [
      basename(dbPath),
    ]);

  const loadConfig = ctx.loadLlmConfig ?? realLoadLlmConfig;
  const { config: llmConfig, issues: llmIssues } = loadConfig(ctx.env);
  const issues: string[] = [...llmIssues];
  if (ctx.telemetry?.enabled !== true)
    issues.push("SENTRY_DSN is required: the investigation must be traced");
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

  const budgets = budgetsOf(config);
  try {
    const validated = experimentalProtocolBudgets({
      protocolId: CONTROLLED_PROTOCOL_ID,
      protocolVersion: CONTROLLED_PROTOCOL_VERSION,
      budgets,
    });
    if (canonicalJson(validated) !== canonicalJson(budgets))
      return fail("the validated protocol budgets do not match the controlled budgets");
  } catch (error) {
    return fail("the protocol budgets were rejected before any request", [
      error instanceof Error ? error.message : "unknown error",
    ]);
  }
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
  out(
    `Environment checks passed: provider=${llmConfig.provider}, model=${llmConfig.model}, maxOutputTokens=${llmConfig.maxOutputTokens} (protocol ${config.budgets.maxOutputTokens}), timeoutMs=${llmConfig.timeoutMs} (protocol base ${config.budgets.baseTimeoutMs}, protocol wall ${config.budgets.timeoutMs}).`,
  );
  out(
    "Source fidelity and matched settings checks passed. Snapshotting the pilot source to the new investigation database.",
  );
  try {
    snapshotDatabase(sourcePath, dbPath);
  } catch (error) {
    return fail("could not snapshot the pilot source into the new investigation database", [
      error instanceof Error ? error.message : "unknown error",
    ]);
  }
  const db = Db.open({ path: dbPath });
  try {
    // Verify the migrated snapshot still holds the source exactly before any live request.
    try {
      const check = loadHistoricalSource({
        resultsDb: db,
        loaded: study.base.loaded,
        runId: source.runId,
        target,
      });
      if (
        !check.comparability.comparable ||
        check.source.snapshot.payloadHash !== source.payloadHash ||
        check.source.sourceResult !== source.verdict
      )
        throw new Error("snapshot fidelity check failed");
    } catch (error) {
      return fail("the investigation database snapshot failed source fidelity before any request", [
        error instanceof Error ? error.message : "unknown error",
      ]);
    }
    const store = new SqliteInvestigationStore(db);
    out("All checks passed. Making live model requests now, within the ceilings above.");
    let result: InvestigationResult;
    try {
      result = await conductInvestigation({
        loaded: study.base.loaded,
        resultsDb: db,
        sourceRunId: source.runId,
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
        pacing: pacer,
        experimentalProtocolBudget: controlledPolicy(config),
        sink: createStoreSink(store, {
          protocol: { id: CONTROLLED_PROTOCOL_ID, version: CONTROLLED_PROTOCOL_VERSION },
        }),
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
    out("Per-run accounting (wall includes deliberate pacing wait)");
    for (const run of result.runs)
      out(
        `  #${String(run.index).padStart(2, "0")} ${`${run.conditionId}#${run.repetition}`.padEnd(20)} status ${String(run.status).padEnd(10)} verdict ${run.verdict ?? "INCONCLUSIVE"} outcome ${run.outcomeClass ?? "unknown"} requests ${String(run.modelRequests ?? "unknown")} tokens ${String(run.inputTokens ?? "unknown")}/${String(run.outputTokens ?? "unknown")} wall ${String(run.latencyMs ?? "unknown")} ms pacingWait ${String(run.pacingWaitMs ?? "unknown")} ms modelCall ${String(run.modelCallMs ?? "unknown")} ms${run.errorCode !== undefined ? ` error ${run.errorCode}` : ""}`,
      );
    const replayPacing = result.runs.reduce((total, run) => total + (run.pacingWaitMs ?? 0), 0);
    const replayModelCalls = result.runs.reduce((total, run) => total + (run.modelCallMs ?? 0), 0);
    out(
      `  totals: requests ${result.requestsObserved} observed, ${result.requestsReserved} reserved; pacingWait ${replayPacing} ms; modelCall ${replayModelCalls} ms`,
    );
    const pacingCheck = checkPacing(pacer.starts, {
      maxRequestsPerMinute: config.pacing.maxRequestsPerMinute,
      windowMs: config.pacing.windowMs,
      minIntervalMs: config.pacing.minIntervalMs,
    });
    out("");
    out("Requests and pacing actuals");
    out(
      `  requests ${result.requestsObserved} observed, ${result.requestsReserved} reserved, ${result.requestsCharged} charged of combined ceiling ${config.investigationRequestCap}`,
    );
    out(
      `  pacing ${pacingCheck.requests} measured starts; largest count in any ${pacingCheck.windowMs} ms window ${pacingCheck.maxInWindow} (limit ${pacingCheck.maxRequestsPerMinute}); minimum spacing ${String(pacingCheck.minSpacingMs)} ms (required ${config.pacing.minIntervalMs} ms); compliant: ${pacingCheck.ok ? "yes" : "NO"}`,
    );
    const stored = store.get(result.investigationId);
    const reportCheck = stored === undefined ? undefined : verifyStoredReport(stored);
    const sourceDigest = existsSync(sourcePath) ? fileSha256(sourcePath) : "missing";
    out("");
    out("Report and provenance integrity");
    out(`  investigation ID ${result.investigationId}`);
    out(
      `  state ${result.state}; baseline fidelity ${result.baselineFidelity}; matched settings ${result.matchedSettings}`,
    );
    out(
      `  evidence kind ${result.report.evidence.kind}; source diagnostic ${result.source.diagnostic}`,
    );
    out(
      `  stored protocol ${stored?.protocol === undefined ? "none" : `${stored.protocol.id}/${stored.protocol.version}`}`,
    );
    out(
      `  stored report rebuilt from rows: ${reportCheck?.reproducible === true ? "identical" : "MISMATCH"}`,
    );
    out(
      `  stored per-run cap ${String(stored?.perRunRequestCap)}; combined cap ${String(stored?.maxTotalRequests)}`,
    );
    out(
      `  source database unchanged: ${sourceDigest === source.databaseSha256 ? "yes" : "NO"} (${sourceDigest})`,
    );
    out(`  trace IDs: source ${source.traceId}; investigation ${stored?.traceId ?? "unavailable"}`);
    out(`  telemetry flush: ${flush.status}. A successful flush does not prove ingestion.`);
    out(
      "  Sentry dashboard: PENDING (confirm ingestion manually; never send paths or credentials)",
    );
    out(
      "  Note: one task, one model, five repetitions per condition; static PASS/FAIL is pattern conformance, not demonstrated runtime correctness or causation.",
    );
    const ok =
      result.state === "completed" &&
      pacingCheck.ok &&
      result.requestsCharged <= config.investigationRequestCap &&
      reportCheck?.reproducible === true &&
      stored?.protocol?.id === CONTROLLED_PROTOCOL_ID &&
      stored?.protocol?.version === CONTROLLED_PROTOCOL_VERSION &&
      sourceDigest === source.databaseSha256;
    return ok ? 0 : 1;
  } finally {
    db.close();
  }
}
