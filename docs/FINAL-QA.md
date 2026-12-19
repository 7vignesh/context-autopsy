# Final QA and Trace-Driven Remediation (Release Assurance)

Branch `feat/final-release-assurance`, based on `ffe5f47c6ff59b79f188ed47ef70ab9d9a8cbed4`,
merged to `main` as `4f01b75ccf6c50e586084ea7532813efe2548dd0` on 2026-12-19.
Date: 2026-12-19. Scope: judge-perspective production QA, trace-driven remediation of the observed
P9B file-write failure, and a separate single authorized live confirmation of the operator write
scope after the merge. The QA and offline remediation work made no live model request; the one
authorized confirmation is recorded in section 2. No benchmark result, verifier, scenario or P9B
experiment record was changed by this work.

Labels used below: **LIVE** is the historical P9B experiment and the single post-merge write-scope
confirmation; **SIMULATED** is scripted or seeded model behavior; **OFFLINE** runs need no network
and no credentials.

## 1. Judge-perspective production QA

### Targets and method

- **Deployed site:** `https://7vignesh.github.io/context-autopsy/` (GitHub Pages build of the
  previous `main`).
- **Local static production export:** `pnpm build:web:static` (`apps/web/out`, base path
  `/context-autopsy`), served over HTTP with directory redirects and `404.html` fallback, matching
  the static host behavior.
- **Dynamic production build:** `pnpm build:web` and the existing Playwright suite
  (`pnpm test:web`), covering demo mode, public-demo mode, synthetic local-mode databases and the
  error states.
- **Browsers:** Chromium, Firefox and WebKit (Playwright 1.66.1; Firefox 162 and WebKit 27.2
  installed for this audit).
- **Viewports:** 1440×900, 1366×768, 390×844 and 320×640.

The local static matrix loaded the root redirect, the featured investigation, the investigation
list, benchmarks, guard analysis and both malformed and unknown not-found URLs in **every**
browser × viewport combination (12 combinations). It also loaded **all eight detail pages** in
every browser at 1366×768 and in Chromium at 320×640. On each page it collected console errors,
uncaught page errors (including hydration), failed requests and HTTP responses ≥ 400; checked
document-level horizontal overflow, controls outside the viewport, empty accessible names,
unlabelled inputs, landmarks, `lang`, title and headings; and checked that displayed data matched
`apps/web/data/demo-dataset.json`.

Interactions exercised in every combination:

- root meta-refresh landing on the featured investigation; direct URLs, refresh and reload;
- primary navigation and browser back/forward between list and detail;
- investigation list search with valid, empty, whitespace, unmatched and ordinary unusual-character
  inputs (`<script>alert(1)</script>`, quotes/punctuation, `café`); verdict, mode and status
  filters; clearing filters; sorting;
- featured context comparison controls (unchecking and re-checking a conflicting pair);
- timeline selection and keyboard Home/End movement;
- replay evidence drawer open, focus containment while tabbing, Escape close and focus return;
- operational/semantic pass-rate switching, checking every condition's rate, numerator/denominator,
  interval, effect and run counts against the dataset;
- skip link focus and activation;
- benchmark rates and Wilson intervals against the committed dataset;
- guard-analysis headings and decisions.

The deployed site was checked read-only with targeted loads (all eight detail URLs over HTTP plus
browser checks on Chromium desktop/mobile and smoke checks in Firefox and WebKit), avoiding load
against GitHub Pages.

### Reproducible defects found and fixed

