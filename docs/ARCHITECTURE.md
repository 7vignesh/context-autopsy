# Architecture

Status: P0 to P11 complete; development frozen. P11 Fossel case study (P11A preparation, P11B original six-request investigation preserved, P11C conclusive feasibility pilot, P11D controlled investigation) is complete; live P11 data is separate from the SIMULATED public dashboard. P9C adds the static GitHub Pages public demo. P10 submission documents live in `docs/submission/`.

## Components

| Path                        | Responsibility                                                                                                                                          | Milestone  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `packages/telemetry`        | Sentry initialization, span helpers, attribute redaction. The only package importing `@sentry/node`.                                                    | P1         |
| `packages/agent`            | Agent loop on the Vercel AI SDK, provider selection, restricted tool set. Only package calling models.                                                  | P2         |
| `packages/context`          | Context item and revision model, retrieval ranking, assembly, provenance interfaces. Pure, no I/O.                                                      | P3         |
| `packages/storage`          | SQLite (`node:sqlite`) schema, migrations, context repository, retrieval provider and provenance store. Only package touching the DB driver.            | P3         |
| `packages/verifier`         | Declarative, deterministic checks on final files using the TypeScript syntax tree. Never executes model output. Depends only on `typescript` and `zod`. | P4         |
| `packages/autopsy`          | Failure laboratory (P4: scenarios, runner, preview). Later: suspicion detection, replay orchestration, attribution statistics, guards.                  | P4, P5, P6 |
| `apps/web`                  | Next.js and Tailwind dashboard for investigations. Reads through `storage` and `autopsy` public exports only.                                           | P8         |
| `packages/dashboard-schema` | Typed, validated read-only view models for the dashboard, the list summary projection and the dataset safety audit. Pure JSON shapes, no I/O.           | P8         |
| `benchmarks/`               | Scenario definitions, disposable fixtures, runner, committed results.                                                                                   | P4, P7     |

## Package dependency boundaries

```
apps/web --> autopsy --> agent --> context <-- storage
                Ã¯Â¿Â½          Ã¯Â¿Â½                      ^
                Ã¯Â¿Â½          +--> telemetry         Ã¯Â¿Â½
                +--> verifier                     Ã¯Â¿Â½
                +--> storage ---------------------+
                +--> context, telemetry
```

