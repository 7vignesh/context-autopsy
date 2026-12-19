import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("pnpm demo:write-scope entry point", () => {
  const dir = mkdtempSync(join(tmpdir(), "ca-write-scope-script-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const SECRETS = {
    SENTRY_DSN: `https://${"3a2b".repeat(8)}@127.0.0.1:9/1`,
    GOOGLE_GENERATIVE_AI_API_KEY: "AIzaSyFAKEKEYFORTESTINGONLY0123456789abc",
    OPENAI_API_KEY: `${"sk-"}${"FAKEKEY".repeat(5)}`,
  };

  it("runs offline, ignores credentials and .env, labels output SIMULATED / OFFLINE and writes no files", () => {
    writeFileSync(
      join(dir, ".env"),
      `SENTRY_DSN=${["https://", "deadbeef".repeat(4), "@o0.ingest.sentry.io/9"].join("")}\n` +
        "GOOGLE_GENERATIVE_AI_API_KEY=ENV-FILE-SECRET-VALUE\n",
    );
    const result = spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), join(root, "scripts", "demo-write-scope.ts")],
      {
        cwd: dir,
        env: {
          PATH: process.env["PATH"] ?? "",
          SystemRoot: process.env["SystemRoot"] ?? "",
          ...SECRETS,
        },
        encoding: "utf8",
        timeout: 120_000,
      },
    );
    expect(result.status, result.stderr).toBe(0);
    const text = result.stdout + result.stderr;
    for (const secret of [...Object.values(SECRETS), "ENV-FILE-SECRET-VALUE", "deadbeefdeadbeef"])
      expect(text).not.toContain(secret);
    expect(result.stdout).toContain("SIMULATED / OFFLINE");
    expect(result.stdout).toContain("stale-api-version");
    expect(result.stdout).toContain("Case 1: Default workspace-wide writes");
    expect(result.stdout).toContain("Files changed: src/api.ts, src/index.ts");
    expect(result.stdout).toContain("FAIL — 7 passed, 1 failed");
    expect(result.stdout).toContain("unrelated_change");
    expect(result.stdout).toContain("Case 2: Opt-in write scope");
    expect(result.stdout).toContain("apply_patch rejected (write_scope_denied)");
    expect(result.stdout).toContain("Files changed: src/api.ts");
    expect(result.stdout).toContain("PASS — 8 passed, 0 failed");
    expect(result.stdout).toContain("Case 3: Opt-in write scope");
    expect(result.stdout).toContain("apply_patch error (patch_no_match)");
    expect(result.stdout).toContain("Files changed: (none)");
    expect(result.stdout).toContain("FAIL — 2 passed, 1 failed");
    expect(result.stdout).toContain("not a transaction");
    expect(result.stdout).toContain("Offline telemetry");
    expect(result.stdout).toContain("Tool spans: 10; error status: 2 (apply_patch, apply_patch)");
    expect(result.stdout).toContain("Verification spans: 3 (FAIL 7/1; PASS 8/0; FAIL 2/1)");
    expect(result.stdout).toMatch(/not a model result/);
    expect(readdirSync(dir)).toEqual([".env"]);
  }, 150_000);
});
