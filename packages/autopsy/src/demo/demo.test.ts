import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Db, SqliteInvestigationStore, defaultDatabasePath } from "@context-autopsy/storage";
import {
  DEMO_DB_SUFFIX,
  DemoError,
  OPERATOR_CORRECTION,
  assertDemoDatabasePath,
  exportProblems,
  inspectDemo,
  runDemo,
} from "./demo.js";
import type { DemoSummary } from "./demo.js";
import { PULL, badProbability, createStochasticModel } from "./stochastic-model.js";
import { REPO_ROOT, scenarioById } from "../lab/test-support.js";

const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ca-demo-"));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("the stochastic model reads its context", () => {
  const wrong = "Audit event names use upper snake case, for example ORDER_REFUNDED.";
  const right = "Audit event names use lowercase dotted words, for example order.created.";
  const more = "Reminder: audit event names are dotted lowercase words.";

  it("is 50% with one statement of each, higher with only the wrong one and lower with only the right one", () => {
    expect(badProbability("nothing relevant")).toBeCloseTo(0.5);
    expect(badProbability(`${wrong} ${right}`)).toBeCloseTo(0.5);
    expect(badProbability(wrong)).toBeCloseTo(1 / (1 + Math.exp(-PULL)));
    expect(badProbability(right)).toBeCloseTo(1 / (1 + Math.exp(PULL)));
    expect(badProbability(`${wrong} ${right} ${more}`)).toBeLessThan(0.2);
    expect(badProbability(`${wrong} ${right} Releases ship monthly.`)).toBeCloseTo(0.5);
  });

  it("is deterministic for a seed and key, and the random stream differs by key", async () => {
    // The first response is always the same file read. The decision shows in the second one.
    const outcome = async (seed: number, key: string): Promise<string> => {
      const model = createStochasticModel({ scenarioId: "contradictory-audit-events", seed, key });
      const call = (
        model as unknown as { doGenerate: (o: unknown) => Promise<{ content: unknown }> }
      ).doGenerate;
      const options = {
        prompt: [{ role: "user", content: [{ type: "text", text: `${wrong} ${right}` }] }],
      };
      await call(options);
      return JSON.stringify((await call(options)).content);
    };
    expect(await outcome(1, "a")).toBe(await outcome(1, "a"));
    const seen = new Set<string>();
    for (let i = 0; i < 30; i += 1) seen.add(await outcome(1, `k${i}`));
    expect(seen.size).toBe(2); // a 50/50 context produces both behaviors
  });

  it("is never given a condition name, a benchmark label or an expected verdict", () => {
    const code = readFileSync(new URL("./stochastic-model.ts", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/groundTruth|faulty|conditionId|condition\.id|expected|verdict/i);
    expect(code).not.toMatch(/from "\.\.\/replay\//);
  });
});
describe("the demo database guard", () => {
  it("accepts only a demo-named file and never the default context database", () => {
    const root = temp();
    expect(() => assertDemoDatabasePath(join(root, "experiment.db"), root)).toThrow(DemoError);
    expect(() => assertDemoDatabasePath(defaultDatabasePath(root), root)).toThrow(DemoError);
    expect(assertDemoDatabasePath(join(root, `x${DEMO_DB_SUFFIX}`), root)).toContain("x-demo.db");
  });

  it("refuses to touch an existing non-demo database", async () => {
    const dir = temp();
    const file = join(dir, "experiment.db");
    writeFileSync(file, "precious");
    await expect(
      runDemo({
        root: REPO_ROOT,
        dbPath: file,
        seed: 7,
        screeningRepetitions: 1,
        followUpRepetitions: 1,
        diagnosticRepetitions: 1,
        out: () => undefined,
      }),
    ).rejects.toThrow(DemoError);
    expect(readFileSync(file, "utf8")).toBe("precious");
  });
});

describe("exportProblems", () => {
  it("flags forbidden keys and private strings", () => {
    expect(exportProblems({ a: { content: "x" } }, [])).toEqual(["$.a.content is a forbidden key"]);
    expect(exportProblems({ note: "contains SECRET text" }, ["SECRET"])).toHaveLength(1);
    expect(exportProblems({ ok: [1, "fine"] }, ["SECRET"])).toEqual([]);
  });
});

