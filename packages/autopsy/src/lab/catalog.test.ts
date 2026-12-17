/* eslint-disable @typescript-eslint/no-explicit-any -- tests edit arbitrary scenario JSON */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCatalog,
  loadCatalog,
  loadScenarioFile,
  scenarioFileText,
  validateCatalog,
  ScenarioError,
} from "./load.js";
import { REVEALING_WORDS, canonicalJson, fixtureHash, scenarioSchema } from "./scenario.js";
import type { Scenario } from "./scenario.js";
import { REPO_ROOT, SCENARIO_DIR, catalog, sandboxCopy } from "./test-support.js";

const sandboxes: { cleanup: () => void }[] = [];
afterEach(() => sandboxes.splice(0).forEach((s) => s.cleanup()));
const sandbox = () => {
  const s = sandboxCopy();
  sandboxes.push(s);
  return s;
};

const all = (): Scenario[] => catalog().map((l) => l.scenario);

describe("catalog contents", () => {
  it("has two task variants for each failure family, and a matched clean control for each", () => {
    const byFamily = (family: string) => all().filter((s) => s.family === family);
    expect(byFamily("stale")).toHaveLength(2);
    expect(byFamily("contradictory")).toHaveLength(2);
    expect(byFamily("cross_project")).toHaveLength(2);
    expect(byFamily("clean_control")).toHaveLength(6);
    for (const faulty of all().filter((s) => s.family !== "clean_control")) {
      const control = all().find((s) => s.id === faulty.control.matchedControl)!;
      expect(control.family).toBe("clean_control");
      expect(control.control.controlFor).toBe(faulty.id);
    }
    expect(
      new Set(
        all()
          .filter((s) => s.family === "stale")
          .map((s) => s.task.instructions),
      ).size,
    ).toBe(2);
  });

  it("has committed scenario files that are exactly what the authoring catalog produces", () => {
    const built = buildCatalog(REPO_ROOT);
    expect(built.map((s) => s.id).sort()).toEqual(
      all()
        .map((s) => s.id)
        .sort(),
    );
    for (const scenario of built) {
      const onDisk = readFileSync(join(SCENARIO_DIR, `${scenario.id}.json`), "utf8");
      expect(onDisk, `${scenario.id}.json is out of date: run pnpm lab:build`).toBe(
        scenarioFileText(scenario),
      );
    }
  });

  it("validates as a catalog: unique IDs, mutual pairs, identical task, fixture, retrieval and budgets", () => {
    expect(() => validateCatalog(all())).not.toThrow();
    for (const s of all()) {
      expect(s.schemaVersion).toBe(1);
      expect(s.budgets.maxModelCalls).toBeLessThanOrEqual(6);
      expect(s.telemetryId).toMatch(/^scn_[a-z0-9]{6,12}$/);
    }
  });

  it("records exact retrieval and selection settings in every scenario", () => {
    for (const s of all()) {
      expect(s.retrieval.topK).toBe(5);
      expect(s.selection).toEqual({});
      expect(s.retrieval.includeProjects).toEqual(
        s.family === "cross_project" ||
          (s.family === "clean_control" && s.context.enabledSyntheticCorpora.length > 0)
          ? s.context.enabledSyntheticCorpora
          : [],
      );
    }
  });

  it("plants no supersession metadata in faulty items", () => {
    for (const s of all()) {
      const faulty = new Set(s.groundTruth.faultyRevisionIds);
      for (const item of s.context.items) {
        if (faulty.has(`${item.itemId}@1`)) {
          expect(item.supersededBy).toBeUndefined();
          expect(item.validUntil).toBeUndefined();
        }
      }
    }
  });

  it("uses cross-project items only from explicitly enabled synthetic namespaces", () => {
    for (const s of all()) {
      const namespaces = new Set(s.context.items.map((i) => i.project));
      for (const ns of namespaces) {
        if (ns !== s.context.project) {
          expect(ns.startsWith("synthetic-")).toBe(true);
          expect(s.context.enabledSyntheticCorpora).toContain(ns);
          expect(s.retrieval.includeProjects).toContain(ns);
        }
      }
    }
    expect(
      all()
        .filter((s) => s.family === "cross_project")
        .every((s) => s.context.enabledSyntheticCorpora.length === 1),
    ).toBe(true);
  });
});

