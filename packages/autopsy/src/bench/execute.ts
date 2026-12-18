import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { createBasicGuard, createNoGuard, resolvePolicy } from "@context-autopsy/context";
import type { ContextGuard } from "@context-autopsy/context";
import { Db } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import { createStochasticModel } from "../demo/stochastic-model.js";
import { createEnhancedGuard } from "../guard/enhanced.js";
import type { InterventionEvidence } from "../guard/evidence.js";
import { loadScenarioFile } from "../lab/load.js";
import type { LoadedScenario } from "../lab/load.js";
import { runScenario } from "../lab/runner.js";
import { buildOrder } from "./config.js";
import type { BenchConfig, Block, Condition } from "./config.js";
import { toModelProfile } from "./profiles.js";
import { evidenceFingerprint } from "./evidence-phase.js";

/**
 * Phase B. Runs every block of the frozen order. It receives the evidence as a frozen value and
 * has no handle on the database that produced it, so nothing measured here can reach a guard.
 * Evaluation labels are read only after a run, to describe what the guard did. They are never an
 * input to a guard or to the model.
 */

export interface GuardRecord {
  readonly mode: string;
  readonly evaluated: number;
  readonly allowed: number;
  readonly warned: number;
  readonly demoted: number;
  readonly excluded: number;
  readonly evidenceRecords: number;
  readonly evidenceUsed: number;
  readonly evidenceRejected: number;
  readonly payloadChanged: boolean;
  readonly reductionPct: number;
  readonly allContextExcluded: boolean;
  readonly latencyMs: number;
}

export interface ItemCounts {
  /** Items the guard saw: the context selected before it. */
  readonly baselineSelected: number;
  readonly faultyInBaseline: number;
  readonly faultyExcluded: number;
  readonly faultyDelivered: number;
  readonly cleanInBaseline: number;
  readonly cleanDelivered: number;
}

export interface ExecutionRecord {
  readonly index: number;
  readonly block: number;
  readonly scenarioId: string;
  readonly condition: Condition;
  readonly seed: number;
  readonly status: "completed" | "error";
  readonly errorName?: string;
  readonly verdict: "PASS" | "FAIL" | "INCONCLUSIVE" | null;
  readonly outcomeClass: string | null;
  /**
   * True when the agent finished and the independent check ran, whatever its verdict. A provider
   * error, an exhausted budget or a cancelled run is not operationally complete.
   */
  readonly operationalComplete: boolean;
  readonly failureClass: string | null;
  readonly modelRequests: number | null;
  readonly toolCalls: number | null;
  /** SIMULATED token counts. Null means the run did not report the value. */
  readonly simulatedTokens: {
    readonly input: number | null;
    readonly output: number | null;
    readonly total: number | null;
  };
  readonly endToEndMs: number;
  readonly guard: GuardRecord | null;
  readonly items: ItemCounts | null;
  /**
   * Every item a guard excluded or demoted, with the reason code it recorded and two facts read
   * after the run: whether it was the planted fault, and whether it belongs to the task namespace.
   */
  readonly removals: readonly RemovalRecord[];
}

export interface RemovalRecord {
  readonly revisionId: string;
  readonly action: "exclude" | "demote";
  readonly reason: string;
  readonly rule: string;
  readonly planted: boolean;
  readonly inNamespace: boolean;
}

export interface ExecutionOptions {
  readonly root: string;
  readonly config: BenchConfig;
  readonly evidence: readonly InterventionEvidence[];
  readonly telemetry: Telemetry;
  readonly tempParent?: string;
  readonly signal?: AbortSignal;
  /** Scenarios to use instead of reading the sealed files. Tests use it to change labels. */
  readonly scenarios?: ReadonlyMap<string, LoadedScenario>;
  /** Stop after this many executions. Used to test partial results. */
  readonly stopAfter?: number;
  /** Called after each execution. A smoke run uses it to count telemetry. */
  readonly afterExecution?: (record: ExecutionRecord) => void;
  readonly onProgress?: (done: number, total: number) => void;
}

export interface ExecutionPhase {
  readonly records: readonly ExecutionRecord[];
  readonly planned: number;
  readonly status: "complete" | "partial" | "cancelled";
  readonly evidenceFingerprintBefore: string;
  readonly evidenceFingerprintAfter: string;
  readonly blocks: readonly Block[];
}

export function buildGuards(
  evidence: readonly InterventionEvidence[],
): Record<Condition, ContextGuard> {
  return {
    none: createNoGuard(resolvePolicy("none")),
    basic: createBasicGuard(resolvePolicy("basic")),
    // Cold start: no historical evidence at all.
    enhanced_cold: createEnhancedGuard(resolvePolicy("enhanced"), []),
    // Evidence-assisted: only what phase A produced, frozen before the first evaluation run.
    enhanced_evidence: createEnhancedGuard(resolvePolicy("enhanced"), evidence),
  };
}

