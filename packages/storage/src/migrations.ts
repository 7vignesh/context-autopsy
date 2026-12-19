import { createHash } from "node:crypto";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  /**
   * For a migration that rebuilds a parent table referenced by foreign keys. Foreign keys are
   * disabled by the runner around the migration transaction and verified before it commits.
   */
  readonly disableForeignKeys?: boolean;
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
  {
    version: 4,
    name: "investigations",
    sql: `
CREATE TABLE investigations (
  investigation_id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  source_run_id TEXT NOT NULL REFERENCES agent_runs(run_id),
  source_snapshot_id TEXT NOT NULL REFERENCES assembly_snapshots(snapshot_id),
  source_payload_hash TEXT,
  scenario_id TEXT NOT NULL,
  scenario_hash TEXT NOT NULL,
  fixture_hash TEXT NOT NULL,
  task_hash TEXT NOT NULL,
  source_provider TEXT NOT NULL,
  source_model TEXT NOT NULL,
  source_mode TEXT NOT NULL CHECK (source_mode IN ('simulated','live')),
  verifier_version TEXT NOT NULL,
  source_result TEXT NOT NULL CHECK (source_result IN ('PASS','FAIL','INCONCLUSIVE')),
  diagnostic INTEGER NOT NULL CHECK (diagnostic IN (0, 1)),
  target_json TEXT NOT NULL,
  budgets_json TEXT NOT NULL,
  comparable INTEGER NOT NULL CHECK (comparable IN (0, 1)),
  comparability_json TEXT NOT NULL,
  seed TEXT NOT NULL,
  repetitions INTEGER NOT NULL CHECK (repetitions >= 1),
  per_run_request_cap INTEGER NOT NULL CHECK (per_run_request_cap BETWEEN 1 AND 6),
  max_total_requests INTEGER NOT NULL CHECK (max_total_requests >= 1),
  planned_runs INTEGER NOT NULL CHECK (planned_runs >= 1),
  funded_runs INTEGER NOT NULL CHECK (funded_runs >= 0),
  candidates_json TEXT,
  state TEXT NOT NULL CHECK (state IN ('running','completed','partial','cancelled','abandoned')),
  baseline_fidelity TEXT CHECK (baseline_fidelity IN ('passed','failed','not_evaluated')),
  matched_settings TEXT CHECK (matched_settings IN ('passed','failed','not_evaluated')),
  requests_observed INTEGER NOT NULL DEFAULT 0 CHECK (requests_observed >= 0),
  requests_reserved INTEGER NOT NULL DEFAULT 0 CHECK (requests_reserved >= 0),
  trace_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;
CREATE INDEX idx_investigations_state ON investigations(state);
CREATE INDEX idx_investigations_source ON investigations(source_run_id);

CREATE TABLE investigation_candidates (
  investigation_id TEXT NOT NULL REFERENCES investigations(investigation_id),
  rank INTEGER NOT NULL CHECK (rank >= 1),
  revision_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 1),
  score REAL NOT NULL CHECK (score >= 0 AND score <= 1),
  selected_manually INTEGER NOT NULL CHECK (selected_manually IN (0, 1)),
  signals_json TEXT NOT NULL,
  PRIMARY KEY (investigation_id, rank)
) STRICT;

CREATE TABLE investigation_conditions (
  investigation_id TEXT NOT NULL REFERENCES investigations(investigation_id),
  condition_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('baseline','remove','replace','add')),
  spec_json TEXT NOT NULL,
  manifest_json TEXT,
  PRIMARY KEY (investigation_id, condition_id)
) STRICT;

CREATE TABLE investigation_runs (
  investigation_id TEXT NOT NULL REFERENCES investigations(investigation_id),
  run_index INTEGER NOT NULL CHECK (run_index >= 0),
  condition_id TEXT NOT NULL,
  repetition INTEGER NOT NULL CHECK (repetition >= 1),
  status TEXT NOT NULL CHECK (status IN ('planned','running','completed','cancelled','failed_to_run','skipped_budget','skipped_cancelled','interrupted','skipped_interrupted')),
  replay_run_id TEXT REFERENCES agent_runs(run_id),
  snapshot_id TEXT REFERENCES assembly_snapshots(snapshot_id),
  payload_hash TEXT,
  manifest_json TEXT,
  verdict TEXT CHECK (verdict IN ('PASS','FAIL','INCONCLUSIVE')),
  outcome_class TEXT CHECK (outcome_class IN ('verified_pass','semantic_failure','incomplete_run','infrastructure_error')),
  requests_observed INTEGER CHECK (requests_observed >= 0),
  requests_reserved INTEGER CHECK (requests_reserved >= 0),
  input_tokens INTEGER CHECK (input_tokens >= 0),
  output_tokens INTEGER CHECK (output_tokens >= 0),
  latency_ms INTEGER CHECK (latency_ms >= 0),
  trace_id TEXT,
  error_code TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (investigation_id, run_index),
  UNIQUE (investigation_id, condition_id, repetition),
  FOREIGN KEY (investigation_id, condition_id) REFERENCES investigation_conditions(investigation_id, condition_id)
) STRICT;
CREATE INDEX idx_investigation_runs_replay ON investigation_runs(replay_run_id);

CREATE TABLE investigation_reports (
  report_id TEXT PRIMARY KEY,
  investigation_id TEXT NOT NULL REFERENCES investigations(investigation_id),
  schema_version INTEGER NOT NULL,
  method_version TEXT NOT NULL,
  report_hash TEXT NOT NULL,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (investigation_id, schema_version, method_version)
) STRICT;

-- A finished investigation, its plan and its report never change, and nothing here is deleted.
CREATE TRIGGER investigations_terminal BEFORE UPDATE ON investigations
WHEN OLD.state <> 'running'
BEGIN SELECT RAISE(ABORT, 'a finished investigation is immutable'); END;
CREATE TRIGGER investigations_no_delete BEFORE DELETE ON investigations
BEGIN SELECT RAISE(ABORT, 'investigations are never deleted'); END;
CREATE TRIGGER investigation_candidates_immutable BEFORE UPDATE ON investigation_candidates
BEGIN SELECT RAISE(ABORT, 'candidate rankings are immutable'); END;
CREATE TRIGGER investigation_candidates_no_delete BEFORE DELETE ON investigation_candidates
BEGIN SELECT RAISE(ABORT, 'candidate rankings are never deleted'); END;
CREATE TRIGGER investigation_conditions_immutable BEFORE UPDATE ON investigation_conditions
BEGIN SELECT RAISE(ABORT, 'conditions are immutable'); END;
CREATE TRIGGER investigation_conditions_no_delete BEFORE DELETE ON investigation_conditions
BEGIN SELECT RAISE(ABORT, 'conditions are never deleted'); END;
CREATE TRIGGER investigation_runs_terminal BEFORE UPDATE ON investigation_runs
WHEN OLD.status NOT IN ('planned','running')
BEGIN SELECT RAISE(ABORT, 'a finished run is immutable'); END;
CREATE TRIGGER investigation_runs_no_delete BEFORE DELETE ON investigation_runs
BEGIN SELECT RAISE(ABORT, 'investigation runs are never deleted'); END;
CREATE TRIGGER investigation_runs_not_source BEFORE UPDATE ON investigation_runs
WHEN NEW.replay_run_id IS NOT NULL AND NEW.replay_run_id = (SELECT source_run_id FROM investigations WHERE investigation_id = NEW.investigation_id)
BEGIN SELECT RAISE(ABORT, 'the source run cannot be a replay run'); END;
CREATE TRIGGER investigation_reports_immutable BEFORE UPDATE ON investigation_reports
BEGIN SELECT RAISE(ABORT, 'reports are immutable'); END;
CREATE TRIGGER investigation_reports_no_delete BEFORE DELETE ON investigation_reports
BEGIN SELECT RAISE(ABORT, 'reports are never deleted'); END;
`,
  },
  {
    version: 5,
    name: "investigation-leases-and-provider-stop",
    sql: `
-- Who is running an investigation, so one process cannot take over another's live work.
CREATE TABLE investigation_leases (
  investigation_id TEXT PRIMARY KEY REFERENCES investigations(investigation_id),
  owner_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

-- Conditions keep the order they were planned in.
ALTER TABLE investigation_conditions ADD COLUMN ordinal INTEGER NOT NULL DEFAULT 0;

-- A run can now be skipped because the provider failed (quota, rate limit, authentication).
-- SQLite cannot change a CHECK, so the table is rebuilt with its rows, indexes and triggers.
CREATE TABLE investigation_runs_v5 (
  investigation_id TEXT NOT NULL REFERENCES investigations(investigation_id),
  run_index INTEGER NOT NULL CHECK (run_index >= 0),
  condition_id TEXT NOT NULL,
  repetition INTEGER NOT NULL CHECK (repetition >= 1),
  status TEXT NOT NULL CHECK (status IN ('planned','running','completed','cancelled','failed_to_run','skipped_budget','skipped_cancelled','interrupted','skipped_interrupted','skipped_provider_failure')),
  replay_run_id TEXT REFERENCES agent_runs(run_id),
  snapshot_id TEXT REFERENCES assembly_snapshots(snapshot_id),
  payload_hash TEXT,
  manifest_json TEXT,
  verdict TEXT CHECK (verdict IN ('PASS','FAIL','INCONCLUSIVE')),
  outcome_class TEXT CHECK (outcome_class IN ('verified_pass','semantic_failure','incomplete_run','infrastructure_error')),
  requests_observed INTEGER CHECK (requests_observed >= 0),
  requests_reserved INTEGER CHECK (requests_reserved >= 0),
  input_tokens INTEGER CHECK (input_tokens >= 0),
  output_tokens INTEGER CHECK (output_tokens >= 0),
  latency_ms INTEGER CHECK (latency_ms >= 0),
  trace_id TEXT,
  error_code TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (investigation_id, run_index),
  UNIQUE (investigation_id, condition_id, repetition),
  FOREIGN KEY (investigation_id, condition_id) REFERENCES investigation_conditions(investigation_id, condition_id)
) STRICT;
INSERT INTO investigation_runs_v5 SELECT investigation_id, run_index, condition_id, repetition, status, replay_run_id, snapshot_id, payload_hash, manifest_json, verdict, outcome_class, requests_observed, requests_reserved, input_tokens, output_tokens, latency_ms, trace_id, error_code, updated_at FROM investigation_runs;
DROP TABLE investigation_runs;
ALTER TABLE investigation_runs_v5 RENAME TO investigation_runs;
CREATE INDEX idx_investigation_runs_replay ON investigation_runs(replay_run_id);
CREATE TRIGGER investigation_runs_terminal BEFORE UPDATE ON investigation_runs
WHEN OLD.status NOT IN ('planned','running')
BEGIN SELECT RAISE(ABORT, 'a finished run is immutable'); END;
CREATE TRIGGER investigation_runs_no_delete BEFORE DELETE ON investigation_runs
BEGIN SELECT RAISE(ABORT, 'investigation runs are never deleted'); END;
CREATE TRIGGER investigation_runs_not_source BEFORE UPDATE ON investigation_runs
WHEN NEW.replay_run_id IS NOT NULL AND NEW.replay_run_id = (SELECT source_run_id FROM investigations WHERE investigation_id = NEW.investigation_id)
BEGIN SELECT RAISE(ABORT, 'the source run cannot be a replay run'); END;
`,
  },
  {
    version: 6,
    name: "context-guards",
    sql: `
-- One row per guarded run. A run that was not guarded has no row, so guarded and unguarded runs
-- stay distinguishable and nothing is invented for runs from before guards existed.
CREATE TABLE guard_executions (
  execution_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE REFERENCES agent_runs(run_id),
  mode TEXT NOT NULL CHECK (mode IN ('none','basic','enhanced')),
  execution_mode TEXT NOT NULL CHECK (execution_mode IN ('live','simulated')),
  policy_name TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  config_hash TEXT NOT NULL CHECK (length(config_hash) = 64),
  config_json TEXT NOT NULL,
  retrieval_id TEXT REFERENCES retrievals(retrieval_id),
  input_snapshot_id TEXT NOT NULL REFERENCES assembly_snapshots(snapshot_id),
  input_payload_hash TEXT,
  output_snapshot_id TEXT NOT NULL REFERENCES assembly_snapshots(snapshot_id),
  output_payload_hash TEXT,
  payload_changed INTEGER NOT NULL CHECK (payload_changed IN (0, 1)),
  retrieved INTEGER NOT NULL CHECK (retrieved >= 0),
  evaluated INTEGER NOT NULL CHECK (evaluated >= 0),
  allowed INTEGER NOT NULL CHECK (allowed >= 0),
  warned INTEGER NOT NULL CHECK (warned >= 0),
  demoted INTEGER NOT NULL CHECK (demoted >= 0),
  excluded INTEGER NOT NULL CHECK (excluded >= 0),
  upstream_excluded INTEGER NOT NULL CHECK (upstream_excluded >= 0),
  conflicts INTEGER NOT NULL CHECK (conflicts >= 0),
  ambiguities INTEGER NOT NULL CHECK (ambiguities >= 0),
  evidence_records INTEGER NOT NULL CHECK (evidence_records >= 0),
  evidence_used INTEGER NOT NULL CHECK (evidence_used >= 0),
  evidence_rejected INTEGER NOT NULL CHECK (evidence_rejected >= 0),
  original_chars INTEGER NOT NULL CHECK (original_chars >= 0),
  final_chars INTEGER NOT NULL CHECK (final_chars >= 0),
  reduction_pct REAL NOT NULL CHECK (reduction_pct >= 0 AND reduction_pct <= 100),
  all_context_excluded INTEGER NOT NULL CHECK (all_context_excluded IN (0, 1)),
  latency_ms REAL NOT NULL CHECK (latency_ms >= 0),
  recommendations INTEGER NOT NULL CHECK (recommendations >= 0),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_guard_executions_input ON guard_executions(input_payload_hash);

CREATE TABLE guard_decisions (
  execution_id TEXT NOT NULL REFERENCES guard_executions(execution_id),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  revision_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('retrieval','assembly','guard')),
  action TEXT NOT NULL CHECK (action IN ('allow','warn','demote','exclude')),
  reason_code TEXT NOT NULL,
  rule TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  original_position INTEGER,
  final_position INTEGER,
  override_used INTEGER NOT NULL CHECK (override_used IN (0, 1)),
  override_rejected INTEGER NOT NULL CHECK (override_rejected IN (0, 1)),
  evidence_json TEXT NOT NULL,
  PRIMARY KEY (execution_id, ordinal),
  UNIQUE (execution_id, revision_id)
) STRICT;

CREATE TABLE guard_recommendations (
  execution_id TEXT NOT NULL REFERENCES guard_executions(execution_id),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  type TEXT NOT NULL,
  requires_approval INTEGER NOT NULL CHECK (requires_approval IN (0, 1)),
  revision_ids_json TEXT NOT NULL,
  body_json TEXT NOT NULL,
  PRIMARY KEY (execution_id, ordinal)
) STRICT;

CREATE TRIGGER guard_executions_immutable BEFORE UPDATE ON guard_executions
BEGIN SELECT RAISE(ABORT, 'guard executions are immutable'); END;
CREATE TRIGGER guard_executions_no_delete BEFORE DELETE ON guard_executions
BEGIN SELECT RAISE(ABORT, 'guard executions are never deleted'); END;
CREATE TRIGGER guard_decisions_immutable BEFORE UPDATE ON guard_decisions
BEGIN SELECT RAISE(ABORT, 'guard decisions are immutable'); END;
CREATE TRIGGER guard_decisions_no_delete BEFORE DELETE ON guard_decisions
BEGIN SELECT RAISE(ABORT, 'guard decisions are never deleted'); END;
CREATE TRIGGER guard_recommendations_immutable BEFORE UPDATE ON guard_recommendations
BEGIN SELECT RAISE(ABORT, 'guard recommendations are immutable'); END;
CREATE TRIGGER guard_recommendations_no_delete BEFORE DELETE ON guard_recommendations
BEGIN SELECT RAISE(ABORT, 'guard recommendations are never deleted'); END;
`,
  },
  {
    version: 7,
    name: "lab-execution-write-scope",
    sql: `
ALTER TABLE lab_executions ADD COLUMN write_scope_json TEXT;
`,
  },
  {
    version: 8,
    name: "request-pacing-measurements",
    sql: `
-- Deliberate pacing wait and provider call time, kept apart from wall latency. NULL on rows
-- recorded before pacing existed or where pacing was not measured.
ALTER TABLE lab_executions ADD COLUMN pacing_wait_ms INTEGER CHECK (pacing_wait_ms IS NULL OR pacing_wait_ms >= 0);
ALTER TABLE lab_executions ADD COLUMN model_call_ms INTEGER CHECK (model_call_ms IS NULL OR model_call_ms >= 0);
ALTER TABLE investigation_runs ADD COLUMN pacing_wait_ms INTEGER CHECK (pacing_wait_ms IS NULL OR pacing_wait_ms >= 0);
ALTER TABLE investigation_runs ADD COLUMN model_call_ms INTEGER CHECK (model_call_ms IS NULL OR model_call_ms >= 0);
`,
  },
  {
    version: 9,
    name: "experimental-protocol-investigations",
    disableForeignKeys: true,
    sql: `
-- Only an investigation that records an explicit experimental protocol may use more than six
-- model requests in one run (up to the protocol maximum of 12). Historical investigations keep
-- the six-request constraint. Child tables reference investigations by name and are preserved.
CREATE TABLE investigations_v9 (
  investigation_id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  source_run_id TEXT NOT NULL REFERENCES agent_runs(run_id),
  source_snapshot_id TEXT NOT NULL REFERENCES assembly_snapshots(snapshot_id),
  source_payload_hash TEXT,
  scenario_id TEXT NOT NULL,
  scenario_hash TEXT NOT NULL,
  fixture_hash TEXT NOT NULL,
  task_hash TEXT NOT NULL,
  source_provider TEXT NOT NULL,
  source_model TEXT NOT NULL,
  source_mode TEXT NOT NULL CHECK (source_mode IN ('simulated','live')),
  verifier_version TEXT NOT NULL,
  source_result TEXT NOT NULL CHECK (source_result IN ('PASS','FAIL','INCONCLUSIVE')),
  diagnostic INTEGER NOT NULL CHECK (diagnostic IN (0, 1)),
  target_json TEXT NOT NULL,
  budgets_json TEXT NOT NULL,
  comparable INTEGER NOT NULL CHECK (comparable IN (0, 1)),
  comparability_json TEXT NOT NULL,
  seed TEXT NOT NULL,
  repetitions INTEGER NOT NULL CHECK (repetitions >= 1),
  per_run_request_cap INTEGER NOT NULL,
  max_total_requests INTEGER NOT NULL CHECK (max_total_requests >= 1),
  planned_runs INTEGER NOT NULL CHECK (planned_runs >= 1),
  funded_runs INTEGER NOT NULL CHECK (funded_runs >= 0),
  candidates_json TEXT,
  state TEXT NOT NULL CHECK (state IN ('running','completed','partial','cancelled','abandoned')),
  baseline_fidelity TEXT CHECK (baseline_fidelity IN ('passed','failed','not_evaluated')),
  matched_settings TEXT CHECK (matched_settings IN ('passed','failed','not_evaluated')),
  requests_observed INTEGER NOT NULL DEFAULT 0 CHECK (requests_observed >= 0),
  requests_reserved INTEGER NOT NULL DEFAULT 0 CHECK (requests_reserved >= 0),
  trace_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  protocol_json TEXT,
  CHECK (
    per_run_request_cap BETWEEN 1 AND 6 OR
    (protocol_json IS NOT NULL AND per_run_request_cap BETWEEN 1 AND 12)
  )
) STRICT;
INSERT INTO investigations_v9 (
  investigation_id, schema_version, source_run_id, source_snapshot_id, source_payload_hash,
  scenario_id, scenario_hash, fixture_hash, task_hash, source_provider, source_model, source_mode,
  verifier_version, source_result, diagnostic, target_json, budgets_json, comparable,
  comparability_json, seed, repetitions, per_run_request_cap, max_total_requests, planned_runs,
  funded_runs, candidates_json, state, baseline_fidelity, matched_settings, requests_observed,
  requests_reserved, trace_id, created_at, updated_at, finished_at, protocol_json
)
SELECT
  investigation_id, schema_version, source_run_id, source_snapshot_id, source_payload_hash,
  scenario_id, scenario_hash, fixture_hash, task_hash, source_provider, source_model, source_mode,
  verifier_version, source_result, diagnostic, target_json, budgets_json, comparable,
  comparability_json, seed, repetitions, per_run_request_cap, max_total_requests, planned_runs,
  funded_runs, candidates_json, state, baseline_fidelity, matched_settings, requests_observed,
  requests_reserved, trace_id, created_at, updated_at, finished_at, NULL
FROM investigations;
DROP TRIGGER investigation_runs_not_source;
DROP TABLE investigations;
ALTER TABLE investigations_v9 RENAME TO investigations;
CREATE INDEX idx_investigations_state ON investigations(state);
CREATE INDEX idx_investigations_source ON investigations(source_run_id);
CREATE TRIGGER investigations_terminal BEFORE UPDATE ON investigations
WHEN OLD.state <> 'running'
BEGIN SELECT RAISE(ABORT, 'a finished investigation is immutable'); END;
CREATE TRIGGER investigations_no_delete BEFORE DELETE ON investigations
BEGIN SELECT RAISE(ABORT, 'investigations are never deleted'); END;
CREATE TRIGGER investigation_runs_not_source BEFORE UPDATE ON investigation_runs
WHEN NEW.replay_run_id IS NOT NULL AND NEW.replay_run_id = (SELECT source_run_id FROM investigations WHERE investigation_id = NEW.investigation_id)
BEGIN SELECT RAISE(ABORT, 'the source run cannot be a replay run'); END;
`,
  },
];

export function checksum(migration: Migration): string {
  return createHash("sha256")
    .update(`${migration.version}:${migration.name}:${migration.sql}`)
    .digest("hex");
}
