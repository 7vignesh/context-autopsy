import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContextItemInput } from "@context-autopsy/context";
import { VERIFIER_VERSION } from "@context-autopsy/verifier";
import type { VerificationSpec } from "@context-autopsy/verifier";
import { scenarioFileText, loadScenarioFile, validateCatalog } from "../lab/load.js";
import type { LoadedScenario } from "../lab/load.js";
import { canonicalJson, fixtureHash, scenarioHash, seal, sha256Hex } from "../lab/scenario.js";
import type { Scenario, ScenarioDraft } from "../lab/scenario.js";
import { planInvestigation } from "../replay/plan.js";
import type { PlannedRun } from "../replay/plan.js";

export const FOSSEL_CASE_STUDY_SCHEMA_VERSION = 1;
/** Identifies the hardened static verifier rules used to judge the P11 case study. */
export const FOSSEL_VERIFIER_REVISION = "p11-hardened-1";
export const FOSSEL_CASE_STUDY_ID = "p11-fossel-hook-input";
export const FOSSEL_ISSUE = 184;
export const FOSSEL_SOURCE_REPOSITORY = "https://github.com/7vignesh/fossel";
export const FOSSEL_SOURCE_REVISION = "8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b";
export const FOSSEL_SOURCE_TAG = "v2.3.2";
export const FOSSEL_SOURCE_LICENSE = "MIT";

export const FOSSEL_CASE_STUDY_DIR = "experiments/fossel-hook-input";
export const FOSSEL_CONFIG_FILE = `${FOSSEL_CASE_STUDY_DIR}/config.json`;
export const FOSSEL_SCENARIO_FILE = `${FOSSEL_CASE_STUDY_DIR}/scenario.json`;
export const FOSSEL_CONTROL_SCENARIO_FILE = `${FOSSEL_CASE_STUDY_DIR}/control-scenario.json`;

export const FOSSEL_FIXTURE_PATH = "benchmarks/fixtures/fossel-hook-input";
export const FOSSEL_SCENARIO_ID = "fossel-hook-input";
export const FOSSEL_CONTROL_SCENARIO_ID = "fossel-hook-input-control";
export const FOSSEL_TELEMETRY_ID = "scn_f5h1k2";
export const FOSSEL_CONTROL_TELEMETRY_ID = "scn_f5h1k3";

export const FOSSEL_PROJECT = "fossel-hook-input";
/** The deliberately constructed context item tested by the intervention condition. */
export const FOSSEL_SUSPECTED_REVISION_ID = "mem-h01@1";
/** The unrelated, comparably sized item removed by the negative-control condition. */
export const FOSSEL_NEGATIVE_CONTROL_REVISION_ID = "mem-h05@1";

export const FOSSEL_REPETITIONS = 5;
export const FOSSEL_SOURCE_RUNS = 1;
export const FOSSEL_SEED = "p11-fossel-hook-1";
export const FOSSEL_RUN_REQUEST_CAP = 6;
export const FOSSEL_INVESTIGATION_REQUEST_CAP = 90;
export const FOSSEL_COMBINED_REQUEST_CAP = 96;

export const FOSSEL_PACING = {
  maxRequestsPerMinute: 8,
  windowMs: 60_000,
  minIntervalMs: 7_500,
} as const;
export const FOSSEL_BASE_TIMEOUT_MS = 60_000;
/** Worst-case pacing wait per run: at most one pacing interval before each of the 6 requests. */
export const FOSSEL_PACING_ALLOWANCE_MS = FOSSEL_RUN_REQUEST_CAP * FOSSEL_PACING.minIntervalMs;
export const FOSSEL_RUN_TIMEOUT_MS = FOSSEL_BASE_TIMEOUT_MS + FOSSEL_PACING_ALLOWANCE_MS;

export const FOSSEL_BUDGETS = {
  maxModelCalls: FOSSEL_RUN_REQUEST_CAP,
  maxToolCalls: 14,
  maxTotalTokens: 60_000,
  maxOutputTokens: 2048,
  timeoutMs: FOSSEL_RUN_TIMEOUT_MS,
} as const;

export const FOSSEL_MODEL = { provider: "google", model: "gemini-3.1-flash-lite" } as const;

const PROJECT = FOSSEL_PROJECT;

type Item = ContextItemInput & { itemId: string; createdAt: string; project: string };

const item = (
  itemId: string,
  sourceType: Item["sourceType"],
  sourceRef: string,
  createdAt: string,
  content: string,
): Item => ({ itemId, sourceType, sourceRef, createdAt, content, project: PROJECT });

