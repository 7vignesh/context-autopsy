/** Build-time helpers for the static GitHub Pages export. No database or server exists there. */

export type Env = Readonly<Record<string, string | undefined>>;

export const STATIC_EXPORT_FLAG = "NEXT_STATIC_EXPORT";
export const STATIC_BASE_PATH_ENV = "NEXT_STATIC_BASE_PATH";
export const DEFAULT_STATIC_BASE_PATH = "/context-autopsy";

/** True only while building the server-free static export for GitHub Pages. */
export function isStaticExport(env: Env): boolean {
  return env[STATIC_EXPORT_FLAG] === "1";
}

/** The path prefix the static site is mounted under. Empty outside a static export. */
export function staticBasePath(env: Env): string {
  if (!isStaticExport(env)) return "";
  const raw = (env[STATIC_BASE_PATH_ENV] ?? DEFAULT_STATIC_BASE_PATH).trim();
  if (raw === "" || raw === "/") return "";
  const trimmed = raw.replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}
