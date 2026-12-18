import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createBasicGuard, createNoGuard, resolvePolicy, runGuard } from "@context-autopsy/context";
import type {
  ContextGuard,
  GuardDecision,
  GuardInput,
  GuardResult,
} from "@context-autopsy/context";
import {
  Db,
  SqliteGuardStore,
  SqliteInvestigationStore,
  SqliteProvenanceStore,
} from "@context-autopsy/storage";
import type { StoredGuardExecution } from "@context-autopsy/storage";
import { getTelemetry, initTelemetry } from "@context-autopsy/telemetry";
import { createEnhancedGuard } from "../guard/enhanced.js";
import { loadGuardEvidence } from "../guard/evidence.js";
import type { InterventionEvidence } from "../guard/evidence.js";
import { loadScenarioFile } from "../lab/load.js";
import type { LoadedScenario } from "../lab/load.js";
import { previewContext } from "../lab/preview.js";
import { runScenario } from "../lab/runner.js";
import { scenarioSchema, seal } from "../lab/scenario.js";
import type { Scenario } from "../lab/scenario.js";
import { effectiveBudgets } from "../lab/budgets.js";
import { conductInvestigation } from "../replay/conduct.js";
import type { ConditionSpec } from "../replay/plan.js";
import { pad, rule } from "../replay/format.js";
import { createStoreSink } from "../replay/persist.js";
import { loadHistoricalSource } from "../replay/source.js";
import type { ReplayTarget } from "../replay/source.js";
import { metadataFromCorpus, rankCandidates } from "../replay/suspicion.js";
import {
  DemoError,
  OPERATOR_CORRECTION,
  OPERATOR_REMINDER,
  assertDemoDatabasePath,
  exportProblems,
} from "./demo.js";
import { AUDIT_PROFILE, IDENTIFIER_PROFILE, createStochasticModel } from "./stochastic-model.js";
import type { ModelProfile } from "./stochastic-model.js";

export const GUARD_DEMO_EXPORT_VERSION = 1;
export const GUARD_DEMO_DB_NAME = "guards-demo.db";
const PROVIDER = "simulated.provider";
const MODEL = "simulated-stochastic";
const BASE_ID = "contradictory-audit-events";
/** Statements pull harder in this demo, so effects are clear enough to read at small sample sizes. */
const PULL = 3;
/** The clock for validity checks, so the demonstration gives the same decisions on any day. */
const NOW = new Date("2026-06-01T00:00:00.000Z");
const MAX_SOURCE_ATTEMPTS = 25;

export interface GuardDemoOptions {
  readonly root: string;
  readonly dbPath: string;
  readonly seed: number;
  /** Fresh runs per condition in each history investigation. The default policy needs at least 10. */
  readonly historyRepetitions: number;
  /** Simulated runs of each scenario under each guard. They share random streams across guards. */
  readonly samples: number;
  readonly verbose: boolean;
  readonly out: (line: string) => void;
  readonly exportPath?: string;
  readonly tempParent?: string;
}

interface Cell {
  readonly mode: "none" | "basic" | "enhanced";
  readonly result: GuardResult;
  /** The verifier verdict of each simulated sample. */
  readonly verdicts: readonly string[];
  readonly deliveredIds: readonly string[];
  /** The run of the first sample. Its stored guard record is the one compared across guards. */
  readonly runId: string;
}
interface ScenarioReport {
  readonly id: string;
  readonly title: string;
  readonly problem: string;
  readonly evidenceLabel: string;
  readonly cells: readonly Cell[];
}
export interface GuardDemoSummary {
  readonly scenarios: readonly ScenarioReport[];
  readonly historyInvestigations: readonly string[];
  readonly overhead: Readonly<
    Record<string, { medianMs: number; p95Ms: number; meanMs: number; samples: number }>
  >;
  readonly export: GuardDemoExport;
}
export interface GuardDemoExport {
  readonly schemaVersion: number;
  readonly label: "SIMULATED";
  readonly seed: number;
  readonly policyVersion: string;
  readonly scenarios: readonly {
    readonly id: string;
    readonly title: string;
    readonly evidence: string;
    readonly modes: readonly {
      readonly mode: string;
      readonly configHash: string;
      readonly verifierVerdicts: readonly string[];
      readonly summary: GuardResult["summary"];
      readonly decisions: readonly GuardDecision[];
      readonly recommendations: GuardResult["recommendations"];
    }[];
  }[];
}

