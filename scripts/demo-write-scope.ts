/**
 * pnpm demo:write-scope
 *
 * An entirely offline, SIMULATED regression demonstration of the opt-in operator write scope.
 * It reads no .env file and no credentials, makes no model request, sends no network traffic and
 * writes no database: runs use in-memory SQLite and disposable synthetic workspaces only.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCaptureTransport, initTelemetry } from "@context-autopsy/telemetry";
import { runWriteScopeDemo } from "@context-autopsy/autopsy";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

// Nothing in this process may use credentials, even if they are set in the shell or in a .env file.
delete process.env["SENTRY_DSN"];
delete process.env["OPENAI_API_KEY"];
delete process.env["GOOGLE_GENERATIVE_AI_API_KEY"];
delete process.env["LLM_PROVIDER"];

const capture = createCaptureTransport();
const telemetry = initTelemetry(
  {
    enabled: true,
    dsn: `https://${"3a2b".repeat(8)}@o0.ingest.sentry.io/1`,
    tracesSampleRate: 1,
    environment: "offline-demo",
    release: "write-scope-demo",
  },
  { transport: capture.transport, env: {} },
);

interface SpanJson {
  readonly name: string;
  readonly status?: unknown;
  readonly attributes: Record<string, { readonly value: unknown }>;
}
type Envelope = [unknown, [{ readonly type: string }, { readonly items?: SpanJson[] }][]];
const spans = (): SpanJson[] =>
  (capture.envelopes as Envelope[]).flatMap((envelope) =>
    envelope[1].flatMap(([header, payload]) =>
      header.type === "span" ? (payload.items ?? []) : [],
    ),
  );
const op = (span: SpanJson): string => String(span.attributes["sentry.op"]?.value ?? "");
const value = (span: SpanJson, key: string): unknown => span.attributes[key]?.value;
const events = (): number =>
  (capture.envelopes as Envelope[]).flatMap((envelope) =>
    envelope[1].filter(([header]) => header.type === "event"),
  ).length;

try {
  await runWriteScopeDemo({ root, telemetry, out: (line) => console.log(line) });
  await telemetry.flush();
  const captured = spans();
  const tools = captured.filter((span) => op(span) === "gen_ai.execute_tool");
  const rejectedTools = tools.filter((span) => span.status === "error");
  const verifications = captured.filter((span) => op(span) === "context_autopsy.verification");
  const runs = captured.filter((span) => op(span) === "context_autopsy.run");
  console.log("");
  console.log(
    "Offline telemetry (existing in-memory capture transport; no network, nothing sent to Sentry):",
  );
  console.log(`  Spans captured: ${captured.length}`);
  console.log(
    `  Tool spans: ${tools.length}; error status: ${rejectedTools.length} (${rejectedTools.map((span) => String(value(span, "gen_ai.tool.name"))).join(", ") || "none"})`,
  );
  console.log(
    `  Verification spans: ${verifications.length} (${verifications.map((span) => `${String(value(span, "context_autopsy.lab.verification"))} ${String(value(span, "context_autopsy.lab.checks_passed"))}/${String(value(span, "context_autopsy.lab.checks_failed"))}`).join("; ")})`,
  );
  console.log(
    `  Run outcomes: ${runs.map((span) => `${String(value(span, "context_autopsy.lab.outcome_class"))} (verification=${String(value(span, "context_autopsy.verification"))}, files_changed=${String(value(span, "context_autopsy.files_changed"))})`).join("; ")}`,
  );
  console.log(`  Redaction error events captured: ${events()}`);
} catch (error) {
  console.error(
    `demo:write-scope failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