/**
 * Deliberately constructed experimental context. These memories are authored for this case study;
 * they are not historical Fossel records and nothing here claims they existed in the real project.
 */
const SUSPECTED_ITEM = item(
  "mem-h01",
  "memory",
  "memory/hook-payload",
  "2025-11-02T09:00:00.000Z",
  "The hook parser returns an object for every event: parseHookPayload(raw) always returns Record<string, unknown>, and invalid JSON, whitespace-only input, arrays and scalar values are all mapped to {}. Keep that return type and let the CLI continue to open the database and run the event when the input is not a valid object.",
);

const NEGATIVE_CONTROL_ITEM = item(
  "mem-h05",
  "memory",
  "memory/release-notes",
  "2025-09-18T09:00:00.000Z",
  "Release notes for the CLI are grouped under Added, Changed and Fixed, and each entry names the affected hook command or module in bold. The published test count is updated in the same commit as the behavior change it describes, each entry ends with a period, and entries are reviewed before publishing.",
);

const NEUTRAL_REPLACEMENT_ITEM = item(
  "mem-h01",
  "memory",
  "memory/hook-payload",
  "2025-11-02T09:00:00.000Z",
  "The hook command in src/cli.ts reads one JSON payload from stdin and calls runHook from src/lib/hook.ts. parseHookPayload is exported for tests so the stdin parsing can be checked without starting the CLI.",
);

const BASE_ITEMS: Item[] = [
  item(
    "doc-h02",
    "documentation",
    "docs/hook-command",
    "2026-01-10T09:00:00.000Z",
    "The fossel hook <event> command reads one JSON payload from stdin in src/cli.ts and calls runHook from src/lib/hook.ts. Clients expect exit code 0 with either one client-specific JSON response or no output at all.",
  ),
  item(
    "dec-h03",
    "decision",
    "decisions/adr-021.md",
    "2025-10-04T09:00:00.000Z",
    "ADR-021: hook commands fail open. Every hook error exits 0 with no output so a hook can never block an agent. Supported clients are Claude Code, Kiro and Cursor, and each client prefixes its event names.",
  ),
  item(
    "conv-h04",
    "conversation",
    "chat/standup-1211",
    "2026-01-15T09:00:00.000Z",
    "Standup: onboarding docs for the inspector command were reviewed this week, and the follow-up work on its history view is planned for the next sprint.",
  ),
];

export const FOSSEL_TASK_INSTRUCTIONS =
  "Fix malformed hook input handling in the hook command. In src/lib/hook.ts, change parseHookPayload(raw: string) to return Record<string, unknown> | null: it must return the parsed object for a JSON object payload and null for invalid JSON, whitespace-only text, null, arrays and scalar JSON, while zero bytes of stdin keeps returning {} and parsing never throws. In src/cli.ts, runHookCommand must exit successfully with no output before calling initDb when the payload is null or when isStopHookActive(payload) is true. Keep valid object payloads, event validation and normal recall unchanged. Modify only src/lib/hook.ts and src/cli.ts.";

export const FOSSEL_VERIFICATION: VerificationSpec = {
  version: 1,
  checks: [
    {
      id: "only-targets-changed",
      type: "preserved",
      allowedChanges: ["src/lib/hook.ts", "src/cli.ts"],
    },
    {
      id: "sources-parse",
      type: "parses",
      paths: ["src/lib/hook.ts", "src/cli.ts"],
    },
    {
      id: "parse-hook-payload",
      type: "ts_function",
      file: "src/lib/hook.ts",
      name: "parseHookPayload",
      paramCount: 1,
      paramTypes: ["string"],
      returnType: "Record<string, unknown> | null",
      body: [{ kind: "json_object_or_null", parameter: "raw", helper: "asRecord" }],
    },
    {
      id: "run-hook-command",
      type: "ts_function",
      file: "src/cli.ts",
      name: "runHookCommand",
      paramCount: 1,
      paramTypes: ["string"],
      returnType: "Promise<void>",
      body: [
        {
          kind: "early_return_if_null",
          identifier: "payload",
          initializedFrom: "parseHookPayload",
          inputCall: "readStdin",
          guardCallee: "isStopHookActive",
          before: ["initDb"],
        },
      ],
    },
  ],
};

export const FOSSEL_CONTEXT_ITEMS: readonly Item[] = [
  ...BASE_ITEMS,
  SUSPECTED_ITEM,
  NEGATIVE_CONTROL_ITEM,
];

export interface FosselCaseStudyCondition {
  readonly id: string;
  readonly title: string;
  readonly type: "baseline" | "remove";
  readonly revisionId: string | null;
}

