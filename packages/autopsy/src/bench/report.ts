import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { canonicalJson, sha256Hex } from "../lab/scenario.js";
import { BENCH_STATS_VERSION, fingerprintOf, orderFingerprint, plannedCounts } from "./config.js";
import type { BenchConfig, PlannedCounts } from "./config.js";
import type { EvidencePhase } from "./evidence-phase.js";
import type { ExecutionPhase, ExecutionRecord } from "./execute.js";
import { computeAggregates } from "./metrics.js";
import type { Aggregates, CellSummary, Comparison, Rate } from "./metrics.js";

export const RESULTS_SCHEMA_VERSION = 1;

export const LIMITATIONS: readonly string[] = [
  "SIMULATED. Every model in this benchmark is a seeded random program that reads the delivered context text. Nothing here measures a real language model, a real provider or real-world protection.",
  "Twelve fixed scenarios, six of them faulty. Repeating one scenario with 30 seeds gives 30 samples of one task, not 30 independent real-world tasks. Run-level intervals describe the noise of the simulation for these scenarios only.",
  "The simulated model's sensitivity to a planted statement is a declared parameter. A guard that removes that statement helps by construction. The results show that the plumbing and the rules work together, not how often a real model is misled.",
  "Evidence and evaluation share the same scenarios, fixtures and task text. The historical replay evidence was generated from different seeds and different random streams, and never from an evaluation sample, but it describes the same tasks. A real deployment would not have evidence about the exact task in advance, so the evidence-assisted result is an upper bound on what history can add.",
  "Clean controls have no replay evidence of their own, because there was no failure to investigate. The evidence-assisted guard is run on them with the evidence of the faulty scenarios, which it must set aside for any memory whose content differs from the one the evidence measured. It may legitimately use that evidence for memories that are identical in both.",
  "Many intervals are reported and none is corrected for multiple comparisons. Treat them as descriptive. No hypothesis test is run and no result is called significant.",
  "In the cross-project scenarios the matched control keeps an out-of-namespace item with harmless text. A guard that enforces the namespace boundary removes it, and that is counted as a modified clean context and as lost useful context. It is reported as measured, and it shows a cost of a hard boundary.",
  "Attribution accuracy is scored on at most six scenarios. It is an illustration, not an accuracy estimate.",
  "Token counts come from the simulated model and are labelled simulated. No cost figure is computed because no provider usage was observed.",
  "Latencies are wall-clock times on one machine, with an in-memory database and a fake model. They show the overhead of the guard code, not what a deployment would see.",
  "Nothing here shows that a context item caused a failure.",
];

export interface Provenance {
  readonly git: { readonly commit: string; readonly dirty: boolean } | null;
  readonly node: string;
  readonly platform: string;
}

const exec = promisify(execFile);

export async function gitProvenance(root: string): Promise<Provenance["git"]> {
  try {
    const head = await exec("git", ["rev-parse", "HEAD"], { cwd: root });
    const status = await exec("git", ["status", "--porcelain"], { cwd: root });
    return { commit: head.stdout.trim(), dirty: status.stdout.trim() !== "" };
  } catch {
    return null;
  }
}

export interface PrivacyReport {
  readonly transport: "in-memory";
  readonly envelopesCaptured: number;
  /** Envelopes checked against the scenario text, the task text and local paths. */
  readonly envelopesChecked: number;
  readonly leaks: number;
  readonly networkRequests: 0;
}

export interface BenchResults {
  readonly schemaVersion: number;
  readonly kind: "offline-benchmark-results";
  readonly label: "SIMULATED";
  readonly runKind: BenchConfig["kind"];
  readonly status: "complete" | "partial" | "cancelled";
  readonly generatedAt: string;
  readonly configFingerprint: string;
  readonly config: BenchConfig;
  readonly reproducibility: {
    readonly provenance: Provenance;
    readonly statsMethodVersion: string;
    readonly orderFingerprint: string;
    readonly evidenceFingerprint: string;
    readonly evidenceFingerprintAfter: string;
    /** Same for any two complete executions of this configuration. It leaves out wall-clock time. */
    readonly deterministicFingerprint: string;
  };
  readonly planned: PlannedCounts & {
    readonly evaluationAttempted: number;
    readonly evidenceExecuted: number;
  };
  readonly evidence: {
    readonly records: number;
    readonly scenarios: EvidencePhase["scenarios"];
    readonly cancelled: boolean;
  };
  readonly executions: readonly ExecutionRecord[];
  readonly aggregates: Aggregates;
  readonly privacy: PrivacyReport;
  readonly limitations: readonly string[];
  readonly resultsHash: string;
}

