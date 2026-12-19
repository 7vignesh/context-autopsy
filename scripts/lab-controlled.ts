/**
 * pnpm lab:controlled [--db <new isolated file>] [--confirm-live]
 *
 * Final P11D controlled counterfactual investigation from the completed P11C pilot source under
 * the explicitly versioned p11-controlled-v1 protocol. Dry run by default: no credentials, no
 * network, no Sentry, no new database and no model request. A live run snapshots the pilot
 * database into a new investigation database; it never modifies the pilot database, never
 * retries or falls back, and never exceeds the frozen 180-request combined ceiling.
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
        "lab:controlled failed: invalid telemetry configuration; no model request was made",
      );
      for (const issue of error.issues) console.error(`  - ${issue}`);
      process.exit(2);
    }
    throw error;
  }
}

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
const { runFosselControlled } = await import("@context-autopsy/autopsy");
const code = await runFosselControlled(argv, {
  root,
  env: process.env,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  telemetry,
  signal: controller.signal,
});
await telemetry?.shutdown(2000);
process.exit(code);
