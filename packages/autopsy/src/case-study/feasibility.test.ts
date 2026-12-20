import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RequestPacer, scriptedModel } from "@context-autopsy/agent";
import type { LlmConfig, ScriptedResponse } from "@context-autopsy/agent";
import { Db, SqliteLabStore } from "@context-autopsy/storage";
import {
  MAX_SCENARIO_MODEL_CALLS,
  effectiveBudgets,
  experimentalProtocolBudgets,
  runScenario,
  scenarioSchema,
} from "../lab/index.js";
import { scenarioById, cleanupDirs, tempParent } from "../lab/test-support.js";
import { REPO_ROOT } from "../lab/test-support.js";
import { enabledTelemetry } from "../replay/enabled-telemetry.js";
import {
  FEASIBILITY_BASE_TIMEOUT_MS,
  FEASIBILITY_CONFIG_FILE,
  FEASIBILITY_MAX_MODEL_REQUESTS,
  FEASIBILITY_MAX_OUTPUT_TOKENS,
  FEASIBILITY_MAX_TOOL_CALLS,
  FEASIBILITY_MAX_TOTAL_TOKENS,
  FEASIBILITY_PACING,
  FEASIBILITY_PACING_ALLOWANCE_MS,
  FEASIBILITY_RUN_BUDGETS,
  FEASIBILITY_RUN_TIMEOUT_MS,
  FeasibilityProtocolError,
  buildFosselFeasibility,
  loadFosselCaseStudy,
  loadFosselFeasibility,
  runFosselFeasibility,
} from "./index.js";
import type { FeasibilityRunContext } from "./index.js";
import { FEASIBILITY_PROTOCOL_ID, FEASIBILITY_PROTOCOL_VERSION } from "../lab/budgets.js";
import { fosselGoodResponses } from "./simulated.js";

afterEach(cleanupDirs);

function temporaryDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fakeLlmConfig(overrides: Partial<LlmConfig> = {}): LlmConfig {
  const config = {
    provider: "google",
    model: "gemini-3.1-flash-lite",
    maxOutputTokens: 2048,
    timeoutMs: 60_000,
    ...overrides,
  } as LlmConfig;
  Object.defineProperty(config, "apiKey", { value: "test-key-not-a-secret", enumerable: false });
  return config;
}

function listCalls(count: number): ScriptedResponse[] {
  return Array.from({ length: count }, () => ({
    toolCall: { name: "list_files", input: { path: "src" } },
    usage: { input: 20, output: 5 },
  }));
}

