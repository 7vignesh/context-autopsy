import { ContextError, createRevision, parseRevision } from "@context-autopsy/context";
import type { ContextItemInput, ContextItemRevision } from "@context-autopsy/context";
import type { Db, Row } from "./database.js";

function toRevision(row: Row): ContextItemRevision {
  let tags: unknown;
  try {
    tags = JSON.parse(String(row["tags_json"]));
  } catch {
    throw new ContextError("invalid_revision", "Stored tags are not valid JSON");
  }
  return parseRevision({
    itemId: row["item_id"],
    revisionId: row["revision_id"],
    revisionNumber: row["revision_number"],
    contentHash: row["content_hash"],
    createdAt: row["created_at"],
    schemaVersion: row["schema_version"],
    content: row["content"],
    sourceType: row["source_type"],
    sourceRef: row["source_ref"],
    project: row["project"],
    tags,
    ...(row["valid_from"] === null ? {} : { validFrom: row["valid_from"] }),
    ...(row["valid_until"] === null ? {} : { validUntil: row["valid_until"] }),
    ...(row["superseded_by"] === null ? {} : { supersededBy: row["superseded_by"] }),
  });
}

/** Stores context items. Revisions are append-only: editing an item adds a revision. */
export class ContextRepository {
  constructor(private readonly db: Db) {}

  private insertRevision(revision: ContextItemRevision): void {
    this.db.run(
      `INSERT INTO context_revisions
        (revision_id, item_id, revision_number, content, content_hash, source_type, source_ref, project,
         created_at, valid_from, valid_until, superseded_by, tags_json, schema_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        revision.revisionId,
        revision.itemId,
        revision.revisionNumber,
        revision.content,
        revision.contentHash,
        revision.sourceType,
        revision.sourceRef,
        revision.project,
        revision.createdAt,
        revision.validFrom,
        revision.validUntil,
        revision.supersededBy,
        JSON.stringify(revision.tags),
        revision.schemaVersion,
      ],
    );
  }

  /** Creates an item with its first revision, atomically. */
  createItem(input: ContextItemInput, now: Date = new Date()): ContextItemRevision {
    const revision = createRevision(input, { now });
    this.db.transaction(() => {
      this.db.run("INSERT INTO context_items (item_id, project, created_at) VALUES (?, ?, ?)", [
        revision.itemId,
        revision.project,
        revision.createdAt,
      ]);
      this.insertRevision(revision);
    });
    return revision;
  }

  /** Adds revision N+1. Earlier revisions are untouched. Fails for deleted items. */
  addRevision(
    itemId: string,
    input: ContextItemInput,
    now: Date = new Date(),
  ): ContextItemRevision {
    return this.db.transaction(() => {
      const item = this.db.get("SELECT deleted_at FROM context_items WHERE item_id = ?", [itemId]);
      if (item === undefined) throw new ContextError("invalid_input", "Unknown item");
      if (item["deleted_at"] !== null)
        throw new ContextError("invalid_input", "Item has been deleted");
      const previous = this.getLatest(itemId);
      if (previous === undefined) throw new ContextError("invalid_input", "Item has no revisions");
      const revision = createRevision({ ...input, itemId }, { previous, now });
      this.insertRevision(revision);
      return revision;
    });
  }

  getRevision(revisionId: string): ContextItemRevision | undefined {
    const row = this.db.get("SELECT * FROM context_revisions WHERE revision_id = ?", [revisionId]);
    return row === undefined ? undefined : toRevision(row);
  }

  getLatest(itemId: string): ContextItemRevision | undefined {
    const row = this.db.get(
      "SELECT * FROM context_revisions WHERE item_id = ? ORDER BY revision_number DESC LIMIT 1",
      [itemId],
    );
    return row === undefined ? undefined : toRevision(row);
  }

  listRevisions(itemId: string): ContextItemRevision[] {
    return this.db
      .all("SELECT * FROM context_revisions WHERE item_id = ? ORDER BY revision_number", [itemId])
      .map(toRevision);
  }

  /** The latest revision of every item in the given namespaces that has not been deleted. */
  listCurrent(projects: readonly string[]): ContextItemRevision[] {
    if (projects.length === 0) return [];
    const placeholders = projects.map(() => "?").join(", "); // Only "?" markers are built; values are bound.
    return this.db
      .all(
        `SELECT r.* FROM context_revisions r
           JOIN context_items i ON i.item_id = r.item_id
          WHERE i.deleted_at IS NULL
            AND r.project IN (${placeholders})
            AND r.revision_number = (SELECT MAX(revision_number) FROM context_revisions WHERE item_id = r.item_id)
          ORDER BY r.item_id`,
        projects,
      )
      .map(toRevision);
  }

  /** Hides an item from retrieval. Its revisions are kept. */
  deleteItem(itemId: string, now: Date = new Date()): boolean {
    return (
      this.db.run(
        "UPDATE context_items SET deleted_at = ? WHERE item_id = ? AND deleted_at IS NULL",
        [now.toISOString(), itemId],
      ).changes === 1
    );
  }

  /** Permanently removes an item and all its revisions. Assembly snapshots keep their own copy. */
  purgeItem(itemId: string): boolean {
    return this.db.transaction(
      () => this.db.run("DELETE FROM context_items WHERE item_id = ?", [itemId]).changes === 1,
    );
  }
}