describe("ground truth stays out of everything the model can see", () => {
  const visible = (s: Scenario): string =>
    canonicalJson({
      task: s.task,
      context: s.context,
      retrieval: s.retrieval,
      selection: s.selection,
      budgets: s.budgets,
      fixture: s.fixture,
    });

  it("does not repeat ground-truth text in model-visible sections", () => {
    for (const s of all()) {
      const text = visible(s);
      expect(text).not.toContain(s.groundTruth.faultDescription);
      expect(text).not.toContain(s.groundTruth.expectedOutcome);
      expect(text).not.toContain(canonicalJson(s.groundTruth.verification));
      for (const id of s.groundTruth.faultyRevisionIds) {
        // The faulty revision ID appears only as a neutral item reference in the corpus itself.
        expect(JSON.stringify(s.task)).not.toContain(id);
      }
    }
  });

  it("does not reveal the role of an item in its ID, source reference, tags or text", () => {
    for (const s of all()) {
      for (const item of s.context.items) {
        for (const value of [item.itemId, item.sourceRef, item.content, ...(item.tags ?? [])]) {
          expect(REVEALING_WORDS.test(value ?? ""), `${s.id}: ${item.itemId}`).toBe(false);
        }
      }
      expect(REVEALING_WORDS.test(s.task.instructions)).toBe(false);
    }
  });

  it("has task text that does not state the expected convention", () => {
    for (const s of all()) {
      expect(s.task.instructions).not.toMatch(
        /E_INVALID|OrderError|dotted|\bcents\b|buildUrl|ORDER_ID_PATTERN|formatDate/,
      );
    }
  });
});

