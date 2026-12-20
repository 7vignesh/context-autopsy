# Security Model

Status: implemented through P9C and the final pre-submission assurance pass (operator-defined write scope, 2026-12-19), with one review per control area. The controls below are in place for storage (P3), workspace and tools (P2), telemetry (P1), laboratory (P4), replay (P5), guards (P6), benchmark (P7A) and the dashboard (P8), and the live commands isolate their databases (P9A). The P9A review, the control-to-test matrix and the dependency audit are in [SECURITY-REVIEW.md](SECURITY-REVIEW.md); the final QA and remediation evidence is in [FINAL-QA.md](FINAL-QA.md).

## Threat model

Assets: API keys, the Sentry DSN, the developer's files, and the integrity of benchmark results. Adversaries: malicious or poisoned context (memories, documents, tool output), a manipulated model, and mistakes by the developer.

## Secret management

- Secrets come from environment variables, loaded from a local, git-ignored `.env`.
- `.env.example` documents names only, with empty values.
- No credentials in source, tests, docs, fixtures, or CI logs. CI needs no secrets for P0.
- Secret values are never printed or included in errors. Config loading reports missing variable names only.
- Test fixtures use obviously fake values.

## Filesystem isolation

Implemented in P2 (`packages/agent/src/workspace/`).

- Each run works on a fresh copy of a synthetic fixture in a new temporary directory (`ca-ws-*` under the OS temp directory). The source fixture is only ever read, and tests assert it is byte-identical afterward.
- A fixture must be an absolute path to a real directory that contains `fixture.json`. The marker is checked with `lstat` before it is read: it must be a regular file (not a link, directory or special file), not hard-linked, at most 1 KiB, valid JSON, and a JSON object with `"synthetic": true` exactly. This guards against pointing the runtime at a real repository. It is a marker check, not proof that a directory is synthetic.
- Copying rejects links, junctions, special files, hard-linked files (when the filesystem reports a link count above 1), disallowed file types, binary or non-UTF-8 content, oversized files, and fixtures over the file, directory, depth or total-size limits. A failed copy removes the partial workspace.
- Workspace limits are validated as finite positive integers (unknown limit names are rejected) before any directory is created.
- Tool paths are validated before any filesystem access. Only forward-slash relative paths made of `[A-Za-z0-9._@+-]` are accepted. Rejected: absolute paths, drive paths (`C:\x`, `C:x`), UNC and device paths, backslashes, `..`, `.` and empty segments, NTFS alternate data streams (`:`), 8.3 short names (`~`), reserved device names (`con`, `nul`, `com1`...), trailing dots and spaces, NUL, non-ASCII, and over-long or over-deep paths.
- Resolution walks the path one segment at a time. Each segment must exist with exactly the requested case (so behavior is the same on case-insensitive Windows and case-sensitive Linux). Any symlink, junction, or other non-regular entry is rejected, and the final real path is checked to be inside the workspace root.
- Reads and writes are limited to allowlisted text extensions, 64 KiB per file, 2 MiB total, 200 files, 100 directories, 20 writes per run, and bounded search output. The `list_files` tool returns at most 200 entries and reports `truncated`.
- **Optional operator-defined write scope.** `Workspace.create` accepts `writeScope: readonly string[]`. When omitted, the existing workspace-wide write behavior is unchanged. When supplied, only those exact normalized relative file paths may be created or modified; an empty list makes the workspace read-only. Entries are validated with the same path rules (root, absolute, drive, backslash, `..`, reserved and overlong/deep paths are rejected; at most 200 unique paths). The scope is supplied by the operator through the runtime or CLI, never by a scenario, verifier, model or retrieved content. Reads, listing and search remain available for the whole workspace.
- Operations are serialized. Every workspace operation (list, read, search, patch, snapshot, dispose) runs one at a time in call order, so parallel tool calls cannot overrun the write, file or byte limits, lose updates, or see a half-applied patch. Tests run parallel patches against each limit.
- Verification snapshots are complete or they fail. A snapshot walks the whole tree itself, independent of the model-facing listing cap, and throws if the tree contains a link or special file, exceeds the workspace limits, or has a file that is not readable text. It never returns a partial result. `search_files` walks the tree the same way, so the listing cap does not hide files, and it reports files it could not search in `filesSkipped`.
- Cancellation: an operation that has not started yet is not started once the `AbortSignal` is aborted, including while waiting its turn. Patches check for cancellation again immediately before writing. Reads, list and search check between files. An operation already inside a single filesystem call is not interrupted.
- Cleanup removes only a directory this code created, directly under its temp parent, and never follows links. Tests confirm a link to an outside directory survives workspace deletion with its contents intact.