describe("runDemo (offline, SIMULATED, real pipeline)", () => {
  const run = async (seed: number, root = temp()) => {
    const lines: string[] = [];
    const exportPath = join(root, "export.json");
    const dbPath = join(root, `demo${DEMO_DB_SUFFIX}`);
    const summary = await runDemo({
      root: REPO_ROOT,
      dbPath,
      seed,
      screeningRepetitions: 6,
      followUpRepetitions: 6,
      diagnosticRepetitions: 3,
      out: (l) => lines.push(l),
      exportPath,
    });
    return { lines, summary, exportPath, dbPath, text: lines.join("\n") };
  };
  const signature = (s: DemoSummary): string =>
    JSON.stringify(
      s.investigations.map((i) => ({
        runs: i.result.runs.map((r) => [r.conditionId, r.status, r.verdict, r.outcomeClass]),
        interventions: i.result.report.interventions.map((c) => [
          c.conditionId,
          c.semantic,
          c.operational,
          c.counts,
        ]),
      })),
    );

  let first: Awaited<ReturnType<typeof run>>;
  it("tells the whole story, labelled SIMULATED, with real statistics", async () => {
    first = await run(7);
    const { text, summary } = first;
    expect(text).toMatch(/EVERYTHING BELOW IS SIMULATED/);
    expect(text).toMatch(/Independent verifier: FAIL/);
    expect(text).toMatch(/The agent said it was done: yes/);
    expect(text).toMatch(/context the agent was really given/);
    expect(text).toMatch(/Candidate ranking/);
    expect(text).toMatch(/AMBIGUOUS/);
    expect(text).toMatch(/conflicts_with/);
    for (const id of ["baseline", "remove-1", "remove-2", "remove-control", "replace-1", "add-1"])
      expect(text).toContain(id);
    expect(text).toMatch(/semantic: right when conclusive/);
    expect(text).toMatch(/operational: pass among all tried/);
    expect(text).toMatch(/\[\d+%-\d+%\]/); // intervals
    expect(text).toMatch(/Limitations of this evidence/);
    expect(text).toMatch(/not proof of causation|does not\s+prove/);
    expect(text).toMatch(/REBUILT IDENTICALLY/);
    expect(text).not.toMatch(/caused the failure|proves that/);
    expect(summary.investigations).toHaveLength(3);
    for (const i of summary.investigations) {
      expect(i.reproducible).toBe(true);
      expect(i.result.report.evidence.kind).toBe("simulated");
      expect(i.result.baselineFidelity).toBe("passed");
      expect(i.result.matchedSettings).toBe("passed");
    }
  });

  it("includes fresh baselines, all four conditions' kinds, and at least one inconclusive run", () => {
    const { summary } = first;
    const kinds = new Set(
      summary.investigations.flatMap((i) => i.result.plan.conditions.map((c) => c.spec.type)),
    );
    expect([...kinds].sort()).toEqual(["add", "baseline", "remove", "replace"]);
    for (const i of summary.investigations) {
      const baseline = i.result.report.baseline;
      expect(baseline?.counts.planned).toBe(i.result.plan.repetitions);
      expect(baseline?.counts.attempted).toBe(i.result.plan.repetitions);
    }
    const verdicts = summary.investigations.flatMap((i) => i.result.runs.map((r) => r.verdict));
    expect(verdicts).toContain("INCONCLUSIVE");
    expect(verdicts).toContain("PASS");
    expect(verdicts).toContain("FAIL");
    // The diagnostic investigation is of a source run that never reached a verdict.
    const diagnostic = summary.investigations[2]!;
    expect(diagnostic.result.source.result).toBe("INCONCLUSIVE");
    expect(diagnostic.result.source.diagnostic).toBe(true);
    expect(diagnostic.result.report.limitations.join(" ")).toMatch(/diagnostic/);
  });

  it("computes its results: they are not written into the demo", () => {
    const source = readFileSync(new URL("./demo.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/effectPp\s*[:=]\s*-?\d/);
    // The reported numbers equal what the stored runs give.
    for (const i of first.summary.investigations) {
      const counted = i.result.runs.filter(
        (r) => r.status === "completed" || r.status === "failed_to_run",
      ).length;
      const reported = [i.result.report.baseline, ...i.result.report.interventions].reduce(
        (n, c) => n + (c?.counts.attempted ?? 0),
        0,
      );
      expect(reported).toBe(counted);
    }
  });

  it("keeps the evidence on disk: reopening rebuilds every report and records the settings", () => {
    const db = Db.open({ path: first.dbPath });
    try {
      const store = new SqliteInvestigationStore(db);
      const all = store.list().map((l) => store.get(l.investigationId)!);
      expect(all).toHaveLength(3);
      for (const s of all) {
        expect(s.seed).toMatch(/^7-/);
        expect(s.scenarioHash).toBe(
          scenarioById("contradictory-audit-events").scenario.hashes.scenario,
        );
        expect(s.report?.methodVersion).toMatch(/^wilson95\+newcombe/);
        expect(s.conditions.length).toBeGreaterThanOrEqual(2);
        expect(s.state).toBe("completed");
      }
      const replace = all[1]!.conditions.find((c) => c.kind === "replace");
      expect(JSON.stringify(replace?.spec)).not.toContain(OPERATOR_CORRECTION.content);
    } finally {
      db.close();
    }
    const lines: string[] = [];
    const result = inspectDemo({
      dbPath: first.dbPath,
      root: REPO_ROOT,
      out: (l) => lines.push(l),
    });
    expect(result).toEqual({ investigations: 3, allReproducible: true });
    expect(lines.join("\n")).toMatch(/SIMULATED/);
  });

  it("writes a sanitized export with the seed, scenario, settings and method version", () => {
    const exported = JSON.parse(readFileSync(first.exportPath, "utf8")) as Record<
      string,
      unknown
    > & {
      investigations: { conditions: unknown[]; reproducibleFromRows: boolean }[];
    };
    expect(exported).toMatchObject({
      label: "SIMULATED",
      seed: 7,
      scenario: { id: "contradictory-audit-events" },
    });
    expect(String(exported["methodVersion"])).toMatch(/^wilson95/);
    expect(exported.investigations.every((i) => i.reproducibleFromRows)).toBe(true);
    const scenario = scenarioById("contradictory-audit-events").scenario;
    const forbidden = [
      OPERATOR_CORRECTION.content,
      ...scenario.context.items.map((i) => i.content),
      "src/audit.ts",
      "ORDER_REFUNDED",
      "logOrderRefunded",
      tmpdir(),
    ];
    expect(exportProblems(exported, forbidden)).toEqual([]);
    expect(readFileSync(first.exportPath, "utf8")).not.toContain("order.refunded");
  });

  it("gives the same numbers for the same seed, and different numbers for another", async () => {
    const again = await run(7);
    expect(signature(again.summary)).toBe(signature(first.summary));
    const other = await run(8);
    expect(signature(other.summary)).not.toBe(signature(first.summary));
    expect(existsSync(other.exportPath)).toBe(true);
  }, 120_000);
}, 180_000);
