import { createHash } from "node:crypto";
import { join } from "node:path";
import { createBasicGuard, resolvePolicy } from "@context-autopsy/context";
import { effectiveBudgets } from "../lab/budgets.js";
import { loadScenarioFile } from "../lab/load.js";
import { canonicalJson, sha256Hex } from "../lab/scenario.js";
import { createEnhancedGuard } from "../guard/enhanced.js";
import { PULL_DECLARED, SCENARIO_PROFILES } from "./profiles.js";
import type { ProfileSpec } from "./profiles.js";

export const BENCH_CONFIG_VERSION = 1;
/**
 * Bump when an interval method, a metric definition or an assessment rule changes.
 * bench-stats@2: the attribution rates keep a scenario with no ranked candidate in the denominator
 * (version 1 left it out), and add the all-scenario overview, evidence coverage and collateral tables.
 */
export const BENCH_STATS_VERSION = "bench-stats@2";

/** The four conditions of the matrix, in their declared order. */
export const CONDITIONS = ["none", "basic", "enhanced_cold", "enhanced_evidence"] as const;
export type Condition = (typeof CONDITIONS)[number];

export type BenchKind = "full" | "smoke";

export interface ScenarioEntry {
  readonly id: string;
  readonly family: string;
  readonly control: boolean;
  readonly scenarioHash: string;
  readonly corpusHash: string;
  readonly fixtureHash: string;
  readonly effectiveBudgets: Record<string, number>;
  readonly profile: ProfileSpec;
}

export interface BenchConfig {
  readonly schemaVersion: number;
  readonly benchmarkId: string;
  readonly kind: BenchKind;
  readonly label: "SIMULATED";
  readonly scenarios: readonly ScenarioEntry[];
  readonly conditions: readonly Condition[];
  readonly guards: {
    readonly basic: {
      readonly name: string;
      readonly version: string;
      readonly configHash: string;
    };
    readonly enhanced: {
      readonly name: string;
      readonly version: string;
      readonly configHash: string;
    };
    /** The clock guards use for validity windows, so decisions do not depend on the day. */
    readonly clock: string;
  };
  readonly model: {
    readonly kind: "seeded-stochastic-simulation";
    readonly provider: string;
    readonly modelName: string;
    readonly pull: number;
    /** Per-run chance of a provider quota failure before anything happens. */
    readonly quotaFailureRate: number;
    readonly note: string;
  };
  readonly seeds: {
    /** The evaluation samples. One sample is one scenario with one seed. */
    readonly evaluation: readonly number[];
    /** Attempts to find a failing original run, per faulty scenario. Disjoint from evaluation. */
    readonly evidenceSources: readonly number[];
    /** One replay investigation per seed, per faulty scenario. Disjoint from evaluation. */
    readonly evidenceInvestigations: readonly number[];
    readonly bootstrap: number;
    readonly order: number;
  };
  readonly evidence: {
    /** Fresh runs of each condition in each replay investigation. */
    readonly repetitions: number;
    /** How many top-ranked suspects each investigation removes, one at a time. */
    readonly topCandidates: number;
  };
  readonly execution: {
    readonly ordering: "shuffled-blocks-and-conditions";
    readonly blockUnit: "scenario-and-seed";
    readonly pairing: "all conditions of a block share one random stream";
  };
  readonly statistics: {
    readonly version: string;
    readonly confidence: number;
    readonly bootstrapResamples: number;
    readonly methods: readonly string[];
  };
}

export const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

const FULL = {
  benchmarkId: "offline-v1.1",
  scenarios: null as readonly string[] | null,
  evaluation: range(1001, 1030),
  evidenceSources: range(2001, 2010),
  evidenceInvestigations: [3001, 3002],
  bootstrap: 4001,
  order: 5001,
  repetitions: 20,
} as const;
const SMOKE = {
  benchmarkId: "offline-smoke-v1.1",
  scenarios: [
    "contradictory-audit-events",
    "contradictory-audit-events-control",
    "cross-project-id-format",
    "cross-project-id-format-control",
  ],
  evaluation: range(101, 103),
  evidenceSources: range(201, 204),
  evidenceInvestigations: [301, 302],
  bootstrap: 401,
  order: 501,
  repetitions: 10,
} as const;

