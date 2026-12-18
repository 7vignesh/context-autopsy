import { describe, expect, it } from "vitest";
import { ALLOWED_ATTRIBUTES, createScrubber } from "./redact.js";
import { investigationAttributes } from "./telemetry.js";

const scrub = createScrubber([]);
const P = "context_autopsy.investigation.";
const ID = "inv_11111111-1111-4111-8111-111111111111";

describe("investigation attributes in the allowlist", () => {
  it("accepts signed effects inside -100 to 100 and rejects everything else", () => {
    for (const ok of [-100, -42.5, -0.01, 0, 12.34, 100]) {
      expect(scrub.sanitizeAttributes({ [`${P}effect_pp`]: ok })).toEqual({
        [`${P}effect_pp`]: ok,
      });
      expect(scrub.sanitizeAttributes({ [`${P}operational_effect_pp`]: ok })).toEqual({
        [`${P}operational_effect_pp`]: ok,
      });
    }
    for (const bad of [
      -100.01,
      100.01,
      1000,
      -1e9,
      Number.NaN,
      Infinity,
      -Infinity,
      "5",
      null,
      true,
    ]) {
      expect(scrub.sanitizeAttributes({ [`${P}effect_pp`]: bad })).toEqual({});
    }
  });

  it("keeps counts non-negative and finite", () => {
    for (const key of [
      "repetition",
      "run_index",
      "planned_runs",
      "attempted_runs",
      "conclusive_runs",
      "model_requests",
      "duration_ms",
    ]) {
      expect(scrub.sanitizeAttributes({ [`${P}${key}`]: 3 })).toEqual({ [`${P}${key}`]: 3 });
      for (const bad of [-1, Number.NaN, Infinity, "3"])
        expect(scrub.sanitizeAttributes({ [`${P}${key}`]: bad })).toEqual({});
    }
  });

  it("accepts only opaque investigation IDs and fixed labels", () => {
    expect(scrub.sanitizeAttributes({ [`${P}id`]: ID })).toEqual({ [`${P}id`]: ID });
    for (const bad of ["inv_secret text", "mem-u02@1", "/home/user/x", "inv_", `${ID}x`])
      expect(scrub.sanitizeAttributes({ [`${P}id`]: bad })).toEqual({});
    expect(scrub.sanitizeAttributes({ [`${P}intervention_type`]: "remove" })).toEqual({
      [`${P}intervention_type`]: "remove",
    });
    for (const [key, bad] of [
      ["intervention_type", "delete everything"],
      ["verdict", "pass"],
      ["outcome_class", "semantic failure"],
      ["baseline_fidelity", "true"],
      ["assessment", "proven"],
      ["state", "abandoned"],
      ["phase", "reading secrets"],
    ] as const)
      expect(scrub.sanitizeAttributes({ [`${P}${key}`]: bad })).toEqual({});
  });

  it("drops keys that are not listed, whatever their prefix", () => {
    const attrs = scrub.sanitizeAttributes({
      [`${P}seed`]: "abc",
      [`${P}candidate_revision_id`]: "mem-u02@1",
      [`${P}correction`]: "text",
      [`${P}payload_hash`]: "a".repeat(64),
      [`${P}source_run_id`]: "run-1",
      [`${P}path`]: "src/audit.ts",
      [`${P}observed`]: "forbidden call",
    });
    expect(attrs).toEqual({});
  });

  it("only exact investigation keys are listed", () => {
    const keys = Object.keys(ALLOWED_ATTRIBUTES).filter((k) => k.startsWith(P));
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) expect(key).toMatch(/^context_autopsy\.investigation\.[a-z_]+$/);
  });
});

describe("investigationAttributes", () => {
  it("maps facts to allowlisted keys and survives the scrubber unchanged", () => {
    const attrs = investigationAttributes({
      state: "completed",
      interventionType: "remove",
      repetition: 2,
      runIndex: 5,
      plannedRuns: 9,
      attemptedRuns: 9,
      completedRuns: 8,
      conclusiveRuns: 7,
      inconclusiveRuns: 2,
      infrastructureErrors: 1,
      cancelledRuns: 0,
      conditions: 3,
      comparable: true,
      diagnostic: false,
      baselineFidelity: "passed",
      matchedSettings: "passed",
      verdict: "FAIL",
      outcomeClass: "semantic_failure",
      effectPp: -33.333333,
      assessment: "observed_decline_uncertain",
      modelRequests: 20,
      inputTokens: 1000,
      outputTokens: 100,
    });
    expect(attrs[`${P}effect_pp`]).toBe(-33.33);
    expect(scrub.sanitizeAttributes(attrs)).toEqual(attrs);
    expect(Object.keys(attrs).every((k) => Object.hasOwn(ALLOWED_ATTRIBUTES, k))).toBe(true);
  });

  it("omits unknown values instead of writing zero", () => {
    expect(investigationAttributes({})).toEqual({});
    expect(investigationAttributes({ plannedRuns: 0 })).toEqual({ [`${P}planned_runs`]: 0 });
  });
});
