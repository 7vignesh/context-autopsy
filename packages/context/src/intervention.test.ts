import { describe, expect, it } from "vitest";
import { assembleContext, reconstructContext } from "./assembly.js";
import type { AssemblySnapshot } from "./assembly.js";
import { ContextError } from "./errors.js";
import { applyIntervention } from "./intervention.js";
import type { InterventionItem, InterventionSpec } from "./intervention.js";
import { RETRIEVAL_ALGORITHM, RETRIEVAL_ALGORITHM_VERSION, rankRevisions } from "./retrieval.js";
import type { RetrievalResult } from "./retrieval.js";
import { sha256Hex } from "./revision.js";
import type { ContextItemRevision } from "./schema.js";
import { revision } from "./test-support.js";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const docs: ContextItemRevision[] = [
  revision({
    itemId: "a",
    content: "Audit helpers record events with dotted names such as order.created.",
  }),
  revision({
    itemId: "b",
    content: "Audit helpers record events with upper case names such as ORDER_CREATED.",
  }),
  revision({ itemId: "c", content: "Audit events are reviewed weekly by the dashboards team." }),
  revision({
    itemId: "d",
    content: "Audit helpers live in src/audit.ts next to the record function.",
  }),
];

function retrieval(items: ContextItemRevision[]): RetrievalResult {
  const ranking = rankRevisions("audit helpers record events", items, 10);
  return {
    retrievalId: "ret_00000000-0000-0000-0000-000000000000",
    algorithm: RETRIEVAL_ALGORITHM,
    algorithmVersion: RETRIEVAL_ALGORITHM_VERSION,
    project: "notes-demo",
    projects: ["notes-demo"],
    query: "audit helpers record events",
    topK: 10,
    retrievedAt: NOW.toISOString(),
    durationMs: 0,
    considered: ranking.considered,
    candidates: ranking.candidates,
    deduplicated: ranking.deduplicated,
  };
}
const source = (config = {}): AssemblySnapshot =>
  assembleContext({
    runId: "source-run",
    taskInstructions: "task",
    retrieval: retrieval(docs),
    config,
    now: NOW,
    snapshotId: "asm_11111111-1111-1111-1111-111111111111",
  });
const apply = (spec: InterventionSpec, snap = source()) =>
  applyIntervention(snap, spec, { runId: "replay-1", project: "notes-demo", now: NOW });
const item = (overrides: Partial<InterventionItem> = {}): InterventionItem => ({
  itemId: "new-1",
  content: "Audit event names are dotted lowercase words.",
  sourceType: "decision",
  sourceRef: "decisions/audit.md",
  ...overrides,
});
const ids = (s: AssemblySnapshot) => s.included.map((e) => e.revisionId);

describe("baseline", () => {
  it("keeps the delivered payload byte for byte and changes only the run and snapshot identity", () => {
    const original = source();
    const { snapshot, manifest } = apply({ type: "baseline" }, original);
    expect(snapshot.payload).toBe(original.payload);
    expect(snapshot.payloadHash).toBe(original.payloadHash);
    expect(snapshot.included.map((e) => ({ ...e, position: 0 }))).toEqual(
      original.included.map((e) => ({ ...e, position: 0 })),
    );
    expect(snapshot.snapshotId).not.toBe(original.snapshotId);
    expect(snapshot.runId).toBe("replay-1");
    expect(manifest).toMatchObject({
      type: "baseline",
      resultPayloadHash: original.payloadHash,
      originalPayloadHash: original.payloadHash,
    });
  });
});

