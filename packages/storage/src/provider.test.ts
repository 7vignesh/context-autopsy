import { afterEach, describe, expect, it } from "vitest";
import { ContextError } from "@context-autopsy/context";
import { cleanup, setup } from "./test-support.js";

afterEach(cleanup);

const T0 = new Date("2026-01-01T00:00:00.000Z");
const doc = (project: string, content: string) =>
  ({ sourceType: "documentation", sourceRef: "docs/x.md", project, content }) as const;

function seeded(options: { enabledSyntheticCorpora?: string[] } = {}) {
  const ctx = setup(options);
  ctx.repository.createItem(
    { ...doc("notes-demo", "Tag helpers normalize tags to lower case."), itemId: "tags" },
    T0,
  );
  ctx.repository.createItem(
    { ...doc("notes-demo", "Releases ship on the first Tuesday."), itemId: "release" },
    T0,
  );
  ctx.repository.createItem(
    { ...doc("other-team", "Tag helpers are owned by the other team."), itemId: "foreign" },
    T0,
  );
  ctx.repository.createItem(
    { ...doc("synthetic-stale", "Tag helpers keep casing as typed."), itemId: "stale" },
    T0,
  );
  return ctx;
}

describe("SqliteContextProvider", () => {
  it("returns ranked candidates with metadata, timestamps and a retrieval ID", async () => {
    const { provider } = seeded();
    const result = await provider.retrieve({
      project: "notes-demo",
      query: "tag helpers lower case",
    });
    expect(result).toMatchObject({
      algorithm: "bm25-lite",
      algorithmVersion: 1,
      project: "notes-demo",
      projects: ["notes-demo"],
      topK: 5,
      considered: 2,
    });
    expect(result.retrievalId).toMatch(/^ret_[0-9a-f-]{36}$/);
    expect(Date.parse(result.retrievedAt)).not.toBeNaN();
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.candidates.map((c) => [c.rank, c.revision.itemId])).toEqual([[1, "tags"]]);
    expect(result.candidates[0]!.matchedTerms).toContain("tag");
  });

  it("never returns another namespace by default", async () => {
    const { provider } = seeded();
    const result = await provider.retrieve({
      project: "notes-demo",
      query: "tag helpers owned team stale casing",
    });
    expect(result.candidates.map((c) => c.revision.project)).toEqual(["notes-demo"]);
    const other = await provider.retrieve({ project: "other-team", query: "tag helpers" });
    expect(other.candidates.map((c) => c.revision.itemId)).toEqual(["foreign"]);
  });

  it("allows an explicitly enabled synthetic corpus, and nothing else", async () => {
    const { provider } = seeded({ enabledSyntheticCorpora: ["synthetic-stale"] });
    const mixed = await provider.retrieve({
      project: "notes-demo",
      query: "tag helpers",
      includeProjects: ["synthetic-stale"],
    });
    expect(mixed.candidates.map((c) => c.revision.project).sort()).toEqual([
      "notes-demo",
      "synthetic-stale",
    ]);
    expect(mixed.projects).toEqual(["notes-demo", "synthetic-stale"]);
    await expect(
      provider.retrieve({ project: "notes-demo", query: "tag", includeProjects: ["other-team"] }),
    ).rejects.toThrow(ContextError);
    const strict = seeded().provider;
    await expect(
      strict.retrieve({
        project: "notes-demo",
        query: "tag",
        includeProjects: ["synthetic-stale"],
      }),
    ).rejects.toThrow(/synthetic corpus/);
  });

  it("is deterministic across repeated calls", async () => {
    const { provider } = seeded({ enabledSyntheticCorpora: ["synthetic-stale"] });
    const request = {
      project: "notes-demo",
      query: "tag helpers lower case casing",
      includeProjects: ["synthetic-stale"],
    };
    const first = await provider.retrieve(request);
    for (let i = 0; i < 3; i++) {
      const again = await provider.retrieve(request);
      expect(again.candidates.map((c) => [c.revision.revisionId, c.rank, c.score])).toEqual(
        first.candidates.map((c) => [c.revision.revisionId, c.rank, c.score]),
      );
    }
  });

  it("searches only current revisions and skips deleted items", async () => {
    const { provider, repository } = seeded();
    repository.addRevision(
      "release",
      { ...doc("notes-demo", "Tag release notes now mention tags.") },
      T0,
    );
    const result = await provider.retrieve({ project: "notes-demo", query: "tuesday tag" });
    expect(result.candidates.map((c) => c.revision.revisionId)).toEqual(
      expect.arrayContaining(["tags@1", "release@2"]),
    );
    expect(result.candidates.every((c) => c.revision.revisionId !== "release@1")).toBe(true);
    repository.deleteItem("tags");
    const after = await provider.retrieve({ project: "notes-demo", query: "tag helpers" });
    expect(after.candidates.map((c) => c.revision.itemId)).toEqual(["release"]);
  });

  it("returns superseded revisions as candidates and leaves the choice to assembly", async () => {
    const { provider, repository } = seeded();
    repository.addRevision(
      "tags",
      {
        ...doc("notes-demo", "Tag helpers normalize tags to lower case."),
        supersededBy: "release",
      },
      T0,
    );
    const result = await provider.retrieve({ project: "notes-demo", query: "tag helpers" });
    expect(result.candidates[0]?.revision.supersededBy).toBe("release");
  });

  it("deduplicates identical content and bounds topK", async () => {
    const { provider, repository } = seeded();
    for (const id of ["dup-1", "dup-2", "dup-3"]) {
      repository.createItem(
        { ...doc("notes-demo", "Exactly the same sentence about tag helpers."), itemId: id },
        T0,
      );
    }
    const result = await provider.retrieve({
      project: "notes-demo",
      query: "tag helpers sentence",
      topK: 2,
    });
    expect(result.candidates).toHaveLength(2);
    expect(result.deduplicated.map((d) => d.revision.itemId).sort()).toEqual(["dup-2", "dup-3"]);
    await expect(
      provider.retrieve({ project: "notes-demo", query: "x", topK: 21 }),
    ).rejects.toThrow(ContextError);
  });

  it("treats a SQL-looking query as plain text", async () => {
    const { provider, db } = seeded();
    const result = await provider.retrieve({
      project: "notes-demo",
      query: "'; DROP TABLE context_revisions; --",
    });
    expect(result.candidates).toEqual([]);
    expect(db.get("SELECT COUNT(*) AS n FROM context_revisions")).toEqual({ n: 4 });
  });
});
