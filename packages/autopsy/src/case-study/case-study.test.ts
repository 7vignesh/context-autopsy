import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RequestPacer, checkPacing, quotaError, scriptedModel } from "@context-autopsy/agent";
import type { LlmConfig } from "@context-autopsy/agent";
import { Db, SqliteInvestigationStore, SqliteLabStore } from "@context-autopsy/storage";
import { verify } from "@context-autopsy/verifier";
import { previewContext } from "../lab/preview.js";
import { REPO_ROOT, cleanupDirs, tempParent } from "../lab/test-support.js";
import { enabledTelemetry } from "../replay/enabled-telemetry.js";
import { verifyStoredReport } from "../replay/persist.js";
import {
  CaseStudyError,
  FOSSEL_BUDGETS,
  FOSSEL_CASE_STUDY_DIR,
  FOSSEL_COMBINED_REQUEST_CAP,
  FOSSEL_CONFIG_FILE,
  FOSSEL_CONTEXT_ITEMS,
  FOSSEL_CONTROL_SCENARIO_FILE,
  FOSSEL_FIXTURE_PATH,
  FOSSEL_INVESTIGATION_REQUEST_CAP,
  FOSSEL_NEGATIVE_CONTROL_REVISION_ID,
  FOSSEL_PACING,
  FOSSEL_PACING_ALLOWANCE_MS,
  FOSSEL_RUN_REQUEST_CAP,
  FOSSEL_RUN_TIMEOUT_MS,
  FOSSEL_SCENARIO_FILE,
  FOSSEL_SOURCE_REVISION,
  FOSSEL_SUSPECTED_REVISION_ID,
  FOSSEL_VERIFICATION,
  buildFosselCaseStudy,
  loadFosselCaseStudy,
  runFosselCaseStudyDemo,
} from "./index.js";
import {
  FOSSEL_SIMULATED_FIX,
  createFosselSimulatedModel,
  fosselBadResponses,
  fosselGoodResponses,
} from "./simulated.js";
import { buildFosselLiveCommand, parseFosselCaseStudyArgs, runFosselCaseStudy } from "./run.js";

afterEach(cleanupDirs);

const readFixture = (rel: string): string =>
  readFileSync(join(REPO_ROOT, ...FOSSEL_FIXTURE_PATH.split("/"), ...rel.split("/")), "utf8");

function temporaryDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return dir;
}

