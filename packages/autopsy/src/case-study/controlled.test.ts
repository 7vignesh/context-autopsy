import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scriptedModel } from "@context-autopsy/agent";
import type { LlmConfig } from "@context-autopsy/agent";
import { Db, SqliteInvestigationStore, SqliteLabStore } from "@context-autopsy/storage";
import {
  CONTROLLED_PROTOCOL_ID,
  CONTROLLED_PROTOCOL_VERSION,
  experimentalProtocolBudgets,
} from "../lab/budgets.js";
import { runScenario } from "../lab/runner.js";
import { REPO_ROOT, cleanupDirs, tempParent } from "../lab/test-support.js";
import { MAX_RUN_REQUESTS } from "../replay/plan.js";
import { planInvestigation } from "../replay/plan.js";
import { verifyStoredReport } from "../replay/persist.js";
import { enabledTelemetry } from "../replay/enabled-telemetry.js";
import {
  CONTROLLED_CONFIG_FILE,
  CONTROLLED_EXPERIMENT_ID,
  ControlledProtocolError,
  FEASIBILITY_RUN_BUDGETS,
  buildFosselControlled,
  controlledPolicy,
  loadFosselCaseStudy,
  loadFosselControlled,
  loadFosselFeasibility,
  runFosselControlled,
} from "./index.js";
import type { ControlledRunContext, ControlledSourceConfig } from "./index.js";
import { FOSSEL_CONDITIONS, FOSSEL_SEED, fosselConditionsSpec } from "./fossel.js";

afterEach(cleanupDirs);

function temporaryDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fileSha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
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

function sandboxRoot(): string {
  const root = temporaryDir("ca-controlled-sandbox-");
  for (const rel of [
    "experiments/fossel-hook-input",
    "experiments/fossel-feasibility",
    "experiments/fossel-controlled",
    "benchmarks/fixtures/fossel-hook-input",
  ]) {
    cpSync(join(REPO_ROOT, ...rel.split("/")), join(root, ...rel.split("/")), { recursive: true });
  }
  return root;
}

async function createFakeSource(root: string): Promise<ControlledSourceConfig> {
  const p11 = loadFosselCaseStudy(root);
  const sourcePath = join(root, ".context-autopsy", "p11-feasibility", "pilot.db");
  const db = Db.open({ path: sourcePath });
  let sourceRunId: string;
  let traceId: string;
  let snapshotId: string;
  let payloadHash: string;
  try {
    const result = await runScenario({
      loaded: p11.loaded,
      model: scriptedModel([{ text: "No changes.", usage: { input: 40, output: 5 } }]),
      provider: "google",
      modelName: "gemini-3.1-flash-lite",
      mode: "live",
      telemetry: enabledTelemetry,
      resultsDb: db,
      experimentalProtocolBudget: {
        protocolId: "p11-feasibility",
        protocolVersion: "p11-feasibility-v1",
        budgets: FEASIBILITY_RUN_BUDGETS,
      },
      tempParent: await tempParent(),
    });
    sourceRunId = result.agent.runId;
    traceId = result.agent.traceId ?? "";
    const snapshot = db.get(
      "SELECT snapshot_id, payload_hash FROM assembly_snapshots WHERE run_id = ?",
      [sourceRunId],
    );
    snapshotId = String(snapshot?.["snapshot_id"] ?? "");
    payloadHash = String(snapshot?.["payload_hash"] ?? "");
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(result.verdict.result).toBe("FAIL");
  } finally {
    db.close();
  }
  return {
    database: sourcePath,
    databaseSha256: fileSha256(sourcePath),
    runId: sourceRunId,
    traceId,
    snapshotId,
    payloadHash,
    verdict: "FAIL",
    protocol: "p11-feasibility-v1",
  };
}

function liveContext(
  root: string,
  overrides: Omit<Partial<ControlledRunContext>, "out" | "err"> & {
    out: string[];
    err: string[];
  },
): ControlledRunContext {
  const { out, err, ...rest } = overrides;
  return {
    root,
    env: { LLM_PROVIDER: "google", LLM_MODEL: "gemini-3.1-flash-lite" },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    telemetry: enabledTelemetry,
    ...rest,
  };
}

