import { describe, expect, it } from "vitest";
import { LlmConfigError, loadLlmConfig } from "./config.js";

const googleEnv = { GOOGLE_GENERATIVE_AI_API_KEY: "fake-google-key-for-tests" };

describe("loadLlmConfig", () => {
  it("defaults to Google, the preferred model, and bounded limits", () => {
    const config = loadLlmConfig(googleEnv);
    expect(config).toMatchObject({
      provider: "google",
      model: "gemini-3.1-flash-lite",
      maxOutputTokens: 2048,
      timeoutMs: 60_000,
    });
  });

  it("treats empty values as unset", () => {
    const config = loadLlmConfig({
      ...googleEnv,
      LLM_PROVIDER: "",
      LLM_MODEL: "",
      OPENAI_API_KEY: "",
    });
    expect(config.provider).toBe("google");
  });

  it("reports a missing key by name without needing the other provider's key", () => {
    expect(() => loadLlmConfig({ OPENAI_API_KEY: "fake-openai-key-for-tests" })).toThrow(
      /GOOGLE_GENERATIVE_AI_API_KEY is required when LLM_PROVIDER=google/,
    );
  });

  it("requires an explicit model for OpenAI instead of assuming one", () => {
    const env = { LLM_PROVIDER: "openai", OPENAI_API_KEY: "fake-openai-key-for-tests" };
    expect(() => loadLlmConfig(env)).toThrow(/LLM_MODEL is required/);
    expect(loadLlmConfig({ ...env, LLM_MODEL: "some-model" })).toMatchObject({
      provider: "openai",
      model: "some-model",
    });
  });

  it("rejects unsupported providers", () => {
    expect(() => loadLlmConfig({ LLM_PROVIDER: "anthropic" })).toThrow(/not supported/);
  });

  it("rejects invalid numeric limits and collects every issue", () => {
    try {
      loadLlmConfig({ ...googleEnv, LLM_MAX_OUTPUT_TOKENS: "0", LLM_TIMEOUT_MS: "abc" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(LlmConfigError);
      expect((error as LlmConfigError).issues).toHaveLength(2);
    }
  });

  it("never echoes credentials in errors and hides the key from serialization", () => {
    const secret = "fake-secret-value-123456";
    try {
      loadLlmConfig({ GOOGLE_GENERATIVE_AI_API_KEY: secret, LLM_TIMEOUT_MS: "nope" });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
    const config = loadLlmConfig({ GOOGLE_GENERATIVE_AI_API_KEY: secret });
    expect(JSON.stringify(config)).not.toContain(secret);
    expect(JSON.stringify({ ...config })).not.toContain(secret);
    expect(config.apiKey).toBe(secret);
  });
});
