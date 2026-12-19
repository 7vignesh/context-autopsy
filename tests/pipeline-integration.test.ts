import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dynamicScriptedModel, scriptedModel } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { createNoGuard, reconstructContext, resolvePolicy } from "@context-autopsy/context";
import {
  conductInvestigation,
  createEnhancedGuard,
  createStoreSink,
  demoInvestigationId,
  effectiveBudgets,
  fixtureHash,
  formatReport,
  loadGuardEvidence,
  loadScenarioFile,
  readInvestigations,
  reportFromStored,
  runScenario,
  simulatedResponses,
  verifyStoredReport,
} from "@context-autopsy/autopsy";
import type { AttributionReport, ReplayTarget } from "@context-autopsy/autopsy";
import {
  Db,
  SqliteGuardStore,
  SqliteInvestigationStore,
  SqliteProvenanceStore,
} from "@context-autopsy/storage";
import {
  ALLOWED_ATTRIBUTES,
  createCaptureTransport,
  initTelemetry,
} from "@context-autopsy/telemetry";
import { parseInspectArgs, runLabInspect } from "../scripts/lab-inspect-core.js";

/**
 * The same in-memory transport pattern as the rest of the suite. The DSN is assembled from parts
 * so this file never looks like a leaked credential to the repository hygiene test.
 */
const capture = createCaptureTransport();
const FAKE_ENV_KEY = "google-secret-canary-pipeline";
const DSN_KEY = "0f1e".repeat(8);
const telemetry = initTelemetry(
  {
    enabled: true,
    dsn: ["https://", DSN_KEY, "@o0.ingest.", "sentry.io/1"].join(""),
    tracesSampleRate: 1,
    environment: "test",
    release: "pipeline-integration",
  },
  { transport: capture.transport, env: { GOOGLE_GENERATIVE_AI_API_KEY: FAKE_ENV_KEY } },
);

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCENARIO_ID = "contradictory-audit-events";

interface SpanJson {
  name: string;
  span_id: string;
  trace_id: string;
  parent_span_id?: string;
  attributes: Record<string, { value: unknown }>;
}
type Envelope = [unknown, [{ type: string }, { items?: (SpanJson | Record<string, unknown>)[] }][]];
const spansSince = (start: number): SpanJson[] =>
  (capture.envelopes.slice(start) as Envelope[]).flatMap((envelope) =>
    envelope[1].flatMap(([header, payload]) =>
      header.type === "span"
        ? (payload.items ?? []).filter((item): item is SpanJson => "attributes" in item)
        : [],
    ),
  );
const op = (span: SpanJson): string => String(span.attributes["sentry.op"]?.value);
const attr = (span: SpanJson, key: string): unknown => span.attributes[key]?.value;

