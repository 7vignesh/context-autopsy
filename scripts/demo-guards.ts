/**
 * pnpm demo:guards [--seed N] [--reps N] [--samples N] [--verbose] [--db <path>-demo.db] [--export <file>] [--inspect]
 *
 * An entirely offline, SIMULATED demonstration of context guards. It reads no .env file and no
 * credentials, sends nothing to Sentry and makes no network request. It writes only to its own
 * demo database.
 */
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DemoError,
  GUARD_DEMO_DB_NAME,
  inspectGuardDemo,
  runGuardDemo,
} from "@context-autopsy/autopsy";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  const value = i >= 0 ? argv[i + 1] : undefined;
  return value !== undefined && !value.startsWith("--") ? value : undefined;
};

// Nothing in this process may use credentials, even if they are set in the shell.
delete process.env["SENTRY_DSN"];
delete process.env["OPENAI_API_KEY"];
delete process.env["GOOGLE_GENERATIVE_AI_API_KEY"];
delete process.env["LLM_PROVIDER"];

const dbPath = option("--db") ?? join(root, ".context-autopsy", "demo", GUARD_DEMO_DB_NAME);
const seedText = option("--seed");
const seed = seedText === undefined ? 1 : Number(seedText);
const repsText = option("--reps");
const reps = repsText === undefined ? 20 : Number(repsText);
const samplesText = option("--samples");
const samples = samplesText === undefined ? 3 : Number(samplesText);
if (
  !Number.isSafeInteger(seed) ||
  !Number.isSafeInteger(reps) ||
  reps < 10 ||
  reps > 50 ||
  !Number.isSafeInteger(samples) ||
  samples < 1 ||
  samples > 20
) {
  console.error(
    "demo:guards failed: --seed must be a whole number, --reps from 10 to 50 and --samples from 1 to 20",
  );
  process.exit(2);
}

try {
  if (argv.includes("--inspect")) {
    inspectGuardDemo({ dbPath, root, out: (line) => console.log(line) });
    process.exit(0);
  }
  await runGuardDemo({
    root,
    dbPath,
    seed,
    historyRepetitions: reps,
    samples,
    verbose: argv.includes("--verbose"),
    out: (line) => console.log(line),
    exportPath: resolve(option("--export") ?? dbPath.replace(/\.db$/, "-export.json")),
  });
} catch (error) {
  if (error instanceof DemoError) {
    console.error(`demo:guards failed: ${error.message}`);
    process.exit(2);
  }
  throw error;
}
