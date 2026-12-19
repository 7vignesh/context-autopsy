import { describe, expect, it } from "vitest";
import { AgentError } from "./errors.js";
import { RequestPacer, checkPacing } from "./pacing.js";
import { runToolAgent } from "./runner.js";
import { SMOKE_FIXTURE, SMOKE_TOOL_NAME, createSmokeTools } from "./smoke.js";
import { scriptedModel } from "./test-helpers.js";

function virtualClock(): {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  readonly value: number;
} {
  let clock = 0;
  return {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    get value() {
      return clock;
    },
  };
}

describe("RequestPacer", () => {
  it("rejects invalid limits before any wait", () => {
    expect(() => new RequestPacer({ maxRequestsPerMinute: 0 })).toThrow();
    expect(() => new RequestPacer({ maxRequestsPerMinute: 1.5 })).toThrow();
    expect(() => new RequestPacer({ maxRequestsPerMinute: 8, windowMs: 0 })).toThrow();
  });

  it("spaces request starts smoothly and never exceeds eight in a rolling minute", async () => {
    const clock = virtualClock();
    const pacer = new RequestPacer({
      maxRequestsPerMinute: 8,
      windowMs: 60_000,
      now: clock.now,
      sleep: clock.sleep,
    });
    expect(pacer.minIntervalMs).toBe(7_500);
    const waits: number[] = [];
    for (let i = 0; i < 10; i += 1) waits.push((await pacer.acquire()).waitMs);
    expect(waits).toEqual([0, 7_500, 7_500, 7_500, 7_500, 7_500, 7_500, 7_500, 7_500, 7_500]);
    expect(pacer.starts).toEqual([
      0, 7_500, 15_000, 22_500, 30_000, 37_500, 45_000, 52_500, 60_000, 67_500,
    ]);
    const check = checkPacing(pacer.starts, {
      maxRequestsPerMinute: 8,
      windowMs: 60_000,
      minIntervalMs: 7_500,
    });
    expect(check).toMatchObject({ ok: true, maxInWindow: 8, minSpacingMs: 7_500, requests: 10 });
  });

  it("serializes concurrent acquisitions into distinct paced slots", async () => {
    const clock = virtualClock();
    const pacer = new RequestPacer({
      maxRequestsPerMinute: 8,
      now: clock.now,
      sleep: clock.sleep,
    });
    const acquired = await Promise.all([pacer.acquire(), pacer.acquire(), pacer.acquire()]);
    expect(acquired.map((entry) => entry.startedAt)).toEqual([0, 7_500, 15_000]);
    expect(pacer.starts).toEqual([0, 7_500, 15_000]);
    expect(checkPacing(pacer.starts, { maxRequestsPerMinute: 8 }).ok).toBe(true);
  });

  it("does not reserve a slot when aborted during the wait", async () => {
    const clock = virtualClock();
    const controller = new AbortController();
    const pacer = new RequestPacer({
      maxRequestsPerMinute: 8,
      now: clock.now,
      sleep: (_ms, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")));
        }),
    });
    expect((await pacer.acquire()).startedAt).toBe(0);
    const pending = pacer.acquire(controller.signal);
    controller.abort(new Error("stop"));
    await expect(pending).rejects.toThrow("stop");
    expect(pacer.starts).toEqual([0]);
  });
});

describe("checkPacing", () => {
  it("detects a burst above the limit and returns ok for an empty history", () => {
    expect(checkPacing([], { maxRequestsPerMinute: 8 })).toMatchObject({
      ok: true,
      requests: 0,
      maxInWindow: 0,
      minSpacingMs: undefined,
    });
    const burst = checkPacing([0, 100, 200, 300, 400, 500, 600, 700, 800], {
      maxRequestsPerMinute: 8,
      windowMs: 60_000,
    });
    expect(burst.ok).toBe(false);
    expect(burst.maxInWindow).toBe(9);
    const close = checkPacing([0, 7_000, 14_000], {
      maxRequestsPerMinute: 8,
      windowMs: 60_000,
      minIntervalMs: 7_500,
    });
    expect(close.ok).toBe(false);
    expect(close.minSpacingMs).toBe(7_000);
  });
});

