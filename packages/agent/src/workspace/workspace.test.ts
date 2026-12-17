import { mkdir, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_FIXTURE_DIR } from "../demo.js";
import { WorkspaceError } from "./errors.js";
import type { WorkspaceErrorCode } from "./errors.js";
import { cleanupTempDirs, hashTree, isEmptyDir, makeFixture, tempDir } from "./test-support.js";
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

async function open(
  files: Record<string, string | Buffer> = { "src/a.ts": "export const a = 1;\n" },
  limits = {},
) {
  const parent = await tempDir("ca-parent-");
  const fixture = await makeFixture(files);
  const workspace = await Workspace.create(fixture, { tempParent: parent, limits });
  return { workspace, parent, fixture };
}

const dirLinkType = process.platform === "win32" ? "junction" : "dir";

describe("workspace creation", () => {
  it("copies the demo fixture into a separate temporary directory", async () => {
    const parent = await tempDir("ca-parent-");
    const workspace = await Workspace.create(DEMO_FIXTURE_DIR, { tempParent: parent });
    expect(
      workspace.root.startsWith(await (await import("node:fs/promises")).realpath(parent)),
    ).toBe(true);
    expect(workspace.root).not.toBe(DEMO_FIXTURE_DIR);
    const files = await workspace.snapshot();
    expect(Object.keys(files)).toContain("src/text.ts");
    await workspace.dispose();
  });

  it("never modifies the source fixture", async () => {
    const before = await hashTree(DEMO_FIXTURE_DIR);
    const parent = await tempDir("ca-parent-");
    const workspace = await Workspace.create(DEMO_FIXTURE_DIR, { tempParent: parent });
    await workspace
      .patch("src/text.ts", { edits: [{ oldText: "titleCase", newText: "changedName" }] })
      .catch(() => undefined);
    await workspace.patch("src/brand-new.ts", { newFileContent: "export {};\n" });
    await workspace.dispose();
    expect(await hashTree(DEMO_FIXTURE_DIR)).toBe(before);
  });

  it("requires an absolute fixture path and a synthetic marker", async () => {
    const parent = await tempDir("ca-parent-");
    await expectCode(Workspace.create("relative/dir", { tempParent: parent }), "workspace_setup");
    const noMarker = await tempDir("ca-nomarker-");
    await writeFile(join(noMarker, "a.ts"), "export {};");
    await expectCode(Workspace.create(noMarker, { tempParent: parent }), "workspace_setup");
    const notSynthetic = await tempDir("ca-nosynth-");
    await writeFile(join(notSynthetic, "fixture.json"), '{"synthetic": false}');
    await expectCode(Workspace.create(notSynthetic, { tempParent: parent }), "workspace_setup");
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("rejects fixtures with disallowed file types, binary content, or oversized files, and leaves no workspace", async () => {
    const parent = await tempDir("ca-parent-");
    await expectCode(
      Workspace.create(await makeFixture({ "tool.exe": "x" }), { tempParent: parent }),
      "forbidden_type",
    );
    await expectCode(
      Workspace.create(await makeFixture({ "a.txt": Buffer.from([65, 0, 66]) }), {
        tempParent: parent,
      }),
      "not_text",
    );
    await expectCode(
      Workspace.create(await makeFixture({ "a.txt": "x".repeat(500) }), {
        tempParent: parent,
        limits: { maxFileBytes: 100 },
      }),
      "too_large",
    );
    await expectCode(
      Workspace.create(await makeFixture({ "a.txt": "x", "b.txt": "y" }), {
        tempParent: parent,
        limits: { maxFiles: 1 },
      }),
      "limit_exceeded",
    );
    expect(await isEmptyDir(parent)).toBe(true);
  });

  it("rejects a fixture that contains a link", async () => {
    const parent = await tempDir("ca-parent-");
    const outside = await tempDir("ca-outside-");
    await writeFile(join(outside, "secret.txt"), "TOPSECRET");
    const fixture = await makeFixture({ "src/a.ts": "export {};" });
    await symlink(outside, join(fixture, "linked"), dirLinkType);
    await expectCode(Workspace.create(fixture, { tempParent: parent }), "forbidden_entry");
    expect(await isEmptyDir(parent)).toBe(true);
  });
});

describe("reading, listing and searching", () => {
  it("lists, reads line ranges and searches with literal queries", async () => {
    const { workspace } = await open({
      "src/a.ts": "line one\nline two\nline three\n",
      "src/b.ts": "a.c and abc\n",
      "notes.md": "# Title\n",
    });
    const listing = await workspace.list(".", true);
    expect(listing.entries.map((e) => e.path)).toEqual([
      "fixture.json",
      "notes.md",
      "src",
      "src/a.ts",
      "src/b.ts",
    ]);
    expect((await workspace.list("src", false)).entries.map((e) => e.path)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);

    const range = await workspace.read("src/a.ts", { startLine: 2, endLine: 2 });
    expect(range).toMatchObject({ content: "line two", truncated: true });

    const literal = await workspace.search("a.c", {});
    expect(literal.matches).toEqual([{ path: "src/b.ts", line: 1, text: "a.c and abc" }]);
    expect((await workspace.search("LINE", { caseSensitive: true })).matches).toHaveLength(0);
    expect((await workspace.search("LINE", {})).matches).toHaveLength(3);
    expect((await workspace.search("line", { maxResults: 1 })).truncated).toBe(true);
    await workspace.dispose();
  });

  it("truncates large listings", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 10; i++) files[`f${i}.txt`] = "x";
    const { workspace } = await open(files, { maxListEntries: 3 });
    const listing = await workspace.list(".", false);
    expect(listing.entries).toHaveLength(3);
    expect(listing.truncated).toBe(true);
  });

  it("rejects missing paths, directories read as files, wrong case, and disallowed types", async () => {
    const { workspace } = await open({ "src/a.ts": "x" });
    await expectCode(workspace.read("src/missing.ts"), "not_found");
    await expectCode(workspace.read("src"), "invalid_request");
    await expectCode(workspace.read("SRC/a.ts"), "not_found");
    await expectCode(workspace.read("src/A.ts"), "not_found");
    await expectCode(workspace.list("src/a.ts", false), "invalid_request");
    await expectCode(workspace.read("../outside.ts"), "invalid_path");
    await expectCode(workspace.read("C:\\Windows\\win.ini"), "invalid_path");
  });

  it("rejects reads and edits of files that grew beyond the size limit", async () => {
    const { workspace } = await open({ "a.txt": "x" }, { maxFileBytes: 50 });
    await writeFile(join(workspace.root, "a.txt"), "y".repeat(100)); // Changed behind the workspace's back.
    await expectCode(workspace.read("a.txt"), "too_large");
    await expectCode(
      workspace.patch("a.txt", { edits: [{ oldText: "y", newText: "z" }] }),
      "too_large",
    );
    await expectCode(workspace.patch("big.txt", { newFileContent: "y".repeat(100) }), "too_large");
  });
  it("honors cancellation", async () => {
    const { workspace } = await open();
    const controller = new AbortController();
    controller.abort();
    await expectCode(workspace.list(".", true, controller.signal), "cancelled");
    await expectCode(workspace.search("a", {}, controller.signal), "cancelled");
  });
});

