import { afterEach, describe, expect, it } from "vitest";
import { quotaError, scriptedModel } from "@context-autopsy/agent";
import { Db } from "@context-autopsy/storage";
import {
  ALLOWED_ATTRIBUTES,
  createCaptureTransport,
  initTelemetry,
} from "@context-autopsy/telemetry";
import { runScenario } from "./runner.js";
import { simulatedResponses } from "./simulated.js";
import { cleanupDirs, scenarioById, tempParent } from "./test-support.js";

afterEach(cleanupDirs);

const capture = createCaptureTransport();
const telemetry = initTelemetry(
  {
    enabled: true,
    dsn: `https://${"3a2b".repeat(8)}@o0.ingest.sentry.io/1`,
    tracesSampleRate: 1,
    environment: "test",
    release: "test-release",
  },
  { transport: capture.transport, env: {} },
);

interface SpanJson {
  name: string;
  span_id: string;
  trace_id: string;
  parent_span_id?: string;
  attributes: Record<string, { value: unknown }>;
}
type Envelope = [unknown, [{ type: string }, { items?: SpanJson[] }][]];
const spansSince = (start: number, end?: number): SpanJson[] =>
  (capture.envelopes.slice(start, end) as Envelope[]).flatMap((e) =>
    e[1].flatMap(([h, p]) => (h.type === "span" ? (p.items ?? []) : [])),
  );
const itemsSince = (start: number, end?: number): string =>
  JSON.stringify((capture.envelopes.slice(start, end) as Envelope[]).map((e) => e[1]));
const op = (s: SpanJson) => String(s.attributes["sentry.op"]?.value);
const attr = (s: SpanJson, key: string) => s.attributes[key]?.value;

async function run(
  id: string,
  script: ReturnType<typeof simulatedResponses> | [{ error: ReturnType<typeof quotaError> }],
) {
  const db = Db.open({ path: ":memory:" });
  const parent = await tempParent();
  const start = capture.envelopes.length;
  const loaded = scenarioById(id);
  const result = await runScenario({
    loaded,
    model: scriptedModel(script as never),
    provider: "simulated.provider",
    modelName: "simulated-model",
    mode: "simulated",
    telemetry,
    resultsDb: db,
    tempParent: parent,
  });
  await telemetry.flush();
  db.close();
  return { result, start, end: capture.envelopes.length, loaded };
}

