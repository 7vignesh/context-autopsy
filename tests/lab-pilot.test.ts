import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  CONFIRM_FLAG,
  parsePilotArgs,
  pilotPreflightIssues,
} from "../scripts/lab-pilot-preflight.js";
import type { PilotChecks } from "../scripts/lab-pilot-preflight.js";

const ok: PilotChecks = {
  args: {
    scenario: "stale-api-version",
    confirmLive: true,
    db: undefined,
    writeScope: [],
    problems: [],
  },
  scenarioIds: ["stale-api-version", "stale-pricing-convention"],
  sentryEnabled: true,
  llmIssues: [],
  provider: "google",
};

describe("pilotPreflightIssues", () => {
  it("allows a request only with a scenario, explicit confirmation, a DSN and valid Gemini credentials", () => {
    expect(pilotPreflightIssues(ok)).toEqual([]);
  });

  it.each([
    [
      "no scenario",
      {
        args: {
          scenario: undefined,
          confirmLive: true,
          db: undefined,
          writeScope: [],
          problems: [],
        },
      },
      "--scenario",
    ],
    [
      "an unknown scenario",
      {
        args: { scenario: "nope", confirmLive: true, db: undefined, writeScope: [], problems: [] },
      },
      "unknown scenario",
    ],
    [
      "no live confirmation",
      {
        args: {
          scenario: "stale-api-version",
          confirmLive: false,
          db: undefined,
          writeScope: [],
          problems: [],
        },
      },
      CONFIRM_FLAG,
    ],
    ["no Sentry DSN", { sentryEnabled: false }, "SENTRY_DSN"],
    [
      "missing Gemini credentials",
      { llmIssues: ["GOOGLE_GENERATIVE_AI_API_KEY is required when LLM_PROVIDER=google"] },
      "GOOGLE_GENERATIVE_AI_API_KEY",
    ],
    ["another provider", { provider: "openai" }, "no provider fallback"],
  ] as const)("blocks %s", (_label, patch, text) => {
    const issues = pilotPreflightIssues({ ...ok, ...patch } as PilotChecks);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join("\n")).toContain(text);
  });

  it("reports every missing item together", () => {
    const issues = pilotPreflightIssues({
      ...ok,
      args: {
        scenario: undefined,
        confirmLive: false,
        db: undefined,
        writeScope: [],
        problems: [],
      },
      sentryEnabled: false,
      llmIssues: ["key missing"],
    });
    expect(issues).toHaveLength(4);
  });

  it("parses arguments without guessing", () => {
    expect(parsePilotArgs(["--scenario", "a", CONFIRM_FLAG])).toEqual({
      scenario: "a",
      confirmLive: true,
      db: undefined,
      writeScope: [],
      problems: [],
    });
    expect(parsePilotArgs(["--scenario", "--confirm-live"])).toMatchObject({
      scenario: undefined,
      confirmLive: true,
    });
    expect(parsePilotArgs([])).toEqual({
      scenario: undefined,
      confirmLive: false,
      db: undefined,
      writeScope: [],
      problems: [],
    });
    expect(parsePilotArgs(["--scenario", "a", CONFIRM_FLAG, "--db", "isolated.db"])).toEqual({
      scenario: "a",
      confirmLive: true,
      db: "isolated.db",
      writeScope: [],
      problems: [],
    });
    expect(
      parsePilotArgs([
        "--scenario",
        "a",
        CONFIRM_FLAG,
        "--write-scope",
        "src/api.ts",
        "--write-scope",
        "src/other.ts",
      ]),
    ).toEqual({
      scenario: "a",
      confirmLive: true,
      db: undefined,
      writeScope: ["src/api.ts", "src/other.ts"],
      problems: [],
    });
    expect(parsePilotArgs(["--write-scope", "--confirm-live"]).problems).toContain(
      "--write-scope needs a value",
    );
  });

  it("refuses an unknown or incomplete option instead of guessing", () => {
    expect(parsePilotArgs(["--scenario", "a", "--db"]).problems).toContain("--db needs a value");
    expect(parsePilotArgs(["--db", "--confirm-live"]).problems).toContain("--db needs a value");
    expect(parsePilotArgs(["--scenario", "a", "--force"]).problems.join()).toContain(
      "unknown option",
    );
    expect(parsePilotArgs(["--scenario", "a", "--scenario", "b"]).problems.join()).toContain(
      "only once",
    );
    expect(
      pilotPreflightIssues({ ...ok, args: parsePilotArgs(["--scenario", "a", "--db"]) }),
    ).toContain("--db needs a value");
  });
});

describe("pnpm lab:pilot entry point", () => {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const emptyDir = mkdtempSync(join(tmpdir(), "ca-pilot-"));
  afterAll(() => rmSync(emptyDir, { recursive: true, force: true }));

  function runScript(args: string[], env: Record<string, string> = {}) {
    return spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), join(root, "scripts", "lab-pilot.ts"), ...args],
      {
        cwd: emptyDir, // no .env here
        env: {
          PATH: process.env["PATH"] ?? "",
          SystemRoot: process.env["SystemRoot"] ?? "",
          ...env,
        },
        encoding: "utf8",
        timeout: 90_000,
      },
    );
  }

  it("refuses to start without a scenario or confirmation, and makes no model request", () => {
    const result = runScript([]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("no model request was made");
    expect(result.stderr).toContain("--scenario");
    expect(result.stderr).toContain(CONFIRM_FLAG);
    expect(result.stdout).not.toContain("LIVE PILOT");
  });

  it("refuses when credentials and the DSN are missing, even with a valid scenario and confirmation", () => {
    const result = runScript(["--scenario", "stale-api-version", CONFIRM_FLAG]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("SENTRY_DSN is required");
    expect(result.stderr).toContain("GOOGLE_GENERATIVE_AI_API_KEY is required");
    expect(result.stdout).not.toContain("LIVE PILOT");
  });

  it("refuses an unknown scenario, and never falls back to another provider", () => {
    const unknown = runScript(["--scenario", "does-not-exist", CONFIRM_FLAG]);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("unknown scenario");
    const openai = runScript(["--scenario", "stale-api-version", CONFIRM_FLAG], {
      LLM_PROVIDER: "openai",
      OPENAI_API_KEY: "fake-key-for-tests",
      LLM_MODEL: "x",
    });
    expect(openai.status).toBe(2);
    expect(openai.stderr).toContain("no provider fallback");
    expect(openai.stdout).not.toContain("LIVE PILOT");
  });

  it("never creates an isolated --db file when the run is refused", () => {
    const missing = runScript([
      "--scenario",
      "stale-api-version",
      CONFIRM_FLAG,
      "--db",
      "isolated.db",
    ]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("SENTRY_DSN is required");
    expect(existsSync(join(emptyDir, "isolated.db"))).toBe(false);
    const malformed = runScript(["--scenario", "stale-api-version", CONFIRM_FLAG, "--db"]);
    expect(malformed.status).toBe(2);
    expect(malformed.stderr).toContain("--db needs a value");
    expect(malformed.stdout).not.toContain("LIVE PILOT");
  });
});
