import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { datasetProblems, parseDataset } from "../packages/dashboard-schema/src/index.js";
import type { ConditionView, RateView } from "../packages/dashboard-schema/src/index.js";
import { buildTraceUrl } from "../packages/autopsy/src/dashboard/index.js";
import { loadBenchmark } from "../packages/autopsy/src/demo/index.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const resultsFile = join(root, "benchmarks", "results", "offline-v1.1", "results.json");
const raw: unknown = JSON.parse(
  readFileSync(join(root, "apps", "web", "data", "demo-dataset.json"), "utf8"),
);
const parsed = parseDataset(raw);
if (!parsed.ok) throw new Error(parsed.message);
const dataset = parsed.dataset;

function expectConsistentRate(r: RateView): void {
  expect(r.successes).toBeLessThanOrEqual(r.total);
  if (r.total === 0) {
    expect(r.rate).toBeNull();
    return;
  }
  // Committed benchmark results round rates to four decimals.
  expect(r.rate).toBeCloseTo(r.successes / r.total, 4);
  if (r.low !== null && r.high !== null && r.rate !== null) {
    expect(r.low).toBeLessThanOrEqual(r.rate + 1e-12);
    expect(r.high).toBeGreaterThanOrEqual(r.rate - 1e-12);
  }
}

function conditionsOf(): ConditionView[] {
  return dataset.investigations.flatMap((i) => [
    ...(i.replay.baseline === null ? [] : [i.replay.baseline]),
    ...i.replay.conditions,
  ]);
}

describe("the committed demonstration dataset (SIMULATED)", () => {
  it("matches the schema and contains nothing that must not reach a browser", () => {
    expect(datasetProblems(raw)).toEqual([]);
    expect(dataset.investigations.length).toBeGreaterThan(0);
    expect(dataset.investigations.some((i) => i.id === dataset.featured)).toBe(true);
  });

  it("is labelled SIMULATED throughout", () => {
    expect(dataset.source).toBe("demo");
    expect(dataset.label).toBe("SIMULATED");
    expect(dataset.generatedBy).toMatch(/^pnpm dashboard:dataset/);
    for (const i of dataset.investigations) {
      expect(i.evidenceMode).toBe("simulated");
      expect(i.technical.provider).not.toMatch(/openai|google|anthropic|gemini/i);
    }
    expect(dataset.benchmark?.label).toBe("SIMULATED");
  });

  it("links to no Sentry trace, because a simulated run sends none", () => {
    for (const i of dataset.investigations) expect(i.technical.sentry.url).toBeNull();
  });

  it("states every rate with a numerator and denominator that agree with the counts", () => {
    const conditions = conditionsOf();
    expect(conditions.length).toBeGreaterThan(0);
    for (const c of conditions) {
      expectConsistentRate(c.operational);
      expectConsistentRate(c.semantic);
      const k = c.counts;
      expect(c.operational.successes).toBe(k.pass);
      expect(c.semantic.successes).toBe(k.pass);
      expect(c.semantic.total).toBe(k.conclusive);
      expect(k.pass + k.fail).toBe(k.conclusive);
      expect(k.attempted).toBeLessThanOrEqual(k.planned);
      expect(k.conclusive).toBeLessThanOrEqual(k.attempted);
    }
    for (const row of dataset.benchmark?.conditions ?? [])
      for (const r of [
        row.faultyPass,
        row.controlPass,
        row.plantedRemoved,
        row.boundaryEnforced,
        row.authorizedExcluded,
      ])
        expectConsistentRate(r);
  });

  it("takes its benchmark numbers from the verified committed results, unchanged", () => {
    expect(dataset.benchmark).toEqual(loadBenchmark(resultsFile));
  });

  it("keeps the replay summary in line with the conditions it summarises", () => {
    for (const i of dataset.investigations) {
      const all = [
        ...(i.replay.baseline === null ? [] : [i.replay.baseline]),
        ...i.replay.conditions,
      ];
      expect(i.replayCount).toBe(all.reduce((n, c) => n + c.counts.attempted, 0));
      expect(i.plannedRuns).toBe(all.reduce((n, c) => n + c.counts.planned, 0));
      if (i.observedChange !== null)
        expect(i.replay.conditions.map((c) => c.conditionId)).toContain(
          i.observedChange.conditionId,
        );
    }
  });
});

describe("loadBenchmark", () => {
  it("refuses a results file that was edited by hand", () => {
    const dir = mkdtempSync(join(tmpdir(), "ca-bench-"));
    try {
      const results = JSON.parse(readFileSync(resultsFile, "utf8")) as {
        aggregates: { overall: Record<string, { guardLatencyMs: { median: number | null } }> };
      };
      const first = Object.values(results.aggregates.overall)[0];
      if (first === undefined) throw new Error("no aggregates");
      first.guardLatencyMs.median = 0.001;
      const file = join(dir, "results.json");
      writeFileSync(file, JSON.stringify(results), "utf8");
      expect(() => loadBenchmark(file)).toThrow(/failed verification/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("buildTraceUrl", () => {
  const trace = "0123456789abcdef0123456789abcdef";
  const template = "https://example.sentry.io/explore/traces/trace/{traceId}/";

  it("builds a link only for a live trace with a valid ID and an https template", () => {
    expect(buildTraceUrl(template, trace, "live")).toBe(
      `https://example.sentry.io/explore/traces/trace/${trace}/`,
    );
  });

  it("never builds a link for simulated or mixed evidence, a missing template or a bad ID", () => {
    expect(buildTraceUrl(template, trace, "simulated")).toBeNull();
    expect(buildTraceUrl(template, trace, "mixed")).toBeNull();
    expect(buildTraceUrl(undefined, trace, "live")).toBeNull();
    expect(buildTraceUrl(template, null, "live")).toBeNull();
    expect(buildTraceUrl(template, "not-a-trace", "live")).toBeNull();
    expect(buildTraceUrl("http://example.sentry.io/{traceId}", trace, "live")).toBeNull();
    expect(buildTraceUrl("https://example.sentry.io/", trace, "live")).toBeNull();
  });
});
