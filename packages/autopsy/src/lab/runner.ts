import { createHash } from "node:crypto";
import { traceExposure } from "@context-autopsy/context";
import type { AssemblySnapshot } from "@context-autopsy/context";
import { Workspace, runAgentTask } from "@context-autopsy/agent";
import type {
  AgentExecutionResult,
  AgentModel,
  FixtureVerification,
  GuardOptions,
  RequestPacer,
} from "@context-autopsy/agent";
import {
  ContextRepository,
  Db,
  SqliteContextProvider,
  SqliteLabStore,
  SqliteProvenanceStore,
} from "@context-autopsy/storage";
import type { StoredExecution } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import { inconclusiveVerdict, verify } from "@context-autopsy/verifier";
import type { Verdict } from "@context-autopsy/verifier";
import type { LoadedScenario } from "./load.js";
import { ScenarioError } from "./load.js";
import { effectiveBudgets, experimentalProtocolBudgets } from "./budgets.js";
import type { BudgetCaps, ExperimentalProtocolBudget } from "./budgets.js";
import { describeAgentReport } from "./report.js";
import type { AgentReport } from "./report.js";

export type RunMode = "simulated" | "live";

export interface RunScenarioOptions {
  readonly loaded: LoadedScenario;
  readonly model: AgentModel;
  readonly provider: string;
  readonly modelName: string;
  /** `simulated` means the model is a script written by a person. It is never a real model result. */
  readonly mode: RunMode;
  readonly telemetry: Telemetry;
  /** Where runs, provenance, executions and verdicts are stored. Not where the corpus is seeded. */
  readonly resultsDb: Db;
  /**
   * Caps on top of the scenario budgets. The run uses the lower of each. Invalid caps are rejected
   * before any request is made. Cannot be combined with experimentalProtocolBudget.
   */
  readonly budgetCaps?: BudgetCaps;
  /**
   * Experimental-only budget override for an explicitly versioned protocol. It is never available
   * to normal scenarios, replays or benchmarks, which keep the historical six-request ceiling.
   */
  readonly experimentalProtocolBudget?: ExperimentalProtocolBudget;
  /**
   * Deliver this snapshot unchanged instead of retrieving. Used by replays. Ground-truth fault
   * IDs are then neither tracked nor stored: a replay never sees them.
   */
  readonly fixedContext?: { readonly snapshot: AssemblySnapshot };
  /**
   * Run a context guard on the retrieved context. The guard sees the delivered text and item
   * metadata, never the scenario or its ground truth. The run mode decides which kind of replay
   * evidence the guard may use. Cannot be combined with `fixedContext`.
   */
  readonly guard?: {
    readonly guard: GuardOptions["guard"];
    readonly taskScopes?: readonly string[];
    readonly now?: Date;
  };
  /** Operator-defined write scope for the model. Omitted keeps the workspace-wide writable default. */
  readonly writeScope?: readonly string[];
  /**
   * Optional shared pacer applied at the model-request boundary. Omitted by default: no pacing,
   * no change to the scenario budgets or timeout.
   */
  readonly pacing?: RequestPacer;
  readonly runId?: string;
  readonly conversationId?: string;
  readonly signal?: AbortSignal;
  readonly tempParent?: string;
}

export interface ScenarioRunResult {
  readonly scenarioId: string;
  readonly mode: RunMode;
  readonly agent: AgentExecutionResult;
  readonly verdict: Verdict;
  readonly originalFiles: Readonly<Record<string, string>>;
  /** The limits the run actually used: the lower of the scenario budgets and any caps. */
  readonly effectiveBudgets: ReturnType<typeof effectiveBudgets>;
  /** What the agent did and said. Recorded for context. It is never verification evidence. */
  readonly agentReport: AgentReport;
  /** Stored execution and verdict. Undefined if the run could not be recorded. */
  readonly stored: StoredExecution | undefined;
}

/**
 * Runs one scenario with the existing retrieval, assembly, agent runtime and provenance, then
 * judges the final workspace with the independent verifier.
 *
 * The corpus is seeded into a private in-memory database that is discarded afterwards. The
 * ground truth is used only for tracking exposure and for the verifier. It is never passed to
 * the model, to retrieval, or to the assembly.
 */