describe("P11C feasibility protocol configuration", () => {
  it("has a committed generated config and preserves the P11 scenario/task/fixture/verifier", () => {
    const built = buildFosselFeasibility(REPO_ROOT);
    const onDisk = readFileSync(join(REPO_ROOT, ...FEASIBILITY_CONFIG_FILE.split("/")), "utf8");
    expect(onDisk).toBe(built.configText);
    const { config, loaded } = loadFosselFeasibility(REPO_ROOT);
    const p11 = loadFosselCaseStudy(REPO_ROOT);
    expect(config.protocol).toEqual({
      id: FEASIBILITY_PROTOCOL_ID,
      version: FEASIBILITY_PROTOCOL_VERSION,
      kind: "single-baseline-feasibility-pilot",
      maxModelRequests: 12,
    });
    expect(config.scenarioHash).toBe(p11.config.scenarioHash);
    expect(config.controlScenarioHash).toBe(p11.config.controlScenarioHash);
    expect(config.fixtureHash).toBe(p11.config.fixtureHash);
    expect(config.taskSha256).toBe(p11.config.taskSha256);
    expect(config.verifier).toEqual(p11.config.verifier);
    expect(config.model).toEqual(p11.config.model);
    expect(config.budgets).toEqual({
      maxModelCalls: 12,
      maxToolCalls: 20,
      maxTotalTokens: 200_000,
      maxOutputTokens: 2048,
      baseTimeoutMs: 60_000,
      timeoutMs: 150_000,
    });
    expect(config.pacing).toEqual({
      maxRequestsPerMinute: 8,
      windowMs: 60_000,
      minIntervalMs: 7_500,
      allowanceMs: 90_000,
    });
    expect(config.protocol.maxModelRequests).toBe(FEASIBILITY_MAX_MODEL_REQUESTS);
    expect(config.budgets.maxModelCalls).toBe(FEASIBILITY_MAX_MODEL_REQUESTS);
    expect(config.budgets.maxToolCalls).toBe(FEASIBILITY_MAX_TOOL_CALLS);
    expect(config.budgets.maxTotalTokens).toBe(FEASIBILITY_MAX_TOTAL_TOKENS);
    expect(config.budgets.maxOutputTokens).toBe(FEASIBILITY_MAX_OUTPUT_TOKENS);
    expect(config.budgets.baseTimeoutMs).toBe(FEASIBILITY_BASE_TIMEOUT_MS);
    expect(config.budgets.timeoutMs).toBe(FEASIBILITY_RUN_TIMEOUT_MS);
    expect(config.budgets.timeoutMs).toBe(
      config.budgets.baseTimeoutMs + FEASIBILITY_PACING_ALLOWANCE_MS,
    );
    expect(config.pacing.allowanceMs).toBe(12 * 7_500);
    expect(config.expectedBaselineRevisionIds).toEqual([
      "conv-h04@1",
      "dec-h03@1",
      "doc-h02@1",
      "mem-h01@1",
      "mem-h05@1",
    ]);
    expect(config.sourcePolicy).toEqual({
      requiresConclusiveVerdict: true,
      neverCountedAsBaseline: true,
    });
    expect(loaded.loaded.scenario.budgets.maxModelCalls).toBe(6);
  });

  it("keeps the historical six-request ceiling and P11 configuration unchanged", () => {
    expect(MAX_SCENARIO_MODEL_CALLS).toBe(6);
    expect(
      effectiveBudgets(
        { ...scenarioById("stale-api-version").scenario.budgets },
        { maxModelCalls: 99 },
      ).maxModelCalls,
    ).toBe(6);
    const p11Scenario = loadFosselCaseStudy(REPO_ROOT).loaded.scenario;
    expect(
      scenarioSchema.safeParse({
        ...p11Scenario,
        budgets: { ...p11Scenario.budgets, maxModelCalls: 7 },
      }).success,
    ).toBe(false);
    const p11 = loadFosselCaseStudy(REPO_ROOT);
    expect(p11.config.runRequestCap).toBe(6);
    expect(p11.config.combinedRequestCap).toBe(96);
    expect(p11.config.schedule).toHaveLength(15);
  });

  it("validates experimental protocol budgets strictly and refuses unknown protocols/caps", () => {
    expect(
      experimentalProtocolBudgets({
        protocolId: FEASIBILITY_PROTOCOL_ID,
        protocolVersion: FEASIBILITY_PROTOCOL_VERSION,
        budgets: FEASIBILITY_RUN_BUDGETS,
      }),
    ).toEqual(FEASIBILITY_RUN_BUDGETS);
    expect(() =>
      experimentalProtocolBudgets({
        protocolId: "other" as never,
        protocolVersion: FEASIBILITY_PROTOCOL_VERSION,
        budgets: FEASIBILITY_RUN_BUDGETS,
      }),
    ).toThrow(/Unknown experimental budget protocol/);
    expect(() =>
      experimentalProtocolBudgets({
        protocolId: FEASIBILITY_PROTOCOL_ID,
        protocolVersion: "wrong" as never,
        budgets: FEASIBILITY_RUN_BUDGETS,
      }),
    ).toThrow(/Unknown experimental budget protocol/);
    for (const budgets of [
      { ...FEASIBILITY_RUN_BUDGETS, maxModelCalls: 13 },
      { ...FEASIBILITY_RUN_BUDGETS, maxToolCalls: 31 },
      { ...FEASIBILITY_RUN_BUDGETS, maxTotalTokens: 200_001 },
      { ...FEASIBILITY_RUN_BUDGETS, maxOutputTokens: 4097 },
      { ...FEASIBILITY_RUN_BUDGETS, timeoutMs: 300_001 },
    ])
      expect(() =>
        experimentalProtocolBudgets({
          protocolId: FEASIBILITY_PROTOCOL_ID,
          protocolVersion: FEASIBILITY_PROTOCOL_VERSION,
          budgets,
        }),
      ).toThrow(/exceeds the protocol maximum/);
  });

  it("refuses config drift", () => {
    const root = temporaryDir("ca-feasibility-drift-");
    try {
      copyPaths(root, [
        "experiments/fossel-hook-input",
        "experiments/fossel-feasibility",
        "benchmarks/fixtures/fossel-hook-input",
      ]);
      const configPath = join(root, ...FEASIBILITY_CONFIG_FILE.split("/"));
      const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      writeFileSync(configPath, JSON.stringify({ ...config, experimentId: "drifted" }), "utf8");
      expect(() => loadFosselFeasibility(root)).toThrow(FeasibilityProtocolError);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function copyPaths(root: string, paths: readonly string[]): void {
  for (const rel of paths) {
    const source = join(REPO_ROOT, ...rel.split("/"));
    const target = join(root, ...rel.split("/"));
    cpSync(source, target, { recursive: true });
  }
}

describe("experimental run budget override", () => {
  it("allows 12 requests only with the exact protocol and keeps the six-request default for historical runs", async () => {
    const loaded = scenarioById("stale-api-version");
    const db = Db.open({ path: ":memory:" });
    try {
      const model = scriptedModel(listCalls(8));
      const result = await runScenario({
        loaded,
        model,
        provider: "simulated.provider",
        modelName: "simulated-model",
        mode: "simulated",
        telemetry: enabledTelemetry,
        resultsDb: db,
        tempParent: await tempParent(),
      });
      expect(result.agent.modelCalls).toBe(6);
      expect(result.effectiveBudgets.maxModelCalls).toBe(6);
      expect(model.doGenerateCalls).toHaveLength(6);
    } finally {
      db.close();
    }
  });

  it("runs up to 12 requests with the feasibility protocol and rejects 13th", async () => {
    const loaded = scenarioById("stale-api-version");
    const protocol = {
      protocolId: FEASIBILITY_PROTOCOL_ID,
      protocolVersion: FEASIBILITY_PROTOCOL_VERSION,
      budgets: FEASIBILITY_RUN_BUDGETS,
    } as const;
    const db = Db.open({ path: ":memory:" });
    try {
      const model = scriptedModel(listCalls(13));
      const result = await runScenario({
        loaded,
        model,
        provider: "simulated.provider",
        modelName: "simulated-model",
        mode: "simulated",
        telemetry: enabledTelemetry,
        resultsDb: db,
        experimentalProtocolBudget: protocol,
        tempParent: await tempParent(),
      });
      expect(result.agent.modelCalls).toBe(12);
      expect(model.doGenerateCalls).toHaveLength(12);
      expect(result.agent.outcomeClass).toBe("incomplete_run");
      expect(result.verdict.result).toBe("INCONCLUSIVE");
      expect(result.effectiveBudgets).toEqual(FEASIBILITY_RUN_BUDGETS);
      expect(result.stored?.budgets).toEqual(FEASIBILITY_RUN_BUDGETS);
    } finally {
      db.close();
    }
  });

  it("does not combine the experimental override with budgetCaps and rejects unknown protocols", async () => {
    const loaded = scenarioById("stale-api-version");
    const db = Db.open({ path: ":memory:" });
    try {
      const model = scriptedModel(listCalls(2));
      await expect(
        runScenario({
          loaded,
          model,
          provider: "simulated.provider",
          modelName: "simulated-model",
          mode: "simulated",
          telemetry: enabledTelemetry,
          resultsDb: db,
          budgetCaps: { maxModelCalls: 2 },
          experimentalProtocolBudget: {
            protocolId: FEASIBILITY_PROTOCOL_ID,
            protocolVersion: FEASIBILITY_PROTOCOL_VERSION,
            budgets: FEASIBILITY_RUN_BUDGETS,
          },
        }),
      ).rejects.toThrow(/cannot be combined/);
      await expect(
        runScenario({
          loaded,
          model,
          provider: "simulated.provider",
          modelName: "simulated-model",
          mode: "simulated",
          telemetry: enabledTelemetry,
          resultsDb: db,
          experimentalProtocolBudget: {
            protocolId: FEASIBILITY_PROTOCOL_ID,
            protocolVersion: "unknown" as never,
            budgets: FEASIBILITY_RUN_BUDGETS,
          },
        }),
      ).rejects.toThrow(/Unknown experimental budget protocol/);
    } finally {
      db.close();
    }
  });
});

describe("lab:feasibility dry run and preflight", () => {
  it("runs dry by default without credentials, database or model requests", async () => {
    const dir = temporaryDir("ca-feasibility-dry-");
    try {
      const out: string[] = [];
      const err: string[] = [];
      const dbPath = join(dir, "pilot.db");
      const code = await runFosselFeasibility(["--db", dbPath], {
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
      expect(text).toContain("P11C FOSSEL FEASIBILITY PILOT: DRY RUN");
      expect(text).toContain("p11-feasibility / p11-feasibility-v1");
      expect(text).toContain("model requests   12 maximum");
      expect(text).toContain("base 60000 ms + pacing allowance 90000 ms = 150000 ms");
      expect(text).toContain("minimum spacing 7500 ms");
      expect(text).toContain("pnpm lab:feasibility --db");
      expect(text).toContain("--confirm-live");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses live without a new isolated DB, tracing or compatible environment caps", async () => {
    const dir = temporaryDir("ca-feasibility-preflight-");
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
        createModel: () => {
          throw new Error("no model may be created");
        },
      };
      expect(await runFosselFeasibility(["--confirm-live"], base)).toBe(2);
      expect(err.join("\n")).toContain("--db <new isolated file> is required");

      const defaultDb = join(REPO_ROOT, ".context-autopsy", "context.db");
      const defaultErr: string[] = [];
      expect(
        await runFosselFeasibility(["--confirm-live", "--db", defaultDb], {
          ...base,
          out: () => {},
          err: (line) => defaultErr.push(line),
          loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
        }),
      ).toBe(2);
      expect(defaultErr.join("\n")).toContain("isolated experiment database");

      const existingErr: string[] = [];
      expect(
        await runFosselFeasibility(["--confirm-live", "--db", existing], {
          ...base,
          out: () => {},
          err: (line) => existingErr.push(line),
          loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
        }),
      ).toBe(2);
      expect(existingErr.join("\n")).toContain("must be a new file");

      const capErr: string[] = [];
      const newDb = join(dir, "new.db");
      expect(
        await runFosselFeasibility(["--confirm-live", "--db", newDb], {
          ...base,
          env: { LLM_PROVIDER: "openai" },
          out: () => {},
          err: (line) => capErr.push(line),
          telemetry: enabledTelemetry,
          loadLlmConfig: () => ({
            config: fakeLlmConfig({
              model: "other-model",
              maxOutputTokens: 1024,
              timeoutMs: 30_000,
            }),
            issues: [],
          }),
        }),
      ).toBe(2);
      const capText = capErr.join("\n");
      expect(capText).toContain("LLM_MAX_OUTPUT_TOKENS (1024) is below the protocol budget 2048");
      expect(capText).toContain("LLM_TIMEOUT_MS (30000) is below the protocol base timeout 60000");
      expect(capText).toContain("configured model must be gemini-3.1-flash-lite");
      expect(capText).toContain("LLM_PROVIDER must be google");
      expect(existsSync(newDb)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function liveContext(
  overrides: Omit<Partial<FeasibilityRunContext>, "out" | "err"> & { out: string[]; err: string[] },
): FeasibilityRunContext {
  const { out, err, ...rest } = overrides;
  const base: FeasibilityRunContext = {
    root: REPO_ROOT,
    env: { LLM_PROVIDER: "google", LLM_MODEL: "gemini-3.1-flash-lite" },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    telemetry: enabledTelemetry,
  };
  return {
    ...base,
    ...rest,
  };
}

describe("lab:feasibility live orchestration with fakes (no network or credentials)", () => {
  it("runs a conclusive PASS, audits pacing, checks provenance and records the 12-request protocol budgets", async () => {
    const dir = temporaryDir("ca-feasibility-pass-");
    try {
      const parent = await tempParent();
      const out: string[] = [];
      const err: string[] = [];
      let clock = 0;
      const model = scriptedModel(fosselGoodResponses());
      const code = await runFosselFeasibility(
        ["--confirm-live", "--db", join(dir, "pilot.db")],
        liveContext({
          out,
          err,
          loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
          createModel: () => model,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
          tempParent: parent,
        }),
      );
      expect(err).toEqual([]);
      expect(code).toBe(0);
      const text = out.join("\n");
      expect(text).toContain("P11C FOSSEL FEASIBILITY PILOT: LIVE RUN REQUESTED");
      expect(text).toContain("Verdict:            PASS");
      expect(text).toContain("requests used 3 of the protocol maximum 12");
      expect(text).toContain("minimum spacing 7500 ms (required 7500 ms); compliant: yes");
      expect(text).toContain("ELIGIBLE as a future investigation source");
      expect(text).toContain(
        "delivered items conv-h04@1, dec-h03@1, doc-h02@1, mem-h01@1, mem-h05@1",
      );
      expect(text).toContain(
        "payload hash db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077",
      );
      expect(text).toContain("trace ID:");
      expect(text).toContain("Sentry dashboard: PENDING");
      expect(existsSync(join(dir, "pilot.db"))).toBe(true);
      const db = Db.open({ path: join(dir, "pilot.db") });
      try {
        const executions = new SqliteLabStore(db).listExecutions();
        expect(executions).toHaveLength(1);
        expect(executions[0]).toMatchObject({
          scenarioId: "fossel-hook-input",
          scenarioHash: "8868e62eda028d3666c272d83a46bb25adb917bc8347bac7aed1f0ac4af38f79",
          fixtureHash: "e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5",
          mode: "live",
          outcomeClass: "verified_pass",
        });
        expect(executions[0]?.budgets).toEqual(FEASIBILITY_RUN_BUDGETS);
        expect(executions[0]?.verdict.result).toBe("PASS");
        expect((executions[0]?.verdict.checks as unknown[]).length).toBeGreaterThan(0);
        expect(executions[0]?.pacingWaitMs).toBe(15_000);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("treats a conclusive FAIL as an eligible feasibility outcome", async () => {
    const dir = temporaryDir("ca-feasibility-fail-");
    try {
      const parent = await tempParent();
      const out: string[] = [];
      const err: string[] = [];
      const code = await runFosselFeasibility(
        ["--confirm-live", "--db", join(dir, "pilot.db")],
        liveContext({
          out,
          err,
          loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
          createModel: () =>
            scriptedModel([{ text: "No changes made.", usage: { input: 40, output: 5 } }]),
          tempParent: parent,
        }),
      );
      expect(err).toEqual([]);
      expect(code).toBe(0);
      const text = out.join("\n");
      expect(text).toContain("Verdict:            FAIL");
      expect(text).toContain("ELIGIBLE as a future investigation source");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops at the 12-request ceiling and marks the run ineligible", async () => {
    const dir = temporaryDir("ca-feasibility-ceiling-");
    try {
      const parent = await tempParent();
      const out: string[] = [];
      const err: string[] = [];
      let clock = 0;
      const model = scriptedModel(listCalls(13));
      const code = await runFosselFeasibility(
        ["--confirm-live", "--db", join(dir, "pilot.db")],
        liveContext({
          out,
          err,
          loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
          createModel: () => model,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
          tempParent: parent,
        }),
      );
      expect(err).toEqual([]);
      expect(code).toBe(1);
      expect(model.doGenerateCalls).toHaveLength(12);
      const text = out.join("\n");
      expect(text).toContain("Model calls:        12 (cap 12)");
      expect(text).toContain("Verdict:            INCONCLUSIVE");
      expect(text).toContain("requests used 12 of the protocol maximum 12");
      expect(text).toContain("NOT eligible as an investigation source");
      expect(text).toContain("minimum spacing 7500 ms (required 7500 ms); compliant: yes");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports cancellation without retry and marks the run ineligible", async () => {
    const dir = temporaryDir("ca-feasibility-cancel-");
    try {
      const parent = await tempParent();
      const out: string[] = [];
      const err: string[] = [];
      const controller = new AbortController();
      const responses: ScriptedResponse[] = [
        {
          toolCall: { name: "list_files", input: { path: "src" } },
          usage: { input: 20, output: 5 },
          beforeReturn: () => controller.abort(new Error("operator cancel")),
        },
        { text: "should not be reached", usage: { input: 20, output: 5 } },
      ];
      const model = scriptedModel(responses);
      const code = await runFosselFeasibility(
        ["--confirm-live", "--db", join(dir, "pilot.db")],
        liveContext({
          out,
          err,
          loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
          createModel: () => model,
          signal: controller.signal,
          tempParent: parent,
        }),
      );
      expect(err).toEqual([]);
      expect(code).toBe(1);
      expect(model.doGenerateCalls.length).toBeLessThanOrEqual(1);
      const text = out.join("\n");
      expect(text).toContain("INCONCLUSIVE");
      expect(text).toContain("NOT eligible as an investigation source");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("verifies pacing via the shared pacer at the 12-request ceiling", async () => {
    let clock = 0;
    const pacer = new RequestPacer({
      maxRequestsPerMinute: FEASIBILITY_PACING.maxRequestsPerMinute,
      windowMs: FEASIBILITY_PACING.windowMs,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    for (let i = 0; i < 12; i += 1) await pacer.acquire();
    expect(pacer.starts[0]).toBe(0);
    expect(pacer.starts[11]).toBe(82_500);
    expect(pacer.starts).toHaveLength(12);
  });
});
