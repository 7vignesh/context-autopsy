import { randomUUID } from "node:crypto";
import { reconstructContext, renderPayload } from "../assembly.js";
import type { AssemblySnapshot, ExcludedEntry, IncludedEntry } from "../assembly.js";
import { ContextError } from "../errors.js";
import { sha256Hex } from "../revision.js";
import type { GuardDecision } from "./types.js";

/**
 * Applies guard decisions to what the earlier stages selected. It only removes or reorders items
 * that were already selected: it never adds one, and it never pulls in an item that a budget left
 * out, so a removal is never silently backfilled. Items that are not touched keep their exact text
 * and relative order. Because it can only shrink or reorder the payload, the hard limits that
 * assembly enforced still hold. If nothing is excluded or moved, the baseline snapshot itself is
 * returned, so the payload is byte for byte the unguarded one.
 */
export function applyGuard(
  baseline: AssemblySnapshot,
  decisions: readonly GuardDecision[],
  options: { runId?: string; snapshotId?: string; now?: Date } = {},
): AssemblySnapshot {
  const items = reconstructContext(baseline); // Throws on any mismatch with the recorded hashes.
  const byRevision = new Map(decisions.map((d) => [d.revisionId, d]));
  for (const entry of baseline.included) {
    if (!byRevision.has(entry.revisionId))
      throw new ContextError("invalid_input", "A delivered item has no guard decision");
  }
  for (const d of decisions) {
    if (!baseline.included.some((e) => e.revisionId === d.revisionId))
      throw new ContextError(
        "invalid_input",
        "A guard decision names an item that was not delivered",
      );
  }

  const kept: number[] = [];
  const demoted: number[] = [];
  const removed: number[] = [];
  baseline.included.forEach((entry, i) => {
    const action = byRevision.get(entry.revisionId)?.action;
    if (action === "exclude") removed.push(i);
    else if (action === "demote") demoted.push(i);
    else kept.push(i);
  });
  const order = [...kept, ...demoted];
  const unchanged = removed.length === 0 && order.every((index, position) => index === position);
  if (unchanged) return baseline;

  const included: IncludedEntry[] = order.map((index, position) => ({
    ...(baseline.included[index] as IncludedEntry),
    position: position + 1,
  }));
  const guardExcluded: ExcludedEntry[] = removed.map((index) => {
    const entry = baseline.included[index] as IncludedEntry;
    return {
      itemId: entry.itemId,
      revisionId: entry.revisionId,
      contentHash: entry.contentHash,
      reason: "guard",
      retrievalRank: entry.retrievalRank,
      duplicateOfRevisionId: undefined,
    };
  });
  const payload =
    order.length === 0
      ? undefined
      : renderPayload(
          order.map((index) => {
            const item = items[index];
            if (item === undefined)
              throw new ContextError("invalid_snapshot", "Snapshot items do not line up");
            return {
              id: item.revisionId,
              sourceType: item.sourceType,
              sourceRef: item.sourceRef,
              content: item.content,
            };
          }),
        );
  const snapshot: AssemblySnapshot = Object.freeze({
    snapshotId: options.snapshotId ?? `asm_${randomUUID()}`,
    runId: options.runId ?? baseline.runId,
    retrievalId: baseline.retrievalId,
    formatVersion: baseline.formatVersion,
    createdAt: (options.now ?? new Date()).toISOString(),
    config: baseline.config,
    included: Object.freeze(included),
    excluded: Object.freeze([...baseline.excluded, ...guardExcluded]),
    payload,
    payloadHash: payload === undefined ? undefined : sha256Hex(payload),
    payloadChars: payload?.length ?? 0,
  });
  if (snapshot.payloadChars > baseline.config.maxPayloadChars)
    throw new ContextError(
      "invalid_input",
      "A guarded context may never exceed the payload budget",
    );
  reconstructContext(snapshot); // The result must itself be a valid, self-consistent snapshot.
  return snapshot;
}

/** Fills in the final position of every decision from the guarded snapshot. */
export function withFinalPositions(
  decisions: readonly GuardDecision[],
  snapshot: AssemblySnapshot,
): GuardDecision[] {
  const positions = new Map(snapshot.included.map((e) => [e.revisionId, e.position]));
  return decisions.map((d) => ({ ...d, finalPosition: positions.get(d.revisionId) }));
}
