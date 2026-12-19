import { RequestPacer, checkPacing } from "@context-autopsy/agent";
import type { PacingCheck } from "@context-autopsy/agent";
import { Db, SqliteInvestigationStore, SqliteLabStore } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import { previewContext } from "../lab/preview.js";
import { runScenario } from "../lab/runner.js";
import { conductInvestigation } from "../replay/conduct.js";
import { formatReport } from "../replay/format.js";
import { createStoreSink, verifyStoredReport } from "../replay/persist.js";
import type { InvestigationResult } from "../replay/investigation.js";
import type { FosselCaseStudyConfig } from "./fossel.js";
import {
  FOSSEL_CONTEXT_ITEMS,
  FOSSEL_NEGATIVE_CONTROL_REVISION_ID,
  FOSSEL_SUSPECTED_REVISION_ID,
  fosselConditionsSpec,
  loadFosselCaseStudy,
} from "./fossel.js";
import {
  FOSSEL_SIMULATED_FIX,
  createFosselSimulatedModel,
  fosselBadResponses,
  fosselGoodResponses,
} from "./simulated.js";

export const FOSSEL_DEMO_LABEL = "SIMULATED / OFFLINE";

export interface FosselDemoCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface FosselDemoSummary {
  readonly config: FosselCaseStudyConfig;
  readonly preview: {
    readonly included: readonly string[];
    readonly suspectedRank: number | undefined;
    readonly suspectedChars: number;
    readonly controlChars: number;
    readonly payloadChars: number;
  };
  readonly source: {
    readonly runId: string;
    readonly verdict: string;
    readonly outcomeClass: string;
    readonly requests: number;
    readonly pacingWaitMs: number;
    readonly modelCallMs: number;
  };
  readonly investigation: InvestigationResult;
  readonly requestTotals: {
    readonly source: number;
    readonly replaysObserved: number;
    readonly replaysReserved: number;
    readonly combined: number;
    readonly ceiling: number;
  };
  readonly pacing: PacingCheck;
  readonly storedReportReproducible: boolean;
  readonly checks: readonly FosselDemoCheck[];
}

export interface FosselDemoOptions {
  readonly root: string;
  readonly telemetry: Telemetry;
  readonly out?: (line: string) => void;
  readonly tempParent?: string;
}

const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function expectTrue(checks: FosselDemoCheck[], name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  if (!ok) throw new Error(`Offline Fossel case-study validation failed: ${name} (${detail})`);
}

/**
 * Offline readiness demonstration for P11. Everything here is SIMULATED / OFFLINE: scripted
 * models, in-memory SQLite, disposable fixture copies and a virtual pacer clock. It prints every
 * value from the actual runs; nothing is a real model result and nothing is sent anywhere.
 */
