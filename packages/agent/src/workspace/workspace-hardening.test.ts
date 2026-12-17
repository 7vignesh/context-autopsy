import { link, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceError } from "./errors.js";
import type { WorkspaceErrorCode } from "./errors.js";
import { cleanupTempDirs, isEmptyDir, makeFixture, tempDir } from "./test-support.js";
import { Workspace } from "./workspace.js";

afterEach(cleanupTempDirs);

async function expectCode(promise: Promise<unknown>, code: WorkspaceErrorCode): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(WorkspaceError);
  expect((error as WorkspaceError).code).toBe(code);
}

async function open(files: Record<string, string | Buffer>, limits = {}) {
  const parent = await tempDir("ca-parent-");
  const fixture = await makeFixture(files);
  const workspace = await Workspace.create(fixture, { tempParent: parent, limits });
  return { workspace, parent, fixture };
}

const MARKER_BYTES = Buffer.byteLength('{"synthetic": true}');

describe("serialized operations", () => {
  it("enforces the write limit exactly under parallel patches", async () => {
    const { workspace } = await open({ "a.txt": "x" }, { maxWrites: 20 });
    const results = await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) => workspace.patch(`n${i}.txt`, { newFileContent: "1" })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(20);
    for (const rejected of results.filter((r) => r.status === "rejected")) {
      expect((rejected.reason as WorkspaceError).code).toBe("limit_exceeded");
    }
    expect(workspace.changedFiles).toHaveLength(20);
    expect(Object.keys(await workspace.snapshot())).toHaveLength(20 + 2);
  });

  it("enforces the total byte limit exactly under parallel creates", async () => {
    const { workspace } = await open(
      { "a.txt": "" },
      { maxTotalBytes: MARKER_BYTES + 50, maxWrites: 100 },
    );
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        workspace.patch(`n${i}.txt`, { newFileContent: "0123456789" }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    const snapshot = await workspace.snapshot();
    const bytes = Object.values(snapshot).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
    expect(bytes).toBeLessThanOrEqual(MARKER_BYTES + 50);
  });

  it("enforces the file count limit exactly under parallel creates", async () => {
    const { workspace } = await open({ "a.txt": "x" }, { maxFiles: 5, maxWrites: 100 });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => workspace.patch(`n${i}.txt`, { newFileContent: "1" })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3); // marker + a.txt + 3 = 5
    expect(Object.keys(await workspace.snapshot())).toHaveLength(5);
  });

  it("loses no updates when parallel patches touch the same file", async () => {
    const tokens = Array.from({ length: 12 }, (_, i) => `tok-${String(i).padStart(2, "0")}`);
    const { workspace } = await open({ "a.txt": `${tokens.join("\n")}\n` });
    await Promise.all(
      tokens.map((t) =>
        workspace.patch("a.txt", { edits: [{ oldText: t, newText: t.toUpperCase() }] }),
      ),
    );
    const final = (await workspace.read("a.txt")).content;
    expect(final).toBe(`${tokens.map((t) => t.toUpperCase()).join("\n")}\n`);
  });

  it("gives every read and snapshot a well-defined position in call order", async () => {
    const { workspace } = await open({ "a.txt": "v0" });
    const calls: Promise<unknown>[] = [];
    for (let i = 1; i <= 10; i++) {
      calls.push(workspace.patch("a.txt", { edits: [{ oldText: `v${i - 1}`, newText: `v${i}` }] }));
      calls.push(workspace.read("a.txt"));
      calls.push(workspace.snapshot());
    }
    const results = await Promise.all(calls);
    for (let i = 1; i <= 10; i++) {
      const read = results[(i - 1) * 3 + 1] as { content: string };
      const snapshot = results[(i - 1) * 3 + 2] as Record<string, string>;
      expect(read.content).toBe(`v${i}`);
      expect(snapshot["a.txt"]).toBe(`v${i}`);
    }
  });

  it("lets cancellation stop an operation that is waiting its turn", async () => {
    const { workspace } = await open({ "a.txt": "v0" });
    const controller = new AbortController();
    const first = workspace.patch("a.txt", { edits: [{ oldText: "v0", newText: "v1" }] });
    const queued = workspace.patch(
      "a.txt",
      { edits: [{ oldText: "v1", newText: "v2" }] },
      controller.signal,
    );
    controller.abort();
    await first;
    await expectCode(queued, "cancelled");
    expect((await workspace.read("a.txt")).content).toBe("v1");
  });

  it("refuses to start reads and patches after cancellation and leaves files untouched", async () => {
    const { workspace } = await open({ "a.txt": "v0" });
    const controller = new AbortController();
    controller.abort();
    await expectCode(workspace.read("a.txt", {}, controller.signal), "cancelled");
    await expectCode(
      workspace.patch("a.txt", { edits: [{ oldText: "v0", newText: "v1" }] }, controller.signal),
      "cancelled",
    );
    await expectCode(workspace.snapshot(controller.signal), "cancelled");
    expect((await workspace.read("a.txt")).content).toBe("v0");
    expect(workspace.changedFiles).toEqual([]);
  });

  it("waits for queued work before deleting the workspace", async () => {
    const { workspace, parent } = await open({ "a.txt": "v0" });
    const pending = workspace
      .patch("a.txt", { edits: [{ oldText: "v0", newText: "v1" }] })
      .catch((error: unknown) => error);
    await workspace.dispose();
    await pending;
    expect(await isEmptyDir(parent)).toBe(true);
  });
});

