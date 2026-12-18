import { describe, expect, it } from "vitest";
import { ALLOWED_ATTRIBUTES, createScrubber } from "./redact.js";
import { guardAttributes, outcomeAttributes } from "./telemetry.js";

const scrub = createScrubber([]);
const P = "context_autopsy.guard.";

describe("guard attributes in the allowlist", () => {
  it("accepts only the fixed modes and a plain policy version", () => {
    for (const mode of ["none", "basic", "enhanced"])
      expect(scrub.sanitizeAttributes({ [`${P}mode`]: mode })).toEqual({ [`${P}mode`]: mode });
    for (const bad of ["ENHANCED", "advanced", "basic guard", "", 3, null])
      expect(scrub.sanitizeAttributes({ [`${P}mode`]: bad })).toEqual({});
    expect(scrub.sanitizeAttributes({ [`${P}policy_version`]: "guard-policy@1" })).toEqual({
      [`${P}policy_version`]: "guard-policy@1",
    });
    for (const bad of ["mem-u02@1 secret text", "/home/user/policy", "a".repeat(41), "x y"])
      expect(scrub.sanitizeAttributes({ [`${P}policy_version`]: bad })).toEqual({});
  });

  it("keeps the payload reduction between 0 and 100", () => {
    for (const ok of [0, 0.1, 49.9, 100])
      expect(scrub.sanitizeAttributes({ [`${P}payload_reduction_pct`]: ok })).toEqual({
        [`${P}payload_reduction_pct`]: ok,
      });
    for (const bad of [-0.1, 100.1, 1e9, Number.NaN, Infinity, "50", true])
      expect(scrub.sanitizeAttributes({ [`${P}payload_reduction_pct`]: bad })).toEqual({});
  });

  it("keeps counts non-negative and finite, and flags boolean", () => {
    for (const key of [
      "items_evaluated",
      "allowed",
      "warned",
      "demoted",
      "excluded",
      "upstream_excluded",
      "conflicts",
      "ambiguities",
      "evidence_records",
      "latency_ms",
      "recommendations",
    ]) {
      expect(scrub.sanitizeAttributes({ [`${P}${key}`]: 4 })).toEqual({ [`${P}${key}`]: 4 });
      for (const bad of [-1, Number.NaN, Infinity, "4"])
        expect(scrub.sanitizeAttributes({ [`${P}${key}`]: bad })).toEqual({});
    }
    for (const key of ["evidence_available", "payload_changed"]) {
      expect(scrub.sanitizeAttributes({ [`${P}${key}`]: true })).toEqual({ [`${P}${key}`]: true });
      expect(scrub.sanitizeAttributes({ [`${P}${key}`]: "yes" })).toEqual({});
    }
  });

  it("drops every key that could carry identifiers, text or evidence", () => {
    const attrs = scrub.sanitizeAttributes({
      [`${P}revision_id`]: "mem-u02@1",
      [`${P}reason_code`]: "superseded",
      [`${P}evidence`]: "investigation inv_1",
      [`${P}memory`]: "text",
      [`${P}config_hash`]: "a".repeat(64),
      [`${P}decisions`]: "[]",
      [`${P}recommendation`]: "fix it",
    });
    expect(attrs).toEqual({});
  });

  it("lists only exact guard keys", () => {
    const keys = Object.keys(ALLOWED_ATTRIBUTES).filter((k) => k.startsWith(P));
    expect(keys.length).toBeGreaterThanOrEqual(15);
    for (const key of keys) expect(key).toMatch(/^context_autopsy\.guard\.[a-z_]+$/);
  });
});

describe("guardAttributes", () => {
  it("maps guard facts to allowlisted keys, rounds, and leaves unknowns out", () => {
    const attrs = guardAttributes({
      mode: "enhanced",
      policyVersion: "guard-policy@1",
      itemsEvaluated: 4,
      allowed: 3,
      warned: 0,
      demoted: 0,
      excluded: 1,
      conflicts: 1,
      ambiguities: 0,
      evidenceAvailable: true,
      evidenceRecords: 4,
      payloadReductionPct: 33.333,
      payloadChanged: true,
      latencyMs: 2.6,
      recommendations: 2,
    });
    expect(attrs[`${P}payload_reduction_pct`]).toBe(33.3);
    expect(attrs[`${P}latency_ms`]).toBe(3);
    expect(scrub.sanitizeAttributes(attrs)).toEqual(attrs);
    expect(guardAttributes({})).toEqual({});
    expect(guardAttributes({ excluded: 0 })).toEqual({ [`${P}excluded`]: 0 });
  });

  it("is added to a run outcome", () => {
    const attrs = outcomeAttributes({ status: "success", guard: { mode: "basic", excluded: 2 } });
    expect(attrs[`${P}mode`]).toBe("basic");
    expect(attrs[`${P}excluded`]).toBe(2);
  });
});