describe("P11D controlled investigation protocol", () => {
  it("matches the builder, preserves the P11 schedule/conditions/budgets and pins the pilot source", () => {
    const built = buildFosselControlled(REPO_ROOT);
    expect(readFileSync(join(REPO_ROOT, ...CONTROLLED_CONFIG_FILE.split("/")), "utf8")).toBe(
      built.configText,
    );
    const { config } = loadFosselControlled(REPO_ROOT);
    const p11 = loadFosselCaseStudy(REPO_ROOT);
    const feasibility = loadFosselFeasibility(REPO_ROOT).config;
    expect(config.experimentId).toBe(CONTROLLED_EXPERIMENT_ID);
    expect(config.protocol).toEqual({
      id: CONTROLLED_PROTOCOL_ID,
      version: CONTROLLED_PROTOCOL_VERSION,
      kind: "controlled-counterfactual-investigation",
      maxRequestsPerRun: 12,
      maxTotalRequests: 180,
      repetitionsPerCondition: 5,
      conditions: 3,
    });
    expect(config.source).toEqual({
      database: ".context-autopsy/p11-feasibility/pilot.db",
      databaseSha256: "d703b9e5c4018faec7fa63e393f31880eac4c32273de8c28cc98637b3a8427fc",
      runId: "5faa81a2-7c49-42c3-886a-cbcf04549d3a",
      traceId: "af009b2d1bed46b6958fe06231b7fa33",
      snapshotId: "asm_9b5bee60-e366-487b-8f96-9edccb87423a",
      payloadHash: "db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077",
      verdict: "FAIL",
      protocol: "p11-feasibility-v1",
    });
    expect(config.scenarioHash).toBe(p11.config.scenarioHash);
    expect(config.fixtureHash).toBe(p11.config.fixtureHash);
    expect(config.taskSha256).toBe(p11.config.taskSha256);
    expect(config.verifier).toEqual(p11.config.verifier);
    expect(config.model).toEqual(p11.config.model);
    expect(config.budgets).toEqual(feasibility.budgets);
    expect(config.budgets).toEqual({
      maxModelCalls: 12,
      maxToolCalls: 20,
      maxTotalTokens: 200000,
      maxOutputTokens: 2048,
      baseTimeoutMs: 60000,
      timeoutMs: 150000,
    });
    expect(config.pacing).toEqual(feasibility.pacing);
    expect(config.conditions).toEqual(p11.config.conditions);
    expect(config.repetitions).toBe(5);
    expect(config.seed).toBe(FOSSEL_SEED);
    expect(config.investigationRequestCap).toBe(180);
    expect(config.schedule).toEqual(p11.config.schedule);
    expect(config.expectedBaselineRevisionIds).toHaveLength(5);
    expect(FOSSEL_CONDITIONS.map((condition) => condition.id)).toEqual([
      "baseline",
      "intervention",
      "negative-control",
    ]);
  });

  it("plans 15 runs × 12 = 180 with the frozen schedule and keeps the historical default", () => {
    const config = loadFosselControlled(REPO_ROOT).config;
    const policy = controlledPolicy(config);
    const conditions = fosselConditionsSpec().map((condition) => ({
      id: condition.id,
      spec: condition.spec,
    }));
    const plan = planInvestigation({
      conditions,
      repetitions: 5,
      seed: config.seed,
      perRunRequestCap: 12,
      maxTotalRequests: 180,
      experimentalProtocolBudget: policy,
    });
    expect(plan.plannedRuns).toBe(15);
    expect(plan.fundedRuns).toBe(15);
    expect(plan.maxPossibleRequests).toBe(180);
    expect(plan.schedule).toEqual(config.schedule);
    expect(MAX_RUN_REQUESTS).toBe(6);
    expect(() =>
      planInvestigation({
        conditions,
        repetitions: 5,
        seed: config.seed,
        perRunRequestCap: 12,
        maxTotalRequests: 180,
      }),
    ).toThrow(/per-run request cap/);
    expect(() =>
      planInvestigation({
        conditions,
        repetitions: 5,
        seed: config.seed,
        perRunRequestCap: 12,
        maxTotalRequests: 179,
        experimentalProtocolBudget: policy,
      }),
    ).toThrow(/funds 14 of 15/);
    expect(
      experimentalProtocolBudgets({
        protocolId: CONTROLLED_PROTOCOL_ID,
        protocolVersion: CONTROLLED_PROTOCOL_VERSION,
        budgets: FEASIBILITY_RUN_BUDGETS,
      }),
    ).toEqual(FEASIBILITY_RUN_BUDGETS);
  });

  it("refuses drifted controlled protocol configuration", () => {
    const root = sandboxRoot();
    try {
      const configPath = join(root, ...CONTROLLED_CONFIG_FILE.split("/"));
      const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
      writeFileSync(configPath, JSON.stringify({ ...config, seed: "drifted" }), "utf8");
      expect(() => loadFosselControlled(root)).toThrow(ControlledProtocolError);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("lab:controlled dry run, preflight and fake investigation", () => {
  it("runs dry without credentials or a new database and does not require a local pilot DB", async () => {
    const root = sandboxRoot();
    try {
      const dir = temporaryDir("ca-controlled-dry-");
      try {
        const out: string[] = [];
        const err: string[] = [];
        const dbPath = join(dir, "investigation.db");
        const code = await runFosselControlled(["--db", dbPath], {
          root,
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
        expect(text).toContain("P11D FOSSEL CONTROLLED INVESTIGATION: DRY RUN");
        expect(text).toContain("p11-controlled / p11-controlled-v1");
        expect(text).toContain("combined ceiling 180 requests (15 runs x 12)");
        expect(text).toContain("minimum spacing 7500 ms");
        expect(text).toContain("source run excluded from baseline");
        expect(text).toContain("pnpm lab:controlled --db");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a source whose fingerprint or identity does not match and environment caps that lower budgets", async () => {
    const root = sandboxRoot();
    const parent = await tempParent();
    try {
      const source = await createFakeSource(root);
      const dir = temporaryDir("ca-controlled-preflight-");
      try {
        const out: string[] = [];
        const err: string[] = [];
        const badHash: ControlledSourceConfig = { ...source, databaseSha256: "0".repeat(64) };
        const badHashDb = join(dir, "bad-hash.db");
        const code1 = await runFosselControlled(
          ["--confirm-live", "--db", badHashDb],
          liveContext(root, {
            out,
            err,
            sourceOverride: badHash,
            loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
            createModel: () => scriptedModel([{ text: "unused" }]),
            tempParent: parent,
          }),
        );
        expect(code1).toBe(2);
        expect(err.join("\n")).toContain("source database SHA-256");
        expect(existsSync(badHashDb)).toBe(false);

        const capOut: string[] = [];
        const capErr: string[] = [];
        const capDb = join(dir, "bad-caps.db");
        const code2 = await runFosselControlled(
          ["--confirm-live", "--db", capDb],
          liveContext(root, {
            out: capOut,
            err: capErr,
            sourceOverride: source,
            loadLlmConfig: () => ({
              config: fakeLlmConfig({ maxOutputTokens: 1024, timeoutMs: 30000, model: "other" }),
              issues: [],
            }),
            createModel: () => scriptedModel([{ text: "unused" }]),
            tempParent: parent,
          }),
        );
        expect(code2).toBe(2);
        const capText = capErr.join("\n");
        expect(capText).toContain("LLM_MAX_OUTPUT_TOKENS (1024) is below the protocol budget 2048");
        expect(capText).toContain(
          "LLM_TIMEOUT_MS (30000) is below the protocol base timeout 60000",
        );
        expect(capText).toContain("configured model must be gemini-3.1-flash-lite");
        expect(existsSync(capDb)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it(
    "runs the full fake 15-run investigation once, preserves the source and verifies report integrity",
    { timeout: 60_000 },
    async () => {
      const root = sandboxRoot();
      const parent = await tempParent();
      try {
        const source = await createFakeSource(root);
        const sourceBefore = fileSha256(source.database);
        const out: string[] = [];
        const err: string[] = [];
        const dbPath = join(root, ".context-autopsy", "p11-controlled", "investigation.db");
        let clock = 0;
        const code = await runFosselControlled(
          ["--confirm-live", "--db", dbPath],
          liveContext(root, {
            out,
            err,
            telemetry: enabledTelemetry,
            loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
            createModel: () =>
              scriptedModel([{ text: "No changes.", usage: { input: 30, output: 5 } }]),
            now: () => clock,
            sleep: async (ms) => {
              clock += ms;
            },
            tempParent: parent,
            sourceOverride: source,
          }),
        );
        expect(err).toEqual([]);
        expect(code).toBe(0);
        const text = out.join("\n");
        expect(text).toContain("P11D FOSSEL CONTROLLED INVESTIGATION: LIVE RUN REQUESTED");
        expect(text).toContain("stored protocol p11-controlled/p11-controlled-v1");
        expect(text).toContain("stored report rebuilt from rows: identical");
        expect(text).toContain("baseline fidelity passed; matched settings passed");
        expect(text).toContain("source database unchanged: yes");
        expect(text).toContain(
          "requests 15 observed, 0 reserved, 15 charged of combined ceiling 180",
        );
        expect(text).toContain(
          "pacing 15 measured starts; largest count in any 60000 ms window 8 (limit 8); minimum spacing 7500 ms (required 7500 ms); compliant: yes",
        );
        expect(text).toContain(`trace IDs: source ${source.traceId}; investigation`);
        expect(fileSha256(source.database)).toBe(sourceBefore);

        const db = Db.open({ path: dbPath });
        try {
          const store = new SqliteInvestigationStore(db);
          const list = store.list();
          expect(list).toHaveLength(1);
          const stored = store.get(list[0]!.investigationId)!;
          expect(stored.state).toBe("completed");
          expect(stored.protocol).toEqual({
            id: CONTROLLED_PROTOCOL_ID,
            version: CONTROLLED_PROTOCOL_VERSION,
          });
          expect(stored.perRunRequestCap).toBe(12);
          expect(stored.maxTotalRequests).toBe(180);
          expect(stored.sourceRunId).toBe(source.runId);
          expect(stored.sourceSnapshotId).toBe(source.snapshotId);
          expect(stored.diagnostic).toBe(false);
          expect(stored.sourceResult).toBe("FAIL");
          expect(stored.runs).toHaveLength(15);
          expect(stored.baselineFidelity).toBe("passed");
          expect(stored.matchedSettings).toBe("passed");
          expect(stored.requestsObserved).toBe(15);
          expect(stored.requestsReserved).toBe(0);
          expect(
            stored.runs.every(
              (run) =>
                run.status === "completed" &&
                run.verdict === "FAIL" &&
                run.outcomeClass === "semantic_failure" &&
                run.requestsObserved === 1,
            ),
          ).toBe(true);
          const byCondition = Object.fromEntries(
            ["baseline", "intervention", "negative-control"].map((id) => [
              id,
              stored.runs.filter((run) => run.conditionId === id).length,
            ]),
          );
          expect(byCondition).toEqual({ baseline: 5, intervention: 5, "negative-control": 5 });
          expect(verifyStoredReport(stored).reproducible).toBe(true);
          expect(stored.report?.body).toMatchObject({
            evidence: { kind: "live" },
            requests: { observed: 15, reserved: 0, cap: 180 },
          });
          const executions = new SqliteLabStore(db).listExecutions();
          expect(executions).toHaveLength(16);
          const sourceExecution = executions.find((entry) => entry.runId === source.runId);
          expect(sourceExecution).toMatchObject({
            scenarioId: "fossel-hook-input",
            verdict: { result: "FAIL" },
          });
          expect(
            executions
              .filter((entry) => entry.runId !== source.runId)
              .every((entry) => (entry.budgets as { maxModelCalls?: number }).maxModelCalls === 12),
          ).toBe(true);
        } finally {
          db.close();
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("stops cancelled investigations without requests and keeps state cancelled", async () => {
    const root = sandboxRoot();
    const parent = await tempParent();
    try {
      const source = await createFakeSource(root);
      const out: string[] = [];
      const err: string[] = [];
      const controller = new AbortController();
      controller.abort(new Error("test cancel"));
      const dbPath = join(root, ".context-autopsy", "p11-controlled", "cancelled.db");
      let modelCreated = 0;
      const code = await runFosselControlled(
        ["--confirm-live", "--db", dbPath],
        liveContext(root, {
          out,
          err,
          loadLlmConfig: () => ({ config: fakeLlmConfig(), issues: [] }),
          createModel: () => {
            modelCreated += 1;
            return scriptedModel([{ text: "unused" }]);
          },
          signal: controller.signal,
          tempParent: parent,
          sourceOverride: source,
        }),
      );
      expect(err).toEqual([]);
      expect(code).toBe(1);
      expect(out.join("\n")).toContain("state cancelled");
      const db = Db.open({ path: dbPath });
      try {
        const store = new SqliteInvestigationStore(db);
        const stored = store.get(store.list()[0]!.investigationId)!;
        expect(stored.state).toBe("cancelled");
        expect(stored.runs.every((run) => run.status === "skipped_cancelled")).toBe(true);
        expect(stored.requestsObserved).toBe(0);
      } finally {
        db.close();
      }
      void modelCreated;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
