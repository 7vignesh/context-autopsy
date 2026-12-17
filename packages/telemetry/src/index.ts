export { DEFAULT_RELEASE, TelemetryConfigError, loadTelemetryConfig } from "./config.js";
export type { Env, TelemetryConfig } from "./config.js";
export {
  ALLOWED_ATTRIBUTES,
  REDACTED,
  RUN_ATTRIBUTE_KEYS,
  collectSecretValues,
  createScrubber,
} from "./redact.js";
export type { Scrubber } from "./redact.js";
export {
  LAB_FAMILIES,
  LOG_EVENTS,
  RUN_STAGES,
  contextAttributes,
  labAttributes,
  createCaptureTransport,
  getTelemetry,
  initTelemetry,
  outcomeAttributes,
  sanitizeEvent,
} from "./telemetry.js";
export type {
  ContextStats,
  FaultExposure,
  FlushResult,
  LabFamily,
  LabLabels,
  LabOutcome,
  LabOutcomeClass,
  RunStage,
  FlushStatus,
  InitOptions,
  LogEvent,
  LogLevel,
  RunContext,
  RunHandle,
  RunOutcome,
  Telemetry,
} from "./telemetry.js";
