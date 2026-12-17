import { randomUUID } from "node:crypto";
import {
  RETRIEVAL_ALGORITHM,
  RETRIEVAL_ALGORITHM_VERSION,
  rankRevisions,
  resolveProjects,
  validateRetrievalRequest,
} from "@context-autopsy/context";
import type { ContextProvider, RetrievalRequest, RetrievalResult } from "@context-autopsy/context";
import type { ContextRepository } from "./context-repository.js";

export interface SqliteProviderOptions {
  readonly repository: ContextRepository;
  /** Synthetic namespaces that may be searched together with the request's own project. */
  readonly enabledSyntheticCorpora?: readonly string[];
}

/** Deterministic lexical retrieval over the local SQLite store. No models, no network. */
export class SqliteContextProvider implements ContextProvider {
  readonly name = "sqlite-lexical";
  private readonly enabled: ReadonlySet<string>;

  constructor(private readonly options: SqliteProviderOptions) {
    this.enabled = new Set(options.enabledSyntheticCorpora ?? []);
  }

  async retrieve(request: RetrievalRequest): Promise<RetrievalResult> {
    const started = performance.now();
    const { topK } = validateRetrievalRequest(request);
    const projects = resolveProjects(request, this.enabled);
    const revisions = this.options.repository.listCurrent(projects);
    const ranking = rankRevisions(request.query, revisions, topK);
    return Object.freeze({
      retrievalId: `ret_${randomUUID()}`,
      algorithm: RETRIEVAL_ALGORITHM,
      algorithmVersion: RETRIEVAL_ALGORITHM_VERSION,
      project: request.project,
      projects,
      query: request.query,
      topK,
      retrievedAt: new Date().toISOString(),
      durationMs: Math.round((performance.now() - started) * 1000) / 1000,
      considered: ranking.considered,
      candidates: ranking.candidates,
      deduplicated: ranking.deduplicated,
    });
  }
}
