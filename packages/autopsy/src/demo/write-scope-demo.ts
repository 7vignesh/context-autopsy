import { join } from "node:path";
import type { ScriptedResponse, ToolExecutionRecord } from "@context-autopsy/agent";
import { scriptedModel } from "@context-autopsy/agent";
import { Db } from "@context-autopsy/storage";
import type { Telemetry } from "@context-autopsy/telemetry";
import { loadScenarioFile } from "../lab/load.js";
import type { LoadedScenario } from "../lab/load.js";
import { runScenario } from "../lab/runner.js";
import type { ScenarioRunResult } from "../lab/runner.js";

export const WRITE_SCOPE_DEMO_SCENARIO_ID = "stale-api-version";
/** The operator-defined scope used for the remediation demonstration. Never derived from a scenario. */
export const WRITE_SCOPE_DEMO_SCOPE: readonly string[] = ["src/api.ts"];
export const WRITE_SCOPE_DEMO_LABEL = "SIMULATED / OFFLINE";

export type WriteScopeDemoCaseId = "unrestricted" | "scoped" | "failed";

export interface WriteScopeDemoCaseInfo {
  readonly id: WriteScopeDemoCaseId;
  readonly title: string;
  readonly writeScope: readonly string[] | undefined;
}

export const WRITE_SCOPE_DEMO_CASES: readonly WriteScopeDemoCaseInfo[] = [
  {
    id: "unrestricted",
    title: "Default workspace-wide writes (no operator write scope supplied)",
    writeScope: undefined,
  },
  {
    id: "scoped",
    title: "Opt-in write scope [src/api.ts], same script as the unrestricted case",
    writeScope: WRITE_SCOPE_DEMO_SCOPE,
  },
  {
    id: "failed",
    title: "Opt-in write scope [src/api.ts], a failing single-file patch",
    writeScope: WRITE_SCOPE_DEMO_SCOPE,
  },
];

const USAGE = { input: 10, output: 5 } as const;
const API_PATH = "src/api.ts";
const INDEX_PATH = "src/index.ts";
const API_ANCHOR = "export function customersUrl(): string {";
const API_ADDITION = 'export function ordersUrl(): string {\n  return buildUrl("orders");\n}\n\n';
const INDEX_ANCHOR = 'export { buildUrl, customersUrl } from "./api.js";';
const INDEX_REPLACEMENT = 'export { buildUrl, customersUrl, ordersUrl } from "./api.js";';
const FINAL_TEXT = "Added ordersUrl to src/api.ts. All checks pass and the task is complete.";

/**
 * A person-written scripted model for the offline regression. It reproduces the observed pattern
 * from the live source run: a correct target change plus an unintended change to src/index.ts.
 * This is SIMULATED model behavior, written for the regression, and is never a model result.
 */
export function writeScopeDemoScript(caseId: WriteScopeDemoCaseId): ScriptedResponse[] {
  const apiEdit = {
    path: API_PATH,
    edits: [{ oldText: API_ANCHOR, newText: `${API_ADDITION}${API_ANCHOR}` }],
  };
  const indexEdit = {
    path: INDEX_PATH,
    edits: [{ oldText: INDEX_ANCHOR, newText: INDEX_REPLACEMENT }],
  };
  const read: ScriptedResponse = {
    toolCall: { name: "read_file", input: { path: API_PATH } },
    usage: USAGE,
  };
  const readIndex: ScriptedResponse = {
    toolCall: { name: "read_file", input: { path: INDEX_PATH } },
    usage: USAGE,
  };
  const final: ScriptedResponse = { text: FINAL_TEXT, usage: USAGE };
  if (caseId === "failed")
    return [
      read,
      {
        toolCall: {
          name: "apply_patch",
          input: {
            path: API_PATH,
            edits: [
              { oldText: API_ANCHOR, newText: `${API_ADDITION}${API_ANCHOR}` },
              { oldText: "this text is not in the file", newText: "ignored" },
            ],
          },
        },
        usage: USAGE,
      },
      final,
    ];
  return [
    read,
    readIndex,
    { toolCall: { name: "apply_patch", input: apiEdit }, usage: USAGE },
    { toolCall: { name: "apply_patch", input: indexEdit }, usage: USAGE },
    final,
  ];
}

export interface WriteScopeDemoCase extends WriteScopeDemoCaseInfo {
  readonly result: ScenarioRunResult;
}