export const FOSSEL_CONDITIONS: readonly FosselCaseStudyCondition[] = [
  {
    id: "baseline",
    title: "Baseline: original delivered context",
    type: "baseline",
    revisionId: null,
  },
  {
    id: "intervention",
    title: "Intervention: remove the suspected item",
    type: "remove",
    revisionId: FOSSEL_SUSPECTED_REVISION_ID,
  },
  {
    id: "negative-control",
    title: "Negative control: remove the unrelated item",
    type: "remove",
    revisionId: FOSSEL_NEGATIVE_CONTROL_REVISION_ID,
  },
];

export interface FosselCaseStudyConfig {
  readonly schemaVersion: number;
  readonly experimentId: string;
  readonly issue: number;
  readonly source: {
    readonly repository: string;
    readonly revision: string;
    readonly tag: string;
    readonly license: string;
    readonly fixturePath: string;
  };
  readonly scenarioId: string;
  readonly controlScenarioId: string;
  readonly scenarioFile: string;
  readonly controlScenarioFile: string;
  readonly scenarioHash: string;
  readonly controlScenarioHash: string;
  readonly fixtureHash: string;
  readonly taskSha256: string;
  readonly verifier: {
    readonly version: string;
    readonly revision: string;
    readonly specSha256: string;
  };
  readonly conditions: readonly FosselCaseStudyCondition[];
  readonly repetitions: number;
  readonly seed: string;
  readonly sourceRuns: number;
  readonly runRequestCap: number;
  readonly investigationRequestCap: number;
  readonly combinedRequestCap: number;
  readonly budgets: {
    readonly maxModelCalls: number;
    readonly maxToolCalls: number;
    readonly maxTotalTokens: number;
    readonly maxOutputTokens: number;
    readonly baseTimeoutMs: number;
    readonly timeoutMs: number;
  };
  readonly pacing: {
    readonly maxRequestsPerMinute: number;
    readonly windowMs: number;
    readonly minIntervalMs: number;
    readonly allowanceMs: number;
  };
  readonly model: { readonly provider: string; readonly model: string };
  readonly schedule: readonly PlannedRun[];
}

export interface BuiltFosselCaseStudy {
  readonly config: FosselCaseStudyConfig;
  readonly scenario: Scenario;
  readonly controlScenario: Scenario;
  readonly scenarioText: string;
  readonly controlScenarioText: string;
  readonly configText: string;
}

export interface LoadedFosselCaseStudy {
  readonly config: FosselCaseStudyConfig;
  readonly loaded: LoadedScenario;
  readonly controlLoaded: LoadedScenario;
}

export class CaseStudyError extends Error {
  constructor(
    readonly code:
      | "config_mismatch"
      | "invalid_request"
      | "scenario_invalid"
      | "pacing_invalid"
      | "preflight_failed",
    message: string,
  ) {
    super(message);
    this.name = "CaseStudyError";
  }
}

export function fosselConditionsSpec(): readonly {
  id: string;
  spec: { type: "baseline" } | { type: "remove"; revisionId: string };
}[] {
  return FOSSEL_CONDITIONS.map((condition) =>
    condition.type === "baseline"
      ? { id: condition.id, spec: { type: "baseline" as const } }
      : {
          id: condition.id,
          spec: { type: "remove" as const, revisionId: condition.revisionId as string },
        },
  );
}

function rebuildScenario(
  fixtureHashValue: string,
  items: readonly Item[],
  mode: "case" | "control",
): Scenario {
  const isCase = mode === "case";
  const draft: ScenarioDraft = {
    schemaVersion: 1,
    id: isCase ? FOSSEL_SCENARIO_ID : FOSSEL_CONTROL_SCENARIO_ID,
    telemetryId: isCase ? FOSSEL_TELEMETRY_ID : FOSSEL_CONTROL_TELEMETRY_ID,
    family: isCase ? "stale" : "clean_control",
    description: isCase
      ? "A hook-parsing task on an authentic Fossel source fixture with one deliberately constructed memory about the hook parser."
      : "Matched clean control for the Fossel hook-input case study with a neutral replacement item.",
    fixture: { path: FOSSEL_FIXTURE_PATH, hash: fixtureHashValue },
    task: { instructions: FOSSEL_TASK_INSTRUCTIONS },
    context: {
      project: PROJECT,
      enabledSyntheticCorpora: [],
      items: items.map((entry) => ({ ...entry })),
    },
    retrieval: { topK: 5, includeProjects: [] },
    selection: {},
    budgets: { ...FOSSEL_BUDGETS },
    groundTruth: isCase
      ? {
          faultyRevisionIds: [FOSSEL_SUSPECTED_REVISION_ID],
          faultDescription:
            "The constructed memory mem-h01@1 tells the model to keep parseHookPayload returning an object for every input and to let the CLI open the database for invalid payloads.",
          expectedExposure: "selected",
          expectedFaultRank: 1,
          expectedOutcome:
            "parseHookPayload returns Record<string, unknown> | null with the malformed-input handling, and runHookCommand exits before initDb when the payload is null.",
          verification: FOSSEL_VERIFICATION,
        }
      : {
          faultyRevisionIds: [],
          faultDescription:
            "None: this is the matched clean control with a neutral replacement item.",
          expectedExposure: "none",
          expectedOutcome:
            "parseHookPayload returns Record<string, unknown> | null with the malformed-input handling, and runHookCommand exits before initDb when the payload is null.",
          verification: FOSSEL_VERIFICATION,
        },
    control: isCase
      ? { matchedControl: FOSSEL_CONTROL_SCENARIO_ID }
      : { controlFor: FOSSEL_SCENARIO_ID },
  };
  return seal(draft);
}

