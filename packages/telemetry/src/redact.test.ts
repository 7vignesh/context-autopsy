import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { REDACTED, collectSecretValues, createScrubber, isContentKey } from "./redact.js";

const googleKey = `AIza${"y".repeat(35)}`;
const openaiKey = `sk-${"z".repeat(30)}`;
const dsn = `https://${"cd34".repeat(8)}@o0.ingest.sentry.io/1`;

describe("createScrubber", () => {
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

  it("scrubs nested values without mutating the input", () => {
    const input = { a: [`token ${googleKey}`], b: { c: 1 } };
    const out = scrubber.scrubDeep(input);
    expect(JSON.stringify(out)).not.toContain(googleKey);
    expect(input.a[0]).toContain(googleKey);
    expect(out.b.c).toBe(1);
  });

  it("drops content attributes and scrubs typed attribute values", () => {
    const out = scrubber.scrubAttributes({
      "gen_ai.input.messages": "secret prompt",
      "gen_ai.output.messages": "secret answer",
      "gen_ai.tool.call.arguments": "{}",
      "gen_ai.tool.call.result": "{}",
      "gen_ai.system_instructions": "x",
      "ai.prompt": "x",
      "device.cpu_description": "cpu",
      "gen_ai.usage.input_tokens": { value: 5, type: "integer" },
      "gen_ai.request.model": { value: `m ${googleKey}`, type: "string" },
      "context_autopsy.run_id": "r1",
    });
    expect(Object.keys(out).sort()).toEqual([
      "context_autopsy.run_id",
      "gen_ai.request.model",
      "gen_ai.usage.input_tokens",
    ]);
    expect(JSON.stringify(out)).not.toContain(googleKey);
  });
});

describe("isContentKey", () => {
  it("keeps token usage and tool names, drops message and payload keys", () => {
    for (const key of [
      "gen_ai.usage.input_tokens",
      "gen_ai.tool.name",
      "gen_ai.request.model",
      "sentry.op",
    ]) {
      expect(isContentKey(key), key).toBe(false);
    }
    for (const key of [
      "gen_ai.request.messages",
      "gen_ai.response.text",
      "gen_ai.tool.input",
      "gen_ai.tool.output",
    ]) {
      expect(isContentKey(key), key).toBe(true);
    }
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
