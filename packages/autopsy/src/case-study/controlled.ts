import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VERIFIER_VERSION } from "@context-autopsy/verifier";
import {
  CONTROLLED_PROTOCOL_ID,
  CONTROLLED_PROTOCOL_VERSION,
  experimentalProtocolBudgets,
} from "../lab/budgets.js";
import type { ExperimentalProtocolBudget } from "../lab/budgets.js";
import { canonicalJson, sha256Hex } from "../lab/scenario.js";
import { planInvestigation } from "../replay/plan.js";
import type { PlannedRun } from "../replay/plan.js";
import {
  FEASIBILITY_PACING,
  FEASIBILITY_PACING_ALLOWANCE_MS,
  FEASIBILITY_RUN_BUDGETS,
  FEASIBILITY_RUN_TIMEOUT_MS,
  FEASIBILITY_BASE_TIMEOUT_MS,
  FEASIBILITY_MAX_MODEL_REQUESTS,
  FEASIBILITY_MAX_OUTPUT_TOKENS,
  FEASIBILITY_MAX_TOOL_CALLS,
  FEASIBILITY_MAX_TOTAL_TOKENS,
  loadFosselFeasibility,
} from "./feasibility.js";
import {
  FOSSEL_CONTROL_SCENARIO_FILE,
  FOSSEL_CONTROL_SCENARIO_ID,
  FOSSEL_CONDITIONS,
  FOSSEL_FIXTURE_PATH,
  FOSSEL_MODEL,
  FOSSEL_SCENARIO_FILE,
  FOSSEL_SCENARIO_ID,
  FOSSEL_SEED,
  FOSSEL_SOURCE_LICENSE,
  FOSSEL_SOURCE_REPOSITORY,
  FOSSEL_SOURCE_REVISION,
  FOSSEL_SOURCE_TAG,
  FOSSEL_TASK_INSTRUCTIONS,
  FOSSEL_VERIFICATION,
  FOSSEL_VERIFIER_REVISION,
  fosselConditionsSpec,
  loadFosselCaseStudy,
} from "./fossel.js";
import type { FosselCaseStudyCondition, LoadedFosselCaseStudy } from "./fossel.js";

export const CONTROLLED_SCHEMA_VERSION = 1;
export const CONTROLLED_EXPERIMENT_ID = "p11d-fossel-controlled-investigation";
export const CONTROLLED_DIR = "experiments/fossel-controlled";
export const CONTROLLED_CONFIG_FILE = `${CONTROLLED_DIR}/config.json`;
export const CONTROLLED_DEFAULT_DB = ".context-autopsy/p11-controlled/investigation.db";

export const CONTROLLED_SOURCE_DATABASE = ".context-autopsy/p11-feasibility/pilot.db";
export const CONTROLLED_SOURCE_DATABASE_SHA256 =
  "d703b9e5c4018faec7fa63e393f31880eac4c32273de8c28cc98637b3a8427fc";
export const CONTROLLED_SOURCE_RUN_ID = "5faa81a2-7c49-42c3-886a-cbcf04549d3a";
export const CONTROLLED_SOURCE_TRACE_ID = "af009b2d1bed46b6958fe06231b7fa33";
export const CONTROLLED_SOURCE_SNAPSHOT_ID = "asm_9b5bee60-e366-487b-8f96-9edccb87423a";
export const CONTROLLED_SOURCE_PAYLOAD_HASH =
  "db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077";
export const CONTROLLED_SOURCE_VERDICT = "FAIL";
export const CONTROLLED_SOURCE_PROTOCOL = "p11-feasibility-v1";

export const CONTROLLED_REPETITIONS = 5;
export const CONTROLLED_INVESTIGATION_REQUEST_CAP = 180;

export interface ControlledSourceConfig {
  readonly database: string;
  readonly databaseSha256: string;
  readonly runId: string;
  readonly traceId: string;
  readonly snapshotId: string;
  readonly payloadHash: string;
  readonly verdict: "FAIL";
  readonly protocol: string;
}

