import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { capture, enabledTelemetry } from "../replay/enabled-telemetry.js";
import { loadScenarioFile } from "../lab/load.js";
import type { LoadedScenario } from "../lab/load.js";
import { REPO_ROOT, cleanupDirs } from "../lab/test-support.js";
import { buildOfflineConfig, fingerprintOf } from "./config.js";
import type { BenchConfig } from "./config.js";
import type { EvidencePhase } from "./evidence-phase.js";
import type { BenchResults } from "./report.js";
import { renderSummary, verifyResults } from "./report.js";
import { runBenchmark } from "./run.js";
import type { RunBenchmarkOptions } from "./run.js";

/** One faulty scenario with its control, two seeds, the smallest evidence the guard accepts. */
const smoke = buildOfflineConfig(REPO_ROOT, "smoke");
const tiny: BenchConfig = {
  ...smoke,
  scenarios: smoke.scenarios.filter((s) => s.id.startsWith("contradictory-audit")),
  seeds: { ...smoke.seeds, evaluation: [101, 102] },
};
const PROVENANCE = { git: null, node: "test", platform: "test" } as const;
const run = (extra: Partial<RunBenchmarkOptions> = {}, config: BenchConfig = tiny) =>
  runBenchmark({
    root: REPO_ROOT,
    config,
    telemetry: enabledTelemetry,
    capture,
    provenance: PROVENANCE,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    ...extra,
  });

afterAll(cleanupDirs);

const key = (r: BenchResults["executions"][number]): string =>
  `${r.scenarioId}|${r.condition}|${r.seed}`;
const decisions = (r: BenchResults): Record<string, unknown> =>
  Object.fromEntries(
    r.executions.map((e) => [
      key(e),
      { verdict: e.verdict, guard: e.guard === null ? null : { ...e.guard, latencyMs: 0 } },
    ]),
  );

