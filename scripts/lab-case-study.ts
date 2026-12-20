/**
 * pnpm lab:case-study [--db <new isolated file>] [--confirm-live]
 *
 * Prepares and (only with explicit approval and --confirm-live) runs the P11 Fossel case study.
 * The default is a DRY RUN: no credentials, no network, no Sentry, no database and no model
 * request. A live run reads credentials before model packages load, never retries, never falls
 * back to another provider or model and never exceeds six requests per run or 96 combined.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  initTelemetry,
  loadTelemetryConfig,
  TelemetryConfigError,
} from "@context-autopsy/telemetry";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const argv = process.argv.slice(2);
// Minimal check before model packages load. The core parses and validates the full command line.
const liveRequested = argv.includes("--confirm-live");

let telemetry;
if (liveRequested) {
  if (existsSync(".env")) process.loadEnvFile(".env");
  try {
    const config = loadTelemetryConfig(process.env);
    telemetry = config.enabled ? initTelemetry(config) : undefined;
  } catch (error) {
    if (error instanceof TelemetryConfigError) {
      console.error(
        "lab:case-study failed: invalid telemetry configuration; no model request was made",
      );
      for (const issue of error.issues) console.error(`  - ${issue}`);
      process.exit(2);
    }
    throw error;
  }
}

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
const { runFosselCaseStudy } = await import("./lab-case-study-core.js");
const code = await runFosselCaseStudy(argv, {
  root,
  env: process.env,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  telemetry,
  signal: controller.signal,
});
await telemetry?.shutdown(2000);
process.exit(code);