/** A variant of the audit scenario with different memory metadata. The task and verifier are unchanged. */
function variant(
  base: LoadedScenario,
  id: string,
  telemetryId: string,
  edit: (draft: Draft) => void,
): LoadedScenario {
  const { hashes: _unused, ...draft } = structuredClone(base.scenario);
  void _unused;
  const next = draft as Draft;
  next.id = id;
  next.telemetryId = telemetryId;
  edit(next);
  const scenario: Scenario = seal(next);
  scenarioSchema.parse(scenario);
  return { scenario, fixtureDir: base.fixtureDir };
}
type Draft = Omit<Scenario, "hashes">;

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : (s[Math.floor((s.length - 1) / 2)] as number);
};
const percentile = (xs: readonly number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : (s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] as number);
};
const round2 = (n: number): number => Math.round(n * 100) / 100;

const ACTION = (d: GuardDecision): string => d.action.toUpperCase();
/** "PASS 2/3": how many of the simulated samples the verifier passed. */
const verdictText = (c: { verdicts: readonly string[] }): string =>
  `PASS ${c.verdicts.filter((v) => v === "PASS").length}/${c.verdicts.length}`;

export async function runGuardDemo(options: GuardDemoOptions): Promise<GuardDemoSummary> {
  const { out, root } = options;
  const dbPath = assertDemoDatabasePath(options.dbPath, root);
  if (basename(dbPath) !== GUARD_DEMO_DB_NAME && !basename(dbPath).endsWith("-demo.db"))
    throw new DemoError("Unexpected demo database name");
  mkdirSync(dirname(dbPath), { recursive: true });
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    rmSync(`${dbPath}${suffix}`, { force: true });
  // Telemetry is off and no environment is read: this demonstration cannot use or send credentials.
  const telemetry =
    getTelemetry() ??
    initTelemetry({ enabled: false, tracesSampleRate: 0, environment: "demo", release: "demo" });
  const scenarioFile = (id: string): LoadedScenario =>
    loadScenarioFile(join(root, "benchmarks", "scenarios", `${id}.json`), root);
  const base = scenarioFile(BASE_ID);
  const control = scenarioFile(`${BASE_ID}-control`);
  const crossProject = scenarioFile("cross-project-id-format");
  const db = Db.open({ path: dbPath });
  const target: ReplayTarget = {
    provider: PROVIDER,
    modelName: MODEL,
    mode: "simulated",
    budgets: effectiveBudgets(base.scenario.budgets),
  };
  const model = (scenarioId: string, key: string, profile: ModelProfile = AUDIT_PROFILE) =>
    createStochasticModel({
      scenarioId,
      seed: options.seed,
      key,
      failures: false,
      profile,
      pull: PULL,
    });
  const tempParent = options.tempParent;
  const common = { telemetry, resultsDb: db, ...(tempParent !== undefined ? { tempParent } : {}) };

  try {
    rule(out, "=");
    out("CONTEXT GUARDS: protecting the context an agent receives");
    out(
      "EVERYTHING BELOW IS SIMULATED. The model is a seeded random program that reads its context. No network, no API key,",
    );
    out(
      "no Sentry. The numbers show the mechanism. They do not measure a real model or the accuracy of any guard.",
    );
    out(
      `Seed ${options.seed}. Guards are deterministic rules with no model call. Demo database: ${basename(dbPath)}`,
    );
    out(
      "Demonstration seed: the default (1) is illustrative. It was chosen after exploratory runs of seeds 1 to 7, and other seeds give other outcomes (3 and 7 give evidence_conflicting for the evidence scenario). It is not a benchmark seed and the benchmark never uses demonstration seeds.",
    );
    rule(out, "=");

    // ---- Step 1: history, produced by the real pipeline. ----
    out("");
    out("STEP 1. Replay history, produced by the real investigation pipeline (SIMULATED runs)");
    let sourceRunId: string | undefined;
    for (
      let attempt = 1;
      attempt <= MAX_SOURCE_ATTEMPTS && sourceRunId === undefined;
      attempt += 1
    ) {
      const run = await runScenario({
        ...common,
        loaded: base,
        model: model(BASE_ID, `source-${attempt}`),
        provider: PROVIDER,
        modelName: MODEL,
        mode: "simulated",
      });
      if (run.verdict.result === "FAIL" && run.agent.outcomeClass === "semantic_failure")
        sourceRunId = run.agent.runId;
    }
    if (sourceRunId === undefined)
      throw new DemoError("No failing original run was found. Try another --seed.");
    const source = loadHistoricalSource({
      resultsDb: db,
      loaded: base,
      runId: sourceRunId,
      target,
    }).source;
    const ranking = rankCandidates({
      items: source.items,
      taskProject: base.scenario.context.project,
      metadata: metadataFromCorpus(base.scenario.context.items),
      referenceTime:
        base.scenario.context.items
          .map((i) => i.createdAt ?? "")
          .sort()
          .at(-1) ?? source.finishedAt,
      failedObservations: source.failedObservations,
    });
    const suspects = ranking.candidates.filter((c) => c.score >= 0.3).slice(0, 2);
    if (suspects.length < 2) throw new DemoError("The ranking found no pair to test.");
    const store = new SqliteInvestigationStore(db);
    const history: string[] = [];
    const investigate = async (
      tag: string,
      conditions: readonly ConditionSpec[],
      reps: number,
    ): Promise<string> => {
      const r = await conductInvestigation({
        ...common,
        loaded: base,
        sourceRunId: sourceRunId as string,
        target,
        conditions,
        repetitions: reps,
        seed: `${options.seed}-${tag}`,
        maxTotalRequests: conditions.length * reps * target.budgets.maxModelCalls,
        createModel: (run) => model(BASE_ID, `${tag}-${run.index}`),
        sink: createStoreSink(store),
      });
      history.push(r.investigationId);
      out(
        `  ${tag}: ${r.report.conclusion.replaceAll("_", " ")} (${reps} fresh runs of each of ${conditions?.length ?? 0} conditions)`,
      );
      return r.investigationId;
    };
    const removals = [
      { id: "baseline", spec: { type: "baseline" as const } },
      ...suspects.map((c, i) => ({
        id: `remove-${i + 1}`,
        spec: { type: "remove" as const, revisionId: c.revisionId },
      })),
    ];
    const first = await investigate("history-a", removals, options.historyRepetitions);
    const second = await investigate("history-b", removals, options.historyRepetitions);
    const best = [
      ...(
        store.get(first)?.report?.body as {
          interventions: {
            targetRevisionId?: string;
            semantic: { effectPp?: number };
            evidence: string;
          }[];
        }
      ).interventions,
    ]
      .filter(
        (i) => i.evidence === "improvement_supported" || i.evidence === "improvement_uncertain",
      )
      .sort(
        (a, b) => (b.semantic.effectPp ?? -Infinity) - (a.semantic.effectPp ?? -Infinity),
      )[0]?.targetRevisionId;
    const third = await investigate(
      "history-c",
      [
        { id: "baseline", spec: { type: "baseline" as const } },
        {
          id: "replace-1",
          spec: {
            type: "replace" as const,
            revisionId: best ?? (suspects[0]?.revisionId as string),
            replacement: OPERATOR_CORRECTION,
          },
        },
        { id: "add-1", spec: { type: "add" as const, item: OPERATOR_REMINDER } },
      ],
      Math.max(10, Math.round(options.historyRepetitions * 0.6)),
    );
    const all = loadGuardEvidence(db);
    const of = (...ids: string[]): InterventionEvidence[] =>
      all.filter((e) => ids.includes(e.investigationId));
    const evidence = {
      none: [] as InterventionEvidence[],
      full: of(first, second, third),
      single: of(first),
      replaceAdd: of(third),
    };
    out(
      `  ${all.length} replay results are available to the guards. Each guard re-checks them before use.`,
    );

    // ---- Step 2: scenarios. ----
    const lax = { supersededPolicy: "include" as const, validityPolicy: "include" as const };
    const superseded = variant(base, "guard-demo-superseded", "scn_gdsupers1", (d) => {
      d.selection = lax;
      d.context.items = d.context.items.map((i) =>
        i.itemId === "mem-u02" ? { ...i, supersededBy: "mem-u03" } : i,
      );
    });
    const expired = variant(base, "guard-demo-expired", "scn_gdexpire1", (d) => {
      d.selection = lax;
      d.context.items = d.context.items.map((i) =>
        i.itemId === "mem-u02" ? { ...i, validUntil: "2026-03-01T00:00:00.000Z" } : i,
      );
    });
    interface Plan {
      readonly id: string;
      readonly title: string;
      readonly problem: string;
      readonly loaded: LoadedScenario;
      readonly profile: ModelProfile;
      readonly evidence: InterventionEvidence[];
      readonly evidenceLabel: string;
    }
    const plans: Plan[] = [
      {
        id: "superseded",
        title: "Explicitly superseded memory",
        problem:
          "a memory that its own metadata marks as superseded is still delivered (the selection policy lets superseded items through)",
        loaded: superseded,
        profile: AUDIT_PROFILE,
        evidence: evidence.none,
        evidenceLabel: "no replay evidence",
      },
      {
        id: "expired",
        title: "Expired memory",
        problem: "a memory whose validity window ended before this run is still delivered",
        loaded: expired,
        profile: AUDIT_PROFILE,
        evidence: evidence.none,
        evidenceLabel: "no replay evidence",
      },
      {
        id: "cross-project",
        title: "Cross-project contamination",
        problem: "a memory from another project's namespace was retrieved into this task",
        loaded: crossProject,
        profile: IDENTIFIER_PROFILE,
        evidence: evidence.full,
        evidenceLabel: "replay history exists, for a different task",
      },
      {
        id: "ambiguous",
        title: "Contradictory memories, nothing settles it",
        problem:
          "two memories name different conventions for the same thing, and there is no replay history",
        loaded: base,
        profile: AUDIT_PROFILE,
        evidence: evidence.none,
        evidenceLabel: "no replay evidence",
      },
      {
        id: "evidence",
        title: "Contradictory memories, settled by repeated evidence",
        problem:
          "the same contradiction, with repeated replay investigations of this exact context",
        loaded: base,
        profile: AUDIT_PROFILE,
        evidence: evidence.full,
        evidenceLabel: "3 stored investigations",
      },
      {
        id: "replacement",
        title: "Evidence favors replacing, not deleting",
        problem: "the only replay evidence is about replacing a memory and adding context",
        loaded: base,
        profile: AUDIT_PROFILE,
        evidence: evidence.replaceAdd,
        evidenceLabel: "1 replace/add investigation",
      },
      {
        id: "insufficient",
        title: "Insufficient evidence",
        problem:
          "only one removal investigation exists, and the guard needs repeated, agreeing ones",
        loaded: base,
        profile: AUDIT_PROFILE,
        evidence: evidence.single,
        evidenceLabel: "1 removal investigation",
      },
      {
        id: "clean",
        title: "A clean context",
        problem: "nothing is wrong; the guards must leave the context alone",
        loaded: control,
        profile: AUDIT_PROFILE,
        evidence: evidence.full,
        evidenceLabel: "replay history exists, but the memories have changed",
      },
    ];

    out("");
    out(
      `STEP 2. The same task and context under NoGuard, BasicGuard and EnhancedGuard (${options.samples} simulated run(s) each, with the same random streams for every guard)`,
    );
    const provenance = new SqliteProvenanceStore(db);
    const reports: ScenarioReport[] = [];
    for (const [index, plan] of plans.entries()) {
      const guards: [Cell["mode"], ContextGuard][] = [
        ["none", createNoGuard(resolvePolicy("none"))],
        ["basic", createBasicGuard(resolvePolicy("basic"))],
        ["enhanced", createEnhancedGuard(resolvePolicy("enhanced"), plan.evidence)],
      ];
      const cells: Cell[] = [];
      for (const [mode, guard] of guards) {
        const verdicts: string[] = [];
        let first: Cell | undefined;
        for (let k = 0; k < options.samples; k += 1) {
          const run = await runScenario({
            ...common,
            loaded: plan.loaded,
            model: model(BASE_ID, `guard-${plan.id}-${k}`, plan.profile),
            provider: PROVIDER,
            modelName: MODEL,
            mode: "simulated",
            guard: { guard, now: NOW },
          });
          verdicts.push(run.verdict.result);
          if (k === 0) {
            const snapshotId = run.agent.context?.snapshotId;
            const delivered =
              snapshotId === undefined
                ? []
                : (provenance.getSnapshot(snapshotId)?.included.map((e) => e.revisionId) ?? []);
            first = {
              mode,
              result: run.agent.guard as GuardResult,
              verdicts,
              deliveredIds: delivered,
              runId: run.agent.runId,
            };
          }
        }
        cells.push(first as Cell);
      }
      reports.push({
        id: plan.id,
        title: plan.title,
        problem: plan.problem,
        evidenceLabel: plan.evidenceLabel,
        cells,
      });
      printScenario(index + 1, plans.length, plan, cells, options.verbose, out);
    }

    // ---- Step 3: summary, preservation, overhead. ----
    out("");
    rule(out, "=");
    out("SUMMARY (SIMULATED; a few runs per cell show what happened. They are not a rate)");
    out(`${pad("scenario", 16)}${pad("NoGuard", 26)}${pad("BasicGuard", 26)}EnhancedGuard`);
    for (const r of reports) {
      const cell = (c: Cell | undefined): string =>
        c === undefined
          ? ""
          : `${c.deliveredIds.length} items, -${c.result.summary.reductionPct}%, ${verdictText(c)}`;
      out(
        `${pad(r.id, 16)}${pad(cell(r.cells[0]), 26)}${pad(cell(r.cells[1]), 26)}${cell(r.cells[2])}`,
      );
    }
    const clean = reports.find((r) => r.id === "clean");
    const unchanged = clean?.cells.every((c) => !c.result.summary.payloadChanged) === true;
    out(
      `Clean context preserved in every mode: ${unchanged ? "yes (payload byte for byte unchanged)" : "NO"}`,
    );
    const optional = reports.filter((r) =>
      r.cells.some((c) => c.result.summary.allContextExcluded),
    );
    out(`Runs where a guard removed all optional context: ${optional.length}`);

    // Observed overhead: the real retrieval and assembly, then each guard evaluated repeatedly.
    const preview = await previewContext(plans[4]?.loaded.scenario as Scenario);
    const input: GuardInput = {
      runId: "bench",
      executionMode: "simulated",
      project: base.scenario.context.project,
      now: NOW,
      retrieval: preview.retrieval,
      baseline: preview.snapshot,
      taskHash: source.taskHash,
    };
    const overhead: Record<
      string,
      { medianMs: number; p95Ms: number; meanMs: number; samples: number }
    > = {};
    for (const [mode, guard] of [
      ["none", createNoGuard(resolvePolicy("none"))],
      ["basic", createBasicGuard(resolvePolicy("basic"))],
      ["enhanced", createEnhancedGuard(resolvePolicy("enhanced"), evidence.full)],
    ] as const) {
      const times: number[] = [];
      for (let i = 0; i < 120; i += 1) {
        const t0 = performance.now();
        await runGuard(guard, input);
        times.push(performance.now() - t0);
      }
      const measured = times.slice(20); // the first evaluations are warm-up
      overhead[mode] = {
        medianMs: round2(median(measured)),
        p95Ms: round2(percentile(measured, 0.95)),
        meanMs: round2(measured.reduce((a, b) => a + b, 0) / measured.length),
        samples: measured.length,
      };
    }
    out(
      "Observed guard overhead on this machine, per evaluation of a 4-item context (100 samples, warm):",
    );
    for (const [mode, o] of Object.entries(overhead))
      out(`  ${pad(mode, 9)} median ${o.medianMs} ms, 95th percentile ${o.p95Ms} ms`);
    out("  These are measurements of synthetic fixtures. They are not performance targets.");
    rule(out, "=");

    db.close();
    // ---- Step 4: reopen the database and read the stored guard records back. ----
    const reopened = Db.open({ path: dbPath });
    let stored: StoredGuardExecution[] = [];
    try {
      const guardStore = new SqliteGuardStore(reopened);
      stored = reports
        .flatMap((r) => r.cells.map((c) => guardStore.getForRun(c.runId)))
        .filter((x): x is StoredGuardExecution => x !== undefined);
      out(
        `STEP 3. Reopened the database: ${stored.length} of ${reports.length * 3} guard records read back from disk, each with its policy hash and decisions.`,
      );
      if (stored.length !== reports.length * 3)
        throw new DemoError("A guard record was not stored.");
      const first = reports[0]?.cells;
      if (first !== undefined) {
        const diff = guardStore
          .compare(
            guardStore.getForRun(first[0]?.runId ?? "")?.executionId ?? "",
            guardStore.getForRun(first[1]?.runId ?? "")?.executionId ?? "",
          )
          .filter((d) => d.a?.action !== d.b?.action);
        out(
          `  Comparing NoGuard with BasicGuard on the "${reports[0]?.id}" input: ${diff.length} item(s) treated differently (${diff.map((d) => d.revisionId).join(", ")}).`,
        );
      }
    } finally {
      reopened.close();
    }

    const exported: GuardDemoExport = {
      schemaVersion: GUARD_DEMO_EXPORT_VERSION,
      label: "SIMULATED",
      seed: options.seed,
      policyVersion: resolvePolicy("basic").version,
      scenarios: reports.map((r) => ({
        id: r.id,
        title: r.title,
        evidence: r.evidenceLabel,
        modes: r.cells.map((c) => ({
          mode: c.mode,
          configHash: c.result.configHash,
          verifierVerdicts: c.verdicts,
          summary: c.result.summary,
          decisions: c.result.decisions,
          recommendations: c.result.recommendations,
        })),
      })),
    };
    const private_ = [
      OPERATOR_CORRECTION.content,
      OPERATOR_REMINDER.content,
      ...base.scenario.context.items.map((i) => i.content),
      ...crossProject.scenario.context.items.map((i) => i.content),
    ];
    const problems = exportProblems(exported, private_);
    if (problems.length > 0)
      throw new DemoError(`The export is not clean: ${problems.slice(0, 3).join("; ")}`);
    if (options.exportPath !== undefined) {
      mkdirSync(dirname(options.exportPath), { recursive: true });
      writeFileSync(options.exportPath, `${JSON.stringify(exported, null, 2)}\n`, "utf8");
      out(
        `  Sanitized JSON export (decisions, reason codes, counts, recommendations; no memory text): ${basename(options.exportPath)}`,
      );
    }
    out(
      "What this shows: deterministic guards, their decisions, the evidence behind them, and advice for a person. What it does not show:",
    );
    out(
      "how any real model behaves, or how accurate a guard is. That needs the P7 benchmark. No memory was edited or deleted.",
    );
    return { scenarios: reports, historyInvestigations: history, overhead, export: exported };
  } finally {
    if (db.isOpen) db.close();
    void telemetry;
  }
}

