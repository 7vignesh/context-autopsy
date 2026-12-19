import { join } from "node:path";

export const E2E_DATA = join(import.meta.dirname, "..", ".e2e-data");
export const PORTS = {
  demo: 3107,
  localMissing: 3108,
  unsupported: 3109,
  localSimulated: 3110,
  localLive: 3111,
  localLiveNoTemplate: 3112,
  publicDemo: 3113,
} as const;
export const urlFor = (port: number, path: string): string => `http://127.0.0.1:${port}${path}`;

/** A template that is plainly not a real Sentry host, only used to check link building. */
export const SENTRY_TEMPLATE = "https://sentry.example.test/traces/{traceId}/";
export const SIMULATED_FIXTURE = {
  db: join(E2E_DATA, "local-simulated.db"),
  manifest: join(E2E_DATA, "local-simulated.json"),
} as const;
export const LIVE_FIXTURE = {
  db: join(E2E_DATA, "local-live.db"),
  manifest: join(E2E_DATA, "local-live.json"),
} as const;
/** A path that demo mode must never open, read or create, even when it is set in the environment. */
export const DECOY_DB = join(E2E_DATA, "must-not-be-opened.db");
/** A separate decoy for the public-demo server, which must ignore local mode entirely. */
export const PUBLIC_DECOY_DB = join(E2E_DATA, "public-demo-must-not-be-opened.db");
/** A database path that does not exist, for the local-mode error state. */
export const MISSING_DB = join(E2E_DATA, "does-not-exist.db");
/** A dataset file with an unsupported schema version, written by the global setup. */
export const UNSUPPORTED_DATASET = join(E2E_DATA, "unsupported-dataset.json");
