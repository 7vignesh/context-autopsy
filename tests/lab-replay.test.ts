import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { quotaError, scriptedModel } from "@context-autopsy/agent";
import { loadScenarioFile, runScenario, simulatedResponses } from "@context-autopsy/autopsy";
import { Db } from "@context-autopsy/storage";
import { initTelemetry } from "@context-autopsy/telemetry";
import { CONFIRM_FLAG, liveIssues, parseReplayArgs } from "../scripts/lab-replay-preflight.js";
import type { LiveChecks } from "../scripts/lab-replay-preflight.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCENARIO = "contradictory-audit-events";

describe("parseReplayArgs", () => {
  it("accepts a complete command and applies visible defaults", () => {
    const { args, errors } = parseReplayArgs(["--run", "r1", "--candidate", "mem-u02@1"]);
    expect(errors).toEqual([]);
    expect(args).toMatchObject({
      run: "r1",
      candidates: ["mem-u02@1"],
      intervention: "remove",
      repetitions: 3,
      repetitionsGiven: false,
      seed: "1",
      maxTotalRequests: undefined,
      confirmLive: false,
    });
  });

  it.each([
    ["no run", [], "--run"],
    ["an unknown flag", ["--run", "r", "--force"], "unknown option"],
    ["a flag with no value", ["--run"], "needs a value"],
    ["zero repetitions", ["--run", "r", "--repetitions", "0"], "--repetitions"],
    ["too many repetitions", ["--run", "r", "--repetitions", "51"], "--repetitions"],
    ["a fractional ceiling", ["--run", "r", "--max-total-requests", "1.5"], "--max-total-requests"],
    ["a zero ceiling", ["--run", "r", "--max-total-requests", "0"], "--max-total-requests"],
    ["a malformed candidate", ["--run", "r", "--candidate", "no-revision"], "revision ID"],
    [
      "a repeated candidate",
      ["--run", "r", "--candidate", "a@1", "--candidate", "a@1"],
      "different",
    ],
    [
      "replace without a file",
      ["--run", "r", "--intervention", "replace", "--candidate", "a@1"],
      "--replacement-file",
    ],
    ["add without a file or ID", ["--run", "r", "--intervention", "add"], "--add-file"],
    ["an unknown intervention", ["--run", "r", "--intervention", "delete"], "--intervention"],
    [
      "a candidate with add",
      [
        "--run",
        "r",
        "--intervention",
        "add",
        "--add-file",
        "f",
        "--item-id",
        "x",
        "--candidate",
        "a@1",
      ],
      "does not apply",
    ],
  ])("rejects %s", (_name, argv, text) => {
    const { errors } = parseReplayArgs(argv);
    expect(errors.join("\n")).toContain(text);
  });

  it("lists runs without needing a run ID", () => {
    expect(parseReplayArgs(["--list"]).errors).toEqual([]);
  });
});

describe("liveIssues", () => {
  const ok: LiveChecks = {
    args: parseReplayArgs([
      "--run",
      "r",
      "--candidate",
      "a@1",
      "--max-total-requests",
      "60",
      CONFIRM_FLAG,
    ]).args,
    sentryEnabled: true,
    llmIssues: [],
    provider: "google",
    configured: { provider: "google", model: "m" },
    source: { provider: "google", model: "m", mode: "live" },
    differences: [],
  };
  it("allows a live run only when everything is explicit, configured and comparable", () => {
    expect(liveIssues(ok)).toEqual([]);
  });
  it.each([
    ["no confirmation", { args: { ...ok.args, confirmLive: false } }, CONFIRM_FLAG],
    ["no ceiling", { args: { ...ok.args, maxTotalRequests: undefined } }, "--max-total-requests"],
    ["no candidate", { args: { ...ok.args, candidates: [] } }, "--candidate"],
    ["no Sentry", { sentryEnabled: false }, "SENTRY_DSN"],
    [
      "bad credentials",
      { llmIssues: ["GOOGLE_GENERATIVE_AI_API_KEY is required"] },
      "GOOGLE_GENERATIVE_AI_API_KEY",
    ],
    ["another provider", { provider: "openai" }, "no provider fallback"],
    ["a simulated source", { source: { ...ok.source, mode: "simulated" } }, "mixed evidence"],
    ["another model", { configured: { provider: "google", model: "other" } }, "not be comparable"],
    [
      "other differences",
      { differences: ["effective budgets differ from the source run"] },
      "budgets differ",
    ],
  ] as const)("blocks %s", (_n, patch, text) => {
    expect(liveIssues({ ...ok, ...patch } as LiveChecks).join("\n")).toContain(text);
  });
});

