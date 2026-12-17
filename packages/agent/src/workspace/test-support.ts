import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const created: string[] = [];

/** Makes a temporary directory that `cleanupTempDirs` removes. */
export async function tempDir(prefix = "ca-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

export async function cleanupTempDirs(): Promise<void> {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
}

/** Writes a synthetic fixture (with the required marker) into a fresh temp directory. */
export async function makeFixture(files: Record<string, string | Buffer>): Promise<string> {
  const dir = await tempDir("ca-fixture-");
  const all: Record<string, string | Buffer> = { "fixture.json": '{"synthetic": true}', ...files };
  for (const [rel, content] of Object.entries(all)) {
    const target = join(dir, ...rel.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return dir;
}

/** Hash of every file path and content under a directory, used to prove nothing changed. */
export async function hashTree(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const visit = async (current: string, prefix: string): Promise<void> => {
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const rel = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        hash.update(`dir:${rel}\n`);
        await visit(join(current, entry.name), `${rel}/`);
      } else {
        hash.update(`file:${rel}\n`);
        hash.update(await readFile(join(current, entry.name)));
      }
    }
  };
  await visit(dir, "");
  return hash.digest("hex");
}

export async function isEmptyDir(dir: string): Promise<boolean> {
  return (await readdir(dir)).length === 0;
}
