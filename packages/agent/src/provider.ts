import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import type { LlmConfig } from "./config.js";

export interface ProviderOverrides {
  /** Replaces the HTTP client. Tests use this to avoid network access. */
  readonly fetch?: typeof fetch;
}

/**
 * Builds the model for the configured provider. It performs no network I/O.
 * The provider and model are exactly those configured; nothing falls back silently.
 */
export function createLanguageModel(
  config: LlmConfig,
  overrides: ProviderOverrides = {},
): LanguageModel {
  const fetchOption = overrides.fetch !== undefined ? { fetch: overrides.fetch } : {};
  switch (config.provider) {
    case "google":
      return createGoogleGenerativeAI({ apiKey: config.apiKey, ...fetchOption })(config.model);
    case "openai":
      return createOpenAI({ apiKey: config.apiKey, ...fetchOption })(config.model);
  }
}
