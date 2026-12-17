export const SUPPORTED_PROVIDERS = ["google", "openai"] as const;
export type ProviderName = (typeof SUPPORTED_PROVIDERS)[number];

export const DEFAULT_PROVIDER: ProviderName = "google";
/** Default for the Google provider only. OpenAI requires an explicit LLM_MODEL. */
export const DEFAULT_GOOGLE_MODEL = "gemini-3.1-flash-lite";
export const DEFAULT_MAX_OUTPUT_TOKENS = 2048;
export const DEFAULT_TIMEOUT_MS = 60_000;

const MAX_OUTPUT_TOKENS_LIMIT = 32_768;
const TIMEOUT_MIN_MS = 1_000;
const TIMEOUT_MAX_MS = 600_000;

export interface LlmConfig {
  readonly provider: ProviderName;
  readonly model: string;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  /** Non-enumerable so JSON.stringify, console.log and spreads never expose it. */
  readonly apiKey: string;
}

export class LlmConfigError extends Error {
  readonly issues: readonly string[];
  constructor(issues: readonly string[]) {
    super(`Invalid LLM configuration: ${issues.join("; ")}`);
    this.name = "LlmConfigError";
    this.issues = issues;
  }
}

type Env = Readonly<Record<string, string | undefined>>;

function blank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

function parseIntegerInRange(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
  issues: string[],
): number {
  const raw = blank(env[name]);
  if (raw === undefined) return fallback;
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    issues.push(`${name} must be an integer between ${min} and ${max}`);
    return fallback;
  }
  return value;
}

/**
 * Reads and validates LLM settings. Only the key for the selected provider is required.
 * Error messages name variables and never echo credential values.
 */
export function loadLlmConfig(env: Env): LlmConfig {
  const issues: string[] = [];

  const rawProvider = blank(env["LLM_PROVIDER"]) ?? DEFAULT_PROVIDER;
  const provider = SUPPORTED_PROVIDERS.find((name) => name === rawProvider);
  if (provider === undefined) {
    issues.push(
      `LLM_PROVIDER "${rawProvider.slice(0, 40)}" is not supported (supported: ${SUPPORTED_PROVIDERS.join(", ")})`,
    );
  }

  let model = blank(env["LLM_MODEL"]);
  if (model === undefined && provider === "google") model = DEFAULT_GOOGLE_MODEL;
  if (model === undefined && provider === "openai") {
    issues.push("LLM_MODEL is required when LLM_PROVIDER=openai (no default model is assumed)");
  }
  if (model !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(model)) {
    issues.push("LLM_MODEL contains unsupported characters");
  }

  const keyName =
    provider === "google"
      ? "GOOGLE_GENERATIVE_AI_API_KEY"
      : provider === "openai"
        ? "OPENAI_API_KEY"
        : undefined;
  const apiKey = keyName === undefined ? undefined : blank(env[keyName]);
  if (keyName !== undefined && apiKey === undefined) {
    issues.push(`${keyName} is required when LLM_PROVIDER=${provider}`);
  }

  const maxOutputTokens = parseIntegerInRange(
    env,
    "LLM_MAX_OUTPUT_TOKENS",
    DEFAULT_MAX_OUTPUT_TOKENS,
    1,
    MAX_OUTPUT_TOKENS_LIMIT,
    issues,
  );
  const timeoutMs = parseIntegerInRange(
    env,
    "LLM_TIMEOUT_MS",
    DEFAULT_TIMEOUT_MS,
    TIMEOUT_MIN_MS,
    TIMEOUT_MAX_MS,
    issues,
  );

  if (issues.length > 0 || provider === undefined || model === undefined || apiKey === undefined) {
    throw new LlmConfigError(issues);
  }

  const config = { provider, model, maxOutputTokens, timeoutMs } as LlmConfig;
  Object.defineProperty(config, "apiKey", { value: apiKey, enumerable: false });
  return config;
}
