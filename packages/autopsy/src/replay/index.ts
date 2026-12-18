export { runReplay } from "./replay-run.js";
export type { ReplayRunOptions, ReplayRunResult } from "./replay-run.js";
export { ReplayError, compareWithSource, loadHistoricalSource } from "./source.js";
export type {
  Comparability,
  HistoricalSource,
  LoadedHistoricalSource,
  ReplayErrorCode,
  ReplayTarget,
} from "./source.js";
export { MAX_CONDITIONS, MAX_REPETITIONS, MAX_RUN_REQUESTS, planInvestigation } from "./plan.js";
export type { ConditionSpec, InvestigationPlan, PlanInput, PlannedRun } from "./plan.js";
export { removalConditions, runInvestigation, summarizeInvestigation } from "./investigation.js";
export type {
  ConditionResult,
  InvestigationOptions,
  InvestigationResult,
  InvestigationRun,
  InvestigationSink,
  InvestigationState,
  RunStatus,
  SourceSummary,
} from "./investigation.js";
export {
  MIN_CONCLUSIVE_PER_SIDE,
  compareConditions,
  describeAssessment,
  newcombe,
  summarizeCondition,
  wilson,
} from "./stats.js";
export type {
  Assessment,
  Comparison,
  ConditionStats,
  Difference,
  Interval,
  Proportion,
  RunOutcomeClass,
  RunSample,
  RunVerdict,
} from "./stats.js";
export { MIN_SUSPICION_SCORE, metadataFromCorpus, rankCandidates } from "./suspicion.js";
export type {
  Candidate,
  ItemMetadata,
  Signal,
  SignalKind,
  SuspicionInput,
  SuspicionReport,
} from "./suspicion.js";
