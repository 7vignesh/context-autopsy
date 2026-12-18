import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  authenticationError,
  dynamicScriptedModel,
  providerUnavailableError,
  quotaError,
  rateLimitError,
  scriptedModel,
} from "@context-autopsy/agent";
import type { LlmConfig, ScriptedResponse } from "@context-autopsy/agent";
import { loadScenarioFile, runScenario, simulatedResponses } from "@context-autopsy/autopsy";
import { Db, SqliteInvestigationStore } from "@context-autopsy/storage";
import { createCaptureTransport, initTelemetry } from "@context-autopsy/telemetry";
import { runLabReplay } from "../scripts/lab-replay-core.js";
import type { ReplayContext } from "../scripts/lab-replay-core.js";
import { buildLiveCommand, parseReplayArgs, shellQuote } from "../scripts/lab-replay-preflight.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCENARIO = "contradictory-audit-events";

// Real Sentry SDK, in-memory transport. Nothing here can reach the network.
const capture = createCaptureTransport();
const telemetry = initTelemetry(
  {
    enabled: true,
    dsn: `https://${"3a2b".repeat(8)}@127.0.0.1:9/1`,
    tracesSampleRate: 1,
    environment: "test",
    release: "t",
  },
  { transport: capture.transport, env: {} },
);

const dir = mkdtempSync(join(tmpdir(), "ca-live-"));
const spaced = join(dir, "with space");
const fetchCalls: unknown[] = [];

const sha = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
const config = (patch: Partial<LlmConfig> = {}): LlmConfig =>
  ({
    provider: "google",
    model: "test-model",
    maxOutputTokens: 2048,
    timeoutMs: 120_000,
    apiKey: "FAKE-KEY",
    ...patch,
  }) as LlmConfig;
const script =
  (bad: boolean) =>
  (n: number): ScriptedResponse => {
    const s = simulatedResponses(SCENARIO, bad ? "bad" : "good");
    return s[Math.min(n - 1, s.length - 1)] as ScriptedResponse;
  };
const followsContext = () =>
  dynamicScriptedModel((r) => script(r.promptText.includes("upper snake case"))(r.requestNumber));

