import { randomUUID } from "node:crypto";
import {
  RETRIEVAL_ALGORITHM,
  RETRIEVAL_ALGORITHM_VERSION,
  createRevision,
  rankRevisions,
} from "@context-autopsy/context";
import type {
  AssemblySnapshot,
  ContextItemInput,
  GuardExecutionRecord,
  ContextItemRevision,
  ContextProvider,
  ProvenanceStore,
  RequestRecord,
  RequestTransition,
  RetrievalRequest,
  RetrievalResult,
  RunFinish,
  RunRecord,
  ToolExecutionRow,
} from "@context-autopsy/context";

export { quotaError, scriptedModel } from "./simulated-model.js";
export type { ScriptedResponse } from "./simulated-model.js";
/** An in-memory stand-in for the SQLite store, so agent tests do not depend on the storage package. */
export class InMemoryProvenanceStore implements ProvenanceStore {
  readonly runs: RunRecord[] = [];
  readonly finishes: RunFinish[] = [];
  readonly retrievals: { runId: string; retrieval: RetrievalResult }[] = [];
  readonly snapshots: AssemblySnapshot[] = [];
  readonly requests: RequestRecord[] = [];
  readonly transitions: RequestTransition[] = [];
  readonly toolExecutions: { runId: string; rows: readonly ToolExecutionRow[] }[] = [];
  readonly guardExecutions: GuardExecutionRecord[] = [];
  /** Make a method throw, to test that provenance failures stop the run. */
  failOn:
    | "startRun"
    | "prepareRequest"
    | "transitionRequest"
    | "recordSnapshot"
    | "recordGuardExecution"
    | undefined;

  private maybeFail(method: NonNullable<InMemoryProvenanceStore["failOn"]>): void {
    if (this.failOn === method) throw new Error(`injected ${method} failure with SECRET-DETAIL`);
  }
  startRun(run: RunRecord): void {
    this.maybeFail("startRun");
    this.runs.push(run);
  }
  finishRun(finish: RunFinish): void {
    this.finishes.push(finish);
  }
  recordRetrieval(runId: string, retrieval: RetrievalResult): void {
    this.retrievals.push({ runId, retrieval });
  }
  recordSnapshot(snapshot: AssemblySnapshot): void {
    this.maybeFail("recordSnapshot");
    this.snapshots.push(snapshot);
  }
  prepareRequest(request: RequestRecord): void {
    this.maybeFail("prepareRequest");
    this.requests.push(request);
  }
  transitionRequest(transition: RequestTransition): void {
    this.maybeFail("transitionRequest");
    this.transitions.push(transition);
  }
  recordGuardExecution(record: GuardExecutionRecord): void {
    this.maybeFail("recordGuardExecution");
    this.guardExecutions.push(record);
  }
  recordToolExecutions(runId: string, rows: readonly ToolExecutionRow[]): void {
    this.toolExecutions.push({ runId, rows });
  }
  /** Final status of each request of a run, in request order. */
  statuses(runId: string): { index: number; status: string; attempted: boolean }[] {
    return this.requests
      .filter((r) => r.runId === runId)
      .map((request) => {
        const own = this.transitions.filter((t) => t.requestId === request.requestId);
        return {
          index: request.requestIndex,
          status: own.at(-1)?.status ?? "prepared",
          attempted: own.some((t) => t.status === "attempted"),
        };
      });
  }
}

/** A context provider over a fixed list of revisions. It uses the same ranking as the real one. */
export function staticProvider(
  revisions: readonly ContextItemRevision[],
  options: { throws?: boolean } = {},
): ContextProvider {
  return {
    name: "static-test",
    async retrieve(request: RetrievalRequest): Promise<RetrievalResult> {
      if (options.throws === true) throw new Error("provider exploded with SECRET-DETAIL");
      const pool = revisions.filter((r) => r.project === request.project);
      const ranking = rankRevisions(request.query, pool, request.topK ?? 5);
      return {
        retrievalId: `ret_${randomUUID()}`,
        algorithm: RETRIEVAL_ALGORITHM,
        algorithmVersion: RETRIEVAL_ALGORITHM_VERSION,
        project: request.project,
        projects: [request.project],
        query: request.query,
        topK: request.topK ?? 5,
        retrievedAt: new Date().toISOString(),
        durationMs: 1,
        considered: ranking.considered,
        candidates: ranking.candidates,
        deduplicated: ranking.deduplicated,
      };
    },
  };
}

export function memoryRevision(
  input: Partial<ContextItemInput> & { content: string },
): ContextItemRevision {
  return createRevision({
    sourceType: "documentation",
    sourceRef: "docs/x.md",
    project: "notes-demo",
    ...input,
  });
}
