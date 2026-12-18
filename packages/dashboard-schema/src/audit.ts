/**
 * Checks that a dataset is safe to ship to a browser. It looks at the text and at the names of
 * the fields, so a field that should never exist (a path, a key, a raw row) is caught even when
 * the schema is later widened by mistake.
 */

const FORBIDDEN_KEYS =
  /^(apiKey|api_key|dsn|env|environment|password|secret|token|authorization|cookie|prompt|promptText|finalText|rawOutput|payload|path|filePath|cwd|home|stack|sql|query|row|rows)$|_json$/i;

const FORBIDDEN_TEXT: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  {
    pattern: /[A-Za-z]:\\|[A-Za-z]:\/Users|\/Users\/|\/home\/[a-z]|\/tmp\/|AppData/,
    label: "a private path",
  },
  { pattern: /https:\/\/[0-9a-f]{16,}@/i, label: "a DSN" },
  {
    pattern: /\bsk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}/,
    label: "a credential",
  },
  {
    pattern: /GOOGLE_GENERATIVE_AI_API_KEY|OPENAI_API_KEY|SENTRY_DSN|SENTRY_AUTH_TOKEN/,
    label: "an environment variable name",
  },
  { pattern: /\.env\b/, label: "an environment file" },
];

export function datasetProblems(value: unknown): string[] {
  const problems: string[] = [];
  const walk = (node: unknown, trail: string): void => {
    if (typeof node === "string") {
      for (const rule of FORBIDDEN_TEXT)
        if (rule.pattern.test(node)) problems.push(`${trail} contains ${rule.label}`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${trail}[${i}]`));
      return;
    }
    if (typeof node === "object" && node !== null) {
      for (const [key, child] of Object.entries(node)) {
        if (FORBIDDEN_KEYS.test(key))
          problems.push(`${trail}.${key} is a field that must not be shipped`);
        walk(child, `${trail}.${key}`);
      }
    }
  };
  walk(value, "$");
  return problems.slice(0, 20);
}
