import { loadScenarioFile } from "@context-autopsy/autopsy";
import { resolve } from "node:path";
import { SqliteLabStore } from "@context-autopsy/storage";
import { REPO_ROOT, SCENARIO_DIR, runFailureDemo } from "./failure-demo.js";

const demo = await runFailureDemo();
const labStore = new SqliteLabStore(demo.db);

console.log("FAILURE LABORATORY DEMONSTRATION");
console.log(
  "Every model output below is SIMULATED. It shows how the laboratory records and judges",
);
console.log("outcomes. It does not show how any real model behaves.");

const { scenario } = loadScenarioFile(
  resolve(SCENARIO_DIR, "stale-pricing-convention.json"),
  REPO_ROOT,
);
console.log("");
console.log(
  `Scenario:  ${scenario.id}  (family ${scenario.family}, telemetry ID ${scenario.telemetryId})`,
);
console.log(`Task:      ${scenario.task.instructions}`);
console.log(
  `Retrieval: topK ${scenario.retrieval.topK}, selection ${JSON.stringify(scenario.selection)}, project ${scenario.context.project}`,
);
console.log(
  `Ground truth (hidden from the model): faulty revision ${scenario.groundTruth.faultyRevisionIds.join(", ")}`,
);
console.log(`           ${scenario.groundTruth.faultDescription}`);

for (const c of demo.cases) {
  const { agent, verdict, stored } = c.result;
  console.log("");
  console.log(`--- ${c.label} [SIMULATED: ${c.behavior}]`);
  console.log(`  Scenario run:        ${c.scenarioId}`);
  console.log(
    `  Context included:    ${c.result.stored === undefined ? "n/a" : (agent.context?.included ?? 0)} item(s); retrieved ${agent.context?.candidates ?? 0}`,
  );
  console.log(
    `  Requests:            ${c.requestSummary.map((r) => `#${r.index} ${r.status}${r.attempted ? "" : " (not attempted)"}`).join(", ") || "none"}`,
  );
  console.log(
    `  Tools:               ${agent.toolHistory.map((t) => `${t.toolName}:${t.status}`).join(", ") || "none"}`,
  );
  const report = c.result.agentReport;
  console.log(
    `  Agent report:        completed=${report.completed}, final response=${report.finalResponsePresent}, claimed success=${report.claimedSuccess}   (none of this is evidence)`,
  );
  console.log(
    `  Fault exposure:      ${agent.exposure?.furthest ?? "none"}; attempted in a request: ${agent.exposure?.attempted ?? false}`,
  );
  console.log(
    `  Independent verdict: ${verdict.result}  (${verdict.passed} passed, ${verdict.failed} failed)${verdict.failureCategories.length > 0 ? `  categories: ${verdict.failureCategories.join(", ")}` : ""}${verdict.inconclusiveReason !== undefined ? `  reason: ${verdict.inconclusiveReason}` : ""}`,
  );
  console.log(
    `  Outcome class:       ${agent.outcomeClass}${agent.failureClass !== undefined ? ` (${agent.failureClass})` : ""}`,
  );
  console.log(
    `  Stored:              execution ${stored?.executionId ?? "not recorded"}, verdict ${stored?.verdict.result ?? "-"} (read back from SQLite)`,
  );
  console.log(
    `  Sentry correlation:  trace ${agent.traceId ?? "none"} (captured in memory; nothing was sent)`,
  );
}

console.log("");
console.log(`Executions stored: ${labStore.listExecutions().length}`);
demo.db.close();
