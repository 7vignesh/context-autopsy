import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { SQLInputValue } from "node:sqlite";
import { MIGRATIONS, checksum } from "./migrations.js";
import type { Migration } from "./migrations.js";

export class StorageError extends Error {
  constructor(
    readonly code:
      | "migration_failed"
      | "database_newer"
      | "database_older"
      | "read_only"
      | "migration_tampered"
      | "closed"
      | "invalid_path"
      | "not_found"
      | "not_owner"
      | "invalid_transition"
      | "constraint",
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "StorageError";
  }
}

export type Row = Record<string, unknown>;
export type Param = SQLInputValue | undefined;

/** Default local database location. The directory is git-ignored. */
export function defaultDatabasePath(root: string = process.cwd()): string {
  return join(root, ".context-autopsy", "context.db");
}

export interface OpenOptions {
  /** A file path, or ":memory:" for a private in-memory database (used by tests). */
  readonly path: string;
  /** Test hook: migrations to apply instead of the built-in list. */
  readonly migrations?: readonly Migration[];
}

/**
 * Thin wrapper over node:sqlite. All SQL goes through parameter binding; values are never
 * interpolated into statements. Foreign keys are enforced for every connection.
 */
export class Db {
  private closed = false;
  private depth = 0;
  private readOnlyMode = false;

  private constructor(
    private readonly raw: DatabaseSync,
    readonly path: string,
  ) {}

