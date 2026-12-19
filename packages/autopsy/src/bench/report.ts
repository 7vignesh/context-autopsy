import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { canonicalJson, sha256Hex } from "../lab/scenario.js";
import { BENCH_STATS_VERSION, fingerprintOf, orderFingerprint, plannedCounts } from "./config.js";
import type { BenchConfig, PlannedCounts } from "./config.js";
import type { EvidencePhase } from "./evidence-phase.js";
import type { ExecutionPhase, ExecutionRecord } from "./execute.js";
import { computeAggregates } from "./metrics.js";
import type {
  Aggregates,
  CellSummary,
  Comparison,
  GroupSummary,
  PooledPaired,
  Rate,
} from "./metrics.js";

/**
 * Version 2 adds `timing`, per-execution `removals`, `contextEffects`, `byMatchedFamily` and
 * per-family paired comparisons. A consumer reads `schemaVersion` first.
 */
export const RESULTS_SCHEMA_VERSION = 2;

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

export interface Timing {
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly evidencePhaseMs: number;
  readonly evaluationPhaseMs: number;
}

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
  /** Attempts to open a network connection during the run. The run fails if this is not zero. */
  readonly networkRequests: number;
}

export interface BenchResults {
  readonly schemaVersion: number;
  readonly kind: "offline-benchmark-results";
  readonly label: "SIMULATED";
  readonly runKind: BenchConfig["kind"];
  readonly status: "complete" | "partial" | "cancelled";
  readonly generatedAt: string;
  readonly timing: Timing;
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
  readonly timing: Timing;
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
    timing: input.timing,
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
const pp = (v: number | null): string => (v === null ? "n/a" : (v * 100).toFixed(1));
const interval = (p: PooledPaired): string =>
  p.meanOfScenarioDifferences === null
    ? "n/a"
    : `${pp(p.meanOfScenarioDifferences)} [${pp(p.low)}, ${pp(p.high)}] (${p.scenarios} scenarios)${p.degenerate ? " no variation" : ""}`;
const minutes = (ms: number): string => `${(ms / 60000).toFixed(1)} min`;
const FAMILY_TITLE: Record<string, string> = {
  stale: "Stale context",
  contradictory: "Contradictory context",
  cross_project: "Cross-project contamination",
};

function cellRow(label: string, c: CellSummary): string {
  return `| ${label} | ${c.attempted} | ${pct(c.verifiedPass)}${ci(c.verifiedPass)} | ${pct(c.semanticFailure)} | ${pct(c.operationalCompletion)} | ${pct(c.inconclusiveRate)} |`;
}

const HEAD =
  "| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |\n|---|---|---|---|---|---|";

/** A summary generated from the results object alone. */
export function renderSummary(results: BenchResults): string {
  const a = results.aggregates;
  const p = results.planned;
  const conds = results.config.conditions;
  const lines: string[] = [];
  const table = (rows: Readonly<Record<string, GroupSummary>>): void => {
    lines.push(HEAD);
    for (const c of conds) {
      const g = rows[c];
      if (g !== undefined) lines.push(cellRow(c, g.pooled));
    }
    lines.push("");
  };
  lines.push(`# Offline benchmark summary (SIMULATED, ${results.runKind})`);
  lines.push("");
  lines.push(
    "Everything below is generated from the recorded executions in `results.json`. The model is a seeded simulation. These numbers are not model failure rates, not cost savings and not evidence of real-world protection.",
  );
  lines.push("");
  lines.push(`- Benchmark: \`${results.config.benchmarkId}\`, status **${results.status}**`);
  lines.push(`- Configuration fingerprint: \`${results.configFingerprint}\``);
  lines.push(
    `- Deterministic fingerprint: \`${results.reproducibility.deterministicFingerprint}\``,
  );
  const git = results.reproducibility.provenance.git;
  lines.push(
    `- Git: ${git === null ? "unavailable" : `${git.commit}${git.dirty ? " (working tree had uncommitted changes)" : " (clean working tree)"}`}`,
  );
  lines.push(
    `- Duration: ${minutes(results.timing.durationMs)} (evidence phase ${minutes(results.timing.evidencePhaseMs)}, evaluation ${minutes(results.timing.evaluationPhaseMs)})`,
  );
  lines.push(
    `- Evaluation executions: ${p.evaluationAttempted} attempted of ${p.evaluationExecutions} planned (${p.scenarios} scenarios x ${p.seeds} seeds x ${p.conditions} conditions)`,
  );
  lines.push(
    `- Evidence phase: ${p.evidenceExecuted} executions (at most ${p.evidenceExecutionsMax}), ${results.evidence.records} evidence records, fingerprint \`${results.reproducibility.evidenceFingerprint.slice(0, 16)}\`, unchanged during evaluation: ${results.reproducibility.evidenceFingerprint === results.reproducibility.evidenceFingerprintAfter ? "yes" : "NO"}`,
  );
  lines.push("");
  lines.push("## All scenarios, four conditions");
  lines.push("");
  lines.push("### Faulty scenarios (6)");
  lines.push("");
  table(a.byGroup.faulty);
  lines.push("### Matched clean controls (6)");
  lines.push("");
  table(a.byGroup.control);
  lines.push(
    "Intervals treat runs as independent, which they are not (30 seeds of 6 fixed tasks). They describe simulation noise for these scenarios only.",
  );
  lines.push("");
  lines.push("## Per family");
  lines.push("");
  for (const [family, groups] of Object.entries(a.byMatchedFamily)) {
    lines.push(`### ${FAMILY_TITLE[family] ?? family}: faulty scenarios`);
    lines.push("");
    table(groups.faulty);
    lines.push(`### ${FAMILY_TITLE[family] ?? family}: matched clean controls`);
    lines.push("");
    table(groups.control);
  }
  lines.push("## Per scenario: verified pass");
  lines.push("");
  lines.push(`| Scenario | ${conds.join(" | ")} |`);
  lines.push(`|---|${conds.map(() => "---").join("|")}|`);
  for (const s of results.config.scenarios) {
    const cells = conds.map((c) => {
      const cell = a.byScenario[s.id]?.[c];
      return cell === undefined ? "n/a" : pct(cell.verifiedPass);
    });
    lines.push(`| ${s.id} | ${cells.join(" | ")} |`);
  }
  lines.push("");
  lines.push("## What the guards did to the context");
  lines.push("");
  lines.push(
    "| Condition | Planted item removed (items, of those seen) | Faulty scenarios: runs with the planted item removed | Useful context retained, controls (items) |",
  );
  lines.push("|---|---|---|---|");
  for (const c of conds) {
    const fg = a.byGroup.faulty[c]?.pooled;
    const cg = a.byGroup.control[c]?.pooled;
    const fe = a.contextEffects.faulty[c];
    if (fg === undefined || cg === undefined || fe === undefined) continue;
    lines.push(
      `| ${c} | ${pct(fg.faultyExclusion)} | ${pct(fe.plantedFaultRemoved)} | ${pct(cg.usefulRetention)} |`,
    );
  }
  lines.push("");
  lines.push("## Clean-control analysis");
  lines.push("");
  lines.push(
    "A modified control is not automatically a false positive. A memory from another project's namespace may be harmless and still has to be removed for project isolation. The measures below separate the two. Namespace membership and the planted label are read after each run, never by a guard.",
  );
  lines.push("");
  lines.push(
    "| Condition | Context modified | Any item excluded | Namespace boundary enforced (required) | Boundary removals of a clean item | Authorized in-namespace item excluded (false positive) | Authorized item demoted |",
  );
  lines.push("|---|---|---|---|---|---|---|");
  for (const c of conds) {
    const e = a.contextEffects.control[c];
    if (e === undefined) continue;
    lines.push(
      `| ${c} | ${pct(e.modified)} | ${pct(e.anyExclusion)} | ${pct(e.boundaryEnforcement)} | ${pct(e.boundaryEnforcementOnClean)} | ${pct(e.authorizedExclusion)} | ${pct(e.authorizedDemotion)} |`,
    );
  }
  lines.push("");
  lines.push("Removals by recorded reason in the controls:");
  lines.push("");
  for (const c of conds) {
    const e = a.contextEffects.control[c];
    if (e === undefined) continue;
    const reasons = Object.entries(e.byReason)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ");
    lines.push(
      `- ${c}: ${e.items.excluded} excluded and ${e.items.demoted} demoted items (${e.items.outOfNamespaceClean} out-of-namespace clean, ${e.items.authorizedClean} authorized clean)${reasons === "" ? "" : `; ${reasons}`}`,
    );
  }
  lines.push("");
  lines.push("### Collateral in the faulty scenarios");
  lines.push("");
  lines.push(
    "| Condition | Authorized in-namespace clean item excluded | Authorized item demoted | Out-of-namespace clean item removed |",
  );
  lines.push("|---|---|---|---|");
  for (const c of conds) {
    const e = a.contextEffects.faulty[c];
    if (e === undefined) continue;
    lines.push(
      `| ${c} | ${pct(e.authorizedExclusion)} | ${pct(e.authorizedDemotion)} | ${pct(e.boundaryEnforcementOnClean)} |`,
    );
  }
  lines.push("");
  lines.push("## Paired differences in verified pass rate (percentage points, second minus first)");
  lines.push("");
  lines.push(
    "Mean of per-scenario differences over the same seeds, with a two-stage bootstrap interval (scenarios, then seeds). Few scenarios make the intervals wide. No multiple-comparison correction.",
  );
  lines.push("");
  const name = (c: Comparison): string => `${c.first} to ${c.second}`;
  const group = (title: string, picks: readonly [string, string][]): void => {
    lines.push(`### ${title}`);
    lines.push("");
    lines.push("| Comparison | Faulty scenarios | Clean controls |");
    lines.push("|---|---|---|");
    for (const [first, second] of picks) {
      const c = a.comparisons.find((x) => x.first === first && x.second === second);
      if (c !== undefined)
        lines.push(
          `| ${name(c)} | ${interval(c.faultyScenarios)} | ${interval(c.controlScenarios)} |`,
        );
    }
    lines.push("");
  };
  group("Versus NoGuard", [
    ["none", "basic"],
    ["none", "enhanced_cold"],
    ["none", "enhanced_evidence"],
  ]);
  group("Versus BasicGuard", [
    ["basic", "enhanced_cold"],
    ["basic", "enhanced_evidence"],
  ]);
  group("Incremental benefit of historical evidence", [["enhanced_cold", "enhanced_evidence"]]);
  lines.push("### By family (faulty scenarios, second minus first)");
  lines.push("");
  lines.push(
    `| Comparison | ${Object.keys(a.byMatchedFamily)
      .map((f) => FAMILY_TITLE[f] ?? f)
      .join(" | ")} |`,
  );
  lines.push(
    `|---|${Object.keys(a.byMatchedFamily)
      .map(() => "---")
      .join("|")}|`,
  );
  for (const c of a.comparisons)
    lines.push(
      `| ${name(c)} | ${Object.keys(a.byMatchedFamily)
        .map((f) => interval(c.families[f]?.faulty as PooledPaired))
        .join(" | ")} |`,
    );
  lines.push("");
  lines.push("## Guard overhead and effort (simulated, all 720 runs per condition)");
  lines.push("");
  lines.push(
    "| Condition | Guard latency median / P95 ms | Model requests (mean, runs) | Tool calls (mean, runs) | Simulated input tokens (mean, runs reporting) | End to end ms median / P95 |",
  );
  lines.push("|---|---|---|---|---|---|");
  for (const condition of conds) {
    const o = a.overall[condition];
    if (o === undefined) continue;
    lines.push(
      `| ${condition} | ${num(o.guardLatencyMs.median, 3)} / ${num(o.guardLatencyMs.p95, 3)} (n=${o.guardLatencyMs.n}) | ${num(o.modelRequests.mean, 2)} (${o.modelRequests.reportedRuns}) | ${num(o.toolCalls.mean, 2)} (${o.toolCalls.reportedRuns}) | ${num(o.simulatedTokens.input.mean, 0)} (${o.simulatedTokens.input.reportedRuns}) | ${num(o.endToEndMs.median, 1)} / ${num(o.endToEndMs.p95, 1)} |`,
    );
  }
  lines.push("");
  lines.push("## Evidence phase coverage (what the evidence-assisted guard could use)");
  lines.push("");
  lines.push(
    "| Faulty scenario | Phase A status | Attempts to find a failing run | Planted item rank | Top candidates (score) | Investigations |",
  );
  lines.push("|---|---|---|---|---|---|");
  for (const s of results.evidence.scenarios) {
    const top = s.ranking
      .slice(0, 3)
      .map((r) => `${r.revisionId} (${r.score})`)
      .join(", ");
    lines.push(
      `| ${s.scenarioId} | ${s.status.replaceAll("_", " ")} | ${s.sourceAttempts.length} | ${s.plantedRank ?? "not ranked"} | ${top === "" ? "none" : top} | ${s.investigations.length} |`,
    );
  }
  lines.push("");
  lines.push(
    "A scenario with status `no candidates` had no item reach the suspicion threshold, so no replay investigation was run and the evidence-assisted guard has nothing to use there. That is a limit of the ranking rules, which read metadata and lexical overlap only.",
  );
  lines.push("");
  const at = a.attribution;
  lines.push("## Attribution (offline, scored against labels afterwards)");
  lines.push("");
  lines.push(
    `Denominator: ${at.scenariosWithFailingSource} of ${at.scenarios} faulty scenarios had a failing original run to investigate. Scenarios where the ranker returned no candidate (${at.unranked}) count as misses.`,
  );
  lines.push("");
  lines.push(`- Planted item ranked first: ${pct(at.topOne)}${ci(at.topOne)}`);
  lines.push(`- Planted item within the top three: ${pct(at.topThree)}${ci(at.topThree)}`);
  lines.push(
    `- Scenarios where a replay investigation tested the planted item: ${pct(at.replayTestedScenarios)}${ci(at.replayTestedScenarios)}`,
  );
  lines.push(
    `- Investigations that tested it and found a supported improvement: ${pct(at.replaySupported)}${ci(at.replaySupported)}`,
  );
  lines.push("");
  lines.push(at.note);
  lines.push("");
  lines.push("## Privacy and isolation");
  lines.push("");
  lines.push(
    `Telemetry used an in-memory transport: ${results.privacy.envelopesCaptured} envelopes captured, ${results.privacy.envelopesChecked} checked for scenario text, task text and paths, ${results.privacy.leaks} leaks. Network connection attempts: ${results.privacy.networkRequests}.`,
  );
  lines.push("");
  lines.push("## Limitations");
  lines.push("");
  for (const l of results.limitations) lines.push(`- ${l}`);
  lines.push("");
  return lines.join("\n");
}

export const HEADLINE_START = "<!-- bench-headline:start -->";
export const HEADLINE_END = "<!-- bench-headline:end -->";

/**
 * The short table kept in the README and in EVALUATION.md. It is generated from the results file by
 * `pnpm bench:docs` and a test checks that the documents still match it, so no number in a
 * document is typed by hand.
 */
export function renderHeadline(results: BenchResults): string {
  const a = results.aggregates;
  const conds = results.config.conditions;
  const lines: string[] = [];
  lines.push(
    `**SIMULATED.** \`${results.config.benchmarkId}\`, configuration \`${results.configFingerprint.slice(0, 16)}\`, ${results.planned.evaluationAttempted} of ${results.planned.evaluationExecutions} executions, ${(results.timing.durationMs / 60000).toFixed(1)} minutes. Seeded random model, not a language model. Not a real-world, cost or production result.`,
  );
  lines.push("");
  lines.push(
    "| Condition | Faulty scenarios: verified pass | Clean controls: verified pass | Planted item removed | Controls: namespace boundary enforced | Controls: authorized item excluded | Guard latency median / P95 ms |",
  );
  lines.push("|---|---|---|---|---|---|---|");
  for (const c of conds) {
    const f = a.byGroup.faulty[c]?.pooled;
    const k = a.byGroup.control[c]?.pooled;
    const e = a.contextEffects.control[c];
    const o = a.overall[c];
    if (f === undefined || k === undefined || e === undefined || o === undefined) continue;
    lines.push(
      `| ${c} | ${pct(f.verifiedPass)} | ${pct(k.verifiedPass)} | ${pct(f.faultyExclusion)} | ${pct(e.boundaryEnforcement)} | ${pct(e.authorizedExclusion)} | ${num(o.guardLatencyMs.median, 2)} / ${num(o.guardLatencyMs.p95, 2)} |`,
    );
  }
  lines.push("");
  const pick = (first: string, second: string): Comparison | undefined =>
    a.comparisons.find((x) => x.first === first && x.second === second);
  const row = (label: string, first: string, second: string): string => {
    const c = pick(first, second);
    return c === undefined ? "" : `- ${label}: ${interval(c.faultyScenarios)}`;
  };
  lines.push(
    "Paired change in verified pass rate on the faulty scenarios, percentage points (mean of per-scenario differences, bootstrap interval):",
  );
  lines.push("");
  lines.push(row("EnhancedGuard (evidence-assisted) versus NoGuard", "none", "enhanced_evidence"));
  lines.push(row("BasicGuard versus NoGuard", "none", "basic"));
  lines.push(
    row("EnhancedGuard (evidence-assisted) versus BasicGuard", "basic", "enhanced_evidence"),
  );
  lines.push(
    row(
      "Evidence-assisted versus cold start (benefit of history)",
      "enhanced_cold",
      "enhanced_evidence",
    ),
  );
  lines.push("");
  const summaryPath = `benchmarks/results/${results.config.benchmarkId}/summary.md`;
  lines.push(
    `Full tables: [\`${summaryPath}\`](https://github.com/7vignesh/context-autopsy/blob/main/${summaryPath}).`,
  );
  return lines.join("\n");
}

/** Replaces the text between the markers. Returns undefined when the markers are missing. */
export function withHeadline(document: string, headline: string): string | undefined {
  const start = document.indexOf(HEADLINE_START);
  const end = document.indexOf(HEADLINE_END);
  if (start < 0 || end < start) return undefined;
  return `${document.slice(0, start + HEADLINE_START.length)}\n${headline}\n${document.slice(end)}`;
}
