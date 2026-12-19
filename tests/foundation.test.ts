import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");

const packages = [
  "agent",
  "context",
  "autopsy",
  "dashboard-schema",
  "verifier",
  "telemetry",
  "storage",
];

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

describe("workspace layout", () => {
  it("declares every package as a private ESM workspace member", () => {
    for (const name of packages) {
      const pkg = JSON.parse(read(`packages/${name}/package.json`)) as Record<string, unknown>;
      expect(pkg["name"]).toBe(`@context-autopsy/${name}`);
      expect(pkg["private"]).toBe(true);
      expect(pkg["type"]).toBe("module");
      expect(existsSync(join(root, "packages", name, "src", "index.ts"))).toBe(true);
    }
  });

  it("includes the expected top-level directories and documents", () => {
    for (const rel of [
      "apps/web",
      "benchmarks/scenarios",
      "benchmarks/fixtures",
      "benchmarks/runner",
      "benchmarks/results",
      "docs/PRD.md",
      "docs/ARCHITECTURE.md",
      "docs/EVALUATION.md",
      "docs/SECURITY.md",
      "docs/SECURITY-REVIEW.md",
      "docs/DEPLOYMENT.md",
      "docs/LIVE-VALIDATION.md",
      "docs/ROADMAP.md",
      "AGENTS.md",
      "README.md",
      "LICENSE",
    ]) {
      expect(existsSync(join(root, rel)), rel).toBe(true);
    }
  });

  it("lists every package directory in the architecture document", () => {
    const arch = read("docs/ARCHITECTURE.md");
    for (const name of readdirSync(join(root, "packages"))) {
      expect(arch).toContain(`packages/${name}`);
    }
  });
});

describe("environment configuration", () => {
  const required = [
    "SENTRY_DSN",
    "SENTRY_TRACES_SAMPLE_RATE",
    "SENTRY_ENVIRONMENT",
    "LLM_PROVIDER",
    "LLM_MODEL",
    "OPENAI_API_KEY",
    "GOOGLE_GENERATIVE_AI_API_KEY",
    "LLM_MAX_OUTPUT_TOKENS",
    "LLM_TIMEOUT_MS",
  ];

  it(".env.example documents every variable and holds no secret values", () => {
    const lines = read(".env.example").split("\n");
    const values = new Map<string, string>();
    for (const line of lines) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (match?.[1] !== undefined) values.set(match[1], match[2] ?? "");
    }
    for (const key of required) expect(values.has(key), key).toBe(true);
    for (const key of ["SENTRY_DSN", "OPENAI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"]) {
      expect(values.get(key), key).toBe("");
    }
  });

  it("ignores .env but tracks .env.example", () => {
    expect(() => git("check-ignore", "-q", ".env")).not.toThrow();
    expect(() => git("check-ignore", "-q", ".env.example")).toThrow();
    expect(git("ls-files", ".env")).toBe("");
  });
});

describe("secret hygiene", () => {
  it("has no Sentry DSN or API-key-shaped literals in tracked or new files", () => {
    const files = git("ls-files", "--cached", "--others", "--exclude-standard")
      .split("\n")
      .filter((f) => f !== "" && f !== "pnpm-lock.yaml" && f !== "tests/foundation.test.ts");
    const patterns = [
      /https:\/\/[0-9a-f]{16,}@[^\s/]*sentry\.io/i,
      /\bsk-[A-Za-z0-9_-]{20,}/,
      /\bAIza[0-9A-Za-z_-]{35}\b/,
    ];
    for (const file of files) {
      if (!existsSync(join(root, file))) continue;
      const text = read(file);
      for (const pattern of patterns) expect(pattern.test(text), `${file} ${pattern}`).toBe(false);
    }
  });
});
