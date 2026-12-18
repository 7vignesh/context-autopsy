import { afterEach, describe, expect, it } from "vitest";
import {
  authenticationError,
  dynamicScriptedModel,
  quotaError,
  rateLimitError,
} from "@context-autopsy/agent";
import type { ScriptedResponse } from "@context-autopsy/agent";
import { Db, SqliteInvestigationStore } from "@context-autopsy/storage";
import { simulatedResponses } from "../lab/simulated.js";
import { runInvestigation } from "./investigation.js";
import type { InvestigationOptions } from "./investigation.js";
import { createStoreSink, verifyStoredReport } from "./persist.js";
import { planInvestigation } from "./plan.js";
import { buildAttributionReport, evidenceKind } from "./report.js";
import type { ReportInput } from "./report.js";
import { SCENARIO_ID, cleanupDirs, makeSource, telemetry, tempParent } from "./test-support.js";
import type { SourceFixture } from "./test-support.js";

afterEach(cleanupDirs);

const good = (n: number): ScriptedResponse => {
  const s = simulatedResponses(SCENARIO_ID, "good");
  return s[Math.min(n - 1, s.length - 1)] as ScriptedResponse;
};
const working = () => dynamicScriptedModel((r) => good(r.requestNumber));

async function investigate(fx: SourceFixture, patch: Partial<InvestigationOptions> = {}) {
  const store = new SqliteInvestigationStore(fx.db);
  const result = await runInvestigation({
    loaded: fx.loaded,
    source: fx.loadedSource.source,
    plan: planInvestigation({
      conditions: [
        { id: "baseline", spec: { type: "baseline" } },
        { id: "remove-1", spec: { type: "remove", revisionId: "mem-u02@1" } },
      ],
      repetitions: 3,
      seed: "hardening",
      perRunRequestCap: fx.target.budgets.maxModelCalls,
      maxTotalRequests: 200,
    }),
    target: fx.target,
    createModel: working,
    telemetry,
    resultsDb: fx.db,
    tempParent: await tempParent(),
    sink: createStoreSink(store),
    ...patch,
  });
  return { result, store };
}

describe("simulation labels come from both the source and the replay mode", () => {
  const input = (source: string, target: string): ReportInput => ({
    investigationId: "inv_x",
    state: "completed",
    seed: "s",
    repetitions: 1,
    conditions: [
      { id: "baseline", type: "baseline" },
      { id: "remove-1", type: "remove" },
    ],
    runs: [],
    source: { scenarioId: "scn", result: "FAIL", diagnostic: false, mode: source },
    targetMode: target,
    comparability: {
      comparable: source === target,
      differences: source === target ? [] : ["mixed"],
    },
    baselineFidelity: "passed",
    matchedSettings: "passed",
    requestsObserved: 0,
    requestsReserved: 0,
    maxTotalRequests: 10,
  });

  it("derives the kind from both modes", () => {
    expect(evidenceKind("live", "live")).toBe("live");
    expect(evidenceKind("simulated", "simulated")).toBe("simulated");
    expect(evidenceKind("live", "simulated")).toBe("mixed");
    expect(evidenceKind("simulated", "live")).toBe("mixed");
  });

  it("labels simulated, live and mixed reports and never calls mixed evidence live", () => {
    const sim = buildAttributionReport(input("simulated", "simulated"));
    expect(sim.evidence.kind).toBe("simulated");
    expect(sim.limitations.join(" ")).toMatch(/SIMULATED/);

    const live = buildAttributionReport(input("live", "live"));
    expect(live.evidence.kind).toBe("live");
    expect(live.limitations.join(" ")).not.toMatch(/SIMULATED|MIXED/);

    for (const [s, t] of [
      ["live", "simulated"],
      ["simulated", "live"],
    ] as const) {
      const mixed = buildAttributionReport(input(s, t));
      expect(mixed.evidence).toEqual({ kind: "mixed", sourceMode: s, replayMode: t });
      expect(mixed.limitations.join(" ")).toMatch(/MIXED.*never live evidence.*not comparable/);
      expect(mixed.limitations.join(" ")).toMatch(
        /Not comparable with the source run|not comparable/i,
      );
    }
  });

  it("labels a real mixed investigation non-comparable, and keeps the label after reopening", async () => {
    // The source ran as live (with a scripted stand-in), the replays run as simulated.
    const fx = await makeSource(undefined, undefined, undefined, "live");
    const { result, store } = await investigate(fx, {
      target: { ...fx.target, mode: "simulated" },
      allowNonComparable: true,
    });
    expect(result.comparability.comparable).toBe(false);
    expect(result.comparability.differences.join(" ")).toMatch(
      /source run was live, replay is simulated/,
    );
    expect(result.report.evidence.kind).toBe("mixed");
    expect(result.notes.join(" ")).toMatch(/MIXED/);
    expect(result.notes.join(" ")).not.toMatch(/^SIMULATED/m);
    const stored = store.get(result.investigationId)!;
    expect(verifyStoredReport(stored).reproducible).toBe(true);
    expect((stored.report?.body as { evidence: { kind: string } }).evidence.kind).toBe("mixed");
  });

  it("refuses a mixed investigation unless explicitly allowed", async () => {
    const fx = await makeSource(undefined, undefined, undefined, "live");
    await expect(
      investigate(fx, { target: { ...fx.target, mode: "simulated" } }),
    ).rejects.toMatchObject({
      code: "incompatible",
    });
  });

  it("labels a simulated investigation as simulated and a live one as live", async () => {
    const sim = await investigate(await makeSource());
    expect(sim.result.report.evidence.kind).toBe("simulated");
    const live = await investigate(await makeSource(undefined, undefined, undefined, "live"));
    expect(live.result.report.evidence.kind).toBe("live");
    expect(live.result.notes.join(" ")).not.toMatch(/SIMULATED|MIXED/);
  });
});