describe("remove", () => {
  it("drops one revision, keeps every other item and its order, and backfills nothing", () => {
    const original = source({ maxItems: 3 });
    expect(original.included).toHaveLength(3);
    expect(original.excluded.map((e) => e.reason)).toEqual(["max_items"]);
    const victim = original.included[1]!.revisionId;
    const { snapshot, manifest } = apply({ type: "remove", revisionId: victim }, original);
    expect(ids(snapshot)).toEqual(ids(original).filter((id) => id !== victim));
    expect(snapshot.included.map((e) => e.position)).toEqual([1, 2]);
    expect(snapshot.excluded).toEqual(original.excluded); // The excluded item was not pulled in.
    const before = reconstructContext(original);
    const after = reconstructContext(snapshot);
    expect(after).toEqual(before.filter((i) => i.revisionId !== victim));
    expect(manifest).toMatchObject({
      type: "remove",
      targetRevisionId: victim,
      itemsAfter: ids(snapshot),
    });
    expect(manifest.contentHashes.removed).toBe(
      before.find((i) => i.revisionId === victim)?.contentHash,
    );
  });

  it("sends no context at all when the last item is removed", () => {
    const one = assembleContext({
      runId: "r",
      taskInstructions: "t",
      retrieval: retrieval([docs[0]!]),
      now: NOW,
    });
    const { snapshot } = apply({ type: "remove", revisionId: "a@1" }, one);
    expect(snapshot.payload).toBeUndefined();
    expect(snapshot.included).toEqual([]);
  });

  it("rejects an item that was not delivered", () => {
    expect(() => apply({ type: "remove", revisionId: "zzz@1" })).toThrow(ContextError);
    const small = source({ maxItems: 2 });
    const notDelivered = source()
      .included.map((e) => e.revisionId)
      .find((id) => !ids(small).includes(id))!;
    expect(() => apply({ type: "remove", revisionId: notDelivered }, small)).toThrow(
      /not part of the delivered context/,
    );
  });
});

describe("replace", () => {
  it("puts a validated item at the same position and leaves the others alone", () => {
    const original = source();
    const target = original.included[1]!.revisionId;
    const { snapshot, manifest } = apply(
      { type: "replace", revisionId: target, replacement: item() },
      original,
    );
    expect(ids(snapshot)).toEqual(ids(original).map((id) => (id === target ? "new-1@1" : id)));
    const before = reconstructContext(original);
    const after = reconstructContext(snapshot);
    after.forEach((entry, i) => {
      if (i !== 1) expect(entry).toEqual(before[i]);
    });
    expect(after[1]?.content).toBe(item().content);
    expect(snapshot.included[1]).toMatchObject({
      origin: "intervention",
      retrievalRank: original.included[1]!.retrievalRank,
      contentHash: sha256Hex(item().content),
    });
    expect(snapshot.included[0]?.origin).toBeUndefined();
    expect(manifest).toMatchObject({
      type: "replace",
      targetRevisionId: target,
      replacementRevisionId: "new-1@1",
      position: 1,
    });
  });

  it.each([
    ["empty content", { content: "" }],
    ["blank content", { content: "   " }],
    ["NUL content", { content: "a\0b" }],
    ["oversized content", { content: "x".repeat(9000) }],
    ["a bad source type", { sourceType: "email" as never }],
    ["a bad item ID", { itemId: "../x" }],
    ["a bad source reference", { sourceRef: "has space" }],
  ])("rejects a replacement with %s", (_label, patch) => {
    expect(() =>
      apply({
        type: "replace",
        revisionId: source().included[0]!.revisionId,
        replacement: item(patch),
      }),
    ).toThrow(ContextError);
  });

  it("rejects a replacement that duplicates delivered content or revision, or is the same revision", () => {
    const original = source();
    const [first, second] = reconstructContext(original);
    const id = (r: string) => r.slice(0, r.lastIndexOf("@"));
    expect(() =>
      apply(
        {
          type: "replace",
          revisionId: first!.revisionId,
          replacement: item({ content: second!.content }),
        },
        original,
      ),
    ).toThrow(/duplicates/);
    expect(() =>
      apply(
        {
          type: "replace",
          revisionId: first!.revisionId,
          replacement: item({ itemId: id(second!.revisionId) }),
        },
        original,
      ),
    ).toThrow(/duplicates/);
    expect(() =>
      apply(
        {
          type: "replace",
          revisionId: first!.revisionId,
          replacement: item({ itemId: id(first!.revisionId), content: "different text here" }),
        },
        original,
      ),
    ).toThrow(/different revision/);
  });
});