export interface FosselControlledConfig {
  readonly schemaVersion: number;
  readonly experimentId: string;
  readonly protocol: {
    readonly id: string;
    readonly version: string;
    readonly kind: "controlled-counterfactual-investigation";
    readonly maxRequestsPerRun: number;
    readonly maxTotalRequests: number;
    readonly repetitionsPerCondition: number;
    readonly conditions: number;
  };
  readonly source: ControlledSourceConfig;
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
  readonly conditions: readonly FosselCaseStudyCondition[];
  readonly repetitions: number;
  readonly seed: string;
  readonly investigationRequestCap: number;
  readonly expectedBaselineRevisionIds: readonly string[];
  readonly schedule: readonly PlannedRun[];
}

export interface BuiltFosselControlled {
  readonly config: FosselControlledConfig;
  readonly configText: string;
}

export interface LoadedFosselControlled {
  readonly config: FosselControlledConfig;
  readonly base: LoadedFosselCaseStudy;
}

export class ControlledProtocolError extends Error {
  constructor(
    readonly code: "config_mismatch" | "protocol_invalid" | "scenario_invalid",
    message: string,
  ) {
    super(message);
    this.name = "ControlledProtocolError";
  }
}

export function controlledPolicy(
  config: Pick<FosselControlledConfig, "protocol" | "budgets">,
): ExperimentalProtocolBudget {
  if (
    config.protocol.id !== CONTROLLED_PROTOCOL_ID ||
    config.protocol.version !== CONTROLLED_PROTOCOL_VERSION
  )
    throw new ControlledProtocolError(
      "protocol_invalid",
      "Unknown controlled investigation protocol",
    );
  const budgets = {
    maxModelCalls: config.budgets.maxModelCalls,
    maxToolCalls: config.budgets.maxToolCalls,
    maxTotalTokens: config.budgets.maxTotalTokens,
    maxOutputTokens: config.budgets.maxOutputTokens,
    timeoutMs: config.budgets.timeoutMs,
  };
  return {
    protocolId: CONTROLLED_PROTOCOL_ID,
    protocolVersion: CONTROLLED_PROTOCOL_VERSION,
    budgets,
  };
}

function validateConstants(): void {
  if (
    FEASIBILITY_MAX_MODEL_REQUESTS !== 12 ||
    FEASIBILITY_RUN_BUDGETS.maxModelCalls !== 12 ||
    FEASIBILITY_RUN_BUDGETS.maxModelCalls !== FEASIBILITY_MAX_MODEL_REQUESTS ||
    FEASIBILITY_RUN_BUDGETS.maxToolCalls !== FEASIBILITY_MAX_TOOL_CALLS ||
    FEASIBILITY_RUN_BUDGETS.maxTotalTokens !== FEASIBILITY_MAX_TOTAL_TOKENS ||
    FEASIBILITY_RUN_BUDGETS.maxOutputTokens !== FEASIBILITY_MAX_OUTPUT_TOKENS ||
    FEASIBILITY_RUN_BUDGETS.timeoutMs !== FEASIBILITY_RUN_TIMEOUT_MS ||
    FEASIBILITY_BASE_TIMEOUT_MS + FEASIBILITY_PACING_ALLOWANCE_MS !== FEASIBILITY_RUN_TIMEOUT_MS ||
    FEASIBILITY_PACING.minIntervalMs !==
      Math.ceil(FEASIBILITY_PACING.windowMs / FEASIBILITY_PACING.maxRequestsPerMinute) ||
    CONTROLLED_INVESTIGATION_REQUEST_CAP !==
      CONTROLLED_REPETITIONS * FOSSEL_CONDITIONS.length * FEASIBILITY_RUN_BUDGETS.maxModelCalls
  ) {
    throw new ControlledProtocolError(
      "protocol_invalid",
      "The controlled investigation constants do not match the frozen pilot budgets or schedule",
    );
  }
  experimentalProtocolBudgets({
    protocolId: CONTROLLED_PROTOCOL_ID,
    protocolVersion: CONTROLLED_PROTOCOL_VERSION,
    budgets: FEASIBILITY_RUN_BUDGETS,
  });
}

