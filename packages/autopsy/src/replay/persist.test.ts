import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dynamicScriptedModel } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { Db, SqliteInvestigationStore, SqliteProvenanceStore } from "@context-autopsy/storage";
import { simulatedResponses } from "../lab/simulated.js";
import { InvestigationPersistenceError, runInvestigation } from "./investigation.js";
import type { InvestigationOptions, InvestigationResult } from "./investigation.js";
import { createStoreSink, reportFromStored, verifyStoredReport } from "./persist.js";
import { planInvestigation } from "./plan.js";
import type { PlanInput } from "./plan.js";
import { rankCandidates, metadataFromCorpus } from "./suspicion.js";
import { loadHistoricalSource } from "./source.js";
import {
  SCENARIO_ID,
  cleanupDirs,
  makeSource,
  telemetry,
  tempParent,
  targetFor,
} from "./test-support.js";
import type { SourceFixture } from "./test-support.js";

const dirs: string[] = [];
afterEach(async () => {
  await cleanupDirs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const script =
  (bad: boolean) =>
  (request: { requestNumber: number }): ScriptedResponse => {
    const s = simulatedResponses(SCENARIO_ID, bad ? "bad" : "good");
    return s[Math.min(request.requestNumber - 1, s.length - 1)] as ScriptedResponse;
  };
/** SIMULATED: bad when the planted memory is present. */
const followsPlanted = () =>
  dynamicScriptedModel((r) => script(r.promptText.includes("upper snake case"))(r));
/** SIMULATED: good only while the correct convention is still in the context. */
const needsConvention = () =>
  dynamicScriptedModel((r) => script(!r.promptText.includes("lowercase dotted words"))(r));

const CONDITIONS: PlanInput["conditions"] = [
  { id: "baseline", spec: { type: "baseline" } },
  { id: "remove-wrong", spec: { type: "remove", revisionId: "mem-u02@1" } },
];

async function investigate(
  fx: SourceFixture,
  store: SqliteInvestigationStore,
  patch: Partial<InvestigationOptions> = {},
  plan: Partial<PlanInput> = {},
): Promise<InvestigationResult> {
  const source = fx.loadedSource.source;
  const ranking = rankCandidates({
    items: source.items,
    taskProject: fx.loaded.scenario.context.project,
    metadata: metadataFromCorpus(fx.loaded.scenario.context.items),
    referenceTime: source.finishedAt,
  });
  return runInvestigation({
    loaded: fx.loaded,
    source,
    plan: planInvestigation({
      conditions: CONDITIONS,
      repetitions: 3,
      seed: "persist",
      perRunRequestCap: fx.target.budgets.maxModelCalls,
      maxTotalRequests: 100,
      ...plan,
    }),
    target: fx.target,
    createModel: followsPlanted,
    telemetry,
    resultsDb: fx.db,
    tempParent: await tempParent(),
    sink: createStoreSink(store),
    candidates: ranking,
    ...patch,
  });
}

describe("investigation persistence end to end", () => {
  it("stores the plan, every run, the candidates and a reproducible report", async () => {
    const fx = await makeSource();
    const store = new SqliteInvestigationStore(fx.db);
    const toolsBefore = fx.db.get("SELECT COUNT(*) AS n FROM tool_executions WHERE run_id = ?", [
      fx.run.agent.runId,
    ]);
    const result = await investigate(fx, store);
    const stored = store.get(result.investigationId)!;

    expect(stored).toMatchObject({
      state: "completed",
      sourceRunId: fx.run.agent.runId,
      sourceSnapshotId: fx.loadedSource.source.snapshot.snapshotId,
      sourcePayloadHash: fx.loadedSource.source.snapshot.payloadHash,
      seed: "persist",
      plannedRuns: 6,
      comparable: true,
      baselineFidelity: "passed",
      matchedSettings: "passed",
      requestsObserved: result.requestsObserved,
      requestsReserved: 0,
    });
    expect(stored.target).toMatchObject({ provider: "simulated.provider", mode: "simulated" });
    expect(stored.budgets).toEqual(fx.target.budgets);
    expect(stored.runs.map((r) => r.status)).toEqual(Array(6).fill("completed"));
    // The stored schedule is the planned one, and each run points at its own replay run.
    expect(stored.runs.map((r) => r.conditionId)).toEqual(
      result.plan.schedule.map((s) => s.conditionId),
    );
    expect(new Set(stored.runs.map((r) => r.replayRunId)).size).toBe(6);
    expect(stored.runs.every((r) => r.replayRunId !== stored.sourceRunId)).toBe(true);
    expect(stored.runs.map((r) => r.verdict)).toEqual(result.runs.map((r) => r.verdict));
    expect(stored.runs[0]?.requestsObserved).toBeGreaterThan(0);
    expect(stored.runs[0]?.inputTokens).toBeGreaterThan(0);
    // Interventions have manifests, the baseline has the identity manifest.
    const manifests = Object.fromEntries(
      stored.conditions.map((c) => [
        c.conditionId,
        c.manifest as { type: string; targetRevisionId?: string },
      ]),
    );
    expect(manifests["remove-wrong"]).toMatchObject({
      type: "remove",
      targetRevisionId: "mem-u02@1",
    });
    expect(manifests["baseline"]?.type).toBe("baseline");
    expect(stored.runs.find((r) => r.conditionId === "remove-wrong")?.manifest).toMatchObject({
      type: "remove",
    });
    // Candidate ranking with explanations and evidence.
    expect(
      stored.candidateRows
        .slice(0, 2)
        .map((c) => c.revisionId)
        .sort(),
    ).toEqual(["dec-u01@1", "mem-u02@1"]);
    expect(JSON.stringify(stored.candidateRows[0]?.signals)).toMatch(/otherRevisionId/);
    // The report is stored with its method version and can be re-derived from the stored rows.
    expect(stored.report?.methodVersion).toBe(result.report.methodVersion);
    expect(stored.report?.body).toEqual(JSON.parse(JSON.stringify(result.report)));
    expect(verifyStoredReport(stored)).toMatchObject({ reproducible: true });
    expect(JSON.stringify(reportFromStored(stored))).toBe(JSON.stringify(result.report));
    // No tool history was invented for the source run or the replay of a run that has none.
    expect(
      fx.db.get("SELECT COUNT(*) AS n FROM tool_executions WHERE run_id = ?", [fx.run.agent.runId]),
    ).toEqual(toolsBefore);
  });

  it("stores a positive and a negative effect with the right sign", async () => {
    const fx = await makeSource();
    const store = new SqliteInvestigationStore(fx.db);
    const positive = await investigate(fx, store, {}, { repetitions: 4 });
    expect(positive.report.interventions[0]?.semantic.effectPp).toBeCloseTo(100);
    expect(positive.report.conclusion).toBe("improvement_supported");

    // Here the correct convention is what the model needs, so removing it should hurt.
    const negative = await investigate(
      fx,
      store,
      { createModel: needsConvention },
      {
        repetitions: 4,
        conditions: [
          { id: "baseline", spec: { type: "baseline" } },
          { id: "remove-right", spec: { type: "remove", revisionId: "dec-u01@1" } },
        ],
      },
    );
    expect(negative.report.interventions[0]?.semantic.effectPp).toBeCloseTo(-100);
    expect(negative.report.conclusion).toBe("regression_supported");
    const stored = store.get(negative.investigationId)!;
    expect(verifyStoredReport(stored).reproducible).toBe(true);
    expect(
      (stored.report?.body as { interventions: { semantic: { effectPp: number } }[] })
        .interventions[0]?.semantic.effectPp,
    ).toBeCloseTo(-100);
  });

  it("never stores correction text with a condition", async () => {
    const fx = await makeSource();
    const store = new SqliteInvestigationStore(fx.db);
    const canary = "CANARY-CORRECTION-TEXT lowercase dotted audit names";
    const result = await investigate(
      fx,
      store,
      {},
      {
        repetitions: 1,
        conditions: [
          { id: "baseline", spec: { type: "baseline" } },
          {
            id: "replace-1",
            spec: {
              type: "replace",
              revisionId: "mem-u02@1",
              replacement: {
                itemId: "doc-fix",
                content: canary,
                sourceType: "documentation",
                sourceRef: "docs/fix.md",
              },
            },
          },
        ],
      },
    );
    const tables = [
      "investigations",
      "investigation_conditions",
      "investigation_runs",
      "investigation_reports",
      "investigation_candidates",
    ];
    const dump = tables.map((t) => JSON.stringify(fx.db.all(`SELECT * FROM ${t}`))).join("\n");
    expect(dump).not.toContain("CANARY-CORRECTION-TEXT");
    const spec = store
      .get(result.investigationId)!
      .conditions.find((c) => c.conditionId === "replace-1")?.spec as {
      replacement: { itemId: string; contentHash: string };
    };
    expect(spec.replacement.itemId).toBe("doc-fix");
    expect(spec.replacement.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stores a cancelled, partial investigation and keeps what ran", async () => {
    const fx = await makeSource();
    const store = new SqliteInvestigationStore(fx.db);
    const controller = new AbortController();
    let created = 0;
    const result = await investigate(fx, store, {
      signal: controller.signal,
      createModel: () => {
        created += 1;
        if (created !== 3) return followsPlanted();
        return dynamicScriptedModel((r) => ({
          ...script(false)(r),
          beforeReturn: () => controller.abort(),
        }));
      },
    });
    const stored = store.get(result.investigationId)!;
    expect(stored.state).toBe("cancelled");
    expect(stored.runs.map((r) => r.status)).toEqual([
      "completed",
      "completed",
      "cancelled",
      "skipped_cancelled",
      "skipped_cancelled",
      "skipped_cancelled",
    ]);
    expect(stored.runs[2]?.verdict).toBe("INCONCLUSIVE");
    expect(verifyStoredReport(stored).reproducible).toBe(true);
    const report = stored.report?.body as {
      baseline: { counts: { cancelled: number; skippedCancelled: number } };
    };
    expect(
      report.baseline.counts.cancelled + report.baseline.counts.skippedCancelled,
    ).toBeGreaterThan(0);
  });

  it("stores the budget stop of a partial investigation", async () => {
    const fx = await makeSource();
    const store = new SqliteInvestigationStore(fx.db);
    const result = await investigate(fx, store, {}, { maxTotalRequests: 12, allowPartial: true });
    const stored = store.get(result.investigationId)!;
    expect(stored.state).toBe("partial");
    expect(stored.runs.filter((r) => r.status === "skipped_budget")).toHaveLength(4);
    expect(stored.requestsObserved).toBeLessThanOrEqual(12);
    expect(verifyStoredReport(stored).reproducible).toBe(true);
  });

  it("stores a non-comparable investigation with its limitation", async () => {
    const fx = await makeSource();
    const store = new SqliteInvestigationStore(fx.db);
    const target = { ...targetFor(fx.loaded), modelName: "other-model" };
    const result = await investigate(fx, store, { target, allowNonComparable: true });
    const stored = store.get(result.investigationId)!;
    expect(stored.comparable).toBe(false);
    expect((stored.comparability as { differences: string[] }).differences).toEqual([
      "model differs from the source run",
    ]);
    expect(JSON.stringify(stored.report?.body)).toMatch(/Not comparable with the source run/);
  });

  it("keeps the source run and its records unchanged", async () => {
    const fx = await makeSource();
    const store = new SqliteInvestigationStore(fx.db);
    const dump = () =>
      ["agent_runs", "assembly_snapshots", "model_requests", "lab_executions", "tool_executions"]
        .map((t) =>
          JSON.stringify(fx.db.all(`SELECT * FROM ${t} WHERE run_id = ?`, [fx.run.agent.runId])),
        )
        .join("\n");
    const before = dump();
    await investigate(fx, store);
    expect(dump()).toBe(before);
    expect(new SqliteProvenanceStore(fx.db).getRun(fx.run.agent.runId)).toBeDefined();
  });
});

describe("reopening", () => {
  it("rebuilds an investigation and its report from a database file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ca-persist-"));
    dirs.push(dir);
    const path = join(dir, "results.db");
    const db = Db.open({ path });
    const fx = await makeSource(undefined, undefined, db);
    const store = new SqliteInvestigationStore(db);
    const result = await investigate(fx, store);
    const expected = store.get(result.investigationId);
    db.close();

    const reopened = Db.open({ path });
    try {
      const again = new SqliteInvestigationStore(reopened);
      const stored = again.get(result.investigationId)!;
      expect(stored).toEqual(expected);
      expect(verifyStoredReport(stored).reproducible).toBe(true);
      // The source can still be reconstructed from the same file.
      const loaded = loadHistoricalSource({
        resultsDb: reopened,
        loaded: fx.loaded,
        runId: stored.sourceRunId,
        target: fx.target,
      });
      expect(loaded.source.snapshot.payloadHash).toBe(stored.sourcePayloadHash);
    } finally {
      reopened.close();
    }
  });

  it("finds an investigation that was cut off, marks it abandoned and makes no new requests", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ca-persist-"));
    dirs.push(dir);
    const path = join(dir, "results.db");
    const db = Db.open({ path });
    const fx = await makeSource(undefined, undefined, db);
    const store = new SqliteInvestigationStore(db);
    // A store that fails on the second run's final write, like a crash at that point.
    const real = createStoreSink(store);
    let completed = 0;
    const error = (await investigate(fx, store, {
      sink: {
        ...real,
        runChanged: (id, run) => {
          if (run.status === "completed" && ++completed === 2) throw new Error("disk full");
          real.runChanged?.(id, run);
        },
      },
    }).catch((e: unknown) => e)) as InvestigationPersistenceError;
    expect(error).toBeInstanceOf(InvestigationPersistenceError);
    // One run's result never reached the store, and the executed run is accounted for in memory.
    const id = error.partial.investigationId;
    expect(error.partial.runs.filter((r) => r.status === "completed")).toHaveLength(2);
    const runsInDb = db.get("SELECT COUNT(*) AS n FROM agent_runs")?.["n"];
    db.close();

    const reopened = Db.open({ path });
    try {
      const again = new SqliteInvestigationStore(reopened);
      expect(again.listRunning()).toEqual([id]);
      // The crashed owner stopped renewing its lease long ago.
      const later = new Date(Date.now() + 3_600_000);
      expect(again.recoverStale(later).recovered).toEqual([
        { investigationId: id, runsInterrupted: 1, runsNotStarted: 4 },
      ]);
      const stored = again.get(id)!;
      expect(stored.state).toBe("abandoned");
      expect(stored.runs[0]?.status).toBe("completed");
      expect(stored.runs[1]?.status).toBe("interrupted");
      expect(reopened.get("SELECT COUNT(*) AS n FROM agent_runs")?.["n"]).toBe(runsInDb);
      expect(stored.report).toBeUndefined();
    } finally {
      reopened.close();
    }
  });
});