describe("pacing at the model boundary", () => {
  const call = { name: SMOKE_TOOL_NAME, input: { project: SMOKE_FIXTURE.project } };
  const limits = { maxModelCalls: 4, maxOutputTokens: 256, timeoutMs: 5_000 };

  it("paces every admitted request, reports wait separately, and leaves unpaced runs at zero", async () => {
    const clock = virtualClock();
    const pacer = new RequestPacer({
      maxRequestsPerMinute: 8,
      now: clock.now,
      sleep: clock.sleep,
    });
    const script = [
      { toolCall: call, usage: { input: 1, output: 1 } },
      { toolCall: call, usage: { input: 1, output: 1 } },
      { text: SMOKE_FIXTURE.architectureVersion, usage: { input: 1, output: 1 } },
    ];
    const paced = await runToolAgent({
      model: scriptedModel(script),
      prompt: "task",
      tools: createSmokeTools(),
      limits,
      pacing: pacer,
    });
    expect(paced.modelCalls).toBe(3);
    expect(paced.pacingWaitMs).toBe(15_000);
    expect(paced.modelCallMs).toBeGreaterThanOrEqual(0);
    expect(pacer.starts).toEqual([0, 7_500, 15_000]);

    const unpaced = await runToolAgent({
      model: scriptedModel(script),
      prompt: "task",
      tools: createSmokeTools(),
      limits,
    });
    expect(unpaced.pacingWaitMs).toBe(0);
    expect(unpaced.modelCallMs).toBeGreaterThanOrEqual(0);
  });

  it("shares one pacer across separate runs so the limit holds across the experiment", async () => {
    const clock = virtualClock();
    const pacer = new RequestPacer({
      maxRequestsPerMinute: 8,
      now: clock.now,
      sleep: clock.sleep,
    });
    const first = await runToolAgent({
      model: scriptedModel([
        { toolCall: call, usage: { input: 1, output: 1 } },
        { text: SMOKE_FIXTURE.architectureVersion, usage: { input: 1, output: 1 } },
      ]),
      prompt: "task",
      tools: createSmokeTools(),
      limits,
      pacing: pacer,
    });
    const second = await runToolAgent({
      model: scriptedModel([
        { text: SMOKE_FIXTURE.architectureVersion, usage: { input: 1, output: 1 } },
      ]),
      prompt: "task",
      tools: createSmokeTools(),
      limits,
      pacing: pacer,
    });
    expect(first.pacingWaitMs).toBe(7_500);
    expect(second.pacingWaitMs).toBe(7_500);
    expect(pacer.starts).toEqual([0, 7_500, 15_000]);
    expect(
      checkPacing(pacer.starts, {
        maxRequestsPerMinute: 8,
        windowMs: 60_000,
        minIntervalMs: 7_500,
      }).ok,
    ).toBe(true);
  });

  it("aborts during pacing without sending or counting the request", async () => {
    const clock = virtualClock();
    const pacer = new RequestPacer({
      maxRequestsPerMinute: 1,
      windowMs: 60_000,
      now: clock.now,
      sleep: (_ms, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")));
        }),
    });
    const model = scriptedModel([
      { toolCall: call, usage: { input: 1, output: 1 } },
      { text: SMOKE_FIXTURE.architectureVersion, usage: { input: 1, output: 1 } },
    ]);
    const error = await runToolAgent({
      model,
      prompt: "task",
      tools: createSmokeTools(),
      limits: { ...limits, timeoutMs: 60 },
      pacing: pacer,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AgentError);
    expect((error as AgentError).failureClass).toBe("timeout");
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(pacer.starts).toEqual([0]);
  });
});