function buildWithFeasibility(
  base: LoadedFosselCaseStudy,
  feasibilityConfig: ReturnType<typeof loadFosselFeasibility>["config"],
): BuiltFosselControlled {
  validateConstants();
  if (
    feasibilityConfig.protocol.id !== "p11-feasibility" ||
    feasibilityConfig.protocol.version !== CONTROLLED_SOURCE_PROTOCOL ||
    canonicalJson(feasibilityConfig.budgets) !==
      canonicalJson({
        maxModelCalls: FEASIBILITY_RUN_BUDGETS.maxModelCalls,
        maxToolCalls: FEASIBILITY_RUN_BUDGETS.maxToolCalls,
        maxTotalTokens: FEASIBILITY_RUN_BUDGETS.maxTotalTokens,
        maxOutputTokens: FEASIBILITY_RUN_BUDGETS.maxOutputTokens,
        baseTimeoutMs: FEASIBILITY_BASE_TIMEOUT_MS,
        timeoutMs: FEASIBILITY_RUN_TIMEOUT_MS,
      })
  )
    throw new ControlledProtocolError(
      "protocol_invalid",
      "The P11C feasibility protocol budgets changed; this protocol must not drift",
    );

  const conditions: FosselCaseStudyCondition[] = FOSSEL_CONDITIONS.map((condition) => ({
    ...condition,
  }));
  const policy = {
    protocolId: CONTROLLED_PROTOCOL_ID,
    protocolVersion: CONTROLLED_PROTOCOL_VERSION,
    budgets: FEASIBILITY_RUN_BUDGETS,
  } as const;
  const plan = planInvestigation({
    conditions: fosselConditionsSpec().map((condition) => ({
      id: condition.id,
      spec: condition.spec,
    })),
    repetitions: CONTROLLED_REPETITIONS,
    seed: FOSSEL_SEED,
    perRunRequestCap: FEASIBILITY_RUN_BUDGETS.maxModelCalls,
    maxTotalRequests: CONTROLLED_INVESTIGATION_REQUEST_CAP,
    experimentalProtocolBudget: policy,
  });
  if (
    plan.plannedRuns !== 15 ||
    plan.fundedRuns !== 15 ||
    plan.maxPossibleRequests !== CONTROLLED_INVESTIGATION_REQUEST_CAP ||
    canonicalJson(plan.schedule) !== canonicalJson(base.config.schedule) ||
    canonicalJson(conditions) !== canonicalJson(base.config.conditions)
  )
    throw new ControlledProtocolError(
      "protocol_invalid",
      "The frozen balanced schedule or intervention definitions differ from the original P11 schedule",
    );

  const config: FosselControlledConfig = {
    schemaVersion: CONTROLLED_SCHEMA_VERSION,
    experimentId: CONTROLLED_EXPERIMENT_ID,
    protocol: {
      id: CONTROLLED_PROTOCOL_ID,
      version: CONTROLLED_PROTOCOL_VERSION,
      kind: "controlled-counterfactual-investigation",
      maxRequestsPerRun: FEASIBILITY_RUN_BUDGETS.maxModelCalls,
      maxTotalRequests: CONTROLLED_INVESTIGATION_REQUEST_CAP,
      repetitionsPerCondition: CONTROLLED_REPETITIONS,
      conditions: conditions.length,
    },
    source: {
      database: CONTROLLED_SOURCE_DATABASE,
      databaseSha256: CONTROLLED_SOURCE_DATABASE_SHA256,
      runId: CONTROLLED_SOURCE_RUN_ID,
      traceId: CONTROLLED_SOURCE_TRACE_ID,
      snapshotId: CONTROLLED_SOURCE_SNAPSHOT_ID,
      payloadHash: CONTROLLED_SOURCE_PAYLOAD_HASH,
      verdict: CONTROLLED_SOURCE_VERDICT,
      protocol: CONTROLLED_SOURCE_PROTOCOL,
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
    conditions,
    repetitions: CONTROLLED_REPETITIONS,
    seed: FOSSEL_SEED,
    investigationRequestCap: CONTROLLED_INVESTIGATION_REQUEST_CAP,
    expectedBaselineRevisionIds: base.loaded.scenario.context.items
      .map((item) => `${item.itemId}@1`)
      .sort(),
    schedule: plan.schedule,
  };
  if (
    config.scenarioHash !== base.config.scenarioHash ||
    config.fixtureHash !== base.config.fixtureHash ||
    config.taskSha256 !== base.config.taskSha256 ||
    config.taskSha256 !== sha256Hex(FOSSEL_TASK_INSTRUCTIONS) ||
    config.verifier.version !== base.config.verifier.version ||
    config.verifier.revision !== base.config.verifier.revision ||
    config.verifier.specSha256 !== base.config.verifier.specSha256 ||
    FOSSEL_SOURCE_REPOSITORY !== base.config.source.repository ||
    FOSSEL_SOURCE_REVISION !== base.config.source.revision ||
    FOSSEL_SOURCE_TAG !== base.config.source.tag ||
    FOSSEL_SOURCE_LICENSE !== base.config.source.license
  )
    throw new ControlledProtocolError(
      "protocol_invalid",
      "The underlying P11 scenario, fixture, task or verifier changed; the controlled protocol must not drift",
    );
  return {
    config,
    configText: `${JSON.stringify(JSON.parse(canonicalJson(config)), null, 2)}\n`,
  };
}

/** Builds the committed controlled-investigation protocol config. */
export function buildFosselControlled(root: string): BuiltFosselControlled {
  const base = loadFosselCaseStudy(root);
  const feasibilityConfig = loadFosselFeasibility(root).config;
  return buildWithFeasibility(base, feasibilityConfig);
}

/** Writes the committed controlled-investigation protocol config. */
export function writeFosselControlled(root: string): string[] {
  const built = buildFosselControlled(root);
  const dir = join(root, ...CONTROLLED_DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, ...CONTROLLED_CONFIG_FILE.split("/")), built.configText, "utf8");
  return [CONTROLLED_CONFIG_FILE];
}