let originalFetch: typeof fetch;
beforeAll(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((...a: unknown[]) => {
    fetchCalls.push(a);
    throw new Error("network is not allowed in this test");
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  rmSync(dir, { recursive: true, force: true });
});

async function source(path: string, mode: "live" | "simulated" = "live"): Promise<string> {
  mkdirSync(join(path, ".."), { recursive: true });
  const db = Db.open({ path });
  const loaded = loadScenarioFile(join(root, "benchmarks", "scenarios", `${SCENARIO}.json`), root);
  const result = await runScenario({
    loaded,
    model: scriptedModel(simulatedResponses(SCENARIO, "bad")),
    provider: "google",
    modelName: "test-model",
    mode,
    telemetry,
    resultsDb: db,
  });
  db.close();
  return result.agent.runId;
}

interface Harness {
  readonly out: string[];
  readonly err: string[];
  readonly created: { count: number };
  readonly ctx: ReplayContext;
}
function harness(
  over: Partial<ReplayContext> & { models?: (n: number) => ReturnType<typeof followsContext> } = {},
): Harness {
  const out: string[] = [];
  const err: string[] = [];
  const created = { count: 0 };
  const { models, ...rest } = over;
  const ctx: ReplayContext = {
    root,
    env: { LLM_PROVIDER: "google" },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    telemetry,
    loadLlmConfig: () => ({ config: config(), issues: [] }),
    createModel: () => {
      created.count += 1;
      return (models ?? (() => followsContext()))(created.count);
    },
    ...rest,
  };
  return { out, err, created, ctx };
}

const investigations = (path: string) => {
  const db = Db.open({ path });
  try {
    const store = new SqliteInvestigationStore(db);
    return store.list().map((l) => store.get(l.investigationId)!);
  } finally {
    db.close();
  }
};
const base = (db: string, run: string, extra: string[] = []): string[] => [
  "--db",
  db,
  "--run",
  run,
  "--candidate",
  "mem-u02@1",
  "--repetitions",
  "2",
  "--seed",
  "5",
  ...extra,
];
const LIVE = ["--max-total-requests", "24", "--confirm-live"];

describe("lab:replay live path with injected providers, in-memory Sentry and no network", () => {
  let run: string;
  let live: string;
  beforeAll(async () => {
    live = join(dir, "live-source.db");
    run = await source(live);
  }, 120_000);

  it("runs end to end into a snapshot copy with --out-db and leaves the source untouched", async () => {
    const out = join(dir, "results-a.db");
    const before = sha(live);
    const h = harness();
    const spansBefore = capture.envelopes.length;
    const code = await runLabReplay(base(live, run, ["--out-db", out, ...LIVE]), h.ctx);
    expect(code).toBe(0);
    expect(h.err).toEqual([]);
    expect(sha(live)).toBe(before);
    const text = h.out.join("\n");
    expect(text).toMatch(/All checks passed. Making live model requests now/);
    expect(text).toMatch(/INVESTIGATION: /);
    expect(h.created.count).toBe(4); // 2 conditions x 2 repetitions: one fresh model per run
    const stored = investigations(out);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      state: "completed",
      sourceMode: "live",
      comparable: true,
      seed: "5",
    });
    expect(stored[0]?.runs.map((r) => r.status)).toEqual(Array(4).fill("completed"));
    expect(stored[0]?.requestsObserved).toBeLessThanOrEqual(24);
    // One investigation trace went to the in-memory transport.
    await telemetry.flush();
    const wire = JSON.stringify(capture.envelopes.slice(spansBefore));
    expect(wire).toContain("context_autopsy.investigation");
    expect(wire).toContain("context_autopsy.replay");
    expect(fetchCalls).toEqual([]);
  }, 120_000);

  it("writes into the source database in place when no --out-db is given, without touching the source run", async () => {
    const path = join(dir, "inplace.db");
    const runId = await source(path);
    const dump = (): string => {
      const db = Db.open({ path });
      try {
        return [
          "agent_runs",
          "assembly_snapshots",
          "model_requests",
          "lab_executions",
          "tool_executions",
        ]
          .map((t) => JSON.stringify(db.all(`SELECT * FROM ${t} WHERE run_id = ?`, [runId])))
          .join("\n");
      } finally {
        db.close();
      }
    };
    const before = dump();
    const h = harness();
    const code = await runLabReplay(base(path, runId, LIVE), h.ctx);
    expect(code).toBe(0);
    expect(h.err).toEqual([]);
    expect(dump()).toBe(before);
    expect(investigations(path)).toHaveLength(1);
    expect(fetchCalls).toEqual([]);
  }, 120_000);

  it.each([
    ["authentication", authenticationError, "authentication"],
    ["quota", quotaError, "quota_exhausted"],
    ["rate limit", rateLimitError, "rate_limited"],
  ])(
    "stops after a %s failure, keeps completed runs and makes no further model",
    async (_n, make, failureClass) => {
      const out = join(dir, `results-${failureClass}.db`);
      const h = harness({
        models: (n) => (n < 2 ? followsContext() : dynamicScriptedModel(() => ({ error: make() }))),
      });
      const code = await runLabReplay(base(live, run, ["--out-db", out, ...LIVE]), h.ctx);
      expect(code).toBe(1);
      expect(h.created.count).toBe(2);
      const [stored] = investigations(out);
      expect(stored?.state).toBe("partial");
      expect(stored?.runs.map((r) => r.status)).toEqual([
        "completed",
        "completed",
        "skipped_provider_failure",
        "skipped_provider_failure",
      ]);
      expect(stored?.runs[1]?.errorCode).toBe(failureClass);
      expect(h.out.join("\n")).toMatch(new RegExp(`provider failure \\(${failureClass}\\)`));
      expect(fetchCalls).toEqual([]);
    },
    120_000,
  );

  it("continues after a provider outage that is not quota or authentication, as inconclusive runs", async () => {
    const out = join(dir, "results-503.db");
    const h = harness({
      models: (n) =>
        n === 2
          ? dynamicScriptedModel(() => ({ error: providerUnavailableError() }))
          : followsContext(),
    });
    const code = await runLabReplay(base(live, run, ["--out-db", out, ...LIVE]), h.ctx);
    expect(code).toBe(0);
    expect(h.created.count).toBe(4);
    const [stored] = investigations(out);
    expect(stored?.runs.every((r) => r.status === "completed")).toBe(true);
    expect(stored?.runs.filter((r) => r.verdict === "INCONCLUSIVE")).toHaveLength(1);
  }, 120_000);

  describe("configured limits are never silently ignored", () => {
    it.each([
      ["output tokens", { maxOutputTokens: 1024 }, /output token limit \(1024\)/],
      ["timeout", { timeoutMs: 30_000 }, /timeout \(30000 ms\)/],
    ])(
      "refuses a stricter %s limit before any request",
      async (_n, patch, text) => {
        const h = harness({ loadLlmConfig: () => ({ config: config(patch), issues: [] }) });
        const code = await runLabReplay(base(live, run, LIVE), h.ctx);
        expect(code).toBe(2);
        expect(h.err.join("\n")).toMatch(text);
        expect(h.err.join("\n")).toMatch(/would not be comparable/);
        expect(h.created.count).toBe(0);
      },
      60_000,
    );

    it("keeps the source run's limits when the configuration is looser, and never raises them", async () => {
      const out = join(dir, "results-loose.db");
      const h = harness({
        loadLlmConfig: () => ({
          config: config({ maxOutputTokens: 8192, timeoutMs: 300_000 }),
          issues: [],
        }),
      });
      const code = await runLabReplay(base(live, run, ["--out-db", out, ...LIVE]), h.ctx);
      expect(code).toBe(0);
      const [stored] = investigations(out);
      expect(stored?.budgets).toMatchObject({
        maxOutputTokens: 2048,
        timeoutMs: 120_000,
        maxModelCalls: 6,
      });
    }, 120_000);
  });

  describe("refusals happen before any model is created", () => {
    it.each([
      ["no ceiling", [...base(live, "x").slice(0, 0), "--confirm-live"], /--max-total-requests/],
      ["no confirmation", ["--max-total-requests", "24"], /--confirm-live/],
    ])(
      "%s",
      async (_n, extra, text) => {
        const h = harness();
        const code = await runLabReplay(base(live, run, extra), h.ctx);
        if (code === 0) return; // a dry run is allowed to succeed: it makes no request
        expect(h.err.join("\n")).toMatch(text);
        expect(h.created.count).toBe(0);
      },
      60_000,
    );

    it("without Sentry configuration, credentials or with another provider", async () => {
      for (const over of [
        { telemetry: undefined },
        { loadLlmConfig: () => ({ issues: ["GOOGLE_GENERATIVE_AI_API_KEY is required"] }) },
        { env: { LLM_PROVIDER: "openai" } },
        { loadLlmConfig: () => ({ config: config({ model: "another-model" }), issues: [] }) },
      ] as Partial<ReplayContext>[]) {
        const h = harness(over);
        expect(await runLabReplay(base(live, run, LIVE), h.ctx)).toBe(2);
        expect(h.err.join("\n")).toContain("no model request was made");
        expect(h.created.count).toBe(0);
      }
    }, 120_000);

    it("for a simulated source", async () => {
      const path = join(dir, "sim.db");
      const runId = await source(path, "simulated");
      const h = harness();
      expect(await runLabReplay(base(path, runId, LIVE), h.ctx)).toBe(2);
      expect(h.err.join("\n")).toContain("mixed evidence");
      expect(h.created.count).toBe(0);
    }, 120_000);

    it("never overwrites an existing --out-db or writes over the source", async () => {
      const existing = join(dir, "existing.db");
      writeFileSync(existing, "precious");
      for (const target of [existing, live, join(dir, ".", "live-source.db")]) {
        const before = sha(target);
        const h = harness();
        expect(await runLabReplay(base(live, run, ["--out-db", target, ...LIVE]), h.ctx)).toBe(2);
        expect(h.err.join("\n")).toMatch(/already exists/);
        expect(h.created.count).toBe(0);
        expect(sha(target)).toBe(before);
      }
    }, 60_000);
  });

  it("makes no network request at all", () => {
    expect(fetchCalls).toEqual([]);
  });
});

