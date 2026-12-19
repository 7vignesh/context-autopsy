import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Db, StorageError } from "./database.js";
import { MIGRATIONS } from "./migrations.js";

const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ca-readonly-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const sha = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return error instanceof StorageError ? error.code : "other";
  }
  return undefined;
};

describe("Db.openReadOnly", () => {
  it("reads an existing database, refuses every write, and leaves the file and its directory untouched", () => {
    const dir = temp();
    const path = join(dir, "context.db");
    const writer = Db.open({ path });
    writer.run(
      "INSERT INTO agent_runs (run_id, conversation_id, provider, model, started_at, status) VALUES ('r1','c1','p','m','2026-01-01T00:00:00.000Z','completed')",
    );
    writer.close();
    for (const side of ["-wal", "-shm"]) rmSync(`${path}${side}`, { force: true });
    const before = sha(path);
    const files = readdirSync(dir).sort();

    const db = Db.openReadOnly(path);
    expect(db.get("SELECT run_id FROM agent_runs")?.["run_id"]).toBe("r1");
    expect(db.schemaVersion()).toBe(Math.max(...MIGRATIONS.map((m) => m.version)));
    expect(codeOf(() => db.run("DELETE FROM agent_runs"))).toBe("read_only");
    expect(codeOf(() => db.transaction(() => 1))).toBe("read_only");
    // Even a statement that bypasses the wrapper cannot write.
    expect(() => db.all("INSERT INTO agent_runs (run_id) VALUES ('x')")).toThrow();
    db.close();

    expect(sha(path)).toBe(before);
    expect(readdirSync(dir).sort()).toEqual(files);
  });

  it("never creates a database that does not exist", () => {
    const dir = temp();
    const path = join(dir, "missing.db");
    expect(codeOf(() => Db.openReadOnly(path))).toBe("not_found");
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("rejects a relative path and a file that is not a Context Autopsy database", () => {
    expect(codeOf(() => Db.openReadOnly("relative.db"))).toBe("invalid_path");
    const dir = temp();
    const path = join(dir, "other.db");
    const other = Db.open({ path, migrations: [] });
    other.close();
    for (const side of ["-wal", "-shm"]) rmSync(`${path}${side}`, { force: true });
    expect(codeOf(() => Db.openReadOnly(path, 1))).toBe("database_older");
  });

  it("rejects a database written by a newer version, with no migration attempted", () => {
    const dir = temp();
    const path = join(dir, "newer.db");
    const future = { version: 99, name: "future", sql: "CREATE TABLE future_table (x INTEGER);" };
    const newer = Db.open({ path, migrations: [...MIGRATIONS, future] });
    newer.close();
    for (const side of ["-wal", "-shm"]) rmSync(`${path}${side}`, { force: true });
    const before = sha(path);
    expect(codeOf(() => Db.openReadOnly(path))).toBe("database_newer");
    expect(sha(path)).toBe(before);
  });

  it("rejects a database older than the version the caller needs", () => {
    const dir = temp();
    const path = join(dir, "older.db");
    const older = Db.open({ path, migrations: MIGRATIONS.slice(0, 3) });
    older.close();
    for (const side of ["-wal", "-shm"]) rmSync(`${path}${side}`, { force: true });
    expect(codeOf(() => Db.openReadOnly(path, 5))).toBe("database_older");
    const ok = Db.openReadOnly(path, 3);
    expect(ok.schemaVersion()).toBe(3);
    ok.close();
  });

  it("rejects an applied migration whose checksum does not match", () => {
    const dir = temp();
    const path = join(dir, "tampered.db");
    const db = Db.open({ path });
    db.run("UPDATE schema_migrations SET checksum = 'x' WHERE version = 1");
    db.close();
    for (const side of ["-wal", "-shm"]) rmSync(`${path}${side}`, { force: true });
    expect(codeOf(() => Db.openReadOnly(path))).toBe("migration_tampered");
  });
});
