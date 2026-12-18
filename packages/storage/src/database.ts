import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";
import { MIGRATIONS, checksum } from "./migrations.js";
import type { Migration } from "./migrations.js";

export class StorageError extends Error {
  constructor(
    readonly code:
      | "migration_failed"
      | "database_newer"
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
        this.transaction(() => {
          this.raw.exec(migration.sql);
          this.run(
            "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
            [migration.version, migration.name, checksum(migration), new Date().toISOString()],
          );
        });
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
