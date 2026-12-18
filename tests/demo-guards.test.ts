import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("pnpm demo:guards entry point", () => {
  const dir = mkdtempSync(join(tmpdir(), "ca-guards-script-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const SECRETS = {
    SENTRY_DSN: `https://${"3a2b".repeat(8)}@127.0.0.1:9/1`,
    GOOGLE_GENERATIVE_AI_API_KEY: "AIzaSyFAKEKEYFORTESTINGONLY0123456789abc",
    OPENAI_API_KEY: `${"sk-"}${"FAKEKEY".repeat(5)}`,
  };
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), join(root, "scripts", "demo-guards.ts"), ...args],
      {
        cwd: dir,
        env: {
          PATH: process.env["PATH"] ?? "",
          SystemRoot: process.env["SystemRoot"] ?? "",
          ...SECRETS,
        },
        encoding: "utf8",
        timeout: 250_000,
      },
    );
  const db = join(dir, "g-demo.db");
  const exportFile = join(dir, "g-export.json");

  it("runs offline, ignores credentials and .env, labels output SIMULATED and writes only its own files", () => {
    writeFileSync(
      join(dir, ".env"),
      `SENTRY_DSN=${["https://", "deadbeef".repeat(4), "@o0.ingest.sentry.io/9"].join("")}\n` +
        "GOOGLE_GENERATIVE_AI_API_KEY=ENV-FILE-SECRET-VALUE\n",
    );
    const r = run(["--reps", "10", "--samples", "1", "--db", db, "--export", exportFile]);
    expect(r.status).toBe(0);
    const text = r.stdout + r.stderr;
    for (const secret of [...Object.values(SECRETS), "ENV-FILE-SECRET-VALUE", "deadbeefdeadbeef"])
      expect(text).not.toContain(secret);
    expect(r.stdout).toMatch(/SIMULATED/);
    expect(r.stdout).toMatch(/NoGuard/);
    expect(r.stdout).toMatch(/BasicGuard/);
    expect(r.stdout).toMatch(/EnhancedGuard/);
    expect(r.stdout).not.toMatch(/caused the failure|proves that/);
    expect(existsSync(db)).toBe(true);
    const exported = readFileSync(exportFile, "utf8");
    for (const secret of [...Object.values(SECRETS), "ENV-FILE-SECRET-VALUE"])
      expect(exported).not.toContain(secret);
    expect(
      readdirSync(dir).filter(
        (f) => !f.startsWith("g-demo.db") && f !== "g-export.json" && f !== ".env",
      ),
    ).toEqual([]);
  }, 280_000);

  it("reopens the stored guard records with --inspect", () => {
    const r = run(["--inspect", "--db", db]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/MISMATCH/);
  }, 60_000);

  it("refuses a database that is not named as a demo database and leaves it untouched", () => {
    const other = join(dir, "context.db");
    writeFileSync(other, "an experiment");
    const hash = (): string => createHash("sha256").update(readFileSync(other)).digest("hex");
    const before = hash();
    const r = run(["--db", other]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("-demo.db");
    expect(hash()).toBe(before);
  }, 60_000);

  it("rejects a bad seed, repetition count or sample count", () => {
    expect(run(["--seed", "abc"]).status).toBe(2);
    expect(run(["--reps", "1"]).status).toBe(2);
    expect(run(["--samples", "0"]).status).toBe(2);
  }, 60_000);
});
