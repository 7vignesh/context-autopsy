import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { DSN_KEY, FAKE_API_KEY, capture, enabledTelemetry } from "../replay/enabled-telemetry.js";
import { createBasicGuard, resolvePolicy } from "@context-autopsy/context";
import { dynamicScriptedModel } from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { Db } from "@context-autopsy/storage";
import { ALLOWED_ATTRIBUTES } from "@context-autopsy/telemetry";
import { runScenario } from "../lab/runner.js";
import { simulatedResponses } from "../lab/simulated.js";
import { cleanupDirs, scenarioById, tempParent } from "../lab/test-support.js";
import { createEnhancedGuard } from "./enhanced.js";
import type { InterventionEvidence } from "./evidence.js";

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
const op = (s: SpanJson): string => String(s.attributes["sentry.op"]?.value);
const attr = (s: SpanJson, key: string): unknown => s.attributes[key]?.value;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

const SCENARIO = "contradictory-audit-events";
const loaded = scenarioById(SCENARIO);
const item = (id: string): string =>
  loaded.scenario.context.items.find((i) => i.itemId === id)?.content ?? "";
const evidence = (id: string, n: string): InterventionEvidence => ({
  investigationId: `inv_${n}`,
  conditionId: "remove-1",
  interventionType: "remove",
  targetRevisionId: `${id}@1`,
  targetContentHash: sha(item(id)),
  project: loaded.scenario.context.project,
  taskHash: sha(loaded.scenario.task.instructions),
  integrity: "verified",
  state: "completed",
  comparable: true,
  baselineFidelity: "passed",
  matchedSettings: "passed",
  diagnostic: false,
  evidenceKind: "simulated",
  conditionsCompared: 2,
  baseline: { pass: 2, fail: 13 },
  intervention: { pass: 14, fail: 1 },
  reportedEvidence: "improvement_supported",
});

async function guardedRun() {
  const db = Db.open({ path: ":memory:" });
  const guard = createEnhancedGuard(resolvePolicy("enhanced"), [
    evidence("mem-u02", "a"),
    evidence("mem-u02", "b"),
  ]);
  await telemetry.flush();
  const start = capture.envelopes.length;
  const model = dynamicScriptedModel((r): ScriptedResponse => {
    const bad = r.promptText.includes("upper snake case");
    const s = simulatedResponses(SCENARIO, bad ? "bad" : "good");
    return s[Math.min(r.requestNumber - 1, s.length - 1)] as ScriptedResponse;
  });
  const run = await runScenario({
    loaded,
    model,
    provider: "simulated.provider",
    modelName: "simulated-model",
    mode: "simulated",
    telemetry,
    resultsDb: db,
    tempParent: await tempParent(),
    guard: { guard },
  });
  await telemetry.flush();
  db.close();
  return {
    run,
    spans: spansSince(start),
    items: (capture.envelopes.slice(start) as Envelope[]).map((e) => e[1]),
  };
}

describe("guard telemetry (real SDK pipeline, in-memory transport)", () => {
  it("nests the guard under the agent run, with one span per phase", async () => {
    const { run, spans } = await guardedRun();
    expect(run.agent.guard?.summary.excluded).toBe(1);
    const runSpan = spans.find((s) => op(s) === "context_autopsy.run")!;
    const guard = spans.filter((s) => op(s) === "context_autopsy.guard");
    expect(guard).toHaveLength(1);
    expect(guard[0]?.name).toBe("context guard");
    expect(guard[0]?.parent_span_id).toBe(runSpan.span_id);
    const phases = Object.fromEntries(
      ["guard_conflicts", "guard_evidence", "guard_decisions", "guard_remediation"].map((p) => [
        p,
        spans.filter((s) => op(s) === `context_autopsy.${p}`),
      ]),
    );
    for (const list of Object.values(phases)) {
      expect(list).toHaveLength(1);
      expect(list[0]?.parent_span_id).toBe(guard[0]?.span_id);
    }
    expect(phases["guard_conflicts"]?.[0]?.name).toBe("conflict analysis");
    expect(phases["guard_evidence"]?.[0]?.name).toBe("historical evidence lookup");
    expect(phases["guard_decisions"]?.[0]?.name).toBe("guard decision processing");
    expect(phases["guard_remediation"]?.[0]?.name).toBe("remediation generation");
    expect(new Set(spans.map((s) => s.trace_id)).size).toBe(1);
    // The guard comes after retrieval and assembly and before the agent loop's model calls.
    const order = [
      "context_autopsy.retrieval",
      "context_autopsy.assembly",
      "context_autopsy.guard",
    ].map((o) => spans.findIndex((s) => op(s) === o));
    expect(order.every((i) => i >= 0)).toBe(true);
  });

  it("adds no model or tool span of its own", async () => {
    const { run, spans } = await guardedRun();
    expect(spans.filter((s) => op(s) === "gen_ai.generate_content")).toHaveLength(
      run.agent.modelCalls ?? -1,
    );
    expect(spans.filter((s) => op(s) === "gen_ai.invoke_agent")).toHaveLength(1);
  });

  it("puts counts and fixed labels on the spans", async () => {
    const { spans } = await guardedRun();
    const P = "context_autopsy.guard.";
    const guard = spans.find((s) => op(s) === "context_autopsy.guard")!;
    expect(attr(guard, `${P}mode`)).toBe("enhanced");
    expect(attr(guard, `${P}policy_version`)).toBe("guard-policy@1");
    expect(attr(guard, `${P}items_evaluated`)).toBe(4);
    expect(attr(guard, `${P}excluded`)).toBe(1);
    expect(attr(guard, `${P}allowed`)).toBe(3);
    expect(attr(guard, `${P}conflicts`)).toBe(1);
    expect(attr(guard, `${P}ambiguities`)).toBe(0);
    expect(attr(guard, `${P}evidence_available`)).toBe(true);
    expect(attr(guard, `${P}payload_changed`)).toBe(true);
    expect(Number(attr(guard, `${P}payload_reduction_pct`))).toBeGreaterThan(0);
    expect(Number(attr(guard, `${P}payload_reduction_pct`))).toBeLessThanOrEqual(100);
    expect(typeof attr(guard, `${P}latency_ms`)).toBe("number");
    expect(attr(guard, `${P}recommendations`)).toBeGreaterThan(0);
    const runSpan = spans.find((s) => op(s) === "context_autopsy.run")!;
    expect(attr(runSpan, `${P}mode`)).toBe("enhanced");
    for (const s of spans)
      for (const key of Object.keys(s.attributes))
        if (key.startsWith(P)) expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key)).toBe(true);
  });

  it("sends none of the private canaries", async () => {
    const { items } = await guardedRun();
    const wire = JSON.stringify(items);
    expect(wire.length).toBeGreaterThan(1000);
    for (const canary of [
      "upper snake case",
      "lowercase dotted words",
      "ORDER_REFUNDED",
      "order.created",
      "mem-u02",
      "dec-u01",
      "src/audit.ts",
      "logOrderRefunded",
      "inv_a",
      "inv_b",
      "contradictory-audit-events",
      "evidence_supported_exclusion",
      "superseded",
      "forbidden call",
      DSN_KEY,
      FAKE_API_KEY,
      "mark_superseded",
      "Replay evidence",
    ])
      expect(wire).not.toContain(canary);
    expect(wire).not.toContain(process.cwd());
    void createBasicGuard;
  });
});