describe("the offline benchmark on a tiny configuration", () => {
  let a: BenchResults;
  let b: BenchResults;
  let evidencePhase: EvidencePhase | undefined;
  let network = 0;

  beforeAll(async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      network += 1;
      return Promise.reject(new Error("network is not allowed in the benchmark"));
    });
    const first = await run({ afterEvidence: (p) => (evidencePhase = p) });
    const second = await run();
    a = first.results;
    b = second.results;
    expect(first.problems).toEqual([]);
    expect(second.problems).toEqual([]);
    fetchSpy.mockRestore();
  }, 400_000);

  it("runs every planned execution and records each one", () => {
    expect(a.status).toBe("complete");
    expect(a.planned.evaluationExecutions).toBe(2 * 2 * 4);
    expect(a.executions).toHaveLength(16);
    expect(a.planned.evaluationAttempted).toBe(16);
    expect(new Set(a.executions.map(key)).size).toBe(16);
    expect(a.label).toBe("SIMULATED");
    expect(a.configFingerprint).toBe(fingerprintOf(tiny));
  });

  it("is reproducible: two executions of one configuration agree on everything but timing", () => {
    expect(b.reproducibility.deterministicFingerprint).toBe(
      a.reproducibility.deterministicFingerprint,
    );
    expect(b.reproducibility.evidenceFingerprint).toBe(a.reproducibility.evidenceFingerprint);
    expect(b.reproducibility.orderFingerprint).toBe(a.reproducibility.orderFingerprint);
    expect(decisions(b)).toEqual(decisions(a));
    const rates = (r: BenchResults) =>
      Object.values(r.aggregates.byScenario).map((cells) =>
        Object.values(cells).map((c) => [
          c.attempted,
          c.pass,
          c.fail,
          c.inconclusive,
          c.verifiedPass,
        ]),
      );
    expect(rates(b)).toEqual(rates(a));
  });

  it("keeps evidence generation and evaluation on separate seeds and separate streams", () => {
    const seeds = new Set([...tiny.seeds.evaluation]);
    for (const s of a.evidence.scenarios) {
      for (const attempt of s.sourceAttempts) expect(seeds.has(attempt.seed)).toBe(false);
      for (const i of s.investigations) expect(seeds.has(i.seed)).toBe(false);
    }
    expect(a.evidence.scenarios.map((s) => s.scenarioId)).toEqual(["contradictory-audit-events"]);
  });

  it("freezes the evidence before evaluation and does not change it afterwards", () => {
    expect(evidencePhase?.evidence.length).toBeGreaterThan(0);
    expect(Object.isFrozen(evidencePhase?.evidence)).toBe(true);
    expect(Object.isFrozen(evidencePhase?.evidence[0])).toBe(true);
    expect(() => {
      (evidencePhase!.evidence[0] as { baseline: { pass: number } }).baseline.pass = 99;
    }).toThrow();
    expect(a.reproducibility.evidenceFingerprintAfter).toBe(a.reproducibility.evidenceFingerprint);
  });

  it("gives the cold-start guard no evidence and the evidence-assisted guard the frozen evidence only", () => {
    for (const e of a.executions) {
      if (e.condition === "none" || e.condition === "basic" || e.condition === "enhanced_cold")
        expect(e.guard?.evidenceRecords).toBe(0);
    }
    const assisted = a.executions.filter(
      (e) => e.condition === "enhanced_evidence" && e.scenarioId === "contradictory-audit-events",
    );
    expect(assisted.length).toBe(2);
    for (const e of assisted) {
      expect(e.guard?.evidenceRecords).toBe(a.evidence.records);
    }
  });

  it("sets the evidence aside for the clean control, whose memories differ", () => {
    const control = a.executions.filter(
      (e) => e.condition === "enhanced_evidence" && e.scenarioId.endsWith("-control"),
    );
    expect(control.length).toBe(2);
    for (const e of control) {
      // The memory that differs from the faulty scenario is set aside.
      expect(e.guard?.evidenceRejected).toBeGreaterThan(0);
      expect(e.guard?.excluded).toBe(0);
      expect(e.guard?.payloadChanged).toBe(false);
    }
  });

  it("pairs the conditions: one random stream per scenario and seed", () => {
    // NoGuard and BasicGuard deliver the same context for the audit control, so they must agree.
    const verdict = (condition: string, seed: number) =>
      a.executions.find(
        (e) =>
          e.scenarioId === "contradictory-audit-events-control" &&
          e.condition === condition &&
          e.seed === seed,
      )?.verdict;
    for (const seed of tiny.seeds.evaluation)
      expect(verdict("basic", seed)).toBe(verdict("none", seed));
  });

  it("makes no network request and sends telemetry only to the in-memory transport", () => {
    expect(network).toBe(0);
    expect(a.privacy).toMatchObject({ transport: "in-memory", leaks: 0, networkRequests: 0 });
    expect(a.privacy.envelopesChecked).toBeGreaterThan(0);
  });

  it("records timing, the reason for every removal, and separates required enforcement from false positives", () => {
    expect(a.timing.durationMs).toBeGreaterThan(0);
    expect(a.timing.evidencePhaseMs + a.timing.evaluationPhaseMs).toBeLessThanOrEqual(
      a.timing.durationMs + 5,
    );
    for (const e of a.executions)
      for (const r of e.removals) {
        expect(["exclude", "demote"]).toContain(r.action);
        expect(r.reason).not.toBe("");
      }
    // The audit control has nothing from another namespace and nothing to remove.
    const audit =
      a.aggregates.contextEffects.controlByScenario["contradictory-audit-events-control"];
    for (const c of tiny.conditions) {
      expect(audit?.[c]?.authorizedExclusion.numerator).toBe(0);
      expect(audit?.[c]?.boundaryEnforcement.numerator).toBe(0);
    }
    expect(a.aggregates.contextEffects.faulty["basic"]?.items.excluded).toBeGreaterThanOrEqual(0);
    expect(a.aggregates.byMatchedFamily["contradictory"]?.control["none"]?.pooled.attempted).toBe(
      2,
    );
  });
  it("verifies, and a tampered file does not", () => {
    expect(verifyResults(a)).toEqual([]);
    const clone = (): { -readonly [K in keyof BenchResults]: BenchResults[K] } =>
      JSON.parse(JSON.stringify(a)) as BenchResults;
    const flipped = clone();
    (flipped.executions[0] as { verdict: string | null }).verdict =
      flipped.executions[0]?.verdict === "PASS" ? "FAIL" : "PASS";
    expect(verifyResults(flipped).length).toBeGreaterThan(0);
    const aggregate = clone();
    (
      aggregate.aggregates.byScenario["contradictory-audit-events"]!["none"] as {
        attempted: number;
      }
    ).attempted += 1;
    expect(verifyResults(aggregate).join()).toMatch(/aggregates/);
    const dup = clone();
    dup.executions = [...dup.executions, dup.executions[0]!];
    expect(verifyResults(dup).join()).toMatch(/twice|more executions/);
    const short = clone();
    short.executions = short.executions.slice(0, 8);
    expect(verifyResults(short).join()).toMatch(/complete|attempted/);
    const drift = clone();
    (drift.reproducibility as { evidenceFingerprintAfter: string }).evidenceFingerprintAfter =
      "0".repeat(64);
    expect(verifyResults(drift).join()).toMatch(/evidence changed/);
    const relabelled = clone();
    (relabelled as { label: string }).label = "REAL";
    expect(verifyResults(relabelled).join()).toMatch(/SIMULATED/);
  });

  it("renders a summary from the results alone, labelled and with denominators", () => {
    const text = renderSummary(a);
    expect(text).toMatch(/SIMULATED/);
    expect(text).toMatch(/\(\d+\/\d+\)/);
    expect(text).toMatch(/Limitations/);
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
    expect(text).not.toMatch(/caused the failure|proves/);
  });
});

