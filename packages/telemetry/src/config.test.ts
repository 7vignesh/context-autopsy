import { describe, expect, it } from "vitest";
import { DEFAULT_RELEASE, TelemetryConfigError, loadTelemetryConfig } from "./config.js";

const dsn = `https://${"ab12".repeat(8)}@o0.ingest.sentry.io/1`;

describe("loadTelemetryConfig", () => {
  it("is disabled with safe defaults when no DSN is set", () => {
    expect(loadTelemetryConfig({})).toEqual({
      enabled: false,
      tracesSampleRate: 1,
      environment: "development",
      release: DEFAULT_RELEASE,
    });
    expect(loadTelemetryConfig({ SENTRY_DSN: "  " }).enabled).toBe(false);
  });

  it("enables telemetry for a valid DSN and honors overrides", () => {
    const config = loadTelemetryConfig({
      SENTRY_DSN: dsn,
      SENTRY_TRACES_SAMPLE_RATE: "0.25",
      SENTRY_ENVIRONMENT: "ci",
      SENTRY_RELEASE: "custom@1",
    });
    expect(config).toMatchObject({
      enabled: true,
      dsn,
      tracesSampleRate: 0.25,
      environment: "ci",
      release: "custom@1",
    });
  });

  it("rejects invalid values and never echoes the DSN", () => {
    const bad = "not-a-dsn-but-secret-looking-12345";
    try {
      loadTelemetryConfig({
        SENTRY_DSN: bad,
        SENTRY_TRACES_SAMPLE_RATE: "2",
        SENTRY_ENVIRONMENT: "bad env!",
      });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(TelemetryConfigError);
      expect((error as TelemetryConfigError).issues).toHaveLength(3);
      expect(String(error)).not.toContain(bad);
    }
    expect(() => loadTelemetryConfig({ SENTRY_TRACES_SAMPLE_RATE: "abc" })).toThrow(
      /between 0 and 1/,
    );
  });
});