describe("pnpm lab:replay entry point (isolated databases, no network)", () => {
  const dir = mkdtempSync(join(tmpdir(), "ca-replay-test-"));
  const cwd = mkdtempSync(join(tmpdir(), "ca-replay-cwd-"));
  const livePath = join(dir, "live-source.db");
  const simulatedPath = join(dir, "simulated-source.db");
  const stalledPath = join(dir, "stalled-source.db");
  const scopedPath = join(dir, "scoped-source.db");
  const runIds: Record<string, string> = {};
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });

  beforeAll(async () => {
    const telemetry = initTelemetry({
      enabled: false,
      tracesSampleRate: 0,
      environment: "test",
      release: "t",
    });
    const loaded = loadScenarioFile(
      join(root, "benchmarks", "scenarios", `${SCENARIO}.json`),
      root,
    );
    const make = async (
      path: string,
      mode: "live" | "simulated",
      script: Parameters<typeof scriptedModel>[0],
      writeScope?: readonly string[],
    ) => {
      const db = Db.open({ path });
      const result = await runScenario({
        loaded,
        model: scriptedModel(script),
        provider: "google",
        modelName: "test-model",
        mode,
        telemetry,
        resultsDb: db,
        ...(writeScope !== undefined ? { writeScope } : {}),
      });
      db.close();
      return result.agent.runId;
    };
    runIds["live"] = await make(livePath, "live", simulatedResponses(SCENARIO, "bad"));
    runIds["simulated"] = await make(
      simulatedPath,
      "simulated",
      simulatedResponses(SCENARIO, "bad"),
    );
    runIds["stalled"] = await make(stalledPath, "live", [{ error: quotaError() }]);
    runIds["scoped"] = await make(scopedPath, "live", simulatedResponses(SCENARIO, "bad"), [
      "src/audit.ts",
    ]);
  }, 120_000);

  const FAKE_ENV = {
    SENTRY_DSN: `https://${"3a2b".repeat(8)}@127.0.0.1:9/1`,
    GOOGLE_GENERATIVE_AI_API_KEY: "AIzaSyFAKEKEYFORTESTINGONLY0123456789abc",
  };
  function replay(args: string[], env: Record<string, string> = {}) {
    return spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), join(root, "scripts", "lab-replay.ts"), ...args],
      {
        cwd,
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
  const sha = (file: string): string =>
    createHash("sha256").update(readFileSync(file)).digest("hex");
  const listing = (): string[] => readdirSync(dir).sort();

  it("defaults to a dry run that reads no credentials, changes nothing and shows the whole plan", () => {
    const beforeHash = sha(livePath);
    const beforeFiles = listing();
    const r = replay(
      [
        "--db",
        livePath,
        "--run",
        runIds["live"] as string,
        "--candidate",
        "mem-u02@1",
        "--candidate",
        "dec-u01@1",
        "--repetitions",
        "4",
        "--seed",
        "9",
        "--max-total-requests",
        "100",
      ],
      FAKE_ENV,
    );
    expect(r.status).toBe(0);
    const out = r.stdout;
    expect(out).toContain("LAB REPLAY: DRY RUN");
    expect(out).toMatch(/No model request, no network access, no Sentry event/);
    expect(out).toMatch(/verdict\s+FAIL/);
    expect(out).toMatch(/DIAGNOSTIC\s+no/);
    expect(out).toContain("comparable: yes");
    expect(out).toMatch(/evidence kind\s+LIVE/);
    expect(out).toMatch(/planned runs\s+12/);
    expect(out).toContain("baseline x4");
    expect(out).toContain("remove-1 x4");
    expect(out).toMatch(/model requests \d+ \(hard maximum 6\)/);
    expect(out).toMatch(/maximum total this plan can use\s+72/);
    expect(out).toMatch(/investigation-wide ceiling\s+100/);
    expect(out).toContain("Nothing is retried");
    expect(out).toContain("--confirm-live");
    // Nothing secret was printed, the source was not touched and no files appeared next to it.
    expect(out + r.stderr).not.toContain(FAKE_ENV.GOOGLE_GENERATIVE_AI_API_KEY);
    expect(out + r.stderr).not.toContain("3a2b3a2b");
    expect(sha(livePath)).toBe(beforeHash);
    expect(listing()).toEqual(beforeFiles);
  }, 90_000);

  it("refuses to replay a scoped source, with a clear reason, in a dry run and with --confirm-live", () => {
    const before = sha(scopedPath);
    const dry = replay([
      "--db",
      scopedPath,
      "--run",
      runIds["scoped"] as string,
      "--candidate",
      "mem-u02@1",
    ]);
    expect(dry.status).toBe(2);
    expect(dry.stderr).toContain("lab:replay failed");
    expect(dry.stderr).toContain("write scope");
    expect(dry.stderr).toContain("not implemented");
    expect(dry.stderr).toContain("will not be replayed as an unrestricted or comparable run");
    expect(dry.stdout).not.toContain("LAB REPLAY: DRY RUN");
    expect(sha(scopedPath)).toBe(before);

    const live = replay(
      [
        "--db",
        scopedPath,
        "--run",
        runIds["scoped"] as string,
        "--candidate",
        "mem-u02@1",
        "--max-total-requests",
        "60",
        CONFIRM_FLAG,
      ],
      { ...FAKE_ENV, LLM_PROVIDER: "google" },
    );
    expect(live.status).toBe(2);
    expect(live.stderr).toContain("write scope");
    expect(live.stderr).toContain("not implemented");
    expect(live.stdout).not.toContain("LIVE RUN");
    expect(live.stdout).not.toContain("Making live model requests");
    expect(sha(scopedPath)).toBe(before);

    const listed = replay(["--db", scopedPath, "--list"]);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain(runIds["scoped"] as string);
  }, 90_000);

  it("explains a diagnostic dry run of an inconclusive source", () => {
    const r = replay([
      "--db",
      stalledPath,
      "--run",
      runIds["stalled"] as string,
      "--candidate",
      "mem-u02@1",
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/verdict\s+INCONCLUSIVE/);
    expect(r.stdout).toMatch(/DIAGNOSTIC\s+yes: the source run is not a verified semantic failure/);
    expect(r.stdout).toMatch(/ceiling\s+none given/);
  }, 90_000);

  it("labels a simulated source as non-comparable with a live replay", () => {
    const r = replay([
      "--db",
      simulatedPath,
      "--run",
      runIds["simulated"] as string,
      "--candidate",
      "mem-u02@1",
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/comparable: NO/);
    expect(r.stdout).toMatch(/evidence kind\s+MIXED/);
  }, 90_000);

  it("proposes suspects from the ranking when none is named, in a dry run only", () => {
    const r = replay(["--db", livePath, "--run", runIds["live"] as string]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("candidates were proposed from the ranking");
    expect(r.stdout).toMatch(/remove-1\s+remove /);
  }, 90_000);

  it("lists the recorded runs from a copy", () => {
    const before = sha(livePath);
    const r = replay(["--db", livePath, "--list"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(runIds["live"] as string);
    expect(sha(livePath)).toBe(before);
  }, 90_000);

  it.each([
    ["no run", (): string[] => ["--db", livePath], "--run"],
    [
      "an unknown flag",
      (): string[] => ["--db", livePath, "--run", "x", "--force"],
      "unknown option",
    ],
    [
      "a missing database",
      (): string[] => ["--db", join(dir, "nope.db"), "--run", "x"],
      "does not exist",
    ],
    [
      "an unknown run",
      (): string[] => ["--db", livePath, "--run", "no-such-run"],
      "no recorded laboratory run",
    ],
    [
      "a candidate that was not delivered",
      (): string[] => [
        "--db",
        livePath,
        "--run",
        runIds["live"] as string,
        "--candidate",
        "other-9@1",
      ],
      "not part of the delivered context",
    ],
    [
      "an unaffordable plan",
      (): string[] => [
        "--db",
        livePath,
        "--run",
        runIds["live"] as string,
        "--candidate",
        "mem-u02@1",
        "--repetitions",
        "5",
        "--max-total-requests",
        "5",
      ],
      "cannot fund",
    ],
    [
      "a plan the ceiling cannot cover",
      (): string[] => [
        "--db",
        livePath,
        "--run",
        runIds["live"] as string,
        "--candidate",
        "mem-u02@1",
        "--repetitions",
        "5",
        "--max-total-requests",
        "20",
      ],
      "funds 3 of 10",
    ],
    [
      "a missing replacement file",
      (): string[] => [
        "--db",
        livePath,
        "--run",
        runIds["live"] as string,
        "--candidate",
        "mem-u02@1",
        "--intervention",
        "replace",
        "--replacement-file",
        join(dir, "none.txt"),
      ],
      "could not be read",
    ],
  ])(
    "rejects %s without running anything",
    (_n, argv, text) => {
      const before = sha(livePath);
      const r = replay(argv());
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("lab:replay failed");
      expect(r.stderr).toContain(text);
      expect(r.stdout).not.toContain("LIVE RUN");
      expect(sha(livePath)).toBe(before);
    },
    90_000,
  );

  it("reads a replacement file but never prints its content", () => {
    const file = join(dir, "fix.txt");
    writeFileSync(file, "SECRET-CORRECTION-TEXT audit names are dotted");
    const r = replay([
      "--db",
      livePath,
      "--run",
      runIds["live"] as string,
      "--candidate",
      "mem-u02@1",
      "--intervention",
      "replace",
      "--replacement-file",
      file,
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/replace .*with .* \(content sha256 [0-9a-f]{12}\)/);
    expect(r.stdout + r.stderr).not.toContain("SECRET-CORRECTION-TEXT");
  }, 90_000);

  describe("--confirm-live is refused before any request", () => {
    const base = (): string[] => [
      "--db",
      livePath,
      "--run",
      runIds["live"] as string,
      "--candidate",
      "mem-u02@1",
    ];

    it("without the ceiling, credentials or Sentry configuration", () => {
      const before = sha(livePath);
      const r = replay([...base(), CONFIRM_FLAG]);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("no model request was made");
      expect(r.stderr).toContain("--max-total-requests");
      expect(r.stderr).toContain("SENTRY_DSN");
      expect(r.stderr).toMatch(/GOOGLE_GENERATIVE_AI_API_KEY/);
      expect(r.stdout).not.toContain("Making live model requests");
      expect(sha(livePath)).toBe(before);
    }, 90_000);

    it("for a simulated source, even with credentials and a ceiling", () => {
      const r = replay(
        [
          "--db",
          simulatedPath,
          "--run",
          runIds["simulated"] as string,
          "--candidate",
          "mem-u02@1",
          "--max-total-requests",
          "60",
          CONFIRM_FLAG,
        ],
        { ...FAKE_ENV, LLM_PROVIDER: "google" },
      );
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("mixed evidence");
      expect(r.stdout).not.toContain("Making live model requests");
      expect(r.stderr + r.stdout).not.toContain(FAKE_ENV.GOOGLE_GENERATIVE_AI_API_KEY);
    }, 90_000);

    it("when the configured model is not the source model", () => {
      const r = replay([...base(), "--max-total-requests", "60", CONFIRM_FLAG], {
        ...FAKE_ENV,
        LLM_PROVIDER: "google",
        GEMINI_MODEL: "some-other-model",
        LLM_MODEL: "some-other-model",
      });
      expect(r.status).toBe(2);
      expect(r.stdout).not.toContain("Making live model requests");
    }, 90_000);

    it("for another provider", () => {
      const r = replay([...base(), "--max-total-requests", "60", CONFIRM_FLAG], {
        ...FAKE_ENV,
        LLM_PROVIDER: "openai",
      });
      expect(r.status).toBe(2);
      expect(r.stdout).not.toContain("Making live model requests");
    }, 90_000);
  });
});
