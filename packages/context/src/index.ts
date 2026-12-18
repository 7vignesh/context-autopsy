export {
  ASSEMBLY_FORMAT,
  ASSEMBLY_FORMAT_VERSION,
  ASSEMBLY_NOTICE,
  DEFAULT_SELECTION,
  assembleContext,
  reconstructContext,
  renderPayload,
} from "./assembly.js";
export type {
  AssemblySnapshot,
  ExcludedEntry,
  ExclusionReason,
  IncludedEntry,
  ReconstructedItem,
  SelectionConfig,
} from "./assembly.js";
export { ContextError } from "./errors.js";
export { INTERVENTION_TYPES, applyIntervention } from "./intervention.js";
export type {
  InterventionItem,
  InterventionManifest,
  InterventionResult,
  InterventionSpec,
  InterventionType,
} from "./intervention.js";
export { EXPOSURE_STAGES, traceExposure } from "./exposure.js";
export type { Exposure, ExposureRequest, ExposureStage } from "./exposure.js";
export type { ContextErrorCode } from "./errors.js";
export type {
  ProvenanceStore,
  RequestRecord,
  RequestStatus,
  RequestTransition,
  RunFinish,
  RunRecord,
  ToolExecutionRow,
} from "./provenance.js";
export {
  DEFAULT_TOP_K,
  RETRIEVAL_ALGORITHM,
  RETRIEVAL_ALGORITHM_VERSION,
  SYNTHETIC_NAMESPACE_PREFIX,
  rankRevisions,
  resolveProjects,
  tokenize,
  validateRetrievalRequest,
} from "./retrieval.js";
export type {
  ContextProvider,
  DeduplicatedCandidate,
  RankingOutput,
  RetrievalRequest,
  RetrievalResult,
  RetrievedCandidate,
} from "./retrieval.js";
export { createRevision, newItemId, parseRevision, sha256Hex } from "./revision.js";
export {
  CONTEXT_LIMITS,
  CONTEXT_SCHEMA_VERSION,
  ID_PATTERN,
  PROJECT_PATTERN,
  SOURCE_TYPES,
  contextItemInputSchema,
  contextRevisionSchema,
} from "./schema.js";
export type { ContextItemInput, ContextItemRevision, SourceType } from "./schema.js";
export * from "./guard/index.js";