export const MODEL_NOTE =
  "A seeded random program that reads the delivered context text. It is not a language model and says nothing about how any real model behaves.";

/**
 * Builds the configuration from the sealed scenario files, the guard code and the declared
 * constants. It never looks at results. The frozen file is this output written once.
 */
export function buildOfflineConfig(root: string, kind: BenchKind): BenchConfig {
  const spec = kind === "full" ? FULL : SMOKE;
  const dir = join(root, "benchmarks", "scenarios");
  const ids = spec.scenarios ?? Object.keys(SCENARIO_PROFILES).sort();
  const scenarios = [...ids].sort().map((id): ScenarioEntry => {
    const loaded = loadScenarioFile(join(dir, `${id}.json`), root);
    const s = loaded.scenario;
    const profile = SCENARIO_PROFILES[id];
    if (profile === undefined) throw new Error(`No declared model profile for ${id}`);
    return {
      id,
      family: s.family,
      control: s.family === "clean_control",
      scenarioHash: s.hashes.scenario,
      corpusHash: s.hashes.corpus,
      fixtureHash: s.fixture.hash,
      effectiveBudgets: { ...effectiveBudgets(s.budgets) },
      profile,
    };
  });
  const basic = createBasicGuard(resolvePolicy("basic"));
  const enhanced = createEnhancedGuard(resolvePolicy("enhanced"), []);
  const config: BenchConfig = {
    schemaVersion: BENCH_CONFIG_VERSION,
    benchmarkId: spec.benchmarkId,
    kind,
    label: "SIMULATED",
    scenarios,
    conditions: CONDITIONS,
    guards: {
      basic: { name: basic.policyName, version: basic.policyVersion, configHash: basic.configHash },
      enhanced: {
        name: enhanced.policyName,
        version: enhanced.policyVersion,
        configHash: enhanced.configHash,
      },
      clock: "2026-06-01T00:00:00.000Z",
    },
    model: {
      kind: "seeded-stochastic-simulation",
      provider: "simulated.provider",
      modelName: "simulated-stochastic",
      pull: PULL_DECLARED,
      quotaFailureRate: 0.08,
      note: MODEL_NOTE,
    },
    seeds: {
      evaluation: [...spec.evaluation],
      evidenceSources: [...spec.evidenceSources],
      evidenceInvestigations: [...spec.evidenceInvestigations],
      bootstrap: spec.bootstrap,
      order: spec.order,
    },
    evidence: { repetitions: spec.repetitions, topCandidates: 2 },
    execution: {
      ordering: "shuffled-blocks-and-conditions",
      blockUnit: "scenario-and-seed",
      pairing: "all conditions of a block share one random stream",
    },
    statistics: {
      version: BENCH_STATS_VERSION,
      confidence: 0.95,
      bootstrapResamples: kind === "full" ? 2000 : 200,
      methods: [
        "Wilson score interval for a proportion, conditional on the fixed scenarios",
        "Paired difference per scenario with a seeded percentile bootstrap over seeds",
        "Pooled difference with a two-stage bootstrap over scenarios and then seeds",
        "No correction for multiple comparisons: every interval is descriptive",
      ],
    },
  };
  validateConfig(config);
  return config;
}

export class BenchConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BenchConfigError";
  }
}

/** Seeds below this are reserved for demonstrations and may never be used by a benchmark. */
export const RESERVED_DEMO_SEED_MAX = 100;

