import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../lab/scenario.js";
import { REPO_ROOT } from "../lab/test-support.js";
import {
  BenchConfigError,
  CONDITIONS,
  FROZEN_CONFIG_PATH,
  buildOfflineConfig,
  buildOrder,
  fingerprintOf,
  frozenFileText,
  orderFingerprint,
  plannedCounts,
  validateConfig,
} from "./config.js";
import type { BenchConfig } from "./config.js";
import { loadFrozenConfig, verifyFrozen } from "./frozen.js";

const full = buildOfflineConfig(REPO_ROOT, "full");
const smoke = buildOfflineConfig(REPO_ROOT, "smoke");
const withSeeds = (c: BenchConfig, seeds: Partial<BenchConfig["seeds"]>): BenchConfig => ({
  ...c,
  seeds: { ...c.seeds, ...seeds },
});

describe("benchmark configuration", () => {
  it("covers all twelve scenarios, with a matched clean control for every faulty one", () => {
    expect(full.scenarios).toHaveLength(12);
    expect(full.scenarios.filter((s) => s.control)).toHaveLength(6);
    for (const s of full.scenarios.filter((x) => !x.control))
      expect(full.scenarios.some((c) => c.id === `${s.id}-control`)).toBe(true);
    expect(new Set(full.scenarios.map((s) => s.family))).toEqual(
      new Set(["stale", "contradictory", "cross_project", "clean_control"]),
    );
    expect(full.conditions).toEqual(CONDITIONS);
  });

  it("records scenario, corpus and fixture hashes, effective budgets, guard versions and the model", () => {
    for (const s of full.scenarios) {
      expect(s.scenarioHash).toMatch(/^[0-9a-f]{64}$/);
      expect(s.corpusHash).toMatch(/^[0-9a-f]{64}$/);
      expect(s.fixtureHash).toMatch(/^[0-9a-f]{64}$/);
      expect(s.effectiveBudgets["maxModelCalls"]).toBeGreaterThan(0);
    }
    expect(full.guards.basic.version).toBe("guard-policy@1");
    expect(full.guards.enhanced.configHash).toMatch(/^[0-9a-f]{64}$/);
    expect(full.label).toBe("SIMULATED");
    expect(full.statistics.methods.join(" ")).toMatch(/multiple comparisons/);
  });

  it("uses the predeclared seeds 1001 to 1030 and keeps every seed group disjoint", () => {
    expect(full.seeds.evaluation).toHaveLength(30);
    expect(full.seeds.evaluation[0]).toBe(1001);
    expect(full.seeds.evaluation.at(-1)).toBe(1030);
    const all = [
      ...full.seeds.evaluation,
      ...full.seeds.evidenceSources,
      ...full.seeds.evidenceInvestigations,
      full.seeds.bootstrap,
      full.seeds.order,
    ];
    expect(new Set(all).size).toBe(all.length);
    expect(() => validateConfig(full)).not.toThrow();
    expect(() => validateConfig(smoke)).not.toThrow();
  });

  it("refuses a configuration where evidence and evaluation could share a sample", () => {
    expect(() => validateConfig(withSeeds(full, { evidenceSources: [1001, 2002] }))).toThrow(
      /both evaluation and evidence source/,
    );
    expect(() => validateConfig(withSeeds(full, { evidenceInvestigations: [1030] }))).toThrow(
      BenchConfigError,
    );
    expect(() => validateConfig(withSeeds(full, { order: 4001 }))).toThrow(/both/);
  });

  it("refuses demonstration seeds and duplicate or empty seed lists", () => {
    expect(() => validateConfig(withSeeds(full, { evaluation: [1, 2, 3] }))).toThrow(
      /demonstrations/,
    );
    expect(() => validateConfig(withSeeds(full, { evaluation: [1001, 1001] }))).toThrow(
      /duplicate/,
    );
    expect(() => validateConfig(withSeeds(full, { evaluation: [] }))).toThrow(/empty/);
  });

  it("refuses a faulty scenario without a control and too few evidence repetitions", () => {
    const noControl: BenchConfig = {
      ...full,
      scenarios: full.scenarios.filter((s) => s.id !== "stale-api-version-control"),
    };
    expect(() => validateConfig(noControl)).toThrow(/matched clean control/);
    expect(() =>
      validateConfig({ ...full, evidence: { ...full.evidence, repetitions: 5 } }),
    ).toThrow();
  });

  it("gives a stable fingerprint that changes with any declared value", () => {
    expect(fingerprintOf(buildOfflineConfig(REPO_ROOT, "full"))).toBe(fingerprintOf(full));
    expect(fingerprintOf(smoke)).not.toBe(fingerprintOf(full));
    expect(fingerprintOf(withSeeds(full, { bootstrap: 4002 }))).not.toBe(fingerprintOf(full));
    expect(fingerprintOf({ ...full, model: { ...full.model, pull: 2 } })).not.toBe(
      fingerprintOf(full),
    );
  });

  it("plans an exact evaluation count and an upper bound for the evidence phase", () => {
    const f = plannedCounts(full);
    expect(f).toMatchObject({
      scenarios: 12,
      faultyScenarios: 6,
      controlScenarios: 6,
      conditions: 4,
      seeds: 30,
      blocks: 360,
      evaluationExecutions: 1440,
      evidenceInvestigations: 12,
      evidenceExecutionsMax: 6 * (10 + 2 * 3 * 20),
    });
    expect(plannedCounts(smoke).evaluationExecutions).toBe(4 * 3 * 4);
  });
});