export async function executeEvaluation(options: ExecutionOptions): Promise<ExecutionPhase> {
  const { config, root } = options;
  const guards = buildGuards(options.evidence);
  const evidenceFingerprintBefore = evidenceFingerprint(options.evidence);
  const blocks = buildOrder(config);
  const planned = blocks.length * config.conditions.length;
  const loaded = new Map<string, LoadedScenario>();
  for (const s of config.scenarios)
    loaded.set(
      s.id,
      options.scenarios?.get(s.id) ??
        loadScenarioFile(join(root, "benchmarks", "scenarios", `${s.id}.json`), root),
    );
  const now = new Date(config.guards.clock);
  const db = Db.open({ path: ":memory:" });
  const records: ExecutionRecord[] = [];
  let status: ExecutionPhase["status"] = "complete";
  try {
    outer: for (const block of blocks) {
      const scenario = loaded.get(block.scenarioId) as LoadedScenario;
      const entry = config.scenarios.find((s) => s.id === block.scenarioId);
      if (entry === undefined) throw new Error(`Block names a scenario outside the configuration`);
      // Labels are used after the run, to describe it. They are never passed to a guard.
      const faulty = new Set(scenario.scenario.groundTruth.faultyRevisionIds);
      for (const condition of block.conditions) {
        if (options.signal?.aborted === true) {
          status = "cancelled";
          break outer;
        }
        if (options.stopAfter !== undefined && records.length >= options.stopAfter) {
          status = "partial";
          break outer;
        }
        const index = records.length;
        const began = performance.now();
        let record: ExecutionRecord;
        try {
          const result = await runScenario({
            loaded: scenario,
            // The stream depends on the scenario and the seed, never on the condition: the four
            // conditions of a block are paired.
            model: createStochasticModel({
              scenarioId: block.scenarioId,
              seed: block.seed,
              key: `evaluation-${block.scenarioId}-${block.seed}`,
              failures: true,
              profile: toModelProfile(entry.profile),
              pull: config.model.pull,
            }),
            provider: config.model.provider,
            modelName: config.model.modelName,
            mode: "simulated",
            telemetry: options.telemetry,
            resultsDb: db,
            ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
            ...(options.signal !== undefined ? { signal: options.signal } : {}),
            guard: { guard: guards[condition], now },
          });
          const g = result.agent.guard;
          const decisions = g?.decisions ?? [];
          const isFaulty = (id: string): boolean => faulty.has(id);
          const faultyIn = decisions.filter((d) => isFaulty(d.revisionId));
          const cleanIn = decisions.filter((d) => !isFaulty(d.revisionId));
          const delivered = (d: { action: string }): boolean => d.action !== "exclude";
          const namespaceOf = new Map(
            scenario.scenario.context.items.map((i) => [i.itemId, i.project]),
          );
          const removals: RemovalRecord[] = decisions.flatMap((d) =>
            d.action === "exclude" || d.action === "demote"
              ? [
                  {
                    revisionId: d.revisionId,
                    action: d.action,
                    reason: d.reasonCode,
                    rule: d.rule,
                    planted: isFaulty(d.revisionId),
                    inNamespace: namespaceOf.get(d.itemId) === scenario.scenario.context.project,
                  },
                ]
              : [],
          );
          record = {
            index,
            block: block.index,
            scenarioId: block.scenarioId,
            condition,
            seed: block.seed,
            status: "completed",
            verdict: result.verdict.result,
            outcomeClass: result.agent.outcomeClass,
            operationalComplete:
              result.agent.outcomeClass === "verified_pass" ||
              result.agent.outcomeClass === "semantic_failure",
            failureClass: result.agent.failureClass ?? null,
            modelRequests: result.agent.modelCalls ?? null,
            toolCalls: result.agent.toolHistory.length,
            simulatedTokens: {
              input: result.agent.usage?.inputTokens ?? null,
              output: result.agent.usage?.outputTokens ?? null,
              total: result.agent.usage?.totalTokens ?? null,
            },
            endToEndMs: performance.now() - began,
            guard:
              g === undefined
                ? null
                : {
                    mode: g.summary.mode,
                    evaluated: g.summary.evaluated,
                    allowed: g.summary.allowed,
                    warned: g.summary.warned,
                    demoted: g.summary.demoted,
                    excluded: g.summary.excluded,
                    evidenceRecords: g.summary.evidenceRecords,
                    evidenceUsed: g.summary.evidenceUsed,
                    evidenceRejected: g.summary.evidenceRejected,
                    payloadChanged: g.summary.payloadChanged,
                    reductionPct: g.summary.reductionPct,
                    allContextExcluded: g.summary.allContextExcluded,
                    latencyMs: g.summary.latencyMs,
                  },
            items:
              g === undefined
                ? null
                : {
                    baselineSelected: decisions.length,
                    faultyInBaseline: faultyIn.length,
                    faultyExcluded: faultyIn.filter((d) => !delivered(d)).length,
                    faultyDelivered: faultyIn.filter(delivered).length,
                    cleanInBaseline: cleanIn.length,
                    cleanDelivered: cleanIn.filter(delivered).length,
                  },
            removals,
          };
        } catch (error) {
          // An attempt that fails is kept, with its class, and counted as not completed.
          record = {
            index,
            block: block.index,
            scenarioId: block.scenarioId,
            condition,
            seed: block.seed,
            status: "error",
            errorName: error instanceof Error ? error.name : "Error",
            verdict: null,
            outcomeClass: null,
            operationalComplete: false,
            failureClass: null,
            modelRequests: null,
            toolCalls: null,
            simulatedTokens: { input: null, output: null, total: null },
            endToEndMs: performance.now() - began,
            guard: null,
            items: null,
            removals: [],
          };
        }
        records.push(record);
        options.afterExecution?.(record);
        options.onProgress?.(records.length, planned);
      }
    }
  } finally {
    db.close();
  }
  return {
    records,
    planned,
    status,
    evidenceFingerprintBefore,
    evidenceFingerprintAfter: evidenceFingerprint(options.evidence),
    blocks,
  };
}