describe("complete snapshots", () => {
  const nested: Record<string, string> = {};
  for (let d = 0; d < 3; d++) {
    for (let f = 0; f < 4; f++)
      nested[`dir${d}/sub/file${f}.ts`] = `export const v = "needle-${d}-${f}";\n`;
  }

  it("includes every file even when the model-facing listing is capped", async () => {
    const { workspace } = await open(nested, { maxListEntries: 3 });
    const listing = await workspace.list(".", true);
    expect(listing.entries).toHaveLength(3);
    expect(listing.truncated).toBe(true);

    const snapshot = await workspace.snapshot();
    expect(Object.keys(snapshot).sort()).toEqual([...Object.keys(nested), "fixture.json"].sort());
    expect(snapshot["dir2/sub/file3.ts"]).toContain("needle-2-3");
  });

  it("searches files beyond the listing cap and reports truncation only for the match cap", async () => {
    const { workspace } = await open(nested, { maxListEntries: 3 });
    const all = await workspace.search("needle", {});
    expect(all.matches).toHaveLength(12);
    expect(all.filesScanned).toBe(13); // 12 source files plus fixture.json.
    expect(all.truncated).toBe(false);
    const capped = await workspace.search("needle", { maxResults: 5 });
    expect(capped.matches).toHaveLength(5);
    expect(capped.truncated).toBe(true);
    const scoped = await workspace.search("needle-2", { path: "dir2" });
    expect(scoped.matches).toHaveLength(4);
  });

  it("fails loudly instead of returning a partial snapshot", async () => {
    const binary = await open({ "a.txt": "ok" });
    await writeFile(join(binary.workspace.root, "bin.txt"), Buffer.from([1, 0, 2]));
    await expectCode(binary.workspace.snapshot(), "not_text");

    const big = await open({ "a.txt": "ok" }, { maxFileBytes: 50 });
    await writeFile(join(big.workspace.root, "big.txt"), "x".repeat(100));
    await expectCode(big.workspace.snapshot(), "too_large");

    const many = await open({ "a.txt": "ok" }, { maxFiles: 3 });
    await writeFile(join(many.workspace.root, "b.txt"), "1");
    await expect(many.workspace.snapshot()).resolves.toBeDefined(); // marker + a + b = 3, at the limit
    await writeFile(join(many.workspace.root, "c.txt"), "1");
    await expectCode(many.workspace.snapshot(), "limit_exceeded");

    const bytes = await open({ "a.txt": "ok" }, { maxTotalBytes: MARKER_BYTES + 10 });
    await writeFile(join(bytes.workspace.root, "b.txt"), "x".repeat(20));
    await expectCode(bytes.workspace.snapshot(), "limit_exceeded");
  });
  it("fails when a special entry or too many directories appear", async () => {
    const { workspace } = await open({ "a.txt": "ok" }, { maxDirectories: 2 });
    for (const name of ["d1", "d2", "d3"]) await mkdir(join(workspace.root, name));
    await expectCode(workspace.snapshot(), "limit_exceeded");
    await expectCode(workspace.search("x", {}), "limit_exceeded");
  });
});

