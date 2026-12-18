import { DSN_KEY, FAKE_API_KEY, capture, enabledTelemetry } from "./enabled-telemetry.js";
import { afterEach, describe, expect, it } from "vitest";
import { dynamicScriptedModel } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { Db, SqliteInvestigationStore } from "@context-autopsy/storage";
import { ALLOWED_ATTRIBUTES } from "@context-autopsy/telemetry";
import { simulatedResponses } from "../lab/simulated.js";
import { conductInvestigation } from "./conduct.js";
import { createStoreSink } from "./persist.js";
import { SCENARIO_ID, cleanupDirs, makeSource, tempParent } from "./test-support.js";

afterEach(cleanupDirs);

const telemetry = enabledTelemetry;

interface SpanJson {
  name: string;
  span_id: string;
  trace_id: string;
  parent_span_id?: string;
  attributes: Record<string, { value: unknown }>;
}
type Envelope = [unknown, [{ type: string }, { items?: SpanJson[] }][]];
const spansSince = (start: number): SpanJson[] =>
  (capture.envelopes.slice(start) as Envelope[]).flatMap((e) =>
    e[1].flatMap(([h, p]) => (h.type === "span" ? (p.items ?? []) : [])),
  );
const op = (s: SpanJson) => String(s.attributes["sentry.op"]?.value);
const attr = (s: SpanJson, key: string) => s.attributes[key]?.value;

const script =
  (bad: boolean) =>
  (n: number): ScriptedResponse => {
    const s = simulatedResponses(SCENARIO_ID, bad ? "bad" : "good");
    return s[Math.min(n - 1, s.length - 1)] as ScriptedResponse;
  };
const followsPlanted = () =>
  dynamicScriptedModel((r) => script(r.promptText.includes("upper snake case"))(r.requestNumber));

const CANARIES = [
  "upper snake case", // memory content
  "lowercase dotted words", // memory content
  "CANARY-CORRECTION-TEXT",
  "src/audit.ts", // file path
  "ORDER_REFUNDED", // patch content
  "order.refunded", // patch content
  "logOrderRefunded", // patch content
  "mem-u02", // revision IDs
  "dec-u01",
  "contradictory-audit-events", // descriptive scenario name
  DSN_KEY,
  FAKE_API_KEY,
  "forbidden call", // private verifier observation
  "apply_patch", // tool arguments live in spans only via allowlisted names, never args
];

async function conduct(patch: Partial<Parameters<typeof conductInvestigation>[0]> = {}) {
  const db = Db.open({ path: ":memory:" });
  const fx = await makeSource(undefined, undefined, db);
  const store = new SqliteInvestigationStore(db);
  await telemetry.flush();
  const start = capture.envelopes.length;
  const result = await conductInvestigation({
    loaded: fx.loaded,
    resultsDb: db,
    sourceRunId: fx.run.agent.runId,
    target: fx.target,
    telemetry,
    createModel: followsPlanted,
    repetitions: 2,
    seed: "telemetry",
    maxTotalRequests: 100,
    tempParent: await tempParent(),
    sink: createStoreSink(store),
    conditions: [
      { id: "baseline", spec: { type: "baseline" } },
      { id: "remove-1", spec: { type: "remove", revisionId: "mem-u02@1" } },
    ],
    ...patch,
  });
  await telemetry.flush();
  return {
    db,
    fx,
    store,
    result,
    start,
    spans: spansSince(start),
    envelopes: capture.envelopes.slice(start),
  };
}

