import { homedir } from "node:os";

/** Placeholder written in place of removed or masked data. */
export const REDACTED = "[redacted]";

const SECRET_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{35}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /https?:\/\/[0-9a-f]{16,}(?::[0-9a-f]*)?@[^\s"'<>]+/gi,
  /([?&](?:key|api[_-]?key|apikey|token|access_token|auth)=)[^&\s"']+/gi,
  /(\b(?:x-goog-api-key|authorization|api-key|x-api-key)\s*[:=]\s*)[^\s,;"']+/gi,
];

const WINDOWS_USER_DIR = /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>|]+/gi;
const POSIX_USER_DIR = /(?:\/home|\/Users)\/[^/\s"'<>]+/g;

/** Environment variable names whose values must never appear in outgoing telemetry. */
export const SECRET_ENV_NAMES: readonly string[] = [
  "SENTRY_DSN",
  "OPENAI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
];

export function collectSecretValues(env: Readonly<Record<string, string | undefined>>): string[] {
  const values: string[] = [];
  for (const name of SECRET_ENV_NAMES) {
    const value = env[name]?.trim();
    if (value !== undefined && value.length >= 8) values.push(value);
  }
  return values;
}

export interface Scrubber {
  scrubString(value: string): string;
  scrubDeep<T>(value: T): T;
  scrubAttributes(attributes: Record<string, unknown>): Record<string, unknown>;
}

/** Host and runtime fingerprint attributes the SDK adds to the root span. Not needed for agent debugging. */
const HOST_KEY_PREFIXES = ["device.", "culture.", "app.", "os.", "process.runtime."];

const SAFE_KEY_PREFIXES = ["sentry.", "gen_ai.usage.", "context_autopsy."];

const CONTENT_KEY =
  /(^|[._])(messages?|prompts?|inputs?|outputs?|arguments|args|results?|text|content|instructions|system_instructions|tool_calls?|object|body|query)([._]|$)/i;

/** True when an attribute must be dropped: it can carry prompts, tool payloads, or host fingerprints. */
export function isContentKey(key: string): boolean {
  if (HOST_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  if (SAFE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) return false;
  if (/^(ai|vercel\.ai)\.(prompt|response|toolCall|settings\.headers)/.test(key)) return true;
  return CONTENT_KEY.test(key);
}

const MAX_DEPTH = 12;

export function createScrubber(secretValues: readonly string[] = []): Scrubber {
  const literals = [...new Set(secretValues.filter((v) => v.length >= 8))].sort(
    (a, b) => b.length - a.length,
  );
  const privateDirs = [...new Set([safeHome(), process.cwd()])]
    .filter((dir): dir is string => dir !== undefined && dir.length > 3)
    .sort((a, b) => b.length - a.length);

  function scrubString(value: string): string {
    let out = value;
    for (const secret of literals) out = out.split(secret).join(REDACTED);
    for (const pattern of SECRET_PATTERNS) {
      out = out.replace(pattern, (_match, prefix: unknown) =>
        typeof prefix === "string" ? `${prefix}${REDACTED}` : REDACTED,
      );
    }
    for (const dir of privateDirs) {
      out = out.split(dir).join("<dir>").split(dir.replaceAll("\\", "/")).join("<dir>");
    }
    out = out.replace(WINDOWS_USER_DIR, "<user-dir>").replace(POSIX_USER_DIR, "<user-dir>");
    return out;
  }

  function scrubDeep<T>(value: T, depth = 0): T {
    if (typeof value === "string") return scrubString(value) as T;
    if (value === null || typeof value !== "object") return value;
    if (depth >= MAX_DEPTH) return REDACTED as T;
    if (Array.isArray(value)) return value.map((item) => scrubDeep(item, depth + 1)) as T;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = scrubDeep(inner, depth + 1);
    }
    return out as T;
  }

  function scrubAttributes(attributes: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(attributes)) {
      if (isContentKey(key)) continue;
      // Streamed spans serialize attributes as { value, type }.
      if (raw !== null && typeof raw === "object" && "value" in raw) {
        const typed = raw as { value: unknown };
        out[key] = { ...raw, value: scrubDeep(typed.value) };
      } else {
        out[key] = scrubDeep(raw);
      }
    }
    return out;
  }

  return { scrubString, scrubDeep: (value) => scrubDeep(value), scrubAttributes };
}

function safeHome(): string | undefined {
  try {
    return homedir();
  } catch {
    return undefined;
  }
}
