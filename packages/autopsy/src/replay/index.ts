export { runReplay } from "./replay-run.js";
export type { ReplayRunOptions, ReplayRunResult } from "./replay-run.js";
export {
  ReplayError,
  compareWithSource,
  loadHistoricalSource,
  sameBudgets,
  scopedReplayReason,
} from "./source.js";
export type {
  Comparability,
  HistoricalSource,
  LoadedHistoricalSource,
  ReplayErrorCode,
  ReplayTarget,
} from "./source.js";
export { MAX_CONDITIONS, MAX_REPETITIONS, MAX_RUN_REQUESTS, planInvestigation } from "./plan.js";
export type { ConditionSpec, InvestigationPlan, PlanInput, PlannedRun } from "./plan.js";
export {
  InvestigationPersistenceError,
  executeInvestigation,
  outcomeAttributes,
  removalConditions,
  runInvestigation,
  summarizeInvestigation,
} from "./investigation.js";
export type {
  CheckState,
  ConditionResult,
  PlannedManifest,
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
export {
  MIN_SUSPICION_SCORE,
  detectConflicts,
  metadataFromCorpus,
  rankCandidates,
} from "./suspicion.js";
export type {
  Candidate,
  ConflictPair,
  ItemMetadata,
  Signal,
  SignalKind,
  SuspicionInput,
  SuspicionReport,
} from "./suspicion.js";
export { createStoreSink, reportFromStored, storableSpec, verifyStoredReport } from "./persist.js";
export {
  REPORT_SCHEMA_VERSION,
  PROVIDER_STOP_CLASSES,
  STATS_METHOD_VERSION,
  buildAttributionReport,
  evidenceKind,
  classifyEvidence,
  runSample,
} from "./report.js";
export type {
  AttributionReport,
  Conclusion,
  EvidenceKind,
  ConditionEvidence,
  ConditionReport,
  CountsReport,
  EffectReport,
  InterventionReport,
  RateReport,
  ReportInput,
  ReportRun,
} from "./report.js";
export { conductInvestigation } from "./conduct.js";
export type { ConductOptions } from "./conduct.js";
export { formatRanking, formatReport } from "./format.js";
