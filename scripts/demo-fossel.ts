/**
 * pnpm demo:fossel
 *
 * Offline readiness validation for the P11 Fossel case study. SIMULATED / OFFLINE only: no .env,
 * no credentials, no network, no Sentry, no live model request, in-memory SQLite and a virtual
 * pacer clock. Every value printed comes from the actual offline runs.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initTelemetry } from "@context-autopsy/telemetry";
import { runFosselCaseStudyDemo } from "@context-autopsy/autopsy";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

delete process.env["SENTRY_DSN"];
delete process.env["OPENAI_API_KEY"];
delete process.env["GOOGLE_GENERATIVE_AI_API_KEY"];
delete process.env["LLM_PROVIDER"];

const telemetry = initTelemetry({
  enabled: false,
  tracesSampleRate: 0,
  environment: "offline-demo",
  release: "fossel-case-study-demo",
});

try {
  await runFosselCaseStudyDemo({ root, telemetry, out: (line) => console.log(line) });
} catch (error) {
  console.error(`demo:fossel failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