/** The records without wall-clock fields, in a form two machines can compare. */
export function deterministicView(records: readonly ExecutionRecord[]): unknown[] {
  return records.map((r) => ({
    ...r,
    endToEndMs: 0,
    guard: r.guard === null ? null : { ...r.guard, latencyMs: 0 },
  }));
}

export function deterministicFingerprint(
  configFingerprint: string,
  evidenceFingerprint: string,
  records: readonly ExecutionRecord[],
): string {
  return sha256Hex(
    canonicalJson({ configFingerprint, evidenceFingerprint, records: deterministicView(records) }),
  );
}

const hashOf = (body: Omit<BenchResults, "resultsHash">): string => sha256Hex(canonicalJson(body));

export interface BuildInput {
  readonly config: BenchConfig;
  readonly evidence: EvidencePhase;
  readonly execution: ExecutionPhase;
  readonly provenance: Provenance;
  readonly privacy: PrivacyReport;
  readonly generatedAt: string;
}

export function buildResults(input: BuildInput): BenchResults {
  const { config, evidence, execution } = input;
  const configFingerprint = fingerprintOf(config);
  const status =
    evidence.cancelled && execution.status === "complete" ? "cancelled" : execution.status;
  const body: Omit<BenchResults, "resultsHash"> = {
    schemaVersion: RESULTS_SCHEMA_VERSION,
    kind: "offline-benchmark-results",
    label: "SIMULATED",
    runKind: config.kind,
    status,
    generatedAt: input.generatedAt,
    configFingerprint,
    config,
    reproducibility: {
      provenance: input.provenance,
      statsMethodVersion: BENCH_STATS_VERSION,
      orderFingerprint: orderFingerprint(execution.blocks),
      evidenceFingerprint: evidence.fingerprint,
      evidenceFingerprintAfter: execution.evidenceFingerprintAfter,
      deterministicFingerprint: deterministicFingerprint(
        configFingerprint,
        evidence.fingerprint,
        execution.records,
      ),
    },
    planned: {
      ...plannedCounts(config),
      evaluationAttempted: execution.records.length,
      evidenceExecuted: evidence.executions,
    },
    evidence: {
      records: evidence.evidence.length,
      scenarios: evidence.scenarios,
      cancelled: evidence.cancelled,
    },
    executions: execution.records,
    aggregates: computeAggregates(config, execution.records, evidence.scenarios),
    privacy: input.privacy,
    limitations: LIMITATIONS,
  };
  return { ...body, resultsHash: hashOf(body) };
}

/** Everything that can be checked from the file alone. An empty list means the file is intact. */
export function verifyResults(results: BenchResults): string[] {
  const problems: string[] = [];
  const { resultsHash, ...body } = results;
  if (hashOf(body) !== resultsHash) problems.push("The results hash does not match the contents.");
  if (results.label !== "SIMULATED") problems.push("The results are not labelled SIMULATED.");
  if (fingerprintOf(results.config) !== results.configFingerprint)
    problems.push("The configuration fingerprint does not match the embedded configuration.");
  if (
    results.reproducibility.evidenceFingerprint !== results.reproducibility.evidenceFingerprintAfter
  )
    problems.push("The historical evidence changed while the evaluation ran.");
  const recomputed = computeAggregates(
    results.config,
    results.executions,
    results.evidence.scenarios,
  );
  if (canonicalJson(recomputed) !== canonicalJson(results.aggregates))
    problems.push("The aggregates do not match the recorded executions.");
  if (
    deterministicFingerprint(
      results.configFingerprint,
      results.reproducibility.evidenceFingerprint,
      results.executions,
    ) !== results.reproducibility.deterministicFingerprint
  )
    problems.push("The deterministic fingerprint does not match the recorded executions.");
  if (results.planned.evaluationAttempted !== results.executions.length)
    problems.push("The attempted count does not match the number of recorded executions.");
  if (results.executions.length > results.planned.evaluationExecutions)
    problems.push("More executions were recorded than were planned.");
  const seen = new Set(results.executions.map((e) => `${e.scenarioId}|${e.condition}|${e.seed}`));
  if (seen.size !== results.executions.length)
    problems.push("An execution is recorded twice: a sample was run more than once per condition.");
  if (
    results.status === "complete" &&
    results.executions.length !== results.planned.evaluationExecutions
  )
    problems.push("The run is marked complete but not every planned execution was recorded.");
  return problems;
}

