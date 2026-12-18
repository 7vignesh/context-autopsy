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