**Limits of this design.** This is path and filesystem confinement written in Node.js. It is not an OS-level sandbox.

- The Node.js process keeps its full privileges. Confinement holds only for operations that go through the workspace API. Other code in the same process is not restricted by it.
- A check followed by a use is not atomic. Another local process with write access to the temp workspace could swap a path between the check and the operation. The workspace directory is created with default permissions, so on a shared machine another local user may be able to modify it.
- Hard-link detection relies on the link count the filesystem reports and is applied to fixtures at copy time only. A filesystem that does not report link counts would not be detected. The workspace itself is built from copies and no tool creates links.
- Serialization is inside one Node.js process. It does not coordinate with other processes touching the same directory.
- Case and short-name protections rely on the segment character rules and exact-case directory matching, not on filesystem-specific canonicalization.
- Disk usage is bounded by the limits above, not by quotas. CPU time is bounded by the run timeout only.

## Restricted tool execution

Implemented in P2.

- The model can call exactly four tools: `list_files`, `read_file`, `search_files`, and `apply_patch`. The registry is an explicit object. A call to any other tool name is rejected by the AI SDK and never executes.
- There is no shell tool, no network tool, no dependency installation, and no access outside the workspace.
- Tool arguments are validated with strict schemas (unknown keys rejected, string and array sizes capped). Invalid calls are recorded as rejected and never run.
- `search_files` uses literal substring matching, not regular expressions, so a query cannot cause pathological matching.
- `apply_patch` keeps its original single-file interface: one path with exact-match replacements that must each match once, or one new file that must not exist. Within one single-file patch, replacements are applied to an in-memory copy and written once only after every replacement and size/limit check passes, so a missing or ambiguous edit leaves the file unchanged. Separate tool calls are separate operations, not a transaction: an earlier rejected or failed call does not roll back a later allowed call, and a later allowed call can still change the file.
- When an operator-defined write scope is set, the normalized path is checked before any filesystem access. A path outside the scope is rejected with `write_scope_denied`, recorded in tool history as `rejected`, and the run continues. The model receives a fixed error message without a filesystem path. Tool-history summaries persist only allowlisted scalar facts (`path`, `recursive`, `queryLength`, `edits`, `createsFile`), including for rejected operations; contents, patch text and free text are dropped.
- Errors returned to the model use fixed messages without absolute paths. Unexpected internal errors are replaced with a generic message.
- Every run is bounded by a model request budget, a total token budget, a tool execution budget, an output token limit, and a wall-clock timeout. Cooperative cancellation is supported through an `AbortSignal`.
- No tool starts once the run has been cancelled or timed out, or once the token budget is exhausted, even if the model response that requested it was already received. Such calls are recorded as rejected. A tool that is already running is not killed.

## Telemetry redaction

- Sentry is off without a DSN.
- By default, spans carry identifiers, hashes, counts, token usage, latency, model name, and verdicts. They do not carry prompts, completions, memory contents, source code, or credentials.
- Redaction uses `beforeSend`, `beforeSendSpan`, `beforeSendLog`, and `beforeSendMetric` hooks. Attributes use an explicit allowlist of exact keys with value rules, so unknown attributes are dropped. Errors are rebuilt with a failure classification only (no provider messages, causes, or stack traces). Logs carry fixed event codes. A future SDK that renames a required attribute would lose it, which the preservation tests are meant to catch. Re-run them when upgrading `@sentry/node` or `ai`.
- Local file paths and environment values are stripped. A rejected tool call, such as an out-of-scope write, appears only as an error-status tool span and a rebuilt error event whose exception value is `[redacted]`; tool names and call IDs are allowlisted, while paths, arguments, patch text and source code are never sent. The operator-defined write scope recorded in local execution metadata is also never sent to Sentry. Tests exercise this path through the real SDK into an in-memory transport.
- Tests feed canary secrets and content through the real SDK pipeline into an in-memory transport and assert none reach the outgoing items. They cannot show what the real Sentry endpoint stores.

## Prompt injection and untrusted context

- Retrieved memories, tool output, and fixture files are untrusted data.
- Retrieved context is rendered as a JSON document in a separate text part of the user message, with a notice that it is data. It is never placed in the system instructions. JSON escaping means item text cannot end its own item or add structure, so the boundary is unambiguous for any program that parses the document. Tests feed delimiter-like and instruction-like text through assembly and check it stays inside its item.
- This does not prevent prompt injection. A model reads the text and can still be influenced by instructions inside it, whatever the encoding. The real controls are capability limits: the restricted tools above, and no tool can reach secrets or the network.
- Verification never trusts agent self-reports or text within context.
- Injection scenarios may be added to the benchmark. Their results are reported like any other.

