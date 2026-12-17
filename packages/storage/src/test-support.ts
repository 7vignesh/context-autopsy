import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextRepository } from "./context-repository.js";
import { Db } from "./database.js";
import { SqliteProvenanceStore } from "./provenance-store.js";
import { SqliteContextProvider } from "./provider.js";

const dirs: string[] = [];
const dbs: Db[] = [];

export async function tempDbPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ca-db-"));
  dirs.push(dir);
  return join(dir, "nested", "context.db");
}

export function memoryDb(): Db {
  const db = Db.open({ path: ":memory:" });
  dbs.push(db);
  return db;
}

export function track(db: Db): Db {
  dbs.push(db);
  return db;
}

/** Closes every database first (Windows cannot delete open files), then removes temp directories. */
export async function cleanup(): Promise<void> {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
}

export function setup(options: { enabledSyntheticCorpora?: string[] } = {}) {
  const db = memoryDb();
  const repository = new ContextRepository(db);
  const store = new SqliteProvenanceStore(db);
  const provider = new SqliteContextProvider({ repository, ...options });
  return { db, repository, store, provider };
}
