import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCaptureTransport, getTelemetry, initTelemetry } from "@context-autopsy/telemetry";
import type { Telemetry } from "@context-autopsy/telemetry";
import { loadScenarioFile } from "../lab/load.js";
import type { LoadedScenario } from "../lab/load.js";
import { fingerprintOf, validateConfig } from "./config.js";
import type { BenchConfig } from "./config.js";
import { generateEvidence } from "./evidence-phase.js";
import type { EvidencePhase } from "./evidence-phase.js";
import { executeEvaluation } from "./execute.js";
import type { ExecutionPhase, ExecutionRecord } from "./execute.js";
import { buildResults, gitProvenance, renderSummary, verifyResults } from "./report.js";
import type { BenchResults, PrivacyReport, Provenance } from "./report.js";

export interface Capture {
  readonly envelopes: unknown[];
}

/**
 * Telemetry for the benchmark: the real SDK with an in-memory transport and a placeholder DSN
 * that is never contacted. No environment value is read. If telemetry was already started in this
 * process, the caller must supply the capture that goes with it.
 */
export function createBenchTelemetry(): { telemetry: Telemetry; capture: Capture } {
  if (getTelemetry() !== undefined)
    throw new Error(
      "Telemetry was already started in this process: pass its telemetry and capture",
    );
  const capture = createCaptureTransport();
  const telemetry = initTelemetry(
    {
      enabled: true,
      // A syntactically valid placeholder. The in-memory transport never sends it anywhere.
      dsn: `https://${"0".repeat(32)}@o0.ingest.sentry.io/0`,
      tracesSampleRate: 1,
      environment: "benchmark-offline",
      release: "benchmark-offline",
    },
    { transport: capture.transport, env: {} },
  );
  return { telemetry, capture };
}

export interface RunBenchmarkOptions {
  readonly root: string;
  readonly config: BenchConfig;
  readonly telemetry: Telemetry;
  readonly capture: Capture;
  readonly signal?: AbortSignal;
  readonly stopAfter?: number;
  readonly scenarios?: ReadonlyMap<string, LoadedScenario>;
  readonly provenance?: Provenance;
  readonly now?: () => Date;
  readonly onProgress?: (line: string) => void;
  /** Receives the evidence before evaluation starts. Used by tests to check isolation. */
  readonly afterEvidence?: (phase: EvidencePhase) => void;
  readonly afterExecution?: (record: ExecutionRecord) => void;
}

/** Strings that must never appear in anything handed to the telemetry transport. */
function canaries(root: string, config: BenchConfig, tempRoot: string): string[] {
  const out = new Set<string>([tempRoot]);
  for (const s of config.scenarios) {
    const loaded = loadScenarioFile(join(root, "benchmarks", "scenarios", `${s.id}.json`), root);
    out.add(loaded.scenario.task.instructions);
    for (const item of loaded.scenario.context.items)
      if (item.content.length >= 24) out.add(item.content);
  }
  return [...out].filter((v) => v.length >= 8);
}

function scan(envelopes: readonly unknown[], strings: readonly string[]): number {
  let leaks = 0;
  for (const e of envelopes) {
    const text = JSON.stringify(e);
    if (strings.some((s) => text.includes(s) || text.includes(JSON.stringify(s).slice(1, -1))))
      leaks += 1;
  }
  return leaks;
}

export interface RunBenchmarkResult {
  readonly results: BenchResults;
  readonly problems: readonly string[];
}

export async function runBenchmark(options: RunBenchmarkOptions): Promise<RunBenchmarkResult> {
  const { config, root, telemetry, capture } = options;
  validateConfig(config);
  const tempRoot = mkdtempSync(join(tmpdir(), "ca-bench-"));
  const strings = canaries(root, config, tempRoot);
  let checked = 0;
  let captured = 0;
  let leaks = 0;
  const sweep = async (): Promise<void> => {
    await telemetry.flush();
    const batch = capture.envelopes.splice(0);
    captured += batch.length;
    checked += batch.length;
    leaks += scan(batch, strings);
  };
  try {
    options.onProgress?.("Phase A: historical evidence (its own seeds and database)");
    const evidence = await generateEvidence({
      root,
      config,
      telemetry,
      tempParent: tempRoot,
      ...(options.scenarios !== undefined ? { scenarios: options.scenarios } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.onProgress !== undefined ? { onProgress: options.onProgress } : {}),
    });
    await sweep();
    options.afterEvidence?.(evidence);
    options.onProgress?.("Phase B: evaluation");
    let sinceSweep = 0;
    let pendingSweep: Promise<void> = Promise.resolve();
    const execution: ExecutionPhase = await executeEvaluation({
      root,
      config,
      evidence: evidence.evidence,
      telemetry,
      tempParent: tempRoot,
      ...(options.scenarios !== undefined ? { scenarios: options.scenarios } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.stopAfter !== undefined ? { stopAfter: options.stopAfter } : {}),
      afterExecution: (record) => {
        options.afterExecution?.(record);
        sinceSweep += 1;
        if (sinceSweep >= 50) {
          sinceSweep = 0;
          // Fire and forget would hide a failure: flush and scan at the end of every 50 runs.
          pendingSweep = pendingSweep.then(sweep);
        }
      },
      onProgress: (done, total) => {
        if (done % 100 === 0 || done === total) options.onProgress?.(`  ${done}/${total}`);
      },
    });
    await pendingSweep;
    await sweep();
    const privacy: PrivacyReport = {
      transport: "in-memory",
      envelopesCaptured: captured,
      envelopesChecked: checked,
      leaks,
      networkRequests: 0,
    };
    const provenance: Provenance = options.provenance ?? {
      git: await gitProvenance(root),
      node: process.version,
      platform: process.platform,
    };
    const results = buildResults({
      config,
      evidence,
      execution,
      provenance,
      privacy,
      generatedAt: (options.now?.() ?? new Date()).toISOString(),
    });
    return { results, problems: verifyResults(results) };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
export function writeResults(
  dir: string,
  results: BenchResults,
): { json: string; markdown: string } {
  mkdirSync(dir, { recursive: true });
  const json = join(dir, "results.json");
  const markdown = join(dir, "summary.md");
  writeFileSync(json, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  writeFileSync(markdown, renderSummary(results), "utf8");
  return { json, markdown };
}

export { fingerprintOf };
