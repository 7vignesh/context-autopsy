import { assembleContext, traceExposure } from "@context-autopsy/context";
import type { AssemblySnapshot, Exposure, RetrievalResult } from "@context-autopsy/context";
import { ContextRepository, Db, SqliteContextProvider } from "@context-autopsy/storage";
import type { Scenario } from "./scenario.js";

export interface ContextPreview {
  readonly retrieval: RetrievalResult;
  readonly snapshot: AssemblySnapshot;
  /** How far each planted revision gets before any model is involved: never past `selected`. */
  readonly exposure: Exposure;
  /** The retrieval rank of the first planted revision, if it was retrieved. */
  readonly faultRank: number | undefined;
}

/**
 * Runs the real retrieval and assembly for a scenario without a model. It lets an author, and
 * the tests, check that the planted item is actually retrieved and selected where the scenario
 * says it must be, so a run cannot silently test nothing.
 */
export async function previewContext(scenario: Scenario): Promise<ContextPreview> {
  const db = Db.open({ path: ":memory:" });
  try {
    const repository = new ContextRepository(db);
    for (const item of scenario.context.items)
      repository.createItem(item, new Date(item.createdAt ?? 0));
    const provider = new SqliteContextProvider({
      repository,
      enabledSyntheticCorpora: scenario.context.enabledSyntheticCorpora,
    });
    const retrieval = await provider.retrieve({
      project: scenario.context.project,
      query: scenario.retrieval.query ?? scenario.task.instructions.slice(0, 500),
      topK: scenario.retrieval.topK,
      includeProjects: scenario.retrieval.includeProjects,
    });
    const snapshot = assembleContext({
      runId: "preview",
      taskInstructions: scenario.task.instructions,
      retrieval,
      config: JSON.parse(JSON.stringify(scenario.selection)) as Record<string, never>,
    });
    const exposure = traceExposure({
      revisionIds: scenario.groundTruth.faultyRevisionIds,
      retrieval,
      snapshot,
      requests: [],
    });
    const first = scenario.groundTruth.faultyRevisionIds[0];
    const faultRank = retrieval.candidates.find((c) => c.revision.revisionId === first)?.rank;
    return { retrieval, snapshot, exposure, faultRank };
  } finally {
    db.close();
  }
}
