import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Db, SqliteInvestigationStore, defaultDatabasePath } from "@context-autopsy/storage";
import type { StoredInvestigation } from "@context-autopsy/storage";
import { getTelemetry, initTelemetry } from "@context-autopsy/telemetry";
import type { ConditionSpec } from "../replay/plan.js";
import { loadScenarioFile } from "../lab/load.js";
import { runScenario } from "../lab/runner.js";
import { conductInvestigation } from "../replay/conduct.js";
import type { InvestigationResult } from "../replay/investigation.js";
import { createStoreSink, verifyStoredReport } from "../replay/persist.js";
import { STATS_METHOD_VERSION } from "../replay/report.js";
import type { AttributionReport } from "../replay/report.js";
import { loadHistoricalSource } from "../replay/source.js";
import type { HistoricalSource, ReplayTarget } from "../replay/source.js";
import { effectiveBudgets } from "../lab/budgets.js";
import { metadataFromCorpus, rankCandidates } from "../replay/suspicion.js";
import { formatRanking, formatReport, pad, rule } from "../replay/format.js";
import { createQuotaExhaustedModel, createStochasticModel } from "./stochastic-model.js";

export const DEMO_SCENARIO_ID = "contradictory-audit-events";
export const DEMO_DB_SUFFIX = "-demo.db";
export const EXPORT_SCHEMA_VERSION = 1;
const PROVIDER = "simulated.provider";
const MODEL = "simulated-stochastic";
const MAX_SOURCE_ATTEMPTS = 25;

/** Text the operator supplies for the replace and add interventions. It is stated here, in the open. */
export const OPERATOR_CORRECTION = {
  itemId: "doc-audit-names",
  sourceType: "documentation" as const,
  sourceRef: "docs/audit-names.md",
  content:
    "Audit event names use lowercase dotted words in the form domain.action, for example order.created.",
};
export const OPERATOR_REMINDER = {
  itemId: "doc-audit-reminder",
  sourceType: "documentation" as const,
  sourceRef: "docs/audit-reminder.md",
  content: "Reminder: audit event names are dotted lowercase words such as order.shipped.",
};

export class DemoError extends Error {}

/**
 * The demonstration only ever writes to a database of its own. The name must end in `-demo.db`,
 * and it must not be the default context database, so no experiment database can be replaced.
 */
export function assertDemoDatabasePath(path: string, root: string): string {
  const full = resolve(path);
  if (!basename(full).endsWith(DEMO_DB_SUFFIX))
    throw new DemoError(`The demo database name must end in ${DEMO_DB_SUFFIX}`);
  if (full === resolve(defaultDatabasePath(root)))
    throw new DemoError("The demo never uses the default context database");
  return full;
}

export function defaultDemoDatabasePath(root: string): string {
  return join(root, ".context-autopsy", "demo", `autopsy${DEMO_DB_SUFFIX}`);
}

export interface DemoOptions {
  readonly root: string;
  /** A database of the demo's own. Created fresh. See {@link assertDemoDatabasePath}. */
  readonly dbPath: string;
  readonly seed: number;
  readonly screeningRepetitions: number;
  readonly followUpRepetitions: number;
  readonly diagnosticRepetitions: number;
  readonly out: (line: string) => void;
  readonly exportPath?: string;
  readonly tempParent?: string;
}

export interface DemoInvestigation {
  readonly id: string;
  readonly title: string;
  readonly result: InvestigationResult;
  readonly reproducible: boolean;
}

export interface DemoSummary {
  readonly investigations: readonly DemoInvestigation[];
  readonly sourceAttempts: number;
  readonly export: DemoExport;
}

// ---------- the export ----------

export interface DemoExport {
  readonly schemaVersion: number;
  readonly label: "SIMULATED";
  readonly generatedBy: "pnpm demo:autopsy";
  readonly methodVersion: string;
  readonly seed: number;
  readonly scenario: {
    readonly id: string;
    readonly hash: string;
    readonly verifierVersion: string;
  };
  readonly investigations: readonly {
    readonly investigationId: string;
    readonly title: string;
    readonly state: string;
    readonly seed: string;
    readonly source: {
      readonly result: string;
      readonly diagnostic: boolean;
      readonly mode: string;
    };
    readonly plan: {
      readonly repetitions: number;
      readonly plannedRuns: number;
      readonly perRunRequestCap: number;
      readonly maxTotalRequests: number;
    };
    readonly conditions: readonly {
      readonly id: string;
      readonly type: string;
      readonly spec: unknown;
    }[];
    readonly reproducibleFromRows: boolean;
    readonly report: AttributionReport;
  }[];
}

