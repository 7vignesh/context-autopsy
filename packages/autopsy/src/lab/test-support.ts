import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCatalog } from "./load.js";
import type { LoadedScenario } from "./load.js";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
export const SCENARIO_DIR = join(REPO_ROOT, "benchmarks", "scenarios");

let cached: LoadedScenario[] | undefined;
export function catalog(): LoadedScenario[] {
  cached ??= loadCatalog(SCENARIO_DIR, REPO_ROOT);
  return cached;
}

export function scenarioById(id: string): LoadedScenario {
  const found = catalog().find((l) => l.scenario.id === id);
  if (found === undefined) throw new Error(`unknown scenario ${id}`);
  return found;
}

const dirs: string[] = [];
export async function tempParent(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ca-lab-"));
  dirs.push(dir);
  return dir;
}
export async function cleanupDirs(): Promise<void> {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
}
export async function isEmpty(dir: string): Promise<boolean> {
  return (await readdir(dir)).length === 0;
}

/** A copy of the repository's scenario and fixture directories that a test may edit freely. */
export function sandboxCopy(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "ca-sandbox-"));
  cpSync(join(REPO_ROOT, "benchmarks", "scenarios"), join(root, "benchmarks", "scenarios"), {
    recursive: true,
  });
  cpSync(
    join(REPO_ROOT, "benchmarks", "fixtures", "lab-orders"),
    join(root, "benchmarks", "fixtures", "lab-orders"),
    { recursive: true },
  );
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