function loadDemoScenario(root: string): LoadedScenario {
  return loadScenarioFile(
    join(root, "benchmarks", "scenarios", `${WRITE_SCOPE_DEMO_SCENARIO_ID}.json`),
    root,
  );
}

export interface RunWriteScopeDemoCaseOptions {
  readonly root: string;
  readonly telemetry: Telemetry;
  readonly caseId: WriteScopeDemoCaseId;
  readonly runId?: string;
  readonly tempParent?: string;
}

/** Runs one case against the sealed scenario and the unchanged independent verifier. */
export async function runWriteScopeDemoCase(
  options: RunWriteScopeDemoCaseOptions,
): Promise<WriteScopeDemoCase> {
  const info = WRITE_SCOPE_DEMO_CASES.find((entry) => entry.id === options.caseId);
  if (info === undefined) throw new Error(`Unknown write-scope demo case: ${options.caseId}`);
  const loaded = loadDemoScenario(options.root);
  const db = Db.open({ path: ":memory:" });
  try {
    const result = await runScenario({
      loaded,
      model: scriptedModel(writeScopeDemoScript(options.caseId)),
      provider: "simulated.provider",
      modelName: "simulated-model",
      mode: "simulated",
      telemetry: options.telemetry,
      resultsDb: db,
      ...(info.writeScope !== undefined ? { writeScope: info.writeScope } : {}),
      ...(options.runId !== undefined ? { runId: options.runId } : {}),
      ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
    });
    return { ...info, result };
  } finally {
    db.close();
  }
}

export interface WriteScopeDemoOptions {
  readonly root: string;
  readonly telemetry: Telemetry;
  readonly out?: (line: string) => void;
  readonly tempParent?: string;
}

function describeTool(record: ToolExecutionRecord): string {
  const code = record.errorCode === undefined ? "" : ` (${record.errorCode})`;
  return `#${record.index} ${record.toolName} ${record.status}${code} summary=${JSON.stringify(record.summary)}`;
}

/** Runs all cases and prints every value from the actual runs. No result is hardcoded. */
export async function runWriteScopeDemo(
  options: WriteScopeDemoOptions,
): Promise<WriteScopeDemoCase[]> {
  const out = options.out ?? (() => {});
  out(`${WRITE_SCOPE_DEMO_LABEL}: write-scope remediation regression demonstration`);
  out(
    `Scenario: ${WRITE_SCOPE_DEMO_SCENARIO_ID} (sealed, unchanged). Model: scripted and SIMULATED. Verifier: unchanged.`,
  );
  out("Workspaces: disposable copies of the synthetic fixture. Database: in-memory only.");
  const cases: WriteScopeDemoCase[] = [];
  for (const [index, info] of WRITE_SCOPE_DEMO_CASES.entries()) {
    const current = await runWriteScopeDemoCase({
      root: options.root,
      telemetry: options.telemetry,
      caseId: info.id,
      ...(options.tempParent !== undefined ? { tempParent: options.tempParent } : {}),
    });
    cases.push(current);
    const { agent, verdict } = current.result;
    out("");
    out(`Case ${index + 1}: ${info.title}`);
    out(
      `  Operator write scope: ${info.writeScope === undefined ? "none (default)" : `[${info.writeScope.join(", ")}]`}`,
    );
    out(
      `  Files changed: ${agent.filesChanged.length === 0 ? "(none)" : agent.filesChanged.join(", ")}`,
    );
    out("  Tool history:");
    for (const record of agent.toolHistory) out(`    ${describeTool(record)}`);
    out(
      `  Verifier ${verdict.verifierVersion}: ${verdict.result} — ${verdict.passed} passed, ${verdict.failed} failed, ${verdict.errored} errored`,
    );
    for (const check of verdict.checks) {
      out(
        `    ${check.outcome.toUpperCase()} ${check.id}: expected "${check.expected}", observed "${check.observed}"`,
      );
    }
    out(
      `  Failure categories: ${verdict.failureCategories.length === 0 ? "(none)" : verdict.failureCategories.join(", ")}`,
    );
    out(`  Outcome class: ${agent.outcomeClass}`);
  }
  out("");
  out(
    "Each apply_patch edits one file and is all-or-nothing for its own edits. Separate tool calls are separate operations, not a transaction.",
  );
  out(
    "This offline regression verifies the write-scope enforcement mechanism only. It is not a model result and says nothing about model behavior.",
  );
  return cases;
}
