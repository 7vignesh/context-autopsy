import { afterEach, describe, expect, it } from "vitest";
import { createBasicGuard, createNoGuard, resolvePolicy } from "@context-autopsy/context";
import type { ContextGuard } from "@context-autopsy/context";
import { initTelemetry } from "@context-autopsy/telemetry";
import { DEMO_FIXTURE_DIR, DEMO_TASK_INSTRUCTIONS } from "./demo.js";
import { runAgentTask } from "./runtime.js";
import type { AgentTaskOptions } from "./runtime.js";
import {
  InMemoryProvenanceStore,
  memoryRevision,
  scriptedModel,
  staticProvider,
} from "./test-helpers.js";
import { cleanupTempDirs, isEmptyDir, tempDir } from "./workspace/test-support.js";

afterEach(cleanupTempDirs);
const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 1,
  environment: "test",
  release: "t",
});
const NOW = new Date("2026-06-01T00:00:00.000Z");
const LAX = { supersededPolicy: "include", validityPolicy: "include" } as const;

const current = memoryRevision({
  itemId: "tags-doc",
  content: "Tag helpers live in src/text.ts and normalize tags to lower case.",
});
const outdated = memoryRevision({
  itemId: "tags-old",
  content: "Tag helpers keep casing and live in src/tags.ts.",
  supersededBy: "tags-doc",
  sourceType: "memory",
});
const other = memoryRevision({
  itemId: "release",
  content: "Releases ship on the first Tuesday of each month. Tag helpers are unaffected.",
  sourceType: "memory",
});
const provider = staticProvider([current, outdated, other]);

async function run(
  overrides: Partial<AgentTaskOptions> & { noContext?: boolean },
  store = new InMemoryProvenanceStore(),
) {
  const { noContext, ...rest } = overrides;
  const model = scriptedModel([{ text: "done", usage: { input: 10, output: 5 } }]);
  const parent = await tempDir("ca-parent-");
  const result = await runAgentTask({
    task: { instructions: DEMO_TASK_INSTRUCTIONS, fixtureDir: DEMO_FIXTURE_DIR },
    model,
    provider: "mock.provider",
    modelName: "mock-model",
    telemetry,
    tempParent: parent,
    provenance: store,
    ...(noContext === true ? {} : { context: { provider, project: "notes-demo", selection: LAX } }),
    ...rest,
  });
  return { result, store, model, parent };
}
const guardOf = (g: ContextGuard) => ({ guard: g, executionMode: "simulated" as const, now: NOW });
const basic = (): ContextGuard => createBasicGuard(resolvePolicy("basic"));
const prompt = (m: ReturnType<typeof scriptedModel>): string =>
  JSON.stringify(m.doGenerateCalls[0]?.prompt);