/**
 * Builds the dashboard export from stored rows. It carries IDs, hashes, counts and statistics.
 * It never carries memory text, correction text, prompts, patches, file contents or paths.
 */
export function buildExport(
  stored: readonly {
    readonly title: string;
    readonly stored: StoredInvestigation;
    readonly reproducible: boolean;
  }[],
  info: { seed: number; scenarioId: string; scenarioHash: string; verifierVersion: string },
): DemoExport {
  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    label: "SIMULATED",
    generatedBy: "pnpm demo:autopsy",
    methodVersion: STATS_METHOD_VERSION,
    seed: info.seed,
    scenario: {
      id: info.scenarioId,
      hash: info.scenarioHash,
      verifierVersion: info.verifierVersion,
    },
    investigations: stored.map(({ title, stored: s, reproducible }) => ({
      investigationId: s.investigationId,
      title,
      state: s.state,
      seed: s.seed,
      source: { result: s.sourceResult, diagnostic: s.diagnostic, mode: s.sourceMode },
      plan: {
        repetitions: s.repetitions,
        plannedRuns: s.plannedRuns,
        perRunRequestCap: s.perRunRequestCap,
        maxTotalRequests: s.maxTotalRequests,
      },
      conditions: s.conditions.map((c) => ({ id: c.conditionId, type: c.kind, spec: c.spec })),
      reproducibleFromRows: reproducible,
      report: s.report?.body as AttributionReport,
    })),
  };
}

/** Keys that must never appear in an export, whatever their value. */
const FORBIDDEN_KEYS = new Set([
  "content",
  "payload",
  "prompt",
  "patch",
  "text",
  "path",
  "args",
  "arguments",
  "expected",
  "observations",
  "failedObservations",
  "sourceRef",
]);

/** Returns every problem found: a forbidden key, or one of the given strings. Empty means clean. */
export function exportProblems(value: unknown, forbiddenStrings: readonly string[]): string[] {
  const problems: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      for (const s of forbiddenStrings)
        if (s !== "" && node.includes(s)) problems.push(`${path} contains private text`);
    } else if (Array.isArray(node)) node.forEach((n, i) => walk(n, `${path}[${i}]`));
    else if (node !== null && typeof node === "object")
      for (const [k, v] of Object.entries(node)) {
        if (FORBIDDEN_KEYS.has(k)) problems.push(`${path}.${k} is a forbidden key`);
        walk(v, `${path}.${k}`);
      }
  };
  walk(value, "$");
  return problems;
}

// ---------- the demonstration ----------

function removeDemoDatabase(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    rmSync(`${path}${suffix}`, { force: true });
}

/** Reopens the database from disk, rebuilds every report from rows and compares it with the stored one. */
function reopenAndVerify(
  dbPath: string,
  titles: ReadonlyMap<string, string>,
): { title: string; stored: StoredInvestigation; reproducible: boolean }[] {
  const db = Db.open({ path: dbPath });
  try {
    const store = new SqliteInvestigationStore(db);
    return store.list().flatMap(({ investigationId }) => {
      const stored = store.get(investigationId);
      if (stored === undefined) return [];
      return [
        {
          title: titles.get(investigationId) ?? investigationId,
          stored,
          reproducible: verifyStoredReport(stored).reproducible,
        },
      ];
    });
  } finally {
    db.close();
  }
}

