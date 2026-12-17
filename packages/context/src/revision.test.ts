import { describe, expect, it } from "vitest";
import { ContextError } from "./errors.js";
import { createRevision, parseRevision, sha256Hex } from "./revision.js";
import { CONTEXT_LIMITS, CONTEXT_SCHEMA_VERSION } from "./schema.js";
import { revision } from "./test-support.js";

const T1 = new Date("2026-02-01T00:00:00.000Z");

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof ContextError ? error.code : "other";
  }
  return undefined;
}

describe("sha256Hex", () => {
  it("matches a known SHA-256 vector and hashes UTF-8", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("é")).not.toBe(sha256Hex("e"));
  });
});

describe("createRevision validation", () => {
  const valid = {
    content: "x",
    sourceType: "memory",
    sourceRef: "memory/x",
    project: "notes-demo",
  } as const;

  it("accepts all four source types and optional metadata", () => {
    for (const sourceType of ["memory", "documentation", "conversation", "decision"] as const) {
      expect(createRevision({ ...valid, sourceType }).sourceType).toBe(sourceType);
    }
    const full = createRevision({
      ...valid,
      tags: ["a", "b-c"],
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: "2026-12-31T00:00:00.000Z",
      supersededBy: "other-item",
    });
    expect(full).toMatchObject({
      tags: ["a", "b-c"],
      supersededBy: "other-item",
      schemaVersion: CONTEXT_SCHEMA_VERSION,
    });
  });

  it.each([
    ["empty content", { content: "" }],
    ["blank content", { content: "   \n" }],
    ["NUL in content", { content: "a\0b" }],
    ["content over the limit", { content: "x".repeat(CONTEXT_LIMITS.maxContentChars + 1) }],
    ["unknown source type", { sourceType: "email" }],
    ["uppercase project", { project: "Notes" }],
    ["project with a slash", { project: "a/b" }],
    ["source ref with spaces", { sourceRef: "has space" }],
    ["too many tags", { tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }],
    ["bad tag", { tags: ["Has Space"] }],
    ["bad item id", { itemId: "../x" }],
    ["fake timestamp", { createdAt: "2026-13-45T00:00:00.000Z" }],
    ["timestamp without milliseconds", { createdAt: "2026-01-01T00:00:00Z" }],
    [
      "validFrom after validUntil",
      { validFrom: "2026-05-01T00:00:00.000Z", validUntil: "2026-01-01T00:00:00.000Z" },
    ],
    ["unknown key", { revisionId: "forced@1" }],
  ])("rejects %s", (_label, patch) => {
    expect(code(() => createRevision({ ...valid, ...patch } as never))).toBe("invalid_input");
  });

  it("does not echo content in validation errors", () => {
    try {
      createRevision({ ...valid, content: `SECRET${"x".repeat(9000)}` });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain("SECRET");
    }
  });
});

describe("identity, hashing and immutability", () => {
  it("assigns a stable item ID, revision number, revision ID and content hash", () => {
    const first = revision({ itemId: "tags-doc" });
    expect(first).toMatchObject({
      itemId: "tags-doc",
      revisionId: "tags-doc@1",
      revisionNumber: 1,
    });
    expect(first.contentHash).toBe(sha256Hex(first.content));
    expect(revision().itemId).toMatch(/^itm_[0-9a-f-]{36}$/);
  });

  it("is deterministic for the same input and clock", () => {
    expect(revision({ itemId: "a" })).toEqual(revision({ itemId: "a" }));
  });

  it("makes a new revision of the same item without touching the old one", () => {
    const v1 = revision({ itemId: "tags-doc" });
    const copy = structuredClone(v1);
    const v2 = createRevision(
      {
        content: "New text.",
        sourceType: "documentation",
        sourceRef: "docs/tags.md",
        project: "notes-demo",
      },
      { previous: v1, now: T1 },
    );
    expect(v2).toMatchObject({
      itemId: "tags-doc",
      revisionId: "tags-doc@2",
      revisionNumber: 2,
      createdAt: T1.toISOString(),
    });
    expect(v2.contentHash).not.toBe(v1.contentHash);
    expect(v1).toEqual(copy);
  });

  it("freezes revisions deeply", () => {
    const v1 = revision({ tags: ["a"] });
    expect(Object.isFrozen(v1)).toBe(true);
    expect(Object.isFrozen(v1.tags)).toBe(true);
    expect(() => {
      (v1 as { content: string }).content = "changed";
    }).toThrow(TypeError);
  });

  it("rejects moving an item to another project, a mismatched ID, and a no-op revision", () => {
    const v1 = revision({ itemId: "a" });
    const base = {
      content: v1.content,
      sourceType: v1.sourceType,
      sourceRef: v1.sourceRef,
      project: v1.project,
    };
    expect(code(() => createRevision({ ...base, project: "other" }, { previous: v1 }))).toBe(
      "invalid_input",
    );
    expect(code(() => createRevision({ ...base, itemId: "b" }, { previous: v1 }))).toBe(
      "invalid_input",
    );
    expect(code(() => createRevision(base, { previous: v1 }))).toBe("no_change");
    expect(
      code(() => createRevision({ ...base, supersededBy: "z" }, { previous: v1 })),
    ).toBeUndefined();
  });

  it("detects tampering when a stored revision is parsed", () => {
    const v1 = revision({ itemId: "a" });
    expect(code(() => parseRevision({ ...v1, content: "tampered" }))).toBe("hash_mismatch");
    expect(code(() => parseRevision({ ...v1, revisionId: "a@2" }))).toBe("invalid_revision");
    expect(code(() => parseRevision({ ...v1, extra: 1 }))).toBe("invalid_revision");
    expect(parseRevision(JSON.parse(JSON.stringify(v1)))).toEqual(v1);
  });
});