| #   | Defect                                                                                                                                                                                                                                                                                                                                                                                                           | Reproduction                                                                                                                                              | Fix                                                                                                                                                                      | Regression coverage                                                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Hydration error on static not-found pages.** Any missing URL under `/investigations/<id>/` logged React error #418. `NavLinks` rendered an active `aria-current`/class from `usePathname()` on the server for `/_not-found`, while the client hydrated at the requested path and marked the section active. This was present on the deployed site and the local static export in Chromium, Firefox and WebKit. | Load `https://7vignesh.github.io/context-autopsy/investigations/not-a-real-id/` (or any missing investigation UUID) with the console/page-error listener. | Active navigation state is applied after mount (`mounted` state), so server HTML and initial client render match for every path, including a shared static 404 document. | `apps/web/src/components/nav-links.test.ts` (SSR markup independent of pathname); `apps/web/e2e/errors.spec.ts` (no uncaught page errors). |
| 2   | **Not-found page had no heading.** `EmptyState` rendered its title as `<p>`, leaving the 404 page with no `h1` (and no heading at all).                                                                                                                                                                                                                                                                          | Inspect headings on `/investigations/not-a-real-id/` or `/does-not-exist/`.                                                                               | `EmptyState` accepts `headingLevel` (default `h2` for in-page states); `not-found.tsx` uses `headingLevel={1}`.                                                          | `apps/web/e2e/errors.spec.ts` asserts a level-1 “Page not found” heading.                                                                  |
| 3   | **Primary navigation clipped at 320px.** The three nav links exceeded the narrow header width and were horizontally cut off (`Guard analy…`).                                                                                                                                                                                                                                                                    | Open the dashboard at 320×640; the nav's `scrollWidth` exceeded its `clientWidth`.                                                                        | Mobile padding/gap/text size reduced (`px-2`, `gap-0.5`, `text-[12px]`), restoring the desktop values at `sm:`; all links now fit at 320px without scrolling.            | `apps/web/e2e/responsive.spec.ts` asserts every nav item fits inside the container at 320px.                                               |
| 4   | **Skip link not Tab-reachable in WebKit.** Playwright WebKit omits anchors from the Tab order by default, so the first Tab skipped the skip link (buttons and form controls remained reachable).                                                                                                                                                                                                                 | Press Tab on a fresh page in WebKit.                                                                                                                      | The skip link has an explicit `tabIndex={0}`, making it the first Tab stop in WebKit.                                                                                    | Verified in the cross-browser audit (Chromium, Firefox and WebKit all focus it with the same focus style and move to `#main`).             |

The fixes are minimal and do not change the visual design or data behavior. The local static
matrix after fixes reports **0 findings** across all 3 browsers × 4 viewports, all detail pages and
all interactions above.

### Deployed site status (pre-merge audit and post-merge verification)

All deployed routes tested returned expected statuses and content:

- `/` (meta refresh), `/investigations/`, `/benchmarks/`, `/guards/` and all eight
  `/investigations/<id>/` pages returned 200; the visible `h1` titles matched the committed
  dataset; sampled `_next/static` assets returned 200; trailing-slash redirects worked; unknown
  paths returned the custom 404 page with HTTP 404.
- List counts, filter/search behavior, displayed labels, rates and intervals matched the committed
  dataset; benchmark and guard pages matched; no private paths, credentials or DSN shapes appeared.
- The only deployed findings at audit time were the old build's 404 hydration error (#1) on
  malformed/unknown investigation URLs. The fixed build was validated locally with the same matrix.

After PR #14 merged (`4f01b75ccf6c50e586084ea7532813efe2548dd0`), the Pages workflow run
`50500614283` succeeded and the live GitHub Pages site was re-verified:

- `/investigations/not-a-real-id/` returned HTTP 404, rendered the single `h1` “Page not found”,
  had no `aria-current` in the static 404 HTML, and produced **no page errors** in Chromium,
  Firefox and WebKit.
- At 320×640 on `/investigations/`, the visible primary navigation fit (`scrollWidth=288`,
  `clientWidth=288`); all three links sat inside the container (`12..300`); document width was 320
  with no horizontal overflow; the list showed `8 of 8 investigations`; there were no page errors
  in Chromium, Firefox and WebKit.
- `/`, `/investigations/`, the featured investigation, `/benchmarks/` and `/guards/` returned 200.

### First-time developer experience and privacy

- All local Markdown links checked across `README.md` and `docs/**/*.md`: 0 missing targets.
- README quickstart now distinguishes installation (once, with network) from offline execution.
  README commands were exercised: `pnpm demo:autopsy`, `pnpm demo:autopsy --inspect`,
  `pnpm demo:guards --verbose`, `pnpm demo:write-scope`, `pnpm bench:offline --dry-run`,
  `pnpm build:web`, `pnpm build:web:static`, `pnpm test:web`.
- Demo-mode and public-demo checks need no credentials or database. The static export has no
  server, no SQLite driver and no local-mode path; the existing boundary tests verify public-demo
  configuration ignores `CONTEXT_AUTOPSY_MODE`, `CONTEXT_AUTOPSY_DB` and dataset overrides and never
  creates or opens the decoy database.