describe("a guard in the agent runtime", () => {
  it("removes an explicitly superseded item before delivery and records the guarded context", async () => {
    const { result, store, model } = await run({ guard: guardOf(basic()) });
    expect(result.status).toBe("completed");
    expect(prompt(model)).not.toContain("keep casing");
    expect(prompt(model)).toContain("normalize tags");
    expect(result.guard?.summary).toMatchObject({
      mode: "basic",
      excluded: 1,
      payloadChanged: true,
    });
    expect(result.guard?.decisions.find((d) => d.itemId === "tags-old")).toMatchObject({
      action: "exclude",
      reasonCode: "superseded",
    });
    // Both the unguarded selection and the delivered context are recorded, and the request names the delivered one.
    expect(store.snapshots).toHaveLength(2);
    const [input, output] = store.snapshots;
    expect(input?.included.map((e) => e.itemId)).toContain("tags-old");
    expect(output?.included.map((e) => e.itemId)).not.toContain("tags-old");
    expect(store.requests[0]?.snapshotId).toBe(output?.snapshotId);
    expect(store.requests[0]?.contextPayloadHash).toBe(output?.payloadHash);
    const record = store.guardExecutions[0];
    expect(record).toMatchObject({
      runId: result.runId,
      mode: "basic",
      inputSnapshotId: input?.snapshotId,
      outputSnapshotId: output?.snapshotId,
      executionMode: "simulated",
    });
    expect(record?.summary.excluded).toBe(1);
    expect(result.context?.snapshotId).toBe(output?.snapshotId);
  });

  it("delivers exactly the unguarded payload when no rule applies, and records one snapshot", async () => {
    const clean = staticProvider([current, other]);
    const unguarded = await run({ context: { provider: clean, project: "notes-demo" } });
    const guarded = await run({
      context: { provider: clean, project: "notes-demo" },
      guard: guardOf(basic()),
    });
    expect(prompt(guarded.model)).toBe(
      prompt(unguarded.model).replaceAll(unguarded.result.runId, guarded.result.runId),
    );
    expect(guarded.store.snapshots).toHaveLength(1);
    expect(guarded.result.guard?.summary).toMatchObject({
      payloadChanged: false,
      reductionPct: 0,
      excluded: 0,
    });
    expect(guarded.store.requests[0]?.contextPayloadHash).toBe(
      unguarded.store.requests[0]?.contextPayloadHash,
    );
  });

  it("NoGuard changes nothing but still leaves a record that the run was unguarded by policy", async () => {
    const plain = await run({});
    const none = await run({ guard: guardOf(createNoGuard(resolvePolicy("none"))) });
    expect(prompt(none.model)).toBe(
      prompt(plain.model).replaceAll(plain.result.runId, none.result.runId),
    );
    expect(plain.store.guardExecutions).toHaveLength(0);
    expect(none.store.guardExecutions[0]).toMatchObject({ mode: "none", policyName: "no-guard" });
    expect(none.result.guard?.decisions.every((d) => d.action === "allow")).toBe(true);
  });

  it("is rejected with fixedContext and without retrieval", async () => {
    const withoutContext = await run({ noContext: true, guard: guardOf(basic()) });
    expect(withoutContext.result.failureClass).toBe("configuration");
    expect(withoutContext.model.doGenerateCalls).toHaveLength(0);
    const first = await run({});
    const snapshot = first.store.snapshots[0]!;
    const fixed = await run({
      noContext: true,
      fixedContext: { snapshot: { ...snapshot, runId: "r-fixed" } },
      runId: "r-fixed",
      guard: guardOf(basic()),
    });
    expect(fixed.result.failureClass).toBe("configuration");
    expect(fixed.model.doGenerateCalls).toHaveLength(0);
  });

  it("fails closed: a guard that breaks stops the run before any model request", async () => {
    const broken: ContextGuard = {
      ...basic(),
      evaluate: () => {
        throw new Error("boom with SECRET-DETAIL");
      },
    };
    const { result, model, store } = await run({ guard: guardOf(broken) });
    expect(result.failureClass).toBe("context_error");
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(store.guardExecutions).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain("SECRET-DETAIL");
  });

  it("fails closed when a guard returns decisions that skip a delivered item", async () => {
    const skipping: ContextGuard = {
      ...basic(),
      evaluate: () => ({
        decisions: [],
        upstream: [],
        recommendations: [],
        conflicts: 0,
        ambiguities: 0,
        evidenceRecords: 0,
        evidenceUsed: 0,
        evidenceRejected: 0,
      }),
    };
    const { result, model } = await run({ guard: guardOf(skipping) });
    expect(result.failureClass).toBe("context_error");
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("makes no guard record when the run is cancelled before the guard", async () => {
    const controller = new AbortController();
    const slow: ContextGuard = {
      ...basic(),
      evaluate: () => {
        throw new Error("must not run");
      },
    };
    const gp = {
      retrieve: async (r: Parameters<typeof provider.retrieve>[0]) => {
        controller.abort();
        return provider.retrieve(r);
      },
      name: "abort-on-retrieve",
    };
    const { result, store, model } = await run({
      context: { provider: gp, project: "notes-demo", selection: LAX },
      guard: guardOf(slow),
      signal: controller.signal,
    });
    expect(result.failureClass).toBe("cancelled");
    expect(store.guardExecutions).toHaveLength(0);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("stops the run if the guard record cannot be stored", async () => {
    const store = new InMemoryProvenanceStore();
    store.failOn = "recordGuardExecution";
    const { result, model, parent } = await run({ guard: guardOf(basic()) }, store);
    expect(result.failureClass).toBe("provenance_error");
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("keeps parallel guarded runs independent", async () => {
    const guard = basic();
    const runs = await Promise.all([1, 2, 3].map(() => run({ guard: guardOf(guard) })));
    for (const r of runs) {
      expect(r.result.guard?.summary.excluded).toBe(1);
      expect(r.store.guardExecutions).toHaveLength(1);
      expect(r.store.guardExecutions[0]?.runId).toBe(r.result.runId);
    }
    expect(new Set(runs.map((r) => r.store.guardExecutions[0]?.outputSnapshotId)).size).toBe(3);
  });
});
