import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALLOWED_ATTRIBUTES,
  createCaptureTransport,
  initTelemetry,
} from "@context-autopsy/telemetry";
import { loadScenarioFile } from "../lab/load.js";
import { cleanupDirs, tempParent } from "../lab/test-support.js";
import { runWriteScopeDemoCase } from "./write-scope-demo.js";

afterEach(cleanupDirs);

const ROOT = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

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
  readonly name: string;
  readonly span_id: string;
  readonly trace_id: string;
  readonly parent_span_id?: string;
  readonly status?: unknown;
  readonly attributes: Record<string, { readonly value: unknown }>;
}
interface Payload {
  readonly items?: SpanJson[];
  readonly exception?: { readonly values?: Array<Record<string, unknown>> };
  readonly [key: string]: unknown;
}
type Envelope = [unknown, [{ readonly type: string }, Payload][]];
const spansSince = (start: number, end?: number): SpanJson[] =>
  (capture.envelopes.slice(start, end) as Envelope[]).flatMap((envelope) =>
    envelope[1].flatMap(([header, payload]) =>
      header.type === "span" ? (payload.items ?? []) : [],
    ),
  );
const eventsSince = (start: number, end?: number): Payload[] =>
  (capture.envelopes.slice(start, end) as Envelope[]).flatMap((envelope) =>
    envelope[1].flatMap(([header, payload]) => (header.type === "event" ? [payload] : [])),
  );
const op = (span: SpanJson): string => String(span.attributes["sentry.op"]?.value ?? "");
const attr = (span: SpanJson, key: string): unknown => span.attributes[key]?.value;

describe("write-scope remediation telemetry (real SDK pipeline, in-memory transport)", () => {
  it("captures the rejected tool execution and verification outcome using only allowlisted, redacted data", async () => {
    const start = capture.envelopes.length;
    const current = await runWriteScopeDemoCase({
      root: ROOT,
      telemetry,
      caseId: "scoped",
      tempParent: await tempParent(),
    });
    await telemetry.flush();
    const end = capture.envelopes.length;
    const spans = spansSince(start, end);
    const envelopes = capture.envelopes.slice(start, end) as Envelope[];

    const runSpan = spans.find((span) => op(span) === "context_autopsy.run");
    expect(runSpan).toBeDefined();
    const verifications = spans.filter((span) => op(span) === "context_autopsy.verification");
    expect(verifications).toHaveLength(1);
    expect(verifications[0]?.parent_span_id).toBe(runSpan?.span_id);
    expect(attr(verifications[0]!, "context_autopsy.lab.verification")).toBe("PASS");
    expect(attr(verifications[0]!, "context_autopsy.lab.checks_passed")).toBe(8);
    expect(attr(verifications[0]!, "context_autopsy.lab.checks_failed")).toBe(0);
    expect(typeof attr(verifications[0]!, "context_autopsy.lab.verification_ms")).toBe("number");

    expect(attr(runSpan!, "context_autopsy.outcome")).toBe("success");
    expect(attr(runSpan!, "context_autopsy.verification")).toBe("passed");
    expect(attr(runSpan!, "context_autopsy.tool_calls")).toBe(4);
    expect(attr(runSpan!, "context_autopsy.files_changed")).toBe(1);
    expect(attr(runSpan!, "context_autopsy.lab.outcome_class")).toBe("verified_pass");
    expect(attr(runSpan!, "context_autopsy.lab.verification")).toBe("PASS");
    expect(attr(runSpan!, "context_autopsy.failure_class")).toBeUndefined();

    const toolSpans = spans.filter((span) => op(span) === "gen_ai.execute_tool");
    expect(
      toolSpans.map((span) => [span.name, attr(span, "gen_ai.tool.name"), span.status]),
    ).toEqual([
      ["execute_tool read_file", "read_file", "ok"],
      ["execute_tool read_file", "read_file", "ok"],
      ["execute_tool apply_patch", "apply_patch", "ok"],
      ["execute_tool apply_patch", "apply_patch", "error"],
    ]);

    const events = eventsSince(start, end);
    const rejectedEvents = events.filter((event) =>
      (event.exception?.values ?? []).some((value) => value["type"] === "WorkspaceError"),
    );
    expect(rejectedEvents.length).toBeGreaterThanOrEqual(1);
    for (const event of rejectedEvents) {
      expect(event.exception?.values?.[0]?.["value"]).toBe("[redacted]");
      expect(JSON.stringify(event)).not.toContain("stacktrace");
    }
    expect(JSON.stringify(envelopes.map((envelope) => envelope[1]))).not.toMatch(
      /src\/|src\\\\|ca-parent|ca-ws-|benchmarks[\\/]|[A-Za-z]:\\\\/i,
    );

    for (const span of spans)
      for (const key of Object.keys(span.attributes))
        expect(Object.hasOwn(ALLOWED_ATTRIBUTES, key), key).toBe(true);

    const loaded = loadScenarioFile(
      join(ROOT, "benchmarks", "scenarios", `${current.result.scenarioId}.json`),
      ROOT,
    );
    const wire = JSON.stringify(envelopes.map((envelope) => envelope[1]));
    expect(wire.length).toBeGreaterThan(1000);
    const forbidden = [
      "src/index.ts",
      "src/api.ts",
      "ordersUrl",
      "buildUrl",
      "customersUrl",
      "export function",
      "export { buildUrl",
      "oldText",
      "newText",
      "write_scope_denied",
      "only-target-changed",
      "unrelated_change",
      "lab-orders",
      "benchmarks/",
      loaded.scenario.id,
      loaded.scenario.description,
      loaded.scenario.groundTruth.faultDescription,
      loaded.scenario.groundTruth.expectedOutcome,
      ROOT,
    ];
    for (const text of forbidden) expect(wire, text).not.toContain(text);
    expect(wire).toContain(loaded.scenario.telemetryId);
  });
});