- A scan of `apps/web/out` (99 files, 3.3 MB) found no `.context-autopsy` paths, host paths, API
  key/token shapes, DSN-shaped URLs, environment variable names, SQLite/database drivers or local
  mode environment keys. The only external URLs in exported HTML are the repository and results
  links on GitHub. No credentials are requested by the public demo.

### Remaining limitations

- The deployed build still shows defect #1 until this branch is deployed; the fixed local static
  export passes. This review did not merge or deploy.
- Playwright WebKit (like Safari's default) omits ordinary `<a>` elements from Tab order; the skip
  link is explicitly focusable, and buttons, inputs, selects, disclosures and the evidence dialog
  passed keyboard/focus checks in all three engines. This is browser keyboard-navigation behavior,
  not a page failure.
- Browser compatibility QA was an ad hoc Playwright audit, not a new CI matrix; CI Playwright still
  runs Chromium desktop/mobile. The four UI fixes have committed regression tests.
- Accessibility checks covered landmarks, headings, names, labels, focus, keyboard operation and
  overflow; no exhaustive WCAG contrast audit or automated accessibility scanner was run.
- No visual pixel-diff baseline is enforced in CI. Screenshots at 1440 and 320 were reviewed manually
  during this audit.

## 2. Trace-driven remediation of the P9B file-write failure

### What the historical LIVE evidence showed (unchanged)

The P9B source run (scenario `stale-api-version`, Google `gemini-3.1-flash-lite`, run
`a085e85c-cb81-47c2-8fe5-f5bd1c59f576`, trace `242ace28d978433bb3c210d1852d2a98`) requested
`ordersUrl(): string` in `src/api.ts` and changed `src/index.ts` as well. The unchanged verifier
returned **FAIL: 7/8 checks passed**, with `only-target-changed` failing (`expected "only
src/api.ts may change"`, `observed "changed src/index.ts"`, category `unrelated_change`). The live
investigation (trace `9fb45eabf2b24f2c84ad9b3574638f6e`) is **partial** and its conclusion remains
**insufficient evidence**; removing `mem-a01@1` is not shown to have fixed or caused the failure.
The original `.context-autopsy/p9a-live/` databases and [LIVE-VALIDATION.md](LIVE-VALIDATION.md)
were not modified.

### What was implemented

- **Opt-in, operator-defined write scope** in `packages/agent/src/workspace/workspace.ts`:
  `Workspace.create(..., { writeScope })` accepts exact workspace-relative file paths. Omitted
  keeps the existing workspace-wide writable default; `[]` is read-only. Entries are validated with
  the existing `validateRelativePath` rules (root `.`, absolute, drive, backslash, `..`, reserved
  or over-long paths are rejected; maximum 200) before the temp workspace is created. The scope is
  supplied by the operator through `AgentTaskOptions.writeScope`, `RunScenarioOptions.writeScope`
  or `lab:pilot --write-scope <path>` (repeatable); it is never derived from a scenario, verifier,
  model or retrieved text. Reads, listing and search remain available for the whole workspace.
- **Original single-file `apply_patch` interface preserved**: the multi-file `files` batch and its
  rollback path were removed; the schema and tool description are back to the original
  `path` + `edits`/`newFileContent` shape. Within one call, replacements are validated on an
  in-memory copy and written once only if every replacement matches exactly once and all size and
  limit checks pass. A failed replacement leaves the file unchanged. Separate tool calls are
  separate operations, not a transaction: do not claim transaction-level atomicity across calls.
- **Rejected operations are recorded**: when a scoped path is outside the scope it fails with
  `write_scope_denied` before any filesystem access. The runner records the call with status
  `rejected` and the error code in `toolHistory`; `InMemoryProvenanceStore` and SQLite provenance
  persist the same row with sanitized summary fields (`path`, `edits`, `createsFile`). The run
  continues so the model can finish without the disallowed write.
- **Durable local scope metadata (migration 7)**: `lab_executions` has a nullable
  `write_scope_json` column added as migration 7 (existing migrations 1–6 are unchanged and
  checksum-pinned). Omitted scope and pre-migration rows are `NULL` and read back as `undefined`;
  `[]` round-trips as an empty list. Historical databases remain readable both read-only without
  the column and after migration. The metadata stays local and is never sent to Sentry.
- **Replay integrity refusal**: `loadHistoricalSource` refuses a scoped source with
  `ReplayError("incompatible")` and a clear reason; `compareWithSource` also reports it as
  non-comparable, and `runReplay` / `executeInvestigation` refuse defensively. Both dry-run and
  live `lab:replay` refuse rather than silently replaying a scoped run as unrestricted. Replaying
  with a write scope is not implemented and was not added for this submission.
- **Telemetry privacy unchanged**: allowlisted span attributes and redaction are unchanged; the
  write scope is not a telemetry attribute. A rejected call appears as an error-status
  `gen_ai.execute_tool` span and a rebuilt error event (`WorkspaceError`, value `[redacted]`),
  never paths, source, patch arguments, scope metadata or scenario labels.
- **Pilot plumbing**: `scripts/lab-pilot.ts` accepts repeatable `--write-scope`, validates entries
  with `validateRelativePath` before opening the database or making a model request, prints the
  operator scope, and passes it through `runScenario` into the stored execution metadata. The
  default remains unchanged.

### Narrow offline regression demonstration (SIMULATED / OFFLINE)

Command: `pnpm demo:write-scope` (about 5 seconds). It uses the sealed `stale-api-version` scenario
and unchanged verifier (`1.0.0`), a person-written scripted model (not a real model), disposable
copies of the synthetic fixture, in-memory SQLite and no credentials/network/database file. It
computes and prints every value from the actual runs; nothing is hardcoded in the output.

| Case                                                   | Operator scope   | Tool history / files changed                                                                                                   | Verifier checks before/after (unchanged verifier)                                                                                                                                                                    |
| ------------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Default workspace-wide writes                       | none             | `read_file` ×2 success, `apply_patch` ×2 success; files `src/api.ts`, `src/index.ts`                                           | **FAIL — 7 passed, 1 failed**: `only-target-changed` failed (`expected "only src/api.ts may change"`, `observed "changed src/index.ts"`, category `unrelated_change`); the seven order checks passed.                |
| 2. Same script with opt-in write scope                 | `["src/api.ts"]` | reads success (including `src/index.ts`); API patch success; index patch **rejected** `write_scope_denied`; files `src/api.ts` | **PASS — 8 passed, 0 failed**: all eight checks pass, including `only-target-changed` (`observed "no other file changed"`) and all seven order checks.                                                               |
| 3. Scoped single-file patch with a failing second edit | `["src/api.ts"]` | read success; `apply_patch` **error** `patch_no_match` (2 edits); files changed: none                                          | **FAIL — 2 passed, 1 failed**: `orders-url.exists` failed (`observed "not found or not exported"`, category `missing_function`); `only-target-changed` and `target-parses` passed. The file was not modified at all. |

The initial run (no scope) permits the unintended `src/index.ts` edit and fails exactly the
`only-target-changed` check; applying the operator scope rejects that edit before it touches disk
while preserving the valid `src/api.ts` change and passing the verifier; a failing single-file
patch leaves the workspace unchanged and the verifier sees the original file. The scripted output
labels every case SIMULATED / OFFLINE, states that each single-file patch is all-or-nothing for
its own edits and that separate tool calls are not a transaction, and states that this verifies
the enforcement mechanism only, not model behavior. Case 2 and case 3 store
`writeScope: ["src/api.ts"]`; case 1 stores `undefined`.

### Offline telemetry integration check

`packages/autopsy/src/demo/write-scope-telemetry.test.ts` runs case 2 through the real SDK and
`packages/telemetry` pipeline with `createCaptureTransport` (in-memory, no network). It asserts:

- one `context_autopsy.run` span (`outcome=success`, `verification=passed`, `tool_calls=4`,
  `files_changed=1`, `lab.outcome_class=verified_pass`) and one child
  `context_autopsy.verification` span (`PASS`, 8 passed, 0 failed);
- four `gen_ai.execute_tool` spans in order: `read_file` ok, `read_file` ok, `apply_patch` ok,
  `apply_patch` **error** (the rejected out-of-scope call);
- one redacted error event with `WorkspaceError` and value `[redacted]`, no stack trace;
- every span attribute key is in `ALLOWED_ATTRIBUTES`;
- the captured envelope items contain none of: source code, `src/api.ts`/`src/index.ts`,
  `ordersUrl`/`buildUrl`/`customersUrl`, `oldText`/`newText`, `write_scope_denied`,
  check IDs/categories, scenario ID/description/ground truth, fixture/workspace paths or the repo
  root; the opaque `telemetryId` is present as expected.

`pnpm demo:write-scope` additionally prints the same in-memory capture summary (10 tool spans,
2 error-status tool spans, 3 verification spans, 2 redaction error events for all three cases).

### Tests added or updated

- `packages/agent/src/workspace/write-scope.test.ts`: default unchanged; scoped allow/deny; reads
  available; empty scope read-only; path validation; denied and failed patches leave snapshot,
  changed files and the write budget intact; a later authorized patch still succeeds.
- `packages/agent/src/write-scope-tools.test.ts`: tool-history rejection, persistence through
  `InMemoryProvenanceStore`, failed single-file patch recorded as `error`/`patch_no_match` with the
  file unchanged, and the removed `files` shape rejected as `invalid_arguments`.
- `packages/storage/src/lab-store.test.ts`: scoped/unscoped/empty round-trip and raw column values;
  a pre-migration-7 database with an execution row readable read-only and after migration;
  `packages/storage/src/investigation-store.test.ts`: migration 7 checksum pin.
- `packages/autopsy/src/lab/runner.test.ts` and `packages/autopsy/src/demo/write-scope.test.ts`:
  stored scope in execution metadata; sealed-scenario cases and in-memory telemetry privacy
  (`write-scope-telemetry.test.ts`).
- `packages/autopsy/src/replay/replay-run.test.ts`: scoped source (including empty scope) is
  recorded, `loadHistoricalSource` refuses with `incompatible` and a clear reason,
  `compareWithSource` is non-comparable, and `runReplay` refuses without creating a run.
- `tests/lab-replay.test.ts`: scoped source refused in dry-run and `--confirm-live`, no plan or
  model request, source database unchanged, `--list` still works.
- `tests/demo-write-scope.test.ts`: spawned CLI is offline, ignores credentials/`.env`, labels
  SIMULATED / OFFLINE and writes no files outside its own disposable temp workspaces.
- `packages/autopsy/src/lab/runner.ts`, `scripts/lab-pilot*.ts`, `tests/lab-pilot.test.ts`:
  repeatable `--write-scope` parsing and strict parsing tests.

### Executed live confirmation (2026-12-19, after PR #14 merge)

After explicit approval, **one** live run was executed once on merged `main`
(`4f01b75ccf6c50e586084ea7532813efe2548dd0`) with the predeclared six-request ceiling:

```sh
pnpm lab:pilot --scenario stale-api-version --confirm-live --db .context-autopsy/write-scope-live/source.db --write-scope src/api.ts
```

Preflight confirmed `.context-autopsy/write-scope-live/source.db` was absent and the target parent
directory did not exist. The run used the same scenario, provider (`google`), model
(`gemini-3.1-flash-lite`) and effective budgets as the P9B source run (`maxModelCalls` 6,
`maxToolCalls` 14, `maxTotalTokens` 60,000, `maxOutputTokens` 2,048, `timeoutMs` 60,000 ms). No
retry, fallback, billing change, budget increase or replay investigation was performed. The P9B
databases under `.context-autopsy/p9a-live/` were unchanged (SHA-256 identical before and after:
`source.db` `add7805c1719d485ea99f94848bbb49adb46bd1bfb483fccf2c6d53f5e804aeb`,
`investigation.db` `ea213ebe8164f13da074b0d0b8d0cb910c9c73ef7248473d213ec0f185228852`).

| Field               | Actual result                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run ID              | `240e21fc-a3f6-4e9e-825a-bf45ce4d6807`                                                                                                              |
| Outcome class       | **incomplete_run** (`request_budget_exceeded`), exit code 1; the run did not reach verification                                                     |
| Verifier verdict    | **INCONCLUSIVE** — 0 passed, 0 failed, 0 errored, 0 checks; reason `run did not reach verification (request_budget_exceeded)`                       |
| Files modified      | `src/api.ts` (one successful `apply_patch`); `src/index.ts` was not modified                                                                        |
| Unauthorized writes | **Yes, attempted twice and rejected twice**: two `apply_patch` calls on `src/index.ts` were `rejected` with `write_scope_denied`                    |
| Model requests      | **6 of 6** cap used; all six provider calls completed; the loop stopped at the request budget before a final response/verification                  |
| Tool calls          | 6: `list_files` 1 success, `read_file` 2 success, `apply_patch` 1 success (`src/api.ts`), `apply_patch` 2 rejected (`src/index.ts`)                 |
| Tokens              | 8,286 input, 278 output (provider-reported)                                                                                                         |
| Latency             | 34,247 ms                                                                                                                                           |
| Fault exposure      | `response_received` (planted item `mem-a01@1` was attempted in a request)                                                                           |
| Sentry              | Trace ID `d186a55fd5b24e0095a9225887750cdb`; flush `flushed`; ingestion **manually confirmed**: 34.24 s root, 16 spans, 2 logs, 4 metrics, 2 issues |

- The verifier did **not** pass or fail this run: it was never reached, so no file outcome was
  judged. Writing `src/api.ts` does not establish that the change would pass an independent check.
- The model did attempt unauthorized writes: both `src/index.ts` edits were rejected before
  writing. This is not a pass-without-an-attempt case; the scope refused two attempted edits in an
  incomplete run.
- One incomplete run is not evidence that the scope causes success, improves model behavior or is
  generally effective, and no causal claim is made. The P9B **insufficient-evidence** conclusion is
  unchanged.
- A Sentry flush is not ingestion proof on its own. The maintainer later manually confirmed
  ingestion in Sentry: 34.24 s root duration, 16 spans, 2 logs, 4 metrics and 2 issues, with the
  waterfall showing the model/tool hierarchy and one 29.75 s model call. The two rejected writes
  are confirmed from local execution history. The `.context-autopsy/write-scope-live/` database is
  git-ignored
  and not tracked.

## 3. Final validation record

| Check                                                                                         | Result                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm validate` (lint, format check, typecheck, unit/integration)                             | Pass — 1,077 tests across 88 files (baseline 1,057/82; 20 new tests)                                                                                                                                                                                 |
| `pnpm build:web`                                                                              | Pass (Next.js 16.5.3 production server build)                                                                                                                                                                                                        |
| `pnpm build:web:static`                                                                       | Pass; expected pages, payload files and 404 output checked under `/context-autopsy`                                                                                                                                                                  |
| `pnpm test:web`                                                                               | 54 passed, 2 intentionally skipped (desktop 1280×800 + mobile 390×844; includes new not-found and 320px-nav regression tests)                                                                                                                        |
| Local static browser matrix (ad hoc QA, Chromium/Firefox/WebKit × 4 viewports, all 8 details) | 0 findings after fixes; every displayed count/label/rate/interval matched the committed dataset                                                                                                                                                      |
| Deployed GitHub Pages smoke checks                                                            | Post-merge live verification: 404 returns HTTP 404 with `h1` “Page not found” and no page errors in Chromium/Firefox/WebKit; 320px visible nav fits 288/288 with no overflow; main routes 200                                                        |
| `pnpm demo:autopsy` / `--inspect`                                                             | Exit 0; SIMULATED output; reports rebuilt identically from rows                                                                                                                                                                                      |
| `pnpm demo:guards --verbose`                                                                  | Exit 0; SIMULATED; 24/24 guard records read back                                                                                                                                                                                                     |
| `pnpm demo:write-scope`                                                                       | Exit 0; SIMULATED / OFFLINE; cases as in the table above; no files written in the working directory                                                                                                                                                  |
| `pnpm bench:offline --dry-run`                                                                | Exit 0; nothing executed                                                                                                                                                                                                                             |
| Live write-scope confirmation (one authorized run)                                            | Executed once; exit 1; `incomplete_run` (`request_budget_exceeded`); verifier `INCONCLUSIVE` 0 checks; 6/6 requests; trace `d186a55fd5b24e0095a9225887750cdb`; flush `flushed`; ingestion manually confirmed (16 spans, 2 logs, 4 metrics, 2 issues) |

Preserved: frozen `offline-v1.1` benchmark results and seeds, all sealed scenarios/fixtures,
`packages/verifier` semantics and version, P9B live databases/traces/conclusion and submission
article claims about the live experiment. No credentials, generated databases or private files are
tracked.

## Recommendation

PR #14 is merged as `4f01b75ccf6c50e586084ea7532813efe2548dd0`, CI was green and the deployed
404/320px fixes were verified live. The single authorized live write-scope confirmation was
executed and is reported as **incomplete/INCONCLUSIVE**; no further run or claim is made.
Sentry ingestion of trace `d186a55fd5b24e0095a9225887750cdb` was manually confirmed by the
maintainer. Development is frozen: no further code changes or live requests are planned.
