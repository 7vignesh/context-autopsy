import { describe, expect, it } from "vitest";
import { datasetProblems } from "./audit.js";
import { DASHBOARD_SCHEMA_VERSION, parseDataset } from "./schema.js";

const empty = {
  schemaVersion: DASHBOARD_SCHEMA_VERSION,
  kind: "context-autopsy-dashboard-dataset",
  source: "demo",
  label: "SIMULATED",
  generatedBy: "test",
  generatedAt: "2026-01-01T00:00:00.000Z",
  featured: null,
  investigations: [],
  benchmark: null,
};

describe("parseDataset", () => {
  it("accepts a valid dataset", () => {
    expect(parseDataset(empty).ok).toBe(true);
  });

  it("checks the version before the shape and says which version it found", () => {
    const result = parseDataset({ ...empty, schemaVersion: 99, investigations: "nonsense" });
    expect(result).toMatchObject({ ok: false, reason: "unsupported_version" });
    if (!result.ok) expect(result.message).toMatch(/version 99/);
    expect(parseDataset(null)).toMatchObject({ ok: false, reason: "unsupported_version" });
  });

  it("rejects unknown fields and names where the shape is wrong", () => {
    const extra = parseDataset({ ...empty, promptText: "hidden" });
    expect(extra).toMatchObject({ ok: false, reason: "invalid" });
    const wrong = parseDataset({ ...empty, featured: 7 });
    expect(wrong).toMatchObject({ ok: false, reason: "invalid" });
    if (!wrong.ok) expect(wrong.message).toMatch(/featured/);
  });
});

describe("datasetProblems", () => {
  it("finds nothing in a clean dataset", () => {
    expect(datasetProblems(empty)).toEqual([]);
  });

  it("catches private paths, DSNs, credentials and environment names in any string", () => {
    const problems = datasetProblems({
      a: "C:\\Users\\someone\\repo",
      b: ["see /home/alice/project"],
      c: { d: ["https://", "0123456789abcdef0123", "@o1.ingest.", "sentry.io/1"].join("") },
      e: ["sk", "abcdefghijklmnopqrstuvwx"].join("-"),
      f: "set OPENAI_API_KEY first",
      g: "copied from .env",
    });
    expect(problems).toEqual([
      "$.a contains a private path",
      "$.b[0] contains a private path",
      "$.c.d contains a DSN",
      "$.e contains a credential",
      "$.f contains an environment variable name",
      "$.g contains an environment file",
    ]);
  });

  it("catches fields that must never be shipped, whatever they hold", () => {
    expect(datasetProblems({ x: { prompt: "", filePath: "", raw_json: "" } })).toEqual([
      "$.x.prompt is a field that must not be shipped",
      "$.x.filePath is a field that must not be shipped",
      "$.x.raw_json is a field that must not be shipped",
    ]);
  });
});
