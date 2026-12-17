import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { DSN_REQUIRED_MESSAGE, smokePreflightIssues } from "../scripts/smoke-preflight.js";

const enabled = { enabled: true, tracesSampleRate: 1, environment: "t", release: "t" } as const;
const disabled = { enabled: false, tracesSampleRate: 1, environment: "t", release: "t" } as const;
const llmOk = { ok: true } as const;
const llmMissing = { ok: false, issues: ["GOOGLE_GENERATIVE_AI_API_KEY is required"] } as const;

describe("smokePreflightIssues", () => {
  it("allows a live request only when both Sentry and provider credentials are present", () => {
    expect(smokePreflightIssues(enabled, llmOk)).toEqual([]);
  });

  it("blocks when only the provider credentials are present", () => {
    expect(smokePreflightIssues(disabled, llmOk)).toEqual([DSN_REQUIRED_MESSAGE]);
  });

  it("blocks when only the DSN is present", () => {
    expect(smokePreflightIssues(enabled, llmMissing)).toEqual([...llmMissing.issues]);
  });

  it("reports every missing item together", () => {
    expect(smokePreflightIssues(disabled, llmMissing)).toEqual([
      DSN_REQUIRED_MESSAGE,
      ...llmMissing.issues,
    ]);
  });
});

describe("pnpm smoke:agent entry point", () => {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const emptyDir = mkdtempSync(join(tmpdir(), "ca-smoke-"));
  afterAll(() => rmSync(emptyDir, { recursive: true, force: true }));

  function runScript(env: Record<string, string>) {
    return spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), join(root, "scripts", "smoke-agent.ts")],
      {
        cwd: emptyDir, // no .env here
        env: {
          PATH: process.env["PATH"] ?? "",
          SystemRoot: process.env["SystemRoot"] ?? "",
          ...env,
        },
        encoding: "utf8",
        timeout: 60_000,
      },
    );
  }

  it("exits with a configuration error and makes no request when nothing is configured", () => {
    const result = runScript({});
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("no model request was made");
    expect(result.stderr).toContain("SENTRY_DSN is required");
    expect(result.stderr).toContain("GOOGLE_GENERATIVE_AI_API_KEY is required");
    expect(result.stdout).not.toContain("Running smoke test");
  });

  it("exits before any request when the DSN is set but the provider key is missing", () => {
    const result = runScript({ SENTRY_DSN: `https://${"ab12".repeat(8)}@o0.ingest.sentry.io/1` });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("GOOGLE_GENERATIVE_AI_API_KEY is required");
    expect(result.stderr).not.toContain("SENTRY_DSN is required");
    expect(result.stdout).not.toContain("Running smoke test");
  });
});
