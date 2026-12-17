import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { WorkspaceError } from "./errors.js";
import { MAX_PATH_DEPTH, hasAllowedExtension, validateRelativePath } from "./paths.js";

export interface WorkspaceLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  readonly maxListEntries: number;
  readonly maxSearchResults: number;
  readonly maxWrites: number;
}

export const DEFAULT_WORKSPACE_LIMITS: WorkspaceLimits = Object.freeze({
  maxFiles: 200,
  maxFileBytes: 64 * 1024,
  maxTotalBytes: 2 * 1024 * 1024,
  maxListEntries: 200,
  maxSearchResults: 50,
  maxWrites: 20,
});

/** Every fixture must declare itself synthetic. This guards against pointing at a real repository. */
export const FIXTURE_MARKER = "fixture.json";
export const WORKSPACE_PREFIX = "ca-ws-";

export interface DirEntry {
  readonly path: string;
  readonly type: "file" | "dir";
  readonly size?: number;
}

export interface SearchMatch {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface PatchEdit {
  readonly oldText: string;
  readonly newText: string;
}

export interface PatchResult {
  readonly path: string;
  readonly created: boolean;
  readonly replacements: number;
  readonly bytes: number;
}

export interface CreateWorkspaceOptions {
  readonly limits?: Partial<WorkspaceLimits>;
  /** Parent directory for the temporary workspace. Defaults to the OS temp directory. */
  readonly tempParent?: string;
}

const MAX_LINE_CHARS = 200;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function isInside(root: string, target: string): boolean {
  const fold = (value: string): string =>
    process.platform === "win32" ? value.toLowerCase() : value;
  const rel = relative(fold(root), fold(target));
  if (rel === "") return true;
  return !isAbsolute(rel) && rel.split(sep)[0] !== "..";
}

function assertText(buffer: Buffer): string {
  if (buffer.includes(0)) throw new WorkspaceError("not_text", "File is not a text file");
  try {
    return utf8.decode(buffer);
  } catch {
    throw new WorkspaceError("not_text", "File is not valid UTF-8 text");
  }
}

function checkCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new WorkspaceError("cancelled", "Operation cancelled");
}

/**
 * A disposable copy of a synthetic fixture. All operations take workspace-relative paths and are
 * confined to the copy's directory. The source fixture is only ever read.
 *
 * This is path and filesystem confinement implemented in Node.js. It is not an OS-level sandbox:
 * it does not restrict the Node.js process itself, and it cannot defend against another local
 * process modifying the workspace concurrently. See docs/SECURITY.md.
 */
export class Workspace {
  private writes = 0;
  private totalBytes = 0;
  private fileCount = 0;
  private readonly changed = new Set<string>();
  private disposed = false;

  private constructor(
    readonly root: string,
    private readonly parent: string,
    readonly limits: WorkspaceLimits,
  ) {}

  static async create(sourceDir: string, options: CreateWorkspaceOptions = {}): Promise<Workspace> {
    const limits: WorkspaceLimits = { ...DEFAULT_WORKSPACE_LIMITS, ...options.limits };
    const parent = await realpath(options.tempParent ?? tmpdir());
    const created = await mkdtemp(join(parent, WORKSPACE_PREFIX));
    const workspace = new Workspace(await realpath(created), parent, limits);
    try {
      await workspace.copyFixture(sourceDir);
    } catch (error) {
      await workspace.dispose();
      throw error;
    }
    return workspace;
  }

  private async copyFixture(sourceDir: string): Promise<void> {
    if (typeof sourceDir !== "string" || !isAbsolute(sourceDir)) {
      throw new WorkspaceError("workspace_setup", "Fixture directory must be an absolute path");
    }
    const sourceStat = await lstat(sourceDir).catch(() => undefined);
    if (sourceStat === undefined || !sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
      throw new WorkspaceError("workspace_setup", "Fixture must be a real directory");
    }
    const source = await realpath(sourceDir);
    if (isInside(source, this.root) || isInside(this.root, source)) {
      throw new WorkspaceError("workspace_setup", "Fixture and workspace must not overlap");
    }
    const marker = await readFile(join(source, FIXTURE_MARKER), "utf8").catch(() => "");
    const synthetic = ((): boolean => {
      try {
        return (JSON.parse(marker) as { synthetic?: unknown }).synthetic === true;
      } catch {
        return false;
      }
    })();
    if (!synthetic) {
      throw new WorkspaceError(
        "workspace_setup",
        `Fixture must contain ${FIXTURE_MARKER} with "synthetic": true`,
      );
    }
    await this.copyDir(source, this.root, 0);
  }

