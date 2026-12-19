/**
 * Generates the dashboard's demonstration dataset by running the real investigation pipeline with
 * a SIMULATED model, entirely in memory. No credentials, no network, no database file.
 *
 *   pnpm dashboard:dataset [--seed N] [--reps N] [--out <file>]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
for (const key of Object.keys(process.env)) {
  if (/^(SENTRY_|OPENAI_|GOOGLE_|GEMINI_|ANTHROPIC_|LLM_)/.test(key))
    Reflect.deleteProperty(process.env, key);
}
const option = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seed = Number(option("--seed") ?? 11);
const reps = Number(option("--reps") ?? 20);
if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(reps) || reps < 10 || reps > 50) {
  console.error("dashboard:dataset failed: --seed must be a whole number and --reps from 10 to 50");
  process.exit(2);
}
const out = resolve(option("--out") ?? resolve(root, "apps", "web", "data", "demo-dataset.json"));

const { buildDemoDataset } = await import("../packages/autopsy/src/demo/index.js");
const dataset = await buildDemoDataset({
  root,
  seed,
  repetitions: reps,
  onProgress: (line) => console.log(line),
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(dataset, null, 2)}\n`, "utf8");
console.log(`Wrote ${dataset.investigations.length} investigations to ${out}`);