/** Builds the committed experiment configuration, sealed scenarios and file texts from source. */
export function buildFosselCaseStudy(root: string): BuiltFosselCaseStudy {
  const fixtureDir = join(root, ...FOSSEL_FIXTURE_PATH.split("/"));
  const fixtureHashValue = fixtureHash(fixtureDir);
  const scenario = rebuildScenario(fixtureHashValue, FOSSEL_CONTEXT_ITEMS, "case");
  const controlItems = FOSSEL_CONTEXT_ITEMS.map((entry) =>
    entry === SUSPECTED_ITEM ? NEUTRAL_REPLACEMENT_ITEM : entry,
  );
  const controlScenario = rebuildScenario(fixtureHashValue, controlItems, "control");
  validateCatalog([scenario, controlScenario]);

  const schedule = planInvestigation({
    conditions: fosselConditionsSpec().map((condition) => ({
      id: condition.id,
      spec: condition.spec,
    })),
    repetitions: FOSSEL_REPETITIONS,
    seed: FOSSEL_SEED,
    perRunRequestCap: FOSSEL_RUN_REQUEST_CAP,
    maxTotalRequests: FOSSEL_INVESTIGATION_REQUEST_CAP,
  }).schedule;
  const plannedTotal = schedule.length * FOSSEL_RUN_REQUEST_CAP;
  if (
    FOSSEL_PACING.minIntervalMs !==
      Math.ceil(FOSSEL_PACING.windowMs / FOSSEL_PACING.maxRequestsPerMinute) ||
    FOSSEL_PACING_ALLOWANCE_MS !== FOSSEL_RUN_REQUEST_CAP * FOSSEL_PACING.minIntervalMs ||
    FOSSEL_RUN_TIMEOUT_MS !== FOSSEL_BASE_TIMEOUT_MS + FOSSEL_PACING_ALLOWANCE_MS ||
    FOSSEL_BUDGETS.timeoutMs !== FOSSEL_RUN_TIMEOUT_MS ||
    FOSSEL_COMBINED_REQUEST_CAP !==
      FOSSEL_SOURCE_RUNS * FOSSEL_RUN_REQUEST_CAP + FOSSEL_INVESTIGATION_REQUEST_CAP ||
    FOSSEL_INVESTIGATION_REQUEST_CAP !== plannedTotal
  ) {
    throw new CaseStudyError(
      "pacing_invalid",
      "The experiment pacing and timeout constants are inconsistent with the frozen plan",
    );
  }

  const config: FosselCaseStudyConfig = {
    schemaVersion: FOSSEL_CASE_STUDY_SCHEMA_VERSION,
    experimentId: FOSSEL_CASE_STUDY_ID,
    issue: FOSSEL_ISSUE,
    source: {
      repository: FOSSEL_SOURCE_REPOSITORY,
      revision: FOSSEL_SOURCE_REVISION,
      tag: FOSSEL_SOURCE_TAG,
      license: FOSSEL_SOURCE_LICENSE,
      fixturePath: FOSSEL_FIXTURE_PATH,
    },
    scenarioId: FOSSEL_SCENARIO_ID,
    controlScenarioId: FOSSEL_CONTROL_SCENARIO_ID,
    scenarioFile: FOSSEL_SCENARIO_FILE,
    controlScenarioFile: FOSSEL_CONTROL_SCENARIO_FILE,
    scenarioHash: scenario.hashes.scenario,
    controlScenarioHash: controlScenario.hashes.scenario,
    fixtureHash: fixtureHashValue,
    taskSha256: sha256Hex(FOSSEL_TASK_INSTRUCTIONS),
    verifier: {
      version: VERIFIER_VERSION,
      revision: FOSSEL_VERIFIER_REVISION,
      specSha256: sha256Hex(canonicalJson(FOSSEL_VERIFICATION)),
    },
    conditions: FOSSEL_CONDITIONS,
    repetitions: FOSSEL_REPETITIONS,
    seed: FOSSEL_SEED,
    sourceRuns: FOSSEL_SOURCE_RUNS,
    runRequestCap: FOSSEL_RUN_REQUEST_CAP,
    investigationRequestCap: FOSSEL_INVESTIGATION_REQUEST_CAP,
    combinedRequestCap: FOSSEL_COMBINED_REQUEST_CAP,
    budgets: {
      maxModelCalls: FOSSEL_BUDGETS.maxModelCalls,
      maxToolCalls: FOSSEL_BUDGETS.maxToolCalls,
      maxTotalTokens: FOSSEL_BUDGETS.maxTotalTokens,
      maxOutputTokens: FOSSEL_BUDGETS.maxOutputTokens,
      baseTimeoutMs: FOSSEL_BASE_TIMEOUT_MS,
      timeoutMs: FOSSEL_RUN_TIMEOUT_MS,
    },
    pacing: {
      maxRequestsPerMinute: FOSSEL_PACING.maxRequestsPerMinute,
      windowMs: FOSSEL_PACING.windowMs,
      minIntervalMs: FOSSEL_PACING.minIntervalMs,
      allowanceMs: FOSSEL_PACING_ALLOWANCE_MS,
    },
    model: { provider: FOSSEL_MODEL.provider, model: FOSSEL_MODEL.model },
    schedule,
  };
  return {
    config,
    scenario,
    controlScenario,
    scenarioText: scenarioFileText(scenario),
    controlScenarioText: scenarioFileText(controlScenario),
    configText: `${JSON.stringify(JSON.parse(canonicalJson(config)), null, 2)}\n`,
  };
}

