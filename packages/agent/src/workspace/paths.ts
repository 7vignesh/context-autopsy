import { WorkspaceError } from "./errors.js";

export const MAX_PATH_CHARS = 200;
export const MAX_PATH_DEPTH = 8;

const SEGMENT = /^[A-Za-z0-9._@+-]{1,64}$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Validates a workspace-relative path and returns its segments. "." means the workspace root
 * and returns no segments.
 *
 * Paths must use forward slashes and plain characters. This rejects, without touching the
 * filesystem: absolute paths, Windows drive paths (`C:\x`, `C:x`), UNC paths (`//host/x`,
 * `\\host\x`), backslashes and other alternate separators, `..` and empty segments, NTFS
 * alternate data streams (`file.txt:stream`), 8.3 short names (`~`), reserved device names,
 * trailing dots or spaces, control characters, and over-long or over-deep paths.
 */
export function validateRelativePath(input: unknown): string[] {
  const reject = (reason: string): never => {
    throw new WorkspaceError("invalid_path", `Path rejected: ${reason}`);
  };
  if (typeof input !== "string") return reject("not a string");
  if (input === "" || input.length > MAX_PATH_CHARS) return reject("empty or too long");
  if (input === ".") return [];
  if (input.includes("\0")) return reject("contains NUL");
  if (input.includes("\\")) return reject("backslashes are not allowed, use '/'");
  if (input.startsWith("/")) return reject("absolute paths are not allowed");
  if (/^[A-Za-z]:/.test(input)) return reject("drive paths are not allowed");

  const segments = input.split("/");
  if (segments.length > MAX_PATH_DEPTH) return reject("too deep");
  for (const segment of segments) {
    if (segment === "") return reject("empty path segment");
    if (segment === "." || segment === "..") return reject("'.' and '..' segments are not allowed");
    if (segment.endsWith(".")) return reject("segments may not end with a dot");
    if (!SEGMENT.test(segment)) return reject("segment contains unsupported characters");
    if (WINDOWS_RESERVED.test(segment)) return reject("reserved device name");
  }
  return segments;
}

/** File extensions the tools may read or write. Everything else is rejected. */
export const ALLOWED_EXTENSIONS: readonly string[] = [
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".txt",
];

export function hasAllowedExtension(name: string): boolean {
  const lower = name.toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}
