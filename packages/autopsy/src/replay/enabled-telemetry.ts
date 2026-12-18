import { createCaptureTransport, initTelemetry } from "@context-autopsy/telemetry";

/**
 * Test-only. Starts telemetry with the real SDK and an in-memory transport. Import it before
 * anything else that starts telemetry: the first initialization in a process is the one that counts.
 */
export const DSN_KEY = "3a2b".repeat(8);
export const FAKE_API_KEY = "AIzaSyFAKEKEYFORTESTINGONLY0123456789abc";
export const capture = createCaptureTransport();
export const enabledTelemetry = initTelemetry(
  {
    enabled: true,
    dsn: `https://${DSN_KEY}@o0.ingest.sentry.io/1`,
    tracesSampleRate: 1,
    environment: "test",
    release: "test-release",
  },
  { transport: capture.transport, env: { GOOGLE_GENERATIVE_AI_API_KEY: FAKE_API_KEY } },
);