describe("complete pipeline, from a sealed scenario to the dashboard read model (SIMULATED)", () => {
  it("runs retrieval, assembly, execution, verification, replay, attribution, an evidence-aware guard and the dashboard as one flow", async () => {
    // ---- scenario selection and environment ------------------------------------------------
    const loaded = loadScenarioFile(
      join(root, "benchmarks", "scenarios", `${SCENARIO_ID}.json`),
      root,
    );
    expect(loaded.scenario.id).toBe(SCENARIO_ID);
    const fixtureBefore = fixtureHash(loaded.fixtureDir);

    const workDir = mkdtempSync(join(tmpdir(), "ca-pipeline-"));
    const wsParent = mkdtempSync(join(tmpdir(), "ca-pipeline-ws-"));
    const dbPath = join(workDir, "pipeline.db");
    const db = Db.open({ path: dbPath });
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("network access is not allowed in this test");
    }) as typeof fetch;
    const envelopeStart = capture.envelopes.length;
    const provider = "simulated.provider";
    const modelName = "simulated-model";
    const target: ReplayTarget = {
      provider,
      modelName,
      mode: "simulated",
      budgets: effectiveBudgets(loaded.scenario.budgets),
    };
    const reportTexts: string[] = [];

    try {
      expect(target.budgets.maxModelCalls).toBe(6);

      // ---- source run: retrieval, assembly, provenance, agent, independent verification ----
      const source = await runScenario({
        loaded,
        model: scriptedModel(simulatedResponses(SCENARIO_ID, "bad")),
        provider,
        modelName,
        mode: "simulated",
        telemetry,
        resultsDb: db,
        tempParent: wsParent,
      });
      expect(source.verdict.result).toBe("FAIL");
      expect(source.agent.outcomeClass).toBe("semantic_failure");
      expect(source.agent.workspaceCleanedUp).toBe(true);
      expect(source.agent.traceId).toMatch(/^[0-9a-f]{32}$/);

      const provenance = new SqliteProvenanceStore(db);
      const sourceRequests = provenance.listRequests(source.agent.runId);
      expect(sourceRequests.length).toBeGreaterThan(0);
      expect(
        sourceRequests.every(
          (r) =>
            r.status === "completed" &&
            r.attempted &&
            r.deliveredRevisionIds.includes("mem-u02@1") &&
            r.traceId === source.agent.traceId,
        ),
      ).toBe(true);
      const sourceSnapshotId = sourceRequests[0]?.snapshotId;
      expect(sourceSnapshotId).toBeDefined();
      const sourceSnapshot = provenance.getSnapshot(sourceSnapshotId ?? "");
      expect(sourceSnapshot).toBeDefined();
      if (sourceSnapshot === undefined) throw new Error("source snapshot missing");
      expect(sourceSnapshot.payload).toBeDefined();
      expect(sourceSnapshot.payloadHash).toBeDefined();
      // Snapshot fidelity: the stored snapshot alone rebuilds the exact delivered items.
      const payloadItems = (
        JSON.parse(sourceSnapshot.payload ?? "{}") as {
          items: { id: string; content: string; sourceRef: string }[];
        }
      ).items;
      const rebuilt = reconstructContext(sourceSnapshot);
      expect(rebuilt.map((r) => r.revisionId)).toEqual(
        sourceSnapshot.included.map((entry) => entry.revisionId),
      );
      expect(rebuilt.map((r) => r.content)).toEqual(payloadItems.map((item) => item.content));
      expect(sourceRequests.every((r) => r.contextPayloadHash === sourceSnapshot.payloadHash)).toBe(
        true,
      );
      // The untrusted context is a JSON document in the user message and never the system prompt.
      expect(sourceSnapshot.payload).toContain("untrusted data");
      expect(sourceSnapshot.payload).not.toContain("You are a careful coding agent");

      // ---- two independent investigations, one baseline and one justified removal -----------
      // Ten conclusive runs per side is the default EnhancedGuard minimum for acting on evidence.
      const repetitions = 10;
      const conditionSpecs = [
        { id: "baseline", spec: { type: "baseline" } as const },
        { id: "remove-mem-u02", spec: { type: "remove", revisionId: "mem-u02@1" } as const },
      ];
      const ids = [demoInvestigationId("pipeline-one"), demoInvestigationId("pipeline-two")];
      const seeds = ["pipeline-one", "pipeline-two"];
      for (const [index, investigationId] of ids.entries()) {
        await conductInvestigation({
          loaded,
          resultsDb: db,
          sourceRunId: source.agent.runId,
          target,
          telemetry,
          createModel: (run) =>
            scriptedModel(
              simulatedResponses(SCENARIO_ID, run.conditionId === "baseline" ? "bad" : "good"),
            ),
          repetitions,
          seed: seeds[index] ?? "pipeline",
          maxTotalRequests: conditionSpecs.length * repetitions * target.budgets.maxModelCalls,
          conditions: conditionSpecs,
          investigationId,
          sink: createStoreSink(new SqliteInvestigationStore(db)),
          tempParent: wsParent,
        });
      }

      const store = new SqliteInvestigationStore(db);
      const stored = ids.map((id) => store.get(id));
      for (const record of stored) {
        if (record === undefined) throw new Error("stored investigation missing");
        expect(record.state).toBe("completed");
        expect(record.comparable).toBe(true);
        expect(record.diagnostic).toBe(false);
        expect(record.sourceRunId).toBe(source.agent.runId);
        expect(record.sourceSnapshotId).toBe(sourceSnapshot.snapshotId);
        expect(record.sourcePayloadHash).toBe(sourceSnapshot.payloadHash);
        expect(record.target).toMatchObject({ provider, modelName, mode: "simulated" });
        expect(record.traceId).toMatch(/^[0-9a-f]{32}$/);
        expect(record.runs).toHaveLength(20);
        expect(record.plannedRuns).toBe(20);
        expect(new Set(record.runs.map((r) => r.replayRunId)).size).toBe(20);
        expect(new Set(record.runs.map((r) => r.snapshotId)).size).toBe(20);
        expect(record.runs.every((r) => r.status === "completed")).toBe(true);
        expect(record.runs.every((r) => r.replayRunId !== source.agent.runId)).toBe(true);
        // Every replay run shares the investigation's one trace.
        expect(record.runs.every((r) => r.traceId === record.traceId)).toBe(true);
        expect(record.runs.every((r) => r.traceId !== source.agent.traceId)).toBe(true);
        // Baseline replays deliver the source payload byte for byte; the removal does not.
        for (const run of record.runs) {
          if (run.replayRunId === undefined || run.snapshotId === undefined)
            throw new Error("replay run missing its record");
          const snapshot = provenance.getSnapshot(run.snapshotId);
          if (snapshot?.payload === undefined) throw new Error("replay snapshot missing");
          if (run.conditionId === "baseline") {
            expect(run.payloadHash).toBe(sourceSnapshot.payloadHash);
            expect(snapshot.payload).toBe(sourceSnapshot.payload);
          } else {
            expect(run.payloadHash).not.toBe(sourceSnapshot.payloadHash);
            expect(snapshot.payload).not.toContain("upper snake case");
            expect(snapshot.payload).toContain("lowercase dotted words");
          }
          const requests = provenance.listRequests(run.replayRunId);
          expect(requests.length).toBeGreaterThan(0);
          expect(requests.every((r) => r.contextPayloadHash === run.payloadHash)).toBe(true);
        }
        // Every replay run is a new run, a new conversation and a new snapshot outside the source.
        const replayRows = db.all(
          "SELECT run_id, conversation_id, trace_id FROM agent_runs WHERE run_id IN (" +
            record.runs.map(() => "?").join(",") +
            ")",
          record.runs.map((r) => r.replayRunId ?? ""),
        );
        expect(replayRows).toHaveLength(20);
        expect(new Set(replayRows.map((r) => r["conversation_id"])).size).toBe(20);
        expect(replayRows.every((r) => r["trace_id"] === record.traceId)).toBe(true);
        expect(replayRows.every((r) => r["run_id"] !== source.agent.runId)).toBe(true);
        // Ground-truth labels never reach replay records.
        expect(
          db.all(
            "SELECT faulty_revision_ids_json, fault_exposure FROM lab_executions WHERE run_id IN (" +
              record.runs.map(() => "?").join(",") +
              ")",
            record.runs.map((r) => r.replayRunId ?? ""),
          ),
        ).toEqual(
          expect.arrayContaining([{ faulty_revision_ids_json: "[]", fault_exposure: "none" }]),
        );

        // Attribution report: reproducible from the stored rows, same bytes every time.
        expect(record.report).toBeDefined();
        const report = record.report?.body as AttributionReport;
        expect(record.report?.methodVersion).toBe(report.methodVersion);
        expect(report.methodVersion).toBe(verifyStoredReport(record).currentMethodVersion);
        expect(verifyStoredReport(record)).toMatchObject({
          reproducible: true,
          methodVersion: report.methodVersion,
        });
        expect(JSON.stringify(reportFromStored(record))).toBe(JSON.stringify(report));
        expect(report.evidence.kind).toBe("simulated");
        expect(report.conclusion).toBe("improvement_supported");
        expect(report.baseline?.conclusivePassRate).toMatchObject({ successes: 0, total: 10 });
        expect(report.interventions).toHaveLength(1);
        const intervention = report.interventions[0];
        if (intervention === undefined) throw new Error("intervention missing");
        expect(intervention).toMatchObject({
          conditionId: "remove-mem-u02",
          interventionType: "remove",
          targetRevisionId: "mem-u02@1",
          evidence: "improvement_supported",
        });
        expect(intervention.conclusivePassRate).toMatchObject({ successes: 10, total: 10 });
        expect(intervention.semantic.effectPp).toBe(100);
        expect(Array.isArray(intervention.caveats)).toBe(true);
        expect(report.limitations.length).toBeGreaterThan(0);
        // No raw context text or task text is stored inside the report.
        expect(JSON.stringify(record.report)).not.toContain("upper snake case");
        expect(JSON.stringify(record.report)).not.toContain("logOrderRefunded");
        const formatted = formatReport(report, record.investigationId).join("\n");
        reportTexts.push(formatted);
        expect(formatReport(report, record.investigationId).join("\n")).toBe(formatted);
      }

      // The source run and its records are untouched by all replays.
      expect(provenance.listRequests(source.agent.runId)).toEqual(sourceRequests);
      expect(provenance.getSnapshot(sourceSnapshot.snapshotId)).toEqual(sourceSnapshot);
      // No replay workspace is left behind, and the sealed fixture is byte-identical.
      expect(readdirSync(wsParent)).toEqual([]);
      expect(fixtureHash(loaded.fixtureDir)).toBe(fixtureBefore);

      // ---- evidence-aware guard on the same recorded context --------------------------------
      const first = stored[0];
      const second = stored[1];
      if (first === undefined || second === undefined) throw new Error("investigations missing");
      const evidence = loadGuardEvidence(db);
      expect(evidence.filter((e) => e.integrity === "verified")).toHaveLength(2);
      expect(evidence.every((e) => e.evidenceKind === "simulated")).toBe(true);
      const followsPlanted = () =>
        dynamicScriptedModel((request) => {
          const responses = simulatedResponses(
            SCENARIO_ID,
            request.promptText.includes("upper snake case") ? "bad" : "good",
          );
          return responses[
            Math.min(request.requestNumber - 1, responses.length - 1)
          ] as ScriptedResponse;
        });
      const unguarded = await runScenario({
        loaded,
        model: followsPlanted(),
        provider,
        modelName,
        mode: "simulated",
        telemetry,
        resultsDb: db,
        tempParent: wsParent,
        guard: { guard: createNoGuard(resolvePolicy("none")) },
      });
      const guarded = await runScenario({
        loaded,
        model: followsPlanted(),
        provider,
        modelName,
        mode: "simulated",
        telemetry,
        resultsDb: db,
        tempParent: wsParent,
        guard: { guard: createEnhancedGuard(resolvePolicy("enhanced"), evidence) },
      });
      expect(unguarded.verdict.result).toBe("FAIL");
      expect(guarded.verdict.result).toBe("PASS");
      expect(unguarded.agent.guard?.summary).toMatchObject({ payloadChanged: false });
      const guard = guarded.agent.guard;
      expect(guard?.mode).toBe("enhanced");
      expect(guard?.decisions.find((d) => d.revisionId === "mem-u02@1")).toMatchObject({
        action: "exclude",
        reasonCode: "evidence_supported_exclusion",
      });
      expect(guard?.decisions.find((d) => d.revisionId === "dec-u01@1")).toMatchObject({
        action: "allow",
      });
      expect(guard?.summary).toMatchObject({
        evaluated: 4,
        excluded: 1,
        payloadChanged: true,
        evidenceUsed: 2,
      });
      const guardStore = new SqliteGuardStore(db);
      const guardRecord = guardStore.getForRun(guarded.agent.runId);
      expect(guardRecord).toMatchObject({
        mode: "enhanced",
        executionMode: "simulated",
        policyName: "enhanced-guard",
      });
      expect(guardRecord?.inputPayloadHash).toBe(sourceSnapshot.payloadHash);
      expect(guardStore.getForRun(unguarded.agent.runId)?.mode).toBe("none");
      // The guarded run really delivered the context without the excluded memory.
      const guardedRequest = provenance.listRequests(guarded.agent.runId)[0];
      const guardedSnapshot = provenance.getSnapshot(guardedRequest?.snapshotId ?? "");
      expect(guardedSnapshot?.payload).not.toContain("upper snake case");
      expect(guardedSnapshot?.payload).toContain("lowercase dotted words");
      expect(readdirSync(wsParent)).toEqual([]);

      // ---- dashboard read model built from the stored evidence -------------------------------
      const titles = new Map([
        [ids[0] ?? "", "Pipeline check one"],
        [ids[1] ?? "", "Pipeline check two"],
      ]);
      const views = readInvestigations(db, { contentPolicy: "approved", root, titles });
      expect(views.map((v) => v.id).sort()).toEqual([...ids].sort());
      for (const record of [first, second]) {
        const view = views.find((v) => v.id === record.investigationId);
        if (view === undefined) throw new Error("dashboard view missing");
        const report = record.report?.body as AttributionReport;
        const intervention = report.interventions[0];
        if (intervention === undefined) throw new Error("intervention missing");
        expect(view.title).toBe(titles.get(record.investigationId));
        expect(view.sourceVerdict).toBe("FAIL");
        expect(view.evidenceMode).toBe("simulated");
        expect(view.evidenceClass).toBe("improvement_supported");
        expect(view.state).toBe("completed");
        expect(view.diagnostic).toBe(false);
        expect(view.comparable).toBe(true);
        expect(view.replayCount).toBe(20);
        expect(view.plannedRuns).toBe(record.plannedRuns);
        expect(view.evidenceLabel).toBe(report.headline.slice(0, 200));

        // Rates, counts, intervals and effects match the stored report field by field.
        const baseline = view.replay.baseline;
        expect(baseline).not.toBeNull();
        expect(baseline?.conditionId).toBe(report.baseline?.conditionId);
        expect(baseline?.operational).toEqual({
          successes: report.baseline?.operationalPassRate.successes,
          total: report.baseline?.operationalPassRate.total,
          rate: report.baseline?.operationalPassRate.rate ?? null,
          low: report.baseline?.operationalPassRate.intervalLow ?? null,
          high: report.baseline?.operationalPassRate.intervalHigh ?? null,
        });
        expect(baseline?.semantic).toEqual({
          successes: report.baseline?.conclusivePassRate.successes,
          total: report.baseline?.conclusivePassRate.total,
          rate: report.baseline?.conclusivePassRate.rate ?? null,
          low: report.baseline?.conclusivePassRate.intervalLow ?? null,
          high: report.baseline?.conclusivePassRate.intervalHigh ?? null,
        });
        expect(view.replay.conditions).toHaveLength(1);
        const condition = view.replay.conditions[0];
        expect(condition).toMatchObject({
          conditionId: intervention.conditionId,
          type: "remove",
          targetRevisionId: "mem-u02@1",
          evidence: "improvement_supported",
        });
        expect(condition?.counts).toMatchObject({
          planned: intervention.counts.planned,
          attempted: intervention.counts.attempted,
          completed: intervention.counts.completed,
          conclusive: intervention.counts.conclusive,
          pass: intervention.counts.pass,
          fail: intervention.counts.fail,
          inconclusive: intervention.counts.inconclusive,
        });
        expect(condition?.semantic).toEqual({
          successes: intervention.conclusivePassRate.successes,
          total: intervention.conclusivePassRate.total,
          rate: intervention.conclusivePassRate.rate ?? null,
          low: intervention.conclusivePassRate.intervalLow ?? null,
          high: intervention.conclusivePassRate.intervalHigh ?? null,
        });
        expect(condition?.semanticEffect).toEqual({
          effectPp: intervention.semantic.effectPp ?? null,
          lowPp: intervention.semantic.intervalLowPp ?? null,
          highPp: intervention.semantic.intervalHighPp ?? null,
          assessment: intervention.semantic.assessment,
          wording: intervention.semantic.wording.slice(0, 400),
        });
        expect(view.observedChange).toEqual({
          conditionId: intervention.conditionId,
          type: "remove",
          targetRevisionId: "mem-u02@1",
          effectPp: intervention.semantic.effectPp ?? null,
          lowPp: intervention.semantic.intervalLowPp ?? null,
          highPp: intervention.semantic.intervalHighPp ?? null,
          basis: "semantic",
        });
        expect(view.replay.headline).toBe(report.headline);
        expect(view.replay.requests).toEqual({
          observed: report.requests.observed,
          reserved: report.requests.reserved,
          cap: report.requests.cap,
        });

        // Delivered context is the verified snapshot, including the conflict the replay tested.
        expect(view.context.integrity).toBe("verified");
        expect(view.context.items.map((i) => i.revisionId)).toEqual(
          sourceSnapshot.included.map((entry) => entry.revisionId),
        );
        expect(view.context.items.map((i) => i.content)).toEqual(
          payloadItems.map((item) => item.content),
        );
        expect(view.context.items.every((i) => i.contentTruncated === false)).toBe(true);
        expect(view.context.conflicts.length).toBeGreaterThan(0);
        expect(
          view.context.conflicts.some(
            (c) =>
              [c.a, c.b].includes("mem-u02@1") &&
              [c.a, c.b].includes("dec-u01@1") &&
              c.identifiersA.length + c.identifiersB.length > 0,
          ),
        ).toBe(true);
        expect(view.context.items.find((i) => i.revisionId === "mem-u02@1")?.replay).toEqual([
          {
            conditionId: "remove-mem-u02",
            type: "remove",
            evidence: "improvement_supported",
          },
        ]);

        // Verifier evidence, technical settings and the trace correlate with the stored rows.
        expect(view.failure.verdict).toBe("FAIL");
        expect(view.failure.checksFailed).toBe(source.verdict.failed);
        expect(view.failure.checks.length).toBe(source.verdict.checks.length);
        expect(view.technical).toMatchObject({
          investigationId: record.investigationId,
          sourceRunId: source.agent.runId,
          seed: record.seed,
          repetitions: 10,
          methodVersion: report.methodVersion,
          provider,
          model: modelName,
        });
        expect(view.technical.comparability).toEqual({ comparable: true, differences: [] });
        expect(view.technical.sentry.traceId).toBe(record.traceId);
        expect(view.technical.sentry.url).toBeNull();
        expect(view.technical.caveats.join(" ")).toMatch(/observational/i);
        expect(view.technical.caveats.join(" ")).toMatch(/does not prove/i);

        // Guard runs recorded on this exact context are shown with the decisions they made.
        expect(view.guardRuns.map((g) => g.mode)).toEqual(["none", "enhanced"]);
        const enhancedView = view.guardRuns.find((g) => g.mode === "enhanced");
        expect(enhancedView?.payloadChanged).toBe(true);
        expect(enhancedView?.counts.excluded).toBe(1);
        expect(enhancedView?.decisions.find((d) => d.revisionId === "mem-u02@1")).toMatchObject({
          action: "exclude",
          reasonCode: "evidence_supported_exclusion",
        });
        expect(enhancedView?.decisions.find((d) => d.revisionId === "dec-u01@1")).toMatchObject({
          action: "allow",
        });
      }

      // ---- correlated traces, privacy and offline execution ---------------------------------
      await telemetry.flush();
      const spans = spansSince(envelopeStart);
      const sourceRunSpan = spans.find(
        (span) =>
          op(span) === "context_autopsy.run" &&
          attr(span, "context_autopsy.run_id") === source.agent.runId,
      );
      expect(sourceRunSpan?.trace_id).toBe(source.agent.traceId);
      const sourceSpanIds = spans
        .filter((span) => span.trace_id === source.agent.traceId)
        .map((span) => [op(span), span.parent_span_id ?? ""] as const);
      expect(sourceSpanIds.filter(([name]) => name === "context_autopsy.retrieval")).toHaveLength(
        1,
      );
      expect(sourceSpanIds.filter(([name]) => name === "context_autopsy.assembly")).toHaveLength(1);
      expect(
        sourceSpanIds.filter(([name]) => name === "context_autopsy.verification").length,
      ).toBeGreaterThanOrEqual(1);
      expect(sourceSpanIds.filter(([name]) => name === "context_autopsy.run")).toHaveLength(1);

      const investigationTraces = new Set<string>();
      for (const record of [first, second]) {
        if (record.traceId === undefined) throw new Error("investigation trace missing");
        investigationTraces.add(record.traceId);
        const rootSpan = spans.find(
          (span) =>
            op(span) === "context_autopsy.investigation" &&
            attr(span, "context_autopsy.investigation.id") === record.investigationId,
        );
        expect(rootSpan?.trace_id).toBe(record.traceId);
        expect(attr(rootSpan!, "context_autopsy.investigation.state")).toBe("completed");
        const replaySpans = spans.filter(
          (span) => op(span) === "context_autopsy.replay" && span.trace_id === record.traceId,
        );
        expect(replaySpans).toHaveLength(20);
        expect(replaySpans.every((span) => span.parent_span_id === rootSpan?.span_id)).toBe(true);
        expect(new Set(replaySpans.map((span) => span.trace_id))).toEqual(
          new Set([record.traceId]),
        );
        // Each replay span contains one agent run, and the model and tool spans stay in the trace.
        expect(
          spans.filter(
            (span) => op(span) === "context_autopsy.run" && span.trace_id === record.traceId,
          ),
        ).toHaveLength(20);
        expect(
          spans.some(
            (span) =>
              span.trace_id === record.traceId &&
              op(span) === "gen_ai.generate_content" &&
              span.parent_span_id !== undefined,
          ),
        ).toBe(true);
      }
      expect(investigationTraces.size).toBe(2);
      expect(investigationTraces.has(source.agent.traceId ?? "")).toBe(false);
      const enhancedRunSpan = spans.find(
        (span) =>
          op(span) === "context_autopsy.run" &&
          attr(span, "context_autopsy.run_id") === guarded.agent.runId,
      );
      const guardSpan = spans.find(
        (span) =>
          span.trace_id === enhancedRunSpan?.trace_id && op(span) === "context_autopsy.guard",
      );
      expect(guardSpan?.parent_span_id).toBe(enhancedRunSpan?.span_id);
      expect(attr(guardSpan!, "context_autopsy.guard.mode")).toBe("enhanced");
      expect(attr(guardSpan!, "context_autopsy.guard.excluded")).toBe(1);
      expect(attr(guardSpan!, "context_autopsy.guard.payload_changed")).toBe(true);

      for (const span of spans)
        for (const key of Object.keys(span.attributes))
          if (key.startsWith("context_autopsy."))
            expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key)).toBe(true);

      // No provider request was made: the model and Sentry transport are both in-process.
      expect(fetchCalls).toBe(0);

      // Only redacted telemetry left the process: no context text, task, IDs, paths, secrets.
      const wire = JSON.stringify(
        (capture.envelopes.slice(envelopeStart) as Envelope[]).map((envelope) => envelope[1]),
      );
      expect(wire.length).toBeGreaterThan(1000);
      const canaries = [
        "upper snake case",
        "lowercase dotted words",
        "ORDER_REFUNDED",
        "order.refunded",
        "logOrderRefunded",
        "src/audit.ts",
        "mem-u02@1",
        "dec-u01@1",
        SCENARIO_ID,
        "contradictory audit events",
        "google-secret-canary-pipeline",
        DSN_KEY,
        "Pipeline check one",
        "Pipeline check two",
      ];
      for (const canary of canaries) expect(wire).not.toContain(canary);
      expect(wire).not.toMatch(/ca-pipeline-|AppData|\\Users\\|\/home\/|ca-ws-/i);
      expect(wire).not.toContain(root);

      // ---- read-only verification command on the closed database file ----------------------
      db.close();
      const before = readFileSync(dbPath);
      const out: string[] = [];
      const errors: string[] = [];
      const code = runLabInspect(["--db", dbPath], {
        out: (line) => out.push(line),
        err: (line) => errors.push(line),
      });
      expect(errors).toEqual([]);
      expect(code).toBe(0);
      expect(out.join("\n")).toContain("report rebuilt from rows: identical");
      expect(
        out.filter((line) => line.includes("report rebuilt from rows: identical")),
      ).toHaveLength(2);
      for (const record of [first, second]) {
        expect(out.join("\n")).toContain(`Investigation ${record.investigationId}`);
        expect(out.join("\n")).toContain(record.traceId ?? "");
      }
      expect(readFileSync(dbPath).equals(before)).toBe(true);
      expect(parseInspectArgs(["--db", "a.db", "--force"]).errors.join()).toContain(
        "unknown option",
      );
      expect(parseInspectArgs(["--db"]).errors).toContain("--db needs a value");
      expect(runLabInspect([], { out: () => undefined, err: () => undefined })).toBe(2);
    } finally {
      globalThis.fetch = realFetch;
      try {
        db.close();
      } catch {
        // Already closed.
      }
      rmSync(workDir, { recursive: true, force: true });
      rmSync(wsParent, { recursive: true, force: true });
    }
  }, 300_000);
});
