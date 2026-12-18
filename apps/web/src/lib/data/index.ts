import { createDemoSource } from "./demo-source.js";
import type { DataSource } from "./types.js";

export type { DataSource, Failure, Loaded, SourceInfo } from "./types.js";

/**
 * Chooses the data source for this server process. Demo mode is the default and needs nothing.
 * Local mode must be asked for with CONTEXT_AUTOPSY_MODE=local and a database path, and its code
 * (which needs node:sqlite) is loaded only then.
 */
export async function getDataSource(): Promise<DataSource> {
  if (process.env["CONTEXT_AUTOPSY_MODE"] === "local") {
    const { createLocalSource } = await import("./local-source.js");
    return createLocalSource();
  }
  return createDemoSource();
}
