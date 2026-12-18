/**
 * Offline benchmark: NoGuard, BasicGuard and EnhancedGuard (cold and evidence-assisted) over all
 * twelve scenarios, with a SIMULATED model. No network, no credentials, no real Sentry.
 *
 *   pnpm bench:offline --dry-run      print the complete plan and the fingerprint, run nothing
 *   pnpm bench:offline --smoke        a small configuration for development
 *   pnpm bench:offline                the complete frozen configuration
 *   --out <dir>                       where results.json and summary.md go (a new directory)
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);

// This command never reads credentials: remove anything that could start a provider or Sentry.
for (const key of Object.keys(process.env)) {
  if (/^(SENTRY_|OPENAI_|GOOGLE_|GEMINI_|ANTHROPIC_|LLM_)/.test(key))
    Reflect.deleteProperty(process.env, key);
}

const option = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const known = new Set(["--dry-run", "--smoke", "--out", "--verbose"]);
for (const [i, a] of argv.entries()) {
  if (a.startsWith("--") && !known.has(a)) {
    console.error(`bench:offline failed: unknown option ${a}`);
    process.exit(2);
  }
  if (a === "--out" && (argv[i + 1] === undefined || argv[i + 1]?.startsWith("--"))) {
    console.error("bench:offline failed: --out needs a directory");
    process.exit(2);
  }
}

const bench = await import("../packages/autopsy/src/bench/index.js");

const smoke = argv.includes("--smoke");
let config;
try {
  config = smoke ? bench.buildOfflineConfig(root, "smoke") : bench.loadFrozenConfig(root);
} catch (error) {
  console.error(
    `bench:offline failed: ${error instanceof Error ? error.message : "invalid configuration"}`,
  );
  process.exit(2);
}
const fingerprint = bench.fingerprintOf(config);
const counts = bench.plannedCounts(config);
const order = bench.buildOrder(config);

const lines = [
  "=".repeat(100),
  `OFFLINE BENCHMARK ${config.benchmarkId} (${config.kind}). EVERYTHING BELOW IS SIMULATED.`,
  "A seeded random program stands in for the model. These numbers are not model failure rates.",
  "=".repeat(100),
  `Configuration fingerprint: ${fingerprint}`,
  `Statistics method: ${config.statistics.version}; ${config.statistics.bootstrapResamples} bootstrap resamples; seed ${config.seeds.bootstrap}`,
  `Guard policies: basic ${config.guards.basic.name}@${config.guards.basic.version} (${config.guards.basic.configHash.slice(0, 12)}), enhanced ${config.guards.enhanced.name}@${config.guards.enhanced.version} (${config.guards.enhanced.configHash.slice(0, 12)}); guard clock ${config.guards.clock}`,
  `Model: ${config.model.kind}, pull ${config.model.pull}, quota failure rate ${config.model.quotaFailureRate}`,
  "",
  `Scenarios (${counts.scenarios}: ${counts.faultyScenarios} faulty, ${counts.controlScenarios} clean controls):`,
  ...config.scenarios.map(
    (s) =>
      `  ${s.id.padEnd(42)} ${s.family.padEnd(14)} scenario ${s.scenarioHash.slice(0, 12)} fixture ${s.fixtureHash.slice(0, 12)}`,
  ),
  `Conditions: ${config.conditions.join(", ")}`,
  `Evaluation seeds (predeclared): ${config.seeds.evaluation[0]} to ${config.seeds.evaluation.at(-1)} (${counts.seeds})`,
  `Evidence seeds (disjoint): sources ${config.seeds.evidenceSources.join(",")}; investigations ${config.seeds.evidenceInvestigations.join(",")}; order seed ${config.seeds.order}`,
  `Evidence: ${config.evidence.repetitions} fresh runs per condition, top ${config.evidence.topCandidates} suspects, ${counts.evidenceInvestigations} investigations planned`,
  `Execution: ${counts.blocks} blocks of ${counts.conditions} conditions, shuffled by order seed; first block ${order[0]?.scenarioId} seed ${order[0]?.seed} runs ${order[0]?.conditions.join(" > ")}`,
  `Order fingerprint: ${bench.orderFingerprint(order)}`,
  `PLANNED EXECUTIONS: evaluation ${counts.evaluationExecutions} (exact); evidence generation at most ${counts.evidenceExecutionsMax}`,
];

if (argv.includes("--dry-run")) {
  for (const line of lines) console.log(line);
  console.log("Dry run: nothing was executed.");
  process.exit(0);
}

const outDir = resolve(
  option("--out") ??
    join(
      root,
      ".context-autopsy",
      "bench",
      `${config.benchmarkId}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
    ),
);
if (existsSync(join(outDir, "results.json"))) {
  console.error(`bench:offline failed: ${outDir} already holds results. Choose a new directory.`);
  process.exit(2);
}
for (const line of lines) console.log(line);

const { telemetry, capture } = bench.createBenchTelemetry();
const controller = new AbortController();
process.once("SIGINT", () => {
  console.error("\nCancelling after the current execution. Partial results will be written.");
  controller.abort();
});

const outcome = await bench.runBenchmark({
  root,
  config,
  telemetry,
  capture,
  signal: controller.signal,
  onProgress: (line) => console.log(line),
});
const files = bench.writeResults(outDir, outcome.results);
const r = outcome.results;
console.log("");
console.log(
  `Status: ${r.status}. Executions: ${r.planned.evaluationAttempted} of ${r.planned.evaluationExecutions}. Evidence records: ${r.evidence.records}.`,
);
console.log(`Deterministic fingerprint: ${r.reproducibility.deterministicFingerprint}`);
console.log(
  `Telemetry: in-memory transport, ${r.privacy.envelopesChecked} envelopes checked, ${r.privacy.leaks} leaks.`,
);
console.log(`Results: ${files.json}`);
console.log(`Summary: ${files.markdown}`);
for (const p of outcome.problems) console.error(`INTEGRITY PROBLEM: ${p}`);
await telemetry.shutdown?.();
process.exit(
  outcome.problems.length > 0 || r.privacy.leaks > 0 ? 1 : r.status === "complete" ? 0 : 3,
);
