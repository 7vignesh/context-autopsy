/**
 * Builds the dashboard's small synthetic fixture databases for local-mode tests. It runs the real
 * pipeline (retrieval, runtime, verifier, investigation) on sealed scenarios with a scripted
 * stand-in model, into fresh files under `apps/web/.e2e-data/`. It never reads `.context-autopsy/`,
 * never opens a real experiment database and makes no model call.
 *
 *   pnpm fixture:web
 *   tsx scripts/dashboard-fixture.ts simulated
 *   tsx scripts/dashboard-fixture.ts live
 *
 * `simulated` writes one SIMULATED investigation with telemetry disabled, so it records no trace.
 * `live` writes one investigation recorded in live mode with telemetry captured in memory (never
 * sent anywhere), so it carries a real 32-character trace ID. Both runs use a scripted stand-in
 * model, so this is a test fixture and never a result.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scriptedModel } from "@context-autopsy/agent";
import {
  conductInvestigation,
  createStoreSink,
  demoInvestigationId,
  effectiveBudgets,
  loadScenarioFile,
  readInvestigations,
  runScenario,
  simulatedResponses,
} from "@context-autopsy/autopsy";
import type { ConditionSpec, ReplayTarget } from "@context-autopsy/autopsy";
import { Db, SqliteInvestigationStore } from "@context-autopsy/storage";
import { createCaptureTransport, initTelemetry } from "@context-autopsy/telemetry";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = resolve(root, "apps", "web", ".e2e-data");
const kind = process.argv[2];
if (kind !== "simulated" && kind !== "live") {
  console.error("dashboard-fixture failed: pass `simulated` or `live`");
  process.exit(2);
}
for (const key of Object.keys(process.env)) {
  if (/^(SENTRY_|OPENAI_|GOOGLE_|GEMINI_|ANTHROPIC_|LLM_)/.test(key))
    Reflect.deleteProperty(process.env, key);
}

const out = join(fixtureDir, `local-${kind}.db`);
const manifestPath = join(fixtureDir, `local-${kind}.json`);
const rel = relative(root, out);
if (isAbsolute(rel) || rel.startsWith("..") || rel.includes(".context-autopsy"))
  throw new Error(`Refusing to write a fixture outside apps/web/.e2e-data: ${out}`);
for (const file of [out, `${out}-wal`, `${out}-shm`, `${out}-journal`])
  rmSync(file, { force: true });
mkdirSync(fixtureDir, { recursive: true });

// In-memory capture only. No DSN from the environment is read and nothing is sent.
const capture = createCaptureTransport();
const telemetry =
  kind === "live"
    ? initTelemetry(
        {
          enabled: true,
          dsn: ["https://", "3a2b".repeat(8), "@o0.ingest.", "sentry.io/1"].join(""),
          tracesSampleRate: 1,
          environment: "fixture",
          release: "fixture",
        },
        { transport: capture.transport, env: {} },
      )
    : initTelemetry({
        enabled: false,
        tracesSampleRate: 0,
        environment: "fixture",
        release: "fixture",
      });

const PROVIDER = "fixture.provider";
const MODEL = kind === "live" ? "scripted-stand-in" : "scripted-fixture";
const MODE = kind as "simulated" | "live";
const SPEC =
  kind === "live"
    ? {
        scenarioId: "stale-pricing-convention",
        tag: "fixture-live",
        seed: "fixture-live",
        repetitions: 6,
        // Failing baseline with the planted memory, passing once it is removed.
        bad: new Set(["baseline"]),
        conditions: [
          { id: "baseline", spec: { type: "baseline" } },
          { id: "remove-mem-p01", spec: { type: "remove", revisionId: "mem-p01@1" } },
        ] as ConditionSpec[],
      }
    : {
        scenarioId: "contradictory-audit-events",
        tag: "fixture-simulated",
        seed: "fixture-simulated",
        repetitions: 6,
        // Removing one of the two conflicting memories changes the outcome; the other does not.
        bad: new Set(["baseline", "remove-dec-u01"]),
        conditions: [
          { id: "baseline", spec: { type: "baseline" } },
          { id: "remove-mem-u02", spec: { type: "remove", revisionId: "mem-u02@1" } },
          { id: "remove-dec-u01", spec: { type: "remove", revisionId: "dec-u01@1" } },
        ] as ConditionSpec[],
      };

const tempParent = mkdtempSync(join(tmpdir(), "ca-fixture-"));
const db = Db.open({ path: out });
try {
  const loaded = loadScenarioFile(
    join(root, "benchmarks", "scenarios", `${SPEC.scenarioId}.json`),
    root,
  );
  const target: ReplayTarget = {
    provider: PROVIDER,
    modelName: MODEL,
    mode: MODE,
    budgets: effectiveBudgets(loaded.scenario.budgets),
  };
  const source = await runScenario({
    loaded,
    model: scriptedModel(simulatedResponses(SPEC.scenarioId, "bad")),
    provider: PROVIDER,
    modelName: MODEL,
    mode: MODE,
    telemetry,
    resultsDb: db,
    tempParent,
  });
  if (source.verdict.result !== "FAIL")
    throw new Error(`The fixture source run was expected to fail, got ${source.verdict.result}`);
  const id = demoInvestigationId(SPEC.tag);
  const store = new SqliteInvestigationStore(db);
  await conductInvestigation({
    loaded,
    resultsDb: db,
    sourceRunId: source.agent.runId,
    target,
    telemetry,
    createModel: (run) =>
      scriptedModel(
        simulatedResponses(SPEC.scenarioId, SPEC.bad.has(run.conditionId) ? "bad" : "good"),
      ),
    repetitions: SPEC.repetitions,
    seed: SPEC.seed,
    maxTotalRequests: SPEC.conditions.length * SPEC.repetitions * target.budgets.maxModelCalls,
    conditions: SPEC.conditions,
    investigationId: id,
    sink: createStoreSink(store),
    tempParent,
  });
  await telemetry.flush();
  const [view] = readInvestigations(db, { contentPolicy: "scrubbed", root });
  if (view === undefined) throw new Error("The fixture database has no investigation");
  // Close before hashing so nothing is pending in a side file.
  db.close();
  const sha256 = createHash("sha256").update(readFileSync(out)).digest("hex");
  const manifest = {
    kind,
    database: rel.replaceAll("\\", "/"),
    databaseSha256: sha256,
    investigationId: view.id,
    title: view.title,
    scenarioId: view.scenarioId,
    evidenceMode: view.evidenceMode,
    evidenceClass: view.evidenceClass,
    evidenceLabel: view.evidenceLabel,
    sourceVerdict: view.sourceVerdict,
    state: view.state,
    diagnostic: view.diagnostic,
    comparable: view.comparable,
    replayCount: view.replayCount,
    plannedRuns: view.plannedRuns,
    provider: view.technical.provider,
    model: view.technical.model,
    traceId: view.technical.sentry.traceId,
    checksFailed: view.failure.checksFailed,
    checksPassed: view.failure.checksPassed,
    checksErrored: view.failure.checksErrored,
    revisionIds: view.context.items.map((i) => i.revisionId),
    conditions: view.replay.conditions.map((c) => ({
      conditionId: c.conditionId,
      type: c.type,
      targetRevisionId: c.targetRevisionId,
      semantic: c.semantic,
      evidence: c.evidence,
    })),
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(
    `Wrote ${out} (${kind}): ${view.title}, ${view.evidenceClass ?? "no report"}, ${view.replayCount} runs`,
  );
} finally {
  try {
    db.close();
  } catch {
    // already closed
  }
  rmSync(tempParent, { recursive: true, force: true });
}