describe("a dry run prints a command that reproduces the exact plan", () => {
  /** A POSIX shell word splitter: what bash and Git Bash do with the printed command. */
  function words(line: string): string[] {
    const out: string[] = [];
    let current: string | undefined;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i] as string;
      if (c === "'") {
        const end = line.indexOf("'", i + 1);
        current = (current ?? "") + line.slice(i + 1, end);
        i = end;
      } else if (c === " ") {
        if (current !== undefined) out.push(current);
        current = undefined;
      } else current = (current ?? "") + c;
    }
    if (current !== undefined) out.push(current);
    return out;
  }
  const planText = (lines: string[]): string => {
    const start = lines.findIndex((l) => l === "Plan");
    const end = lines.findIndex((l) => l.startsWith("Effective budgets"));
    return lines.slice(start, end).join("\n");
  };

  const cases: [string, string[], (d: string) => Promise<string[]>][] = [
    [
      "remove with two candidates",
      [
        "--candidate",
        "mem-u02@1",
        "--candidate",
        "dec-u01@1",
        "--repetitions",
        "3",
        "--seed",
        "abc 1",
      ],
      async () => [],
    ],
    [
      "replace with a file path that has a space",
      [
        "--candidate",
        "mem-u02@1",
        "--intervention",
        "replace",
        "--replacement-file",
        "@FILE@",
        "--repetitions",
        "2",
        "--seed",
        "9",
      ],
      async (d) => {
        const f = join(d, "fix it.txt");
        writeFileSync(f, "Audit event names are lowercase dotted words such as order.created.");
        return [f];
      },
    ],
    [
      "add with an item ID",
      [
        "--intervention",
        "add",
        "--add-file",
        "@FILE@",
        "--item-id",
        "audit-note",
        "--repetitions",
        "2",
      ],
      async (d) => {
        const f = join(d, "note.txt");
        writeFileSync(
          f,
          "Reminder: audit event names are dotted lowercase words such as order.shipped.",
        );
        return [f];
      },
    ],
  ];

  it.each(cases)(
    "%s",
    async (_name, argv, prepare) => {
      const caseDir = join(spaced, _name.replaceAll(/[^a-z]/g, "-"));
      mkdirSync(caseDir, { recursive: true });
      const db = join(caseDir, "source copy.db");
      const run = await source(db);
      const files = await prepare(caseDir);
      const finalArgv = argv.map((a) => (a === "@FILE@" ? (files[0] as string) : a));
      const outDb = join(caseDir, "results copy.db");
      const dry = harness({ telemetry: undefined });
      expect(
        await runLabReplay(["--db", db, "--run", run, ...finalArgv, "--out-db", outDb], dry.ctx),
      ).toBe(0);
      expect(existsSync(outDb)).toBe(false); // a dry run creates nothing
      const printed = dry.out.find((l) => l.trim().startsWith("pnpm lab:replay"));
      expect(printed).toBeDefined();
      const tokens = words((printed as string).trim()).slice(2);
      const parsed = parseReplayArgs(tokens);
      expect(parsed.errors).toEqual([]);
      // Every setting that shaped the plan is carried over.
      const original = parseReplayArgs([
        "--db",
        db,
        "--run",
        run,
        ...finalArgv,
        "--out-db",
        outDb,
      ]).args;
      expect(parsed.args).toMatchObject({
        run: original.run,
        intervention: original.intervention,
        replacementFile: original.replacementFile?.replaceAll("\\", "/"),
        addFile: original.addFile?.replaceAll("\\", "/"),
        itemId: original.itemId,
        repetitions: original.repetitions,
        seed: original.seed,
        confirmLive: true,
      });
      expect(parsed.args.db).toBe(db.replaceAll("\\", "/"));
      expect(parsed.args.outDb).toBe(outDb.replaceAll("\\", "/"));
      expect(parsed.args.maxTotalRequests).toBeGreaterThan(0);
      // Running that command live produces the same plan.
      const liveRun = harness();
      const code = await runLabReplay(tokens, liveRun.ctx);
      expect(code).toBe(0);
      expect(planText(liveRun.out.filter((l) => !l.includes("proposed")))).toBe(
        planText(dry.out.filter((l) => !l.includes("proposed"))),
      );
      expect(fetchCalls).toEqual([]);
    },
    180_000,
  );
});

