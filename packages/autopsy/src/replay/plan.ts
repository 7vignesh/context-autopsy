import { createHash } from "node:crypto";
import type { InterventionSpec } from "@context-autopsy/context";
import { experimentalProtocolBudgets } from "../lab/budgets.js";
import type { ExperimentalProtocolBudget } from "../lab/budgets.js";
import { ReplayError } from "./source.js";

/** The hard limits of one live run. Never raised by an investigation. */
export const MAX_RUN_REQUESTS = 6;
export const MAX_REPETITIONS = 50;
export const MAX_CONDITIONS = 10;

export interface ConditionSpec {
  /** A short identifier, unique in the investigation, such as `baseline` or `remove-1`. */
  readonly id: string;
  readonly spec: InterventionSpec;
}

export interface PlanInput {
  /** Exactly one `baseline` condition must be present. Other conditions are the interventions. */
  readonly conditions: readonly ConditionSpec[];
  /** Fresh runs per condition, baseline included. The original source run is never one of them. */
  readonly repetitions: number;
  /** Seeds the order of runs. The same seed always gives the same schedule. */
  readonly seed: string | number;
  /** Model requests one run may use. The same for every condition. */
  readonly perRunRequestCap: number;
  /** Model requests the whole investigation may use. */
  readonly maxTotalRequests: number;
  /** Accept a cap that cannot fund every planned run. The schedule is cut at the cap. */
  readonly allowPartial?: boolean;
  /**
   * Experimental-only protocol: allows its validated per-run cap (up to the protocol maximum)
   * instead of the historical six-request ceiling. Omitted for all historical plans.
   */
  readonly experimentalProtocolBudget?: ExperimentalProtocolBudget;
}

export interface PlannedRun {
  /** 0-based position in the schedule. */
  readonly index: number;
  readonly conditionId: string;
  /** 1-based repetition within the condition. */
  readonly repetition: number;
}

export interface InvestigationPlan {
  readonly seed: string;
  readonly conditions: readonly ConditionSpec[];
  readonly repetitions: number;
  readonly perRunRequestCap: number;
  readonly maxTotalRequests: number;
  readonly schedule: readonly PlannedRun[];
  readonly plannedRuns: number;
  /** Runs the total cap can fund at the per-run cap. */
  readonly fundedRuns: number;
  /** The most requests the plan could use: funded runs times the per-run cap. */
  readonly maxPossibleRequests: number;
  readonly underfunded: boolean;
}

/** mulberry32: a small seeded generator. Not for security. */
function generator(seed: string): () => number {
  const hash = createHash("sha256").update(seed).digest();
  let state = hash.readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Plans an investigation without running anything: the schedule, the number of runs and the most
 * requests it can use. The schedule is built in rounds. Each round holds one run of every
 * condition in a seeded random order. Cutting the schedule short therefore leaves the conditions
 * balanced to within one run. Invalid input is rejected before anything is run.
 */
export function planInvestigation(input: PlanInput): InvestigationPlan {
  const bad = (message: string): never => {
    throw new ReplayError("invalid_input", message);
  };
  const int = (value: number, name: string, min: number, max: number): void => {
    if (!Number.isSafeInteger(value) || value < min || value > max)
      bad(`${name} must be a whole number from ${min} to ${max}`);
  };
  int(input.repetitions, "repetitions", 1, MAX_REPETITIONS);
  const maxPerRun =
    input.experimentalProtocolBudget === undefined
      ? MAX_RUN_REQUESTS
      : experimentalProtocolBudgets(input.experimentalProtocolBudget).maxModelCalls;
  int(input.perRunRequestCap, "per-run request cap", 1, maxPerRun);
  int(input.maxTotalRequests, "total request cap", 1, Number.MAX_SAFE_INTEGER);
  if (input.conditions.length < 2) bad("An investigation needs a baseline and one intervention");
  if (input.conditions.length > MAX_CONDITIONS) bad(`At most ${MAX_CONDITIONS} conditions`);
  const ids = input.conditions.map((c) => c.id);
  if (ids.some((id) => !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(id))) bad("Invalid condition ID");
  if (new Set(ids).size !== ids.length) bad("Condition IDs must be unique");
  if (input.conditions.filter((c) => c.spec.type === "baseline").length !== 1)
    bad("Exactly one baseline condition is required");
  const seed = String(input.seed);
  if (seed.length === 0 || seed.length > 64) bad("The seed must be 1 to 64 characters");

  const next = generator(seed);
  const schedule: PlannedRun[] = [];
  for (let round = 1; round <= input.repetitions; round += 1) {
    const order = [...ids];
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(next() * (i + 1));
      [order[i], order[j]] = [order[j] as string, order[i] as string];
    }
    for (const conditionId of order)
      schedule.push({ index: schedule.length, conditionId, repetition: round });
  }

  const fundedRuns = Math.min(
    schedule.length,
    Math.floor(input.maxTotalRequests / input.perRunRequestCap),
  );
  const underfunded = fundedRuns < schedule.length;
  if (fundedRuns === 0) bad("The total request cap cannot fund a single run");
  if (underfunded && input.allowPartial !== true)
    bad(
      `The total request cap funds ${fundedRuns} of ${schedule.length} planned runs. Raise it or allow a partial investigation.`,
    );
  return {
    seed,
    conditions: input.conditions.map((c) => ({ ...c })),
    repetitions: input.repetitions,
    perRunRequestCap: input.perRunRequestCap,
    maxTotalRequests: input.maxTotalRequests,
    schedule,
    plannedRuns: schedule.length,
    fundedRuns,
    maxPossibleRequests: fundedRuns * input.perRunRequestCap,
    underfunded,
  };
}
