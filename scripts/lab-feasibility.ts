/**
 * pnpm lab:feasibility [--db <new isolated file>] [--confirm-live]
 *
 * Single-baseline feasibility pilot under the explicitly versioned p11-feasibility-v1 protocol.
 * The default is a DRY RUN: no credentials, no network, no Sentry, no database and no model
 * request. A live run reads credentials before model packages load, runs exactly one baseline
 * run with at most 12 requests, never retries and never falls back to another provider or model.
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
        "lab:feasibility failed: invalid telemetry configuration; no model request was made",
      );
      for (const issue of error.issues) console.error(`  - ${issue}`);
      process.exit(2);
    }
    throw error;
  }
}

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
const { runFosselFeasibility } = await import("@context-autopsy/autopsy");
const code = await runFosselFeasibility(argv, {
  root,
  env: process.env,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  telemetry,
  signal: controller.signal,
});
await telemetry?.shutdown(2000);
process.exit(code);