describe("patching", () => {
  it("applies exact replacements and creates new files", async () => {
    const { workspace } = await open({ "src/a.ts": "const x = 1;\nconst y = 2;\n" });
    const edit = await workspace.patch("src/a.ts", {
      edits: [
        { oldText: "x = 1", newText: "x = 10" },
        { oldText: "y = 2", newText: "y = 20" },
      ],
    });
    expect(edit).toMatchObject({ path: "src/a.ts", created: false, replacements: 2 });
    expect((await workspace.read("src/a.ts")).content).toBe("const x = 10;\nconst y = 20;\n");
    const created = await workspace.patch("src/new.ts", { newFileContent: "export {};\n" });
    expect(created).toMatchObject({ path: "src/new.ts", created: true });
    expect(workspace.changedFiles).toEqual(["src/a.ts", "src/new.ts"]);
  });

  it("treats replacement text literally", async () => {
    const { workspace } = await open({ "a.txt": "price\n" });
    await workspace.patch("a.txt", { edits: [{ oldText: "price", newText: "$& $1 $$" }] });
    expect((await workspace.read("a.txt")).content).toBe("$& $1 $$\n");
  });

  it("is all-or-nothing and rejects missing, ambiguous and empty matches", async () => {
    const { workspace } = await open({ "a.txt": "foo foo bar\n" });
    await expectCode(
      workspace.patch("a.txt", {
        edits: [
          { oldText: "bar", newText: "baz" },
          { oldText: "nope", newText: "x" },
        ],
      }),
      "patch_no_match",
    );
    expect((await workspace.read("a.txt")).content).toBe("foo foo bar\n");
    await expectCode(
      workspace.patch("a.txt", { edits: [{ oldText: "foo", newText: "x" }] }),
      "patch_ambiguous",
    );
    await expectCode(
      workspace.patch("a.txt", { edits: [{ oldText: "", newText: "x" }] }),
      "invalid_request",
    );
    expect(workspace.changedFiles).toEqual([]);
  });

  it("validates the request shape, targets and content", async () => {
    const { workspace } = await open({ "a.txt": "x\n" });
    await expectCode(workspace.patch("a.txt", {}), "invalid_request");
    await expectCode(
      workspace.patch("a.txt", { edits: [], newFileContent: "" }),
      "invalid_request",
    );
    await expectCode(workspace.patch("a.txt", { newFileContent: "again" }), "already_exists");
    await expectCode(
      workspace.patch("missing.txt", { edits: [{ oldText: "x", newText: "y" }] }),
      "not_found",
    );
    await expectCode(workspace.patch("run.exe", { newFileContent: "x" }), "forbidden_type");
    await expectCode(workspace.patch("a.txt", { newFileContent: "x" }), "already_exists");
    await expectCode(workspace.patch("nodir/b.txt", { newFileContent: "x" }), "not_found");
    await expectCode(workspace.patch("b.txt", { newFileContent: "a\0b" }), "not_text");
    await expectCode(workspace.patch("A.txt", { newFileContent: "x" }), "not_found");
    await expectCode(workspace.patch("../b.txt", { newFileContent: "x" }), "invalid_path");
    await expectCode(workspace.patch(".", { newFileContent: "x" }), "invalid_request");
  });

  it("enforces write-count and size limits", async () => {
    const { workspace } = await open(
      { "a.txt": "x\n" },
      { maxWrites: 2, maxFileBytes: 64, maxTotalBytes: 200 },
    );
    await workspace.patch("b.txt", { newFileContent: "1" });
    await expectCode(workspace.patch("c.txt", { newFileContent: "y".repeat(65) }), "too_large");
    await workspace.patch("c.txt", { newFileContent: "2" });
    await expectCode(workspace.patch("d.txt", { newFileContent: "3" }), "limit_exceeded");
  });
});