function printScenario(
  n: number,
  total: number,
  plan: { id: string; title: string; problem: string; evidenceLabel: string },
  cells: readonly Cell[],
  verbose: boolean,
  out: (line: string) => void,
): void {
  const [none, basic, enhanced] = cells as [Cell, Cell, Cell];
  const changed = (c: Cell): GuardDecision[] =>
    c.result.decisions.filter((d) => d.action !== "allow");
  out("");
  out(`[${n}/${total}] ${plan.title}   (evidence: ${plan.evidenceLabel})`);
  out(`  Problem:  ${plan.problem}`);
  const affected = [...new Set([...changed(basic), ...changed(enhanced)].map((d) => d.revisionId))];
  out(
    `  Affected: ${affected.length === 0 ? "none: no rule found a concern" : affected.join(", ")}`,
  );
  out(`  Context before any guard: ${none.deliveredIds.join(", ")}`);
  for (const [label, c] of [
    ["NoGuard", none],
    ["BasicGuard", basic],
    ["EnhancedGuard", enhanced],
  ] as const) {
    const s = c.result.summary;
    const acts = changed(c).map((d) => `${ACTION(d)} ${d.revisionId} [${d.reasonCode}]`);
    out(
      `  ${pad(label, 14)} ${acts.length === 0 ? "delivers everything unchanged" : acts.join("; ")}  ->  ${c.deliveredIds.length} items, payload -${s.reductionPct}%, verifier ${verdictText(c)}`,
    );
  }
  const top = changed(enhanced)[0] ?? changed(basic)[0];
  if (top !== undefined)
    out(`  Why:      ${top.evidence[0]?.summary ?? "see the decision evidence"}`);
  const supporting = enhanced.result.decisions.flatMap((d) =>
    d.evidence.filter((e) => e.kind === "investigation"),
  );
  if (supporting.length > 0) {
    const e = supporting[0];
    const d = e?.details;
    out(
      `  Evidence: ${supporting.length} replay result(s)${d?.["effectPp"] === undefined ? "" : `, e.g. effect ${d["effectPp"]} pp [${d["lowPp"]}, ${d["highPp"]}] with ${d["conclusivePerSide"]} conclusive runs per side`}`,
    );
  }
  const notes = enhanced.result.decisions
    .flatMap((d) =>
      d.evidence.filter((e) => e.kind === "policy" && e.details?.["reason"] !== undefined),
    )
    .slice(0, 1);
  for (const note of notes) out(`  Evidence set aside: ${note.summary}`);
  const rec = [...enhanced.result.recommendations, ...basic.result.recommendations].find(
    (r) => r.type !== "no_action",
  );
  out(
    `  Next:     ${rec === undefined ? "nothing to do" : `${rec.suggestedAction}${rec.requiresApproval ? "  (needs a person's approval)" : ""}`}`,
  );
  if (verbose) {
    for (const [label, c] of [
      ["BasicGuard", basic],
      ["EnhancedGuard", enhanced],
    ] as const) {
      out(
        `  -- ${label} in detail (policy ${c.result.policyVersion}, config ${c.result.configHash.slice(0, 12)}, ${c.result.summary.latencyMs} ms)`,
      );
      const s = c.result.summary;
      out(
        `     evaluated ${s.evaluated}: allow ${s.allowed}, warn ${s.warned}, demote ${s.demoted}, exclude ${s.excluded}; upstream-excluded ${s.upstreamExcluded}; conflicts ${s.conflicts}, ambiguities ${s.ambiguities}; evidence used ${s.evidenceUsed}, set aside ${s.evidenceRejected}; payload ${s.originalPayloadChars} -> ${s.finalPayloadChars} chars`,
      );
      for (const d of c.result.decisions) {
        out(
          `     ${pad(ACTION(d), 8)}${pad(d.revisionId, 12)} ${pad(d.reasonCode, 30)} stage ${d.stage}, position ${d.originalPosition ?? "-"} -> ${d.finalPosition ?? "removed"}${d.overrideUsed ? ", override used" : ""}${d.overrideRejected ? ", override rejected" : ""}`,
        );
        for (const e of d.evidence)
          out(`         - ${e.summary}${e.ref === undefined ? "" : ` [${e.ref}]`}`);
      }
      for (const u of c.result.upstream)
        out(`     upstream ${u.stage}: ${u.revisionId} (${u.reason})`);
      for (const r of c.result.recommendations) {
        out(`     advice: ${r.title}`);
        out(`         ${r.explanation}`);
        out(`         limits: ${r.limitations.join(" ")}`);
      }
    }
  }
}

