/**
 * Replays a recorded run with one change at a time, against fresh baselines.
 *
 *   pnpm lab:replay --run <run ID> --candidate <revision> [--repetitions N] [--seed S]
 *                   [--max-total-requests M] [--db <file>] [--out-db <new file>] [--list]
 *
 * The default is a DRY RUN: it needs no credentials, makes no network request, sends nothing to
 * Sentry and does not modify the source database (it reads a consistent snapshot of it). It prints
 * the plan and the largest number of model requests a live run could use.
 *
 * A live run needs --confirm-live, an explicit --max-total-requests, valid Gemini and Sentry
 * configuration, and evidence that is comparable with the source run. It never retries, never
 * switches provider or model, and never lets one run use more than the source run's budget (at
 * most six model requests).
 *
 * Telemetry is initialized before the model packages are loaded, so this entry point only parses
 * the command line itself and loads the rest afterwards.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  initTelemetry,
  loadTelemetryConfig,
  TelemetryConfigError,
} from "@context-autopsy/telemetry";
import { parseReplayArgs } from "./lab-replay-preflight.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const argv = process.argv.slice(2);
const { args, errors } = parseReplayArgs(argv);

let telemetry;
// Credentials are read only for a live run. A dry run never loads .env and never initializes Sentry.
if (errors.length === 0 && args.confirmLive) {
  if (existsSync(".env")) process.loadEnvFile(".env");
  try {
    const config = loadTelemetryConfig(process.env);
    telemetry = config.enabled ? initTelemetry(config) : undefined;
  } catch (error) {
    if (error instanceof TelemetryConfigError) {
      console.error(
        "lab:replay failed: invalid telemetry configuration; no model request was made",
      );
      for (const issue of error.issues) console.error(`  - ${issue}`);
      process.exit(2);
    }
    throw error;
  }
}

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
const { runLabReplay } = await import("./lab-replay-core.js");
const code = await runLabReplay(argv, {
  root,
  env: process.env,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  telemetry,
  signal: controller.signal,
});
await telemetry?.shutdown(2000);
process.exit(code);