describe("limit validation", () => {
  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["zero", 0],
    ["negative", -1],
    ["fractional", 1.5],
    ["string", "5"],
    ["undefined", undefined],
    ["null", null],
  ])("rejects %s limits before touching the filesystem", async (_label, value) => {
    const parent = await tempDir("ca-parent-");
    const fixture = await makeFixture({ "a.txt": "x" });
    await expectCode(
      Workspace.create(fixture, { tempParent: parent, limits: { maxFiles: value as never } }),
      "workspace_setup",
    );
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("rejects unknown limit names", async () => {
    const parent = await tempDir("ca-parent-");
    const fixture = await makeFixture({ "a.txt": "x" });
    await expectCode(
      Workspace.create(fixture, { tempParent: parent, limits: { maxFilez: 5 } as never }),
      "workspace_setup",
    );
  });

  it("reports a missing temp parent as a workspace error", async () => {
    const fixture = await makeFixture({ "a.txt": "x" });
    await expectCode(
      Workspace.create(fixture, { tempParent: join(fixture, "does-not-exist") }),
      "workspace_setup",
    );
  });
});

describe("fixture marker and hard links", () => {
  async function createWith(setup: (dir: string) => Promise<void>) {
    const parent = await tempDir("ca-parent-");
    const dir = await tempDir("ca-fixture-");
    await setup(dir);
    return { parent, create: () => Workspace.create(dir, { tempParent: parent }) };
  }

  it.each([
    ["not JSON", "{nope"],
    ["an array", "[true]"],
    ["a string", '"synthetic"'],
    ["synthetic as a string", '{"synthetic": "true"}'],
    ["synthetic false", '{"synthetic": false}'],
    ["missing synthetic", "{}"],
    ["oversized", `{"synthetic": true, "pad": "${"x".repeat(2000)}"}`],
  ])("rejects a marker that is %s", async (_label, contents) => {
    const { parent, create } = await createWith(async (dir) => {
      await writeFile(join(dir, "fixture.json"), contents);
    });
    await expectCode(create(), "workspace_setup");
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("rejects a marker that is a directory", async () => {
    const { create } = await createWith(async (dir) => {
      await mkdir(join(dir, "fixture.json"));
    });
    await expectCode(create(), "workspace_setup");
  });

  it("rejects a marker that is a symlink, even to a valid marker", async () => {
    const outside = await tempDir("ca-outside-");
    await writeFile(join(outside, "real.json"), '{"synthetic": true}');
    const { parent, create } = await createWith(async (dir) => {
      try {
        await symlink(join(outside, "real.json"), join(dir, "fixture.json"), "file");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPERM") return;
        throw error;
      }
    });
    await expectCode(create(), "workspace_setup"); // Missing marker (EPERM case) or link: both rejected.
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("rejects a hard-linked marker and a hard-linked fixture file", async () => {
    const outside = await tempDir("ca-outside-");
    await writeFile(join(outside, "real.json"), '{"synthetic": true}');
    await writeFile(join(outside, "secret.txt"), "TOPSECRET");

    const marker = await createWith(async (dir) => {
      await link(join(outside, "real.json"), join(dir, "fixture.json"));
    });
    await expectCode(marker.create(), "workspace_setup");

    const file = await createWith(async (dir) => {
      await writeFile(join(dir, "fixture.json"), '{"synthetic": true}');
      await link(join(outside, "secret.txt"), join(dir, "linked.txt"));
    });
    await expectCode(file.create(), "forbidden_entry");
    expect(await isEmptyDir(file.parent)).toBe(true);
    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("TOPSECRET");
  });

  it("rejects fixtures with too many directories", async () => {
    const parent = await tempDir("ca-parent-");
    const fixture = await makeFixture({ "a/x.txt": "1", "b/x.txt": "1", "c/x.txt": "1" });
    await expectCode(
      Workspace.create(fixture, { tempParent: parent, limits: { maxDirectories: 2 } }),
      "limit_exceeded",
    );
    expect(await isEmptyDir(parent)).toBe(true);
  });
});