describe("execution order", () => {
  const blocks = buildOrder(full);

  it("contains every scenario and seed exactly once, with every condition in every block", () => {
    expect(blocks).toHaveLength(360);
    expect(new Set(blocks.map((b) => `${b.scenarioId}|${b.seed}`)).size).toBe(360);
    for (const b of blocks) expect([...b.conditions].sort()).toEqual([...CONDITIONS].sort());
  });

  it("is fixed by the configuration alone and changes with the order seed", () => {
    expect(orderFingerprint(buildOrder(full))).toBe(orderFingerprint(blocks));
    expect(orderFingerprint(buildOrder(withSeeds(full, { order: 5002 })))).not.toBe(
      orderFingerprint(blocks),
    );
  });

  it("interleaves: no scenario runs as one contiguous group and condition order varies", () => {
    const firstScenarioRun = blocks.slice(0, 30).map((b) => b.scenarioId);
    expect(new Set(firstScenarioRun).size).toBeGreaterThan(5);
    expect(new Set(blocks.map((b) => b.conditions.join())).size).toBeGreaterThan(5);
  });
});

describe("the frozen configuration", () => {
  const file = join(REPO_ROOT, ...FROZEN_CONFIG_PATH);

  it("is exactly what the code produces, so it was generated and not edited", () => {
    expect(readFileSync(file, "utf8")).toBe(frozenFileText(full));
  });

  it("loads, and carries the fingerprint of the configuration", () => {
    const loaded = loadFrozenConfig(REPO_ROOT);
    expect(fingerprintOf(loaded)).toBe(fingerprintOf(full));
    expect(JSON.parse(readFileSync(file, "utf8")).fingerprint).toBe(fingerprintOf(full));
  });

  it("rejects an edited file and a stale one", () => {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      fingerprint: string;
      config: BenchConfig;
    };
    const edited = { ...parsed, config: withSeeds(parsed.config, { evaluation: [1001, 1002] }) };
    expect(() => verifyFrozen(edited, REPO_ROOT)).toThrow(/edited/);
    const staleConfig: BenchConfig = {
      ...parsed.config,
      scenarios: parsed.config.scenarios.map((s, i) =>
        i === 0 ? { ...s, scenarioHash: "0".repeat(64) } : s,
      ),
    };
    const stale = { fingerprint: fingerprintOf(staleConfig), config: staleConfig };
    expect(() => verifyFrozen(stale, REPO_ROOT)).toThrow(/out of date/);
  });

  it("contains no result, timestamp, path or git state", () => {
    const text = canonicalJson(full);
    expect(text).not.toMatch(/generatedAt|results|\\\\|[A-Z]:\//);
  });
});

describe("module boundaries", () => {
  it("no guard, context or verifier code imports the benchmark", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
      });
    const dirs = [
      join(REPO_ROOT, "packages", "context", "src"),
      join(REPO_ROOT, "packages", "verifier", "src"),
      join(REPO_ROOT, "packages", "autopsy", "src", "guard"),
    ];
    for (const file of dirs.flatMap(walk).filter((f) => !f.endsWith(".test.ts")))
      expect(readFileSync(file, "utf8"), file).not.toMatch(/from "[^"]*bench[/"]/);
  });
});
