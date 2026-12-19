import { isStaticExport } from "../static-export.js";

/** Environment that selects where the dashboard reads its data. Never taken from a request. */
export type Env = Readonly<Record<string, string | undefined>>;
export type SourceMode = "demo" | "local";

const truthy = (value: string | undefined): boolean => {
  const text = value?.trim().toLowerCase();
  return text === "1" || text === "true";
};

/**
 * A public demonstration deployment. When CONTEXT_AUTOPSY_PUBLIC_DEMO is 1 or true, or while a
 * server-free static export is being built, the dashboard always serves the committed dataset and
 * cannot be switched to a local database, whatever else the environment holds. A misconfigured
 * hosting environment therefore cannot expose a database.
 */
export function isPublicDemo(env: Env): boolean {
  return truthy(env["CONTEXT_AUTOPSY_PUBLIC_DEMO"]) || isStaticExport(env);
}

/** Local mode only when it was asked for and the deployment is not a public demo. */
export function sourceMode(env: Env): SourceMode {
  if (isPublicDemo(env)) return "demo";
  return env["CONTEXT_AUTOPSY_MODE"] === "local" ? "local" : "demo";
}

/**
 * A developer or test may point demo mode at another dataset file. A public demo always serves the
 * committed dataset, so the override is ignored there.
 */
export function demoDatasetOverride(env: Env): string | undefined {
  if (isPublicDemo(env)) return undefined;
  const value = env["CONTEXT_AUTOPSY_DEMO_DATASET"];
  return value === undefined || value === "" ? undefined : value;
}
