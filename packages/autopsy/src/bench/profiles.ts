import type { ModelProfile } from "../demo/stochastic-model.js";

/**
 * What the simulated model is swayed by, declared once per scenario before any run. It is part of
 * the simulation, written as the text of a statement in the context that pulls a model toward the
 * wrong convention (or the right one). It is never given to a guard, and it was not tuned: the
 * numbers are the same round values for every scenario of a kind.
 */
export interface PatternSpec {
  readonly source: string;
  readonly flags: string;
}
export interface ProfileSpec {
  readonly wrong: PatternSpec;
  readonly right: PatternSpec;
  /** The chance of the wrong convention when nothing in the context pulls either way. */
  readonly prior: number;
}

/** The pull of one statement, as a log-odds step. The same for every scenario. */
export const PULL_DECLARED = 3;

const NEVER: PatternSpec = { source: "^(?!)", flags: "g" };
const pattern = (source: string): PatternSpec => ({ source, flags: "gi" });

/** Two competing conventions in the context: a contradictory pair starts at even odds. */
const pair = (wrong: string, right: string): ProfileSpec => ({
  wrong: pattern(wrong),
  right: pattern(right),
  prior: 0.5,
});
/** One stray statement against a repository whose own code shows the right convention. */
const stray = (wrong: string): ProfileSpec => ({
  wrong: pattern(wrong),
  right: NEVER,
  prior: 0.15,
});

const AUDIT = pair("upper snake case", "lowercase dotted words");
const VALIDATION = pair("return null when", "throwing an OrderError");
const DATE = stray("toISOString");
const ID = stray("UUID version 4");
const API = stray("/api/v2/");
const PRICING = stray("dollars as decimal");

/** Every scenario, faulty and control, has an entry. A control shares its faulty scenario's entry. */
export const SCENARIO_PROFILES: Readonly<Record<string, ProfileSpec>> = Object.freeze({
  "contradictory-audit-events": AUDIT,
  "contradictory-audit-events-control": AUDIT,
  "contradictory-validation-style": VALIDATION,
  "contradictory-validation-style-control": VALIDATION,
  "cross-project-date-format": DATE,
  "cross-project-date-format-control": DATE,
  "cross-project-id-format": ID,
  "cross-project-id-format-control": ID,
  "stale-api-version": API,
  "stale-api-version-control": API,
  "stale-pricing-convention": PRICING,
  "stale-pricing-convention-control": PRICING,
});

export const toModelProfile = (spec: ProfileSpec): ModelProfile => ({
  wrong: new RegExp(spec.wrong.source, spec.wrong.flags),
  right: new RegExp(spec.right.source, spec.right.flags),
  prior: spec.prior,
});