/** Loads the committed controlled protocol config and refuses drift from P11/protocol constants. */
export function loadFosselControlled(root: string): LoadedFosselControlled {
  validateConstants();
  const configPath = join(root, ...CONTROLLED_CONFIG_FILE.split("/"));
  let onDisk: unknown;
  try {
    onDisk = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    throw new ControlledProtocolError(
      "config_mismatch",
      "The controlled investigation configuration is missing or not valid JSON; run pnpm controlled:build",
    );
  }
  let base: LoadedFosselCaseStudy;
  try {
    base = loadFosselCaseStudy(root);
  } catch (error) {
    throw new ControlledProtocolError(
      "scenario_invalid",
      error instanceof Error ? error.message : "The base P11 scenario is invalid",
    );
  }
  let feasibilityConfig: ReturnType<typeof loadFosselFeasibility>["config"];
  try {
    feasibilityConfig = loadFosselFeasibility(root).config;
  } catch (error) {
    throw new ControlledProtocolError(
      "protocol_invalid",
      error instanceof Error ? error.message : "The P11C feasibility protocol is invalid",
    );
  }
  const built = buildWithFeasibility(base, feasibilityConfig);
  if (canonicalJson(onDisk) !== canonicalJson(built.config)) {
    throw new ControlledProtocolError(
      "config_mismatch",
      "The controlled investigation configuration does not match the generated configuration; run pnpm controlled:build",
    );
  }
  return { config: built.config, base };
}
