/**
 * Replays a recorded run with one change at a time, against fresh baselines.
 *
 *   pnpm lab:replay --run <run ID> --candidate <revision> [--repetitions N] [--seed S]
 *                   [--max-total-requests M] [--db <file>] [--list]
 *
 * The default is a DRY RUN: it needs no credentials, makes no network request, sends nothing to
 * Sentry and does not modify the source database (it reads a temporary copy). It prints the plan
 * and the largest number of model requests a live run could use.
 *
 * A live run needs --confirm-live, an explicit --max-total-requests, valid Gemini and Sentry
 * configuration, and evidence that is comparable with the source run. It never retries, never
 * switches provider or model, and never lets one run use more than the source run's budget (at
 * most six model requests).
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  initTelemetry,
  loadTelemetryConfig,
  TelemetryConfigError,
} from "@context-autopsy/telemetry";
import type { LlmConfig } from "@context-autopsy/agent";
import { defaultDatabasePath } from "@context-autopsy/storage";
import type { Db } from "@context-autopsy/storage";
import { liveIssues, parseReplayArgs } from "./lab-replay-preflight.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = (line = ""): void => console.log(line);

function fail(message: string, issues: readonly string[] = []): never {
  console.error(`lab:replay failed: ${message}`);
  for (const issue of issues) console.error(`  - ${issue}`);
  process.exit(2);
}

const { args, errors } = parseReplayArgs(process.argv.slice(2));
if (errors.length > 0) fail("invalid command line; nothing was run", errors);

// Credentials are read only for a live run. A dry run never loads .env and never initializes Sentry.
let telemetryConfig;
let telemetry;
if (args.confirmLive) {
  if (existsSync(".env")) process.loadEnvFile(".env");
  try {
    telemetryConfig = loadTelemetryConfig(process.env);
  } catch (error) {
    if (error instanceof TelemetryConfigError)
      fail("invalid telemetry configuration; no model request was made", error.issues);
    throw error;
  }
  telemetry = telemetryConfig.enabled ? initTelemetry(telemetryConfig) : undefined;
}

const agent = await import("@context-autopsy/agent");
const autopsy = await import("@context-autopsy/autopsy");
const storage = await import("@context-autopsy/storage");

const sourceDbPath = resolve(args.db ?? defaultDatabasePath(root));
if (!existsSync(sourceDbPath) || !statSync(sourceDbPath).isFile())
  fail("the source database does not exist", [`looked for ${basename(sourceDbPath)}`]);

// The source database is never opened directly. A dry run reads a temporary copy, which also
// means that applying the newer schema to an older database cannot change the original.
const work = mkdtempSync(join(tmpdir(), "ca-replay-"));
function copyDatabase(from: string, to: string): void {
  for (const suffix of ["", "-wal", "-shm"])
    if (existsSync(`${from}${suffix}`)) copyFileSync(`${from}${suffix}`, `${to}${suffix}`);
}
let resultsPath = join(work, "copy.db");
if (args.confirmLive && args.outDb !== undefined) {
  resultsPath = resolve(args.outDb);
  if (resultsPath === sourceDbPath || existsSync(resultsPath))
    fail("--out-db must be a new file that is not the source database");
}
copyDatabase(
  sourceDbPath,
  args.confirmLive && args.outDb === undefined ? sourceDbPath : resultsPath,
);
if (args.confirmLive && args.outDb === undefined) resultsPath = sourceDbPath;

let db: Db | undefined;
// On Windows a file cannot be deleted while it is open, so close the database first.
process.on("exit", () => {
  try {
    db?.close();
  } catch {
    // Already closed.
  }
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    // A temporary copy that cannot be removed is harmless.
  }
});
try {
  db = storage.Db.open({ path: resultsPath });
} catch {
  fail("the database could not be opened (is it newer than this software?)");
}
const labStore = new storage.SqliteLabStore(db);

if (args.list) {
  out("Recorded laboratory runs (read from a temporary copy; nothing was modified):");
  for (const e of labStore.listExecutions())
    out(`  ${e.runId}  ${e.mode}  ${e.scenarioId}  ${e.verdict.result}  (${e.outcomeClass})`);
  process.exit(0);
}

const execution = labStore.getExecutionByRun(args.run as string);
if (execution === undefined)
  fail("no recorded laboratory run with that ID", ["use --list to see the runs"]);
const scenarioFile = resolve(root, "benchmarks", "scenarios", `${execution.scenarioId}.json`);
if (!existsSync(scenarioFile)) fail("the scenario of that run is not in benchmarks/scenarios");
const loaded = autopsy.loadScenarioFile(scenarioFile, root);

let config: LlmConfig | undefined;
let llmIssues: readonly string[] = [];
if (args.confirmLive) {
  try {
    config = agent.loadLlmConfig(process.env);
  } catch (error) {
    if (!(error instanceof agent.LlmConfigError)) throw error;
    llmIssues = error.issues;
  }
}

// Settings the replays would use. A dry run assumes the same provider and model as the source.
const runRow = db.get("SELECT provider, model FROM agent_runs WHERE run_id = ?", [
  args.run as string,
]);
let sourceInfo;
try {
  sourceInfo = autopsy.loadHistoricalSource({
    resultsDb: db,
    loaded,
    runId: args.run as string,
    target: {
      provider: String(runRow?.["provider"]),
      modelName: String(runRow?.["model"]),
      mode: "live",
      budgets: autopsy.effectiveBudgets(loaded.scenario.budgets),
    },
  });
} catch (error) {
  if (error instanceof autopsy.ReplayError)
    fail(`the historical evidence was rejected (${error.code})`, [error.message]);
  throw error;
}
const source = sourceInfo.source;
const target: import("@context-autopsy/autopsy").ReplayTarget = {
  provider: config?.provider ?? source.provider,
  modelName: config?.model ?? source.model,
  mode: "live",
  budgets: source.budgets,
};
const comparability = autopsy.compareWithSource(source, target);

// Conditions.
const read = (file: string | undefined, what: string): string => {
  if (file === undefined) fail(`${what} is missing`);
  try {
    const text = readFileSync(resolve(file), "utf8");
    if (text.trim() === "" || text.length > 8000) fail(`${what} must contain 1 to 8000 characters`);
    return text;
  } catch {
    return fail(`${what} could not be read`);
  }
};
const delivered = source.items.map((i) => i.revisionId);
const ranking = autopsy.rankCandidates({
  items: source.items,
  taskProject: loaded.scenario.context.project,
  metadata: autopsy.metadataFromCorpus(loaded.scenario.context.items),
  referenceTime: source.finishedAt,
  failedObservations: source.failedObservations,
  selected: args.candidates.filter((c) => delivered.includes(c)),
});
let candidates = args.candidates;
for (const c of candidates)
  if (!delivered.includes(c))
    fail("a --candidate was not part of the delivered context", [
      `delivered: ${delivered.join(", ")}`,
    ]);
let proposed = false;
if (args.intervention !== "add" && candidates.length === 0) {
  candidates = ranking.candidates
    .filter((c) => c.score >= autopsy.MIN_SUSPICION_SCORE)
    .slice(0, 2)
    .map((c) => c.revisionId);
  proposed = true;
  if (candidates.length === 0)
    fail("no candidate has enough evidence", [
      "choose one with --candidate <revision>",
      `delivered: ${delivered.join(", ")}`,
    ]);
}
const itemFor = (id: string, file: string | undefined, what: string) => ({
  itemId: id,
  sourceType: "documentation" as const,
  sourceRef: `operator/${id}`,
  content: read(file, what),
});
const conditions: import("@context-autopsy/autopsy").ConditionSpec[] = [
  { id: "baseline", spec: { type: "baseline" } },
  ...(args.intervention === "remove"
    ? candidates.map((c, i) => ({
        id: `remove-${i + 1}`,
        spec: { type: "remove" as const, revisionId: c },
      }))
    : []),
  ...(args.intervention === "replace"
    ? candidates.map((c, i) => ({
        id: `replace-${i + 1}`,
        spec: {
          type: "replace" as const,
          revisionId: c,
          replacement: itemFor(
            `${c.split("@")[0] ?? "item"}-fix`.slice(0, 60),
            args.replacementFile,
            "--replacement-file",
          ),
        },
      }))
    : []),
  ...(args.intervention === "add"
    ? [
        {
          id: "add-1",
          spec: {
            type: "add" as const,
            item: itemFor(args.itemId as string, args.addFile, "--add-file"),
          },
        },
      ]
    : []),
];

let plan;
try {
  plan = autopsy.planInvestigation({
    conditions,
    repetitions: args.repetitions,
    seed: args.seed,
    perRunRequestCap: target.budgets.maxModelCalls,
    maxTotalRequests:
      args.maxTotalRequests ?? args.repetitions * conditions.length * target.budgets.maxModelCalls,
  });
} catch (error) {
  if (error instanceof autopsy.ReplayError)
    fail("the plan is not valid or not affordable; nothing was run", [error.message]);
  throw error;
}

const live = args.confirmLive;
out(
  live
    ? "LAB REPLAY: LIVE RUN REQUESTED. Every check below runs before any model request."
    : "LAB REPLAY: DRY RUN",
);
if (!live)
  out(
    "  No model request, no network access, no Sentry event; no credentials are read. The source database is not modified (a temporary copy is read).",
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
out(`  evidence         snapshot and request hashes verified; scenario and fixture hashes match`);
out("");
out(`Comparability with replays on ${target.provider} / ${target.modelName} (${target.mode})`);
out(
  comparability.comparable
    ? "  comparable: yes"
    : `  comparable: NO. ${comparability.differences.join("; ")}`,
);
out(`  evidence kind    ${autopsy.evidenceKind(source.mode, target.mode).toUpperCase()}`);
out("");
out("Plan");
out(
  `  seed ${plan.seed}; ${plan.repetitions} fresh run(s) of every condition; the source run is not counted as a baseline`,
);
if (proposed)
  out("  candidates were proposed from the ranking (dry run). A live run needs --candidate.");
for (const c of plan.conditions) {
  const t = c.spec;
  out(
    `  ${c.id.padEnd(10)} ${t.type}${"revisionId" in t ? ` ${t.revisionId}` : ""}${t.type === "add" ? ` ${t.item.itemId} (content sha256 ${createHash("sha256").update(t.item.content).digest("hex").slice(0, 12)})` : ""}${t.type === "replace" ? ` with ${t.replacement.itemId} (content sha256 ${createHash("sha256").update(t.replacement.content).digest("hex").slice(0, 12)})` : ""}`,
  );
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
out("Effective budgets of every run (identical to the source run; never raised)");
out(
  `  model requests ${b.maxModelCalls} (hard maximum 6), tool calls ${b.maxToolCalls}, total tokens ${b.maxTotalTokens}, output tokens ${b.maxOutputTokens}, timeout ${b.timeoutMs} ms`,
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
  const flags = [
    `--run ${source.runId}`,
    ...candidates.map((c) => `--candidate ${c}`),
    `--repetitions ${plan.repetitions}`,
    `--seed ${plan.seed}`,
    `--max-total-requests ${plan.maxPossibleRequests}`,
  ];
  out("");
  out(
    "This was a dry run. To run it live (this would use real model requests), the same command with --confirm-live:",
  );
  out(`  pnpm lab:replay ${flags.join(" ")} --confirm-live`);
  out("  Add --out-db <new file> to write the results to a copy instead of the source database.");
  db.close();
  process.exit(0);
}

const issues = liveIssues({
  args,
  sentryEnabled: telemetryConfig?.enabled === true,
  llmIssues,
  provider: (process.env["LLM_PROVIDER"]?.trim() || undefined) ?? "google",
  configured: config === undefined ? undefined : { provider: config.provider, model: config.model },
  source: { provider: source.provider, model: source.model, mode: source.mode },
  differences: comparability.differences,
});
if (issues.length > 0 || telemetry === undefined || config === undefined) {
  await telemetry?.shutdown(1000);
  db.close();
  fail("configuration is incomplete or not comparable; no model request was made", issues);
}

out("");
out("All checks passed. Making live model requests now, within the ceilings above.");
// ---- live execution: reached only after every check above has passed ----
const model = config;
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
const store = new storage.SqliteInvestigationStore(db);
const result = await autopsy.conductInvestigation({
  loaded,
  resultsDb: db,
  sourceRunId: source.runId,
  target: {
    provider: model.provider,
    modelName: model.model,
    mode: "live",
    budgets: source.budgets,
  },
  telemetry,
  createModel: () => agent.createLanguageModel(model),
  repetitions: plan.repetitions,
  seed: plan.seed,
  maxTotalRequests: args.maxTotalRequests as number,
  conditions: plan.conditions,
  referenceTime: source.finishedAt,
  signal: controller.signal,
  sink: autopsy.createStoreSink(store),
});
const flush = await telemetry.flush();
out("");
for (const line of autopsy.formatReport(result.report, result.investigationId)) out(line);
out(`Telemetry flush: ${flush.status}. A successful flush does not prove ingestion.`);
db.close();
await telemetry.shutdown(2000);
process.exit(result.state === "completed" ? 0 : 1);
