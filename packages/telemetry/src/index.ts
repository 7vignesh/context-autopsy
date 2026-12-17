export { DEFAULT_RELEASE, TelemetryConfigError, loadTelemetryConfig } from "./config.js";
export type { Env, TelemetryConfig } from "./config.js";
export { REDACTED, collectSecretValues, createScrubber, isContentKey } from "./redact.js";
export type { Scrubber } from "./redact.js";
export {
  createCaptureTransport,
  getTelemetry,
  initTelemetry,
  outcomeAttributes,
  scrubEvent,
} from "./telemetry.js";
export type {
  FlushResult,
  FlushStatus,
  InitOptions,
  LogLevel,
  RunContext,
  RunHandle,
  RunOutcome,
  Telemetry,
} from "./telemetry.js";
