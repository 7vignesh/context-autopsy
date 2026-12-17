import { describe, expect, it } from "vitest";
import { createCaptureTransport, initTelemetry } from "./telemetry.js";

describe("shutdown", () => {
  it("flushes pending data on shutdown and refuses to restart in the same process", async () => {
    const capture = createCaptureTransport();
    const config = {
      enabled: true,
      dsn: `https://${"01ab".repeat(8)}@o0.ingest.sentry.io/1`,
      tracesSampleRate: 1,
      environment: "test",
      release: "t",
    } as const;
    const telemetry = initTelemetry(config, { transport: capture.transport });
    await telemetry.runAgent({ runId: "run-shutdown" }, async () => undefined);
    expect(await telemetry.shutdown()).toEqual({ status: "flushed" });
    expect(JSON.stringify(capture.envelopes)).toContain("run-shutdown");
    expect(() => initTelemetry(config, { transport: capture.transport })).toThrow(/shut down/);
  });
});
