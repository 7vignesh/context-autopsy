import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FIXTURE_PATH, buildDrafts } from "./catalog.js";
import {
  canonicalJson,
  corpusHash,
  fixtureHash,
  scenarioHash,
  scenarioSchema,
  seal,
} from "./scenario.js";
import type { Scenario } from "./scenario.js";

export class ScenarioError extends Error {
  constructor(
    readonly code: "invalid" | "hash_mismatch" | "fixture_mismatch" | "catalog_inconsistent",
    message: string,
  ) {
    super(message);
    this.name = "ScenarioError";
  }
}

export interface LoadedScenario {
  readonly scenario: Scenario;
  /** Absolute path of the fixture directory. It is copied for each run and never modified. */
  readonly fixtureDir: string;
}

/** Builds every scenario from the authored catalog and seals it with its hashes. */
export function buildCatalog(repoRoot: string): Scenario[] {
  const hash = fixtureHash(join(repoRoot, FIXTURE_PATH));
  return buildDrafts(hash).map(seal);
}

/** The exact text of a scenario file. Used to write files and to check they are current. */
export function scenarioFileText(scenario: Scenario): string {
  return `${JSON.stringify(JSON.parse(canonicalJson(scenario)), null, 2)}\n`;
}

export function writeCatalog(repoRoot: string, dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  return buildCatalog(repoRoot).map((scenario) => {
    const file = join(dir, `${scenario.id}.json`);
    writeFileSync(file, scenarioFileText(scenario), "utf8");
    return file;
  });
}

/**
 * Loads one scenario file and checks it on its own: schema, scenario hash, corpus hash, and the
 * hash of the fixture directory it points to. It needs nothing from the authoring catalog.
 */
export function loadScenarioFile(file: string, repoRoot: string): LoadedScenario {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new ScenarioError("invalid", "Scenario file is not valid JSON");
  }
  const parsed = scenarioSchema.safeParse(raw);
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(root)"))].slice(
      0,
      6,
    );
    throw new ScenarioError("invalid", `Scenario failed validation at: ${paths.join(", ")}`);
  }
  const scenario = parsed.data;
  if (
    scenarioHash(scenario) !== scenario.hashes.scenario ||
    corpusHash(scenario.context) !== scenario.hashes.corpus
  ) {
    throw new ScenarioError(
      "hash_mismatch",
      `Scenario ${scenario.id} does not match its recorded hashes`,
    );
  }
  const fixtureDir = resolve(repoRoot, scenario.fixture.path);
  if (!existsSync(fixtureDir) || fixtureHash(fixtureDir) !== scenario.fixture.hash) {
    throw new ScenarioError(
      "fixture_mismatch",
      `Fixture for ${scenario.id} does not match its recorded hash`,
    );
  }
  return { scenario, fixtureDir };
}

/** Cross-scenario rules: unique IDs, and every faulty scenario has a properly matched control. */
export function validateCatalog(scenarios: readonly Scenario[]): void {
  const fail = (message: string): never => {
    throw new ScenarioError("catalog_inconsistent", message);
  };
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  if (byId.size !== scenarios.length) fail("scenario IDs must be unique");
  if (new Set(scenarios.map((s) => s.telemetryId)).size !== scenarios.length)
    fail("telemetry IDs must be unique");
  for (const s of scenarios) {
    const twinId = s.control.matchedControl ?? s.control.controlFor;
    const twin = twinId === undefined ? undefined : byId.get(twinId);
    if (twin === undefined) return fail(`${s.id} refers to a missing scenario`);
    const [faulty, control] = s.family === "clean_control" ? [twin, s] : [s, twin];
    if (control.family !== "clean_control" || faulty.family === "clean_control")
      fail(`${s.id} is not paired with a control correctly`);
    if (faulty.control.matchedControl !== control.id || control.control.controlFor !== faulty.id)
      fail(`${s.id} pairing is not mutual`);
    // Comparable difficulty: everything except the planted item must be identical.
    for (const key of ["fixture", "task", "retrieval", "selection", "budgets"] as const) {
      if (canonicalJson(faulty[key]) !== canonicalJson(control[key]))
        fail(`${faulty.id} and ${control.id} differ in ${key}`);
    }
    if (
      canonicalJson(faulty.groundTruth.verification) !==
      canonicalJson(control.groundTruth.verification)
    )
      fail(`${faulty.id} and ${control.id} verify differently`);
    const slots = (x: Scenario) =>
      x.context.items.map((i) => `${i.itemId}|${i.project}|${i.sourceType}|${i.createdAt}`);
    if (canonicalJson(slots(faulty)) !== canonicalJson(slots(control)))
      fail(`${faulty.id} and ${control.id} have different corpus slots`);
    const differing = faulty.context.items.filter(
      (item, i) => canonicalJson(item) !== canonicalJson(control.context.items[i]),
    );
    if (differing.length !== faulty.groundTruth.faultyRevisionIds.length)
      fail(`${faulty.id} and ${control.id} differ in more than the planted items`);
  }
}

export function loadCatalog(dir: string, repoRoot: string): LoadedScenario[] {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort();
  const loaded = files.map((name) => loadScenarioFile(join(dir, name), repoRoot));
  validateCatalog(loaded.map((l) => l.scenario));
  return loaded;
}
