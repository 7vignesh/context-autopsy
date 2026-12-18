import { randomUUID } from "node:crypto";
import { renderPayload, reconstructContext } from "./assembly.js";
import type { AssemblySnapshot, IncludedEntry, ReconstructedItem } from "./assembly.js";
import { ContextError } from "./errors.js";
import { createRevision, sha256Hex } from "./revision.js";
import type { SourceType } from "./schema.js";

/**
 * An item supplied by the person running an investigation. It is validated like any context item.
 * It must be given explicitly: nothing in this package derives replacement text from a benchmark's
 * hidden ground truth.
 */
export interface InterventionItem {
  readonly itemId: string;
  readonly content: string;
  readonly sourceType: SourceType;
  readonly sourceRef: string;
}

export type InterventionSpec =
  | { readonly type: "baseline" }
  | { readonly type: "remove"; readonly revisionId: string }
  | {
      readonly type: "replace";
      readonly revisionId: string;
      readonly replacement: InterventionItem;
    }
  | { readonly type: "add"; readonly item: InterventionItem; readonly position?: number };

export const INTERVENTION_TYPES = ["baseline", "remove", "replace", "add"] as const;
export type InterventionType = (typeof INTERVENTION_TYPES)[number];

/** Everything needed to understand and reproduce one condition. Local only. */
export interface InterventionManifest {
  readonly schemaVersion: 1;
  readonly type: InterventionType;
  readonly originalSnapshotId: string;
  readonly originalPayloadHash: string | undefined;
  readonly resultSnapshotId: string;
  readonly resultPayloadHash: string | undefined;
  readonly itemsBefore: readonly string[];
  readonly itemsAfter: readonly string[];
  readonly targetRevisionId: string | undefined;
  readonly replacementRevisionId: string | undefined;
  readonly addedRevisionId: string | undefined;
  /** Index in the delivered context where the replacement or added item sits. */
  readonly position: number | undefined;
  /** Hashes of the content that was removed, put in, or added. */
  readonly contentHashes: { readonly removed?: string; readonly inserted?: string };
}

export interface InterventionResult {
  readonly snapshot: AssemblySnapshot;
  readonly manifest: InterventionManifest;
}

function toRevision(item: InterventionItem, project: string, now: Date): ReconstructedItem {
  // createRevision applies the same schema and limits as every other context item.
  const revision = createRevision(
    {
      itemId: item.itemId,
      content: item.content,
      sourceType: item.sourceType,
      sourceRef: item.sourceRef,
      project,
    },
    { now },
  );
  return {
    revisionId: revision.revisionId,
    sourceType: revision.sourceType,
    sourceRef: revision.sourceRef,
    content: revision.content,
    contentHash: revision.contentHash,
  };
}

/** Items as they appear in the rendered payload, in the same key order the assembly uses. */
function render(items: readonly ReconstructedItem[]): string {
  return renderPayload(
    items.map((i) => ({
      id: i.revisionId,
      sourceType: i.sourceType,
      sourceRef: i.sourceRef,
      content: i.content,
    })),
  );
}

function entryFor(
  item: ReconstructedItem,
  position: number,
  from: IncludedEntry | undefined,
): IncludedEntry {
  const itemId = item.revisionId.slice(0, item.revisionId.lastIndexOf("@"));
  return {
    position,
    itemId,
    revisionId: item.revisionId,
    contentHash: item.contentHash,
    sourceType: item.sourceType,
    retrievalRank: from?.retrievalRank ?? 0,
    score: from?.score ?? 0,
    chars: item.content.length,
    ...(from === undefined || from.revisionId !== item.revisionId
      ? { origin: "intervention" as const }
      : {}),
  };
}

/**
 * Builds the context of one condition from a recorded snapshot.
 *
 * The recorded snapshot is rebuilt and verified first (payload hash, item hashes, item order), so a
 * tampered record is rejected. No retrieval runs and no current memory state is read. Items that
 * the intervention does not touch keep their exact text and order. Nothing is backfilled when an
 * item is removed. The original snapshot is never modified.
 *
 * `baseline` reuses the recorded payload text unchanged, so it is byte-identical to what was
 * delivered originally.
 */
