# Architecture

Status: design. P0 contains only empty package placeholders.

## Components

| Path                 | Responsibility                                                                                                                               | Milestone |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `packages/telemetry` | Sentry initialization, span helpers, attribute redaction. The only package importing `@sentry/node`.                                         | P1        |
| `packages/agent`     | Agent loop on the Vercel AI SDK, provider selection, restricted tool set. Only package calling models.                                       | P2        |
| `packages/context`   | Context item and revision model, retrieval ranking, assembly, provenance interfaces. Pure, no I/O.                                           | P3        |
| `packages/storage`   | SQLite (`node:sqlite`) schema, migrations, context repository, retrieval provider and provenance store. Only package touching the DB driver. | P3        |
| `packages/verifier`  | Deterministic outcome checks against fixture ground truth. Pure functions, no I/O to models.                                                 | P4        |
| `packages/autopsy`   | Suspicion detection, counterfactual replay orchestration, attribution statistics, guards.                                                    | P5, P6    |
| `apps/web`           | Next.js and Tailwind dashboard for investigations.                                                                                           | P8        |
| `benchmarks/`        | Scenario definitions, disposable fixtures, runner, committed results.                                                                        | P4, P7    |

## Package dependency boundaries

```
apps/web --> autopsy --> agent --> context <-- storage
                �          �                      ^
                �          +--> telemetry         �
                +--> verifier                     �
                +--> storage ---------------------+
                +--> context, telemetry
```

Allowed workspace imports (enforced by `tests/package-boundaries.test.ts`, which reads every package's `src` and `package.json`):

| Package     | May import                                             |
| ----------- | ------------------------------------------------------ |
| `context`   | nothing                                                |
| `telemetry` | nothing                                                |
| `verifier`  | nothing                                                |
| `storage`   | `context`                                              |
| `agent`     | `context`, `telemetry`                                 |
| `autopsy`   | `agent`, `context`, `verifier`, `storage`, `telemetry` |

Rules:

- No cycles. The test walks the allowed graph.
- `storage` depends on `context` because it persists context types, and it implements interfaces `context` defines (`ContextProvider`, `ProvenanceStore`). `agent` never imports `storage`: it records provenance through the `ProvenanceStore` interface, and the caller supplies the SQLite implementation.
- Sentry (`telemetry`), `node:sqlite` (`storage`) and the model SDKs (`agent`) are each confined to one package. The test checks every import.
- Reaching into another package by relative path is rejected.
- `benchmarks/runner`, `scripts/` and `tests/` at the repository root may use any package through its public exports.

## Agent execution lifecycle

Implemented in P2 as `runAgentTask` (`packages/agent/src/runtime.ts`) on top of the bounded loop in `runner.ts`.

1. Validate the task (instructions, optional system instructions, fixture path) and the limits.
2. Create a disposable workspace by copying the synthetic fixture (see SECURITY.md).
3. Build the tool registry for that workspace: `list_files`, `read_file`, `search_files`, `apply_patch`.
4. Run the model and tool loop under a model request budget, a total token budget, a tool execution budget, and a wall-clock timeout, with cooperative cancellation. The model is injected, so tests use mocks.
5. Collect a structured result: status, failure class, stop reason, final text, model and tool counts, per-call tool history, files changed, usage, token budget report, and verification.
6. Run the caller's deterministic `verify` function on a complete snapshot of the final workspace files. If the snapshot cannot be completed, the run fails with `workspace_error`. Verification never runs on a partial snapshot.
7. Delete the workspace in a `finally` block, then report `workspaceCleanedUp`.

When a run is given a context option, retrieval and assembly run between steps 1 and 2 (before the workspace is created), each in its own span, and their records are written before the first model request.

Each stage runs inside the Sentry `agent run` span. Model and tool spans come from the Sentry integration. A model or tool error is a normal error. A verifier failure on an otherwise finished run is the silent-failure signal.

### Tool history

Each tool call gets an index when it starts, so indices are unique and increase in start order even when parallel calls finish out of order. Calls rejected before running (invalid arguments) are indexed after the calls that started, in the order they were found.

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

### How replay will use this

Counterfactual replay (P5) will take a recorded `AssemblySnapshot` as its baseline, rebuild the delivered context with `reconstructContext` (which re-checks hashes and works after the original memory changed or was deleted), and run the same task with the context changed. Replay is not deterministic because model output is not. A snapshot says what was sent, not what caused a result.

## Counterfactual replay flow

1. Select a failed run (verifier verdict is incorrect) and its recorded assembly snapshot (see "How replay will use this").
2. Select candidate items using heuristics: age against validity, conflict with other items, project mismatch, or a missing expected fact.
3. For each candidate, define interventions: remove, replace with a corrected item, or add the missing item.
4. Replay each condition N times in fresh fixtures, including N baseline replays with unmodified context.
5. Verify every replay independently.
6. Compare the pass rate per condition with the baseline and report the difference, N, and an interval.
7. Rank candidates. Report an item as a probable contributor only when the effect is consistent across repeats. Report weak or unclear evidence as such.

Interactions between items are real. Single-item interventions can miss combined effects, so pairwise interventions are an explicit follow-up for suspicious sets.

## Independent verification

A verdict comes from checks that do not rely on the agent's self-report or an LLM's opinion:

- exact or structured comparison of the answer against fixture ground truth,
- inspection of fixture state after the run (files, records),
- constraint checks (for example, the answer cites the current value, not the superseded one).

An LLM judge may add information to a report. It cannot be the only basis for a pass or fail.

## Sentry instrumentation strategy

- `@sentry/node` initialized from environment variables only. No DSN means Sentry is disabled and everything else still works.
- P3 adds `context retrieval` and `context assembly` spans under the run span, and counts and opaque IDs (`asm_<uuid>`, `ret_<uuid>`) as attributes. See [SENTRY.md](SENTRY.md).
- P2 adds the run attributes `files_changed`, `stop_reason`, and `token_budget_overshoot`, each with an exact-key rule in the allowlist.
- Model and tool spans come from the Sentry Vercel AI integration (`@sentry/node` 11.x with `ai` 7.x). This repository adds one parent `agent run` span for run IDs and verified outcomes. Retrieval, verification, and replay spans arrive with their milestones.
- Span attributes carry identifiers, hashes, counts, token usage, latency, model name, verdict, and condition names. They do not carry prompts, completions, memory text, source code, or file paths from user machines.
- Redaction happens in `telemetry` through `beforeSend`, `beforeSendSpan`, `beforeSendLog`, and `beforeSendMetric` hooks. Attributes are filtered through an explicit allowlist of exact keys with value rules, errors are reduced to a failure classification, and logs carry fixed event codes only. The SDK's own data collection is also switched off explicitly. Details and limits: [SENTRY.md](SENTRY.md).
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

## Optional Fossel integration

Fossel may later be an adapter implementing the context retrieval interface. It is optional, read-only, and tested against synthetic fixtures. Nothing here depends on Fossel production data.