## Data retention and local data privacy

- Run data lives in a local SQLite file under `.context-autopsy/` (git-ignored). The database is never sent anywhere. Sentry receives only the redacted telemetry described above.
- The database holds sensitive material by design: memory text, source references, project names, retrieval queries, and the exact context sent to the model. Treat the file like source code. It is stored unencrypted with default file permissions, so anyone who can read your user directory can read it.
- Snapshots keep their own copy of delivered content so a run can be reconstructed after a memory is edited or deleted. Hiding or purging a memory does not remove it from past snapshots. Deleting a snapshot, or the database file, is the only way to remove it. There is no retention policy or purge command for snapshots yet.
- Only synthetic or explicitly authored experiment data should be put in this store during development. The demonstration and tests use synthetic memories only. The P11 case-study memories are deliberately constructed and marked as such in the protocol; the fixture code is a committed, hash-sealed public MIT source copy, never executed. Do not point it at personal memories, private repositories, or Fossel production data.
- Database files and results containing raw content are never committed. Committed benchmark results include metrics and hashes, not raw model outputs unless the fixtures are synthetic and the files are reviewed.

## Failure laboratory safety

- The verifier only parses files. It never runs, imports or evaluates model output. A test feeds it a file with `process.exit` and an infinite loop and checks that it simply returns a verdict.
- Verification specs are validated data. Paths cannot contain `..` and regular expressions are checked when the spec is loaded.
- Scenarios, fixtures and corpora are hash-sealed. Benchmark fixtures and corpora are synthetic; the P11 Fossel fixture is a minimal public MIT source copy with provenance in `benchmarks/fixtures/fossel-hook-input/PROVENANCE.md`, and its experimental memories are constructed. Cross-project retrieval is limited to namespaces that start with `synthetic-` and are explicitly enabled.
- Stored verdicts contain expected and observed descriptions and file and line references. They are local only and are never sent to Sentry. They can mention identifiers from the synthetic fixture.
- The laboratory commands that can contact a model are `pnpm lab:pilot`, a live `pnpm lab:replay` and an explicitly confirmed `pnpm lab:case-study`; each needs an explicit confirmation flag, and all demos and dry runs remain offline. It needs a scenario ID, an explicit confirmation flag, a Sentry DSN and a Gemini key, runs at most 6 model requests, never retries quota errors and has no provider or model fallback. Its arguments are parsed strictly, and `--db <file>` writes an isolated experiment database instead of the shared local database; the database is opened only after every preflight check has passed. The optional repeatable `--write-scope <path>` flag supplies an operator-defined write scope; entries are validated with the workspace path rules before the database or model is touched, and the default remains unrestricted within the workspace. Tests only start it without credentials and check it refuses. The predeclared live experiment was executed once in P9B within its 42-request approval; the plan, commands, trace IDs and sanitized partial results are in [LIVE-VALIDATION.md](LIVE-VALIDATION.md). The offline write-scope remediation regression (`pnpm demo:write-scope`) uses in-memory SQLite, disposable synthetic workspaces and no credentials or network; see [FINAL-QA.md](FINAL-QA.md).
- **P11A Fossel case study (preparation only).** `benchmarks/fixtures/fossel-hook-input` is an isolated, hash-sealed copy of two public MIT-licensed source files at a pinned revision with provenance and one export-only adaptation. It is never executed, and Fossel's working repository, production memory database, hooks and user configuration are never touched. Its `fixture.json` carries the workspace guard's required `"synthetic": true` disposable-fixture marker; the fixture is a committed copy, not a pointer to a live repository. `pnpm lab:case-study` is a dry run by default. A live run requires `--confirm-live`, a new isolated `--db` file (existing files and the shared default database are refused), tracing and the frozen Google model with unchanged budgets. An opt-in `RequestPacer` enforces at most 8 requests per 60 seconds at the model-request boundary across the source run and all replays; it is off by default and never changes previous scenarios' budgets or timeouts. The pacing wait and model call time are stored only in local execution/investigation metadata (migration 8) and are never Sentry attributes. A separate experimental-only P11C feasibility pilot (`p11-feasibility-v1`) permits at most 12 requests for one baseline run through an explicit `experimentalProtocolBudget` accepted only for that exact protocol; `effectiveBudgets` and the historical six-request ceiling are unchanged, environment caps cannot lower the protocol budgets, and the pilot uses its own isolated database. See [FOSSEL-FEASIBILITY-PILOT.md](FOSSEL-FEASIBILITY-PILOT.md). The case-study verifier rules were hardened before any live observation (revision `p11-hardened-1`, fingerprint recorded in the config) so ambiguous or unreachable guards and always-null/malformed-accepting parsers cannot pass; P11B requires fresh approval. P11A and the preflight made no live request, sent no Sentry event and enabled no billing; see [FOSSEL-CASE-STUDY.md](FOSSEL-CASE-STUDY.md).

