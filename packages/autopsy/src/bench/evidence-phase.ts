import { Db, SqliteInvestigationStore } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import { createStochasticModel } from "../demo/stochastic-model.js";
import { loadGuardEvidence } from "../guard/evidence.js";
import type { InterventionEvidence } from "../guard/evidence.js";
import { effectiveBudgets } from "../lab/budgets.js";
import { loadScenarioFile } from "../lab/load.js";
import type { LoadedScenario } from "../lab/load.js";
import { runScenario } from "../lab/runner.js";
import { canonicalJson, sha256Hex } from "../lab/scenario.js";
import { conductInvestigation } from "../replay/conduct.js";
import { createStoreSink } from "../replay/persist.js";
import { ReplayError, loadHistoricalSource } from "../replay/source.js";
import type { ReplayTarget } from "../replay/source.js";
import { metadataFromCorpus, rankCandidates } from "../replay/suspicion.js";
import { join } from "node:path";
import type { BenchConfig } from "./config.js";
import { toModelProfile } from "./profiles.js";

/**
 * Phase A. Produces the historical replay evidence the evidence-assisted guard may read. It runs
 * before any evaluation sample, with its own seeds and its own random streams, in its own
 * database. The benchmark never writes to that database again. Nothing here reads a result of
 * the evaluation phase, and nothing in the evaluation phase can change what was produced here.
 */

export interface SourceAttempt {
  readonly seed: number;
  readonly verdict: string;
  readonly outcomeClass: string;
  readonly usedAsSource: boolean;
}

export interface InvestigationRecord {
  readonly seed: number;
  readonly state: string;
  readonly conclusion: string;
  readonly comparable: boolean;
  readonly plannedRuns: number;
  readonly requestsObserved: number;
  /** Offline only: what the report concluded about the planted item, if it was tested. */
  readonly plantedItemEvidence: string | undefined;
}

export interface EvidenceScenarioRecord {
  readonly scenarioId: string;
  readonly status: "investigated" | "no_failing_source" | "no_candidates" | "error";
  /** Every attempt to find a failing original run, in order. None is dropped. */
  readonly sourceAttempts: readonly SourceAttempt[];
  /** The ranking the investigation used. It never saw a label. */
  readonly ranking: readonly { readonly revisionId: string; readonly score: number }[];
  /** Offline only: the 1-based rank of the planted item, compared with the label afterwards. */
  readonly plantedRank: number | undefined;
  readonly investigations: readonly InvestigationRecord[];
  readonly executions: number;
  readonly errorName?: string;
}

export interface EvidencePhase {
  readonly scenarios: readonly EvidenceScenarioRecord[];
  /** Frozen: the evaluation phase receives exactly this and nothing else from phase A. */
  readonly evidence: readonly InterventionEvidence[];
  readonly fingerprint: string;
  readonly executions: number;
  readonly cancelled: boolean;
}

/**
 * A fingerprint of what the guard can read. It uses the content of each record and leaves out
 * identifiers that differ from one process to the next, so two executions of one configuration
 * give the same value.
 */
export function evidenceFingerprint(evidence: readonly InterventionEvidence[]): string {
  const rows = evidence
    .map((e) => ({
      target: e.targetRevisionId,
      hash: e.targetContentHash,
      type: e.interventionType,
      project: e.project,
      task: e.taskHash,
      kind: e.evidenceKind,
      integrity: e.integrity,
      state: e.state,
      comparable: e.comparable,
      compared: e.conditionsCompared,
      baseline: e.baseline,
      intervention: e.intervention,
      reported: e.reportedEvidence,
    }))
    .map((r) => canonicalJson(r))
    .sort();
  return sha256Hex(rows.join("\n"));
}

/** Deeply freezes the evidence so that no later code can change what the guard reads. */
export function freezeEvidence(evidence: readonly InterventionEvidence[]): InterventionEvidence[] {
  return evidence.map((e) =>
    Object.freeze({
      ...e,
      baseline: Object.freeze({ ...e.baseline }),
      intervention: Object.freeze({ ...e.intervention }),
    }),
  );
}

export interface EvidencePhaseOptions {
  readonly root: string;
  readonly config: BenchConfig;
  readonly telemetry: Telemetry;
  readonly tempParent?: string;
  readonly signal?: AbortSignal;
  /** Scenarios to use instead of reading the sealed files. Tests use it to change labels. */
  readonly scenarios?: ReadonlyMap<string, LoadedScenario>;
  readonly onProgress?: (line: string) => void;
}