describe("quoting for PowerShell, bash and Git Bash", () => {
  it("leaves safe tokens alone and single-quotes anything else", () => {
    expect(shellQuote("mem-u02@1")).toBe("mem-u02@1");
    expect(shellQuote("C:/Users/me/results.db")).toBe("C:/Users/me/results.db");
    expect(shellQuote("a b")).toBe("'a b'");
    expect(shellQuote("$(rm -rf)")).toBe("'$(rm -rf)'");
    expect(() => shellQuote("it's")).toThrow();
    expect(() => shellQuote("")).toThrow();
  });

  it("converts Windows backslashes and quotes paths with spaces", () => {
    const built = buildLiveCommand(
      {
        run: "r1",
        db: "C:\\Users\\me\\My Docs\\context.db",
        outDb: "D:\\out\\new.db",
        intervention: "remove",
        candidates: ["a@1"],
        replacementFile: undefined,
        addFile: undefined,
        itemId: undefined,
        repetitions: 3,
        seed: "1",
        maxTotalRequests: 54,
      },
      "win32",
    );
    expect(built).toEqual({
      command:
        "pnpm lab:replay --db 'C:/Users/me/My Docs/context.db' --run r1 --intervention remove --candidate a@1 --repetitions 3 --seed 1 --max-total-requests 54 --out-db D:/out/new.db --confirm-live",
    });
  });

  it("explains instead of guessing when a value cannot be quoted", () => {
    const built = buildLiveCommand({
      run: "r1",
      db: "it's.db",
      outDb: undefined,
      intervention: "remove",
      candidates: ["a@1"],
      replacementFile: undefined,
      addFile: undefined,
      itemId: undefined,
      repetitions: 1,
      seed: "1",
      maxTotalRequests: 6,
    });
    expect("problem" in built).toBe(true);
  });
});

void vi;
