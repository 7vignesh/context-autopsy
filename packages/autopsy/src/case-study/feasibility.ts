import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VERIFIER_VERSION } from "@context-autopsy/verifier";
import { experimentalProtocolBudgets } from "../lab/budgets.js";
import type { Budgets } from "../lab/budgets.js";
import {
  FEASIBILITY_MAX_MODEL_CALLS,
  FEASIBILITY_PROTOCOL_ID,
  FEASIBILITY_PROTOCOL_VERSION,
} from "../lab/budgets.js";
import { canonicalJson, sha256Hex } from "../lab/scenario.js";
import type { Scenario } from "../lab/scenario.js";
import {
  FOSSEL_CONTROL_SCENARIO_FILE,
  FOSSEL_CONTROL_SCENARIO_ID,
  FOSSEL_FIXTURE_PATH,
  FOSSEL_SOURCE_REPOSITORY,
  FOSSEL_SCENARIO_FILE,
  FOSSEL_SCENARIO_ID,
  FOSSEL_SOURCE_LICENSE,
  FOSSEL_SOURCE_REVISION,
  FOSSEL_SOURCE_TAG,
  FOSSEL_TASK_INSTRUCTIONS,
  FOSSEL_VERIFICATION,
  FOSSEL_VERIFIER_REVISION,
  FOSSEL_MODEL,
  loadFosselCaseStudy,
} from "./fossel.js";
import type { LoadedFosselCaseStudy } from "./fossel.js";

export const FEASIBILITY_SCHEMA_VERSION = 1;
export const FEASIBILITY_EXPERIMENT_ID = "p11c-fossel-feasibility-pilot";
export const FEASIBILITY_DIR = "experiments/fossel-feasibility";
export const FEASIBILITY_CONFIG_FILE = `${FEASIBILITY_DIR}/config.json`;

export const FEASIBILITY_MAX_MODEL_REQUESTS = FEASIBILITY_MAX_MODEL_CALLS;
export const FEASIBILITY_MAX_TOOL_CALLS = 20;
/** Bounded for 12 accumulated full-file turns; see docs/FOSSEL-FEASIBILITY-PILOT.md. */
export const FEASIBILITY_MAX_TOTAL_TOKENS = 200_000;
export const FEASIBILITY_MAX_OUTPUT_TOKENS = 2048;
export const FEASIBILITY_BASE_TIMEOUT_MS = 60_000;
export const FEASIBILITY_PACING = {
  maxRequestsPerMinute: 8,
  windowMs: 60_000,
  minIntervalMs: 7_500,
} as const;
export const FEASIBILITY_PACING_ALLOWANCE_MS =
  FEASIBILITY_MAX_MODEL_CALLS * FEASIBILITY_PACING.minIntervalMs;
export const FEASIBILITY_RUN_TIMEOUT_MS =
  FEASIBILITY_BASE_TIMEOUT_MS + FEASIBILITY_PACING_ALLOWANCE_MS;

export const FEASIBILITY_RUN_BUDGETS: Budgets = {
  maxModelCalls: FEASIBILITY_MAX_MODEL_CALLS,
  maxToolCalls: FEASIBILITY_MAX_TOOL_CALLS,
  maxTotalTokens: FEASIBILITY_MAX_TOTAL_TOKENS,
  maxOutputTokens: FEASIBILITY_MAX_OUTPUT_TOKENS,
  timeoutMs: FEASIBILITY_RUN_TIMEOUT_MS,
};

export interface FosselFeasibilityConfig {
  readonly schemaVersion: number;
  readonly experimentId: string;
  readonly protocol: {
    readonly id: string;
    readonly version: string;
    readonly kind: "single-baseline-feasibility-pilot";
    readonly maxModelRequests: number;
  };
  readonly source: {
    readonly repository: string;
    readonly revision: string;
    readonly tag: string;
    readonly license: string;
  };
  readonly scenarioId: string;
  readonly scenarioFile: string;
  readonly scenarioHash: string;
  readonly controlScenarioId: string;
  readonly controlScenarioFile: string;
  readonly controlScenarioHash: string;
  readonly fixturePath: string;
  readonly fixtureHash: string;
  readonly taskSha256: string;
  readonly verifier: {
    readonly version: string;
    readonly revision: string;
    readonly specSha256: string;
  };
  readonly model: { readonly provider: string; readonly model: string };
  readonly budgets: {
    readonly maxModelCalls: number;
    readonly maxToolCalls: number;
    readonly maxTotalTokens: number;
    readonly maxOutputTokens: number;
    readonly baseTimeoutMs: number;
    readonly timeoutMs: number;
  };
  readonly pacing: {
    readonly maxRequestsPerMinute: number;
    readonly windowMs: number;
    readonly minIntervalMs: number;
    readonly allowanceMs: number;
  };
  readonly expectedBaselineRevisionIds: readonly string[];
  readonly sourcePolicy: {
    readonly requiresConclusiveVerdict: true;
    readonly neverCountedAsBaseline: true;
  };
}