describe("investigation telemetry (real SDK pipeline, in-memory transport)", () => {
  it("builds one trace with a phase span per step and replay spans that contain the agent runs", async () => {
    const { result, spans, store } = await conduct();
    const root = spans.find((s) => op(s) === "context_autopsy.investigation");
    expect(root).toBeDefined();
    expect(root?.parent_span_id).toBeUndefined();
    expect(spans.every((s) => s.trace_id === root?.trace_id)).toBe(true);

    const phases = spans.filter((s) => op(s).startsWith("context_autopsy.investigation."));
    expect(phases.map((s) => s.name).sort()).toEqual([
      "attribution calculation",
      "candidate analysis",
      "intervention preparation",
      "source reconstruction",
    ]);
    for (const phase of phases) expect(phase.parent_span_id).toBe(root?.span_id);

    const replays = spans.filter((s) => op(s) === "context_autopsy.replay");
    expect(replays).toHaveLength(4);
    for (const replay of replays) expect(replay.parent_span_id).toBe(root?.span_id);
    const replayIds = new Set(replays.map((s) => s.span_id));

    // Each agent run is the child of exactly one replay span.
    const runs = spans.filter((s) => op(s) === "context_autopsy.run");
    expect(runs).toHaveLength(4);
    expect(runs.every((s) => replayIds.has(s.parent_span_id ?? ""))).toBe(true);
    expect(new Set(runs.map((s) => s.parent_span_id)).size).toBe(4);

    // The stored per-run trace IDs and the investigation trace ID are the investigation's trace.
    const stored = store.get(result.investigationId)!;
    expect(stored.traceId).toBe(root?.trace_id);
    expect(stored.runs.every((r) => r.traceId === root?.trace_id)).toBe(true);
  });

  it("adds no model or tool spans of its own", async () => {
    const { result, spans } = await conduct();
    const models = spans.filter((s) => op(s) === "gen_ai.generate_content");
    expect(models).toHaveLength(result.requestsObserved);
    expect(spans.filter((s) => op(s) === "gen_ai.invoke_agent")).toHaveLength(4);
    // Every model span sits under an agent run, never directly under an investigation span.
    const investigationSpanIds = new Set(
      spans
        .filter(
          (s) =>
            op(s).startsWith("context_autopsy.investigation") || op(s) === "context_autopsy.replay",
        )
        .map((s) => s.span_id),
    );
    expect(models.every((s) => !investigationSpanIds.has(s.parent_span_id ?? ""))).toBe(true);
    // The only spans created here are the investigation, its phases and its replays.
    const own = spans.filter(
      (s) =>
        op(s).startsWith("context_autopsy.investigation") || op(s) === "context_autopsy.replay",
    );
    expect(own).toHaveLength(1 + 4 + 4);
  });

  it("puts the aggregate outcome on the investigation span and the verdict on each replay span", async () => {
    const { result, spans } = await conduct();
    const P = "context_autopsy.investigation.";
    const root = spans.find((s) => op(s) === "context_autopsy.investigation")!;
    expect(attr(root, `${P}id`)).toBe(result.investigationId);
    expect(attr(root, `${P}state`)).toBe("completed");
    expect(attr(root, `${P}planned_runs`)).toBe(4);
    expect(attr(root, `${P}attempted_runs`)).toBe(4);
    expect(attr(root, `${P}conclusive_runs`)).toBe(4);
    expect(attr(root, `${P}inconclusive_runs`)).toBe(0);
    expect(attr(root, `${P}conditions`)).toBe(2);
    expect(attr(root, `${P}comparable`)).toBe(true);
    expect(attr(root, `${P}baseline_fidelity`)).toBe("passed");
    expect(attr(root, `${P}matched_settings`)).toBe("passed");
    expect(attr(root, `${P}effect_pp`)).toBe(100);
    expect(attr(root, `${P}assessment`)).toBe("insufficient_data"); // 2 per side is below the minimum
    expect(attr(root, `${P}model_requests`)).toBe(result.requestsObserved);
    expect(typeof attr(root, `${P}duration_ms`)).toBe("number");

    const replays = spans.filter((s) => op(s) === "context_autopsy.replay");
    const kinds = replays
      .map((s) => `${String(attr(s, `${P}intervention_type`))}:${String(attr(s, `${P}verdict`))}`)
      .sort();
    expect(kinds).toEqual(["baseline:FAIL", "baseline:FAIL", "remove:PASS", "remove:PASS"]);
    expect(replays.map((s) => attr(s, `${P}repetition`)).sort()).toEqual([1, 1, 2, 2]);
    for (const r of replays) {
      expect(attr(r, `${P}outcome_class`)).toMatch(/verified_pass|semantic_failure/);
      expect(typeof attr(r, `${P}model_requests`)).toBe("number");
      expect(typeof attr(r, `${P}duration_ms`)).toBe("number");
    }
  });

  it("sends a negative effect with its sign", async () => {
    const needsConvention = () =>
      dynamicScriptedModel((r) =>
        script(!r.promptText.includes("lowercase dotted words"))(r.requestNumber),
      );
    const { spans } = await conduct({
      createModel: needsConvention,
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-1", spec: { type: "remove", revisionId: "dec-u01@1" } },
      ],
    });
    const root = spans.find((s) => op(s) === "context_autopsy.investigation")!;
    expect(attr(root, "context_autopsy.investigation.effect_pp")).toBe(-100);
  });

  it("shows a cancelled investigation as cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const { spans } = await conduct({ signal: controller.signal });
    const root = spans.find((s) => op(s) === "context_autopsy.investigation")!;
    expect(attr(root, "context_autopsy.investigation.state")).toBe("cancelled");
    expect(attr(root, "context_autopsy.investigation.attempted_runs")).toBe(0);
    expect(attr(root, "context_autopsy.investigation.baseline_fidelity")).toBe("not_evaluated");
    expect(spans.filter((s) => op(s) === "context_autopsy.replay")).toHaveLength(0);
  });

  it("only sends allowlisted investigation attributes", async () => {
    const { spans } = await conduct();
    for (const span of spans)
      for (const key of Object.keys(span.attributes))
        if (key.startsWith("context_autopsy.investigation."))
          expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key)).toBe(true);
  });

  it("sends none of the private canaries, through the real SDK", async () => {
    const correction = "CANARY-CORRECTION-TEXT lowercase dotted audit names";
    const { envelopes, db } = await conduct({
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-1", spec: { type: "remove", revisionId: "mem-u02@1" } },
        {
          id: "replace-1",
          spec: {
            type: "replace",
            revisionId: "mem-u02@1",
            replacement: {
              itemId: "doc-fix",
              content: correction,
              sourceType: "documentation",
              sourceRef: "docs/fix.md",
            },
          },
        },
      ],
    });
    // Make sure the canaries really were in play: the correction reached the local database.
    expect(JSON.stringify(db.all("SELECT payload FROM assembly_snapshots"))).toContain(
      "CANARY-CORRECTION-TEXT",
    );
    // Envelope headers carry the DSN by design, to address Sentry. The items are what is checked.
    const wire = JSON.stringify((envelopes as Envelope[]).map((e) => e[1]));
    expect(wire.length).toBeGreaterThan(1000);
    for (const canary of CANARIES.filter((c) => c !== "apply_patch"))
      expect(wire).not.toContain(canary);
    expect(wire).not.toMatch(/ca-lab-|ca-parent|AppData|\\Users\\|\/home\//i);
    // The workspace and temporary paths are not sent either.
    expect(wire).not.toContain(process.cwd());
  });

  it("is not affected when telemetry is idle between investigations", async () => {
    const first = await conduct();
    const second = await conduct();
    const roots = [first, second].map(
      (r) => r.spans.find((s) => op(s) === "context_autopsy.investigation")?.trace_id,
    );
    expect(roots[0]).toBeDefined();
    expect(roots[0]).not.toBe(roots[1]);
  });
});
