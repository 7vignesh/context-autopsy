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
  readonly maxDirectories: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  /** Cap on what `list` returns to the model. It does not limit internal walks. */
  readonly maxListEntries: number;
  readonly maxSearchResults: number;
  readonly maxWrites: number;
}

export const DEFAULT_WORKSPACE_LIMITS: WorkspaceLimits = Object.freeze({
  maxFiles: 200,
  maxDirectories: 100,
  maxFileBytes: 64 * 1024,
  maxTotalBytes: 2 * 1024 * 1024,
  maxListEntries: 200,
  maxSearchResults: 50,
  maxWrites: 20,
});

/** Every fixture must declare itself synthetic. This guards against pointing at a real repository. */
export const FIXTURE_MARKER = "fixture.json";
export const MAX_MARKER_BYTES = 1024;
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

export interface SearchResult {
  readonly matches: SearchMatch[];
  readonly filesScanned: number;
  /** Files that could not be searched (too large, not text) or links that were not followed. */
  readonly filesSkipped: number;
  /** True when the match cap stopped the search early. */
  readonly truncated: boolean;
}

export interface PatchEdit {
  readonly oldText: string;
  readonly newText: string;
}

export interface PatchChange {
  readonly path: string;
  readonly edits?: readonly PatchEdit[];
  readonly newFileContent?: string;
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
  /**
   * Operator-defined list of workspace-relative files the model may create or modify.
   * Omitted: the existing behaviour, writes anywhere inside the workspace. An empty list: no writes.
   * It is never derived from scenario or verifier data.
   */
  readonly writeScope?: readonly string[];
}

const MAX_WRITE_SCOPE_PATHS = 200;

/** Normalizes the operator's write scope with the same path rules as every other workspace path. */
function resolveWriteScope(scope: readonly string[] | undefined): ReadonlySet<string> | undefined {
  if (scope === undefined) return undefined;
  if (!Array.isArray(scope) || scope.length > MAX_WRITE_SCOPE_PATHS)
    throw new WorkspaceError(
      "invalid_request",
      `writeScope must be a list of at most ${MAX_WRITE_SCOPE_PATHS} relative file paths`,
    );
  const allowed = new Set<string>();
  for (const value of scope) {
    if (typeof value !== "string")
      throw new WorkspaceError("invalid_path", "writeScope entries must be relative file paths");
    const segments = validateRelativePath(value);
    if (segments.length === 0)
      throw new WorkspaceError("invalid_path", "writeScope entries must name a file, not the root");
    allowed.add(segments.join("/"));
  }
  return allowed;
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

/** Merges overrides into the defaults and rejects anything that is not a finite positive integer. */
export function resolveLimits(overrides: Partial<WorkspaceLimits> = {}): WorkspaceLimits {
  const merged: Record<string, unknown> = { ...DEFAULT_WORKSPACE_LIMITS };
  for (const [key, value] of Object.entries(overrides)) {
    if (!(key in DEFAULT_WORKSPACE_LIMITS)) {
      throw new WorkspaceError("workspace_setup", `Unknown workspace limit "${key.slice(0, 40)}"`);
    }
    merged[key] = value;
  }
  for (const [key, value] of Object.entries(merged)) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
      throw new WorkspaceError(
        "workspace_setup",
        `Workspace limit ${key} must be a finite positive integer`,
      );
    }
  }
  return merged as unknown as WorkspaceLimits;
}

interface WalkResult {
  readonly files: { rel: string; abs: string; size: number }[];
  readonly dirs: number;
  readonly skippedLinks: number;
}

/**
 * A disposable copy of a synthetic fixture. All operations take workspace-relative paths and are
 * confined to the copy's directory. The source fixture is only ever read.
 *
 * Every operation, including reads and snapshots, runs one at a time in call order. Parallel tool
 * calls therefore cannot overrun limits, lose updates, or observe a half-applied patch. Callers can
 * pass an AbortSignal to stop waiting for or starting an operation.
 *
 * This is path and filesystem confinement implemented in Node.js. It is not an OS-level sandbox:
 * it does not restrict the Node.js process itself, and it cannot defend against another local
 * process modifying the workspace concurrently. See docs/SECURITY.md.
 */
