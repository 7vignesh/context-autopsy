import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { ReconstructedItem } from "@context-autopsy/context";
import { createRevision } from "@context-autopsy/context";
import { cleanupDirs, makeSource } from "./test-support.js";
import { metadataFromCorpus, rankCandidates } from "./suspicion.js";
import type { ItemMetadata } from "./suspicion.js";

afterEach(cleanupDirs);

function item(id: string, content: string): ReconstructedItem {
  const r = createRevision({
    itemId: id,
    content,
    sourceType: "memory",
    sourceRef: `memory/${id}`,
    project: "app",
  });
  return {
    revisionId: r.revisionId,
    sourceType: r.sourceType,
    sourceRef: r.sourceRef,
    content: r.content,
    contentHash: r.contentHash,
  };
}

describe("rankCandidates", () => {
  it("flags two items that cover one topic with different identifiers, with evidence", async () => {
    const fx = await makeSource();
    const { source } = fx.loadedSource;
    const report = rankCandidates({
      items: source.items,
      taskProject: fx.loaded.scenario.context.project,
      metadata: metadataFromCorpus(fx.loaded.scenario.context.items),
      referenceTime: "2026-03-01T00:00:00.000Z",
      failedObservations: source.failedObservations,
    });
    const top = report.candidates.map((c) => c.revisionId);
    expect(top).toEqual(["dec-u01@1", "mem-u02@1"]);
    for (const c of report.candidates) {
      expect(c.score).toBeGreaterThanOrEqual(0.4);
      const signal = c.signals.find((s) => s.kind === "conflicts_with");
      expect(signal?.explanation).toMatch(/same topic/);
      expect(signal?.evidence["otherRevisionId"]).toBeDefined();
    }
    // The rules cannot tell which of two conflicting items is wrong. The report says so.
    expect(report.ambiguousTop).toBe(true);
    expect(report.insufficient).toBe(false);
    expect(report.notice).toMatch(/hypothesis/);
  });

  it("is deterministic and independent of the order the items arrive in", () => {
    const items = [
      item("a-1", "Event names use dotted words like order.created for audit events."),
      item("b-2", "Event names use upper snake case like ORDER_CREATED for audit events."),
      item("c-3", "Releases ship monthly."),
    ];
    const one = rankCandidates({ items, taskProject: "app" });
    const two = rankCandidates({ items: [...items].reverse(), taskProject: "app" });
    expect(two.candidates.map((c) => c.revisionId)).toEqual(
      one.candidates.map((c) => c.revisionId),
    );
    expect(rankCandidates({ items, taskProject: "app" })).toEqual(one);
  });

  it("reports insufficient evidence instead of inventing a suspect", () => {
    const report = rankCandidates({
      items: [item("a-1", "Releases ship monthly."), item("b-2", "Tests live in the test folder.")],
      taskProject: "app",
    });
    expect(report.insufficient).toBe(true);
    expect(report.candidates).toEqual([]);
  });

  it("uses validity, supersession, namespace and age metadata", () => {
    const items = ["a-1", "b-2", "c-3", "d-4", "e-5"].map((id) =>
      item(id, `Unrelated text ${id}.`),
    );
    const metadata = new Map<string, ItemMetadata>([
      ["a-1@1", { supersededBy: "a-9", createdAt: "2026-01-01T00:00:00.000Z" }],
      ["b-2@1", { validUntil: "2026-01-02T00:00:00.000Z" }],
      ["c-3@1", { project: "other-project" }],
      ["d-4@1", { createdAt: "2020-01-01T00:00:00.000Z" }],
      ["e-5@1", { validFrom: "2030-01-01T00:00:00.000Z" }],
    ]);
    const report = rankCandidates({
      items,
      taskProject: "app",
      metadata,
      referenceTime: "2026-06-01T00:00:00.000Z",
    });
    const kinds = Object.fromEntries(
      report.candidates.map((c) => [c.revisionId, c.signals.map((s) => s.kind)]),
    );
    expect(kinds["a-1@1"]).toEqual(["superseded"]);
    expect(kinds["b-2@1"]).toEqual(["expired"]);
    expect(kinds["c-3@1"]).toEqual(["cross_project"]);
    expect(kinds["d-4@1"]).toEqual(["age"]);
    expect(kinds["e-5@1"]).toEqual(["not_yet_valid"]);
    // The age signal alone is below the minimum score, so it is a hint, not a suspect.
    expect(report.candidates.find((c) => c.revisionId === "d-4@1")?.score).toBeLessThan(0.3);
    expect(report.candidates[0]?.score).toBeGreaterThanOrEqual(0.5);
  });

  it("skips metadata signals when no metadata is available", () => {
    const report = rankCandidates({
      items: [item("a-1", "Alpha beta gamma delta."), item("b-2", "Epsilon zeta eta theta.")],
      taskProject: "app",
    });
    expect(report.candidates).toEqual([]);
  });

  it("supports manual selection, including items with no signals, and rejects unknown ones", () => {
    const items = [item("a-1", "Releases ship monthly."), item("b-2", "Tests live in test.")];
    const report = rankCandidates({ items, taskProject: "app", selected: ["b-2@1"] });
    expect(report.insufficient).toBe(true);
    expect(report.candidates).toEqual([
      { revisionId: "b-2@1", position: 2, score: 0, signals: [], selectedManually: true },
    ]);
    expect(() => rankCandidates({ items, taskProject: "app", selected: ["zz@1"] })).toThrowError(
      expect.objectContaining({ code: "invalid_input" }) as Error,
    );
  });

  it("uses only the observed text of failed checks, from identifiers", () => {
    const items = [
      item("a-1", "Call record with ORDER_REFUNDED style names."),
      item("b-2", "Other text here."),
    ];
    const report = rankCandidates({
      items,
      taskProject: "app",
      failedObservations: ['literal "ORDER_REFUNDED" found'],
    });
    expect(report.candidates[0]?.signals.map((s) => s.kind)).toEqual(["verifier_overlap"]);
  });
});

describe("no ground-truth leakage into ranking", () => {
  const source = readFileSync(new URL("./suspicion.ts", import.meta.url), "utf8");

  it("the module takes no scenario and mentions no ground-truth fields", () => {
    expect(source).not.toMatch(/groundTruth|faultyRevisionIds|faultDescription|expectedFault/);
    expect(source).not.toMatch(/from "\.\.\/lab\//);
    expect(source).not.toMatch(/scenario/i);
  });

  it("the same delivered context gets the same ranking whatever the scenario labels say", async () => {
    const fx = await makeSource();
    const relabelled = structuredClone(fx.loaded);
    relabelled.scenario.groundTruth.faultyRevisionIds.splice(0, 1, "dec-u01@1");
    const rank = (loaded: typeof fx.loaded) =>
      rankCandidates({
        items: fx.loadedSource.source.items,
        taskProject: loaded.scenario.context.project,
        metadata: metadataFromCorpus(loaded.scenario.context.items),
        referenceTime: "2026-03-01T00:00:00.000Z",
      });
    expect(rank(relabelled)).toEqual(rank(fx.loaded));
  });
});
