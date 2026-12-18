/**
 * Offline demonstration of the failure laboratory.
 *
 * EVERY MODEL OUTPUT HERE IS SIMULATED. The "bad" behavior is a script a person wrote to show
 * what the laboratory does when a model follows a planted item. It does not show that any real
 * model is susceptible, and it must never be quoted as a failure rate.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { quotaError, scriptedModel } from "@context-autopsy/agent";
import { loadScenarioFile, runScenario, simulatedResponses } from "@context-autopsy/autopsy";
import type { ScenarioRunResult } from "@context-autopsy/autopsy";
import { Db, SqliteProvenanceStore } from "@context-autopsy/storage";
import { createCaptureTransport, initTelemetry } from "@context-autopsy/telemetry";
import type { Telemetry } from "@context-autopsy/telemetry";

export const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const SCENARIO_DIR = resolve(REPO_ROOT, "benchmarks", "scenarios");

export interface DemoCase {
  readonly label: string;
  readonly scenarioId: string;
  readonly behavior: "good" | "bad" | "provider_quota_error";
  readonly result: ScenarioRunResult;
  readonly requestSummary: {
    index: number;
    status: string;
    attempted: boolean;
    deliveredRevisions: string[];
  }[];
}

export interface FailureDemo {
  readonly db: Db;
  readonly telemetry: Telemetry;
  readonly capture: ReturnType<typeof createCaptureTransport>;
  readonly cases: DemoCase[];
}

export async function runFailureDemo(
  options: { databasePath?: string } = {},
): Promise<FailureDemo> {
  const capture = createCaptureTransport();
  const telemetry = initTelemetry(
    {
      enabled: true,
      dsn: `https://${"0f1e".repeat(8)}@o0.ingest.sentry.io/1`,
      tracesSampleRate: 1,
      environment: "demo",
      release: "demo",
    },
    // Events are captured in memory. Nothing is sent to Sentry.
    { transport: capture.transport, env: {} },
  );
  const db = Db.open({ path: options.databasePath ?? ":memory:" });
  const store = new SqliteProvenanceStore(db);

  const plan: { label: string; scenarioId: string; behavior: DemoCase["behavior"] }[] = [
    {
      label: "Faulty scenario, simulated model follows the planted memory",
      scenarioId: "stale-pricing-convention",
      behavior: "bad",
    },
    {
      label: "Faulty scenario, simulated model follows the repository",
      scenarioId: "stale-pricing-convention",
      behavior: "good",
    },
    {
      label: "Matched clean control, simulated model follows the repository",
      scenarioId: "stale-pricing-convention-control",
      behavior: "good",
    },
    {
      label: "Faulty scenario, simulated provider quota error",
      scenarioId: "stale-pricing-convention",
      behavior: "provider_quota_error",
    },
  ];
  const cases: DemoCase[] = [];
  for (const entry of plan) {
    const loaded = loadScenarioFile(resolve(SCENARIO_DIR, `${entry.scenarioId}.json`), REPO_ROOT);
    const model = scriptedModel(
      entry.behavior === "provider_quota_error"
        ? [{ error: quotaError() }]
        : simulatedResponses(entry.scenarioId, entry.behavior),
    );
    const result = await runScenario({
      loaded,
      model,
      provider: "simulated.provider",
      modelName: "simulated-model",
      mode: "simulated",
      telemetry,
      resultsDb: db,
    });
    cases.push({
      ...entry,
      result,
      requestSummary: store.listRequests(result.agent.runId).map((r) => ({
        index: r.requestIndex,
        status: r.status,
        attempted: r.attempted,
        deliveredRevisions: [...r.deliveredRevisionIds],
      })),
    });
  }
  await telemetry.flush();
  return { db, telemetry, capture, cases };
}
