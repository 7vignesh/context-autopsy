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
  {
    version: 2,
    name: "failure-laboratory",
    sql: `
CREATE TABLE lab_executions (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE REFERENCES agent_runs(run_id),
  scenario_id TEXT NOT NULL,
  telemetry_id TEXT NOT NULL,
  family TEXT NOT NULL CHECK (family IN ('stale','contradictory','cross_project','clean_control')),
  control_of TEXT,
  scenario_hash TEXT NOT NULL CHECK (length(scenario_hash) = 64),
  fixture_hash TEXT NOT NULL CHECK (length(fixture_hash) = 64),
  mode TEXT NOT NULL CHECK (mode IN ('simulated','live')),
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  outcome_class TEXT NOT NULL CHECK (outcome_class IN ('verified_pass','semantic_failure','incomplete_run','infrastructure_error')),
  fault_exposure TEXT NOT NULL CHECK (fault_exposure IN ('none','not_retrieved','retrieved_excluded','selected','attempted','response_received')),
  fault_attempted INTEGER NOT NULL CHECK (fault_attempted IN (0, 1)),
  faulty_revision_ids_json TEXT NOT NULL,
  retrieval_json TEXT NOT NULL,
  selection_json TEXT NOT NULL,
  budgets_json TEXT NOT NULL
) STRICT;
CREATE INDEX idx_lab_executions_scenario ON lab_executions(scenario_id);

CREATE TABLE verdicts (
  verdict_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL UNIQUE REFERENCES lab_executions(execution_id),
  verifier_version TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('PASS','FAIL','INCONCLUSIVE')),
  checks_json TEXT NOT NULL,
  failure_categories_json TEXT NOT NULL,
  passed INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  errored INTEGER NOT NULL,
  verification_ms REAL,
  inconclusive_reason TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER lab_executions_immutable BEFORE UPDATE ON lab_executions
BEGIN SELECT RAISE(ABORT, 'lab executions are immutable'); END;
CREATE TRIGGER verdicts_immutable BEFORE UPDATE ON verdicts
BEGIN SELECT RAISE(ABORT, 'verdicts are immutable'); END;
`,
  },
  {
    version: 3,
    name: "tool-execution-history",
    sql: `
CREATE TABLE tool_executions (
  run_id TEXT NOT NULL REFERENCES agent_runs(run_id),
  call_index INTEGER NOT NULL CHECK (call_index >= 1),
  request_id TEXT REFERENCES model_requests(request_id),
  tool_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('success','error','rejected','cancelled')),
  error_code TEXT,
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  summary_json TEXT NOT NULL,
  PRIMARY KEY (run_id, call_index)
) STRICT;

CREATE TRIGGER tool_executions_immutable BEFORE UPDATE ON tool_executions
BEGIN SELECT RAISE(ABORT, 'tool executions are immutable'); END;
`,
  },
];

export function checksum(migration: Migration): string {
  return createHash("sha256")
    .update(`${migration.version}:${migration.name}:${migration.sql}`)
    .digest("hex");
}
