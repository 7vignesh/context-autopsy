import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { verifyResults } from "../packages/autopsy/src/bench/report.js";
import type { BenchResults } from "../packages/autopsy/src/bench/report.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("pnpm bench:offline entry point", () => {
  const dir = mkdtempSync(join(tmpdir(), "ca-bench-script-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const SECRETS = {
    SENTRY_DSN: `https://${"3a2b".repeat(8)}@127.0.0.1:9/1`,
    GOOGLE_GENERATIVE_AI_API_KEY: "AIzaSyFAKEKEYFORTESTINGONLY0123456789abc",
    OPENAI_API_KEY: `${"sk-"}${"FAKEKEY".repeat(5)}`,
  };
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), join(root, "scripts", "bench-offline.ts"), ...args],
      {
        cwd: dir,
        env: {
          PATH: process.env["PATH"] ?? "",
          SystemRoot: process.env["SystemRoot"] ?? "",
          ...SECRETS,
        },
        encoding: "utf8",
        timeout: 280_000,
      },
    );

  it("prints the complete plan, the execution count and the fingerprint on a dry run, and runs nothing", () => {
    const r = run(["--dry-run"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/EVERYTHING BELOW IS SIMULATED/);
    expect(r.stdout).toMatch(/Configuration fingerprint: [0-9a-f]{64}/);
    expect(r.stdout).toMatch(
      /PLANNED EXECUTIONS: evaluation 1440 \(exact\); evidence generation at most 780/,
    );
    expect(r.stdout).toMatch(/Evaluation seeds \(predeclared\): 1001 to 1030/);
    expect(r.stdout).toMatch(/Order fingerprint: [0-9a-f]{64}/);
    expect(r.stdout).toMatch(/Dry run: nothing was executed/);
    for (const secret of Object.values(SECRETS)) expect(r.stdout + r.stderr).not.toContain(secret);
    expect(readdirSync(dir)).toEqual([]);
  }, 120_000);

  it("rejects an unknown option and a missing directory", () => {
    expect(run(["--full"]).status).toBe(2);
    expect(run(["--out"]).status).toBe(2);
  }, 120_000);

  it("runs the smoke configuration offline, ignores credentials, and writes verifiable results", () => {
    const out = join(dir, "smoke");
    const r = run(["--smoke", "--out", out]);
    expect(r.status).toBe(0);
    const text = r.stdout + r.stderr;
    for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
    expect(r.stdout).toMatch(/Status: complete\. Executions: 48 of 48/);
    expect(r.stdout).toMatch(/0 leaks/);
    const results = JSON.parse(readFileSync(join(out, "results.json"), "utf8")) as BenchResults;
    expect(verifyResults(results)).toEqual([]);
    expect(results.label).toBe("SIMULATED");
    expect(existsSync(join(out, "summary.md"))).toBe(true);
    expect(JSON.stringify(results)).not.toContain(SECRETS.GOOGLE_GENERATIVE_AI_API_KEY);
    // A second run into the same directory is refused, so results are never overwritten.
    expect(run(["--smoke", "--out", out]).status).toBe(2);
  }, 290_000);
});