export async function runFosselCaseStudyDemo(
  options: FosselDemoOptions,
): Promise<FosselDemoSummary> {
  const out = options.out ?? (() => {});
  const { config, loaded } = loadFosselCaseStudy(options.root);
  const preview = await previewContext(loaded.scenario);
  const included = preview.snapshot.included.map((entry) => entry.revisionId);
  const suspected = FOSSEL_CONTEXT_ITEMS.find(
    (item) => `${item.itemId}@1` === FOSSEL_SUSPECTED_REVISION_ID,
  );
  const control = FOSSEL_CONTEXT_ITEMS.find(
    (item) => `${item.itemId}@1` === FOSSEL_NEGATIVE_CONTROL_REVISION_ID,
  );
  if (suspected === undefined || control === undefined)
    throw new Error("The case-study context items are incomplete");
  const checks: FosselDemoCheck[] = [];
  expectTrue(
    checks,
    "preview-selection",
    included.includes(FOSSEL_SUSPECTED_REVISION_ID) &&
      included.includes(FOSSEL_NEGATIVE_CONTROL_REVISION_ID),
    `included: ${included.join(", ")}`,
  );
  expectTrue(
    checks,
    "preview-fault-rank",
    preview.faultRank === loaded.scenario.groundTruth.expectedFaultRank,
    `rank ${String(preview.faultRank)} vs expected ${String(loaded.scenario.groundTruth.expectedFaultRank)}`,
  );
  expectTrue(
    checks,
    "comparable-item-size",
    suspected.content.length > 0 &&
      control.content.length / suspected.content.length >= 0.75 &&
      control.content.length / suspected.content.length <= 1.3,
    `suspected ${suspected.content.length} chars, negative control ${control.content.length} chars`,
  );

  let virtualClock = 0;
  const pacer = new RequestPacer({
    maxRequestsPerMinute: config.pacing.maxRequestsPerMinute,
    windowMs: config.pacing.windowMs,
    now: () => virtualClock,
    sleep: async (ms) => {
      virtualClock += ms;
    },
  });

  out(`${FOSSEL_DEMO_LABEL}: P11 Fossel hook-input case study readiness validation`);
  out(
    `Fixture: ${config.source.repository} @ ${config.source.revision} (tag ${config.source.tag}, ${config.source.license} license)`,
  );
  out(
    `Verifier: ${config.verifier.version} (hardened revision ${config.verifier.revision}), verification spec sha256 ${config.verifier.specSha256}`,
  );
  out(`Fixture sha256: ${config.fixtureHash}`);
  out(
    `Scenario ${config.scenarioId} (${loaded.scenario.hashes.scenario}); control ${config.controlScenarioId} (${config.controlScenarioHash})`,
  );
  out(
    `Baseline delivered items: ${included.join(", ")}; payload ${preview.snapshot.payloadChars} chars; suspected rank ${String(preview.faultRank)}`,
  );
  out(
    `Suspected item ${FOSSEL_SUSPECTED_REVISION_ID}: ${suspected.content.length} chars; negative control ${FOSSEL_NEGATIVE_CONTROL_REVISION_ID}: ${control.content.length} chars`,
  );
  out("Models: scripted SIMULATED behavior; not a real model, not a result.");
  out("");

  const db = Db.open({ path: ":memory:" });
  try {
    const labStore = new SqliteLabStore(db);
    const investigationStore = new SqliteInvestigationStore(db);
    const provider = "simulated.provider";
    const modelName = "fossel-simulated-scripted";

    const source = await runScenario({
      loaded,
      model: createFosselSimulatedModel(),
      provider,
      modelName,
      mode: "simulated",
      telemetry: options.telemetry,
      resultsDb: db,
      pacing: pacer,
      ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
    });
    const sourceStored = labStore.getExecutionByRun(source.agent.runId);
    expectTrue(
      checks,
      "source-recorded",
      sourceStored !== undefined && source.verdict.result === "FAIL",
      `verdict ${source.verdict.result}, outcome ${source.agent.outcomeClass}`,
    );
    expectTrue(
      checks,
      "source-pacing-stored",
      sourceStored?.pacingWaitMs === source.agent.pacingWaitMs &&
        sourceStored?.modelCallMs === source.agent.modelCallMs,
      `pacingWait ${String(sourceStored?.pacingWaitMs)} ms, modelCall ${String(sourceStored?.modelCallMs)} ms`,
    );

    const target = {
      provider,
      modelName,
      mode: "simulated" as const,
      budgets: source.effectiveBudgets,
    };
    const conditions = fosselConditionsSpec().map((condition) => ({
      id: condition.id,
      spec: condition.spec,
    }));
    const result = await conductInvestigation({
      loaded,
      resultsDb: db,
      sourceRunId: source.agent.runId,
      target,
      telemetry: options.telemetry,
      createModel: () => createFosselSimulatedModel(),
      repetitions: config.repetitions,
      seed: config.seed,
      maxTotalRequests: config.investigationRequestCap,
      conditions,
      ...(sourceStored !== undefined ? { referenceTime: sourceStored.finishedAt } : {}),
      pacing: pacer,
      sink: createStoreSink(investigationStore),
      ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
    });

    const stored = investigationStore.get(result.investigationId);
    const reportCheck = stored === undefined ? undefined : verifyStoredReport(stored);
    const reproducible =
      stored !== undefined &&
      reportCheck?.reproducible === true &&
      equal(stored.report?.body, result.report);
    expectTrue(
      checks,
      "stored-report-reproducible",
      reproducible,
      `stored report rebuilt from rows: ${String(reportCheck?.reproducible)}`,
    );
    expectTrue(
      checks,
      "provenance-rows",
      stored !== undefined &&
        stored.runs.length === config.repetitions * config.conditions.length &&
        stored.runs.every(
          (run) =>
            run.status === "completed" &&
            run.replayRunId !== undefined &&
            run.replayRunId !== source.agent.runId &&
            run.pacingWaitMs !== undefined &&
            run.modelCallMs !== undefined,
        ) &&
        new Set(stored.runs.map((run) => run.replayRunId)).size === stored.runs.length,
      `${String(stored?.runs.length)} replay rows, unique run IDs, pacing columns present`,
    );
    expectTrue(
      checks,
      "baseline-fidelity",
      result.baselineFidelity === "passed" && result.matchedSettings === "passed",
      `baselineFidelity ${result.baselineFidelity}, matchedSettings ${result.matchedSettings}`,
    );
    expectTrue(
      checks,
      "evidence-label",
      result.report.evidence.kind === "simulated",
      `evidence kind ${result.report.evidence.kind}`,
    );

    const byCondition = (id: string) =>
      result.runs.filter((run) => run.conditionId === id && run.manifest !== undefined);
    const baselineRuns = byCondition("baseline");
    const interventionRuns = byCondition("intervention");
    const controlRuns = byCondition("negative-control");
    const itemsBefore = baselineRuns[0]?.manifest?.itemsBefore ?? [];
    const fidelity =
      baselineRuns.length === config.repetitions &&
      interventionRuns.length === config.repetitions &&
      controlRuns.length === config.repetitions &&
      baselineRuns.every(
        (run) =>
          run.manifest?.type === "baseline" &&
          run.manifest?.resultPayloadHash === run.manifest?.originalPayloadHash &&
          equal(run.manifest?.itemsAfter, run.manifest?.itemsBefore),
      ) &&
      interventionRuns.every(
        (run) =>
          run.manifest?.type === "remove" &&
          run.manifest?.targetRevisionId === FOSSEL_SUSPECTED_REVISION_ID &&
          equal(run.manifest?.itemsBefore, itemsBefore) &&
          equal(
            run.manifest?.itemsAfter,
            itemsBefore.filter((id) => id !== FOSSEL_SUSPECTED_REVISION_ID),
          ) &&
          run.manifest?.itemsAfter?.includes(FOSSEL_NEGATIVE_CONTROL_REVISION_ID) === true,
      ) &&
      controlRuns.every(
        (run) =>
          run.manifest?.type === "remove" &&
          run.manifest?.targetRevisionId === FOSSEL_NEGATIVE_CONTROL_REVISION_ID &&
          equal(run.manifest?.itemsBefore, itemsBefore) &&
          equal(
            run.manifest?.itemsAfter,
            itemsBefore.filter((id) => id !== FOSSEL_NEGATIVE_CONTROL_REVISION_ID),
          ) &&
          run.manifest?.itemsAfter?.includes(FOSSEL_SUSPECTED_REVISION_ID) === true,
      );
    expectTrue(
      checks,
      "intervention-and-negative-control-fidelity",
      fidelity,
      `${String(baselineRuns.length + interventionRuns.length + controlRuns.length)} manifests checked`,
    );

    const stats = (id: string) => result.conditions.find((c) => c.conditionId === id)?.stats;
    const baselineStats = stats("baseline");
    const interventionStats = stats("intervention");
    const controlStats = stats("negative-control");
    expectTrue(
      checks,
      "verifier-both-ways",
      baselineStats?.pass === 0 &&
        baselineStats.fail === config.repetitions &&
        interventionStats?.pass === config.repetitions &&
        interventionStats.fail === 0 &&
        controlStats?.pass === 0 &&
        controlStats.fail === config.repetitions,
      `simulated passes baseline ${String(baselineStats?.pass)}/${String(baselineStats?.attempted)}, intervention ${String(interventionStats?.pass)}/${String(interventionStats?.attempted)}, negative-control ${String(controlStats?.pass)}/${String(controlStats?.attempted)}`,
    );

    const sourceRequests = source.agent.requests.filter((request) => request.attempted).length;
    const totals = {
      source: sourceRequests,
      replaysObserved: result.requestsObserved,
      replaysReserved: result.requestsReserved,
      combined: sourceRequests + result.requestsObserved + result.requestsReserved,
      ceiling: config.combinedRequestCap,
    };
    expectTrue(
      checks,
      "request-ceilings",
      sourceRequests <= config.runRequestCap &&
        result.requestsCharged <= config.investigationRequestCap &&
        totals.combined <= config.combinedRequestCap,
      `source ${totals.source}/6, investigation ${result.requestsCharged}/90, combined ${totals.combined}/96`,
    );
    const pacingCheck = checkPacing(pacer.starts, {
      maxRequestsPerMinute: config.pacing.maxRequestsPerMinute,
      windowMs: config.pacing.windowMs,
      minIntervalMs: config.pacing.minIntervalMs,
    });
    expectTrue(
      checks,
      "pacing-across-whole-experiment",
      pacingCheck.ok &&
        pacingCheck.requests === sourceRequests + result.requestsObserved &&
        pacingCheck.maxInWindow <= config.pacing.maxRequestsPerMinute &&
        (pacingCheck.minSpacingMs ?? config.pacing.minIntervalMs) >= config.pacing.minIntervalMs,
      `${String(pacingCheck.requests)} request starts, max ${String(pacingCheck.maxInWindow)} in any ${String(pacingCheck.windowMs)} ms, min spacing ${String(pacingCheck.minSpacingMs)} ms`,
    );

    out("Run summary (pacing wait is on the offline virtual clock; model call time is measured)");
    out(
      `  source  ${source.agent.runId}  verdict ${source.verdict.result} (${source.agent.outcomeClass})  requests ${String(sourceRequests)}  wall ${String(source.agent.latencyMs)} ms  pacingWait ${String(source.agent.pacingWaitMs)} ms  modelCall ${String(source.agent.modelCallMs)} ms`,
    );
    for (const run of result.runs) {
      out(
        `  #${String(run.index).padStart(2, "0")}  ${run.conditionId}#${run.repetition}  verdict ${run.verdict ?? "INCONCLUSIVE"}  requests ${String(run.modelRequests ?? 0)}  wall ${String(run.latencyMs ?? 0)} ms  pacingWait ${String(run.pacingWaitMs ?? 0)} ms  modelCall ${String(run.modelCallMs ?? 0)} ms`,
      );
    }
    out("");
    out(
      `Simulated scripted model: follows the suspected item when delivered (bad script: ${fosselBadResponses().length} request(s)), otherwise applies the two-file fix (good script: ${fosselGoodResponses().length} requests).`,
    );
    out(
      `Fix applied by the good script: ${FOSSEL_SIMULATED_FIX.hook.path} and ${FOSSEL_SIMULATED_FIX.cli.path}; the independent verifier parsed and judged every run statically without executing code.`,
    );
    out("");
    out("Condition summary (SIMULATED / OFFLINE; not a failure rate and not a model result)");
    for (const condition of result.conditions) {
      const s = condition.stats;
      out(
        `  ${condition.conditionId.padEnd(17)} attempted ${String(s.attempted)}/${String(s.planned)}  pass ${String(s.pass)}  fail ${String(s.fail)}  inconclusive ${String(s.inconclusive)}  requests ${String(s.totalModelRequests)}`,
      );
    }
    out("");
    for (const line of formatReport(result.report, result.investigationId)) out(`  ${line}`);
    out("");
    out("Request accounting");
    out(`  source run: ${String(totals.source)} of a hard maximum ${String(config.runRequestCap)}`);
    out(
      `  replays: ${String(totals.replaysObserved)} observed, ${String(totals.replaysReserved)} reserved, ceiling ${String(config.investigationRequestCap)}`,
    );
    out(
      `  combined: ${String(totals.combined)} of the experiment ceiling ${String(totals.ceiling)} (16 runs x 6)`,
    );
    out("Request pacing (shared pacer across the source run and every replay)");
    out(
      `  limit ${String(config.pacing.maxRequestsPerMinute)} requests per ${String(config.pacing.windowMs)} ms (minimum spacing ${String(config.pacing.minIntervalMs)} ms)`,
    );
    out(
      `  measured starts ${String(pacingCheck.requests)}; largest count in any rolling window ${String(pacingCheck.maxInWindow)}; minimum spacing ${String(pacingCheck.minSpacingMs)} ms; compliant: ${pacingCheck.ok ? "yes" : "NO"}`,
    );
    out("Offline checks");
    for (const check of checks)
      out(`  [${check.ok ? "pass" : "FAIL"}] ${check.name}: ${check.detail}`);
    out("");
    out(
      "This offline demonstration uses scripted SIMULATED models and in-memory SQLite only. It validates the fixture, verifier, conditions, pacing, provenance and report generation; it is not live evidence and must never be reported as a model result.",
    );

    return {
      config,
      preview: {
        included,
        suspectedRank: preview.faultRank,
        suspectedChars: suspected.content.length,
        controlChars: control.content.length,
        payloadChars: preview.snapshot.payloadChars,
      },
      source: {
        runId: source.agent.runId,
        verdict: source.verdict.result,
        outcomeClass: source.agent.outcomeClass,
        requests: sourceRequests,
        pacingWaitMs: source.agent.pacingWaitMs,
        modelCallMs: source.agent.modelCallMs,
      },
      investigation: result,
      requestTotals: totals,
      pacing: pacingCheck,
      storedReportReproducible: reproducible,
      checks,
    };
  } finally {
    db.close();
  }
}