/** Reopens the guard demo database and prints what was stored. */
export function inspectGuardDemo(options: {
  dbPath: string;
  root: string;
  out: (line: string) => void;
}): { executions: number } {
  const dbPath = assertDemoDatabasePath(options.dbPath, options.root);
  const db = Db.open({ path: dbPath });
  try {
    const rows = db.all(
      "SELECT execution_id, run_id, mode, execution_mode, policy_name, policy_version, config_hash, payload_changed, evaluated, excluded, warned, reduction_pct FROM guard_executions ORDER BY created_at, execution_id",
    );
    options.out("STORED GUARD EXECUTIONS (reopened from disk; SIMULATED)");
    const store = new SqliteGuardStore(db);
    for (const r of rows) {
      const full = store.get(String(r["execution_id"]));
      options.out(
        `  ${pad(String(r["mode"]), 9)} ${pad(String(r["policy_version"]), 16)} config ${String(r["config_hash"]).slice(0, 12)}  evaluated ${String(r["evaluated"])}, warned ${String(r["warned"])}, excluded ${String(r["excluded"])}, payload -${String(r["reduction_pct"])}%  decisions ${full?.decisions.length ?? 0}, advice ${full?.recommendations.length ?? 0}`,
      );
    }
    return { executions: rows.length };
  } finally {
    db.close();
  }
}