describe("filesystem escape attempts", () => {
  it("rejects directory links and junctions placed inside the workspace, for every operation", async () => {
    const { workspace } = await open({ "src/a.ts": "export {};" });
    const outside = await tempDir("ca-outside-");
    await writeFile(join(outside, "secret.txt"), "TOPSECRET");
    await symlink(outside, join(workspace.root, "linked"), dirLinkType);

    await expectCode(workspace.read("linked/secret.txt"), "forbidden_entry");
    await expectCode(workspace.list("linked", false), "forbidden_entry");
    await expectCode(workspace.patch("linked/new.txt", { newFileContent: "x" }), "forbidden_entry");
    await expectCode(
      workspace.patch("linked/secret.txt", { edits: [{ oldText: "TOP", newText: "X" }] }),
      "forbidden_entry",
    );
    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("TOPSECRET");
    expect(await readdir(outside)).toEqual(["secret.txt"]);

    const listing = await workspace.list(".", true);
    expect(listing.entries.map((e) => e.path)).not.toContain("linked");
    expect((await workspace.search("TOPSECRET", {})).matches).toEqual([]);
    // A snapshot must never be silently partial: a link in the tree makes it fail.
    await expectCode(workspace.snapshot(), "forbidden_entry");
  });

  it("rejects a file link to an outside file", async () => {
    const { workspace } = await open({ "src/a.ts": "export {};" });
    const outside = await tempDir("ca-outside-");
    await writeFile(join(outside, "secret.txt"), "TOPSECRET");
    try {
      await symlink(join(outside, "secret.txt"), join(workspace.root, "src", "evil.txt"), "file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return; // File symlinks need privileges on some Windows setups.
      throw error;
    }
    await expectCode(workspace.read("src/evil.txt"), "forbidden_entry");
    await expectCode(
      workspace.patch("src/evil.txt", { edits: [{ oldText: "TOP", newText: "X" }] }),
      "forbidden_entry",
    );
    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("TOPSECRET");
  });

  it("rejects a real directory swapped for a link after creation", async () => {
    const { workspace } = await open({ "src/a.ts": "export {};" });
    const outside = await tempDir("ca-outside-");
    await writeFile(join(outside, "a.ts"), "OUTSIDE");
    const { rm } = await import("node:fs/promises");
    await rm(join(workspace.root, "src"), { recursive: true });
    await symlink(outside, join(workspace.root, "src"), dirLinkType);
    await expectCode(workspace.read("src/a.ts"), "forbidden_entry");
  });
});

describe("cleanup and isolation", () => {
  it("removes the workspace and is idempotent", async () => {
    const { workspace, parent } = await open();
    expect(await isEmptyDir(parent)).toBe(false);
    await workspace.dispose();
    await workspace.dispose();
    expect(await isEmptyDir(parent)).toBe(true);
    await expectCode(workspace.read("src/a.ts"), "workspace_setup");
  });

  it("does not follow links outside the workspace when deleting it", async () => {
    const { workspace, parent } = await open();
    const outside = await tempDir("ca-outside-");
    await writeFile(join(outside, "sentinel.txt"), "KEEP");
    await symlink(outside, join(workspace.root, "linked"), dirLinkType);
    await workspace.dispose();
    expect(await isEmptyDir(parent)).toBe(true);
    expect(await readFile(join(outside, "sentinel.txt"), "utf8")).toBe("KEEP");
    expect((await stat(outside)).isDirectory()).toBe(true);
  });

  it("keeps concurrent workspaces independent", async () => {
    const parent = await tempDir("ca-parent-");
    const fixture = await makeFixture({ "src/a.ts": "const v = 0;\n" });
    const before = await hashTree(fixture);
    const spaces = await Promise.all(
      Array.from({ length: 4 }, () => Workspace.create(fixture, { tempParent: parent })),
    );
    expect(new Set(spaces.map((w) => w.root)).size).toBe(4);
    await Promise.all(
      spaces.map((w, i) =>
        w.patch("src/a.ts", { edits: [{ oldText: "v = 0", newText: `v = ${i + 1}` }] }),
      ),
    );
    for (const [i, w] of spaces.entries()) {
      expect((await w.read("src/a.ts")).content).toBe(`const v = ${i + 1};\n`);
    }
    await Promise.all(spaces.map((w) => w.dispose()));
    expect(await isEmptyDir(parent)).toBe(true);
    expect(await hashTree(fixture)).toBe(before);
  });

  it("creates nested directories only through existing parents", async () => {
    const { workspace } = await open({ "src/a.ts": "x" });
    await mkdir(join(workspace.root, "src", "deep"));
    await workspace.patch("src/deep/b.ts", { newFileContent: "export {};" });
    expect((await workspace.read("src/deep/b.ts")).content).toBe("export {};");
  });
});
