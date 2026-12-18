import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import { describe, expect, it } from "vitest";
import { loadScenarioFile } from "../packages/autopsy/src/lab/load.js";
import { fingerprintOf } from "../packages/autopsy/src/bench/config.js";
import {
  deterministicView,
  renderHeadline,
  withHeadline,
} from "../packages/autopsy/src/bench/report.js";
import { loadFrozenConfig } from "../packages/autopsy/src/bench/frozen.js";
import {
  RESULTS_SCHEMA_VERSION,
  renderSummary,
  verifyResults,
} from "../packages/autopsy/src/bench/report.js";
import type { BenchResults } from "../packages/autopsy/src/bench/report.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const dir = join(root, "benchmarks", "results", "offline-v1.1");
const resultsText = readFileSync(join(dir, "results.json"), "utf8");
const summaryText = readFileSync(join(dir, "summary.md"), "utf8");
const results = JSON.parse(resultsText) as BenchResults;

describe("the committed offline benchmark results (SIMULATED)", () => {
  it("are the complete run of the frozen configuration", () => {
    const frozen = loadFrozenConfig(root);
    expect(results.schemaVersion).toBe(RESULTS_SCHEMA_VERSION);
    expect(results.label).toBe("SIMULATED");
    expect(results.runKind).toBe("full");
    expect(results.status).toBe("complete");
    expect(results.configFingerprint).toBe(fingerprintOf(frozen));
    expect(results.planned.evaluationExecutions).toBe(1440);
    expect(results.executions).toHaveLength(1440);
    expect(results.planned.evidenceExecuted).toBeLessThanOrEqual(
      results.planned.evidenceExecutionsMax,
    );
    expect(results.reproducibility.provenance.git?.dirty).toBe(false);
  });

  it("verify against their own execution records, with no missing or duplicate sample", () => {
    expect(verifyResults(results)).toEqual([]);
    const keys = new Set(results.executions.map((e) => `${e.scenarioId}|${e.condition}|${e.seed}`));
    expect(keys.size).toBe(1440);
    for (const s of results.config.scenarios)
      for (const c of results.config.conditions)
        for (const seed of results.config.seeds.evaluation)
          expect(keys.has(`${s.id}|${c}|${seed}`)).toBe(true);
    expect(results.reproducibility.evidenceFingerprint).toBe(
      results.reproducibility.evidenceFingerprintAfter,
    );
  });

  it("keep the summary exactly as generated from the results", () => {
    expect(summaryText).toBe(renderSummary(results));
  });

  it("contain no credential, path, prompt, source or memory text", () => {
    for (const [name, text] of [
      ["results.json", resultsText],
      ["summary.md", summaryText],
    ] as const) {
      expect(text, name).not.toMatch(
        /[A-Za-z]:\\|[A-Za-z]:\/Users|\/Users\/|\/home\/|\/tmp\/|AppData/,
      );
      expect(text, name).not.toMatch(/https:\/\/[0-9a-f]{16,}@/);
      expect(text, name).not.toMatch(/sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}/);
      expect(text, name).not.toMatch(/\.env\b|GOOGLE_GENERATIVE_AI_API_KEY|OPENAI_API_KEY/);
    }
    for (const s of results.config.scenarios) {
      const loaded = loadScenarioFile(join(root, "benchmarks", "scenarios", `${s.id}.json`), root);
      const secrets = [
        loaded.scenario.task.instructions,
        ...loaded.scenario.context.items.map((i) => i.content),
      ].filter((v) => v.length >= 24);
      for (const text of [resultsText, summaryText])
        for (const secret of secrets) {
          expect(text.includes(secret)).toBe(false);
          expect(text.includes(JSON.stringify(secret).slice(1, -1))).toBe(false);
        }
    }
    expect(resultsText).not.toMatch(/finalText|promptText|"prompt"|rawOutput/);
  });

  it("stay a reasonable size for the repository", () => {
    expect(statSync(join(dir, "results.json")).size).toBeLessThan(5_000_000);
    expect(statSync(join(dir, "summary.md")).size).toBeLessThan(100_000);
  });

  it("show no real-world claim", () => {
    expect(summaryText).toMatch(/SIMULATED/);
    expect(summaryText).toMatch(/not cost savings and not evidence of real-world protection/);
    expect(summaryText).not.toMatch(
      /reduces cost|saves \$|caused the failure|production effective/i,
    );
  });
});

describe("documents and the superseded first run", () => {
  it("keep the README and EVALUATION headline exactly as generated from the results", async () => {
    const headline = renderHeadline(results);
    for (const file of ["README.md", join("docs", "EVALUATION.md")]) {
      const text = readFileSync(join(root, file), "utf8");
      const replaced = withHeadline(text, headline) ?? "";
      const options = (await resolveConfig(join(root, file))) ?? {};
      expect(await format(replaced, { ...options, filepath: join(root, file) }), file).toBe(text);
    }
  });

  it("offline-v1 and offline-v1.1 are the same experiment: identical execution records", () => {
    const first = JSON.parse(
      readFileSync(join(root, "benchmarks", "results", "offline-v1", "results.json"), "utf8"),
    ) as BenchResults;
    expect(first.configFingerprint).not.toBe(results.configFingerprint);
    expect(first.config.seeds).toEqual(results.config.seeds);
    expect(first.config.scenarios).toEqual(results.config.scenarios);
    expect(deterministicView(first.executions)).toEqual(deterministicView(results.executions));
    expect(first.reproducibility.evidenceFingerprint).toBe(
      results.reproducibility.evidenceFingerprint,
    );
    expect(first.reproducibility.orderFingerprint).toBe(results.reproducibility.orderFingerprint);
  });
});
