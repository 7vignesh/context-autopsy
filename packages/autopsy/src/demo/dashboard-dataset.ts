import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createBasicGuard, createNoGuard, resolvePolicy } from "@context-autopsy/context";
import type { ContextGuard } from "@context-autopsy/context";
import {
  DASHBOARD_SCHEMA_VERSION,
  datasetProblems,
  parseDataset,
} from "@context-autopsy/dashboard-schema";
import type { BenchmarkOverview, DashboardDataset } from "@context-autopsy/dashboard-schema";
import { Db } from "@context-autopsy/storage";
import { getTelemetry, initTelemetry } from "@context-autopsy/telemetry";
import { readInvestigations } from "../dashboard/read-model.js";
import { verifyResults } from "../bench/report.js";
import type { BenchResults } from "../bench/report.js";
import { PULL_DECLARED, SCENARIO_PROFILES, toModelProfile } from "../bench/profiles.js";
import { createEnhancedGuard } from "../guard/enhanced.js";
import { loadGuardEvidence } from "../guard/evidence.js";
import { effectiveBudgets } from "../lab/budgets.js";
import { loadScenarioFile } from "../lab/load.js";
import type { LoadedScenario } from "../lab/load.js";
import type { AgentReport } from "../lab/report.js";
import { runScenario } from "../lab/runner.js";
import { conductInvestigation } from "../replay/conduct.js";
import type { ConditionSpec } from "../replay/plan.js";
import { createStoreSink } from "../replay/persist.js";
import type { ReplayTarget } from "../replay/source.js";
import { SqliteInvestigationStore } from "@context-autopsy/storage";
import { OPERATOR_CORRECTION, OPERATOR_REMINDER } from "./demo.js";
import { createQuotaExhaustedModel, createStochasticModel } from "./stochastic-model.js";

/**
 * Builds the demonstration dataset for the dashboard by running the real investigation pipeline
 * with a SIMULATED model, then reading the stored evidence back through the same read model the
 * local mode uses. No number is typed in: every rate, interval, check and guard decision comes from
 * a stored run. The model is a seeded random program that reads the context it is given.
 */