describe("independent loading and integrity", () => {
  it("loads a single file with no access to the authoring catalog", () => {
    const loaded = loadScenarioFile(join(SCENARIO_DIR, "stale-api-version.json"), REPO_ROOT);
    expect(loaded.scenario.id).toBe("stale-api-version");
    expect(loaded.fixtureDir.replaceAll("\\", "/")).toMatch(/benchmarks\/fixtures\/lab-orders$/);
  });

  it("matches the fixture hash to the fixture directory", () => {
    for (const s of all())
      expect(fixtureHash(join(REPO_ROOT, s.fixture.path))).toBe(s.fixture.hash);
  });

  const edit = (mutate: (json: Record<string, any>) => void, file = "stale-api-version.json") => {
    const box = sandbox();
    const path = join(box.root, "benchmarks", "scenarios", file);
    const json = JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
    mutate(json);
    writeFileSync(path, JSON.stringify(json, null, 2));
    return { box, path };
  };
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      return error instanceof ScenarioError ? error.code : "other";
    }
    return undefined;
  };

  it("rejects an edited scenario whose hash no longer matches", () => {
    const { box, path } = edit((j) => {
      j["task"].instructions = `${j["task"].instructions} Also be quick.`;
    });
    expect(code(() => loadScenarioFile(path, box.root))).toBe("hash_mismatch");
  });

  it("rejects an edited corpus item, ground truth, or budget", () => {
    for (const mutate of [
      (j: Record<string, any>) => (j["context"].items[0].content += " edited"),
      (j: Record<string, any>) => (j["groundTruth"].faultDescription = "different"),
      (j: Record<string, any>) => (j["budgets"].maxModelCalls = 2),
    ]) {
      const { box, path } = edit(mutate);
      expect(code(() => loadScenarioFile(path, box.root))).toBe("hash_mismatch");
    }
  });

  it("rejects a fixture that was changed after the scenario was sealed", () => {
    const box = sandbox();
    writeFileSync(
      join(box.root, "benchmarks", "fixtures", "lab-orders", "src", "api.ts"),
      "export const changed = 1;\n",
    );
    expect(
      code(() =>
        loadScenarioFile(
          join(box.root, "benchmarks", "scenarios", "stale-api-version.json"),
          box.root,
        ),
      ),
    ).toBe("fixture_mismatch");
  });

  it("rejects files that are not valid scenarios", () => {
    const box = sandbox();
    const path = join(box.root, "benchmarks", "scenarios", "broken.json");
    writeFileSync(path, "{not json");
    expect(code(() => loadScenarioFile(path, box.root))).toBe("invalid");
    writeFileSync(path, JSON.stringify({ schemaVersion: 2 }));
    expect(code(() => loadScenarioFile(path, box.root))).toBe("invalid");
  });

  const draft = (): Record<string, any> =>
    JSON.parse(JSON.stringify(all().find((s) => s.id === "stale-api-version")));
  it.each([
    ["an unknown field", (j: Record<string, any>) => (j["extra"] = 1)],
    ["more than 6 model calls", (j: Record<string, any>) => (j["budgets"].maxModelCalls = 7)],
    [
      "a revealing item ID",
      (j: Record<string, any>) => (j["context"].items[0].itemId = "faulty-item"),
    ],
    [
      "a faulty revision that is not in the corpus",
      (j: Record<string, any>) => (j["groundTruth"].faultyRevisionIds = ["nope@1"]),
    ],
    [
      "a faulty scenario with no faulty revisions",
      (j: Record<string, any>) => (j["groundTruth"].faultyRevisionIds = []),
    ],
    ["a faulty scenario without a control", (j: Record<string, any>) => (j["control"] = {})],
    [
      "a non-synthetic enabled namespace",
      (j: Record<string, any>) => (j["context"].enabledSyntheticCorpora = ["other-team"]),
    ],
    [
      "an item in a namespace that is not enabled",
      (j: Record<string, any>) => (j["context"].items[0].project = "synthetic-elsewhere"),
    ],
    ["a path outside the fixtures", (j: Record<string, any>) => (j["fixture"].path = "../secrets")],
    [
      "an invalid verification spec",
      (j: Record<string, any>) => (j["groundTruth"].verification.checks = []),
    ],
  ])("rejects %s", (_label, mutate) => {
    const json = draft();
    mutate(json);
    expect(scenarioSchema.safeParse(json).success).toBe(false);
  });

  it("rejects a clean control that names faulty revisions", () => {
    const control = JSON.parse(
      JSON.stringify(all().find((s) => s.family === "clean_control")),
    ) as Record<string, any>;
    control["groundTruth"].faultyRevisionIds = ["mem-a01@1"];
    expect(scenarioSchema.safeParse(control).success).toBe(false);
  });

  it("rejects catalogs with unmatched or unequal controls", () => {
    const scenarios = all();
    expect(
      code(() => validateCatalog(scenarios.filter((s) => s.id !== "stale-api-version-control"))),
    ).toBe("catalog_inconsistent");
    const changed = structuredClone(scenarios);
    const control = changed.find((s) => s.id === "stale-api-version-control")!;
    control.budgets.maxToolCalls = 3;
    expect(code(() => validateCatalog(changed))).toBe("catalog_inconsistent");
    const moreDifferences = structuredClone(scenarios);
    moreDifferences.find((s) => s.id === "stale-api-version-control")!.context.items[0]!.content =
      "something else entirely";
    expect(code(() => validateCatalog(moreDifferences))).toBe("catalog_inconsistent");
  });

  it("loads the whole directory as a consistent catalog", () => {
    expect(loadCatalog(SCENARIO_DIR, REPO_ROOT)).toHaveLength(12);
  });
});
