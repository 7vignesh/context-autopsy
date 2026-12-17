import { afterEach, describe, expect, it } from "vitest";
import { ContextError, sha256Hex } from "@context-autopsy/context";
import { cleanup, setup } from "./test-support.js";

afterEach(cleanup);

const base = {
  sourceType: "documentation",
  sourceRef: "docs/a.md",
  project: "notes-demo",
} as const;
const T0 = new Date("2026-01-01T00:00:00.000Z");
const T1 = new Date("2026-02-01T00:00:00.000Z");

describe("ContextRepository", () => {
  it("stores an item with its first revision and reads it back identically", () => {
    const { repository } = setup();
    const created = repository.createItem(
      { ...base, itemId: "doc-a", content: "Tag helpers.", tags: ["tags"] },
      T0,
    );
    expect(repository.getRevision("doc-a@1")).toEqual(created);
    expect(repository.getLatest("doc-a")).toEqual(created);
  });

  it("adds revisions without changing earlier ones", () => {
    const { repository } = setup();
    const v1 = repository.createItem({ ...base, itemId: "doc-a", content: "Version one." }, T0);
    const v2 = repository.addRevision("doc-a", { ...base, content: "Version two." }, T1);
    expect(v2).toMatchObject({ revisionId: "doc-a@2", revisionNumber: 2 });
    expect(repository.getRevision("doc-a@1")).toEqual(v1);
    expect(repository.listRevisions("doc-a").map((r) => r.content)).toEqual([
      "Version one.",
      "Version two.",
    ]);
    expect(repository.getLatest("doc-a")?.revisionId).toBe("doc-a@2");
  });

  it("rejects duplicate IDs, unknown items, no-op edits, and namespace moves atomically", () => {
    const { repository, db } = setup();
    repository.createItem({ ...base, itemId: "doc-a", content: "One." }, T0);
    expect(() =>
      repository.createItem({ ...base, itemId: "doc-a", content: "Other." }, T0),
    ).toThrow();
    expect(() => repository.addRevision("missing", { ...base, content: "x" }, T1)).toThrow(
      ContextError,
    );
    expect(() => repository.addRevision("doc-a", { ...base, content: "One." }, T1)).toThrow(
      /identical/,
    );
    expect(() =>
      repository.addRevision("doc-a", { ...base, content: "Two.", project: "other" }, T1),
    ).toThrow(/project/);
    expect(db.get("SELECT COUNT(*) AS n FROM context_revisions")).toEqual({ n: 1 });
    // A failed create leaves no orphan item behind.
    expect(() => repository.createItem({ ...base, itemId: "doc-b", content: "" }, T0)).toThrow();
    expect(db.get("SELECT COUNT(*) AS n FROM context_items")).toEqual({ n: 1 });
  });

  it("makes revisions immutable at the database level", () => {
    const { repository, db } = setup();
    repository.createItem({ ...base, itemId: "doc-a", content: "Original." }, T0);
    expect(() =>
      db.run("UPDATE context_revisions SET content = 'edited' WHERE revision_id = 'doc-a@1'"),
    ).toThrow(/immutable/);
    expect(repository.getRevision("doc-a@1")?.content).toBe("Original.");
  });

  it("lists only the latest, undeleted revisions, per namespace", () => {
    const { repository } = setup();
    repository.createItem({ ...base, itemId: "a", content: "Old text." }, T0);
    repository.addRevision("a", { ...base, content: "New text." }, T1);
    repository.createItem({ ...base, itemId: "b", content: "Other." }, T0);
    repository.createItem(
      { ...base, itemId: "c", content: "Elsewhere.", project: "other-project" },
      T0,
    );
    expect(repository.listCurrent(["notes-demo"]).map((r) => r.revisionId)).toEqual(["a@2", "b@1"]);
    expect(repository.listCurrent(["notes-demo", "other-project"]).map((r) => r.itemId)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(repository.listCurrent([])).toEqual([]);
    expect(repository.deleteItem("b")).toBe(true);
    expect(repository.deleteItem("b")).toBe(false);
    expect(repository.listCurrent(["notes-demo"]).map((r) => r.itemId)).toEqual(["a"]);
    expect(repository.getRevision("b@1")?.content).toBe("Other."); // Deleted items keep their history.
    expect(() => repository.addRevision("b", { ...base, content: "Revived." }, T1)).toThrow(
      /deleted/,
    );
  });

  it("purges an item and its revisions permanently", () => {
    const { repository, db } = setup();
    repository.createItem({ ...base, itemId: "a", content: "One." }, T0);
    repository.addRevision("a", { ...base, content: "Two." }, T1);
    expect(repository.purgeItem("a")).toBe(true);
    expect(repository.getRevision("a@1")).toBeUndefined();
    expect(db.get("SELECT COUNT(*) AS n FROM context_revisions")).toEqual({ n: 0 });
    expect(repository.purgeItem("a")).toBe(false);
  });

  it("detects a stored revision whose content no longer matches its hash", () => {
    const { repository, db } = setup();
    db.run(
      "INSERT INTO context_items (item_id, project, created_at) VALUES ('bad','notes-demo','2026-01-01T00:00:00.000Z')",
    );
    db.run(
      `INSERT INTO context_revisions (revision_id, item_id, revision_number, content, content_hash, source_type, source_ref,
        project, created_at, tags_json, schema_version) VALUES ('bad@1','bad',1,'content',?, 'memory','m/x','notes-demo','2026-01-01T00:00:00.000Z','[]',1)`,
      [sha256Hex("something else")],
    );
    expect(() => repository.getRevision("bad@1")).toThrow(/hash/);
  });

  it("stores hostile content and metadata as data", () => {
    const { repository } = setup();
    const evil = "'); DROP TABLE context_revisions; -- \" \\ \u0000-free";
    repository.createItem(
      { ...base, itemId: "evil", content: evil.replace("\u0000-free", "free") },
      T0,
    );
    expect(repository.getRevision("evil@1")?.content).toContain("DROP TABLE");
    expect(repository.listCurrent(["notes-demo"])).toHaveLength(1);
  });
});