describe("add", () => {
  it("inserts a validated item at the end or at a chosen position and keeps the rest in order", () => {
    const original = source();
    const end = apply({ type: "add", item: item() }, original);
    expect(ids(end.snapshot)).toEqual([...ids(original), "new-1@1"]);
    expect(end.snapshot.included.at(-1)).toMatchObject({
      origin: "intervention",
      retrievalRank: 0,
      score: 0,
    });
    const middle = apply({ type: "add", item: item(), position: 1 }, original);
    expect(ids(middle.snapshot)).toEqual([ids(original)[0], "new-1@1", ...ids(original).slice(1)]);
    expect(middle.manifest).toMatchObject({ type: "add", addedRevisionId: "new-1@1", position: 1 });
    expect(middle.snapshot.included.map((e) => e.position)).toEqual(
      middle.snapshot.included.map((_, i) => i + 1),
    );
  });

  it("can add to a run that had no context", () => {
    const none = assembleContext({
      runId: "r",
      taskInstructions: "t",
      retrieval: undefined,
      now: NOW,
    });
    const { snapshot } = apply({ type: "add", item: item() }, none);
    expect(ids(snapshot)).toEqual(["new-1@1"]);
    expect(JSON.parse(snapshot.payload!).items).toHaveLength(1);
  });

  it("rejects duplicates, bad positions, invalid items and payloads over the original budget", () => {
    const original = source();
    expect(() =>
      apply(
        { type: "add", item: item({ content: reconstructContext(original)[0]!.content }) },
        original,
      ),
    ).toThrow(/duplicates/);
    expect(() => apply({ type: "add", item: item(), position: 99 }, original)).toThrow(/position/);
    expect(() => apply({ type: "add", item: item(), position: -1 }, original)).toThrow(/position/);
    expect(() => apply({ type: "add", item: item({ content: "" }) }, original)).toThrow(
      ContextError,
    );
    const tight = source({ maxPayloadChars: source().payloadChars + 20 });
    expect(() => apply({ type: "add", item: item({ content: "x ".repeat(100) }) }, tight)).toThrow(
      /budget/,
    );
  });
});

describe("isolation and integrity", () => {
  it("never changes the original snapshot, and builds each condition independently", () => {
    const original = source();
    const frozen = structuredClone(original);
    apply({ type: "remove", revisionId: ids(original)[0]! }, original);
    apply({ type: "replace", revisionId: ids(original)[1]!, replacement: item() }, original);
    apply(
      { type: "add", item: item({ itemId: "other-9", content: "A different added sentence." }) },
      original,
    );
    expect(original).toEqual(frozen);
    expect(Object.isFrozen(original)).toBe(true);
  });

  it("is deterministic for the same input", () => {
    const a = apply({ type: "replace", revisionId: ids(source())[0]!, replacement: item() });
    const b = apply({ type: "replace", revisionId: ids(source())[0]!, replacement: item() });
    expect(a.snapshot.payload).toBe(b.snapshot.payload);
    expect(a.snapshot.payloadHash).toBe(b.snapshot.payloadHash);
  });

  it("rejects tampered source snapshots before building anything", () => {
    const original = source();
    const edited = { ...original, payload: original.payload!.replace("dotted", "other") };
    expect(() => apply({ type: "baseline" }, edited)).toThrow(/hash/);
    const wrongHash = {
      ...original,
      included: original.included.map((e, i) =>
        i === 0 ? { ...e, contentHash: "0".repeat(64) } : e,
      ),
    };
    expect(() => apply({ type: "remove", revisionId: ids(original)[1]! }, wrongHash)).toThrow(
      ContextError,
    );
    const reordered = { ...original, included: [...original.included].reverse() };
    expect(() => apply({ type: "baseline" }, reordered)).toThrow(ContextError);
  });

  it("makes results that are valid snapshots with matching hashes", () => {
    for (const spec of [
      { type: "baseline" },
      { type: "remove", revisionId: ids(source())[0]! },
      { type: "add", item: item() },
    ] as InterventionSpec[]) {
      const { snapshot } = apply(spec);
      expect(() => reconstructContext(snapshot)).not.toThrow();
      expect(snapshot.payloadHash).toBe(sha256Hex(snapshot.payload!));
    }
  });
});