Allowed workspace imports (enforced by `tests/package-boundaries.test.ts`, which reads every package's `src` and `package.json`):

| Package            | May import                                                                 |
| ------------------ | -------------------------------------------------------------------------- |
| `context`          | nothing                                                                    |
| `dashboard-schema` | nothing                                                                    |
| `telemetry`        | nothing                                                                    |
| `verifier`         | nothing                                                                    |
| `storage`          | `context`                                                                  |
| `agent`            | `context`, `telemetry`                                                     |
| `autopsy`          | `agent`, `context`, `dashboard-schema`, `verifier`, `storage`, `telemetry` |

Rules:

- No cycles. The test walks the allowed graph.
- `storage` depends on `context` because it persists context types, and it implements interfaces `context` defines (`ContextProvider`, `ProvenanceStore`). `agent` never imports `storage`: it records provenance through the `ProvenanceStore` interface, and the caller supplies the SQLite implementation.
- Sentry (`telemetry`), `node:sqlite` (`storage`) and the model SDKs (`agent`) are each confined to one package. The test checks every import.
- Reaching into another package by relative path is rejected.
- `benchmarks/runner`, `scripts/` and `tests/` at the repository root may use any package through its public exports.

## Agent execution lifecycle

Implemented in P2 as `runAgentTask` (`packages/agent/src/runtime.ts`) on top of the bounded loop in `runner.ts`.

1. Validate the task (instructions, optional system instructions, fixture path) and the limits.
2. Create a disposable workspace by copying the synthetic fixture, with an optional operator-defined write scope (see SECURITY.md).
3. Build the tool registry for that workspace: `list_files`, `read_file`, `search_files`, `apply_patch`.
4. Run the model and tool loop under a model request budget, a total token budget, a tool execution budget, and a wall-clock timeout, with cooperative cancellation. The model is injected, so tests use mocks.
5. Collect a structured result: status, failure class, stop reason, final text, model and tool counts, per-call tool history, files changed, usage, token budget report, and verification.
6. Run the caller's deterministic `verify` function on a complete snapshot of the final workspace files. If the snapshot cannot be completed, the run fails with `workspace_error`. Verification never runs on a partial snapshot.
7. Delete the workspace in a `finally` block, then report `workspaceCleanedUp`.

When a run is given a context option, retrieval and assembly run between steps 1 and 2 (before the workspace is created), each in its own span, and their records are written before the first model request.

Each stage runs inside the Sentry `agent run` span. Model and tool spans come from the Sentry integration. A model or tool error is a normal error. A verifier failure on an otherwise finished run is the silent-failure signal.

### Tool history

Each tool call gets an index when it starts, so indices are unique and increase in start order even when parallel calls finish out of order. Calls rejected before running (invalid arguments or a write outside the operator-defined write scope) are indexed after the calls that started, in the order they were found. A write-scope rejection records status `rejected` and error code `write_scope_denied`; the run continues.

### Write scope and recorded metadata

- `Workspace.create(fixtureDir, { writeScope })` takes an optional list of exact workspace-relative file paths. Omitted keeps the original workspace-wide behavior; `[]` makes the workspace read-only. The operator supplies the scope through `AgentTaskOptions.writeScope`, `RunScenarioOptions.writeScope` or the repeatable `lab:pilot --write-scope <path>` flag. It is never derived from a scenario, verifier spec or model output.
- `apply_patch` keeps its original single-file interface (`path` plus `edits` or `newFileContent`); there is no multi-file batch. Within one call, all exact-match replacements are validated against an in-memory copy and written once only if every replacement, size and limit check passes; a failed replacement leaves the file unchanged. Separate tool calls are separate operations, not a transaction. A path outside the operator-defined scope is rejected with `write_scope_denied` before any filesystem access and recorded as `rejected`; tool summaries keep only the existing scalar facts (`path`, `edits`, `createsFile`).
- `runScenario` records the operator scope in local `lab_executions.write_scope_json` (migration 7). Omitted scope is `NULL` (and absent in pre-migration rows), which reads back as `undefined`; an empty list reads back as `[]`. Historical databases remain readable read-only without the column.
- **Controlled experimental investigation protocol (P11D).** `p11-controlled` / `p11-controlled-v1` reuses `experimentalProtocolBudget` through `planInvestigation`, `runReplay`, `conductInvestigation` and `runScenario`; only this exact version can plan/replay/execute 12-request runs from a recorded historical source. Migration 9 records `protocol_json` on investigations and allows a per-run cap above six only when a protocol is recorded (up to 12); historical investigations remain limited to six. `pnpm lab:controlled` snapshots the P11C pilot database to a new isolated investigation database, verifies source hash/fidelity, runs the frozen 15-run schedule with one shared pacer and 180-request ceiling, and checks report reproducibility. See [FOSSEL-CONTROLLED-INVESTIGATION.md](FOSSEL-CONTROLLED-INVESTIGATION.md).
- **Experimental-only budget protocol (P11C).** `experimentalProtocolBudgets` in `packages/autopsy/src/lab/budgets.ts` accepts only the exact declared protocol id/version (`p11-feasibility` / `p11-feasibility-v1`) and bounded experimental caps (at most 12 model requests, 30 tools, 200,000 tokens, 4,096 output tokens, 300,000 ms). `runScenario` uses it only when `RunScenarioOptions.experimentalProtocolBudget` is explicitly provided (and refuses combining it with `budgetCaps`); `effectiveBudgets` and `MAX_SCENARIO_MODEL_CALLS = 6` remain unchanged for all historical scenarios, replays, benchmarks and the P11 case study. The dedicated runner is `pnpm lab:feasibility` (`packages/autopsy/src/case-study/feasibility.ts` / `feasibility-run.ts`), configured by `experiments/fossel-feasibility/config.json` and documented in [FOSSEL-FEASIBILITY-PILOT.md](FOSSEL-FEASIBILITY-PILOT.md).
- **Opt-in request pacing (P11A).** `RequestPacer` in `packages/agent/src/pacing.ts` enforces a minimum spacing (for 8 per minute, 7,500 ms) at the model-request boundary in `runToolAgent`, after budget admission and before `doGenerate`. It is off by default and only takes effect when a `pacing` pacer is passed through `AgentTaskOptions`, `RunScenarioOptions`, `ReplayRunOptions`, `InvestigationOptions` or `ConductOptions`. One shared instance can cover the source run and every replay of an experiment. An abort during pacing sends no request and consumes no model call. Results report `latencyMs` (wall clock, includes pacing), `pacingWaitMs` (deliberate wait) and `modelCallMs` (provider call time only); migration 8 adds nullable `pacing_wait_ms` and `model_call_ms` columns to `lab_executions` and `investigation_runs`. The pacing is experiment-specific: no existing scenario budget or timeout changed; the P11 scenario adds a sealed 45,000 ms allowance to its 60,000 ms base timeout.
- `loadHistoricalSource` refuses a scoped source with `ReplayError("incompatible")` and a clear reason; `compareWithSource` also reports it as non-comparable, and `runReplay` / `executeInvestigation` refuse defensively. Both dry-run and live `lab:replay` refuse rather than silently replaying unrestricted. Scope metadata stays local and is never sent to Sentry.
- `pnpm demo:write-scope` (SIMULATED / OFFLINE) runs the sealed `stale-api-version` scenario and unchanged verifier with a scripted model in three cases: default unrestricted writes, opt-in `["src/api.ts"]` scope, and a failing single-file patch that changes nothing. It uses in-memory SQLite, disposable workspaces and an in-memory telemetry transport; it is a regression of the enforcement mechanism, not a model result.

### Budgets

| Budget          | Enforcement                                                                                                                                                                 | On exhaustion                                                     |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Model requests  | Counted at the model boundary. A request over the limit is never sent. SDK retries are off.                                                                                 | `stopReason model_call_budget`, failure `request_budget_exceeded` |
| Tool executions | Counted before each tool starts. Extra calls, including others in the same model response, are rejected, then the loop stops.                                               | `stopReason tool_budget`, failure `tool_budget_exceeded`          |
| Total tokens    | Provider-reported input plus output tokens, summed after each request. Checked before each new request.                                                                     | `stopReason token_budget`, failure `token_budget_exceeded`        |
| Wall clock      | One timeout signal for the whole run, passed to the model call and to tools.                                                                                                | failure `timeout`                                                 |
| Cancellation    | Caller `AbortSignal`, checked before start, by the model call, before each tool starts, and in workspace operations (before they start, between files, and before a write). | failure `cancelled`                                               |

**Final request and the token budget.** A request's input size is not known before it is sent, and the provider does not stop mid-response at our limit, so the request that crosses the budget cannot be prevented. The rules are:

- Before each request the runtime caps `maxOutputTokens` to the remaining budget (at least 1), which limits overshoot from output.
- The request that crosses the budget is allowed to finish and its usage is recorded. `tokens.overshoot` is true and the telemetry flag `token_budget_overshoot` is set.
- No tool runs after the budget is exhausted. Tool calls requested by the response that crossed it are recorded as rejected (`token_budget`) and not executed.
- If that request finished the task on its own (no tool calls), the run completes normally. If it requested tool calls, those calls are rejected, the run stops with `token_budget_exceeded`, and no further request is sent.
- If the provider reports no usage, the token budget cannot be enforced. `tokens.used` is `undefined`, and the budget has no effect. The other budgets still apply.

## Context provenance model

Four stages are kept apart. Moving from one stage to the next is a recorded event, and none of them says the model used the information.

| Stage         | Meaning                                                            | Where it is recorded                         |
| ------------- | ------------------------------------------------------------------ | -------------------------------------------- |
| **Available** | A current revision of a non-deleted item exists in a namespace.    | `context_items`, `context_revisions`         |
| **Candidate** | Retrieval returned it for a query, with rank and score.            | `retrievals.candidates_json`                 |
| **Selected**  | Assembly chose it under the selection config and size budget.      | `assembly_snapshots.included_json`           |
| **Delivered** | A model request containing the assembled text reached `attempted`. | `model_requests` (status and `attempted_at`) |

Delivery means the provider call was started with a prompt that contained the context. It does not mean the model read it, relied on it, or was influenced by it. Causal influence is not recorded anywhere in P3.

### Items and revisions

- An item has a stable ID. Each edit adds a revision with ID `<itemId>@<n>`. Revisions are immutable in memory (frozen) and in SQLite (an update trigger rejects changes). Content and metadata are never rewritten.
- A revision holds content (1 to 8000 characters), a SHA-256 content hash, source type (`memory`, `documentation`, `conversation`, `decision`), a source reference, a project namespace, a creation time, optional validity window and `supersededBy`, optional tags, and a schema version. Inputs are validated with strict schemas.
- Retrieval scores, ranks and assembly decisions are not part of a revision. They live in retrieval and assembly records.
- Supersession is recorded by adding a revision that sets `supersededBy`. The old revision stays as it was.
- Deleting an item hides it from retrieval and keeps its history. Purging removes it permanently. Neither affects assembly snapshots.

### Retrieval

`SqliteContextProvider` runs a deterministic lexical ranking (`bm25-lite`, version 1):

1. Load the latest revision of every non-deleted item in the requested namespace (plus any explicitly enabled synthetic corpora).
2. Tokenize content and tags: lowercase, split on anything that is not a letter or digit, drop one-letter tokens and a small stopword list.
3. Score each revision with a simplified BM25 (k1 = 1.2, b = 0.75). Corpus statistics come only from the searched namespaces. A revision is a candidate only if it matches at least one query term.
4. Round scores to six decimals. Sort by score descending, then item ID ascending, then revision number descending.
5. Deduplicate revisions with identical content hashes, keeping the best-ranked one. Then keep the top K (default 5, maximum 20).
6. Return candidates with rank, score and matched terms, plus deduplicated entries, the retrieval timestamp and the duration.

Limitations: it matches keywords only. It has no stemming, synonyms or semantic understanding, so "normalization" does not match "normalize". Short queries and long documents interact through length normalization in ways that can surprise. Superseded and expired revisions are returned as candidates, because excluding them is an assembly decision. No embeddings, vector database or extra model calls are used.

Namespaces: a search covers one project namespace. `includeProjects` can add other namespaces only if each name starts with `synthetic-` and was explicitly enabled when the provider was created. Real projects cannot be enabled by listing them.

### Assembly

`assembleContext` is a pure function. Given the retrieval result, a selection config and a size budget, it produces an immutable snapshot:

- Candidates are examined in rank order. A candidate is excluded with one recorded reason: `superseded`, `expired`, `not_yet_valid`, `below_min_score`, `item_too_large` (never truncated), `max_items`, `payload_budget`, or `duplicate` (removed during retrieval).
- Superseded and out-of-window revisions are excluded by default. Experiments can include them explicitly with the selection config. That is a configuration choice, not a guard.
- The included items are rendered as one JSON document (`context-autopsy/context/1`) with a notice that its contents are untrusted data. JSON escaping keeps quotes, newlines, brackets and delimiter-like text inside their item. It does not stop a model from being influenced by that text.
- The snapshot stores the config, ordered included entries (revision ID, content hash, rank, score), excluded entries with reasons, the exact payload text, and the payload hash. If nothing is included, there is no payload and no context is sent.

The payload goes in a separate text part of the user message, before the task text. It is never placed in the system instructions, and the task text and system instructions are unchanged.

### Request-boundary capture

Provenance is taken inside the model middleware, from the prompt that is about to be sent, not from what retrieval or assembly produced earlier:

1. `prepared`: the request is built. The middleware checks whether the prompt really contains the exact context text in a non-system message, and records the snapshot ID and revision IDs only if it does. The record is written before anything is sent.
2. Admission: a request over the model budget or the token budget is `rejected`. A request after cancellation or timeout is `cancelled`. Neither is attempted. (The step loop normally stops first, so this is a second line of defense. It is unit-tested directly.)
3. `attempted`: written immediately before the provider call.
4. `completed` with provider-reported token counts, `failed` with a failure class, or `cancelled` if cancelled in flight.

If a provenance write fails, the run fails with `provenance_error` and no further provider call is made. The record links the request to the run ID, conversation ID, request index, provider, model, timestamps and the Sentry trace ID when telemetry is enabled. No model span ID is stored: the model span is created inside the Sentry integration and the active span at the middleware is not reliably that span.

### How replay uses this

Counterfactual replay (P5, below) takes a recorded `AssemblySnapshot` as its baseline, rebuild the delivered context with `reconstructContext` (which re-checks hashes and works after the original memory changed or was deleted), and runs the same task with the context changed. Replay is not deterministic because model output is not. A snapshot says what was sent, not what caused a result.

## Failure laboratory (P4)

`packages/autopsy/src/lab` runs one scenario end to end using the existing packages. It adds no second agent runtime.

### Scenario format

A scenario is a sealed JSON file in `benchmarks/scenarios/` (schema version 1), loadable on its own. Model-visible and hidden parts are separate sections:

| Section                                                | Visible to the model | Contents                                                                                                                    |
| ------------------------------------------------------ | -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `fixture`                                              | yes (copied)         | Path of the synthetic repository and its content hash.                                                                      |
| `task`                                                 | yes                  | Task instructions.                                                                                                          |
| `context`                                              | via retrieval        | Project namespace, enabled synthetic corpora, and the seed items (content, source, timestamps).                             |
| `retrieval`, `selection`, `budgets`                    | settings             | Query (default: the task), top K, included synthetic namespaces, selection config, hard budgets (at most 6 model requests). |
| `groundTruth`                                          | **no**               | Faulty revision IDs, fault description, expected outcome and exposure, the verification spec.                               |
| `control`                                              | no                   | Link between a faulty scenario and its matched clean control.                                                               |
| `id`, `description`, `family`, `telemetryId`, `hashes` | no                   | Descriptive name, family, the opaque `scn_` ID used in Sentry, and the scenario and corpus hashes.                          |

The runner passes only the visible parts to retrieval and the agent. Ground truth reaches the runtime only as a list of revision IDs whose exposure is tracked, and the verifier's spec.

Integrity: loading checks the schema, the scenario hash, the corpus hash and the hash of the fixture directory, so an edited scenario or fixture is rejected. Item IDs, source references and tags may not contain role-revealing words. A clean control must name no faulty revision. A faulty scenario's fault must be in its corpus, in an enabled synthetic namespace.

### Run flow

1. Load and validate the scenario file.
2. Seed the corpus into a private in-memory database (never into the results database).
3. Read the original fixture files, then create a fresh disposable workspace per run (P2).
4. Retrieve and assemble with the real P3 code and the scenario's recorded settings.
5. Run the bounded agent runtime. Provenance is captured at the request boundary (P3).
6. Verify the final workspace with the independent verifier, inside a `verification` span.
7. Store the execution and verdict in one transaction, linked to the run record.
8. Report: the run is correlated with Sentry through the trace ID and opaque IDs.
9. Delete the workspace and the private corpus database.

### Exposure ladder

For each planted revision the run records how far it got, and nothing more:

`not_retrieved` -> `retrieved_excluded` -> `selected` -> `attempted` (in a request whose provider call started) -> `response_received` (in a request that returned). Before any model is involved, `previewContext` runs the real retrieval and assembly and the tests require every planted item to be `selected` at its recorded rank. An attempted request does not prove the provider processed it. A response received does not prove the model used it. A verified failure after `response_received` does not prove the planted item caused it.

### Outcome classes

`verified_pass`, `semantic_failure` (the agent finished and the static verifier said FAIL), `incomplete_run` (budget, timeout, cancellation, output limit), `infrastructure_error` (provider quota or authentication, workspace, provenance, configuration, tool or unknown errors, or an inconclusive verifier). Only `semantic_failure` is a statement about the task result.

### Storage (migration 2)

`lab_executions` (scenario, telemetry ID, family, control link, scenario and fixture hashes, mode `simulated` or `live`, outcome class, fault exposure, faulty revision IDs, and the exact retrieval, selection, budget, operator write-scope (migration 7) and pacing measurements (migration 8: nullable `pacing_wait_ms`, `model_call_ms`; `NULL` means not measured including historical rows) settings) and `verdicts` (verifier version, result, per-check details including expected and observed values, categories, counts, timing). Both are immutable, one execution per run, written atomically.

## Counterfactual replay (P5)

Implemented in `packages/autopsy/src/replay`, on the existing runtime, retrieval-free snapshot delivery and independent verifier. The replay code adds no new way to call a model and no new way to judge an outcome.

```
recorded source run (SQLite)
   Ã¢â€â€š  loadHistoricalSource: rebuild the snapshot, check every hash
   Ã¢â€“Â¼
HistoricalSource Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€“Âº rankCandidates (delivered text + metadata only) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€“Âº SuspicionReport
   Ã¢â€â€š                                                                          Ã¢â€â€š
   Ã¢â€“Â¼                                                                          Ã¢â€“Â¼
planInvestigation (seeded rounds, per-run and total caps) Ã¢â€”â€žÃ¢â€â‚¬Ã¢â€â‚¬ conditions (baseline + interventions)
   Ã¢â€â€š  preflight: apply every intervention to the snapshot before any run
   Ã¢â€“Â¼
for each planned run, in order:  applyIntervention Ã¢â€â‚¬Ã¢â€“Âº fixedContext Ã¢â€â‚¬Ã¢â€“Âº runScenario (fresh workspace,
   new run and conversation) Ã¢â€â‚¬Ã¢â€“Âº independent verifier Ã¢â€â‚¬Ã¢â€“Âº InvestigationRun Ã¢â€â‚¬Ã¢â€“Âº sink (SQLite)
   Ã¢â€“Â¼
summarizeInvestigation Ã¢â€â‚¬Ã¢â€“Âº buildAttributionReport Ã¢â€â‚¬Ã¢â€“Âº stored with the final state (one transaction)
```

### Source evidence

`loadHistoricalSource` reads a run from storage and rejects it unless the evidence is consistent: every request that carries a snapshot names the same snapshot, matches its payload hash and its delivered revision IDs; the snapshot is rebuilt and its hashes verified; the scenario and fixture hashes match the loaded scenario file; the recorded budgets are valid. Corrupted or missing evidence is a `ReplayError`. A difference in provider, model, mode (live or simulated), effective budgets or verifier version is not an error: it is returned as a non-comparable label, and an investigation refuses to run on it unless the caller allows it. No retrieval runs and the current memory store is never read, so a replay still works after an item was edited, superseded or deleted.

### Intervention semantics

`applyIntervention` takes the verified snapshot and one change. Unaffected items keep their exact text and order. Nothing is backfilled and no ranking is redone. The original snapshot is never modified.

| Type       | Meaning                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `baseline` | The recorded payload text, byte for byte. A fresh run, not the source run.                                                                                               |
| `remove`   | One delivered revision is left out. The context is one item shorter.                                                                                                     |
| `replace`  | One delivered revision is swapped, in the same position, for an item the operator supplies. It is validated like any context item and may not duplicate an existing one. |
| `add`      | An operator-supplied item is added, at the end unless a position is given.                                                                                               |

Replacement and added text always come from the operator. The hidden ground truth is never used as correction content. The result must fit the original payload budget. Each condition produces a new snapshot, a payload hash and a manifest (type, target, item lists before and after, content hashes). Manifests hold hashes, not text.

### Isolation

Every replay gets a new run ID, a new conversation, a fresh disposable copy of the fixture and a fresh model object. Replays pass no revision IDs to exposure tracking, and their stored execution records no fault IDs. The source run's rows are never written, and a database trigger forbids using the source run as a replay run.

### Candidate suspicion

`rankCandidates` is deterministic and takes no scenario and no ground truth. Signals, each with an explanation and evidence: superseded, expired or not-yet-valid metadata, cross-project namespace, age, two items on one topic that name different identifiers, and identifiers that also appear in a failed check's observed output. A suspicion is a hypothesis to test. Ties are reported as ambiguous, and an empty result is reported as insufficient evidence. Items can be selected by hand.

### Investigation runner

`planInvestigation` is pure. It builds the schedule in seeded rounds in which every condition appears once, in random order, so a schedule cut short is still balanced. `runInvestigation` runs it: one fresh baseline repetition per round (the source run is never counted), the same model settings and effective budgets for every condition, an investigation-wide request ceiling in addition to the per-run ceiling (never above six), and cancellation through an `AbortSignal`. A live run that fails on quota, rate limit or authentication stops the investigation; completed runs are kept and the rest are marked `skipped_provider_failure`. Nothing is retried and no other provider or model is tried. Requests are charged once per run. Observed requests and requests reserved after a crash are tracked separately. A storage failure stops the investigation with the in-memory result attached and is never recorded as a run failure.

### Persistence (migrations 3 to 5)

- Migration 3, `tool_executions`: bounded tool history. Statuses `success`, `error`, `rejected`, `cancelled`. No arguments, patches, file contents or free-text errors. Runs made before migration 3 have no tool history and none is invented.
- Migration 4: `investigations`, `investigation_candidates`, `investigation_conditions`, `investigation_runs`, `investigation_reports`. Planned runs are written before the first run starts. Finished investigations, finished runs, conditions, candidates and reports are immutable and never deleted (triggers). Foreign keys tie runs to `agent_runs` and `assembly_snapshots`.
- Migration 5: `investigation_leases` and the `skipped_provider_failure` run status (the runs table is rebuilt with its rows and triggers). The condition order is kept in an `ordinal` column.
- Migration 7: `lab_executions.write_scope_json` (nullable), the local operator write-scope metadata used to refuse scoped replays. Migration 6 is the guard store described below.
- Migration 8: nullable `pacing_wait_ms` and `model_call_ms` on `lab_executions` and `investigation_runs`, keeping deliberate pacing wait separate from wall latency and provider call time. Older rows and unpaced runs read as `undefined`; no column or previous migration was edited.
- Writes are single transactions. Repeating a state update is a no-op. A finished state cannot change.
- **Ownership and recovery.** `begin` takes a lease for the process that runs the investigation. Every write by the owner renews it, and finishing ends it. Only the owner may write. `recoverStale` marks an investigation abandoned (running runs `interrupted`, unstarted runs `skipped_interrupted`) only when its lease has expired. A second process that finds a live lease leaves the investigation alone and reports it as skipped. Recovery writes records only: it never starts a run and never makes a request.
- Reports are versioned (`schemaVersion`, `methodVersion`) and hashed. `verifyStoredReport` rebuilds a report from the stored rows and compares it with the stored one.

### Reports

`buildAttributionReport` is pure and deterministic. It reports pass rates, counts, usage and the two effects with intervals, classifies the evidence per intervention, and always lists the limits. The method is described in [docs/EVALUATION.md](EVALUATION.md). The evidence kind is derived from both modes: `simulated` if the source run and the replays are simulated, `live` if both are live, and `mixed` otherwise. Mixed is never live evidence and is always non-comparable.

### Trace shape

One investigation is one Sentry trace: an `investigation` span with child spans for source reconstruction, candidate analysis, intervention preparation and attribution calculation, and one `replay execution` span per run. The agent run, model and tool spans created by the existing runtime nest under the replay span. See [docs/SENTRY.md](SENTRY.md).

### Entry points

- `pnpm demo:autopsy`: offline, SIMULATED, its own database.
- `pnpm demo:write-scope`: offline, SIMULATED write-scope remediation regression with in-memory storage and no database file (unrestricted, opt-in scope, and a failing single-file patch). Scoped runs are recorded in local execution metadata and explicitly refused for replay.
- `pnpm lab:replay`: dry run by default. A live run needs `--confirm-live`, an explicit `--max-total-requests`, Gemini and Sentry configuration, a live source run and the same provider and model as the source.
- `pnpm lab:pilot`: live, one scenario, at most six model requests; an optional repeatable `--write-scope <path>` restricts writes to operator-defined files before the database or model is touched.
- `pnpm lab:controlled` (P11D): dry run by default; snapshots the P11C pilot source into a new isolated DB and runs the single predeclared 15-run controlled investigation with 12 requests/run and 180 combined; `pnpm controlled:build` regenerates its config. `pnpm lab:feasibility` (P11C): dry run by default; runs exactly one baseline pilot with the experimental-only 12-request protocol, new isolated database, 7.5 s pacing, provenance/source eligibility checks and no retries or investigation; `pnpm feasibility:build` regenerates its config. `pnpm lab:case-study` (P11A): dry run by default; `--confirm-live --db <new file>` runs the frozen Fossel case study (source + 3 conditions x 5 repetitions) with one shared pacer and a combined 96-request ceiling; `pnpm case-study:build` regenerates its configuration; `pnpm demo:fossel` is the SIMULATED / OFFLINE readiness validation. See [FOSSEL-CASE-STUDY.md](FOSSEL-CASE-STUDY.md).

## Context guards (P6)

A guard sits between context selection and delivery. It is deterministic, runs locally and makes no model call. It reads the delivered text, item metadata and stored replay results. It never reads a scenario, a planted-fault ID, an expected answer or a verification spec.

```
retrieval Ã¢â€â‚¬Ã¢â€“Âº assembly (selection, budgets) Ã¢â€â‚¬Ã¢â€“Âº GUARD Ã¢â€â‚¬Ã¢â€“Âº delivery to the model
                      Ã¢â€â€š                         Ã¢â€â€š
                      Ã¢â€â€š                         Ã¢â€Å“Ã¢â€â‚¬ decisions per delivered item (allow / warn / demote / exclude)
                      Ã¢â€â€š                         Ã¢â€Å“Ã¢â€â‚¬ remediation advice (never applied)
                      Ã¢â€â€Ã¢â€â‚¬ unguarded snapshot Ã¢â€”â€žÃ¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€Â´Ã¢â€â‚¬ guarded snapshot + guard record (SQLite)
```

### Where the code lives

- `packages/context/src/guard`: the typed interface (`ContextGuard`, `GuardPolicy`, `GuardInput`, `GuardDecision`, `GuardEvidence`, `GuardResult`, `GuardSummary`, `RemediationSuggestion`), the versioned policy, `NoGuard`, `BasicGuard`, `applyGuard`, `runGuard` and the remediation engine. It depends on nothing else.
- `packages/autopsy/src/guard`: `EnhancedGuard` and the loader that turns stored investigations into evidence records. It reuses the P5 conflict rule (`detectConflicts`), the P5 stored-report check (`verifyStoredReport`) and the P5 Wilson intervals.
- `packages/agent`: `runAgentTask` takes a `guard` option and runs it after assembly. A guard needs retrieval and is rejected together with `fixedContext`, so a P5 replay still delivers exactly what was recorded.
- `packages/storage`: migration 6 and `SqliteGuardStore`.

### What a guard can and cannot do

`applyGuard` only removes or reorders items that assembly already selected. It never adds an item and never pulls in one that a budget left out, so a removal is not backfilled. Items it does not touch keep their text and relative order. A demoted item moves to the end. The result can only be as large as the unguarded payload or smaller, so the payload and item limits hold. If nothing is excluded or moved, the guard returns the unguarded snapshot itself, so the payload is identical byte for byte. A guard that skips an item, or names one that was not delivered, is rejected and the run fails before any model request: the guard fails closed.

### Modes

| Mode                       | What it does                                                      |
| -------------------------- | ----------------------------------------------------------------- |
| `none` (NoGuard)           | Allows everything and records that it did. The baseline.          |
| `basic` (BasicGuard)       | Metadata rules only.                                              |
| `enhanced` (EnhancedGuard) | The basic rules plus contradiction detection and replay evidence. |

### Decision matrix (policy `guard-policy@1`)

| Situation                                                  | Basic   | Enhanced   | Default action                    | Override       |
| ---------------------------------------------------------- | ------- | ---------- | --------------------------------- | -------------- |
| Item marked superseded by its own metadata                 | yes     | yes        | exclude                           | allowed        |
| Validity window ended                                      | yes     | yes        | exclude                           | allowed        |
| Validity window not started                                | yes     | yes        | exclude                           | allowed        |
| Exact duplicate content                                    | yes     | yes        | exclude (the later copy)          | allowed        |
| Inconsistent metadata, or no retrieval record              | yes     | yes        | warn                              | allowed        |
| Item from a namespace the task may not read                | yes     | yes        | exclude                           | **never**      |
| Content does not match its recorded hash                   | yes     | yes        | exclude                           | **never**      |
| Old item, with no other finding                            | no rule | no rule    | allow                             | not applicable |
| Contradictory pair, nothing decisive                       | no      | both items | warn both                         | not applicable |
| Repeated, agreeing, valid removal evidence against an item | no      | yes        | exclude (or demote, by policy)    | allowed        |
| Removal evidence that made outcomes worse                  | no      | yes        | allow, mark `verified_beneficial` | not applicable |
| Evidence that is conflicting, or too little                | no      | yes        | warn                              | not applicable |
| Replacement evidence                                       | no      | yes        | warn only, never delete           | not applicable |
| Addition evidence                                          | no      | yes        | advice only                       | not applicable |
| Scope tag does not match the declared task scope           | no      | yes        | warn                              | not applicable |

When several rules fire on one item the strictest action wins and every piece of evidence is recorded. Items that an earlier stage already excluded (retrieval removes duplicates, assembly applies supersession, validity, size and budget limits) are listed as upstream exclusions with the stage that did it. The guard does not claim them.

### Evidence requirements for the enhanced guard

A stored replay result counts only if all of these hold. Anything else is set aside and the reason is recorded on the decision:

- the stored report can be rebuilt from its stored rows (`verifyStoredReport`);
- the investigation finished, was comparable with its source, confirmed baseline fidelity and matched settings, and its source was an established failure (not diagnostic);
- the kind of evidence equals the run's mode: simulated evidence never influences a live run, live evidence never stands in for a simulated one, and mixed evidence never counts;
- it was measured in the same project, on the same task (unless the policy widens the scope to the project, in which case it can only warn), and on the same revision: the stored content hash of the removed or replaced item must equal the delivered revision's hash, so a changed revision does not inherit an old verdict;
- each side has at least `minConclusivePerSide` conclusive runs (default 10);
- the effect is judged with an interval corrected for the number of interventions the investigation compared with its baseline (Bonferroni on the Wilson-based interval). An item is evidence against only if the corrected interval excludes zero and the effect is at least `minEffectPp` (default 20);
- at least `minSupportingInvestigations` (default 2) valid investigations agree and no more than `maxContradictingInvestigations` (default 0) disagree. One investigation can only produce a warning.

Evidence is matched by intervention type. Removal evidence can exclude. Replacement evidence cannot. Addition evidence is advice.

### Remediation

`suggestRemediation` turns decisions into advice: review a suspicious memory, review a contradictory pair, correct an outdated memory, mark an obsolete revision as superseded, restrict a memory to its project, preserve a beneficial memory, add independently verified information, collect more replay evidence, or take no action. Each suggestion has an explanation, the revision IDs, evidence references, the observed effect with its interval where one exists, limitations, a suggested action and whether a person must approve it. It is advisory: the guard never edits, supersedes or deletes a memory, and no correction text is ever invented. The advice is stored with the guard execution, so a dashboard can show an investigation and its remediation without recomputing anything.

### Persistence (migration 6)

`guard_executions` (one row per guarded run, with the policy name and version, the SHA-256 of the exact configuration, the input and output snapshot IDs and payload hashes, counts, payload sizes, reduction, latency), `guard_decisions` (one row per delivered item and per upstream exclusion, with action, reason code, rule, stage, positions, override flags and evidence) and `guard_recommendations`. Rows are written in one transaction, are immutable and are never deleted. A run that was not guarded has no row, and none is invented for runs made before guards existed. `NoGuard` runs do have a row, so unguarded-by-policy and never-guarded are different things. Executions that saw the same unguarded payload can be compared decision by decision.

### Trace shape

The guard is a `context guard` span under the agent run, after `context retrieval` and `context assembly`. It has child spans `conflict analysis`, `historical evidence lookup`, `guard decision processing` and `remediation generation`. It adds no model or tool span. See [docs/SENTRY.md](SENTRY.md).

## Offline benchmark framework (P7A)

`packages/autopsy/src/bench/` holds the benchmark. It is part of `autopsy` and follows its dependency rules: it uses `agent`, `context`, `storage`, `telemetry` and `verifier` through the existing public exports. No guard, context or verifier code imports it, and a test checks that.

- `config.ts`: the versioned configuration, validation (seed groups must be disjoint and outside the demonstration range), planned counts, the interleaved execution order and the fingerprint. `frozen.ts` checks the committed file against the current scenarios and code.
- `profiles.ts`: the declared sensitivity of the simulated model to each scenario's planted statement. It is simulation input and is never given to a guard.
- `evidence-phase.ts` (phase A): finds a failing original run, ranks suspects without labels, runs replay investigations in a private database, and returns frozen, fingerprinted evidence.
- `execute.ts` (phase B): runs every block of the frozen order with four pre-built guards and records each execution. Labels are read only after a run.
- `metrics.ts`: pure functions from execution records to rates, intervals and paired comparisons.
- `report.ts`: builds the results object, verifies it, and renders the Markdown summary.
- `run.ts`: orchestrates both phases, scans every captured telemetry envelope for scenario text, task text and paths, and writes results.

### Benchmark results and the dashboard (P7)

The benchmark writes `results.json` (schema version 2) and a Markdown summary that is rendered from it. Results are read by file. The dashboard (P8) reads `benchmarks/results/offline-v1.1/results.json` through `loadBenchmark`, which calls `verifyResults` and refuses a file that fails, and does not recompute metrics. The README and EVALUATION headline table is generated from the committed results by `pnpm bench:docs`, and a test checks that it matches.

## Independent verification

Implemented in P4 as `packages/verifier`. A verdict comes from deterministic checks that do not rely on the agent's report or on a model's opinion. The agent's final message is recorded, never used as evidence.

- **Input:** a declarative spec (JSON, validated with strict schemas), the original files, and the final files of the disposable workspace. The spec is data. Nothing in it, and nothing the model wrote, is ever executed, imported or evaluated: files are only parsed.
- **Checks:**
  - `preserved`: every original file is unchanged except an allowed list, nothing is removed, and no unexpected file appears. This is the complete-workspace check.
  - `file_changed`: a named file differs from the original.
  - `parses`: files have no TypeScript syntax errors (syntactic only, no type checking).
  - `ts_function`: an exported function (declaration or `const` arrow) exists, with the required parameter count, parameter name patterns, parameter and return types, plus body rules checked on the TypeScript syntax tree: `calls` (optionally with an exact first string argument, only when the call is part of a returned expression, and with an object-literal argument that supplies named properties from named identifiers), `not_calls`, `throws` (a `throw new Class("CODE")` whose code matches, optionally only when inside an `if`, conditional or `switch`, so an unconditional throw does not count), `no_new`, `references`, `requires_operator`, `no_literal_matching` and `has_literal_matching` (string, template and regular-expression literals), `no_arithmetic_with` (for example no `* 100`), `no_return_null` (sees through casts), `returns_value`, `early_return_if_null` (conservative own-scope control flow: the variable is declared from an `initializedFrom` call with input traced to `inputCall`, a reachable null check has a reliable bare `return;`, `guardCallee(variable)` is guarded after it, and required `before` calls run only after it; nested functions, dead branches, conditional returns, shadowing, reassignment, `finally`, nested `try` and unsupported statements fail) and `json_object_or_null` (zero-length parameter guard returning `{}` before a `try`/`catch` whose try returns `helper(JSON.parse(parameter))` and whose catch reliably returns `null`). Both rules are additive P11A/P11B-preflight hardening without changing existing checks or `VERIFIER_VERSION`; the case study records revision `p11-hardened-1` and its spec fingerprint.
  - `json_value`: a value at a path in a JSON file equals an expected value (structured configuration checks).
    Because rules look at syntax nodes, a forbidden word in a comment or an unrelated function does not fail a check, and a required call that only appears in a comment or a string does not satisfy one.
- **Verdict:** `PASS`, `FAIL` or `INCONCLUSIVE`, with the verifier version, every check's outcome, a failure category per failed check (`missing_function`, `wrong_signature`, `convention_violation`, `forbidden_pattern`, `missing_required_pattern`, `unrelated_change`, `syntax_error`, `missing_file`, `config_mismatch`, `no_change`), local-only expected and observed descriptions, and evidence references (file and line, never content). Any failed check makes the verdict `FAIL`. Otherwise a check that could not be evaluated makes it `INCONCLUSIVE`. Otherwise `PASS`.
- **Not a semantic result:** a run that never produced a workspace to judge (budget, timeout, cancellation, provider error) gets a run-level `INCONCLUSIVE` verdict with a reason and no checks. Only a run that finished is verified.
- **What a PASS means:** every scenario check is a **static convention check**. It shows that the final files have the expected shape: the function exists with the right signature, uses the project's error type and codes, calls the project's helper, avoids the planted convention. It is **not** proof of behavioral correctness. Code that parses, has the right shape and still computes the wrong thing can pass, and nothing is run to find out. The rules are deliberately stricter than "mentions the right word" (a throw must be conditional, a call must be returned, an audit event must carry the right fields from the parameters), and tests assert that trivially wrong implementations fail, but a determined adversary or an unlucky model can still satisfy the shape without the behavior. Specs are written by hand per task.

## Sentry instrumentation strategy

- `@sentry/node` is initialized from environment variables only. No DSN means Sentry is disabled and everything else still works.
- Model and tool spans come from the Sentry Vercel AI integration (`@sentry/node` 11.x with `ai` 7.x). This repository adds one parent `agent run` span for run IDs and verified outcomes.
- P3 adds `context retrieval` and `context assembly` spans, and P4 adds a `verification` span, all under the run span. They carry counts, durations and opaque IDs only. See [SENTRY.md](SENTRY.md).
- Attributes are filtered through an explicit allowlist of exact keys with value rules, errors are reduced to a failure classification, and logs carry fixed event codes only. The SDK's own data collection is also switched off explicitly.
- Full content stays in local SQLite and is linked to Sentry traces by trace ID.
- Opt-in content capture, if ever added, must be explicit and documented in SECURITY.md.

## Storage architecture

- **Driver:** the built-in `node:sqlite` module (SQLite 3.50 in Node 22.21). It needs no native build step and no extra dependency, so installation works the same on Windows and Linux. It is marked experimental by Node: its API may change in a future release, and Node prints an `ExperimentalWarning` when it loads. Node 22.13 or newer is required (it is available without a flag from 22.13). The wrapper in `packages/storage/src/database.ts` is the only place that touches the driver, so a change would be contained there. Rejected alternatives: `better-sqlite3` and similar need prebuilt binaries or a compiler toolchain, and a pure-WASM build adds a dependency for little benefit at this size.
- **Files:** a local file under `.context-autopsy/` (git-ignored), created on demand. Tests use `:memory:`. File databases use WAL mode.
- **Safety:** foreign keys are enforced, all values are bound as parameters (SQL is never built from input, except lists of `?` markers), writes that belong together run in transactions with savepoints for nesting, and `close()` is idempotent.
- **Migrations:** an ordered, append-only list in `migrations.ts`. Each is applied in one transaction and recorded in `schema_migrations` with a SHA-256 checksum. On open, the database is refused if it contains a migration this code does not know (created by a newer version) or if an applied migration's checksum differs (edited after shipping). A failing migration is rolled back completely.

### Schema (migration 1)

| Table                | Purpose                                                                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context_items`      | Stable item ID, namespace, creation time, optional deletion time.                                                                                                                                          |
| `context_revisions`  | Immutable revisions with content, hash, source, validity, supersession, tags. Update trigger blocks edits.                                                                                                 |
| `agent_runs`         | Run ID, conversation ID, trace ID, provider, model, times, status, failure class.                                                                                                                          |
| `retrievals`         | One row per retrieval: query, namespaces, top K, algorithm and version, timing, candidates and deduplicated entries as JSON.                                                                               |
| `assembly_snapshots` | Immutable snapshot: config, included and excluded entries, exact payload text and hash.                                                                                                                    |
| `model_requests`     | One row per request: index, snapshot link, delivered revision IDs, payload hash, status, timestamps, failure class, token counts. Fixed columns are protected by trigger, finished requests cannot change. |

There are no foreign keys from snapshots to revisions on purpose: a snapshot carries its own copy of the delivered content so it survives edits, deletions and purges. Retrieval candidates are stored as JSON because they are only read back as a whole. No tables exist for future features.

Benchmark results will also be written as JSON files in `benchmarks/results/` so they can be reviewed in git.

## Investigation dashboard (P8)

`apps/web` is a Next.js (App Router) and Tailwind application. It reads only through a small `DataSource` interface with five bounded calls: list, get by ID, featured ID, benchmark overview and investigations with guard runs. IDs are checked against `inv_<uuid>` before they reach a source, so a request can never become a path or a query.

Data sources:

- **Demo mode (default).** `apps/web/data/demo-dataset.json` is a versioned, schema-checked dataset generated by `pnpm dashboard:dataset`, which runs the real pipeline (scenario load, simulated model, verifier, investigation, guards, read model) in memory and writes the view models through `@context-autopsy/dashboard-schema`. Every investigation in it is SIMULATED. The benchmark block is read from `benchmarks/results/offline-v1.1/results.json` and only after `verifyResults` accepts it; a tampered file fails generation. The committed dataset is statically imported into the server build, so a production server needs no runtime data file. A developer or test may point at another file with `CONTEXT_AUTOPSY_DEMO_DATASET`, never in a public demo.
- **Public demo mode (P9A/P9C).** `CONTEXT_AUTOPSY_PUBLIC_DEMO=1` always serves the committed dataset and ignores `CONTEXT_AUTOPSY_MODE`, `CONTEXT_AUTOPSY_DB` and `CONTEXT_AUTOPSY_DEMO_DATASET`. It binds `0.0.0.0` through `start:public` for a hosting platform; the local `start` and `dev` scripts bind `127.0.0.1`. A server-free static export for GitHub Pages is built by `pnpm build:web:static` (`scripts/build-web-static.ts`) with `NEXT_STATIC_EXPORT=1` and `output: "export"`, base path `/context-autopsy`, trailing slashes, a static root meta-refresh and `generateStaticParams` for every investigation; the static build is always demo mode, has no server or database and is published by `.github/workflows/pages.yml` at https://7vignesh.github.io/context-autopsy/. The normal server build keeps `dynamic` rendering (forced per request with `connection()`). See `docs/DEPLOYMENT.md`.
- **Local mode.** `CONTEXT_AUTOPSY_MODE=local` with `CONTEXT_AUTOPSY_DB` set to an absolute path. `Db.openReadOnly` opens the file read-only at migration 5 or newer and never migrates or writes it. Rows are turned into view models by the same read model (`packages/autopsy/src/dashboard`), with excerpt text scrubbed. Sentry trace links are built only for live traces when `CONTEXT_AUTOPSY_SENTRY_TRACE_URL` is an https template, never for simulated or mixed evidence.
- `@context-autopsy/dashboard-schema` holds the shapes. Invariants enforced by the shapes: a missing measurement is `null`, every rate carries numerator and denominator, text is bounded, and strict objects reject unknown fields. `datasetProblems` scans a dataset for private paths, DSNs, credentials and forbidden field names before it can be shipped.

The investigation page opens with a summary of three facts taken from recorded fields (verifier outcome, rule-based suspects, and replay effects with intervals and sample sizes). The suspicion ranking is always shown as a hypothesis, and the replay panel reports effects, intervals and sample sizes for the operational and semantic bases separately. Usage figures for simulated runs are labelled as simulated. Nothing in the dashboard computes a statistic; every number is read from stored evidence or the verified benchmark results.

Tests: Vitest covers the schema, the audit, the committed dataset (label, rates against counts, no Sentry link, benchmark block equal to `loadBenchmark`), trace URL building and the formatting and scale helpers. Playwright tests run against one production build served several ways: demo mode (with a decoy `CONTEXT_AUTOPSY_DB` in its environment it must ignore), local mode on two synthetic fixture databases built by `pnpm fixture:web`, local mode with a missing database, and an unsupported dataset version. They cover the golden path, the featured case on the investigations page, the timeline detail, the context comparison, the replay basis toggle and evidence drawer, keyboard focus and section anchors, the list filters, the benchmark and guard pages, not-found and data-error states, and that no private path or credential reaches a page or a client bundle.

### Local-mode fixture databases

`scripts/dashboard-fixture.ts` runs the real pipeline into two throwaway databases under `apps/web/.e2e-data/` (git-ignored), using sealed scenarios and a scripted stand-in model, never a real model and never `.context-autopsy/`. The SIMULATED one is recorded with telemetry disabled and has no trace ID. The live one is recorded in live mode with telemetry captured in memory (never sent) and has a 32-character investigation trace ID. A manifest beside each database records the expected fields, and the tests compare the rendered pages with it. The tests hash each database before and after the browser session and require it to be byte-identical with no journal or WAL side file.

The trace shown in Technical details is the investigation trace, and the Sentry link is built from the same trace ID. The project scripts start Next on `127.0.0.1`, so local mode is not exposed on the network by default.

## Optional Fossel integration

Fossel may later be an adapter implementing the context retrieval interface. It is optional, read-only, and tested against synthetic fixtures. Nothing here depends on Fossel production data.

**P11A case study preparation (with a pre-live verifier-hardening amendment).** `experiments/fossel-hook-input/` holds a generated, frozen experiment configuration and two sealed scenarios (the case scenario and its matched clean control) on a minimal fixture derived from public Fossel revision `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b` (MIT; see `benchmarks/fixtures/fossel-hook-input/PROVENANCE.md`). The fixture is a committed, isolated copy; Fossel's repository, memory databases, hooks and user configuration are never read or modified. `packages/autopsy/src/case-study/` builds and verifies the configuration, defines the scripted SIMULATED behaviors, runs the offline readiness demo, and orchestrates the opt-in dry-run/live case study. The case-study verifier revision `p11-hardened-1` and verification-spec fingerprint are recorded in the config; the task, fixture, context, conditions, schedule and 96-request ceiling were unchanged by the amendment, which happened before any live observation. The predeclared protocol, limits and exact live command are in [FOSSEL-CASE-STUDY.md](FOSSEL-CASE-STUDY.md). No live P11 request has been made.