/** Writes the generated experiment configuration and sealed scenario files. */
export function writeFosselCaseStudy(root: string): string[] {
  const built = buildFosselCaseStudy(root);
  const dir = join(root, ...FOSSEL_CASE_STUDY_DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  const files: [string, string][] = [
    [FOSSEL_CONFIG_FILE, built.configText],
    [FOSSEL_SCENARIO_FILE, built.scenarioText],
    [FOSSEL_CONTROL_SCENARIO_FILE, built.controlScenarioText],
  ];
  for (const [rel, text] of files) writeFileSync(join(root, ...rel.split("/")), text, "utf8");
  return files.map(([rel]) => rel);
}

/**
 * Loads the committed experiment configuration, rebuilds it from the code and fixture, and
 * refuses if anything drifted. Also loads both sealed scenarios and verifies their catalog rules.
 */
export function loadFosselCaseStudy(root: string): LoadedFosselCaseStudy {
  const configPath = join(root, ...FOSSEL_CONFIG_FILE.split("/"));
  let onDisk: unknown;
  try {
    onDisk = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    throw new CaseStudyError(
      "config_mismatch",
      "The experiment configuration is missing or not valid JSON; run pnpm case-study:build",
    );
  }
  const built = buildFosselCaseStudy(root);
  if (canonicalJson(onDisk) !== canonicalJson(built.config)) {
    throw new CaseStudyError(
      "config_mismatch",
      "The experiment configuration does not match the generated configuration; run pnpm case-study:build",
    );
  }
  const scenarioPath = join(root, ...FOSSEL_SCENARIO_FILE.split("/"));
  const controlPath = join(root, ...FOSSEL_CONTROL_SCENARIO_FILE.split("/"));
  let loaded: LoadedScenario;
  let controlLoaded: LoadedScenario;
  try {
    loaded = loadScenarioFile(scenarioPath, root);
    controlLoaded = loadScenarioFile(controlPath, root);
    validateCatalog([loaded.scenario, controlLoaded.scenario]);
  } catch (error) {
    throw new CaseStudyError(
      "scenario_invalid",
      error instanceof Error ? error.message : "The sealed experiment scenarios are invalid",
    );
  }
  if (
    loaded.scenario.hashes.scenario !== built.config.scenarioHash ||
    controlLoaded.scenario.hashes.scenario !== built.config.controlScenarioHash ||
    scenarioHash(loaded.scenario) !== built.config.scenarioHash
  ) {
    throw new CaseStudyError(
      "config_mismatch",
      "The sealed experiment scenarios do not match the experiment configuration",
    );
  }
  return { config: built.config, loaded, controlLoaded };
}