describe("what the benchmark must not let through", () => {
  it("the guards never see a label: relabelling the planted item changes no guard decision", async () => {
    const baseline = (await run()).results;
    const scenarios = new Map<string, LoadedScenario>();
    for (const s of tiny.scenarios) {
      const loaded = loadScenarioFile(
        join(REPO_ROOT, "benchmarks", "scenarios", `${s.id}.json`),
        REPO_ROOT,
      );
      scenarios.set(s.id, {
        ...loaded,
        scenario: {
          ...loaded.scenario,
          groundTruth: {
            ...loaded.scenario.groundTruth,
            faultyRevisionIds: ["mem-u02@1", "dec-u01@1"],
          },
        },
      });
    }
    const relabelled = (await run({ scenarios })).results;
    expect(decisions(relabelled)).toEqual(decisions(baseline));
    expect(relabelled.reproducibility.evidenceFingerprint).toBe(
      baseline.reproducibility.evidenceFingerprint,
    );
    // Only the description of what the guard did to the labelled item changes.
    const label = (r: BenchResults) => r.executions.map((e) => e.items?.faultyInBaseline ?? 0);
    expect(label(relabelled)).not.toEqual(label(baseline));
  }, 400_000);

  it("the order of execution does not change any result: an earlier run cannot influence a later guard", async () => {
    const baseline = (await run()).results;
    const reordered = (await run({}, { ...tiny, seeds: { ...tiny.seeds, order: 502 } })).results;
    expect(reordered.reproducibility.orderFingerprint).not.toBe(
      baseline.reproducibility.orderFingerprint,
    );
    expect(decisions(reordered)).toEqual(decisions(baseline));
  }, 400_000);

  it("a partial run keeps what it attempted, states that it is partial, and still verifies", async () => {
    const { results, problems } = await run({ stopAfter: 5 });
    expect(problems).toEqual([]);
    expect(results.status).toBe("partial");
    expect(results.executions).toHaveLength(5);
    expect(results.planned.evaluationAttempted).toBe(5);
    expect(results.planned.evaluationExecutions).toBe(16);
    const cells = Object.values(results.aggregates.byScenario).flatMap((c) => Object.values(c));
    expect(cells.reduce((n, c) => n + c.attempted, 0)).toBe(5);
    expect(renderSummary(results)).toMatch(/5 attempted of 16 planned/);
  }, 400_000);

  it("cancellation stops after the current execution and records the rest as not run", async () => {
    const controller = new AbortController();
    const { results, problems } = await run({
      signal: controller.signal,
      afterExecution: (r) => {
        if (r.index === 2) controller.abort();
      },
    });
    expect(problems).toEqual([]);
    expect(results.status).toBe("cancelled");
    expect(results.executions.length).toBeGreaterThanOrEqual(3);
    expect(results.executions.length).toBeLessThan(16);
    expect(verifyResults(results)).toEqual([]);
  }, 400_000);

  it("a scenario or fixture hash that changed makes the configuration stale", () => {
    const stale: BenchConfig = {
      ...tiny,
      scenarios: tiny.scenarios.map((s, i) =>
        i === 0 ? { ...s, fixtureHash: "f".repeat(64) } : s,
      ),
    };
    expect(fingerprintOf(stale)).not.toBe(fingerprintOf(tiny));
  });

  it("detects scenario text in telemetry", async () => {
    const loaded = loadScenarioFile(
      join(REPO_ROOT, "benchmarks", "scenarios", "contradictory-audit-events.json"),
      REPO_ROOT,
    );
    capture.envelopes.push({ planted: loaded.scenario.task.instructions });
    const { results } = await run({ stopAfter: 1 });
    expect(results.privacy.leaks).toBeGreaterThanOrEqual(1);
  }, 400_000);
});