export async function runScenario(options: RunScenarioOptions): Promise<ScenarioRunResult> {
  const { scenario, fixtureDir } = options.loaded;
  // Fails before any workspace, database or model request if a cap or protocol budget is invalid.
  if (options.experimentalProtocolBudget !== undefined && options.budgetCaps !== undefined) {
    throw new ScenarioError(
      "invalid",
      "experimentalProtocolBudget cannot be combined with budgetCaps",
    );
  }
  const budgets =
    options.experimentalProtocolBudget === undefined
      ? effectiveBudgets(scenario.budgets, options.budgetCaps)
      : experimentalProtocolBudgets(options.experimentalProtocolBudget);
  const startedAt = new Date().toISOString();

  const baseline = await Workspace.create(
    fixtureDir,
    options.tempParent === undefined ? {} : { tempParent: options.tempParent },
  );
  const originalFiles = await baseline.snapshot();
  await baseline.dispose();

  const corpusDb = Db.open({ path: ":memory:" });
  try {
    const repository = new ContextRepository(corpusDb);
    for (const item of scenario.context.items)
      repository.createItem(item, new Date(item.createdAt ?? 0));
    const provider = new SqliteContextProvider({
      repository,
      enabledSyntheticCorpora: scenario.context.enabledSyntheticCorpora,
    });
    const provenance = new SqliteProvenanceStore(options.resultsDb);
    const labStore = new SqliteLabStore(options.resultsDb);

    let verdict: Verdict | undefined;
    let verificationMs: number | undefined;
    const verifyFiles = (files: Readonly<Record<string, string>>): FixtureVerification => {
      const began = performance.now();
      verdict = verify(scenario.groundTruth.verification, originalFiles, files);
      verificationMs = performance.now() - began;
      const primary = verdict.failureCategories[0];
      return {
        passed: verdict.result === "PASS",
        checks: Object.fromEntries(verdict.checks.map((c) => [c.id, c.outcome === "pass"])),
        detail: {
          result: verdict.result,
          checksPassed: verdict.passed,
          checksFailed: verdict.failed,
          ...(primary !== undefined ? { primaryCategory: primary } : {}),
          verifierVersion: verdict.verifierVersion,
        },
      };
    };

    const agent = await runAgentTask({
      task: { instructions: scenario.task.instructions, fixtureDir },
      model: options.model,
      provider: options.provider,
      modelName: options.modelName,
      telemetry: options.telemetry,
      limits: budgets,
      ...(options.fixedContext !== undefined
        ? { fixedContext: options.fixedContext }
        : {
            context: {
              provider,
              project: scenario.context.project,
              ...(scenario.retrieval.query !== undefined
                ? { query: scenario.retrieval.query }
                : {}),
              topK: scenario.retrieval.topK,
              includeProjects: scenario.retrieval.includeProjects,
              selection: JSON.parse(JSON.stringify(scenario.selection)) as Record<string, never>,
            },
          }),
      provenance,
      ...(options.guard !== undefined
        ? {
            guard: {
              guard: options.guard.guard,
              executionMode: options.mode,
              taskHash: createHash("sha256").update(scenario.task.instructions).digest("hex"),
              ...(options.guard.taskScopes !== undefined
                ? { taskScopes: options.guard.taskScopes }
                : {}),
              ...(options.guard.now !== undefined ? { now: options.guard.now } : {}),
            },
          }
        : {}),
      ...(options.fixedContext === undefined
        ? { trackRevisionIds: scenario.groundTruth.faultyRevisionIds }
        : {}),
      lab: { family: scenario.family, scenarioId: scenario.telemetryId },
      verify: verifyFiles,
      ...(options.writeScope !== undefined ? { writeScope: options.writeScope } : {}),
      ...(options.pacing !== undefined ? { pacing: options.pacing } : {}),
      ...(options.runId !== undefined ? { runId: options.runId } : {}),
      ...(options.conversationId !== undefined ? { conversationId: options.conversationId } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
    });

    // No verdict means the agent never produced a workspace to judge: the run did not finish, or
    // a provider or infrastructure error stopped it. That is never reported as a semantic result.
    const finalVerdict =
      verdict ??
      inconclusiveVerdict(
        `run did not reach verification (${agent.failureClass ?? agent.stopReason})`,
      );

    const replay = options.fixedContext !== undefined;
    const faultIds = replay ? [] : scenario.groundTruth.faultyRevisionIds;
    const exposure =
      agent.exposure ??
      traceExposure({
        revisionIds: faultIds,
        retrieval: undefined,
        snapshot: undefined,
        requests: [],
      });
    let stored: StoredExecution | undefined;
    if (provenance.getRun(agent.runId) !== undefined) {
      const executionId = labStore.recordExecution(
        {
          runId: agent.runId,
          scenarioId: scenario.id,
          telemetryId: scenario.telemetryId,
          family: scenario.family,
          controlOf: scenario.control.controlFor,
          scenarioHash: scenario.hashes.scenario,
          fixtureHash: scenario.fixture.hash,
          mode: options.mode,
          startedAt,
          finishedAt: new Date().toISOString(),
          outcomeClass: agent.outcomeClass,
          faultExposure: faultIds.length === 0 ? "none" : (exposure.furthest ?? "none"),
          faultAttempted: exposure.attempted,
          faultyRevisionIds: faultIds,
          retrieval: {
            ...scenario.retrieval,
            project: scenario.context.project,
            enabledSyntheticCorpora: scenario.context.enabledSyntheticCorpora,
          },
          selection: scenario.selection,
          budgets,
          writeScope: options.writeScope,
          pacingWaitMs: agent.pacingWaitMs,
          modelCallMs: agent.modelCallMs,
        },
        {
          verifierVersion: finalVerdict.verifierVersion,
          result: finalVerdict.result,
          checks: finalVerdict.checks,
          failureCategories: finalVerdict.failureCategories,
          passed: finalVerdict.passed,
          failed: finalVerdict.failed,
          errored: finalVerdict.errored,
          verificationMs,
          inconclusiveReason: finalVerdict.inconclusiveReason,
        },
      );
      stored = labStore.getExecution(executionId);
    }

    return {
      scenarioId: scenario.id,
      mode: options.mode,
      agent,
      verdict: finalVerdict,
      originalFiles,
      effectiveBudgets: budgets,
      agentReport: describeAgentReport(agent),
      stored,
    };
  } finally {
    corpusDb.close();
  }
}
