import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parseDataset, toSummary } from "@context-autopsy/dashboard-schema";
import type { DashboardDataset } from "@context-autopsy/dashboard-schema";
import type { DataSource, Failure, Loaded, SourceInfo } from "./types.js";

/**
 * Demo mode: a versioned, sanitized dataset in a JSON file. It uses no database, no environment
 * secret and no model. The file is read on the server and checked against the schema.
 */

const ID = /^inv_[0-9a-f-]{36}$/;

function datasetPath(): string {
  const override = process.env["CONTEXT_AUTOPSY_DEMO_DATASET"];
  if (override !== undefined && override !== "")
    return isAbsolute(override) ? override : resolve(process.cwd(), override);
  return join(process.cwd(), "data", "demo-dataset.json");
}

let cache: { path: string; mtime: number; result: Loaded<DashboardDataset> } | undefined;

function load(): Loaded<DashboardDataset> {
  const path = datasetPath();
  let mtime: number;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {
    return {
      ok: false,
      error: { kind: "unavailable", message: "The demonstration dataset was not found." },
    };
  }
  if (cache !== undefined && cache.path === path && cache.mtime === mtime) return cache.result;
  let result: Loaded<DashboardDataset>;
  try {
    const parsed = parseDataset(JSON.parse(readFileSync(path, "utf8")));
    result = parsed.ok
      ? { ok: true, value: parsed.dataset }
      : {
          ok: false,
          error: {
            kind: parsed.reason === "unsupported_version" ? "unsupported_version" : "invalid",
            message: parsed.message,
          },
        };
  } catch {
    result = {
      ok: false,
      error: { kind: "invalid", message: "The demonstration dataset is not valid JSON." },
    };
  }
  cache = { path, mtime, result };
  return result;
}

const failure = (error: Failure): { ok: false; error: Failure } => ({ ok: false, error });

export function createDemoSource(): DataSource {
  const info = (): SourceInfo => {
    const data = load();
    return {
      mode: "demo",
      label: "SIMULATED",
      generatedAt: data.ok ? data.value.generatedAt : null,
      note: "Demonstration data produced by a seeded simulation. Nothing here is a real model result.",
    };
  };
  return {
    info,
    async list() {
      const data = load();
      if (!data.ok) return data;
      return { ok: true, value: data.value.investigations.map(toSummary) };
    },
    async get(id) {
      const data = load();
      if (!data.ok) return data;
      const found = ID.test(id) ? data.value.investigations.find((i) => i.id === id) : undefined;
      return found === undefined
        ? failure({ kind: "not_found", message: "No investigation has this ID." })
        : { ok: true, value: found };
    },
    async featuredId() {
      const data = load();
      if (!data.ok) return data;
      const featured = data.value.featured;
      const known = data.value.investigations.some((i) => i.id === featured);
      return { ok: true, value: known ? featured : (data.value.investigations[0]?.id ?? null) };
    },
    async benchmark() {
      const data = load();
      return data.ok ? { ok: true, value: data.value.benchmark } : data;
    },
    async withGuards() {
      const data = load();
      if (!data.ok) return data;
      return { ok: true, value: data.value.investigations.filter((i) => i.guardRuns.length > 0) };
    },
  };
}
