/**
 * Rewrites the generated headline table in README.md and docs/EVALUATION.md from the committed
 * benchmark results. It reads the results and changes only the text between the markers.
 *
 *   pnpm bench:docs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import { renderHeadline, withHeadline } from "../packages/autopsy/src/bench/index.js";
import type { BenchResults } from "../packages/autopsy/src/bench/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const results = JSON.parse(
  readFileSync(join(root, "benchmarks", "results", "offline-v1.1", "results.json"), "utf8"),
) as BenchResults;
const headline = renderHeadline(results);
for (const file of ["README.md", join("docs", "EVALUATION.md")]) {
  const path = join(root, file);
  const replaced = withHeadline(readFileSync(path, "utf8"), headline);
  const next = replaced;
  if (next === undefined) {
    console.error(`bench:docs failed: ${file} has no headline markers`);
    process.exit(1);
  }
  // The documents are kept in Prettier form, so the generated table is formatted the same way.
  const options = (await resolveConfig(path)) ?? {};
  writeFileSync(path, await format(next, { ...options, filepath: path }), "utf8");
  console.log(`Updated ${file}`);
}
