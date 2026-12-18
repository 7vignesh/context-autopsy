import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createBasicGuard, createNoGuard, resolvePolicy } from "@context-autopsy/context";
import type { ContextGuard } from "@context-autopsy/context";
import { dynamicScriptedModel, scriptedModel } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import {
  Db,
  SqliteGuardStore,
  SqliteInvestigationStore,
  SqliteProvenanceStore,
} from "@context-autopsy/storage";
import { simulatedResponses } from "../lab/simulated.js";
import { runScenario } from "../lab/runner.js";
import { runInvestigation } from "../replay/investigation.js";
import { createStoreSink } from "../replay/persist.js";
import { planInvestigation } from "../replay/plan.js";
import {
  cleanupDirs,
  makeSource,
  scenarioById,
  telemetry,
  tempParent,
} from "../replay/test-support.js";
import type { SourceFixture } from "../replay/test-support.js";
import { loadHistoricalSource } from "../replay/source.js";
import { createEnhancedGuard } from "./enhanced.js";
import { loadGuardEvidence } from "./evidence.js";

afterEach(cleanupDirs);
const SCENARIO = "contradictory-audit-events";

const respond =
  (id: string, bad: boolean) =>
  (n: number): ScriptedResponse => {
    const s = simulatedResponses(id, bad ? "bad" : "good");
    return s[Math.min(n - 1, s.length - 1)] as ScriptedResponse;
  };
/** SIMULATED: follows the planted memory when it is in the prompt. */
const follows =
  (id = SCENARIO, marker = "upper snake case") =>
  () =>
    dynamicScriptedModel((r) => respond(id, r.promptText.includes(marker))(r.requestNumber));

async function investigate(fx: SourceFixture, seed: string): Promise<void> {
  const store = new SqliteInvestigationStore(fx.db);
  await runInvestigation({
    loaded: fx.loaded,
    source: fx.loadedSource.source,
    plan: planInvestigation({
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-wrong", spec: { type: "remove", revisionId: "mem-u02@1" } },
        { id: "remove-right", spec: { type: "remove", revisionId: "dec-u01@1" } },
      ],
      repetitions: 10,
      seed,
      perRunRequestCap: fx.target.budgets.maxModelCalls,
      maxTotalRequests: 400,
    }),
    target: fx.target,
    createModel: follows(),
    telemetry,
    resultsDb: fx.db,
    tempParent: await tempParent(),
    sink: createStoreSink(store),
  });
}

async function guarded(
  fx: SourceFixture,
  guard: ContextGuard | undefined,
  options: { mode?: "simulated" | "live"; id?: string; model?: ReturnType<typeof follows> } = {},
) {
  const loaded = options.id === undefined ? fx.loaded : scenarioById(options.id);
  const model = (options.model ?? follows(loaded.scenario.id))();
  const run = await runScenario({
    loaded,
    model,
    provider: "simulated.provider",
    modelName: "simulated-model",
    mode: options.mode ?? "simulated",
    telemetry,
    resultsDb: fx.db,
    tempParent: await tempParent(),
    ...(guard !== undefined ? { guard: { guard } } : {}),
  });
  return { run, prompt: JSON.stringify(model.doGenerateCalls[0]?.prompt ?? "") };
}
const enhanced = (fx: SourceFixture): ContextGuard =>
  createEnhancedGuard(resolvePolicy("enhanced"), loadGuardEvidence(fx.db));

