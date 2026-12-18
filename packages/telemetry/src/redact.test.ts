import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { ALLOWED_ATTRIBUTES, REDACTED, collectSecretValues, createScrubber } from "./redact.js";

const googleKey = `AIza${"y".repeat(35)}`;
const openaiKey = `sk-${"z".repeat(30)}`;
const dsn = `https://${"cd34".repeat(8)}@o0.ingest.sentry.io/1`;

describe("createScrubber.scrubString", () => {
  const scrubber = createScrubber([]);

  it("masks key-shaped values, bearer tokens, DSNs and query secrets", () => {
    const text = `k=${googleKey} o=${openaiKey} Bearer abcdefghijklmnop dsn=${dsn} url=https://x.test/a?key=hunter22secret&b=1`;
    const out = scrubber.scrubString(text);
    for (const secret of [googleKey, openaiKey, "abcdefghijklmnop", "cd34cd34", "hunter22secret"]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("b=1");
  });

  it("masks literal secret values supplied from the environment", () => {
    const literal = "an-unusual-secret-without-a-known-prefix";
    expect(createScrubber([literal]).scrubString(`value ${literal} end`)).toBe(
      `value ${REDACTED} end`,
    );
  });

  it("masks authorization headers", () => {
    expect(scrubber.scrubString("x-goog-api-key: abc123456789")).not.toContain("abc123456789");
  });

  it("hides home and user directories", () => {
    const out = scrubber.scrubString(
      `${homedir()}\\project\\file.ts and C:\\Users\\someone\\x and /home/someone/y`,
    );
    expect(out).not.toContain(homedir());
    expect(out).not.toContain("someone");
  });
});

describe("attribute allowlist", () => {
  const scrubber = createScrubber([]);

  it("keeps required AI and Context Autopsy attributes with valid values", () => {
    const input = {
      "sentry.op": { value: "gen_ai.generate_content", type: "string" },
      "sentry.origin": "auto.ai.vercelai",
      "gen_ai.operation.name": "generate_content",
      "gen_ai.request.model": { value: "gemini-3.1-flash-lite", type: "string" },
      "gen_ai.provider.name": "google.generative-ai",
      "gen_ai.usage.input_tokens": { value: 5, type: "integer" },
      "gen_ai.usage.output_tokens": 3,
      "gen_ai.conversation.id": "conv-1",
      "gen_ai.tool.name": "get_project_version",
      "gen_ai.response.finish_reasons": '["tool-calls"]',
      "context_autopsy.run_id": "run-1",
      "context_autopsy.failure_class": "quota_exhausted",
      "context_autopsy.usage.known": true,
      "context_autopsy.files_changed": 2,
      "context_autopsy.stop_reason": "tool_budget",
      "context_autopsy.token_budget_overshoot": false,
    };
    expect(scrubber.sanitizeAttributes(input)).toEqual(input);
  });

  it("drops unknown attributes even under allowed prefixes", () => {
    const out = scrubber.sanitizeAttributes({
      "sentry.custom": "leak",
      "sentry.op": "ok",
      "gen_ai.usage.custom": "leak",
      "gen_ai.usage.input_tokens": 1,
      "context_autopsy.custom": "leak",
      "context_autopsy.run_id": "run-1",
      "custom.note": "leak",
      "gen_ai.input.messages": "leak",
      "gen_ai.tool.call.arguments": "leak",
      "device.cpu_description": "leak",
      __proto__: "leak",
    });
    expect(Object.keys(out).sort()).toEqual([
      "context_autopsy.run_id",
      "gen_ai.usage.input_tokens",
      "sentry.op",
    ]);
  });

  it("drops allowed keys whose values break the rule, so content cannot hide in them", () => {
    const out = scrubber.sanitizeAttributes({
      "gen_ai.request.model": "a model name with spaces and secret words",
      "gen_ai.tool.name": "x".repeat(200),
      "gen_ai.usage.input_tokens": "5",
      "gen_ai.usage.output_tokens": -1,
      "context_autopsy.run_id": "has spaces!",
      "context_autopsy.failure_class": "Free text with details",
      "context_autopsy.outcome": "something else",
      "sentry.op": { value: "UPPER and spaces", type: "string" },
    });
    expect(out).toEqual({});
  });

  it("does not let secrets through allowed keys", () => {
    const out = scrubber.sanitizeAttributes({ "gen_ai.request.model": googleKey });
    expect(JSON.stringify(out)).not.toContain(googleKey);
  });

  it("allowlists exact keys only", () => {
    for (const key of Object.keys(ALLOWED_ATTRIBUTES)) {
      expect(key).not.toMatch(/\*|messages|prompt|arguments/);
    }
  });
});

describe("context attributes", () => {
  const scrubber = createScrubber([]);

  it("keeps counts and opaque IDs", () => {
    const input = {
      "context_autopsy.context.candidates": 3,
      "context_autopsy.context.included": 1,
      "context_autopsy.context.excluded": 2,
      "context_autopsy.context.deduplicated": 0,
      "context_autopsy.context.assembly_chars": 812,
      "context_autopsy.context.retrieval_ms": 4,
      "context_autopsy.context.requests_with_context": 2,
      "context_autopsy.context.snapshot_id": "asm_123e4567-e89b-12d3-a456-426614174000",
      "context_autopsy.context.retrieval_id": "ret_123e4567-e89b-12d3-a456-426614174000",
    };
    expect(scrubber.sanitizeAttributes(input)).toEqual(input);
  });

  it("drops content hashes, names, free text and malformed IDs under the same prefix", () => {
    const out = scrubber.sanitizeAttributes({
      "context_autopsy.context.snapshot_id": "asm_not-a-uuid",
      "context_autopsy.context.retrieval_id": `ret_${"a".repeat(64)}`,
      "context_autopsy.context.payload_hash": "a".repeat(64),
      "context_autopsy.context.content_hash": "a".repeat(64),
      "context_autopsy.context.project": "notes-demo",
      "context_autopsy.context.query": "tag helpers",
      "context_autopsy.context.source_ref": "docs/tags.md",
      "context_autopsy.context.included": "3",
      "context_autopsy.context.candidates": -1,
    });
    expect(out).toEqual({});
  });
});

describe("laboratory attributes", () => {
  const scrubber = createScrubber([]);

  it("keeps the allowed lab attributes", () => {
    const input = {
      "context_autopsy.lab.family": "contradictory",
      "context_autopsy.lab.scenario_id": "scn_c4d8q1",
      "context_autopsy.lab.verification": "INCONCLUSIVE",
      "context_autopsy.lab.checks_passed": 6,
      "context_autopsy.lab.checks_failed": 2,
      "context_autopsy.lab.verification_ms": 11,
      "context_autopsy.lab.failure_category": "convention_violation",
      "context_autopsy.lab.outcome_class": "incomplete_run",
      "context_autopsy.lab.fault_exposure": "retrieved_excluded",
      "context_autopsy.lab.fault_attempted": false,
      "context_autopsy.lab.verifier_version": "1.0.0",
    };
    expect(scrubber.sanitizeAttributes(input)).toEqual(input);
  });

  it("drops descriptive scenario names, expected values, evidence and free text", () => {
    const out = scrubber.sanitizeAttributes({
      "context_autopsy.lab.scenario_id": "stale-pricing-convention",
      "context_autopsy.lab.family": "the stale one",
      "context_autopsy.lab.verification": "pass",
      "context_autopsy.lab.outcome_class": "model failed",
      "context_autopsy.lab.fault_exposure": "included",
      "context_autopsy.lab.failure_category": "Expected E_INVALID_AMOUNT",
      "context_autopsy.lab.fault_attempted": "yes",
      "context_autopsy.lab.expected": "E_INVALID_AMOUNT",
      "context_autopsy.lab.observed": "thrown codes: none",
      "context_autopsy.lab.evidence": "src/pricing.ts:12",
      "context_autopsy.lab.faulty_revision": "mem-p01@1",
    });
    expect(out).toEqual({});
  });
});

describe("sanitizeSpanName", () => {
  it("keeps plain names and replaces names with unsafe characters", () => {
    const scrubber = createScrubber([]);
    expect(scrubber.sanitizeSpanName("generate_content gemini-3.1-flash-lite")).toBe(
      "generate_content gemini-3.1-flash-lite",
    );
    expect(scrubber.sanitizeSpanName('POST https://x.test/?q="secret text"')).toBe("span");
  });
});

describe("collectSecretValues", () => {
  it("collects only known secret variables with meaningful values", () => {
    expect(
      collectSecretValues({
        SENTRY_DSN: dsn,
        OPENAI_API_KEY: "short",
        GOOGLE_GENERATIVE_AI_API_KEY: "",
        PATH: "/bin",
      }),
    ).toEqual([dsn]);
  });
});