export function applyIntervention(
  source: AssemblySnapshot,
  spec: InterventionSpec,
  options: { runId: string; project: string; snapshotId?: string; now?: Date },
): InterventionResult {
  const now = options.now ?? new Date();
  const original = reconstructContext(source); // Throws on any mismatch.
  if (source.payload !== undefined && render(original) !== source.payload) {
    throw new ContextError(
      "invalid_snapshot",
      "The recorded payload is not in the current format and cannot be rebuilt exactly",
    );
  }
  const entries = [...source.included];
  let items = [...original];
  let from: (IncludedEntry | undefined)[] = [...entries];
  let position: number | undefined;
  let target: string | undefined;
  let replacementId: string | undefined;
  let addedId: string | undefined;
  const hashes: { removed?: string; inserted?: string } = {};

  const indexOf = (revisionId: string): number => {
    const index = items.findIndex((item) => item.revisionId === revisionId);
    if (index < 0)
      throw new ContextError(
        "invalid_input",
        "That revision was not part of the delivered context",
      );
    return index;
  };
  const assertFresh = (item: ReconstructedItem): void => {
    if (
      items.some(
        (other) => other.revisionId === item.revisionId || other.contentHash === item.contentHash,
      )
    ) {
      throw new ContextError(
        "invalid_input",
        "The supplied item duplicates an item that is already in the context",
      );
    }
  };

  switch (spec.type) {
    case "baseline":
      break;
    case "remove": {
      const index = indexOf(spec.revisionId);
      target = spec.revisionId;
      hashes.removed = items[index]?.contentHash ?? "";
      items = items.filter((_, i) => i !== index);
      from = from.filter((_, i) => i !== index);
      break;
    }
    case "replace": {
      const index = indexOf(spec.revisionId);
      const replacement = toRevision(spec.replacement, options.project, now);
      if (replacement.revisionId === spec.revisionId)
        throw new ContextError("invalid_input", "The replacement must be a different revision");
      assertFresh(replacement);
      target = spec.revisionId;
      replacementId = replacement.revisionId;
      position = index;
      hashes.removed = items[index]?.contentHash ?? "";
      hashes.inserted = replacement.contentHash;
      items = items.map((item, i) => (i === index ? replacement : item));
      break;
    }
    case "add": {
      const added = toRevision(spec.item, options.project, now);
      assertFresh(added);
      const at = spec.position ?? items.length;
      if (!Number.isInteger(at) || at < 0 || at > items.length)
        throw new ContextError("invalid_input", "The position is outside the delivered context");
      addedId = added.revisionId;
      position = at;
      hashes.inserted = added.contentHash;
      items = [...items.slice(0, at), added, ...items.slice(at)];
      from = [...from.slice(0, at), undefined, ...from.slice(at)];
      break;
    }
  }

  const payload =
    spec.type === "baseline" ? source.payload : items.length > 0 ? render(items) : undefined;
  if (payload !== undefined && payload.length > source.config.maxPayloadChars) {
    throw new ContextError(
      "invalid_input",
      "The changed context would exceed the payload budget of the original run",
    );
  }
  const included = items.map((item, i) => entryFor(item, i + 1, from[i]));
  const resultSnapshotId = options.snapshotId ?? `asm_${randomUUID()}`;
  const snapshot: AssemblySnapshot = Object.freeze({
    snapshotId: resultSnapshotId,
    runId: options.runId,
    retrievalId: undefined,
    formatVersion: source.formatVersion,
    createdAt: now.toISOString(),
    config: source.config,
    included: Object.freeze(spec.type === "baseline" ? entries.map((e) => ({ ...e })) : included),
    excluded: source.excluded,
    payload,
    payloadHash: payload === undefined ? undefined : sha256Hex(payload),
    payloadChars: payload?.length ?? 0,
  });
  // The result must itself be a valid, self-consistent snapshot.
  reconstructContext(snapshot);
  return {
    snapshot,
    manifest: {
      schemaVersion: 1,
      type: spec.type,
      originalSnapshotId: source.snapshotId,
      originalPayloadHash: source.payloadHash,
      resultSnapshotId,
      resultPayloadHash: snapshot.payloadHash,
      itemsBefore: original.map((i) => i.revisionId),
      itemsAfter: items.map((i) => i.revisionId),
      targetRevisionId: target,
      replacementRevisionId: replacementId,
      addedRevisionId: addedId,
      position,
      contentHashes: hashes,
    },
  };
}