describe("a live investigation stops after quota, rate limit or authentication failure", () => {
  const failingFrom = (failAt: number, error: Error) => {
    let created = 0;
    return () => {
      created += 1;
      return created < failAt ? working() : dynamicScriptedModel(() => ({ error }));
    };
  };

  it.each([
    ["quota", quotaError(), "quota_exhausted"],
    ["rate limit", rateLimitError(), "rate_limited"],
    ["authentication", authenticationError(), "authentication"],
  ])("stops on %s, keeps completed runs and skips the rest", async (_name, error, failureClass) => {
    const fx = await makeSource(undefined, undefined, undefined, "live");
    const before = fx.db.all("SELECT run_id FROM agent_runs").length;
    const { result, store } = await investigate(fx, { createModel: failingFrom(3, error) });
    expect(result.runs.map((r) => r.status)).toEqual([
      "completed",
      "completed",
      "completed",
      "skipped_provider_failure",
      "skipped_provider_failure",
      "skipped_provider_failure",
    ]);
    expect(result.runs[2]).toMatchObject({
      errorCode: failureClass,
      verdict: "INCONCLUSIVE",
      outcomeClass: "infrastructure_error",
    });
    expect(result.runs[0]?.verdict).not.toBe("INCONCLUSIVE");
    expect(result.state).toBe("partial");
    // Nothing was retried: the failing run made one request and the skipped runs made none.
    expect(result.runs[2]?.modelRequests).toBe(1);
    expect(fx.db.all("SELECT run_id FROM agent_runs").length - before).toBe(3);
    expect(result.notes.join(" ")).toMatch(/Stopped after a provider failure/);
    const stored = store.get(result.investigationId)!;
    expect(stored.runs.map((r) => r.status)).toEqual(result.runs.map((r) => r.status));
    expect(stored.runs[2]?.errorCode).toBe(failureClass);
    expect(verifyStoredReport(stored).reproducible).toBe(true);
    const report = stored.report?.body as {
      baseline: { counts: { skippedProviderFailure: number } };
      limitations: string[];
    };
    expect(report.limitations.join(" ")).toMatch(
      new RegExp(`provider failure \\(${failureClass}\\).*nothing was retried or switched`),
    );
  });

  it("does not stop on a single failure in a simulated investigation", async () => {
    const fx = await makeSource();
    const { result } = await investigate(fx, { createModel: failingFrom(2, quotaError()) });
    expect(result.runs.filter((r) => r.status === "skipped_provider_failure")).toHaveLength(0);
    expect(result.runs.every((r) => r.status === "completed")).toBe(true);
  });

  it("does not stop on a failure that is not a provider failure", async () => {
    const fx = await makeSource(undefined, undefined, undefined, "live");
    let created = 0;
    const { result } = await investigate(fx, {
      createModel: () => {
        created += 1;
        // An endless loop ends as an incomplete run, which is not a provider failure.
        return created === 2
          ? dynamicScriptedModel(() => ({
              toolCall: { name: "list_files", input: {} },
              usage: { input: 5, output: 5 },
            }))
          : working();
      },
    });
    expect(result.runs.some((r) => r.status === "skipped_provider_failure")).toBe(false);
    expect(result.runs[1]?.outcomeClass).toBe("incomplete_run");
    expect(result.runs.every((r) => r.status === "completed")).toBe(true);
  });

  it("makes no request after the stop even if requests would be affordable", async () => {
    const fx = await makeSource(undefined, undefined, undefined, "live");
    let models = 0;
    const { result } = await investigate(fx, {
      createModel: () => {
        models += 1;
        return dynamicScriptedModel(() => ({ error: quotaError() }));
      },
    });
    expect(models).toBe(1);
    expect(result.runs.filter((r) => r.status === "completed")).toHaveLength(1);
    expect(result.requestsObserved).toBe(1);
  });
});

void Db;