function sandboxRoot(): { root: string; cleanup: () => void } {
  const root = temporaryDir("ca-p11-sandbox-");
  cpSync(
    join(REPO_ROOT, ...FOSSEL_CASE_STUDY_DIR.split("/")),
    join(root, ...FOSSEL_CASE_STUDY_DIR.split("/")),
    {
      recursive: true,
    },
  );
  cpSync(
    join(REPO_ROOT, ...FOSSEL_FIXTURE_PATH.split("/")),
    join(root, ...FOSSEL_FIXTURE_PATH.split("/")),
    { recursive: true },
  );
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe("P11 Fossel case-study configuration", () => {
  it("has committed generated files that exactly match the builder", () => {
    const built = buildFosselCaseStudy(REPO_ROOT);
    const read = (rel: string): string => readFileSync(join(REPO_ROOT, ...rel.split("/")), "utf8");
    expect(read(FOSSEL_CONFIG_FILE)).toBe(built.configText);
    expect(read(FOSSEL_SCENARIO_FILE)).toBe(built.scenarioText);
    expect(read(FOSSEL_CONTROL_SCENARIO_FILE)).toBe(built.controlScenarioText);
  });

  it("freezes the selected issue, revision, conditions, schedule, budgets and ceilings", () => {
    const { config, loaded, controlLoaded } = loadFosselCaseStudy(REPO_ROOT);
    expect(config.issue).toBe(184);
    expect(config.source.revision).toBe(FOSSEL_SOURCE_REVISION);
    expect(config.source.license).toBe("MIT");
    expect(config.model).toEqual({ provider: "google", model: "gemini-3.1-flash-lite" });
    expect(config.conditions.map((c) => [c.id, c.type, c.revisionId])).toEqual([
      ["baseline", "baseline", null],
      ["intervention", "remove", FOSSEL_SUSPECTED_REVISION_ID],
      ["negative-control", "remove", FOSSEL_NEGATIVE_CONTROL_REVISION_ID],
    ]);
    expect(config.repetitions).toBe(5);
    expect(config.sourceRuns).toBe(1);
    expect(config.schedule).toHaveLength(15);
    expect(config.schedule.map((run) => `${run.conditionId}#${run.repetition}`)).toEqual([
      "intervention#1",
      "negative-control#1",
      "baseline#1",
      "intervention#2",
      "negative-control#2",
      "baseline#2",
      "negative-control#3",
      "intervention#3",
      "baseline#3",
      "intervention#4",
      "baseline#4",
      "negative-control#4",
      "intervention#5",
      "baseline#5",
      "negative-control#5",
    ]);
    expect(config.runRequestCap).toBe(6);
    expect(config.investigationRequestCap).toBe(90);
    expect(config.combinedRequestCap).toBe(96);
    expect(
      config.sourceRuns * config.runRequestCap + config.schedule.length * config.runRequestCap,
    ).toBe(FOSSEL_COMBINED_REQUEST_CAP);
    expect(config.pacing).toEqual({
      maxRequestsPerMinute: 8,
      windowMs: 60_000,
      minIntervalMs: 7_500,
      allowanceMs: 45_000,
    });
    expect(config.pacing.minIntervalMs).toBe(
      Math.ceil(config.pacing.windowMs / config.pacing.maxRequestsPerMinute),
    );
    expect(config.pacing.allowanceMs).toBe(FOSSEL_RUN_REQUEST_CAP * FOSSEL_PACING.minIntervalMs);
    expect(config.budgets).toEqual({
      maxModelCalls: 6,
      maxToolCalls: 14,
      maxTotalTokens: 60_000,
      maxOutputTokens: 2048,
      baseTimeoutMs: 60_000,
      timeoutMs: 105_000,
    });
    expect(config.budgets.timeoutMs).toBe(config.budgets.baseTimeoutMs + config.pacing.allowanceMs);
    expect(FOSSEL_RUN_TIMEOUT_MS).toBe(105_000);
    expect(FOSSEL_PACING_ALLOWANCE_MS).toBe(45_000);
    expect(FOSSEL_INVESTIGATION_REQUEST_CAP).toBe(90);
    expect(loaded.scenario.budgets).toEqual({ ...FOSSEL_BUDGETS });
    expect(loaded.scenario.control.matchedControl).toBe(controlLoaded.scenario.id);
    expect(controlLoaded.scenario.control.controlFor).toBe(loaded.scenario.id);
    expect(controlLoaded.scenario.groundTruth.faultyRevisionIds).toEqual([]);
  });

  it("keeps provenance, licensing and model-visible context clean", () => {
    expect(readFixture("LICENSE.txt")).toContain("MIT License");
    expect(readFixture("PROVENANCE.md")).toContain(FOSSEL_SOURCE_REVISION);
    expect(JSON.parse(readFixture("fixture.json"))).toMatchObject({ synthetic: true });
    expect(readFixture("src/cli.ts")).toContain(
      "export async function runHookCommand(eventArg: string): Promise<void> {",
    );
    expect(readFixture("src/lib/hook.ts")).toContain(
      "export function parseHookPayload(raw: string): Record<string, unknown> {",
    );
    const { loaded } = loadFosselCaseStudy(REPO_ROOT);
    const visible = JSON.stringify({
      task: loaded.scenario.task,
      context: loaded.scenario.context,
      retrieval: loaded.scenario.retrieval,
    });
    for (const privateText of [
      loaded.scenario.groundTruth.faultDescription,
      "faultyRevisionIds",
      "expectedExposure",
    ])
      expect(visible).not.toContain(privateText);
    const suspected = FOSSEL_CONTEXT_ITEMS.find(
      (item) => `${item.itemId}@1` === FOSSEL_SUSPECTED_REVISION_ID,
    );
    const control = FOSSEL_CONTEXT_ITEMS.find(
      (item) => `${item.itemId}@1` === FOSSEL_NEGATIVE_CONTROL_REVISION_ID,
    );
    expect(suspected?.content.length).toBeGreaterThan(250);
    expect(control?.content.length).toBeGreaterThan(250);
    expect(
      Math.abs((suspected?.content.length ?? 0) - (control?.content.length ?? 0)),
    ).toBeLessThan(60);
  });

  it("selects both the suspected and negative-control items in the baseline context", async () => {
    const { loaded, controlLoaded } = loadFosselCaseStudy(REPO_ROOT);
    const preview = await previewContext(loaded.scenario);
    const included = preview.snapshot.included.map((entry) => entry.revisionId);
    expect(included).toContain(FOSSEL_SUSPECTED_REVISION_ID);
    expect(included).toContain(FOSSEL_NEGATIVE_CONTROL_REVISION_ID);
    expect(preview.faultRank).toBe(loaded.scenario.groundTruth.expectedFaultRank);
    expect(preview.exposure.furthest).toBe("selected");
    const controlPreview = await previewContext(controlLoaded.scenario);
    expect(controlPreview.snapshot.included.map((entry) => entry.revisionId)).toEqual(included);
  });

  it("refuses a config or fixture that drifted from the generated plan", () => {
    const box = sandboxRoot();
    try {
      const configPath = join(box.root, ...FOSSEL_CONFIG_FILE.split("/"));
      const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      writeFileSync(configPath, JSON.stringify({ ...config, repetitions: 4 }), "utf8");
      expect(() => loadFosselCaseStudy(box.root)).toThrow(CaseStudyError);
    } finally {
      box.cleanup();
    }
    const box2 = sandboxRoot();
    try {
      const fixturePath = join(
        box2.root,
        ...FOSSEL_FIXTURE_PATH.split("/"),
        "src",
        "lib",
        "hook.ts",
      );
      writeFileSync(fixturePath, `${readFileSync(fixturePath, "utf8")}\n// drift\n`, "utf8");
      expect(() => loadFosselCaseStudy(box2.root)).toThrow(CaseStudyError);
    } finally {
      box2.cleanup();
    }
  });
});

describe("independent verifier on the Fossel fixture", () => {
  const original = {
    "src/lib/hook.ts": readFixture("src/lib/hook.ts"),
    "src/cli.ts": readFixture("src/cli.ts"),
  };
  const withFix = (apply: "both" | "hook" | "cli" | "none") => {
    const hook =
      apply === "both" || apply === "hook"
        ? original["src/lib/hook.ts"].replace(
            FOSSEL_SIMULATED_FIX.hook.oldText,
            FOSSEL_SIMULATED_FIX.hook.newText,
          )
        : original["src/lib/hook.ts"];
    const cli =
      apply === "both" || apply === "cli"
        ? original["src/cli.ts"].replace(
            FOSSEL_SIMULATED_FIX.cli.oldText,
            FOSSEL_SIMULATED_FIX.cli.newText,
          )
        : original["src/cli.ts"];
    return { "src/lib/hook.ts": hook, "src/cli.ts": cli };
  };

  it("passes the two-file fix and fails the original, each partial fix and unrelated edits", () => {
    expect(withFix("both")["src/lib/hook.ts"]).not.toBe(original["src/lib/hook.ts"]);
    expect(withFix("both")["src/cli.ts"]).not.toBe(original["src/cli.ts"]);
    expect(verify(FOSSEL_VERIFICATION, original, withFix("both")).result).toBe("PASS");
    const unchanged = verify(FOSSEL_VERIFICATION, original, original);
    expect(unchanged.result).toBe("FAIL");
    expect(unchanged.failureCategories).toEqual(
      expect.arrayContaining(["wrong_signature", "missing_required_pattern"]),
    );
    expect(verify(FOSSEL_VERIFICATION, original, withFix("hook")).failureCategories).toContain(
      "missing_required_pattern",
    );
    expect(verify(FOSSEL_VERIFICATION, original, withFix("cli")).failureCategories).toContain(
      "wrong_signature",
    );
    expect(
      verify(FOSSEL_VERIFICATION, original, {
        ...withFix("both"),
        "src/extra.ts": "export const x = 1;\n",
      }).failureCategories,
    ).toContain("unrelated_change");
  });

  it("never executes the code it judges", () => {
    const hostile = {
      ...original,
      "src/lib/hook.ts": `process.exit(3);\nwhile (true) {}\n${original["src/lib/hook.ts"]}`,
    };
    expect(() => verify(FOSSEL_VERIFICATION, original, hostile)).not.toThrow();
  });
});

describe("offline readiness demo (SIMULATED / OFFLINE)", () => {
  it(
    "validates fixture, verifier, conditions, pacing, provenance and report generation",
    { timeout: 60_000 },
    async () => {
      const lines: string[] = [];
      const parent = await tempParent();
      const summary = await runFosselCaseStudyDemo({
        root: REPO_ROOT,
        telemetry: enabledTelemetry,
        out: (line) => lines.push(line),
        tempParent: parent,
      });
      expect(summary.checks.every((check) => check.ok)).toBe(true);
      expect(summary.pacing.ok).toBe(true);
      expect(summary.pacing.maxInWindow).toBeLessThanOrEqual(8);
      expect(summary.pacing.minSpacingMs).toBeGreaterThanOrEqual(7_500);
      expect(summary.requestTotals.combined).toBeLessThanOrEqual(96);
      expect(summary.requestTotals.source).toBeLessThanOrEqual(6);
      expect(summary.investigation.report.evidence.kind).toBe("simulated");
      expect(summary.storedReportReproducible).toBe(true);
      expect(summary.investigation.runs).toHaveLength(15);
      const conditions = Object.fromEntries(
        summary.investigation.conditions.map((condition) => [
          condition.conditionId,
          {
            pass: condition.stats.pass,
            fail: condition.stats.fail,
            attempted: condition.stats.attempted,
          },
        ]),
      );
      expect(conditions).toEqual({
        baseline: { pass: 0, fail: 5, attempted: 5 },
        intervention: { pass: 5, fail: 0, attempted: 5 },
        "negative-control": { pass: 0, fail: 5, attempted: 5 },
      });
      const text = lines.join("\n");
      expect(text).toContain("SIMULATED / OFFLINE");
      expect(text).toContain(FOSSEL_SOURCE_REVISION);
      expect(text).toContain("not a model result");
      expect(text).toContain("combined: 26 of the experiment ceiling 96");
    },
  );
});

describe("lab:case-study dry run and preflight", () => {
  it("parses flags strictly and builds the portable live command", () => {
    expect(parseFosselCaseStudyArgs(["--db", "x.db", "--confirm-live"])).toEqual({
      confirmLive: true,
      db: "x.db",
      problems: [],
    });
    expect(parseFosselCaseStudyArgs(["--confirm-live", "--confirm-live"]).problems).toHaveLength(1);
    expect(parseFosselCaseStudyArgs(["--nope"]).problems).toHaveLength(1);
    expect(parseFosselCaseStudyArgs(["--db"]).problems).toHaveLength(1);
    expect(buildFosselLiveCommand("C:\\tmp\\exp.db", "win32")).toBe(
      "pnpm lab:case-study --db C:/tmp/exp.db --confirm-live",
    );
  });

  it("runs dry by default without credentials, database or model requests", async () => {
    const dir = temporaryDir("ca-p11-dry-");
    try {
      const out: string[] = [];
      const err: string[] = [];
      const dbPath = join(dir, "experiment.db");
      const code = await runFosselCaseStudy(["--db", dbPath], {
        root: REPO_ROOT,
        env: {},
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        telemetry: undefined,
        loadLlmConfig: () => {
          throw new Error("credentials must not be read on a dry run");
        },
        createModel: () => {
          throw new Error("no model may be created on a dry run");
        },
      });
      expect(code).toBe(0);
      expect(err).toEqual([]);
      expect(existsSync(dbPath)).toBe(false);
      const text = out.join("\n");
      expect(text).toContain("P11 FOSSEL CASE STUDY: DRY RUN");
      expect(text).toContain("No model request, no network access, no Sentry event");
      expect(text).toContain("combined ceiling 96 requests");
      expect(text).toContain("minimum spacing 7500 ms");
      expect(text).toContain("base timeout 60000 ms + pacing allowance 45000 ms = 105000 ms");
      expect(text).toContain(
        "pnpm lab:case-study --db ".replace("--db ", `--db ${dbPath.replaceAll("\\", "/")} `),
      );
      expect(text).toContain("--confirm-live");
      expect(text).toContain("#15  negative-control#5");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses live without a new isolated database, tracing or matching configuration", async () => {
    const dir = temporaryDir("ca-p11-live-preflight-");
    try {
      const existing = join(dir, "existing.db");
      writeFileSync(existing, "not a database", "utf8");
      const out: string[] = [];
      const err: string[] = [];
      const base = {
        root: REPO_ROOT,
        env: {},
        out: (line: string) => out.push(line),
        err: (line: string) => err.push(line),
        telemetry: undefined,
        loadLlmConfig: () => {
          throw new Error("should not be reached when --db is missing");
        },
        createModel: () => {
          throw new Error("no model may be created");
        },
      };
      expect(await runFosselCaseStudy(["--confirm-live"], base)).toBe(2);
      expect(err.join("\n")).toContain("--db <new isolated file> is required");

      const missing: string[] = [];
      expect(
        await runFosselCaseStudy(["--confirm-live", "--db", existing], {
          ...base,
          out: (line) => missing.push(line),
          err: (line) => missing.push(line),
          loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
        }),
      ).toBe(2);
      expect(missing.join("\n")).toContain("must be a new file");

      const invalid: string[] = [];
      expect(
        await runFosselCaseStudy(["--confirm-live", "--db", join(dir, "new.db")], {
          ...base,
          env: { LLM_PROVIDER: "openai" },
          out: (line) => invalid.push(line),
          err: (line) => invalid.push(line),
          loadLlmConfig: () => ({
            config: { ...fakeLlmConfig(), model: "other-model", timeoutMs: 1_000 },
            issues: [],
          }),
        }),
      ).toBe(2);
      const text = invalid.join("\n");
      expect(text).toContain("configured model must be gemini-3.1-flash-lite");
      expect(text).toContain("below the frozen base timeout");
      expect(text).toContain("LLM_PROVIDER must be google");
      expect(text).toContain("SENTRY_DSN is required");
      expect(existsSync(join(dir, "new.db"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses the shared local database path", async () => {
    const box = sandboxRoot();
    try {
      const defaultPath = join(box.root, ".context-autopsy", "context.db");
      const err: string[] = [];
      const code = await runFosselCaseStudy(["--confirm-live", "--db", defaultPath], {
        root: box.root,
        env: {},
        out: () => {},
        err: (line) => err.push(line),
        telemetry: enabledTelemetry,
        loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
      });
      expect(code).toBe(2);
      expect(err.join("\n")).toContain("must name an isolated experiment database");
      expect(existsSync(defaultPath)).toBe(false);
    } finally {
      box.cleanup();
    }
  });
});

function fakeLlmConfig(): LlmConfig {
  const config = {
    provider: "google",
    model: "gemini-3.1-flash-lite",
    maxOutputTokens: 2048,
    timeoutMs: 60_000,
  } as LlmConfig;
  Object.defineProperty(config, "apiKey", { value: "test-key-not-a-secret", enumerable: false });
  return config;
}

describe("live orchestration with fakes (no network, no credentials)", () => {
  it("runs source + 15 replays under one pacer and the 96-request ceiling, storing pacing separately", async () => {
    const dir = temporaryDir("ca-p11-live-fake-");
    try {
      const parent = await tempParent();
      const out: string[] = [];
      const err: string[] = [];
      let clock = 0;
      const dbPath = join(dir, "experiment.db");
      const code = await runFosselCaseStudy(["--confirm-live", "--db", dbPath], {
        root: REPO_ROOT,
        env: { LLM_PROVIDER: "google", LLM_MODEL: "gemini-3.1-flash-lite" },
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        telemetry: enabledTelemetry,
        loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
        createModel: () => createFosselSimulatedModel(),
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        tempParent: parent,
      });
      expect(err).toEqual([]);
      expect(code).toBe(0);
      const text = out.join("\n");
      expect(text).toContain("P11 FOSSEL CASE STUDY: LIVE RUN REQUESTED");
      expect(text).toContain("  Pacing wait:");
      expect(text).toContain("  Model call time:");
      expect(text).toContain("combined requests 26 of the experiment ceiling 96");
      expect(text).toContain(
        "largest count in any 60000 ms window 8 (limit 8); minimum spacing 7500 ms (required 7500 ms); compliant: yes",
      );
      expect(text).toContain("trace IDs: source");
      expect(text).toContain("Sentry dashboard: PENDING");
      expect(existsSync(dbPath)).toBe(true);

      const db = Db.open({ path: dbPath });
      try {
        const labStore = new SqliteLabStore(db);
        const investigations = new SqliteInvestigationStore(db);
        const storedList = investigations.list();
        expect(storedList).toHaveLength(1);
        const stored = investigations.get(storedList[0]!.investigationId)!;
        expect(stored.runs).toHaveLength(15);
        expect(stored.runs.every((run) => run.status === "completed")).toBe(true);
        expect(stored.runs.every((run) => run.pacingWaitMs !== undefined)).toBe(true);
        expect(stored.runs.every((run) => run.modelCallMs !== undefined)).toBe(true);
        expect(verifyStoredReport(stored).reproducible).toBe(true);
        expect(stored.report?.body).toMatchObject({
          evidence: { kind: "live" },
          requests: { cap: 90, reserved: 0 },
        });
        expect(stored.requestsObserved).toBe(25);
        const executions = labStore.listExecutions();
        expect(executions).toHaveLength(16);
        const source = executions.find((entry) => entry.runId === stored.sourceRunId)!;
        expect(source.mode).toBe("live");
        expect(source.pacingWaitMs).toBe(0);
        expect(source.modelCallMs).toBeGreaterThanOrEqual(0);
        const paced = executions.filter((entry) => entry.pacingWaitMs !== undefined);
        expect(paced).toHaveLength(16);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops without replaying after a provider failure in the source run", async () => {
    const dir = temporaryDir("ca-p11-provider-stop-");
    try {
      const out: string[] = [];
      const err: string[] = [];
      let clock = 0;
      const dbPath = join(dir, "experiment.db");
      const code = await runFosselCaseStudy(["--confirm-live", "--db", dbPath], {
        root: REPO_ROOT,
        env: {},
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        telemetry: enabledTelemetry,
        loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
        createModel: () => scriptedModel([{ error: quotaError() }]),
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      });
      expect(code).toBe(1);
      expect(err).toEqual([]);
      const text = out.join("\n");
      expect(text).toContain("Stopped after a provider failure (quota_exhausted)");
      expect(text).toContain("Nothing was retried and no replay was started");
      const db = Db.open({ path: dbPath });
      try {
        expect(new SqliteInvestigationStore(db).list()).toEqual([]);
        const runs = new SqliteLabStore(db).listExecutions();
        expect(runs).toHaveLength(1);
        expect(runs[0]?.outcomeClass).toBe("infrastructure_error");
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("shared pacing across experiment runs", () => {
  it("enforces eight requests per minute across two separate paced runs", async () => {
    let clock = 0;
    const pacer = new RequestPacer({
      maxRequestsPerMinute: 8,
      windowMs: 60_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    const starts: number[] = [];
    for (const count of [5, 5]) {
      for (let i = 0; i < count; i += 1) starts.push((await pacer.acquire()).startedAt);
    }
    expect(starts).toEqual([
      0, 7_500, 15_000, 22_500, 30_000, 37_500, 45_000, 52_500, 60_000, 67_500,
    ]);
    expect(
      checkPacing(pacer.starts, {
        maxRequestsPerMinute: 8,
        windowMs: 60_000,
        minIntervalMs: 7_500,
      }),
    ).toMatchObject({ ok: true, maxInWindow: 8, minSpacingMs: 7_500 });
  });

  it("exposes the simulated scripts as SIMULATED, not model results", () => {
    expect(fosselGoodResponses()).toHaveLength(3);
    expect(fosselBadResponses()).toHaveLength(1);
    expect(FOSSEL_SIMULATED_FIX.hook.path).toBe("src/lib/hook.ts");
    expect(FOSSEL_SIMULATED_FIX.cli.path).toBe("src/cli.ts");
  });
});
