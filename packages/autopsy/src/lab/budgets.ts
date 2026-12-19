import { ScenarioError } from "./load.js";
import { MAX_SCENARIO_MODEL_CALLS } from "./scenario.js";
import type { Scenario } from "./scenario.js";

export type Budgets = Scenario["budgets"];

/** Caps a caller may apply on top of a scenario. A cap can only lower a limit. */
export type BudgetCaps = Partial<Record<keyof Budgets, number>>;

const KEYS: readonly (keyof Budgets)[] = [
  "maxModelCalls",
  "maxToolCalls",
  "maxTotalTokens",
  "maxOutputTokens",
  "timeoutMs",
];

/**
 * The limits a run really uses: for each budget, the lower of the scenario's value and the
 * caller's cap, and never more than six model requests. Caps are checked first. A cap that is not
 * a positive integer is an error, so a typo cannot silently leave a limit unchanged.
 */
export function effectiveBudgets(scenario: Budgets, caps: BudgetCaps = {}): Budgets {
  for (const [key, value] of Object.entries(caps)) {
    if (!(KEYS as readonly string[]).includes(key)) {
      throw new ScenarioError("invalid", `Unknown budget cap "${key.slice(0, 40)}"`);
    }
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    ) {
      throw new ScenarioError("invalid", `Budget cap ${key} must be a positive integer`);
    }
  }
  const lowest = (key: keyof Budgets): number =>
    Math.min(scenario[key], caps[key] ?? Number.MAX_SAFE_INTEGER);
  return {
    maxModelCalls: Math.min(lowest("maxModelCalls"), MAX_SCENARIO_MODEL_CALLS),
    maxToolCalls: lowest("maxToolCalls"),
    maxTotalTokens: lowest("maxTotalTokens"),
    maxOutputTokens: lowest("maxOutputTokens"),
    timeoutMs: lowest("timeoutMs"),
  };
}

/**
 * Experimental-only budget protocols. These are not available to scenarios, benchmarks, replays
 * or the historical six-request laboratory ceiling: only a caller holding the exact protocol id
 * and version can pass these budgets, and only to the dedicated versioned pilot runner.
 */
export const FEASIBILITY_PROTOCOL_ID = "p11-feasibility";
export const FEASIBILITY_PROTOCOL_VERSION = "p11-feasibility-v1";
export const CONTROLLED_PROTOCOL_ID = "p11-controlled";
export const CONTROLLED_PROTOCOL_VERSION = "p11-controlled-v1";
export const FEASIBILITY_MAX_MODEL_CALLS = 12;

export type ExperimentalProtocolId = typeof FEASIBILITY_PROTOCOL_ID | typeof CONTROLLED_PROTOCOL_ID;
export type ExperimentalProtocolVersion =
  typeof FEASIBILITY_PROTOCOL_VERSION | typeof CONTROLLED_PROTOCOL_VERSION;

const PROTOCOL_VERSIONS: Readonly<Record<ExperimentalProtocolId, ExperimentalProtocolVersion>> = {
  [FEASIBILITY_PROTOCOL_ID]: FEASIBILITY_PROTOCOL_VERSION,
  [CONTROLLED_PROTOCOL_ID]: CONTROLLED_PROTOCOL_VERSION,
};

export interface ExperimentalProtocolBudget {
  readonly protocolId: ExperimentalProtocolId;
  readonly protocolVersion: ExperimentalProtocolVersion;
  readonly budgets: Budgets;
}

const EXPERIMENTAL_LIMITS: Readonly<Record<keyof Budgets, number>> = {
  maxModelCalls: FEASIBILITY_MAX_MODEL_CALLS,
  maxToolCalls: 30,
  maxTotalTokens: 200_000,
  maxOutputTokens: 4096,
  timeoutMs: 300_000,
};

/**
 * Validates an explicitly named experimental protocol's budgets. Historical scenario budgets are
 * still capped at six model requests by effectiveBudgets; this path exists only for the declared
 * experimental protocol and rejects any unknown id/version or value above the experimental caps.
 */
export function experimentalProtocolBudgets(policy: ExperimentalProtocolBudget): Budgets {
  if (
    !Object.hasOwn(PROTOCOL_VERSIONS, policy.protocolId) ||
    PROTOCOL_VERSIONS[policy.protocolId] !== policy.protocolVersion
  ) {
    throw new ScenarioError("invalid", "Unknown experimental budget protocol");
  }
  for (const key of KEYS) {
    const value = policy.budgets[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
      throw new ScenarioError("invalid", `Experimental budget ${key} must be a positive integer`);
    }
    if (value > EXPERIMENTAL_LIMITS[key]) {
      throw new ScenarioError(
        "invalid",
        `Experimental budget ${key} exceeds the protocol maximum ${EXPERIMENTAL_LIMITS[key]}`,
      );
    }
  }
  return {
    maxModelCalls: policy.budgets.maxModelCalls,
    maxToolCalls: policy.budgets.maxToolCalls,
    maxTotalTokens: policy.budgets.maxTotalTokens,
    maxOutputTokens: policy.budgets.maxOutputTokens,
    timeoutMs: policy.budgets.timeoutMs,
  };
}