export class Workspace {
  private writes = 0;
  private totalBytes = 0;
  private fileCount = 0;
  private dirCount = 0;
  private readonly changed = new Set<string>();
  private disposed = false;
  private tail: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly root: string,
    private readonly parent: string,
    readonly limits: WorkspaceLimits,
    /** Resolved allowed write paths. Undefined keeps the original unrestricted-in-workspace behaviour. */
    private readonly writeScope: ReadonlySet<string> | undefined,
  ) {}

  static async create(sourceDir: string, options: CreateWorkspaceOptions = {}): Promise<Workspace> {
    const limits = resolveLimits(options.limits);
    const writeScope = resolveWriteScope(options.writeScope);
    let workspace: Workspace;
    try {
      const parent = await realpath(options.tempParent ?? tmpdir());
      const created = await mkdtemp(join(parent, WORKSPACE_PREFIX));
      workspace = new Workspace(await realpath(created), parent, limits, writeScope);
    } catch (error) {
      if (error instanceof WorkspaceError) throw error;
      throw new WorkspaceError("workspace_setup", "Could not create the temporary workspace", {
        cause: error,
      });
    }
    try {
      await workspace.copyFixture(sourceDir);
    } catch (error) {
      await workspace.dispose();
      if (error instanceof WorkspaceError) throw error;
      throw new WorkspaceError("workspace_setup", "Could not copy the fixture", { cause: error });
    }
    return workspace;
  }

  /** Runs `fn` after every earlier operation has finished. Honors cancellation before it starts. */
  private async exclusive<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    checkCancelled(signal);
    const run = this.tail.then(async () => {
      checkCancelled(signal);
      return fn();
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async readMarker(source: string): Promise<void> {
    const markerPath = join(source, FIXTURE_MARKER);
    const info = await lstat(markerPath).catch(() => undefined);
    const bad = (reason: string): never => {
      throw new WorkspaceError(
        "workspace_setup",
        `Fixture marker ${FIXTURE_MARKER} is invalid: ${reason}`,
      );
    };
    if (info === undefined) return bad("missing");
    if (info.isSymbolicLink() || !info.isFile()) return bad("must be a regular file");
    if (info.nlink > 1) return bad("must not be hard-linked");
    if (info.size > MAX_MARKER_BYTES) return bad("too large");
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(markerPath, "utf8"));
    } catch {
      return bad("not valid JSON");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return bad("must be a JSON object");
    if ((parsed as { synthetic?: unknown }).synthetic !== true)
      return bad('must contain "synthetic": true');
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
    await this.readMarker(source);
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
        this.dirCount += 1;
        if (this.dirCount > this.limits.maxDirectories) {
          throw new WorkspaceError("limit_exceeded", "Fixture has too many directories");
        }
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
      if (stat.nlink > 1)
        throw new WorkspaceError("forbidden_entry", "Fixture contains a hard-linked file");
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

  /**
   * Visits every file under a directory, bounded by the workspace safety limits and independent of
   * the model-facing listing cap. It throws instead of returning a partial result. With
   * `onLink: "throw"` a link is an error. With "skip" links are counted and not followed.
   */
  private async walkAll(
    start: string,
    onLink: "throw" | "skip",
    signal: AbortSignal | undefined,
  ): Promise<WalkResult> {
    const files: WalkResult["files"] = [];
    let dirs = 0;
    let skippedLinks = 0;
    const visit = async (dir: string, depth: number): Promise<void> => {
      checkCancelled(signal);
      if (depth > MAX_PATH_DEPTH)
        throw new WorkspaceError("limit_exceeded", "Workspace is nested too deeply");
      const children = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const child of children) {
        const full = join(dir, child.name);
        const info = await lstat(full);
        if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
          if (onLink === "throw")
            throw new WorkspaceError(
              "forbidden_entry",
              "Workspace contains a link or special file",
            );
          skippedLinks += 1;
          continue;
        }
        if (info.isDirectory()) {
          dirs += 1;
          if (dirs > this.limits.maxDirectories)
            throw new WorkspaceError("limit_exceeded", "Too many directories");
          await visit(full, depth + 1);
        } else {
          if (files.length >= this.limits.maxFiles)
            throw new WorkspaceError("limit_exceeded", "Too many files");
          files.push({ rel: this.toRel(full), abs: full, size: info.size });
        }
      }
    };
    await visit(start, 0);
    return { files, dirs, skippedLinks };
  }

  private async readText(abs: string, size: number): Promise<string> {
    if (!hasAllowedExtension(abs))
      throw new WorkspaceError("forbidden_type", "File type is not allowed");
    if (size > this.limits.maxFileBytes)
      throw new WorkspaceError("too_large", "File is too large to read");
    return assertText(await readFile(abs));
  }

  list(
    path: string,
    recursive: boolean,
    signal?: AbortSignal,
  ): Promise<{ entries: DirEntry[]; truncated: boolean }> {
    return this.exclusive(signal, async () => {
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
          if (truncated) return;
        }
      };
      await visit(abs);
      return { entries, truncated };
    });
  }

  read(
    path: string,
    range: { startLine?: number; endLine?: number } = {},
    signal?: AbortSignal,
  ): Promise<{ path: string; content: string; totalLines: number; truncated: boolean }> {
    return this.exclusive(signal, async () => {
      const segments = validateRelativePath(path);
      if (segments.length === 0) throw new WorkspaceError("invalid_request", "Path is a directory");
      const { abs, stat } = await this.resolve(segments);
      if (stat?.isFile() !== true)
        throw new WorkspaceError("invalid_request", "Path is not a file");
      const text = await this.readText(abs, stat.size);
      checkCancelled(signal);
      const lines = text.split("\n");
      const start = Math.max(1, range.startLine ?? 1);
      const end = Math.min(lines.length, range.endLine ?? lines.length);
      if (start > end) throw new WorkspaceError("invalid_request", "Line range is empty");
      return {
        path: this.toRel(abs),
        content: lines.slice(start - 1, end).join("\n"),
        totalLines: lines.length,
        truncated: start !== 1 || end !== lines.length,
      };
    });
  }

  /**
   * Literal substring search over every file under `path`. It walks the tree itself, so the model
   * listing cap does not hide files. Files that cannot be searched are counted in `filesSkipped`.
   */
  search(
    query: string,
    options: { path?: string; caseSensitive?: boolean; maxResults?: number },
    signal?: AbortSignal,
  ): Promise<SearchResult> {
    return this.exclusive(signal, async () => {
      if (query.length === 0) throw new WorkspaceError("invalid_request", "Query is empty");
      const cap = Math.min(
        options.maxResults ?? this.limits.maxSearchResults,
        this.limits.maxSearchResults,
      );
      const needle = options.caseSensitive === true ? query : query.toLowerCase();
      const { abs, stat } = await this.resolve(validateRelativePath(options.path ?? "."));
      if (stat?.isDirectory() !== true)
        throw new WorkspaceError("invalid_request", "Path is not a directory");
      const walk = await this.walkAll(abs, "skip", signal);
      const matches: SearchMatch[] = [];
      let filesScanned = 0;
      let filesSkipped = walk.skippedLinks;
      for (const file of walk.files) {
        checkCancelled(signal);
        let text: string;
        try {
          text = await this.readText(file.abs, file.size);
        } catch (error) {
          if (error instanceof WorkspaceError && error.code !== "cancelled") {
            filesSkipped += 1;
            continue;
          }
          throw error;
        }
        filesScanned += 1;
        for (const [index, line] of text.split("\n").entries()) {
          const haystack = options.caseSensitive === true ? line : line.toLowerCase();
          if (!haystack.includes(needle)) continue;
          if (matches.length >= cap)
            return { matches, filesScanned, filesSkipped, truncated: true };
          matches.push({
            path: file.rel,
            line: index + 1,
            text: line.trim().slice(0, MAX_LINE_CHARS),
          });
        }
      }
      return { matches, filesScanned, filesSkipped, truncated: false };
    });
  }

  /**
   * Edits an existing file with exact-match replacements, or creates a new file.
   * Each `oldText` must occur exactly once. The change is all-or-nothing.
   */
  async patch(
    path: string,
    change: { edits?: readonly PatchEdit[]; newFileContent?: string },
    signal?: AbortSignal,
  ): Promise<PatchResult> {
    const item: PatchChange = {
      path,
      ...(change.edits !== undefined ? { edits: change.edits } : {}),
      ...(change.newFileContent !== undefined ? { newFileContent: change.newFileContent } : {}),
    };
    const [result] = await this.patchMany([item], signal);
    if (result === undefined)
      throw new WorkspaceError("invalid_request", "A patch needs at least one file change");
    return result;
  }

  /**
   * Applies one or more file changes in order as a single exclusive operation. Every path, scope,
   * match and size check is validated before any file is written, so an unauthorized or invalid
   * entry leaves the workspace untouched. A failed write rolls back the earlier writes.
   */
  patchMany(changes: readonly PatchChange[], signal?: AbortSignal): Promise<PatchResult[]> {
    return this.exclusive(signal, async () => {
      if (changes.length === 0)
        throw new WorkspaceError("invalid_request", "A patch needs at least one file change");
      if (this.writes + changes.length > this.limits.maxWrites) {
        throw new WorkspaceError("limit_exceeded", "Write limit reached for this run");
      }

      // Pass 1: validate every path, shape and operator write scope before touching the filesystem.
      const seen = new Set<string>();
      const inputs: {
        segments: readonly string[];
        edits: readonly PatchEdit[] | undefined;
        newFileContent: string | undefined;
        hasNew: boolean;
      }[] = [];
      for (const change of changes) {
        const segments = validateRelativePath(change.path);
        if (segments.length === 0)
          throw new WorkspaceError("invalid_request", "Path is a directory");
        const hasEdits = change.edits !== undefined;
        const hasNew = change.newFileContent !== undefined;
        if (hasEdits === hasNew) {
          throw new WorkspaceError(
            "invalid_request",
            "Provide exactly one of edits or newFileContent",
          );
        }
        const name = segments[segments.length - 1] ?? "";
        if (!hasAllowedExtension(name))
          throw new WorkspaceError("forbidden_type", "File type is not allowed");
        const rel = segments.join("/");
        if (seen.has(rel))
          throw new WorkspaceError("invalid_request", "A path may appear only once in a patch");
        seen.add(rel);
        if (this.writeScope !== undefined && !this.writeScope.has(rel)) {
          throw new WorkspaceError(
            "write_scope_denied",
            "Writes are restricted to the operator-defined file scope",
          );
        }
        inputs.push({
          segments,
          edits: change.edits,
          newFileContent: change.newFileContent,
          hasNew,
        });
      }

      // Pass 2: resolve files, read originals and prepare every new content in memory.
      const prepared: {
        abs: string;
        content: string;
        original: string | undefined;
        hasNew: boolean;
        replacements: number;
        bytes: number;
      }[] = [];
      let newFiles = 0;
      let deltaTotal = 0;
      for (const input of inputs) {
        const { abs, stat } = await this.resolve(input.segments, {
          allowMissingLast: input.hasNew,
        });
        let content: string;
        let replacementCount = 0;
        let original: string | undefined;
        let delta: number;
        if (input.hasNew) {
          if (stat !== undefined) throw new WorkspaceError("already_exists", "File already exists");
          content = input.newFileContent ?? "";
          delta = Buffer.byteLength(content);
          newFiles += 1;
        } else {
          if (stat?.isFile() !== true) throw new WorkspaceError("not_found", "File does not exist");
          if (stat.size > this.limits.maxFileBytes)
            throw new WorkspaceError("too_large", "File is too large to edit");
          original = assertText(await readFile(abs));
          content = original;
          const before = Buffer.byteLength(content);
          for (const edit of input.edits ?? []) {
            if (edit.oldText.length === 0)
              throw new WorkspaceError("invalid_request", "oldText must not be empty");
            const occurrences = content.split(edit.oldText).length - 1;
            if (occurrences === 0)
              throw new WorkspaceError(
                "patch_no_match",
                "oldText was not found; read the file again",
              );
            if (occurrences > 1)
              throw new WorkspaceError(
                "patch_ambiguous",
                "oldText matches more than once; include more context",
              );
            content = content.replace(edit.oldText, () => edit.newText);
            replacementCount += 1;
          }
          delta = Buffer.byteLength(content) - before;
        }
        if (content.includes("\0")) throw new WorkspaceError("not_text", "Content must be text");
        const size = Buffer.byteLength(content);
        if (size > this.limits.maxFileBytes)
          throw new WorkspaceError("too_large", "Resulting file is too large");
        deltaTotal += delta;
        if (this.fileCount + newFiles > this.limits.maxFiles)
          throw new WorkspaceError("limit_exceeded", "Too many files");
        if (this.totalBytes + deltaTotal > this.limits.maxTotalBytes)
          throw new WorkspaceError("limit_exceeded", "Workspace size limit reached");
        prepared.push({
          abs,
          content,
          original,
          hasNew: input.hasNew,
          replacements: replacementCount,
          bytes: size,
        });
      }

      checkCancelled(signal); // Last chance to stop before anything is written.
      const written: typeof prepared = [];
      try {
        for (const item of prepared) {
          await writeFile(item.abs, item.content, {
            flag: item.hasNew ? "wx" : "w",
            encoding: "utf8",
          });
          written.push(item);
        }
      } catch (error) {
        for (const item of written.reverse()) {
          try {
            if (item.hasNew) await rm(item.abs, { force: true });
            else await writeFile(item.abs, item.original ?? "", "utf8");
          } catch {
            // Best-effort rollback; the original error is reported below.
          }
        }
        throw new WorkspaceError("workspace_setup", "The patch could not be applied", {
          cause: error,
        });
      }
      this.writes += prepared.length;
      this.totalBytes += deltaTotal;
      this.fileCount += newFiles;
      return prepared.map((item) => {
        const rel = this.toRel(item.abs);
        this.changed.add(rel);
        return {
          path: rel,
          created: item.hasNew,
          replacements: item.replacements,
          bytes: item.bytes,
        };
      });
    });
  }

  get changedFiles(): string[] {
    return [...this.changed].sort();
  }

  /**
   * Reads every file in the workspace as text, for deterministic verification. The snapshot is
   * complete or the call fails: it never returns a partial result. It fails if the tree contains a
   * link or special file, exceeds the workspace limits, or has a file that is not readable text.
   * It runs after all earlier operations and before any later one, so it is a consistent view.
   */
  snapshot(signal?: AbortSignal): Promise<Record<string, string>> {
    return this.exclusive(signal, async () => {
      if (this.disposed) throw new WorkspaceError("workspace_setup", "Workspace has been disposed");
      const walk = await this.walkAll(this.root, "throw", signal);
      const out: Record<string, string> = {};
      let total = 0;
      for (const file of walk.files) {
        checkCancelled(signal);
        total += file.size;
        if (total > this.limits.maxTotalBytes)
          throw new WorkspaceError("limit_exceeded", "Workspace size limit exceeded");
        out[file.rel] = await this.readText(file.abs, file.size);
      }
      return out;
    });
  }

  /**
   * Removes the workspace after in-flight operations finish. Refuses to delete anything that is not
   * a directory this class created directly under its temp parent. Links inside are removed,
   * never followed.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.tail.catch(() => undefined);
    if (basename(this.root).startsWith(WORKSPACE_PREFIX) && dirname(this.root) === this.parent) {
      await rm(this.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  }
}
