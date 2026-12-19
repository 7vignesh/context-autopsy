export * from "./schema.js";
export { datasetProblems } from "./audit.js";
import type { InvestigationDetail, InvestigationSummary } from "./schema.js";

/** The fields the investigation list shows. A detail is a summary plus more. */
export function toSummary(detail: InvestigationDetail): InvestigationSummary {
  return {
    id: detail.id,
    title: detail.title,
    scenarioId: detail.scenarioId,
    family: detail.family,
    sourceVerdict: detail.sourceVerdict,
    evidenceClass: detail.evidenceClass,
    evidenceLabel: detail.evidenceLabel,
    evidenceMode: detail.evidenceMode,
    state: detail.state,
    diagnostic: detail.diagnostic,
    comparable: detail.comparable,
    replayCount: detail.replayCount,
    plannedRuns: detail.plannedRuns,
    observedChange: detail.observedChange,
    executedAt: detail.executedAt,
  };
}
