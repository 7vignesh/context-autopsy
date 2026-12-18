import type { AssemblySnapshot } from "./assembly.js";
import type { RetrievalResult } from "./retrieval.js";

/**
 * How far a specific revision got on its way to a model, in order:
 *
 * 1. `not_retrieved`: retrieval did not return it.
 * 2. `retrieved_excluded`: retrieval returned it, assembly left it out (or it was a duplicate).
 * 3. `selected`: assembly included it in the context text.
 * 4. `attempted`: it was in the context of a request whose provider call was started. This does
 *    not prove the provider processed it.
 * 5. `response_received`: it was in the context of a request that returned a response.
 *
 * Reaching a stage says nothing about whether the model used the revision.
 */
export const EXPOSURE_STAGES = [
  "not_retrieved",
  "retrieved_excluded",
  "selected",
  "attempted",
  "response_received",
] as const;
export type ExposureStage = (typeof EXPOSURE_STAGES)[number];

export interface ExposureRequest {
  readonly deliveredRevisionIds: readonly string[];
  readonly attempted: boolean;
  readonly completed: boolean;
}

export interface Exposure {
  readonly perRevision: Readonly<Record<string, ExposureStage>>;
  /** The furthest stage reached by any tracked revision, or undefined if none are tracked. */
  readonly furthest: ExposureStage | undefined;
  /** True if any tracked revision was in an attempted request. */
  readonly attempted: boolean;
}

export function traceExposure(input: {
  revisionIds: readonly string[];
  retrieval: RetrievalResult | undefined;
  snapshot: AssemblySnapshot | undefined;
  requests: readonly ExposureRequest[];
}): Exposure {
  const retrieved = new Set<string>([
    ...(input.retrieval?.candidates.map((c) => c.revision.revisionId) ?? []),
    ...(input.retrieval?.deduplicated.map((d) => d.revision.revisionId) ?? []),
  ]);
  const included = new Set(input.snapshot?.included.map((e) => e.revisionId) ?? []);

  const perRevision: Record<string, ExposureStage> = {};
  for (const id of input.revisionIds) {
    let stage: ExposureStage = "not_retrieved";
    if (retrieved.has(id)) stage = "retrieved_excluded";
    if (included.has(id)) stage = "selected";
    for (const request of input.requests) {
      if (!request.attempted || !request.deliveredRevisionIds.includes(id)) continue;
      stage = "attempted";
      if (request.completed) {
        stage = "response_received";
        break;
      }
    }
    perRevision[id] = stage;
  }
  const ranks = Object.values(perRevision).map((stage) => EXPOSURE_STAGES.indexOf(stage));
  const furthest = ranks.length === 0 ? undefined : EXPOSURE_STAGES[Math.max(...ranks)];
  return {
    perRevision,
    furthest,
    attempted: ranks.some((rank) => rank >= EXPOSURE_STAGES.indexOf("attempted")),
  };
}