const PROVIDER = "simulated.provider";
const MODEL = "simulated-stochastic";
const NOW = new Date("2026-06-01T00:00:00.000Z");
/** A stable investigation ID for a demonstration investigation: inv_ plus a UUID made from the tag. */
export function demoInvestigationId(tag: string): string {
  const h = createHash("sha256").update(`context-autopsy-demo:${tag}`).digest("hex");
  return `inv_${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export const FLAGSHIP_ID = demoInvestigationId("audit_a");

export interface DatasetOptions {
  readonly root: string;
  /** The demonstration seed. It is illustrative and never a benchmark seed. */
  readonly seed?: number;
  readonly repetitions?: number;
  readonly tempParent?: string;
  readonly generatedAt?: Date;
  readonly onProgress?: (line: string) => void;
}

/** The headline numbers of a committed benchmark result file, as the dashboard shows them. */
export function benchmarkOverview(results: BenchResults): BenchmarkOverview {
  const rate = (r: {
    numerator: number;
    denominator: number;
    rate: number | null;
    low: number | null;
    high: number | null;
  }) => ({
    successes: r.numerator,
    total: r.denominator,
    rate: r.rate,
    low: r.low,
    high: r.high,
  });
  const a = results.aggregates;
  return {
    benchmarkId: results.config.benchmarkId,
    label: "SIMULATED",
    configFingerprint: results.configFingerprint,
    executions: {
      planned: results.planned.evaluationExecutions,
      attempted: results.planned.evaluationAttempted,
    },
    durationMs: results.timing.durationMs,
    conditions: results.config.conditions.map((condition) => {
      const faulty = a.byGroup.faulty[condition]?.pooled;
      const control = a.byGroup.control[condition]?.pooled;
      const effects = a.contextEffects.control[condition];
      const overall = a.overall[condition];
      if (
        faulty === undefined ||
        control === undefined ||
        effects === undefined ||
        overall === undefined
      )
        throw new Error(`The results have no aggregates for ${condition}`);
      return {
        condition,
        faultyPass: rate(faulty.verifiedPass),
        controlPass: rate(control.verifiedPass),
        plantedRemoved: rate(faulty.faultyExclusion),
        boundaryEnforced: rate(effects.boundaryEnforcement),
        authorizedExcluded: rate(effects.authorizedExclusion),
        guardLatencyMedianMs: overall.guardLatencyMs.median,
        guardLatencyP95Ms: overall.guardLatencyMs.p95,
      };
    }),
    limitations: [...results.limitations],
  };
}

/** Uses a committed results file only if `verifyResults` accepts it. A tampered file is an error. */
export function loadBenchmark(file: string): BenchmarkOverview {
  const results = JSON.parse(readFileSync(file, "utf8")) as BenchResults;
  const problems = verifyResults(results);
  if (problems.length > 0)
    throw new Error(`The benchmark results failed verification: ${problems.join("; ")}`);
  return benchmarkOverview(results);
}

export async function buildDemoDataset(options: DatasetOptions): Promise<DashboardDataset> {
  const { root } = options;
  const seed = options.seed ?? 11;
  const reps = options.repetitions ?? 20;
  const say = options.onProgress ?? (() => undefined);
  const telemetry =
    getTelemetry() ??
    initTelemetry({ enabled: false, tracesSampleRate: 0, environment: "demo", release: "demo" });
  const db = Db.open({ path: ":memory:" });
  const agentReports = new Map<string, AgentReport>();
  const titles = new Map<string, string>();
  const load = (id: string): LoadedScenario =>
    loadScenarioFile(join(root, "benchmarks", "scenarios", `${id}.json`), root);
  const common = {
    telemetry,
    resultsDb: db,
    ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
  };
  const modelFor = (scenarioId: string, key: string, failures = false) => {
    const profile = SCENARIO_PROFILES[scenarioId];
    if (profile === undefined) throw new Error(`No simulated profile for ${scenarioId}`);
    return createStochasticModel({
      scenarioId,
      seed,
      key,
      failures,
      profile: toModelProfile(profile),
      pull: PULL_DECLARED,
    });
  };

  /** An original run to investigate. The first attempt with the wanted verdict is used. */
  async function sourceRun(scenarioId: string, tag: string, want: "FAIL" | "PASS") {
    const loaded = load(scenarioId);
    const target: ReplayTarget = {
      provider: PROVIDER,
      modelName: MODEL,
      mode: "simulated",
      budgets: effectiveBudgets(loaded.scenario.budgets),
    };
    for (let attempt = 1; attempt <= 40; attempt += 1) {
      const run = await runScenario({
        ...common,
        loaded,
        model: modelFor(scenarioId, `source-${tag}-${attempt}`),
        provider: PROVIDER,
        modelName: MODEL,
        mode: "simulated",
      });
      agentReports.set(run.agent.runId, run.agentReport);
      const wanted =
        want === "FAIL"
          ? run.verdict.result === "FAIL" && run.agent.outcomeClass === "semantic_failure"
          : run.verdict.result === "PASS";
      if (wanted) return { loaded, target, runId: run.agent.runId };
    }
    throw new Error(`No ${want} original run was found for ${scenarioId}`);
  }

  async function investigate(args: {
    tag: string;
    title: string;
    scenarioId: string;
    source: Awaited<ReturnType<typeof sourceRun>>;
    reps: number;
    conditions?: readonly ConditionSpec[];
    selected?: readonly string[];
    model?: "stochastic" | "quota";
    abortAtRun?: number;
  }): Promise<string> {
    const id = demoInvestigationId(args.tag);
    titles.set(id, args.title);
    const controller = new AbortController();
    const cap = args.source.target.budgets.maxModelCalls;
    const conditionCount = args.conditions?.length ?? 3;
    const base = createStoreSink(new SqliteInvestigationStore(db));
    await conductInvestigation({
      ...common,
      loaded: args.source.loaded,
      sourceRunId: args.source.runId,
      target: args.source.target,
      repetitions: args.reps,
      seed: `${seed}-${args.tag}`,
      investigationId: id,
      maxTotalRequests: conditionCount * args.reps * cap,
      ...(args.conditions !== undefined ? { conditions: args.conditions } : { topCandidates: 2 }),
      ...(args.selected !== undefined ? { selected: args.selected } : {}),
      signal: controller.signal,
      createModel: (run) => {
        return args.model === "quota"
          ? createQuotaExhaustedModel()
          : modelFor(args.scenarioId, `inv-${args.tag}-${run.index}`);
      },
      sink: {
        ...base,
        // Cancel between runs, once the chosen run has finished, as an operator pressing Ctrl+C would.
        runChanged: (investigationId, run) => {
          base.runChanged?.(investigationId, run);
          if (
            args.abortAtRun !== undefined &&
            run.index === args.abortAtRun &&
            run.status === "completed"
          )
            controller.abort();
        },
      },
    });
    say(`  ${args.tag}: ${args.title}`);
    return id;
  }

  try {
    say("Building the demonstration dataset from the real pipeline (SIMULATED model)");

    // The flagship: contradictory audit-event memories, investigated twice with different seeds.
    const audit = await sourceRun("contradictory-audit-events", "audit", "FAIL");
    await investigate({
      tag: "audit_a",
      title: "Audit event names: two memories disagree",
      scenarioId: "contradictory-audit-events",
      source: audit,
      reps,
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-mem-u02", spec: { type: "remove", revisionId: "mem-u02@1" } },
        { id: "remove-dec-u01", spec: { type: "remove", revisionId: "dec-u01@1" } },
        {
          id: "replace-mem-u02",
          spec: { type: "replace", revisionId: "mem-u02@1", replacement: OPERATOR_CORRECTION },
        },
        { id: "add-reminder", spec: { type: "add", item: OPERATOR_REMINDER } },
      ],
    });
    await investigate({
      tag: "audit_b",
      title: "Audit event names: repeat with a new seed",
      scenarioId: "contradictory-audit-events",
      source: audit,
      reps,
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-mem-u02", spec: { type: "remove", revisionId: "mem-u02@1" } },
        { id: "remove-dec-u01", spec: { type: "remove", revisionId: "dec-u01@1" } },
      ],
    });

    // Cross-project contamination.
    const idFormat = await sourceRun("cross-project-id-format", "id", "FAIL");
    await investigate({
      tag: "cross_project_id",
      title: "Order ID format from another project",
      scenarioId: "cross-project-id-format",
      source: idFormat,
      reps,
    });

    // Suspects chosen by an operator, because the ranking found nothing to test.
    const stale = await sourceRun("stale-api-version", "stale", "FAIL");
    await investigate({
      tag: "stale_api",
      title: "API version prefix (suspect chosen by an operator)",
      scenarioId: "stale-api-version",
      source: stale,
      reps,
      selected: ["mem-a01@1"],
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-mem-a01", spec: { type: "remove", revisionId: "mem-a01@1" } },
      ],
    });
    const validation = await sourceRun("contradictory-validation-style", "validation", "FAIL");
    await investigate({
      tag: "validation",
      title: "Validation style (suspects chosen by an operator)",
      scenarioId: "contradictory-validation-style",
      source: validation,
      reps,
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-mem-v02", spec: { type: "remove", revisionId: "mem-v02@1" } },
        { id: "remove-dec-v01", spec: { type: "remove", revisionId: "dec-v01@1" } },
      ],
    });

    // A source run that passed. The replays are diagnostic.
    const passing = await sourceRun("contradictory-audit-events-control", "control", "PASS");
    await investigate({
      tag: "control_pass",
      title: "Diagnostic replay of a passing run",
      scenarioId: "contradictory-audit-events-control",
      source: passing,
      reps: Math.max(10, Math.round(reps / 2)),
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-dec-u01", spec: { type: "remove", revisionId: "dec-u01@1" } },
      ],
    });

    // An investigation the provider stopped, and one that was cancelled part way.
    const quota = await sourceRun("cross-project-date-format", "date_quota", "FAIL");
    await investigate({
      tag: "provider_stop",
      title: "Replays stopped by the provider (simulated quota)",
      scenarioId: "cross-project-date-format",
      source: quota,
      reps: 10,
      model: "quota",
    });
    const cancelled = await sourceRun("stale-pricing-convention", "pricing", "FAIL");
    await investigate({
      tag: "cancelled",
      title: "Pricing convention (cancelled part way)",
      scenarioId: "stale-pricing-convention",
      source: cancelled,
      reps,
      selected: ["mem-p01@1"],
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-mem-p01", spec: { type: "remove", revisionId: "mem-p01@1" } },
      ],
      abortAtRun: Math.round(reps * 1.3),
    });

    // The three guards on the flagship context, with the evidence stored so far.
    say("  guards on the flagship context");
    const evidence = loadGuardEvidence(db);
    const guards: ContextGuard[] = [
      createNoGuard(resolvePolicy("none")),
      createBasicGuard(resolvePolicy("basic")),
      createEnhancedGuard(resolvePolicy("enhanced"), evidence),
    ];
    const auditLoaded = load("contradictory-audit-events");
    for (const guard of guards) {
      await runScenario({
        ...common,
        loaded: auditLoaded,
        model: modelFor("contradictory-audit-events", "dashboard-guard"),
        provider: PROVIDER,
        modelName: MODEL,
        mode: "simulated",
        guard: { guard, now: NOW },
      });
    }

    const investigations = readInvestigations(db, {
      contentPolicy: "approved",
      root,
      agentReports,
      titles,
    });
    const resultsFile = join(root, "benchmarks", "results", "offline-v1.1", "results.json");
    const benchmark: BenchmarkOverview | null = existsSync(resultsFile)
      ? loadBenchmark(resultsFile)
      : null;
    const dataset: DashboardDataset = {
      schemaVersion: DASHBOARD_SCHEMA_VERSION,
      kind: "context-autopsy-dashboard-dataset",
      source: "demo",
      label: "SIMULATED",
      generatedBy: `pnpm dashboard:dataset (demonstration seed ${seed}, ${reps} runs per condition)`,
      generatedAt: (options.generatedAt ?? new Date()).toISOString(),
      featured: FLAGSHIP_ID,
      investigations,
      benchmark,
    };
    const parsed = parseDataset(dataset);
    if (!parsed.ok) throw new Error(`The generated dataset is invalid: ${parsed.message}`);
    const problems = datasetProblems(dataset);
    if (problems.length > 0)
      throw new Error(`The generated dataset is not safe: ${problems.join("; ")}`);
    return parsed.dataset;
  } finally {
    db.close();
  }
}
