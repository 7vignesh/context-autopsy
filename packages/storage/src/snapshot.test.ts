import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Db, StorageError, snapshotDatabase } from "./database.js";

const dirs: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ca-snap-"));
  dirs.push(dir);
  return dir;
};
const sha = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
const insertRun = (id: string): string =>
  `INSERT INTO agent_runs (run_id, conversation_id, provider, model, started_at, status) VALUES ('${id}', 'c', 'p', 'm', 't', 'completed')`;

describe("snapshotDatabase", () => {
  it("copies committed changes that are still only in the write-ahead log, and leaves the source alone", () => {
    const dir = temp();
    const path = join(dir, "source.db");
    const db = Db.open({ path });
    dbs.push(db);
    db.run("PRAGMA wal_autocheckpoint = 0");
    db.run(insertRun("r1"));
    db.run(insertRun("r2"));
    // Committed, but the main file does not hold these rows yet: they live in source.db-wal.
    const mainBefore = sha(path);
    const copy = join(dir, "copy.db");
    snapshotDatabase(path, copy);
    expect(sha(path)).toBe(mainBefore);
    const snap = Db.open({ path: copy });
    dbs.push(snap);
    expect(
      snap.all("SELECT run_id FROM agent_runs ORDER BY run_id").map((r) => r["run_id"]),
    ).toEqual(["r1", "r2"]);
    expect(snap.all("SELECT version FROM schema_migrations").length).toBeGreaterThan(0);
    // Copying the files one by one would have lost or torn those rows. Here nothing else appeared.
    expect(
      readdirSync(dir).filter((f) => !f.startsWith("source.db") && !f.startsWith("copy.db")),
    ).toEqual([]);
  });

  it("never copies a database onto itself, by any spelling of its path or journal files", () => {
    const dir = temp();
    const path = join(dir, "source.db");
    Db.open({ path }).close();
    const before = sha(path);
    for (const target of [
      path,
      join(dir, ".", "source.db"),
      join(dir, "sub", "..", "source.db"),
      `${path}-wal`,
      `${path}-shm`,
    ])
      expect(() => snapshotDatabase(path, target)).toThrowError(
        expect.objectContaining({ code: "invalid_path" }) as Error,
      );
    if (process.platform === "win32")
      expect(() => snapshotDatabase(path, join(dir, "SOURCE.DB"))).toThrow(StorageError);
    expect(sha(path)).toBe(before);
  });

  it("never overwrites an existing destination", () => {
    const dir = temp();
    const path = join(dir, "source.db");
    Db.open({ path }).close();
    const other = join(dir, "other.db");
    writeFileSync(other, "precious");
    expect(() => snapshotDatabase(path, other)).toThrowError(
      expect.objectContaining({ code: "constraint" }) as Error,
    );
    expect(readFileSync(other, "utf8")).toBe("precious");
  });

  it("reports a missing source and does not create the destination", () => {
    const dir = temp();
    expect(() => snapshotDatabase(join(dir, "none.db"), join(dir, "copy.db"))).toThrowError(
      expect.objectContaining({ code: "not_found" }) as Error,
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it("rejects a file that is not a database without leaving a destination behind", () => {
    const dir = temp();
    const bogus = join(dir, "bogus.db");
    writeFileSync(bogus, "this is not sqlite");
    expect(() => snapshotDatabase(bogus, join(dir, "copy.db"))).toThrow(StorageError);
    expect(readdirSync(dir)).toEqual(["bogus.db"]);
  });
});