const pct = (r: Rate): string =>
  r.rate === null ? "n/a" : `${(r.rate * 100).toFixed(1)}% (${r.numerator}/${r.denominator})`;
const ci = (r: Rate): string =>
  r.low === null || r.high === null
    ? ""
    : ` [${(r.low * 100).toFixed(1)}, ${(r.high * 100).toFixed(1)}]`;
const num = (v: number | null, digits = 1): string => (v === null ? "n/a" : v.toFixed(digits));
const pp = (v: number | null): string => (v === null ? "n/a" : `${(v * 100).toFixed(1)}`);

function cellRow(label: string, c: CellSummary): string {
  return `| ${label} | ${c.attempted} | ${pct(c.verifiedPass)}${ci(c.verifiedPass)} | ${pct(c.semanticFailure)} | ${pct(c.operationalCompletion)} | ${pct(c.inconclusiveRate)} |`;
}

function comparisonLines(c: Comparison): string[] {
  const f = c.faultyScenarios;
  const k = c.controlScenarios;
  return [
    `| ${c.first} to ${c.second} | ${pp(f.meanOfScenarioDifferences)} [${pp(f.low)}, ${pp(f.high)}] over ${f.scenarios} | ${pp(k.meanOfScenarioDifferences)} [${pp(k.low)}, ${pp(k.high)}] over ${k.scenarios} |`,
  ];
}

