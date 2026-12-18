import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { Db, StorageError, defaultDatabasePath } from "./database.js";
import { MIGRATIONS, checksum } from "./migrations.js";
import { cleanup, memoryDb, tempDbPath, track } from "./test-support.js";

afterEach(cleanup);

/** A version one past the built-in migrations, for tests that add their own. */
const NEXT_VERSION = MIGRATIONS.length + 1;

const tables = (db: Db): string[] =>
  db
    .all(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => String(row["name"]));

describe("initialization and migrations", () => {
  it("creates only the planned tables and records the migration", () => {
    const db = memoryDb();
    expect(tables(db)).toEqual([
      "agent_runs",
      "assembly_snapshots",
      "context_items",
      "context_revisions",
      "guard_decisions",
      "guard_executions",
      "guard_recommendations",
      "investigation_candidates",
      "investigation_conditions",
      "investigation_leases",
      "investigation_reports",
      "investigation_runs",
      "investigations",
      "lab_executions",
      "model_requests",
      "retrievals",
      "schema_migrations",
      "tool_executions",
      "verdicts",
    ]);
    const applied = db.all("SELECT version, name, checksum FROM schema_migrations");
    expect(applied).toHaveLength(MIGRATIONS.length);
    expect(applied.map((row) => row["checksum"])).toEqual(MIGRATIONS.map((m) => checksum(m)));
  });

  it("enforces foreign keys", () => {
    const db = memoryDb();
    expect(db.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    expect(() =>
      db.run(
        "INSERT INTO context_revisions (revision_id, item_id, revision_number, content, content_hash, source_type, source_ref, project, created_at, tags_json, schema_version) VALUES ('x@1','missing',1,'c',?, 'memory','r','p','2026-01-01T00:00:00.000Z','[]',1)",
        ["a".repeat(64)],
      ),
    ).toThrow(/FOREIGN KEY/i);
  });

  it("applies new migrations on reopen and keeps data", async () => {
    const path = await tempDbPath();
    const first = track(Db.open({ path }));
    first.run(
      "INSERT INTO context_items (item_id, project, created_at) VALUES ('a','p','2026-01-01T00:00:00.000Z')",
    );
    first.close();
    const extra = {
      version: NEXT_VERSION,
      name: "extra",
      sql: "CREATE TABLE extra_table (id INTEGER PRIMARY KEY) STRICT;",
    };
    const second = track(Db.open({ path, migrations: [...MIGRATIONS, extra] }));
    expect(tables(second)).toContain("extra_table");
    expect(second.get("SELECT COUNT(*) AS n FROM context_items")).toEqual({ n: 1 });
    expect(
      second.all("SELECT version FROM schema_migrations ORDER BY version").map((r) => r["version"]),
    ).toEqual([...MIGRATIONS.map((m) => m.version), NEXT_VERSION]);
  });

  it("rolls back a failing migration completely", async () => {
    const path = await tempDbPath();
    const broken = {
      version: NEXT_VERSION,
      name: "broken",
      sql: "CREATE TABLE half (id INTEGER) STRICT; THIS IS NOT SQL;",
    };
    expect(() => Db.open({ path, migrations: [...MIGRATIONS, broken] })).toThrow(StorageError);
    const db = track(Db.open({ path }));
    expect(tables(db)).not.toContain("half");
    expect(db.all("SELECT version FROM schema_migrations").map((r) => r["version"])).toEqual(
      MIGRATIONS.map((m) => m.version),
    );
  });

  it("refuses a database from a newer version or with an edited migration", async () => {
    const path = await tempDbPath();
    const extra = {
      version: NEXT_VERSION,
      name: "extra",
      sql: "CREATE TABLE extra_table (id INTEGER) STRICT;",
    };
    track(Db.open({ path, migrations: [...MIGRATIONS, extra] })).close();
    expect(() => Db.open({ path })).toThrow(/newer version/);

    const path2 = await tempDbPath();
    track(Db.open({ path: path2 })).close();
    const edited = { ...MIGRATIONS[0]!, sql: `${MIGRATIONS[0]!.sql}\n-- edited` };
    expect(() => Db.open({ path: path2, migrations: [edited] })).toThrow(/does not match/);
  });
});

describe("file persistence and shutdown", () => {
  it("creates the directory, persists across reopen, and can be closed twice", async () => {
    const path = await tempDbPath();
    const db = track(Db.open({ path }));
    expect(existsSync(path)).toBe(true);
    db.run(
      "INSERT INTO context_items (item_id, project, created_at) VALUES ('a','p','2026-01-01T00:00:00.000Z')",
    );
    db.close();
    db.close();
    expect(db.isOpen).toBe(false);
    expect(() => db.get("SELECT 1")).toThrow(StorageError);
    const again = track(Db.open({ path }));
    expect(again.get("SELECT item_id FROM context_items")).toEqual({ item_id: "a" });
  });

  it("rejects relative paths and uses a git-ignored default location", () => {
    expect(() => Db.open({ path: "relative.db" })).toThrow(/absolute/);
    expect(defaultDatabasePath("/repo").replaceAll("\\", "/")).toContain(
      "/.context-autopsy/context.db",
    );
  });
});

describe("transactions and parameter binding", () => {
  it("commits on success and rolls back on error", () => {
    const db = memoryDb();
    const insert = (id: string) =>
      db.run(
        "INSERT INTO context_items (item_id, project, created_at) VALUES (?, 'p', '2026-01-01T00:00:00.000Z')",
        [id],
      );
    db.transaction(() => insert("kept"));
    expect(() =>
      db.transaction(() => {
        insert("lost");
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(db.all("SELECT item_id FROM context_items").map((r) => r["item_id"])).toEqual(["kept"]);
  });

  it("rolls back everything when a constraint fails midway", () => {
    const db = memoryDb();
    expect(() =>
      db.transaction(() => {
        db.run(
          "INSERT INTO context_items (item_id, project, created_at) VALUES ('a','p','2026-01-01T00:00:00.000Z')",
        );
        db.run(
          "INSERT INTO context_items (item_id, project, created_at) VALUES ('a','p','2026-01-01T00:00:00.000Z')",
        );
      }),
    ).toThrow();
    expect(db.get("SELECT COUNT(*) AS n FROM context_items")).toEqual({ n: 0 });
  });

  it("nested transactions roll back only the inner work when the caller handles the error", () => {
    const db = memoryDb();
    const insert = (id: string) =>
      db.run(
        "INSERT INTO context_items (item_id, project, created_at) VALUES (?, 'p', '2026-01-01T00:00:00.000Z')",
        [id],
      );
    db.transaction(() => {
      insert("outer");
      try {
        db.transaction(() => {
          insert("inner");
          throw new Error("inner failed");
        });
      } catch {
        // Handled.
      }
    });
    expect(db.all("SELECT item_id FROM context_items").map((r) => r["item_id"])).toEqual(["outer"]);
  });

  it("treats SQL-looking input as data", () => {
    const db = memoryDb();
    const evil = "x'); DROP TABLE context_items; --";
    db.run(
      "INSERT INTO context_items (item_id, project, created_at) VALUES (?, ?, '2026-01-01T00:00:00.000Z')",
      ["a", evil],
    );
    expect(db.get("SELECT project FROM context_items WHERE project = ?", [evil])).toEqual({
      project: evil,
    });
    expect(db.all("SELECT * FROM context_items WHERE project = ?", ["' OR '1'='1"])).toEqual([]);
    expect(tables(db)).toContain("context_items");
  });
});