export async function generateEvidence(options: EvidencePhaseOptions): Promise<EvidencePhase> {
  const { config, root } = options;
  const db = Db.open({ path: ":memory:" });
  const store = new SqliteInvestigationStore(db);
  const aborted = (): boolean => options.signal?.aborted === true;
  const scenarios: EvidenceScenarioRecord[] = [];
  let executions = 0;
  let cancelled = false;
  try {
    for (const entry of config.scenarios.filter((s) => !s.control)) {
      if (aborted()) {
        cancelled = true;
        break;
      }
      const loaded: LoadedScenario =
        options.scenarios?.get(entry.id) ??
        loadScenarioFile(join(root, "benchmarks", "scenarios", `${entry.id}.json`), root);
      const profile = toModelProfile(entry.profile);
      const model = (seed: number, key: string) =>
        createStochasticModel({
          scenarioId: entry.id,
          seed,
          key,
          failures: false,
          profile,
          pull: config.model.pull,
        });
      const common = {
        telemetry: options.telemetry,
        resultsDb: db,
        ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      };
      const target: ReplayTarget = {
        provider: config.model.provider,
        modelName: config.model.modelName,
        mode: "simulated",
        budgets: effectiveBudgets(loaded.scenario.budgets),
      };
      const attempts: SourceAttempt[] = [];
      let sourceRunId: string | undefined;
      let count = 0;
      try {
        for (const seed of config.seeds.evidenceSources) {
          if (sourceRunId !== undefined) break;
          if (aborted()) break;
          const run = await runScenario({
            ...common,
            loaded,
            model: model(seed, `evidence-source-${entry.id}-${seed}`),
            provider: config.model.provider,
            modelName: config.model.modelName,
            mode: "simulated",
          });
          count += 1;
          const usable =
            run.verdict.result === "FAIL" && run.agent.outcomeClass === "semantic_failure";
          attempts.push({
            seed,
            verdict: run.verdict.result,
            outcomeClass: run.agent.outcomeClass,
            usedAsSource: usable,
          });
          if (usable) sourceRunId = run.agent.runId;
        }
        if (aborted()) cancelled = true;
        if (sourceRunId === undefined) {
          scenarios.push({
            scenarioId: entry.id,
            status: "no_failing_source",
            sourceAttempts: attempts,
            ranking: [],
            plantedRank: undefined,
            investigations: [],
            executions: count,
          });
          executions += count;
          options.onProgress?.(
            `  evidence ${entry.id}: no failing original run in ${attempts.length} attempts`,
          );
          continue;
        }
        const source = loadHistoricalSource({
          resultsDb: db,
          loaded,
          runId: sourceRunId,
          target,
        }).source;
        const ranking = rankCandidates({
          items: source.items,
          taskProject: loaded.scenario.context.project,
          metadata: metadataFromCorpus(loaded.scenario.context.items),
          referenceTime:
            loaded.scenario.context.items
              .map((i) => i.createdAt ?? "")
              .sort()
              .at(-1) ?? source.finishedAt,
          failedObservations: source.failedObservations,
        });
        const ranked = ranking.candidates.map((c) => ({
          revisionId: c.revisionId,
          score: Math.round(c.score * 1000) / 1000,
        }));
        // Evaluation labels are read here only to score the ranking afterwards. They are not an input.
        const planted = new Set(loaded.scenario.groundTruth.faultyRevisionIds);
        const plantedIndex = ranked.findIndex((r) => planted.has(r.revisionId));
        const investigations: InvestigationRecord[] = [];
        let noCandidates = false;
        for (const seed of config.seeds.evidenceInvestigations) {
          if (aborted()) {
            cancelled = true;
            break;
          }
          try {
            const reps = config.evidence.repetitions;
            const result = await conductInvestigation({
              ...common,
              loaded,
              sourceRunId,
              target,
              repetitions: reps,
              seed: String(seed),
              topCandidates: config.evidence.topCandidates,
              maxTotalRequests:
                (config.evidence.topCandidates + 1) * reps * target.budgets.maxModelCalls,
              createModel: (run) =>
                model(seed, `evidence-investigation-${entry.id}-${seed}-${run.index}`),
              sink: createStoreSink(store),
            });
            count += result.runs.filter((r) => r.replayRunId !== undefined).length;
            const plantedRow = result.report.interventions.find(
              (i) => i.targetRevisionId !== undefined && planted.has(i.targetRevisionId),
            );
            investigations.push({
              seed,
              state: result.state,
              conclusion: result.report.conclusion,
              comparable: result.comparability.comparable,
              plannedRuns: result.plan.plannedRuns,
              requestsObserved: result.requestsObserved,
              plantedItemEvidence: plantedRow?.evidence,
            });
          } catch (error) {
            if (error instanceof ReplayError && error.code === "invalid_input") {
              noCandidates = true;
              break;
            }
            throw error;
          }
        }
        executions += count;
        scenarios.push({
          scenarioId: entry.id,
          status: noCandidates ? "no_candidates" : "investigated",
          sourceAttempts: attempts,
          ranking: ranked.slice(0, 5),
          plantedRank: plantedIndex < 0 ? undefined : plantedIndex + 1,
          investigations,
          executions: count,
        });
        options.onProgress?.(
          `  evidence ${entry.id}: ${investigations.length} investigation(s) from a failing run found in ${attempts.length} attempt(s)`,
        );
      } catch (error) {
        executions += count;
        scenarios.push({
          scenarioId: entry.id,
          status: "error",
          sourceAttempts: attempts,
          ranking: [],
          plantedRank: undefined,
          investigations: [],
          executions: count,
          errorName: error instanceof Error ? error.name : "Error",
        });
      }
    }
    const evidence = freezeEvidence(loadGuardEvidence(db));
    return {
      scenarios,
      evidence: Object.freeze(evidence) as InterventionEvidence[],
      fingerprint: evidenceFingerprint(evidence),
      executions,
      cancelled,
    };
  } finally {
    db.close();
  }
}
