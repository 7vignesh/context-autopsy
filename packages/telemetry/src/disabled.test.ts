import { describe, expect, it } from "vitest";
import { getTelemetry, initTelemetry } from "./telemetry.js";

describe("disabled telemetry", () => {
  const telemetry = initTelemetry({
    enabled: false,
    tracesSampleRate: 1,
    environment: "test",
    release: "t",
  });

  it("still runs work and exposes run IDs, but has no trace ID and sends nothing", async () => {
    const seen = await telemetry.runAgent({ runId: "r-1", conversationId: "c-1" }, async (run) => {
      run.recordOutcome({ status: "success" });
      return { runId: run.runId, conversationId: run.conversationId, traceId: run.traceId };
    });
    expect(seen).toEqual({ runId: "r-1", conversationId: "c-1", traceId: undefined });
  });

  it("generates a run ID when none is given", async () => {
    const id = await telemetry.runAgent({}, async (run) => run.runId);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("rejects malformed identifiers", async () => {
    await expect(telemetry.runAgent({ runId: "bad id!" }, async () => 1)).rejects.toThrow(/runId/);
    await expect(
      telemetry.runAgent({ conversationId: "x".repeat(65) }, async () => 1),
    ).rejects.toThrow(/conversationId/);
  });

  it("propagates errors from the wrapped function", async () => {
    await expect(
      telemetry.runAgent({}, async () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
  });

  it("reports flush as disabled and is a singleton", async () => {
    expect(telemetry.enabled).toBe(false);
    expect(await telemetry.flush()).toEqual({ status: "disabled" });
    expect(
      initTelemetry({ enabled: false, tracesSampleRate: 1, environment: "other", release: "t" }),
    ).toBe(telemetry);
    expect(getTelemetry()).toBe(telemetry);
    expect(() => telemetry.log("info", "agent.run.started")).not.toThrow();
  });
});
