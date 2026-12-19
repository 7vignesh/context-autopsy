import "server-only";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { readInvestigations } from "@context-autopsy/autopsy/dashboard";
import { toSummary } from "@context-autopsy/dashboard-schema";
import type { InvestigationDetail } from "@context-autopsy/dashboard-schema";
import { Db, StorageError } from "@context-autopsy/storage";
import type { DataSource, Failure, Loaded, SourceInfo } from "./types.js";

/**
 * Local mode: reads an existing Context Autopsy database on the server, read-only. It never runs
 * a migration, a model or an investigation, and it never writes. Rows are turned into view models
 * by the same read model that builds the demonstration dataset, so nothing but those bounded
 * values reaches the browser. The path comes from the environment, never from the request.
 */

const ID = /^inv_[0-9a-f-]{36}$/;
/** Investigations need migration 5. Guard analysis needs 6, and is skipped on older databases. */
const MINIMUM_VERSION = 5;

function problem(error: unknown): Failure {
  if (error instanceof StorageError) {
    if (error.code === "database_newer" || error.code === "database_older")
      return { kind: "unsupported_version", message: error.message };
    if (error.code === "not_found")
      return { kind: "unavailable", message: "The local database was not found." };
    if (error.code === "invalid_path")
      return { kind: "unavailable", message: "The local database path is not valid." };
    return { kind: "invalid", message: error.message };
  }
  return { kind: "unavailable", message: "The local database could not be read." };
}

let cache: { key: string; result: Loaded<InvestigationDetail[]> } | undefined;

function load(): Loaded<InvestigationDetail[]> {
  const raw = process.env["CONTEXT_AUTOPSY_DB"];
  if (raw === undefined || raw === "" || !isAbsolute(raw))
    return {
      ok: false,
      error: {
        kind: "unavailable",
        message: "Local mode needs CONTEXT_AUTOPSY_DB to be set to an absolute database path.",
      },
    };
  let key: string;
  try {
    const s = statSync(raw);
    key = `${raw}:${s.mtimeMs}:${s.size}`;
  } catch {
    return {
      ok: false,
      error: { kind: "unavailable", message: "The local database was not found." },
    };
  }
  if (cache !== undefined && cache.key === key) return cache.result;
  let result: Loaded<InvestigationDetail[]>;
  let db: Db | undefined;
  try {
    db = Db.openReadOnly(raw, MINIMUM_VERSION);
    const template = process.env["CONTEXT_AUTOPSY_SENTRY_TRACE_URL"];
    result = {
      ok: true,
      value: readInvestigations(db, {
        contentPolicy: "scrubbed",
        root: resolve(process.cwd(), "..", ".."),
        ...(template !== undefined && template !== "" ? { sentryTraceUrlTemplate: template } : {}),
      }),
    };
  } catch (error) {
    result = { ok: false, error: problem(error) };
  } finally {
    db?.close();
  }
  cache = { key, result };
  return result;
}

export function createLocalSource(): DataSource {
  const info = (): SourceInfo => ({
    mode: "local",
    label: "LOCAL",
    generatedAt: null,
    note: "Read-only view of a local Context Autopsy database. Each investigation states whether its evidence is simulated, live or mixed.",
  });
  return {
    info,
    async list() {
      const data = load();
      return data.ok ? { ok: true, value: data.value.map(toSummary) } : data;
    },
    async get(id) {
      const data = load();
      if (!data.ok) return data;
      const found = ID.test(id) ? data.value.find((i) => i.id === id) : undefined;
      return found === undefined
        ? { ok: false, error: { kind: "not_found", message: "No investigation has this ID." } }
        : { ok: true, value: found };
    },
    async featuredId() {
      const data = load();
      return data.ok ? { ok: true, value: data.value[0]?.id ?? null } : data;
    },
    async benchmark() {
      return { ok: true, value: null };
    },
    async withGuards() {
      const data = load();
      return data.ok ? { ok: true, value: data.value.filter((i) => i.guardRuns.length > 0) } : data;
    },
  };
}
