/**
 * pnpm demo:autopsy [--seed N] [--reps N] [--db <path>-demo.db] [--export <file>] [--inspect]
 *
 * An entirely offline, SIMULATED demonstration. It reads no .env file and no credentials, sends
 * nothing to Sentry and makes no network request. It writes only to its own demo database.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DemoError, defaultDemoDatabasePath, inspectDemo, runDemo } from "@context-autopsy/autopsy";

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

const dbPath = option("--db") ?? defaultDemoDatabasePath(root);
const seedText = option("--seed");
const seed = seedText === undefined ? 7 : Number(seedText);
const repsText = option("--reps");
const reps = repsText === undefined ? undefined : Number(repsText);
if (
  !Number.isSafeInteger(seed) ||
  (reps !== undefined && (!Number.isSafeInteger(reps) || reps < 1 || reps > 50))
) {
  console.error("demo:autopsy failed: --seed must be a whole number and --reps from 1 to 50");
  process.exit(2);
}

try {
  if (argv.includes("--inspect")) {
    const result = inspectDemo({ dbPath, root, out: (line) => console.log(line) });
    process.exit(result.allReproducible ? 0 : 1);
  }
  await runDemo({
    root,
    dbPath,
    seed,
    screeningRepetitions: reps ?? 16,
    followUpRepetitions: reps ?? 12,
    diagnosticRepetitions: Math.min(reps ?? 4, 4),
    out: (line) => console.log(line),
    exportPath: resolve(option("--export") ?? dbPath.replace(/\.db$/, "-export.json")),
  });
} catch (error) {
  if (error instanceof DemoError) {
    console.error(`demo:autopsy failed: ${error.message}`);
    process.exit(2);
  }
  throw error;
}
