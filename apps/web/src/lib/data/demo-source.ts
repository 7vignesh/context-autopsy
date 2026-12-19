import "server-only";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parseDataset, toSummary } from "@context-autopsy/dashboard-schema";
import type { DashboardDataset } from "@context-autopsy/dashboard-schema";
import committedDataset from "../../../data/demo-dataset.json";
import { demoDatasetOverride } from "./mode.js";
import type { DataSource, Failure, Loaded, SourceInfo } from "./types.js";

/**
 * Demo mode: a versioned, sanitized dataset. The committed dataset is bundled into the server build
 * from apps/web/data/demo-dataset.json, so a production deployment needs no runtime file next to
 * it. A developer or test may point at another file with CONTEXT_AUTOPSY_DEMO_DATASET, except in a
 * public demo deployment, which always serves the committed dataset. It uses no database, no
 * environment secret and no model.
 */

const ID = /^inv_[0-9a-f-]{36}$/;

function fromFile(path: string): Loaded<DashboardDataset> {
  try {
    const parsed = parseDataset(JSON.parse(readFileSync(path, "utf8")));
    return parsed.ok
      ? { ok: true, value: parsed.dataset }
      : {
          ok: false,
          error: {
            kind: parsed.reason === "unsupported_version" ? "unsupported_version" : "invalid",
            message: parsed.message,
          },
        };
  } catch {
    return {
      ok: false,
      error: { kind: "invalid", message: "The demonstration dataset is not valid JSON." },
    };
  }
}

const bundled: Loaded<DashboardDataset> = (() => {
  const parsed = parseDataset(committedDataset);
  return parsed.ok
    ? { ok: true, value: parsed.dataset }
    : {
        ok: false,
        error: {
          kind: parsed.reason === "unsupported_version" ? "unsupported_version" : "invalid",
          message: parsed.message,
        },
      };
})();

let cache: { path: string; mtime: number; result: Loaded<DashboardDataset> } | undefined;

function load(): Loaded<DashboardDataset> {
  const override = demoDatasetOverride(process.env);
  if (override === undefined) return bundled;
  const path = isAbsolute(override) ? override : resolve(process.cwd(), override);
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
  const result = fromFile(path);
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
