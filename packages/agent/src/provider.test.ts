import { describe, expect, it } from "vitest";
import { loadLlmConfig } from "./config.js";
import { createLanguageModel } from "./provider.js";
import { runSmoke, SMOKE_FIXTURE, SMOKE_TOOL_NAME } from "./smoke.js";
import { initTelemetry } from "@context-autopsy/telemetry";

describe("createLanguageModel", () => {
  it("builds the configured Google model without network access", () => {
    const model = createLanguageModel(
      loadLlmConfig({ GOOGLE_GENERATIVE_AI_API_KEY: "fake-google-key-for-tests" }),
    );
    expect(model).toMatchObject({ modelId: "gemini-3.1-flash-lite" });
    expect(String((model as { provider: string }).provider)).toContain("google");
  });

  it("builds the configured OpenAI model without network access", () => {
    const model = createLanguageModel(
      loadLlmConfig({
        LLM_PROVIDER: "openai",
        LLM_MODEL: "test-model",
        OPENAI_API_KEY: "fake-openai-key-for-tests",
      }),
    );
    expect(model).toMatchObject({ modelId: "test-model" });
    expect(String((model as { provider: string }).provider)).toContain("openai");
  });
});
function geminiResponse(parts: unknown[], usage: Record<string, number>): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }],
      usageMetadata: usage,
      modelVersion: "gemini-3.1-flash-lite",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("Google adapter against a Gemini-format fake HTTP endpoint (no network)", () => {
  it("normalizes provider-reported usage and runs the tool loop end to end", async () => {
    const requests: { url: string; body: string }[] = [];
    let n = 0;
    const fakeFetch: typeof fetch = async (input, init) => {
      requests.push({ url: String(input), body: String(init?.body ?? "") });
      n += 1;
      return n === 1
        ? geminiResponse(
            [
              {
                functionCall: { name: SMOKE_TOOL_NAME, args: { project: SMOKE_FIXTURE.project } },
                thoughtSignature: "fake-signature",
              },
            ],
            { promptTokenCount: 40, candidatesTokenCount: 8, totalTokenCount: 48 },
          )
        : geminiResponse([{ text: SMOKE_FIXTURE.architectureVersion }], {
            promptTokenCount: 70,
            candidatesTokenCount: 12,
            totalTokenCount: 82,
          });
    };
    const model = createLanguageModel(
      loadLlmConfig({ GOOGLE_GENERATIVE_AI_API_KEY: "fake-google-key-for-tests" }),
      { fetch: fakeFetch },
    );
    const telemetry = initTelemetry({
      enabled: false,
      tracesSampleRate: 1,
      environment: "test",
      release: "t",
    });
    const summary = await runSmoke({
      model,
      provider: "google",
      modelName: "gemini-3.1-flash-lite",
      telemetry,
      maxOutputTokens: 256,
      timeoutMs: 5_000,
    });
    expect(summary).toMatchObject({
      ok: true,
      modelCalls: 2,
      toolCalls: 1,
      inputTokens: 110,
      outputTokens: 20,
    });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.url).toContain("gemini-3.1-flash-lite");
    expect(requests[0]?.body).toContain("maxOutputTokens");
  });
});