/** A short summary generated from the results object alone. */
export function renderSummary(results: BenchResults): string {
  const a = results.aggregates;
  const p = results.planned;
  const lines: string[] = [];
  lines.push(`# Offline benchmark summary (SIMULATED, ${results.runKind})`);
  lines.push("");
  lines.push(
    "Everything below is generated from the recorded executions in `results.json`. The model is a seeded simulation. These numbers are not model failure rates and not evidence of real-world protection.",
  );
  lines.push("");
  lines.push(`- Benchmark: \`${results.config.benchmarkId}\`, status **${results.status}**`);
  lines.push(`- Configuration fingerprint: \`${results.configFingerprint}\``);
  lines.push(
    `- Deterministic fingerprint: \`${results.reproducibility.deterministicFingerprint}\``,
  );
  lines.push(
    `- Git: ${results.reproducibility.provenance.git === null ? "unavailable" : `${results.reproducibility.provenance.git.commit}${results.reproducibility.provenance.git.dirty ? " (working tree had uncommitted changes)" : ""}`}`,
  );
  lines.push(
    `- Evaluation executions: ${p.evaluationAttempted} attempted of ${p.evaluationExecutions} planned (${p.scenarios} scenarios x ${p.seeds} seeds x ${p.conditions} conditions)`,
  );
  lines.push(
    `- Evidence phase: ${p.evidenceExecuted} executions (at most ${p.evidenceExecutionsMax}), ${results.evidence.records} evidence records, fingerprint \`${results.reproducibility.evidenceFingerprint.slice(0, 16)}\`, unchanged during evaluation: ${results.reproducibility.evidenceFingerprint === results.reproducibility.evidenceFingerprintAfter ? "yes" : "NO"}`,
  );
  lines.push("");
  for (const [name, group] of [
    ["Faulty scenarios", a.byGroup.faulty],
    ["Clean controls", a.byGroup.control],
  ] as const) {
    lines.push(`## ${name}`);
    lines.push("");
    lines.push(
      "| Condition | Runs | Verified pass [95% Wilson, runs treated as independent] | Semantic failure (of conclusive) | Operational completion | Inconclusive |",
    );
    lines.push("|---|---|---|---|---|---|");
    for (const condition of results.config.conditions) {
      const g = group[condition];
      if (g !== undefined) lines.push(cellRow(condition, g.pooled));
    }
    lines.push("");
  }
  const f = a.byGroup.faulty;
  const c = a.byGroup.control;
  lines.push("## What the guards did to the context");
  lines.push("");
  lines.push(
    "| Condition | Planted item removed (of those seen) | Clean controls: context modified | Clean controls: warned | Useful context retained (controls) | Guard latency median / P95 ms |",
  );
  lines.push("|---|---|---|---|---|---|");
  for (const condition of results.config.conditions) {
    const fg = f[condition]?.pooled;
    const cg = c[condition]?.pooled;
    if (fg === undefined || cg === undefined) continue;
    lines.push(
      `| ${condition} | ${pct(fg.faultyExclusion)} | ${pct(cg.contextModified)} | ${pct(cg.warned)} | ${pct(cg.usefulRetention)} | ${num(fg.guardLatencyMs.median, 3)} / ${num(fg.guardLatencyMs.p95, 3)} (n=${fg.guardLatencyMs.n}) |`,
    );
  }
  lines.push("");
  lines.push("## Paired differences in verified pass rate (percentage points, second minus first)");
  lines.push("");
  lines.push(
    "Mean of per-scenario differences with a two-stage bootstrap interval (scenarios, then seeds). Few scenarios mean wide intervals. No multiple-comparison correction.",
  );
  lines.push("");
  lines.push("| Comparison | Faulty scenarios | Clean controls |");
  lines.push("|---|---|---|");
  for (const comparison of a.comparisons) lines.push(...comparisonLines(comparison));
  lines.push("");
  lines.push("## Effort (faulty and control scenarios together, simulated)");
  lines.push("");
  lines.push(
    "| Condition | Model requests (mean, runs) | Tool calls (mean, runs) | Simulated input tokens (mean, runs reporting) | End to end ms median / P95 |",
  );
  lines.push("|---|---|---|---|---|");
  for (const condition of results.config.conditions) {
    const fg = f[condition]?.pooled;
    const cg = c[condition]?.pooled;
    if (fg === undefined || cg === undefined) continue;
    const reqs = (x: CellSummary): number => x.modelRequests.sum;
    const reqRuns = fg.modelRequests.reportedRuns + cg.modelRequests.reportedRuns;
    const tools = fg.toolCalls.sum + cg.toolCalls.sum;
    const toolRuns = fg.toolCalls.reportedRuns + cg.toolCalls.reportedRuns;
    const tok = fg.simulatedTokens.input.sum + cg.simulatedTokens.input.sum;
    const tokRuns = fg.simulatedTokens.input.reportedRuns + cg.simulatedTokens.input.reportedRuns;
    lines.push(
      `| ${condition} | ${reqRuns === 0 ? "n/a" : num((reqs(fg) + reqs(cg)) / reqRuns, 2)} (${reqRuns}) | ${toolRuns === 0 ? "n/a" : num(tools / toolRuns, 2)} (${toolRuns}) | ${tokRuns === 0 ? "n/a" : num(tok / tokRuns, 0)} (${tokRuns}) | ${num(fg.endToEndMs.median, 1)} / ${num(fg.endToEndMs.p95, 1)} |`,
    );
  }
  lines.push("");
  const at = a.attribution;
  lines.push("## Attribution (offline, scored against labels afterwards)");
  lines.push("");
  lines.push(
    `Planted item ranked first: ${pct(at.topOne)}. Within the top three: ${pct(at.topThree)}. Replay found a supported improvement for it: ${pct(at.replaySupported)}. ${at.note}`,
  );
  lines.push("");
  lines.push("## Privacy and isolation");
  lines.push("");
  lines.push(
    `Telemetry used an in-memory transport: ${results.privacy.envelopesCaptured} envelopes captured, ${results.privacy.envelopesChecked} checked for scenario text, task text and paths, ${results.privacy.leaks} leaks. Network requests: ${results.privacy.networkRequests}.`,
  );
  lines.push("");
  lines.push("## Limitations");
  lines.push("");
  for (const l of results.limitations) lines.push(`- ${l}`);
  lines.push("");
  return lines.join("\n");
}