  static open(options: OpenOptions): Db {
    const { path } = options;
    const inMemory = path === ":memory:";
    if (!inMemory) {
      if (!isAbsolute(path) || path.includes("\0")) {
        throw new StorageError("invalid_path", "Database path must be absolute or :memory:");
      }
      mkdirSync(dirname(path), { recursive: true });
    }
    const raw = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: 5000 });
    const db = new Db(raw, path);
    try {
      if (!inMemory) raw.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
      raw.exec("PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;");
      db.migrate(options.migrations ?? MIGRATIONS);
    } catch (error) {
      db.close();
      throw error;
    }
    return db;
  }

  /**
   * Opens an existing database for reading only. It never creates the file, never migrates, never
   * changes the journal mode and refuses every write. A database from a newer version of this
   * software, or one whose applied migrations do not match, is rejected with a clear error. A
   * database older than `minimumVersion` is rejected too, because it cannot be upgraded here.
   */
  static openReadOnly(path: string, minimumVersion = 1): Db {
    if (!isAbsolute(path) || path.includes("\0"))
      throw new StorageError("invalid_path", "Database path must be absolute");
    const from = canonical(path);
    if (!existsSync(from)) throw new StorageError("not_found", "The database does not exist");
    // With no write-ahead log or journal on disk nothing is waiting to be applied, so the file is
    // read as immutable and SQLite creates no side files next to it.
    const quiet = !existsSync(`${from}-wal`) && !existsSync(`${from}-journal`);
    let raw: DatabaseSync;
    try {
      raw = new DatabaseSync(quiet ? `${pathToFileURL(from).href}?immutable=1` : from, {
        readOnly: true,
        enableForeignKeyConstraints: true,
        timeout: 5000,
      });
    } catch (error) {
      throw new StorageError("constraint", "The database could not be opened for reading", {
        cause: error,
      });
    }
    const db = new Db(raw, from);
    db.readOnlyMode = true;
    try {
      raw.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;");
      db.checkApplied(minimumVersion);
    } catch (error) {
      db.close();
      throw error;
    }
    return db;
  }

  /** The highest migration applied to this database, or 0 when none is. */
  schemaVersion(): number {
    const row = this.get("SELECT MAX(version) AS v FROM schema_migrations");
    return row === undefined || row["v"] === null ? 0 : Number(row["v"]);
  }

  private checkApplied(minimumVersion: number): void {
    let applied: Row[];
    try {
      applied = this.all("SELECT version, checksum FROM schema_migrations ORDER BY version");
    } catch (error) {
      throw new StorageError("constraint", "This is not a Context Autopsy database", {
        cause: error,
      });
    }
    const known = new Map(MIGRATIONS.map((m) => [m.version, m]));
    for (const row of applied) {
      const migration = known.get(Number(row["version"]));
      if (migration === undefined)
        throw new StorageError(
          "database_newer",
          "The database was created by a newer version of this software",
        );
      if (checksum(migration) !== row["checksum"])
        throw new StorageError(
          "migration_tampered",
          `Migration ${migration.version} does not match what was applied`,
        );
    }
    if (this.schemaVersion() < minimumVersion)
      throw new StorageError(
        "database_older",
        `The database schema is older than version ${minimumVersion} and cannot be read here`,
      );
  }

  private migrate(migrations: readonly Migration[]): void {
    this.raw.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT",
    );
    const applied = this.all(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
    );
    const known = new Map(migrations.map((m) => [m.version, m]));
    for (const row of applied) {
      const migration = known.get(Number(row["version"]));
      if (migration === undefined) {
        throw new StorageError(
          "database_newer",
          "The database was created by a newer version of this software",
        );
      }
      if (checksum(migration) !== row["checksum"]) {
        throw new StorageError(
          "migration_tampered",
          `Migration ${migration.version} does not match what was applied`,
        );
      }
    }
    const done = new Set(applied.map((row) => Number(row["version"])));
    for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
      if (done.has(migration.version)) continue;
      try {
        if (migration.disableForeignKeys === true) this.raw.exec("PRAGMA foreign_keys = OFF;");
        try {
          this.transaction(() => {
            this.raw.exec(migration.sql);
            if (migration.disableForeignKeys === true) {
              const violations = this.raw.prepare("PRAGMA foreign_key_check").all();
              if (violations.length > 0)
                throw new Error("Foreign key check failed after migration");
            }
            this.run(
              "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
              [migration.version, migration.name, checksum(migration), new Date().toISOString()],
            );
          });
        } finally {
          if (migration.disableForeignKeys === true) this.raw.exec("PRAGMA foreign_keys = ON;");
        }
      } catch (error) {
        throw new StorageError(
          "migration_failed",
          `Migration ${migration.version} failed and was rolled back`,
          { cause: error },
        );
      }
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new StorageError("closed", "Database is closed");
  }

  run(sql: string, params: readonly Param[] = []): { changes: number } {
    this.assertOpen();
    if (this.readOnlyMode)
      throw new StorageError("read_only", "The database is open for reading only");
    const result = this.raw.prepare(sql).run(...this.bind(params));
    return { changes: Number(result.changes) };
  }

  get(sql: string, params: readonly Param[] = []): Row | undefined {
    this.assertOpen();
    const row = this.raw.prepare(sql).get(...this.bind(params));
    return row === undefined ? undefined : { ...row };
  }

  all(sql: string, params: readonly Param[] = []): Row[] {
    this.assertOpen();
    return this.raw
      .prepare(sql)
      .all(...this.bind(params))
      .map((row) => ({ ...row }));
  }

  private bind(params: readonly Param[]): SQLInputValue[] {
    return params.map((value) => (value === undefined ? null : value));
  }

  /**
   * Runs `fn` atomically. Nested calls become savepoints, so an inner failure rolls back only the
   * inner work when the caller catches it. Any thrown error rolls back and is rethrown.
   */
  transaction<T>(fn: () => T): T {
    this.assertOpen();
    if (this.readOnlyMode)
      throw new StorageError("read_only", "The database is open for reading only");
    const nested = this.depth > 0;
    const name = `sp_${this.depth}`;
    this.raw.exec(nested ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
    this.depth += 1;
    try {
      const result = fn();
      this.depth -= 1;
      this.raw.exec(nested ? `RELEASE ${name}` : "COMMIT");
      return result;
    } catch (error) {
      this.depth -= 1;
      try {
        this.raw.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
      } catch {
        // The original error matters more than a failed rollback.
      }
      throw error;
    }
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  /** Safe to call more than once. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.raw.close();
    } catch {
      // Already closed by the driver.
    }
  }
}

const samePath = (a: string, b: string): boolean =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** The real path of a file that exists, or of its folder plus its name if it does not yet. */
function canonical(path: string): string {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync(full);
  const folder = dirname(full);
  return join(existsSync(folder) ? realpathSync(folder) : folder, basename(full));
}

/**
 * Writes a consistent copy of a database to a new file. It uses SQLite's own `VACUUM INTO` on a
 * read-only connection, so the copy is a single transactionally consistent snapshot that includes
 * committed changes still sitting in the write-ahead log. Copying the database, `-wal` and `-shm`
 * files one by one cannot promise that. The source is never written. The destination must not
 * exist, so an existing database can never be overwritten, and it must not be the source itself
 * or one of its journal files.
 */
export function snapshotDatabase(source: string, destination: string): void {
  if (source.includes("\0") || destination.includes("\0"))
    throw new StorageError("invalid_path", "Invalid database path");
  const from = canonical(source);
  const to = canonical(destination);
  if (!existsSync(from)) throw new StorageError("not_found", "The source database does not exist");
  for (const own of [from, `${from}-wal`, `${from}-shm`, `${from}-journal`])
    if (samePath(own, to))
      throw new StorageError("invalid_path", "The destination is the source database");
  if (existsSync(to)) throw new StorageError("constraint", "The destination already exists");
  mkdirSync(dirname(to), { recursive: true });
  // With no write-ahead log or journal on disk, no writer is active and nothing is waiting to be
  // applied, so the file is read as immutable and SQLite creates no side files next to it. If a log
  // exists, it is read normally, so committed changes that live only in the log are included.
  const quiet = !existsSync(`${from}-wal`) && !existsSync(`${from}-journal`);
  const raw = new DatabaseSync(quiet ? `${pathToFileURL(from).href}?immutable=1` : from, {
    readOnly: true,
  });
  try {
    raw.prepare("VACUUM INTO ?").run(to);
  } catch (error) {
    throw new StorageError("constraint", "The database could not be copied", { cause: error });
  } finally {
    raw.close();
  }
}