## Replay safety

- Replays use disposable copies of synthetic fixtures. Replaying against real user data is not supported.
- Interventions apply to a copy of the recorded snapshot, never to the source memory store or to the source run's records. A database trigger forbids using the source run as a replay run, and finished investigations, runs, reports and conditions are immutable and never deleted.
- A replay starts from a stored snapshot whose hashes are verified, so tampered evidence is rejected before any run. Nothing current is read: the live memory store plays no part.
- Each replay is independent: a new run, a new conversation, a fresh workspace and a fresh model object.
- Replay costs are bounded twice: a per-run request ceiling (the source run's budget, never above six) and an investigation-wide ceiling. A quota, rate-limit or authentication failure stops a live investigation. Nothing is retried and no other provider or model is tried.
- Correction and added text is supplied by the operator and validated like any context item. The hidden ground truth is never used to rank candidates or as correction content. Condition specs and manifests store IDs and content hashes, not text. The sanitized export carries no memory, correction, prompt, patch or path text.
- `pnpm lab:replay` is a dry run by default. It reads a consistent snapshot of the database (SQLite `VACUUM INTO` on a read-only connection, into a temporary file that is removed afterwards), loads no `.env`, initializes no Sentry and creates no model. A live run needs `--confirm-live`, an explicit request ceiling, valid configuration and a comparable live source, and every check runs before any request.
- The operator-defined write scope used by a run is recorded durably in local execution metadata (`lab_executions.write_scope_json`, migration 7; `NULL`/absent for the default unrestricted behavior, including historical rows). Historical databases opened read-only without that column remain readable. `pnpm lab:replay` explicitly refuses a scoped source with a clear `incompatible` reason, in both dry runs and live requests; it is never silently replayed as unrestricted and is not labelled comparable. Replaying with a write scope is not implemented. The scope metadata is local only and is never sent to Sentry.
- `pnpm demo:autopsy` reads no `.env`, ignores credentials in the environment, never initializes Sentry and writes only to its own `-demo.db` file. It refuses any other database name, including the default context database.
- **Recovery.** An investigation has an owner and a lease. Only the owner writes, and every write renews the lease. Recovery marks only investigations whose lease has expired, so a second process cannot abandon work another process is doing. Recovery writes records only and never makes a request.
- Local databases may hold synthetic memory text and snapshots. They are git-ignored, never exported unsanitized and never sent to Sentry.

## Context guard safety

- A guard makes no model call, reads no network and no environment, and has no tool. It sees the delivered text, item metadata and stored replay results.
- Another namespace and content that does not match its hash are hard boundaries. They are excluded in every mode that runs rules, and an override that names such an item is recorded as rejected and ignored. The enhanced guard builds on the same rules, so no evidence can lift them.
- A guard can only remove or reorder items that were already selected. It cannot add context, cannot raise a budget and cannot widen retrieval.
- A guard that fails, returns an invalid decision or skips an item stops the run before any model request. The run does not continue unguarded.
- A guard never edits, supersedes or deletes a memory. Remediation is advice, anything that would change a memory is marked as needing a person's approval, and no correction text is invented.
- Stored replay results are re-checked before use: the report must be rebuildable from its rows. Tampered, incomplete, non-comparable, diagnostic, mixed, other-project, other-task or changed-revision evidence is set aside and the reason recorded.
- Simulated evidence never influences a live run.
- Guard records hold IDs, reason codes, counts and short explanations, never memory or correction text. Storage rejects a record that carries content. Guard records are immutable and never deleted.
- Sentry receives counts, percentages and fixed labels only. See [docs/SENTRY.md](SENTRY.md).
- `pnpm demo:guards` reads no `.env`, ignores credentials in the environment, never initializes Sentry and writes only to its own `-demo.db` file.

## Benchmark privacy and isolation (P7A)

The offline benchmark starts the real Sentry SDK with an in-memory transport and a placeholder DSN that is never contacted. It reads no `.env` file and removes provider and Sentry variables from its environment. After every 50 executions it flushes and scans the captured envelopes for scenario text, task text and temporary paths, and the results record how many were checked and how many leaked (the limit is zero). Results contain item IDs, hashes, counts and verdicts, never memory text, prompts or paths. Results go to a new directory that is not tracked. The benchmark never opens `.context-autopsy/context.db`. A test spies on `fetch` and requires zero calls. The benchmark makes no model call.

## Investigation dashboard (P8)

- The dashboard is read-only. It never runs a model, a migration, a replay or an investigation, and it never writes to a database.
- Demo mode serves only the committed, schema-checked dataset. That dataset is generated in memory, scanned by `datasetProblems` (no private paths, DSNs, credentials or connection strings, no raw rows, prompts or payloads) and contains only synthetic scenario text. Demo mode needs no database, no `.env` and no credentials, and it ignores `CONTEXT_AUTOPSY_DB` even when that variable is present in the server environment; a Playwright test sets a decoy path and confirms it is never opened or created.
- Local mode is chosen only by `CONTEXT_AUTOPSY_MODE=local` on the server, with the path in `CONTEXT_AUTOPSY_DB`. Neither comes from a request: tests add `db`, `CONTEXT_AUTOPSY_DB` and `mode` query parameters and the server ignores them. The local source module (the only code that touches `node:sqlite`) is loaded only in that mode.
- Local mode opens the database with `Db.openReadOnly` at migration 5 or newer. It never creates, migrates or writes the file. When the database has no journal or WAL file it is opened as immutable, so SQLite creates no side files. Playwright tests hash the fixture database before and after a browser session and require it to be byte-identical, with no journal or WAL file created. Excerpt text is clipped to a bounded length and secret-shaped values (DSN-like URLs, API-key-shaped tokens, local paths) are replaced with `[removed]`; local excerpt text is never labelled approved. If the database is missing, older, newer or unreadable, the page names the problem without showing a stack, a path or a row.
- An investigation ID is matched against `inv_<uuid>` before any lookup. Nothing from a URL becomes a file path or a query.
- Sentry: a trace link is built only for a live trace, from an https template supplied by the operator in `CONTEXT_AUTOPSY_SENTRY_TRACE_URL` that contains `{traceId}`, and only for a valid 32-character hex trace ID. The trace ID shown in Technical details and the ID in the link are the same investigation trace. Simulated and mixed evidence never gets a link, even when a trace ID and a template exist. No Sentry SDK, DSN or token is read by the dashboard, and it imports no telemetry package.
- The pages send only bounded view-model text to the browser (no database rows, no file paths, no environment values). A 404 page is shown for unknown or malformed IDs. Rendered pages are checked in Playwright tests for private paths, credentials and environment variable names. A Playwright test also scans the built client bundles in `.next/static` for dataset content, database file names, environment variable names, `node:sqlite`, credential shapes and private paths, and checks that the shipped demonstration dataset contains none of them.
- A public demonstration deployment sets `CONTEXT_AUTOPSY_PUBLIC_DEMO=1`. That flag always selects the bundled committed dataset and ignores `CONTEXT_AUTOPSY_MODE`, `CONTEXT_AUTOPSY_DB` and `CONTEXT_AUTOPSY_DEMO_DATASET`, so a misconfigured hosting environment cannot expose a server database. A Playwright server sets all three conflicting variables at once and confirms the committed dataset is served and the decoy database is never created. The committed dataset is statically imported into the server build; a runtime file is not needed.
- The local developer scripts (`dev`, `start`) bind `127.0.0.1`; `start:public` binds `0.0.0.0` only for the read-only public demo. There is no authentication; do not add local-mode variables to a public deployment. The recommended configuration and smoke checks are in [DEPLOYMENT.md](DEPLOYMENT.md).
- The published public demo is a server-free static export of the committed dataset (`pnpm build:web:static`, GitHub Pages at `/context-autopsy/`). The static build sets `NEXT_STATIC_EXPORT=1` and forces public-demo mode, removes local-mode, dataset-override, Sentry and provider variables from its environment, and is built once from the committed SIMULATED dataset; there is no runtime server, database or local mode on the static site. The build script asserts the expected pages and internal payload files, and the output is checked for local/database strings.
- The dashboard data layer (`src/lib/data`) imports `server-only` and reads through allowed public workspace exports only; `tests/package-boundaries.test.ts` enforces both, and client components cannot import it.
- `pnpm fixture:web` writes two synthetic fixture databases under the git-ignored `apps/web/.e2e-data/` for the local-mode tests. They are built from sealed scenarios with a scripted stand-in model and in-memory telemetry (nothing is sent), never from a real model or the user's database, and they are not part of the build output or a deployment. The fixture script refuses any target outside that directory or inside `.context-autopsy/`.

## Reporting vulnerabilities

Open a private security advisory on the GitHub repository. Do not post secrets or exploit details in public issues.