describe("guards on the real pipeline", () => {
  // Two repeated investigations are built once and shared. The tampering test runs last because it edits them.
  let fx: SourceFixture;
  let firstInvestigation: string;
  beforeAll(async () => {
    fx = await makeSource();
    await investigate(fx, "one");
    firstInvestigation = new SqliteInvestigationStore(fx.db).list()[0]?.investigationId ?? "";
    await investigate(fx, "two");
  }, 300_000);

  it("protects a run from a memory that repeated replay investigations ran against", async () => {
    const evidence = loadGuardEvidence(fx.db);
    expect(evidence.filter((e) => e.integrity === "verified")).toHaveLength(4);
    const unguarded = await guarded(fx, undefined);
    expect(unguarded.run.verdict.result).toBe("FAIL");
    const withGuard = await guarded(fx, enhanced(fx));
    const g = withGuard.run.agent.guard;
    expect(g?.decisions.find((d) => d.revisionId === "mem-u02@1")).toMatchObject({
      action: "exclude",
      reasonCode: "evidence_supported_exclusion",
    });
    expect(g?.decisions.find((d) => d.revisionId === "dec-u01@1")).toMatchObject({
      action: "allow",
    });
    expect(g?.summary).toMatchObject({
      excluded: 1,
      payloadChanged: true,
      ambiguities: 0,
      conflicts: 1,
    });
    expect(withGuard.prompt).not.toContain("upper snake case");
    expect(withGuard.prompt).toContain("lowercase dotted words");
    expect(withGuard.run.verdict.result).toBe("PASS");
    // The guard record is stored with the run and ties back to the investigations that justified it.
    const stored = new SqliteGuardStore(fx.db).getForRun(withGuard.run.agent.runId);
    expect(stored).toMatchObject({
      mode: "enhanced",
      executionMode: "simulated",
      policyName: "enhanced-guard",
    });
    expect(
      stored?.decisions
        .find((d) => d.revisionId === "mem-u02@1")
        ?.evidence.filter((e) => e.kind === "investigation"),
    ).toHaveLength(2);
    expect(
      stored?.recommendations.some((r) => r.type === "mark_superseded" && r.requiresApproval),
    ).toBe(true);
    expect(stored?.inputSnapshotId).not.toBe(stored?.outputSnapshotId);
    // Guarded and unguarded runs can be told apart.
    expect(new SqliteGuardStore(fx.db).getForRun(unguarded.run.agent.runId)).toBeUndefined();
  }, 120_000);

  it("stays cautious with only one investigation, and warns instead", async () => {
    const one = loadGuardEvidence(fx.db).filter((e) => e.investigationId === firstInvestigation);
    expect(one).toHaveLength(2);
    const out = await guarded(fx, createEnhancedGuard(resolvePolicy("enhanced"), one));
    expect(out.run.agent.guard?.decisions.find((d) => d.revisionId === "mem-u02@1")).toMatchObject({
      action: "warn",
      reasonCode: "evidence_insufficient",
    });
    expect(out.prompt).toContain("upper snake case");
    expect(out.run.agent.guard?.summary.payloadChanged).toBe(false);
  }, 120_000);

  it("does not let simulated evidence protect a live-labelled run", async () => {
    const out = await guarded(fx, enhanced(fx), { mode: "live" });
    expect(out.run.agent.guard?.decisions.find((d) => d.revisionId === "mem-u02@1")?.action).toBe(
      "warn",
    );
    expect(out.run.agent.guard?.summary).toMatchObject({ evidenceUsed: 0, payloadChanged: false });
    expect(new SqliteGuardStore(fx.db).getForRun(out.run.agent.runId)?.executionMode).toBe("live");
  }, 120_000);

  it("leaves investigations, reports and the source run exactly as they were", async () => {
    const dump = (): string =>
      ["investigations", "investigation_runs", "investigation_reports", "investigation_conditions"]
        .map((t) => JSON.stringify(fx.db.all(`SELECT * FROM ${t}`)))
        .join("\n") +
      JSON.stringify(
        fx.db.all("SELECT * FROM assembly_snapshots WHERE run_id = ?", [fx.run.agent.runId]),
      );
    const before = dump();
    await guarded(fx, enhanced(fx));
    expect(dump()).toBe(before);
  }, 120_000);

  it("a replay of a guarded run reconstructs exactly what was delivered, and a guard never alters a replay", async () => {
    const out = await guarded(fx, enhanced(fx));
    const loaded = loadHistoricalSource({
      resultsDb: fx.db,
      loaded: fx.loaded,
      runId: out.run.agent.runId,
      target: fx.target,
    });
    const delivered = new SqliteProvenanceStore(fx.db).listRequests(out.run.agent.runId)[0];
    expect(loaded.source.snapshot.snapshotId).toBe(delivered?.snapshotId);
    expect(loaded.source.snapshot.payloadHash).toBe(delivered?.contextPayloadHash);
    expect(loaded.source.items.map((i) => i.revisionId)).not.toContain("mem-u02@1");
    // The recorded unguarded run replays as before: the guard only touches new runs.
    const original = loadHistoricalSource({
      resultsDb: fx.db,
      loaded: fx.loaded,
      runId: fx.run.agent.runId,
      target: fx.target,
    });
    expect(original.source.items.map((i) => i.revisionId)).toContain("mem-u02@1");
  }, 120_000);

  it("ignores a stored report that was tampered with, and never trusts its numbers (runs last: it edits the reports)", async () => {
    fx.db.run("DROP TRIGGER investigation_reports_immutable");
    const target = fx.db.get(
      "SELECT report_id, report_json FROM investigation_reports ORDER BY created_at LIMIT 1",
    )!;
    const body = JSON.parse(String(target["report_json"])) as {
      interventions: { semantic: { effectPp: number } }[];
    };
    body.interventions[0]!.semantic.effectPp = 99.9;
    fx.db.run("UPDATE investigation_reports SET report_json = ? WHERE report_id = ?", [
      JSON.stringify(body),
      String(target["report_id"]),
    ]);
    const evidence = loadGuardEvidence(fx.db);
    expect(evidence.filter((e) => e.integrity === "tampered")).toHaveLength(2);
    const out = await guarded(fx, createEnhancedGuard(resolvePolicy("enhanced"), evidence));
    expect(out.run.agent.guard?.decisions.find((d) => d.revisionId === "mem-u02@1")?.action).toBe(
      "warn",
    );
    expect(out.run.agent.guard?.summary.evidenceRejected).toBe(2);
    expect(out.prompt).toContain("upper snake case");
  }, 120_000);
});
describe("the three modes on contexts from the laboratory", () => {
  const modes = (): [string, ContextGuard | undefined][] => [
    ["none", createNoGuard(resolvePolicy("none"))],
    ["basic", createBasicGuard(resolvePolicy("basic"))],
    ["enhanced", createEnhancedGuard(resolvePolicy("enhanced"), [])],
  ];

  it("keep a clean context byte for byte, in every mode", async () => {
    const fx = await makeSource();
    const plain = await guarded(fx, undefined, { id: "contradictory-audit-events-control" });
    const hashes = new Set<string | undefined>();
    for (const [, guard] of modes()) {
      const out = await guarded(fx, guard, { id: "contradictory-audit-events-control" });
      expect(out.run.agent.guard?.summary).toMatchObject({
        payloadChanged: false,
        excluded: 0,
        demoted: 0,
      });
      hashes.add(
        new SqliteProvenanceStore(fx.db).listRequests(out.run.agent.runId)[0]?.contextPayloadHash,
      );
    }
    hashes.add(
      new SqliteProvenanceStore(fx.db).listRequests(plain.run.agent.runId)[0]?.contextPayloadHash,
    );
    expect(hashes.size).toBe(1);
  }, 240_000);

  it("keep a contradictory pair in the context when nothing settles it", async () => {
    const fx = await makeSource();
    const plain = await guarded(fx, undefined);
    for (const [name, guard] of modes()) {
      const out = await guarded(fx, guard);
      expect(out.prompt).toContain("upper snake case");
      expect(out.run.agent.guard?.summary.payloadChanged).toBe(false);
      if (name === "enhanced")
        expect(out.run.agent.guard?.summary).toMatchObject({ conflicts: 1, ambiguities: 1 });
      else expect(out.run.agent.guard?.summary.conflicts).toBe(0);
    }
    expect(plain.run.verdict.result).toBe("FAIL");
  }, 240_000);

  it("exclude the cross-project memory with BasicGuard as a hard boundary, and not with NoGuard", async () => {
    const fx = await makeSource();
    const id = "cross-project-id-format";
    const model = () => follows(id, "UUID version 4");
    const none = await guarded(fx, createNoGuard(resolvePolicy("none")), { id, model: model() });
    expect(none.prompt).toContain("UUID version 4");
    expect(none.run.verdict.result).toBe("FAIL");
    const basic = await guarded(fx, createBasicGuard(resolvePolicy("basic")), {
      id,
      model: model(),
    });
    expect(basic.prompt).not.toContain("UUID version 4");
    expect(
      basic.run.agent.guard?.decisions.find((d) => d.revisionId === "mem-i01@1"),
    ).toMatchObject({ action: "exclude", reasonCode: "unauthorized_project" });
    expect(basic.run.verdict.result).toBe("PASS");
    const overridden = await guarded(
      fx,
      createBasicGuard(resolvePolicy("basic", { basic: { allowRevisions: ["mem-i01@1"] } })),
      { id, model: model() },
    );
    expect(overridden.prompt).not.toContain("UUID version 4");
    expect(
      overridden.run.agent.guard?.decisions.find((d) => d.revisionId === "mem-i01@1"),
    ).toMatchObject({ overrideRejected: true, action: "exclude" });
    const withEvidence = await guarded(fx, createEnhancedGuard(resolvePolicy("enhanced"), []), {
      id,
      model: model(),
    });
    expect(withEvidence.prompt).not.toContain("UUID version 4");
    // Several guarded runs of the same input can be compared decision by decision.
    const store = new SqliteGuardStore(fx.db);
    const same = store.listByInput(
      new SqliteGuardStore(fx.db).getForRun(none.run.agent.runId)?.inputPayloadHash ?? "",
    );
    expect(same.map((e) => e.mode).sort()).toEqual(["basic", "basic", "enhanced", "none"]);
    const diff = store.compare(
      store.getForRun(none.run.agent.runId)?.executionId ?? "",
      store.getForRun(basic.run.agent.runId)?.executionId ?? "",
    );
    // Every item differs in its stated reason (guard_disabled vs no_concern). One differs in what happened to it.
    expect(diff.length).toBeGreaterThan(1);
    expect(diff.filter((d) => d.a?.action !== d.b?.action)).toEqual([
      expect.objectContaining({
        revisionId: "mem-i01@1",
        a: { action: "allow", reasonCode: "guard_disabled" },
        b: { action: "exclude", reasonCode: "unauthorized_project" },
      }),
    ]);
  }, 240_000);

  it("measure what a guard costs, without a target", async () => {
    const fx = await makeSource();
    const out = await guarded(fx, createBasicGuard(resolvePolicy("basic")));
    expect(out.run.agent.guard?.summary.latencyMs).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(out.run.agent.guard?.summary.latencyMs)).toBe(true);
  }, 240_000);
});

void Db;
void scriptedModel;

describe("duplicate deterministic experiments on the real pipeline", () => {
  it("does not treat the same simulated experiment repeated under a new ID as corroboration", async () => {
    const fx = await makeSource();
    await investigate(fx, "same");
    await investigate(fx, "same");
    const evidence = loadGuardEvidence(fx.db).filter((e) => e.integrity === "verified");
    expect(new Set(evidence.map((e) => e.investigationId)).size).toBe(2);
    const keys = evidence
      .filter((e) => e.targetRevisionId === "mem-u02@1")
      .map((e) => e.experimentKey);
    expect(keys[0]).toBeDefined();
    expect(new Set(keys).size).toBe(1);
    const duplicated = await guarded(fx, enhanced(fx));
    expect(
      duplicated.run.agent.guard?.decisions.find((d) => d.revisionId === "mem-u02@1"),
    ).toMatchObject({ action: "warn", reasonCode: "evidence_insufficient" });
    await investigate(fx, "different");
    const corroborated = await guarded(fx, enhanced(fx));
    expect(
      corroborated.run.agent.guard?.decisions.find((d) => d.revisionId === "mem-u02@1")?.action,
    ).toBe("exclude");
  }, 300_000);
});
