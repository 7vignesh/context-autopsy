import { describe, expect, it } from "vitest";
import { ContextError } from "./errors.js";
import { rankRevisions, resolveProjects, tokenize, validateRetrievalRequest } from "./retrieval.js";
import { revision } from "./test-support.js";

const docs = [
  revision({ itemId: "b-doc", content: "Tag helpers normalize tags to lower case." }),
  revision({
    itemId: "a-doc",
    content: "Tag helpers normalize tags to lower case in a different way.",
  }),
  revision({ itemId: "release", content: "Releases ship on the first Tuesday of each month." }),
  revision({ itemId: "tagless", content: "Nothing relevant here at all, just filler words." }),
];

describe("tokenize", () => {
  it("lowercases, splits on punctuation, and drops stopwords and one-letter tokens", () => {
    expect(tokenize("The Tag-Helpers, in src/text.ts: a b1!")).toEqual([
      "tag",
      "helpers",
      "src",
      "text",
      "ts",
      "b1",
    ]);
  });
});

describe("rankRevisions", () => {
  it("ranks by score, reports matched terms, and ignores revisions with no match", () => {
    const { candidates, considered } = rankRevisions("normalize tag helpers", docs, 5);
    expect(considered).toBe(4);
    expect(candidates.map((c) => c.revision.itemId)).toEqual(["b-doc", "a-doc"]);
    expect(candidates.map((c) => c.rank)).toEqual([1, 2]);
    expect(candidates[0]?.matchedTerms).toEqual(["helpers", "normalize", "tag"]);
    expect(candidates[0]!.score).toBeGreaterThan(candidates[1]!.score);
  });

  it("is deterministic and independent of input order", () => {
    const baseline = rankRevisions("tag helpers lower case", docs, 5);
    for (const permutation of [[...docs].reverse(), [docs[2]!, docs[0]!, docs[3]!, docs[1]!]]) {
      const again = rankRevisions("tag helpers lower case", permutation, 5);
      expect(again.candidates.map((c) => [c.revision.revisionId, c.score])).toEqual(
        baseline.candidates.map((c) => [c.revision.revisionId, c.score]),
      );
    }
  });

  it("breaks exact score ties by item ID ascending", () => {
    const a = revision({ itemId: "alpha", content: "unique keyword alpha beta" });
    const b = revision({ itemId: "bravo", content: "unique keyword gamma delta" });
    const result = rankRevisions("keyword", [b, a], 5);
    expect(result.candidates[0]?.score).toBe(result.candidates[1]?.score);
    expect(result.candidates.map((c) => c.revision.itemId)).toEqual(["alpha", "bravo"]);
  });

  it("honors topK", () => {
    expect(rankRevisions("tag", docs, 1).candidates).toHaveLength(1);
  });

  it("deduplicates identical content and keeps the best-ranked copy", () => {
    const original = revision({ itemId: "copy-b", content: "Same text about tags." });
    const copy = revision({ itemId: "copy-a", content: "Same text about tags." });
    const { candidates, deduplicated } = rankRevisions("tags", [original, copy], 5);
    expect(candidates.map((c) => c.revision.itemId)).toEqual(["copy-a"]);
    expect(deduplicated).toHaveLength(1);
    expect(deduplicated[0]).toMatchObject({ duplicateOfRevisionId: "copy-a@1" });
    expect(deduplicated[0]?.revision.itemId).toBe("copy-b");
  });

  it("returns nothing for stopword-only or unmatched queries", () => {
    expect(rankRevisions("the of and", docs, 5).candidates).toEqual([]);
    expect(rankRevisions("zzzz", docs, 5).candidates).toEqual([]);
    expect(rankRevisions("tag", [], 5)).toMatchObject({ candidates: [], considered: 0 });
  });

  it("does not match word forms: this is keyword matching only", () => {
    expect(rankRevisions("normalization", docs, 5).candidates).toEqual([]);
  });
});

describe("request validation and namespaces", () => {
  it("validates project, query and topK", () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return (e as ContextError).code;
      }
    };
    expect(validateRetrievalRequest({ project: "notes-demo", query: "x" })).toEqual({ topK: 5 });
    expect(code(() => validateRetrievalRequest({ project: "Bad Name", query: "x" }))).toBe(
      "invalid_input",
    );
    expect(code(() => validateRetrievalRequest({ project: "p", query: "  " }))).toBe(
      "invalid_input",
    );
    expect(code(() => validateRetrievalRequest({ project: "p", query: "x".repeat(501) }))).toBe(
      "invalid_input",
    );
    expect(code(() => validateRetrievalRequest({ project: "p", query: "x", topK: 0 }))).toBe(
      "invalid_input",
    );
    expect(code(() => validateRetrievalRequest({ project: "p", query: "x", topK: 21 }))).toBe(
      "invalid_input",
    );
    expect(code(() => validateRetrievalRequest({ project: "p", query: "x", topK: 1.5 }))).toBe(
      "invalid_input",
    );
  });

  it("allows extra namespaces only when they are enabled synthetic corpora", () => {
    const enabled = new Set(["synthetic-stale"]);
    expect(resolveProjects({ project: "notes-demo", query: "x" }, enabled)).toEqual(["notes-demo"]);
    expect(
      resolveProjects(
        { project: "notes-demo", query: "x", includeProjects: ["synthetic-stale"] },
        enabled,
      ),
    ).toEqual(["notes-demo", "synthetic-stale"]);
    for (const extra of ["other-real-project", "synthetic-unlisted", "notes-demo2"]) {
      expect(() =>
        resolveProjects({ project: "notes-demo", query: "x", includeProjects: [extra] }, enabled),
      ).toThrow(/synthetic corpus/);
    }
    // A real project cannot be enabled by listing it: the prefix is required as well.
    expect(() =>
      resolveProjects(
        { project: "notes-demo", query: "x", includeProjects: ["other"] },
        new Set(["other"]),
      ),
    ).toThrow(/synthetic corpus/);
  });
});