  private async copyDir(from: string, to: string, depth: number): Promise<void> {
    if (depth >= MAX_PATH_DEPTH)
      throw new WorkspaceError("limit_exceeded", "Fixture is nested too deeply");
    const entries = await readdir(from, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      validateRelativePath(entry.name);
      const source = join(from, entry.name);
      const target = join(to, entry.name);
      const stat = await lstat(source);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
        throw new WorkspaceError("forbidden_entry", "Fixture contains a link or special file");
      }
      if (stat.isDirectory()) {
        await mkdir(target);
        await this.copyDir(source, target, depth + 1);
        continue;
      }
      if (!hasAllowedExtension(entry.name)) {
        throw new WorkspaceError(
          "forbidden_type",
          "Fixture contains a file type that is not allowed",
        );
      }
      if (stat.size > this.limits.maxFileBytes)
        throw new WorkspaceError("too_large", "Fixture file is too large");
      this.fileCount += 1;
      this.totalBytes += stat.size;
      if (this.fileCount > this.limits.maxFiles || this.totalBytes > this.limits.maxTotalBytes) {
        throw new WorkspaceError(
          "limit_exceeded",
          "Fixture exceeds file count or total size limits",
        );
      }
      const data = await readFile(source);
      assertText(data);
      await writeFile(target, data, { flag: "wx" });
    }
  }

  /** Walks the path one segment at a time, rejecting links and enforcing exact-case names. */
  private async resolve(
    segments: readonly string[],
    options: { allowMissingLast?: boolean } = {},
  ): Promise<{ abs: string; stat: Stats | undefined }> {
    if (this.disposed) throw new WorkspaceError("workspace_setup", "Workspace has been disposed");
    let current = this.root;
    let stat: Stats | undefined = await lstat(current);
    for (const [index, segment] of segments.entries()) {
      const names = await readdir(current);
      if (!names.includes(segment)) {
        const folded = segment.toLowerCase();
        if (names.some((name) => name.toLowerCase() === folded)) {
          throw new WorkspaceError("not_found", "No such entry (names are case-sensitive)");
        }
        if (options.allowMissingLast === true && index === segments.length - 1) {
          await this.assertReal(current);
          return { abs: join(current, segment), stat: undefined };
        }
        throw new WorkspaceError("not_found", "No such file or directory");
      }
      const next = join(current, segment);
      stat = await lstat(next);
      if (stat.isSymbolicLink())
        throw new WorkspaceError("forbidden_entry", "Links are not allowed");
      if (!stat.isFile() && !stat.isDirectory())
        throw new WorkspaceError("forbidden_entry", "Entry type is not allowed");
      if (index < segments.length - 1 && !stat.isDirectory()) {
        throw new WorkspaceError("not_found", "No such file or directory");
      }
      current = next;
    }
    await this.assertReal(current);
    return { abs: current, stat };
  }

  /** Confirms the real location, after any link resolution, is still inside the workspace. */
  private async assertReal(path: string): Promise<void> {
    const real = await realpath(path);
    if (!isInside(this.root, real))
      throw new WorkspaceError("forbidden_entry", "Path escapes the workspace");
  }

  private toRel(abs: string): string {
    return relative(this.root, abs).split(sep).join("/");
  }

  async list(
    path: string,
    recursive: boolean,
    signal?: AbortSignal,
  ): Promise<{ entries: DirEntry[]; truncated: boolean }> {
    const { abs, stat } = await this.resolve(validateRelativePath(path));
    if (stat?.isDirectory() !== true)
      throw new WorkspaceError("invalid_request", "Path is not a directory");
    const entries: DirEntry[] = [];
    let truncated = false;
    const visit = async (dir: string): Promise<void> => {
      checkCancelled(signal);
      const children = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const child of children) {
        if (entries.length >= this.limits.maxListEntries) {
          truncated = true;
          return;
        }
        const full = join(dir, child.name);
        const info = await lstat(full);
        if (info.isSymbolicLink()) continue; // Links are never listed or followed.
        if (info.isDirectory()) {
          entries.push({ path: this.toRel(full), type: "dir" });
          if (recursive) await visit(full);
        } else if (info.isFile()) {
          entries.push({ path: this.toRel(full), type: "file", size: info.size });
        }
      }
    };
    await visit(abs);
    return { entries, truncated };
  }

  async read(
    path: string,
    range: { startLine?: number; endLine?: number } = {},
  ): Promise<{ path: string; content: string; totalLines: number; truncated: boolean }> {
    const segments = validateRelativePath(path);
    if (segments.length === 0) throw new WorkspaceError("invalid_request", "Path is a directory");
    const { abs, stat } = await this.resolve(segments);
    if (stat?.isFile() !== true) throw new WorkspaceError("invalid_request", "Path is not a file");
    if (!hasAllowedExtension(abs))
      throw new WorkspaceError("forbidden_type", "File type is not allowed");
    if (stat.size > this.limits.maxFileBytes)
      throw new WorkspaceError("too_large", "File is too large to read");
    const text = assertText(await readFile(abs));
    const lines = text.split("\n");
    const start = Math.max(1, range.startLine ?? 1);
    const end = Math.min(lines.length, range.endLine ?? lines.length);
    if (start > end) throw new WorkspaceError("invalid_request", "Line range is empty");
    const content = lines.slice(start - 1, end).join("\n");
    return {
      path: this.toRel(abs),
      content,
      totalLines: lines.length,
      truncated: start !== 1 || end !== lines.length,
    };
  }

  async search(
    query: string,
    options: { path?: string; caseSensitive?: boolean; maxResults?: number },
    signal?: AbortSignal,
  ): Promise<{ matches: SearchMatch[]; filesScanned: number; truncated: boolean }> {
    if (query.length === 0) throw new WorkspaceError("invalid_request", "Query is empty");
    const cap = Math.min(
      options.maxResults ?? this.limits.maxSearchResults,
      this.limits.maxSearchResults,
    );
    const needle = options.caseSensitive === true ? query : query.toLowerCase();
    const { entries } = await this.list(options.path ?? ".", true, signal);
    const matches: SearchMatch[] = [];
    let filesScanned = 0;
    let truncated = false;
    for (const entry of entries) {
      checkCancelled(signal);
      if (entry.type !== "file" || !hasAllowedExtension(entry.path)) continue;
      const file = await this.read(entry.path).catch(() => undefined);
      if (file === undefined) continue;
      filesScanned += 1;
      for (const [index, line] of file.content.split("\n").entries()) {
        const haystack = options.caseSensitive === true ? line : line.toLowerCase();
        if (!haystack.includes(needle)) continue;
        if (matches.length >= cap) {
          truncated = true;
          return { matches, filesScanned, truncated };
        }
        matches.push({
          path: entry.path,
          line: index + 1,
          text: line.trim().slice(0, MAX_LINE_CHARS),
        });
      }
    }
    return { matches, filesScanned, truncated };
  }

  /**
   * Edits an existing file with exact-match replacements, or creates a new file.
   * Each `oldText` must occur exactly once. The change is all-or-nothing.
   */
  async patch(
    path: string,
    change: { edits?: readonly PatchEdit[]; newFileContent?: string },
  ): Promise<PatchResult> {
    const segments = validateRelativePath(path);
    if (segments.length === 0) throw new WorkspaceError("invalid_request", "Path is a directory");
    const hasEdits = change.edits !== undefined;
    const hasNew = change.newFileContent !== undefined;
    if (hasEdits === hasNew) {
      throw new WorkspaceError("invalid_request", "Provide exactly one of edits or newFileContent");
    }
    const name = segments[segments.length - 1] ?? "";
    if (!hasAllowedExtension(name))
      throw new WorkspaceError("forbidden_type", "File type is not allowed");
    if (this.writes >= this.limits.maxWrites) {
      throw new WorkspaceError("limit_exceeded", "Write limit reached for this run");
    }

    const { abs, stat } = await this.resolve(segments, { allowMissingLast: hasNew });
    let content: string;
    let replacements = 0;
    let delta: number;

    if (hasNew) {
      if (stat !== undefined) throw new WorkspaceError("already_exists", "File already exists");
      if (this.fileCount + 1 > this.limits.maxFiles)
        throw new WorkspaceError("limit_exceeded", "Too many files");
      content = change.newFileContent ?? "";
      delta = Buffer.byteLength(content);
    } else {
      if (stat?.isFile() !== true) throw new WorkspaceError("not_found", "File does not exist");
      if (stat.size > this.limits.maxFileBytes)
        throw new WorkspaceError("too_large", "File is too large to edit");
      content = assertText(await readFile(abs));
      const before = Buffer.byteLength(content);
      for (const edit of change.edits ?? []) {
        if (edit.oldText.length === 0)
          throw new WorkspaceError("invalid_request", "oldText must not be empty");
        const occurrences = content.split(edit.oldText).length - 1;
        if (occurrences === 0)
          throw new WorkspaceError("patch_no_match", "oldText was not found; read the file again");
        if (occurrences > 1)
          throw new WorkspaceError(
            "patch_ambiguous",
            "oldText matches more than once; include more context",
          );
        content = content.replace(edit.oldText, () => edit.newText);
        replacements += 1;
      }
      delta = Buffer.byteLength(content) - before;
    }

    if (content.includes("\0")) throw new WorkspaceError("not_text", "Content must be text");
    const size = Buffer.byteLength(content);
    if (size > this.limits.maxFileBytes)
      throw new WorkspaceError("too_large", "Resulting file is too large");
    if (this.totalBytes + delta > this.limits.maxTotalBytes) {
      throw new WorkspaceError("limit_exceeded", "Workspace size limit reached");
    }

    await writeFile(abs, content, { flag: hasNew ? "wx" : "w", encoding: "utf8" });
    this.writes += 1;
    this.totalBytes += delta;
    if (hasNew) this.fileCount += 1;
    const rel = this.toRel(abs);
    this.changed.add(rel);
    return { path: rel, created: hasNew, replacements, bytes: size };
  }

  get changedFiles(): string[] {
    return [...this.changed].sort();
  }

  /** Reads every file as text, for deterministic verification before disposal. */
  async snapshot(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const { entries } = await this.list(".", true);
    for (const entry of entries) {
      if (entry.type === "file") out[entry.path] = (await this.read(entry.path)).content;
    }
    return out;
  }

  /**
   * Removes the workspace. Refuses to delete anything that is not a directory this class created
   * directly under its temp parent. Links inside are removed, never followed.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (basename(this.root).startsWith(WORKSPACE_PREFIX) && dirname(this.root) === this.parent) {
      await rm(this.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  }
}
