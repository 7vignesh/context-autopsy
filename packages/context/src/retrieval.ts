import { ContextError } from "./errors.js";
import { CONTEXT_LIMITS, PROJECT_PATTERN } from "./schema.js";
import type { ContextItemRevision } from "./schema.js";

export const RETRIEVAL_ALGORITHM = "bm25-lite";
export const RETRIEVAL_ALGORITHM_VERSION = 1;
export const DEFAULT_TOP_K = 5;

/** Cross-project retrieval is only allowed for namespaces that carry this prefix. */
export const SYNTHETIC_NAMESPACE_PREFIX = "synthetic-";

export interface RetrievalRequest {
  /** The namespace being worked on. Only this namespace is searched unless `includeProjects` is set. */
  readonly project: string;
  readonly query: string;
  readonly topK?: number;
  /**
   * Extra namespaces for experiments. Each must start with "synthetic-" and be enabled when the
   * provider was created. Normal runs leave this unset.
   */
  readonly includeProjects?: readonly string[];
}

export interface RetrievedCandidate {
  readonly revision: ContextItemRevision;
  /** 1-based position after ranking and deduplication. */
  readonly rank: number;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}

export interface DeduplicatedCandidate {
  readonly revision: ContextItemRevision;
  readonly score: number;
  readonly duplicateOfRevisionId: string;
}

/** The outcome of one retrieval. Candidates are not yet selected or delivered. */
export interface RetrievalResult {
  readonly retrievalId: string;
  readonly algorithm: typeof RETRIEVAL_ALGORITHM;
  readonly algorithmVersion: number;
  readonly project: string;
  readonly projects: readonly string[];
  readonly query: string;
  readonly topK: number;
  readonly retrievedAt: string;
  readonly durationMs: number;
  /** Current revisions that were searched. */
  readonly considered: number;
  readonly candidates: readonly RetrievedCandidate[];
  readonly deduplicated: readonly DeduplicatedCandidate[];
}

export interface ContextProvider {
  readonly name: string;
  retrieve(request: RetrievalRequest): Promise<RetrievalResult>;
}

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "with",
]);

/** Lowercases and splits on anything that is not a letter or digit. Drops one-letter tokens and stopwords. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

const K1 = 1.2;
const B = 0.75;

export interface RankingOutput {
  readonly candidates: RetrievedCandidate[];
  readonly deduplicated: DeduplicatedCandidate[];
  readonly considered: number;
}

export function validateRetrievalRequest(request: RetrievalRequest): { topK: number } {
  if (!PROJECT_PATTERN.test(request.project))
    throw new ContextError("invalid_input", "Invalid project namespace");
  if (request.query.trim() === "" || request.query.length > CONTEXT_LIMITS.maxQueryChars) {
    throw new ContextError("invalid_input", "Query must be 1 to 500 characters");
  }
  const topK = request.topK ?? DEFAULT_TOP_K;
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > CONTEXT_LIMITS.maxTopK) {
    throw new ContextError(
      "invalid_input",
      `topK must be an integer from 1 to ${CONTEXT_LIMITS.maxTopK}`,
    );
  }
  return { topK };
}

/**
 * Deterministic lexical ranking (a simplified BM25 over content and tags).
 *
 * - Each revision is one document: its content plus its tags.
 * - A revision is a candidate only if it contains at least one query term.
 * - Scores are rounded to 6 decimals so floating point noise cannot change the order.
 * - Order: score descending, then item ID ascending, then revision number descending.
 * - Revisions with identical content (same hash) are deduplicated: the best-ranked one is kept.
 * - The corpus statistics (document frequency, average length) come only from `revisions`.
 *
 * This is keyword matching. It knows nothing about meaning, synonyms or word forms.
 */
export function rankRevisions(
  query: string,
  revisions: readonly ContextItemRevision[],
  topK: number,
): RankingOutput {
  const terms = [...new Set(tokenize(query))];
  const docs = revisions.map((revision) => {
    const tokens = tokenize(`${revision.content} ${revision.tags.join(" ")}`);
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    return { revision, counts, length: tokens.length };
  });
  const n = docs.length;
  const averageLength = n === 0 ? 0 : docs.reduce((sum, doc) => sum + doc.length, 0) / n;

  const scored: { revision: ContextItemRevision; score: number; matchedTerms: string[] }[] = [];
  for (const doc of docs) {
    let score = 0;
    const matchedTerms: string[] = [];
    for (const term of terms) {
      const tf = doc.counts.get(term) ?? 0;
      if (tf === 0) continue;
      const df = docs.reduce((count, other) => count + (other.counts.has(term) ? 1 : 0), 0);
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      const norm = 1 - B + B * (averageLength === 0 ? 0 : doc.length / averageLength);
      score += (idf * (tf * (K1 + 1))) / (tf + K1 * norm);
      matchedTerms.push(term);
    }
    if (matchedTerms.length > 0) {
      scored.push({
        revision: doc.revision,
        score: Number(score.toFixed(6)),
        matchedTerms: matchedTerms.sort(),
      });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (a.revision.itemId < b.revision.itemId
        ? -1
        : a.revision.itemId > b.revision.itemId
          ? 1
          : 0) ||
      b.revision.revisionNumber - a.revision.revisionNumber,
  );

  const candidates: RetrievedCandidate[] = [];
  const deduplicated: DeduplicatedCandidate[] = [];
  const firstByHash = new Map<string, string>();
  for (const entry of scored) {
    const original = firstByHash.get(entry.revision.contentHash);
    if (original !== undefined) {
      deduplicated.push({
        revision: entry.revision,
        score: entry.score,
        duplicateOfRevisionId: original,
      });
      continue;
    }
    if (candidates.length >= topK) continue;
    firstByHash.set(entry.revision.contentHash, entry.revision.revisionId);
    candidates.push({ ...entry, rank: candidates.length + 1 });
  }
  return { candidates, deduplicated, considered: n };
}

/** Throws unless every extra namespace is a synthetic corpus that the provider explicitly enabled. */
export function resolveProjects(
  request: RetrievalRequest,
  enabledCrossProject: ReadonlySet<string>,
): string[] {
  const projects = [request.project];
  for (const extra of request.includeProjects ?? []) {
    if (
      !extra.startsWith(SYNTHETIC_NAMESPACE_PREFIX) ||
      !PROJECT_PATTERN.test(extra) ||
      !enabledCrossProject.has(extra)
    ) {
      throw new ContextError(
        "namespace_not_allowed",
        `Namespace is not an enabled synthetic corpus (must start with "${SYNTHETIC_NAMESPACE_PREFIX}")`,
      );
    }
    if (!projects.includes(extra)) projects.push(extra);
  }
  return projects;
}