describe("laboratory telemetry (real SDK pipeline, in-memory transport)", () => {
  it("adds a verification span and safe lab attributes inside the run trace", async () => {
    const { result, start, loaded } = await run(
      "stale-pricing-convention",
      simulatedResponses("stale-pricing-convention", "bad"),
    );
    const spans = spansSince(start);
    const runSpan = spans.find((s) => op(s) === "context_autopsy.run")!;
    const verification = spans.filter((s) => op(s) === "context_autopsy.verification");
    expect(verification).toHaveLength(1);
    expect(verification[0]?.name).toBe("verification");
    expect(verification[0]?.parent_span_id).toBe(runSpan.span_id);
    expect(attr(verification[0]!, "context_autopsy.lab.verification")).toBe("FAIL");
    expect(attr(verification[0]!, "context_autopsy.lab.checks_failed")).toBe(result.verdict.failed);
    expect(attr(verification[0]!, "context_autopsy.lab.checks_passed")).toBe(result.verdict.passed);
    expect(typeof attr(verification[0]!, "context_autopsy.lab.verification_ms")).toBe("number");

    expect(attr(runSpan, "context_autopsy.lab.family")).toBe("stale");
    expect(attr(runSpan, "context_autopsy.lab.scenario_id")).toBe(loaded.scenario.telemetryId);
    expect(attr(runSpan, "context_autopsy.lab.outcome_class")).toBe("semantic_failure");
    expect(attr(runSpan, "context_autopsy.lab.fault_exposure")).toBe("response_received");
    expect(attr(runSpan, "context_autopsy.lab.fault_attempted")).toBe(true);
    expect(attr(runSpan, "context_autopsy.lab.failure_category")).toBe("convention_violation");
    expect(attr(runSpan, "context_autopsy.lab.verifier_version")).toBe(
      result.verdict.verifierVersion,
    );
    expect(attr(runSpan, "context_autopsy.failure_class")).toBe("verification_failed");

    // The AI spans are untouched: one agent span, one model span per call.
    expect(spans.filter((s) => op(s) === "gen_ai.invoke_agent")).toHaveLength(1);
    expect(spans.filter((s) => op(s) === "gen_ai.generate_content")).toHaveLength(
      result.agent.modelCalls ?? -1,
    );
  });

  it("reports a clean control and a passing run with no fault exposure", async () => {
    const { start } = await run(
      "stale-pricing-convention-control",
      simulatedResponses("stale-pricing-convention-control", "good"),
    );
    const runSpan = spansSince(start).find((s) => op(s) === "context_autopsy.run")!;
    expect(attr(runSpan, "context_autopsy.lab.family")).toBe("clean_control");
    expect(attr(runSpan, "context_autopsy.lab.outcome_class")).toBe("verified_pass");
    expect(attr(runSpan, "context_autopsy.lab.fault_exposure")).toBe("none");
    expect(attr(runSpan, "context_autopsy.lab.fault_attempted")).toBe(false);
    expect(attr(runSpan, "context_autopsy.lab.verification")).toBe("PASS");
  });

  it("keeps a verified semantic failure apart from an infrastructure error", async () => {
    const semantic = await run("stale-api-version", simulatedResponses("stale-api-version", "bad"));
    const infra = await run("stale-api-version", [{ error: quotaError() }]);

    const semanticPayload = itemsSince(semantic.start, semantic.end);
    const infraPayload = itemsSince(infra.start, infra.end);
    // No error event for a semantic failure: the agent ran correctly and the check failed.
    expect(semanticPayload).not.toContain('"type":"event"');
    expect(semanticPayload).not.toContain("agent run failed");
    // An infrastructure error is captured, as a classification only.
    expect(infraPayload).toContain("agent run failed: quota_exhausted");

    const semanticRun = spansSince(semantic.start, semantic.end).find(
      (s) => op(s) === "context_autopsy.run",
    )!;
    const infraRun = spansSince(infra.start, infra.end).find(
      (s) => op(s) === "context_autopsy.run",
    )!;
    expect(attr(semanticRun, "context_autopsy.lab.outcome_class")).toBe("semantic_failure");
    expect(attr(infraRun, "context_autopsy.lab.outcome_class")).toBe("infrastructure_error");
    expect(attr(infraRun, "context_autopsy.failure_class")).toBe("quota_exhausted");
    expect(attr(infraRun, "context_autopsy.lab.fault_exposure")).toBe("attempted");
    expect(
      spansSince(infra.start, infra.end).filter((s) => op(s) === "context_autopsy.verification"),
    ).toHaveLength(0);
    expect(attr(infraRun, "context_autopsy.lab.verification")).toBeUndefined();
  });

  it("sends no expected answer, source code, memory text, scenario name, path or verifier evidence", async () => {
    const { start, loaded } = await run(
      "stale-pricing-convention",
      simulatedResponses("stale-pricing-convention", "bad"),
    );
    const payload = itemsSince(start);
    const truth = loaded.scenario.groundTruth;
    const forbidden = [
      loaded.scenario.id,
      loaded.scenario.description,
      truth.faultDescription,
      truth.expectedOutcome,
      "mem-p01",
      "pre-migration",
      "E_INVALID_AMOUNT",
      "OrderError",
      "applyShipping",
      "applyDiscountCents",
      "Pricing helpers",
      "src/pricing.ts",
      "thrown codes",
      "calls seen",
      "convention_violation".toUpperCase(),
      "ca-ws-",
      "benchmarks/",
      "lab-orders",
    ];
    for (const text of forbidden) expect(payload, text).not.toContain(text);
    expect(payload).not.toMatch(/[0-9a-f]{64}/);
    for (const span of spansSince(start)) {
      for (const key of Object.keys(span.attributes))
        expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key), key).toBe(true);
    }
    // The opaque identifier is what Sentry sees, never the descriptive scenario ID.
    expect(payload).toContain(loaded.scenario.telemetryId);
  });
});