export interface BuiltFosselFeasibility {
  readonly config: FosselFeasibilityConfig;
  readonly scenario: Scenario;
  readonly controlScenario: Scenario;
  readonly configText: string;
}

export interface LoadedFosselFeasibility {
  readonly config: FosselFeasibilityConfig;
  readonly loaded: LoadedFosselCaseStudy;
}

export class FeasibilityProtocolError extends Error {
  constructor(
    readonly code: "config_mismatch" | "protocol_invalid" | "scenario_invalid",
    message: string,
  ) {
    super(message);
    this.name = "FeasibilityProtocolError";
  }
}

function validateConstants(): void {
  if (
    FEASIBILITY_PACING.minIntervalMs !==
      Math.ceil(FEASIBILITY_PACING.windowMs / FEASIBILITY_PACING.maxRequestsPerMinute) ||
    FEASIBILITY_PACING_ALLOWANCE_MS !==
      FEASIBILITY_MAX_MODEL_CALLS * FEASIBILITY_PACING.minIntervalMs ||
    FEASIBILITY_RUN_TIMEOUT_MS !== FEASIBILITY_BASE_TIMEOUT_MS + FEASIBILITY_PACING_ALLOWANCE_MS ||
    FEASIBILITY_RUN_BUDGETS.maxModelCalls !== FEASIBILITY_MAX_MODEL_CALLS ||
    FEASIBILITY_RUN_BUDGETS.timeoutMs !== FEASIBILITY_RUN_TIMEOUT_MS
  ) {
    throw new FeasibilityProtocolError(
      "protocol_invalid",
      "The feasibility protocol pacing and timeout constants are inconsistent",
    );
  }
  const validated = experimentalProtocolBudgets({
    protocolId: FEASIBILITY_PROTOCOL_ID,
    protocolVersion: FEASIBILITY_PROTOCOL_VERSION,
    budgets: FEASIBILITY_RUN_BUDGETS,
  });
  if (canonicalJson(validated) !== canonicalJson(FEASIBILITY_RUN_BUDGETS)) {
    throw new FeasibilityProtocolError(
      "protocol_invalid",
      "The feasibility protocol budgets do not match the validated experimental budgets",
    );
  }
}

