import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceError } from "./errors.js";
import { cleanupTempDirs, makeFixture, tempDir } from "./test-support.js";
import { Workspace } from "./workspace.js";

afterEach(cleanupTempDirs);

async function open(options: { writeScope?: readonly string[] } = {}) {
  const fixture = await makeFixture({
    "src/api.ts": "export const api = 1;\n",
    "src/index.ts": "export const index = 1;\n",
    "src/other.ts": "export const other = 1;\n",
  });
  const parent = await tempDir("ca-parent-");
  const workspace = await Workspace.create(fixture, {
    tempParent: parent,
    ...(options.writeScope !== undefined ? { writeScope: options.writeScope } : {}),
  });
  return workspace;
}

async function codeOf(action: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await action();
  } catch (error) {
    if (error instanceof WorkspaceError) return error.code;
    throw error;
  }
  return undefined;
}

describe("operator-defined write scope", () => {
  it("keeps the existing workspace-wide write behaviour when no scope is supplied", async () => {
    const workspace = await open();
    await workspace.patch("src/index.ts", {
      edits: [{ oldText: "index = 1", newText: "index = 2" }],
    });
    expect((await workspace.read("src/index.ts")).content).toBe("export const index = 2;\n");
    await workspace.dispose();
  });

  it("allows writes only to scoped files while keeping workspace reads available", async () => {
    const workspace = await open({ writeScope: ["src/api.ts"] });
    expect((await workspace.read("src/index.ts")).content).toBe("export const index = 1;\n");
    expect((await workspace.list("src", false)).entries.map((e) => e.path)).toEqual([
      "src/api.ts",
      "src/index.ts",
      "src/other.ts",
    ]);

    const changed = await workspace.patch("src/api.ts", {
      edits: [{ oldText: "api = 1", newText: "api = 2" }],
    });
    expect(changed).toMatchObject({ path: "src/api.ts", replacements: 1 });

    expect(
      await codeOf(() =>
        workspace.patch("src/index.ts", { edits: [{ oldText: "index = 1", newText: "x" }] }),
      ),
    ).toBe("write_scope_denied");
    expect(
      await codeOf(() => workspace.patch("src/new.ts", { newFileContent: "export {};\n" })),
    ).toBe("write_scope_denied");

    const files = await workspace.snapshot();
    expect(files["src/api.ts"]).toBe("export const api = 2;\n");
    expect(files["src/index.ts"]).toBe("export const index = 1;\n");
    expect(files["src/new.ts"]).toBeUndefined();
    await workspace.dispose();
  });

  it("treats an empty scope as read-only but leaves reading available", async () => {
    const workspace = await open({ writeScope: [] });
    expect((await workspace.read("src/api.ts")).content).toBe("export const api = 1;\n");
    expect(await codeOf(() => workspace.patch("src/api.ts", { newFileContent: "x" }))).toBe(
      "write_scope_denied",
    );
    await workspace.dispose();
  });

  it("validates scope entries with the existing path rules and rejects a root entry", async () => {
    for (const bad of [["/abs.ts"], ["../outside.ts"], ["src/../x.ts"], ["src\\x.ts"], ["."], [""]])
      expect(await codeOf(() => open({ writeScope: bad })), JSON.stringify(bad)).toBe(
        "invalid_path",
      );
    expect(await codeOf(() => open({ writeScope: ["src/api.ts", "src/api.ts"] }))).toBeUndefined();
    expect(await codeOf(() => open({ writeScope: {} as unknown as string[] }))).toBe(
      "invalid_request",
    );
    expect(
      await codeOf(() =>
        open({ writeScope: Array.from({ length: 201 }, (_, i) => `src/f${i}.ts`) }),
      ),
    ).toBe("invalid_request");
  });

  it("rejects a multi-file batch with an unauthorized file before changing any file", async () => {
    const workspace = await open({ writeScope: ["src/api.ts"] });
    const before = await workspace.snapshot();
    const writesBefore = workspace.changedFiles;

    expect(
      await codeOf(() =>
        workspace.patchMany([
          { path: "src/api.ts", edits: [{ oldText: "api = 1", newText: "api = 2" }] },
          { path: "src/index.ts", edits: [{ oldText: "index = 1", newText: "index = 2" }] },
        ]),
      ),
    ).toBe("write_scope_denied");
    expect(await workspace.snapshot()).toEqual(before);
    expect(workspace.changedFiles).toEqual(writesBefore);

    // The rejected batch left the allowed file writable and the write budget intact.
    await workspace.patch("src/api.ts", { edits: [{ oldText: "api = 1", newText: "api = 2" }] });
    expect((await workspace.read("src/api.ts")).content).toBe("export const api = 2;\n");
    await workspace.dispose();
  });

  it("applies an authorized multi-file batch together and never partially applies an invalid one", async () => {
    const workspace = await open({ writeScope: ["src/api.ts", "src/index.ts"] });
    const before = await workspace.snapshot();
    expect(
      await codeOf(() =>
        workspace.patchMany([
          { path: "src/api.ts", edits: [{ oldText: "api = 1", newText: "api = 2" }] },
          { path: "src/index.ts", edits: [{ oldText: "missing", newText: "x" }] },
        ]),
      ),
    ).toBe("patch_no_match");
    expect(await workspace.snapshot()).toEqual(before);
    expect(workspace.changedFiles).toEqual([]);

    const results = await workspace.patchMany([
      { path: "src/api.ts", edits: [{ oldText: "api = 1", newText: "api = 2" }] },
      { path: "src/index.ts", edits: [{ oldText: "index = 1", newText: "index = 2" }] },
    ]);
    expect(results.map((r) => r.path)).toEqual(["src/api.ts", "src/index.ts"]);
    expect(workspace.changedFiles).toEqual(["src/api.ts", "src/index.ts"]);
    expect((await workspace.read("src/index.ts")).content).toBe("export const index = 2;\n");
    await workspace.dispose();
  });
});
