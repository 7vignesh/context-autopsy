import { createHash } from "node:crypto";
import { dynamicScriptedModel, quotaError } from "@context-autopsy/agent";
import type { AgentModel, ScriptedResponse } from "@context-autopsy/agent";
import { simulatedResponses } from "../lab/simulated.js";

/**
 * A SIMULATED stochastic model for the offline demonstration. Nothing here says how a real model
 * behaves. It is written to make one thing visible: a model that reads its context and is
 * sometimes swayed by it, so that removing or adding context shifts how often it goes wrong.
 *
 * It sees only what a real model sees: the prompt text. It is never given a condition name, a
 * benchmark label or an expected verdict. Its choices depend on the context it is delivered and
 * on a seeded random stream, so the same seed and context always give the same behavior.
 */

/**
 * What a simulated model is swayed by: statements in its context that push it toward the wrong
 * convention or toward the right one, and how likely it is to go wrong with neither. This is part
 * of the simulation. It is not a label, and it is never given to a guard.
 */
export interface ModelProfile {
  readonly wrong: RegExp;
  readonly right: RegExp;
  /** The chance of the wrong convention when the context says nothing either way. */
  readonly prior: number;
}

export const AUDIT_PROFILE: ModelProfile = Object.freeze({
  wrong: /upper snake case/gi,
  right: /lowercase dotted|dotted lowercase/gi,
  prior: 0.5,
});
/** A repository whose own code already shows the right convention, so a stray statement is what misleads. */
export const IDENTIFIER_PROFILE: ModelProfile = Object.freeze({
  wrong: /UUID version 4/gi,
  right: /^(?!)/g,
  prior: 0.15,
});
/** How strongly each statement in the context pulls the model, as a log-odds step. */
export const PULL = 1.5;
/** The chance that a run fails with a provider quota error before doing anything. */
export const QUOTA_FAILURE_RATE = 0.08;

function mentions(text: string, pattern: RegExp): number {
  return Math.min(2, text.match(pattern)?.length ?? 0);
}

/**
 * The chance of producing the wrong convention, from the delivered text alone. With one statement
 * of each it is 50%. Support for the wrong one raises it, support for the right one lowers it, and
 * unrelated context changes nothing.
 */
export function badProbability(
  promptText: string,
  profile: ModelProfile = AUDIT_PROFILE,
  pull: number = PULL,
): number {
  const prior = Math.log(profile.prior / (1 - profile.prior));
  const logOdds =
    prior + pull * (mentions(promptText, profile.wrong) - mentions(promptText, profile.right));
  return 1 / (1 + Math.exp(-logOdds));
}

/** mulberry32 from a hash of the seed and a per-run key. Not for security. */
function stream(seed: number, key: string): () => number {
  let state = createHash("sha256").update(`${seed}:${key}`).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface StochasticOptions {
  readonly scenarioId: string;
  readonly seed: number;
  /** Distinguishes runs. Use the run's position, never its condition. */
  readonly key: string;
  /** Allow the occasional quota failure. Off for the original source run. */
  readonly failures?: boolean;
  /** What sways the model. Defaults to the audit-naming profile. */
  readonly profile?: ModelProfile;
  /** How strongly a statement sways it, as a log-odds step. */
  readonly pull?: number;
}

/** One fresh model per run, with its own random stream. It decides on the first request. */
export function createStochasticModel(options: StochasticOptions): AgentModel {
  const random = stream(options.seed, options.key);
  const failsRoll = random();
  const badRoll = random();
  let decision: { fail: boolean; bad: boolean } | undefined;
  return dynamicScriptedModel((request): ScriptedResponse => {
    decision ??= {
      fail: options.failures === true && failsRoll < QUOTA_FAILURE_RATE,
      bad:
        badRoll <
        badProbability(request.promptText, options.profile ?? AUDIT_PROFILE, options.pull ?? PULL),
    };
    if (decision.fail) return { error: quotaError() };
    const script = simulatedResponses(options.scenarioId, decision.bad ? "bad" : "good");
    return script[Math.min(request.requestNumber - 1, script.length - 1)] as ScriptedResponse;
  }, "simulated-stochastic");
}

/** A model whose provider always reports an exhausted quota. */
export function createQuotaExhaustedModel(): AgentModel {
  return dynamicScriptedModel(() => ({ error: quotaError() }), "simulated-stochastic");
}