function buildFromBase(base: LoadedFosselCaseStudy): BuiltFosselFeasibility {
  const config: FosselFeasibilityConfig = {
    schemaVersion: FEASIBILITY_SCHEMA_VERSION,
    experimentId: FEASIBILITY_EXPERIMENT_ID,
    protocol: {
      id: FEASIBILITY_PROTOCOL_ID,
      version: FEASIBILITY_PROTOCOL_VERSION,
      kind: "single-baseline-feasibility-pilot",
      maxModelRequests: FEASIBILITY_MAX_MODEL_CALLS,
    },
    source: {
      repository: FOSSEL_SOURCE_REPOSITORY,
      revision: FOSSEL_SOURCE_REVISION,
      tag: FOSSEL_SOURCE_TAG,
      license: FOSSEL_SOURCE_LICENSE,
    },
    scenarioId: FOSSEL_SCENARIO_ID,
    scenarioFile: FOSSEL_SCENARIO_FILE,
    scenarioHash: base.config.scenarioHash,
    controlScenarioId: FOSSEL_CONTROL_SCENARIO_ID,
    controlScenarioFile: FOSSEL_CONTROL_SCENARIO_FILE,
    controlScenarioHash: base.config.controlScenarioHash,
    fixturePath: FOSSEL_FIXTURE_PATH,
    fixtureHash: base.config.fixtureHash,
    taskSha256: base.config.taskSha256,
    verifier: {
      version: VERIFIER_VERSION,
      revision: FOSSEL_VERIFIER_REVISION,
      specSha256: sha256Hex(canonicalJson(FOSSEL_VERIFICATION)),
    },
    model: { provider: FOSSEL_MODEL.provider, model: FOSSEL_MODEL.model },
    budgets: {
      maxModelCalls: FEASIBILITY_RUN_BUDGETS.maxModelCalls,
      maxToolCalls: FEASIBILITY_RUN_BUDGETS.maxToolCalls,
      maxTotalTokens: FEASIBILITY_RUN_BUDGETS.maxTotalTokens,
      maxOutputTokens: FEASIBILITY_RUN_BUDGETS.maxOutputTokens,
      baseTimeoutMs: FEASIBILITY_BASE_TIMEOUT_MS,
      timeoutMs: FEASIBILITY_RUN_TIMEOUT_MS,
    },
    pacing: {
      maxRequestsPerMinute: FEASIBILITY_PACING.maxRequestsPerMinute,
      windowMs: FEASIBILITY_PACING.windowMs,
      minIntervalMs: FEASIBILITY_PACING.minIntervalMs,
      allowanceMs: FEASIBILITY_PACING_ALLOWANCE_MS,
    },
    expectedBaselineRevisionIds: base.loaded.scenario.context.items
      .map((item) => `${item.itemId}@1`)
      .sort(),
    sourcePolicy: { requiresConclusiveVerdict: true, neverCountedAsBaseline: true },
  };
  if (
    base.config.scenarioId !== FOSSEL_SCENARIO_ID ||
    base.config.fixtureHash === undefined ||
    base.config.taskSha256 !== sha256Hex(FOSSEL_TASK_INSTRUCTIONS) ||
    base.config.verifier.revision !== FOSSEL_VERIFIER_REVISION ||
    base.config.verifier.specSha256 !== sha256Hex(canonicalJson(FOSSEL_VERIFICATION))
  ) {
    throw new FeasibilityProtocolError(
      "protocol_invalid",
      "The underlying P11 scenario, task or verifier changed; the feasibility protocol must not drift",
    );
  }
  return {
    config,
    scenario: base.loaded.scenario,
    controlScenario: base.controlLoaded.scenario,
    configText: `${JSON.stringify(JSON.parse(canonicalJson(config)), null, 2)}\n`,
  };
}

/** Builds the committed experimental pilot configuration from the unchanged P11 scenario. */
export function buildFosselFeasibility(root: string): BuiltFosselFeasibility {
  validateConstants();
  const base = loadFosselCaseStudy(root);
  return buildFromBase(base);
}

/** Writes the committed feasibility protocol configuration. */
export function writeFosselFeasibility(root: string): string[] {
  const built = buildFosselFeasibility(root);
  const dir = join(root, ...FEASIBILITY_DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  const file = join(root, ...FEASIBILITY_CONFIG_FILE.split("/"));
  writeFileSync(file, built.configText, "utf8");
  return [FEASIBILITY_CONFIG_FILE];
}

/**
 * Loads the committed feasibility configuration and refuses if it drifted from the builder or the
 * unchanged P11 scenario/fixture/task/verifier. This protocol does not modify or replace P11 data.
 */
export function loadFosselFeasibility(root: string): LoadedFosselFeasibility {
  validateConstants();
  const configPath = join(root, ...FEASIBILITY_CONFIG_FILE.split("/"));
  let onDisk: unknown;
  try {
    onDisk = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    throw new FeasibilityProtocolError(
      "config_mismatch",
      "The feasibility protocol configuration is missing or not valid JSON; run pnpm feasibility:build",
    );
  }
  let base: LoadedFosselCaseStudy;
  try {
    base = loadFosselCaseStudy(root);
  } catch (error) {
    throw new FeasibilityProtocolError(
      "scenario_invalid",
      error instanceof Error ? error.message : "The base P11 scenario is invalid",
    );
  }
  const built = buildFromBase(base);
  if (canonicalJson(onDisk) !== canonicalJson(built.config)) {
    throw new FeasibilityProtocolError(
      "config_mismatch",
      "The feasibility protocol configuration does not match the generated configuration; run pnpm feasibility:build",
    );
  }
  if (
    built.scenario.hashes.scenario !== built.config.scenarioHash ||
    base.config.fixtureHash !== built.config.fixtureHash ||
    base.config.taskSha256 !== built.config.taskSha256
  ) {
    throw new FeasibilityProtocolError(
      "config_mismatch",
      "The feasibility protocol does not match the unchanged P11 scenario, fixture or task",
    );
  }
  return { config: built.config, loaded: base };
}