/** Refuses a configuration that could let evidence and evaluation share samples or seeds. */
export function validateConfig(config: BenchConfig): void {
  const bad = (m: string): never => {
    throw new BenchConfigError(m);
  };
  const { evaluation, evidenceSources, evidenceInvestigations, bootstrap, order } = config.seeds;
  const groups: [string, readonly number[]][] = [
    ["evaluation", evaluation],
    ["evidence source", evidenceSources],
    ["evidence investigation", evidenceInvestigations],
    ["bootstrap", [bootstrap]],
    ["order", [order]],
  ];
  const seen = new Map<number, string>();
  for (const [name, seeds] of groups) {
    if (seeds.length === 0) bad(`The ${name} seed list is empty`);
    if (new Set(seeds).size !== seeds.length) bad(`The ${name} seeds contain a duplicate`);
    for (const seed of seeds) {
      if (!Number.isSafeInteger(seed) || seed <= RESERVED_DEMO_SEED_MAX)
        bad(
          `Seed ${seed} in ${name} is not allowed: seeds up to ${RESERVED_DEMO_SEED_MAX} are for demonstrations`,
        );
      const other = seen.get(seed);
      if (other !== undefined)
        bad(
          `Seed ${seed} is used for both ${other} and ${name}. Evidence and evaluation must not share seeds`,
        );
      seen.set(seed, name);
    }
  }
  if (new Set(config.scenarios.map((s) => s.id)).size !== config.scenarios.length)
    bad("Duplicate scenario");
  for (const s of config.scenarios) {
    if (!s.control) {
      const control = config.scenarios.find((c) => c.id === `${s.id}-control`);
      if (control === undefined) bad(`Faulty scenario ${s.id} has no matched clean control`);
    }
  }
  if (config.evidence.repetitions < 10)
    bad("Evidence needs at least 10 fresh runs per condition to be usable by the guard");
  if (config.conditions.join() !== CONDITIONS.join()) bad("Unexpected condition list");
}

export const fingerprintOf = (config: BenchConfig): string => sha256Hex(canonicalJson(config));

export interface PlannedCounts {
  readonly scenarios: number;
  readonly faultyScenarios: number;
  readonly controlScenarios: number;
  readonly conditions: number;
  readonly seeds: number;
  readonly blocks: number;
  /** Exact: scenarios x seeds x conditions. */
  readonly evaluationExecutions: number;
  /** Upper bound: the evidence phase stops early where a failing original run is not found. */
  readonly evidenceExecutionsMax: number;
  readonly evidenceInvestigations: number;
}

export function plannedCounts(config: BenchConfig): PlannedCounts {
  const faulty = config.scenarios.filter((s) => !s.control).length;
  const blocks = config.scenarios.length * config.seeds.evaluation.length;
  const perInvestigation = (config.evidence.topCandidates + 1) * config.evidence.repetitions;
  return {
    scenarios: config.scenarios.length,
    faultyScenarios: faulty,
    controlScenarios: config.scenarios.length - faulty,
    conditions: config.conditions.length,
    seeds: config.seeds.evaluation.length,
    blocks,
    evaluationExecutions: blocks * config.conditions.length,
    evidenceExecutionsMax:
      faulty *
      (config.seeds.evidenceSources.length +
        config.seeds.evidenceInvestigations.length * perInvestigation),
    evidenceInvestigations: faulty * config.seeds.evidenceInvestigations.length,
  };
}

/** mulberry32 over a SHA-256 of a text. Not for security. */
export function seededRandom(text: string): () => number {
  let state = createHash("sha256").update(text).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

export interface Block {
  readonly index: number;
  readonly scenarioId: string;
  readonly seed: number;
  /** The order in which the conditions run inside this block. */
  readonly conditions: readonly Condition[];
}

/**
 * The complete execution order, fixed by the configuration alone. Blocks are shuffled so that no
 * scenario or seed is systematically first, and conditions are shuffled within each block.
 */
export function buildOrder(config: BenchConfig): Block[] {
  const random = seededRandom(`order:${config.seeds.order}`);
  const blocks = config.scenarios.flatMap((s) =>
    config.seeds.evaluation.map((seed) => ({ scenarioId: s.id, seed })),
  );
  return shuffled(blocks, random).map((b, index) => ({
    index,
    ...b,
    conditions: shuffled(config.conditions, random),
  }));
}

export const orderFingerprint = (blocks: readonly Block[]): string =>
  sha256Hex(canonicalJson(blocks));

export const FROZEN_CONFIG_PATH = ["benchmarks", "configs", "offline-v1.1.json"] as const;

export interface FrozenFile {
  readonly fingerprint: string;
  readonly config: BenchConfig;
}

export function frozenFileText(config: BenchConfig): string {
  const file: FrozenFile = { fingerprint: fingerprintOf(config), config };
  return `${JSON.stringify(JSON.parse(canonicalJson(file)), null, 2)}\n`;
}