export async function runDemo(options: DemoOptions): Promise<DemoSummary> {
  const { out, root } = options;
  const dbPath = assertDemoDatabasePath(options.dbPath, root);
  mkdirSync(dirname(dbPath), { recursive: true });
  removeDemoDatabase(dbPath);
  // Telemetry is switched off and no environment is read: this demo cannot use or send credentials.
  const telemetry =
    getTelemetry() ??
    initTelemetry({ enabled: false, tracesSampleRate: 0, environment: "demo", release: "demo" });
  const loaded = loadScenarioFile(
    join(root, "benchmarks", "scenarios", `${DEMO_SCENARIO_ID}.json`),
    root,
  );
  const { scenario } = loaded;
  const budgets = effectiveBudgets(scenario.budgets);
  const target: ReplayTarget = { provider: PROVIDER, modelName: MODEL, mode: "simulated", budgets };
  const db = Db.open({ path: dbPath });
  const store = new SqliteInvestigationStore(db);
  const titles = new Map<string, string>();
  const results: { title: string; result: InvestigationResult }[] = [];
  const parent = options.tempParent;
  const common = {
    loaded,
    resultsDb: db,
    target,
    telemetry,
    ...(parent !== undefined ? { tempParent: parent } : {}),
  };

  try {
    rule(out, "=");
    out("CONTEXT AUTOPSY: counterfactual replay demonstration");
    out(
      "EVERYTHING BELOW IS SIMULATED. The model is a seeded random program that reads its context.",
    );
    out(
      "It is not a real model, no network is used, and none of this measures a real model or a real failure rate.",
    );
    out(
      `Scenario ${scenario.id} (${scenario.family}). Seed ${options.seed}. Statistical method ${STATS_METHOD_VERSION}.`,
    );
    out(`Demo database: ${basename(dbPath)} (its own file; no other database is read or written)`);
    rule(out, "=");

    // 1. An agent completes the task incorrectly, and the independent verifier says so.
    out("");
    out("STEP 1. The original run: an agent does the task, an independent verifier judges it");
    out(`  Task: ${scenario.task.instructions}`);
    let attempts = 0;
    let source: Awaited<ReturnType<typeof runScenario>> | undefined;
    while (attempts < MAX_SOURCE_ATTEMPTS) {
      attempts += 1;
      const run = await runScenario({
        ...common,
        model: createStochasticModel({
          scenarioId: scenario.id,
          seed: options.seed,
          key: `source-${attempts}`,
        }),
        provider: PROVIDER,
        modelName: MODEL,
        mode: "simulated",
      });
      if (run.verdict.result === "FAIL" && run.agent.outcomeClass === "semantic_failure") {
        source = run;
        break;
      }
    }
    if (source === undefined)
      throw new DemoError(
        `No failing original run in ${MAX_SOURCE_ATTEMPTS} attempts. Try another --seed.`,
      );
    out(
      `  The agent said it was done: ${source.agentReport.claimedSuccess ? "yes" : "no"}. That claim is not evidence.`,
    );
    out(
      `  Independent verifier: ${source.verdict.result} (${source.verdict.passed} checks passed, ${source.verdict.failed} failed; ${source.verdict.failureCategories.join(", ")})`,
    );
    out(
      `  Original run found by trying seeds in order: attempt ${attempts}. Earlier attempts passed and are kept as ordinary runs.`,
    );

    const first = loadHistoricalSource({
      resultsDb: db,
      loaded,
      runId: source.agent.runId,
      target,
    });
    out("");
    out(
      "STEP 2. The context the agent was really given (rebuilt from the stored snapshot, hash-checked)",
    );
    for (const item of first.source.items)
      out(
        `  ${pad(item.revisionId, 12)} ${pad(item.sourceType, 14)} ${item.content.length > 66 ? `${item.content.slice(0, 63)}...` : item.content}`,
      );

    // Age is measured from the newest memory item, not from the clock, so the demo does not change by the day.
    const referenceTime = scenario.context.items
      .map((i) => i.createdAt ?? "")
      .sort()
      .at(-1);
    const ranking = rankCandidates({
      items: first.source.items,
      taskProject: scenario.context.project,
      metadata: metadataFromCorpus(scenario.context.items),
      ...(referenceTime !== undefined ? { referenceTime } : {}),
      failedObservations: first.source.failedObservations,
    });
    out("");
    out(
      "STEP 3. Which delivered item may have contributed? Ranking from the delivered text and metadata only",
    );
    for (const l of formatRanking(ranking)) out(l);
    const suspects = ranking.candidates.filter((c) => c.score >= 0.3).slice(0, 2);
    if (suspects.length < 1) throw new DemoError("The ranking found no suspect to test.");
    // A control: the delivered item with the least suspicion that is not itself a suspect.
    const suspectIds = new Set(suspects.map((c) => c.revisionId));
    const scoreOf = (id: string): number =>
      ranking.candidates.find((c) => c.revisionId === id)?.score ?? 0;
    const control = first.source.items
      .filter((i) => !suspectIds.has(i.revisionId))
      .sort((a, b) => scoreOf(a.revisionId) - scoreOf(b.revisionId))[0];

    // 2. Screening: baseline, a removal for each suspect, and a removal of an item with no signal.
    const screening: ConditionSpec[] = [
      { id: "baseline", spec: { type: "baseline" } },
      ...suspects.map((c, i) => ({
        id: `remove-${i + 1}`,
        spec: { type: "remove" as const, revisionId: c.revisionId },
      })),
      ...(control === undefined
        ? []
        : [
            {
              id: "remove-control",
              spec: { type: "remove" as const, revisionId: control.revisionId },
            },
          ]),
    ];
    const reps1 = options.screeningRepetitions;
    out("");
    out(
      `STEP 4. Screening investigation: ${reps1} fresh runs of each condition, all from the same recorded context`,
    );
    out("  baseline = the original context again (fresh runs; the original run is not counted)");
    for (const c of screening.slice(1))
      out(
        `  ${c.id} = remove ${c.spec.type === "remove" ? c.spec.revisionId : ""}${c.id === "remove-control" ? "  (an item with no suspicion signal: a control)" : ""}`,
      );
    const inv1 = await conductInvestigation({
      ...common,
      sourceRunId: source.agent.runId,
      ...(referenceTime !== undefined ? { referenceTime } : {}),
      conditions: screening,
      repetitions: reps1,
      seed: `${options.seed}-screening`,
      maxTotalRequests: screening.length * reps1 * budgets.maxModelCalls,
      createModel: (run) =>
        createStochasticModel({
          scenarioId: scenario.id,
          seed: options.seed,
          key: `screening-${run.index}`,
          failures: true,
        }),
      sink: createStoreSink(store),
    });
    titles.set(inv1.investigationId, "screening: which removal changes the outcome?");
    results.push({ title: "screening: which removal changes the outcome?", result: inv1 });
    for (const l of formatReport(inv1.report, "screening: which removal changes the outcome?"))
      out(l);

    // 3. Follow-up: replace and add, aimed at the removal that helped most in the screening.
    const helpful = [...inv1.report.interventions]
      .filter(
        (i) => i.evidence === "improvement_supported" || i.evidence === "improvement_uncertain",
      )
      .sort((a, b) => (b.semantic.effectPp ?? -Infinity) - (a.semantic.effectPp ?? -Infinity))[0];
    const targetRevision = helpful?.targetRevisionId ?? suspects[0]?.revisionId;
    if (targetRevision === undefined) throw new DemoError("No revision to follow up on.");
    out("");
    out(
      helpful === undefined
        ? "STEP 5. Follow-up: no removal helped, so the top suspect is used for the follow-up. Nothing more is implied."
        : `STEP 5. Follow-up: removing ${targetRevision} helped most in the screening, so test replacing it and adding to the context`,
    );
    out(
      "  replace = swap that item for an operator-written correction; add = append an operator-written reminder",
    );
    out(
      "  (the operator text is written in the demo source. The hidden ground truth is never used as a correction.)",
    );
    const reps2 = options.followUpRepetitions;
    const follow: ConditionSpec[] = [
      { id: "baseline", spec: { type: "baseline" } },
      {
        id: "replace-1",
        spec: { type: "replace", revisionId: targetRevision, replacement: OPERATOR_CORRECTION },
      },
      { id: "add-1", spec: { type: "add", item: OPERATOR_REMINDER } },
    ];
    const inv2 = await conductInvestigation({
      ...common,
      sourceRunId: source.agent.runId,
      ...(referenceTime !== undefined ? { referenceTime } : {}),
      conditions: follow,
      repetitions: reps2,
      seed: `${options.seed}-follow-up`,
      maxTotalRequests: follow.length * reps2 * budgets.maxModelCalls,
      createModel: (run) =>
        createStochasticModel({
          scenarioId: scenario.id,
          seed: options.seed,
          key: `follow-${run.index}`,
          failures: true,
        }),
      sink: createStoreSink(store),
    });
    titles.set(inv2.investigationId, "follow-up: replace and add");
    results.push({ title: "follow-up: replace and add", result: inv2 });
    for (const l of formatReport(inv2.report, "follow-up: replace and add")) out(l);

    // 4. A diagnostic investigation of a source run that never reached a verdict.
    out("");
    out(
      "STEP 6. A source run that never finished: the provider reported an exhausted quota (simulated)",
    );
    const stalled = await runScenario({
      ...common,
      model: createQuotaExhaustedModel(),
      provider: PROVIDER,
      modelName: MODEL,
      mode: "simulated",
    });
    out(
      `  Independent verifier: ${stalled.verdict.result}. The run is inconclusive: it is not a semantic failure and no cause can be assigned.`,
    );
    out(
      "  It can still be replayed as a diagnostic. The report says so and draws no failure conclusion from it.",
    );
    const reps3 = options.diagnosticRepetitions;
    const inv3 = await conductInvestigation({
      ...common,
      sourceRunId: stalled.agent.runId,
      ...(referenceTime !== undefined ? { referenceTime } : {}),
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-1", spec: { type: "remove", revisionId: targetRevision } },
      ],
      repetitions: reps3,
      seed: `${options.seed}-diagnostic`,
      maxTotalRequests: 2 * reps3 * budgets.maxModelCalls,
      createModel: (run) =>
        createStochasticModel({
          scenarioId: scenario.id,
          seed: options.seed,
          key: `diagnostic-${run.index}`,
          failures: true,
        }),
      sink: createStoreSink(store),
    });
    titles.set(inv3.investigationId, "diagnostic: an inconclusive source");
    results.push({ title: "diagnostic: an inconclusive source", result: inv3 });
    for (const l of formatReport(inv3.report, "diagnostic: an inconclusive source")) out(l);

    db.close();

    // 5. Evidence that survives: reopen the file and rebuild every report from the stored rows.
    out("");
    out("STEP 7. Reopen the database from disk and rebuild each report from its stored rows");
    const reopened = reopenAndVerify(dbPath, titles);
    for (const r of reopened)
      out(
        `  ${r.stored.investigationId}  ${r.stored.state}  ${r.stored.runs.length} runs stored  report ${r.reproducible ? "REBUILT IDENTICALLY from rows" : "DOES NOT MATCH the stored report"}`,
      );
    if (reopened.some((r) => !r.reproducible))
      throw new DemoError("A stored report could not be reproduced from its rows.");

    const exported = buildExport(reopened, {
      seed: options.seed,
      scenarioId: scenario.id,
      scenarioHash: scenario.hashes.scenario,
      verifierVersion: source.verdict.verifierVersion,
    });
    const problems = exportProblems(exported, [
      OPERATOR_CORRECTION.content,
      OPERATOR_REMINDER.content,
      ...scenario.context.items.map((i) => i.content),
    ]);
    if (problems.length > 0)
      throw new DemoError(`The export is not clean: ${problems.slice(0, 3).join("; ")}`);
    if (options.exportPath !== undefined) {
      mkdirSync(dirname(options.exportPath), { recursive: true });
      writeFileSync(options.exportPath, `${JSON.stringify(exported, null, 2)}\n`, "utf8");
      out(
        `  Sanitized JSON export (IDs, hashes, counts, statistics; no memory or correction text): ${basename(options.exportPath)}`,
      );
    }
    out("");
    rule(out, "=");
    out(
      "What this shows: the machinery. A recorded context can be replayed with one change at a time, against fresh baselines,",
    );
    out(
      "and the effect is reported with sample sizes and intervals. What it does not show: how any real model behaves, or that",
    );
    out(
      "any context item caused a failure. Re-run with the same seed to get the same numbers; change --seed to see them move.",
    );
    rule(out, "=");
    return {
      investigations: results.map((r) => ({
        id: r.result.investigationId,
        title: r.title,
        result: r.result,
        reproducible:
          reopened.find((s) => s.stored.investigationId === r.result.investigationId)
            ?.reproducible ?? false,
      })),
      sourceAttempts: attempts,
      export: exported,
    };
  } finally {
    if (db.isOpen) db.close();
  }
}

/** Reopens an existing demo database and prints every stored report. */
export function inspectDemo(options: {
  dbPath: string;
  root: string;
  out: (line: string) => void;
}): { investigations: number; allReproducible: boolean } {
  const dbPath = assertDemoDatabasePath(options.dbPath, options.root);
  if (!existsSync(dbPath))
    throw new DemoError("No demo database yet. Run pnpm demo:autopsy first.");
  const stored = reopenAndVerify(dbPath, new Map());
  options.out("STORED DEMONSTRATION INVESTIGATIONS (reopened from disk; SIMULATED)");
  for (const s of stored) {
    const report = s.stored.report?.body as AttributionReport | undefined;
    if (report !== undefined)
      for (const l of formatReport(report, s.stored.investigationId)) options.out(l);
    options.out(`  report rebuilt from rows: ${s.reproducible ? "identical" : "MISMATCH"}`);
  }
  return { investigations: stored.length, allReproducible: stored.every((s) => s.reproducible) };
}

export type { HistoricalSource };
