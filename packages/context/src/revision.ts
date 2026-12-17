import { createHash, randomUUID } from "node:crypto";
import { ContextError } from "./errors.js";
import { CONTEXT_SCHEMA_VERSION, contextItemInputSchema, contextRevisionSchema } from "./schema.js";
import type { ContextItemInput, ContextItemRevision } from "./schema.js";

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function newItemId(): string {
  return `itm_${randomUUID()}`;
}

function deepFreeze<T extends object>(value: T): Readonly<T> {
  for (const inner of Object.values(value)) {
    if (typeof inner === "object" && inner !== null && !Object.isFrozen(inner)) deepFreeze(inner);
  }
  return Object.freeze(value);
}

/** Validates a stored revision and checks that its hash matches its content. */
export function parseRevision(value: unknown): ContextItemRevision {
  const parsed = contextRevisionSchema.safeParse(value);
  if (!parsed.success)
    throw new ContextError("invalid_revision", "Stored revision failed validation");
  const data = parsed.data;
  if (sha256Hex(data.content) !== data.contentHash) {
    throw new ContextError("hash_mismatch", "Revision content does not match its hash");
  }
  if (data.revisionId !== `${data.itemId}@${data.revisionNumber}`) {
    throw new ContextError("invalid_revision", "Revision ID does not match item and number");
  }
  return deepFreeze({ ...data, tags: data.tags ?? [] });
}

function sameMeta(a: ContextItemRevision, b: ContextItemRevision): boolean {
  return (
    a.content === b.content &&
    a.sourceType === b.sourceType &&
    a.sourceRef === b.sourceRef &&
    a.validFrom === b.validFrom &&
    a.validUntil === b.validUntil &&
    a.supersededBy === b.supersededBy &&
    a.tags.join("\n") === b.tags.join("\n")
  );
}

/**
 * Builds a new immutable revision. With `previous`, it makes revision N+1 of the same item and
 * the earlier revision is left exactly as it was. The project of an item cannot change.
 */
export function createRevision(
  input: ContextItemInput,
  options: { previous?: ContextItemRevision; now?: Date } = {},
): ContextItemRevision {
  const parsed = contextItemInputSchema.safeParse(input);
  if (!parsed.success) {
    const paths = [
      ...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "(input)")),
    ];
    throw new ContextError("invalid_input", `Invalid context item: ${paths.join(", ")}`);
  }
  const data = parsed.data;
  const { previous } = options;
  if (previous !== undefined) {
    if (data.itemId !== undefined && data.itemId !== previous.itemId) {
      throw new ContextError("invalid_input", "itemId does not match the previous revision");
    }
    if (data.project !== previous.project) {
      throw new ContextError("invalid_input", "An item cannot move to another project");
    }
  }
  const itemId = previous?.itemId ?? data.itemId ?? newItemId();
  const revisionNumber = (previous?.revisionNumber ?? 0) + 1;
  const createdAt = data.createdAt ?? (options.now ?? new Date()).toISOString();
  const revision = parseRevision({
    itemId,
    revisionId: `${itemId}@${revisionNumber}`,
    revisionNumber,
    contentHash: sha256Hex(data.content),
    createdAt,
    schemaVersion: CONTEXT_SCHEMA_VERSION,
    content: data.content,
    sourceType: data.sourceType,
    sourceRef: data.sourceRef,
    project: data.project,
    ...(data.tags !== undefined ? { tags: data.tags } : {}),
    ...(data.validFrom !== undefined ? { validFrom: data.validFrom } : {}),
    ...(data.validUntil !== undefined ? { validUntil: data.validUntil } : {}),
    ...(data.supersededBy !== undefined ? { supersededBy: data.supersededBy } : {}),
  });
  if (previous !== undefined && sameMeta(previous, revision)) {
    throw new ContextError("no_change", "The new revision is identical to the previous one");
  }
  return revision;
}
