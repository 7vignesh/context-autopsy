import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  LlmConfigError,
  createLanguageModel,
  loadLlmConfig as loadRealLlmConfig,
} from "@context-autopsy/agent";
import type { AgentModel, LlmConfig } from "@context-autopsy/agent";
import {
  ReplayError,
  compareWithSource,
  conductInvestigation,
  createStoreSink,
  effectiveBudgets,
  evidenceKind,
  formatReport,
  loadHistoricalSource,
  loadScenarioFile,
  metadataFromCorpus,
  MIN_SUSPICION_SCORE,
  planInvestigation,
  rankCandidates,
} from "@context-autopsy/autopsy";
import type { ConditionSpec, ReplayTarget } from "@context-autopsy/autopsy";
import {
  Db,
  SqliteInvestigationStore,
  SqliteLabStore,
  defaultDatabasePath,
  snapshotDatabase,
} from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import {
  buildLiveCommand,
  liveBudgets,
  liveIssues,
  parseReplayArgs,
} from "./lab-replay-preflight.js";

type Env = Readonly<Record<string, string | undefined>>;

export interface ReplayContext {
  readonly root: string;
  readonly env: Env;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /**
   * An initialized telemetry instance. The caller provides it only for a live run, and it must be
   * initialized before the model packages are loaded. A dry run never has one.
   */
  readonly telemetry: Telemetry | undefined;
  /** Replaceable so tests can run the live path with fakes and no network. */
  readonly loadLlmConfig?: (env: Env) => { config?: LlmConfig; issues: readonly string[] };
  readonly createModel?: (config: LlmConfig) => AgentModel;
  readonly snapshot?: (source: string, destination: string) => void;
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

/**
 * Runs `lab:replay` and returns its exit code. A dry run (the default) reads a consistent
 * snapshot of the database, needs no credentials and makes no model or Sentry request. A live run
 * is reached only after every check has passed, and writes only where it was told to.
 */
export async function runLabReplay(argv: readonly string[], ctx: ReplayContext): Promise<number> {
  const { out } = ctx;
  const fail = (message: string, issues: readonly string[] = []): number => {
    ctx.err(`lab:replay failed: ${message}`);
    for (const issue of issues) ctx.err(`  - ${issue}`);
    return 2;
  };
  const { args, errors } = parseReplayArgs(argv);
  if (errors.length > 0) return fail("invalid command line; nothing was run", errors);
  const live = args.confirmLive;
  const snapshot = ctx.snapshot ?? snapshotDatabase;

  const sourceDbPath = resolve(args.db ?? defaultDatabasePath(ctx.root));
  if (!existsSync(sourceDbPath) || !statSync(sourceDbPath).isFile())
    return fail("the source database does not exist", [`looked for ${basename(sourceDbPath)}`]);
  const outDbPath = args.outDb === undefined ? undefined : resolve(args.outDb);
  if (outDbPath !== undefined && existsSync(outDbPath))
    return fail("--out-db must be a new file: it already exists and will not be overwritten");

  let db: Db | undefined;
  let work: string | undefined;
  try {
    // Which database the replays read and write.
    let resultsPath: string;
    try {
      if (live && outDbPath !== undefined) {
        snapshot(sourceDbPath, outDbPath);
        resultsPath = outDbPath;
      } else if (live) {
        resultsPath = sourceDbPath; // written in place, by request: no --out-db was given
      } else {
        work = mkdtempSync(join(tmpdir(), "ca-replay-"));
        resultsPath = join(work, "copy.db");
        snapshot(sourceDbPath, resultsPath);
      }
      db = Db.open({ path: resultsPath });
    } catch (error) {
      return fail("the database could not be copied or opened", [
        error instanceof Error ? error.message.slice(0, 120) : "unknown error",
      ]);
    }
    const labStore = new SqliteLabStore(db);

    if (args.list) {
      out("Recorded laboratory runs (read from a consistent copy; nothing was modified):");
      for (const e of labStore.listExecutions())
        out(`  ${e.runId}  ${e.mode}  ${e.scenarioId}  ${e.verdict.result}  (${e.outcomeClass})`);
      return 0;
    }

    const runId = args.run as string;
    const execution = labStore.getExecutionByRun(runId);
    if (execution === undefined)
      return fail("no recorded laboratory run with that ID", ["use --list to see the runs"]);
    const scenarioFile = resolve(
      ctx.root,
      "benchmarks",
      "scenarios",
      `${execution.scenarioId}.json`,
    );
    if (!existsSync(scenarioFile))
      return fail("the scenario of that run is not in benchmarks/scenarios");
    const loaded = loadScenarioFile(scenarioFile, ctx.root);

    const loadConfig = ctx.loadLlmConfig ?? realLoadLlmConfig;
    const { config, issues: llmIssues } = live
      ? loadConfig(ctx.env)
      : { config: undefined, issues: [] };

    // A dry run assumes the same provider and model as the source.
    const runRow = db.get("SELECT provider, model FROM agent_runs WHERE run_id = ?", [runId]);
    let source;
    try {
      source = loadHistoricalSource({
        resultsDb: db,
        loaded,
        runId,
        target: {
          provider: String(runRow?.["provider"]),
          modelName: String(runRow?.["model"]),
          mode: "live",
          budgets: effectiveBudgets(loaded.scenario.budgets),
        },
      }).source;
    } catch (error) {
      if (error instanceof ReplayError)
        return fail(`the historical evidence was rejected (${error.code})`, [error.message]);
      throw error;
    }

    // The replays use the source run's limits, lowered by the configuration if it is stricter.
    // A stricter configuration makes the replays non-comparable, and a live run then refuses.
    const limits =
      config === undefined
        ? { budgets: source.budgets, stricter: [] as readonly string[] }
        : liveBudgets(source.budgets, config);
    const target: ReplayTarget = {
      provider: config?.provider ?? source.provider,
      modelName: config?.model ?? source.model,
      mode: "live",
      budgets: limits.budgets,
    };
    const comparability = compareWithSource(source, target);

    const read = (file: string | undefined, what: string): string | number => {
      if (file === undefined) return fail(`${what} is missing`);
      let text: string;
      try {
        text = readFileSync(resolve(file), "utf8");
      } catch {
        return fail(`${what} could not be read`);
      }
      if (text.trim() === "" || text.length > 8000)
        return fail(`${what} must contain 1 to 8000 characters`);
      return text;
    };

    const delivered = source.items.map((i) => i.revisionId);
    const ranking = rankCandidates({
      items: source.items,
      taskProject: loaded.scenario.context.project,
      metadata: metadataFromCorpus(loaded.scenario.context.items),
      referenceTime: source.finishedAt,
      failedObservations: source.failedObservations,
      selected: args.candidates.filter((c) => delivered.includes(c)),
    });
    let candidates = [...args.candidates];
    for (const c of candidates)
      if (!delivered.includes(c))
        return fail("a --candidate was not part of the delivered context", [
          `delivered: ${delivered.join(", ")}`,
        ]);
    let proposed = false;
    if (args.intervention !== "add" && candidates.length === 0) {
      candidates = ranking.candidates
        .filter((c) => c.score >= MIN_SUSPICION_SCORE)
        .slice(0, 2)
        .map((c) => c.revisionId);
      proposed = true;
      if (candidates.length === 0)
        return fail("no candidate has enough evidence", [
          "choose one with --candidate <revision>",
          `delivered: ${delivered.join(", ")}`,
        ]);
    }

    const conditions: ConditionSpec[] = [{ id: "baseline", spec: { type: "baseline" } }];
    if (args.intervention === "remove")
      candidates.forEach((c, i) =>
        conditions.push({ id: `remove-${i + 1}`, spec: { type: "remove", revisionId: c } }),
      );
    if (args.intervention === "replace") {
      const text = read(args.replacementFile, "--replacement-file");
      if (typeof text === "number") return text;
      candidates.forEach((c, i) =>
        conditions.push({
          id: `replace-${i + 1}`,
          spec: {
            type: "replace",
            revisionId: c,
            replacement: {
              itemId: `${c.split("@")[0] ?? "item"}-fix`.slice(0, 60),
              sourceType: "documentation",
              sourceRef: `operator/${i + 1}`,
              content: text,
            },
          },
        }),
      );
    }
    if (args.intervention === "add") {
      const text = read(args.addFile, "--add-file");
      if (typeof text === "number") return text;
      const itemId = args.itemId as string;
      conditions.push({
        id: "add-1",
        spec: {
          type: "add",
          item: {
            itemId,
            sourceType: "documentation",
            sourceRef: `operator/${itemId}`,
            content: text,
          },
        },
      });
    }

    let plan;
    try {
      plan = planInvestigation({
        conditions,
        repetitions: args.repetitions,
        seed: args.seed,
        perRunRequestCap: target.budgets.maxModelCalls,
        maxTotalRequests:
          args.maxTotalRequests ??
          args.repetitions * conditions.length * target.budgets.maxModelCalls,
      });
    } catch (error) {
      if (error instanceof ReplayError)
        return fail("the plan is not valid or not affordable; nothing was run", [error.message]);
      throw error;
    }

    out(
      live
        ? "LAB REPLAY: LIVE RUN REQUESTED. Every check below runs before any model request."
        : "LAB REPLAY: DRY RUN",
    );
    if (!live)
      out(
        "  No model request, no network access, no Sentry event; no credentials are read. The source database is not modified (a consistent snapshot of it is read).",
      );
    out("");
    out("Source run");
    out(`  run              ${source.runId}`);
    out(
      `  scenario         ${source.scenarioId}  (${source.mode} run, ${source.provider} / ${source.model})`,
    );
    out(`  verifier         ${source.verifierVersion}`);
    out(`  verdict          ${source.sourceResult}  (outcome class ${source.sourceOutcomeClass})`);
    out(
      source.diagnostic
        ? "  DIAGNOSTIC       yes: the source run is not a verified semantic failure. The replay can show how the outcome responds to a change, but it does not establish that the source failed because of the context."
        : "  DIAGNOSTIC       no: the source run is a verified semantic failure.",
    );
    out(`  delivered items  ${delivered.join(", ")}`);
    out(
      "  evidence         snapshot and request hashes verified; scenario and fixture hashes match",
    );
    out("");
    out(`Comparability with replays on ${target.provider} / ${target.modelName} (${target.mode})`);
    out(
      comparability.comparable
        ? "  comparable: yes"
        : `  comparable: NO. ${comparability.differences.join("; ")}`,
    );
    out(`  evidence kind    ${evidenceKind(source.mode, target.mode).toUpperCase()}`);
    out("");
    out("Plan");
    out(
      `  seed ${plan.seed}; ${plan.repetitions} fresh run(s) of every condition; the source run is not counted as a baseline`,
    );
    if (proposed)
      out("  candidates were proposed from the ranking (dry run). A live run needs --candidate.");
    const hash = (text: string): string =>
      createHash("sha256").update(text).digest("hex").slice(0, 12);
    for (const c of plan.conditions) {
      const t = c.spec;
      const extra =
        t.type === "add"
          ? ` ${t.item.itemId} (content sha256 ${hash(t.item.content)})`
          : t.type === "replace"
            ? ` with ${t.replacement.itemId} (content sha256 ${hash(t.replacement.content)})`
            : "";
      out(`  ${c.id.padEnd(10)} ${t.type}${"revisionId" in t ? ` ${t.revisionId}` : ""}${extra}`);
    }
    out(
      `  planned runs     ${plan.plannedRuns}  (${plan.conditions.map((c) => `${c.id} x${plan.repetitions}`).join(", ")})`,
    );
    out(
      `  seeded order     ${plan.schedule
        .slice(0, 6)
        .map((r) => `${r.conditionId}#${r.repetition}`)
        .join(", ")}${plan.schedule.length > 6 ? ", ..." : ""}`,
    );
    const b = target.budgets;
    out("");
    out("Effective budgets of every run (the source run's; never raised)");
    out(
      `  model requests ${b.maxModelCalls} (hard maximum 6), tool calls ${b.maxToolCalls}, total tokens ${b.maxTotalTokens}, output tokens ${b.maxOutputTokens}, timeout ${b.timeoutMs} ms`,
    );
    out(
      "  A configured limit that is stricter than these makes a live run refuse. It is never ignored.",
    );
    out("");
    out("Model request ceiling");
    out(`  per run                        at most ${plan.perRunRequestCap}`);
    out(
      `  maximum total this plan can use ${plan.maxPossibleRequests}  (${plan.fundedRuns} runs x ${plan.perRunRequestCap})`,
    );
    out(
      args.maxTotalRequests === undefined
        ? "  investigation-wide ceiling      none given. A live run requires --max-total-requests."
        : `  investigation-wide ceiling      ${args.maxTotalRequests} (a run starts only if the requests left cover its per-run maximum)`,
    );
    out(
      "  A quota, rate-limit or authentication failure stops a live investigation. Nothing is retried and no other provider is used.",
    );

    if (!live) {
      const command = buildLiveCommand({
        run: source.runId,
        db: args.db,
        outDb: args.outDb,
        intervention: args.intervention,
        candidates,
        replacementFile: args.replacementFile,
        addFile: args.addFile,
        itemId: args.itemId,
        repetitions: plan.repetitions,
        seed: plan.seed,
        maxTotalRequests: args.maxTotalRequests ?? plan.maxPossibleRequests,
      });
      out("");
      out(
        "This was a dry run. To run exactly this plan live (this would use real model requests), run the same command with --confirm-live:",
      );
      out("command" in command ? `  ${command.command}` : `  (${command.problem})`);
      if (args.outDb === undefined)
        out(
          "  Without --out-db a live run writes its results into the source database. Add --out-db <new file> to write them to a snapshot copy instead.",
        );
      return 0;
    }

    const issues = liveIssues({
      args,
      sentryEnabled: ctx.telemetry?.enabled === true,
      llmIssues,
      provider: (ctx.env["LLM_PROVIDER"]?.trim() || undefined) ?? "google",
      configured:
        config === undefined ? undefined : { provider: config.provider, model: config.model },
      source: { provider: source.provider, model: source.model, mode: source.mode },
      differences: comparability.differences,
      stricter: limits.stricter,
    });
    const telemetry = ctx.telemetry;
    if (issues.length > 0 || telemetry === undefined || config === undefined)
      return fail(
        "configuration is incomplete or not comparable; no model request was made",
        issues,
      );

    out("");
    out("All checks passed. Making live model requests now, within the ceilings above.");
    // ---- live execution: reached only after every check above has passed ----
    const create = ctx.createModel ?? createLanguageModel;
    const store = new SqliteInvestigationStore(db);
    const result = await conductInvestigation({
      loaded,
      resultsDb: db,
      sourceRunId: source.runId,
      target,
      telemetry,
      createModel: () => create(config),
      repetitions: plan.repetitions,
      seed: plan.seed,
      maxTotalRequests: args.maxTotalRequests as number,
      conditions: plan.conditions,
      referenceTime: source.finishedAt,
      ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
      ...(ctx.tempParent !== undefined ? { tempParent: ctx.tempParent } : {}),
      sink: createStoreSink(store),
    });
    const flush = await telemetry.flush();
    out("");
    for (const line of formatReport(result.report, result.investigationId)) out(line);
    out(
      `Requests used: ${result.requestsObserved} observed, ${result.requestsReserved} reserved, ceiling ${args.maxTotalRequests}.`,
    );
    out(`Telemetry flush: ${flush.status}. A successful flush does not prove ingestion.`);
    return result.state === "completed" ? 0 : 1;
  } finally {
    // On Windows a file cannot be deleted while it is open, so close the database first.
    try {
      db?.close();
    } catch {
      // Already closed.
    }
    if (work !== undefined) {
      try {
        rmSync(work, { recursive: true, force: true });
      } catch {
        // A temporary copy that cannot be removed is harmless.
      }
    }
  }
}
