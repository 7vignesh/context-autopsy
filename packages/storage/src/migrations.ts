import { createHash } from "node:crypto";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/**
 * Ordered, append-only list. Never edit a migration that has shipped: add a new one. Each
 * migration's checksum is stored when it is applied and checked on every open.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "context-and-provenance",
    sql: `
CREATE TABLE context_items (
  item_id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE TABLE context_revisions (
  revision_id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES context_items(item_id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL CHECK (length(content_hash) = 64),
  source_type TEXT NOT NULL CHECK (source_type IN ('memory','documentation','conversation','decision')),
  source_ref TEXT NOT NULL,
  project TEXT NOT NULL,
  created_at TEXT NOT NULL,
  valid_from TEXT,
  valid_until TEXT,
  superseded_by TEXT,
  tags_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  UNIQUE (item_id, revision_number)
) STRICT;
CREATE INDEX idx_context_revisions_project ON context_revisions(project);

CREATE TRIGGER context_revisions_immutable BEFORE UPDATE ON context_revisions
BEGIN SELECT RAISE(ABORT, 'context revisions are immutable'); END;

CREATE TABLE agent_runs (
  run_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  trace_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
  failure_class TEXT
) STRICT;

CREATE TABLE retrievals (
  retrieval_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(run_id),
  project TEXT NOT NULL,
  projects_json TEXT NOT NULL,
  query TEXT NOT NULL,
  top_k INTEGER NOT NULL,
  algorithm TEXT NOT NULL,
  algorithm_version INTEGER NOT NULL,
  retrieved_at TEXT NOT NULL,
  duration_ms REAL NOT NULL,
  considered INTEGER NOT NULL,
  candidates_json TEXT NOT NULL,
  deduplicated_json TEXT NOT NULL
) STRICT;

CREATE TABLE assembly_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(run_id),
  retrieval_id TEXT REFERENCES retrievals(retrieval_id),
  format_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  config_json TEXT NOT NULL,
  included_json TEXT NOT NULL,
  excluded_json TEXT NOT NULL,
  payload TEXT,
  payload_hash TEXT,
  payload_chars INTEGER NOT NULL
) STRICT;

CREATE TRIGGER assembly_snapshots_immutable BEFORE UPDATE ON assembly_snapshots
BEGIN SELECT RAISE(ABORT, 'assembly snapshots are immutable'); END;

CREATE TABLE model_requests (
  request_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(run_id),
  conversation_id TEXT NOT NULL,
  request_index INTEGER NOT NULL CHECK (request_index >= 1),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  trace_id TEXT,
  snapshot_id TEXT REFERENCES assembly_snapshots(snapshot_id),
  delivered_revision_ids_json TEXT NOT NULL,
  context_payload_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('prepared','rejected','cancelled','attempted','failed','completed')),
  prepared_at TEXT NOT NULL,
  attempted_at TEXT,
  finished_at TEXT,
  failure_class TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  UNIQUE (run_id, request_index)
) STRICT;

CREATE TRIGGER model_requests_fixed_columns BEFORE UPDATE ON model_requests
WHEN NEW.request_id IS NOT OLD.request_id OR NEW.run_id IS NOT OLD.run_id
  OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.request_index IS NOT OLD.request_index
  OR NEW.provider IS NOT OLD.provider OR NEW.model IS NOT OLD.model OR NEW.trace_id IS NOT OLD.trace_id
  OR NEW.snapshot_id IS NOT OLD.snapshot_id OR NEW.prepared_at IS NOT OLD.prepared_at
  OR NEW.delivered_revision_ids_json IS NOT OLD.delivered_revision_ids_json
  OR NEW.context_payload_hash IS NOT OLD.context_payload_hash
BEGIN SELECT RAISE(ABORT, 'model request provenance columns are immutable'); END;

CREATE TRIGGER model_requests_terminal BEFORE UPDATE ON model_requests
WHEN OLD.status IN ('rejected','cancelled','failed','completed')
BEGIN SELECT RAISE(ABORT, 'model request is already finished'); END;
`,
  },
];

export function checksum(migration: Migration): string {
  return createHash("sha256")
    .update(`${migration.version}:${migration.name}:${migration.sql}`)
    .digest("hex");
}
