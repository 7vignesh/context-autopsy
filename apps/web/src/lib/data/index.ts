import "server-only";
import { createDemoSource } from "./demo-source.js";
import { sourceMode } from "./mode.js";
import type { DataSource } from "./types.js";

export type { DataSource, Failure, Loaded, SourceInfo } from "./types.js";

/**
 * Chooses the data source for this server process. Demo mode is the default and needs nothing.
 * Local mode must be asked for with CONTEXT_AUTOPSY_MODE=local and a database path, and its code
 * (which needs node:sqlite) is loaded only then. A public demo deployment
 * (CONTEXT_AUTOPSY_PUBLIC_DEMO=1) is always demo mode, whatever else the environment holds.
 */
export async function getDataSource(): Promise<DataSource> {
  if (sourceMode(process.env) === "local") {
    const { createLocalSource } = await import("./local-source.js");
    return createLocalSource();
  }
  return createDemoSource();
}
