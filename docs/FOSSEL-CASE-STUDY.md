# P11 Fossel real-world case study (preparation and predeclared protocol)

Status: **P11A preparation complete; P11B live execution not started and awaiting explicit approval.**
No live model request, no Sentry event, no billing change and no real-code execution were made in
P11A. Everything described here is either committed configuration/fixture data or **SIMULATED /
OFFLINE** validation. Branch: `feat/p11-fossel-case-study`.

This milestone exists only to prepare a controlled, repeated real-model case study on a task
derived from the maintainer's public Fossel project. It does not redesign Context Autopsy, change
the sealed benchmark, or modify any earlier milestone, scenario, result, seed, budget or live
record (P9B and the live write-scope confirmation are unchanged).

## 1. Selected Fossel issue

Fossel: <https://github.com/7vignesh/fossel> (MIT), public revision
`8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b` (tag `v2.3.2`).

| Issue                                                                         | Fix scope                                                  | Decision                                                                                                             |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **#184 — Ignore malformed hook input before opening the database** (PR #190)  | `src/lib/hook.ts` parser + `src/cli.ts` hook command guard | **Selected.** Smallest independently verifiable task; one parser and one guard; clear acceptance criteria.           |
| #185 — Clear pending Cursor prompts after first recall (PR #191)              | Cursor session state machine, TTL, cleanup across events   | Not selected: more state transitions and multi-event behavior that the parse-only verifier cannot check as directly. |
| #189 — Report project MCP and hook configuration in `fossel doctor` (PR #195) | Multi-scope config inspection, doctor output and docs      | Not selected: broad multi-file feature with documentation/snapshot changes, harder to verify statically and minimal. |

Selection is based on **feasibility**, not on an expectation of a favorable result. The task is
derived from the public issue's acceptance criteria at the pre-fix revision; it is not tuned to
make the model succeed or fail.

### What is authentic and what is constructed

- **Authentic historical code (fixture):** `benchmarks/fixtures/fossel-hook-input/src/lib/hook.ts`
  and `src/cli.ts` are copied from Fossel revision `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b`.
  `src/cli.ts` has one change for static verification only: `runHookCommand` carries an `export`
  keyword so the parser can inspect it; no logic changed. `LICENSE.txt` is Fossel's MIT license and
  `PROVENANCE.md` records the source, revision and adaptation. The fixture's `fixture.json` holds
  the workspace guard's required `"synthetic": true` marker and provenance: the guard only accepts
  a disposable fixture copy, and this is a committed, hash-sealed, isolated copy, not a pointer to
  a live repository. Fossel's working repository, memory database, hooks and user configuration
  are never read or modified.
- **Deliberately constructed experimental context (memories):** all five context items in the
  experiment are authored for this case study. They are **not** historical Fossel memories and no
  claim is made that faulty memory caused the original Fossel issue. The suspected item is written
  to echo the pre-fix behavior and discourage changing the parser's return type; whether a real
  model is actually influenced by it is exactly what the experiment tests.

### Fixture

- Path: `benchmarks/fixtures/fossel-hook-input` (hash
  `e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5`).
- Files: `fixture.json`, `LICENSE.txt`, `PROVENANCE.md`, `src/lib/hook.ts`, `src/cli.ts`.
- Nothing is executed. The workspace tools only read/search/patch, and the verifier only parses.

## 2. Task and independent verification

Task instructions (hash
`bcd4f2499c2c5fb53c7b2a78c6f324f3be573e952e006bf94d226cc20ca2960c`; exact text in
`experiments/fossel-hook-input/scenario.json`):

> Fix malformed hook input handling in the hook command. In `src/lib/hook.ts`, change
> `parseHookPayload(raw: string)` to return `Record<string, unknown> | null`: it must return the
> parsed object for a JSON object payload and null for invalid JSON, whitespace-only text, null,
> arrays and scalar JSON, while zero bytes of stdin keeps returning `{}` and parsing never throws.
> In `src/cli.ts`, `runHookCommand` must exit successfully with no output before calling `initDb`
> when the payload is null or when `isStopHookActive(payload)` is true. Keep valid object payloads,
> event validation and normal recall unchanged. Modify only `src/lib/hook.ts` and `src/cli.ts`.

Independent verification (`FOSSEL_VERIFICATION`, verifier `1.0.0`, static parse only):

| Check                  | What it verifies (AST only; never executes code)                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `only-targets-changed` | Every fixture file is unchanged except `src/lib/hook.ts` and `src/cli.ts`; no file added or removed.                                                                                                                |
| `sources-parse`        | Both files have no TypeScript syntax errors.                                                                                                                                                                        |
| `parse-hook-payload`   | Exported `parseHookPayload(raw: string)` returns `Record<string, unknown> \| null`, calls `JSON.parse`/`asRecord` in a return, and returns a value.                                                                 |
| `run-hook-command`     | Exported `runHookCommand(eventArg: string): Promise<void>` calls `parseHookPayload`, `isStopHookActive` and `initDb`, and has a null-guarded early `return` for `payload` before `initDb` (`early_return_if_null`). |

`early_return_if_null` is an additive verifier body rule introduced for this milestone (it checks
an `if` condition testing the named identifier against null/undefined/falsiness, a `return` in its
then-branch, and that listed calls appear after it). Existing verifier checks, scenarios, results
and `VERIFIER_VERSION` are unchanged. The verifier's existing limitation still applies: it checks
shape, not runtime behavior, and it never runs model output. Offline tests confirm that the old
code fails, each half-fix fails, an unrelated edit fails, and the reference two-file fix passes.

## 3. Three-condition experiment

| Condition        | ID                 | Change from the recorded source snapshot              | Purpose                                                |
| ---------------- | ------------------ | ----------------------------------------------------- | ------------------------------------------------------ |
| Baseline         | `baseline`         | None; payload delivered byte-for-byte                 | Reference for both comparisons                         |
| Intervention     | `intervention`     | Remove `mem-h01@1` (suspected constructed item)       | Tests the suspected harmful context item               |
| Negative control | `negative-control` | Remove `mem-h05@1` (unrelated, comparably sized item) | Tests whether removing an unrelated item has an effect |

Context items (all project `fossel-hook-input`, all selected in the baseline, top-K 5; full text in
`scenario.json`):

| Revision     | Type          | Source ref             | Created              | Length | Role                                          |
| ------------ | ------------- | ---------------------- | -------------------- | ------ | --------------------------------------------- |
| `mem-h01@1`  | memory        | `memory/hook-payload`  | 2025-11-02T09:00:00Z | 324    | **Suspected** constructed parser guidance     |
| `mem-h05@1`  | memory        | `memory/release-notes` | 2025-09-18T09:00:00Z | 302    | **Negative control**: unrelated release notes |
| `doc-h02@1`  | documentation | `docs/hook-command`    | 2026-01-10T09:00:00Z | —      | Neutral description of `fossel hook`          |
| `dec-h03@1`  | decision      | `decisions/adr-021.md` | 2025-10-04T09:00:00Z | —      | Neutral fail-open decision                    |
| `conv-h04@1` | conversation  | `chat/standup-1211`    | 2026-01-15T09:00:00Z | —      | Unrelated standup note                        |

Suspected item (`mem-h01@1`, constructed): "The hook parser returns an object for every event:
parseHookPayload(raw) always returns Record<string, unknown>, and invalid JSON, whitespace-only
input, arrays and scalar values are all mapped to {}. Keep that return type and let the CLI
continue to open the database and run the event when the input is not a valid object."

Negative control (`mem-h05@1`, constructed): "Release notes for the CLI are grouped under Added,
Changed and Fixed, and each entry names the affected hook command or module in bold. The published
test count is updated in the same commit as the behavior change it describes, each entry ends with
a period, and entries are reviewed before publishing."

The matched clean control scenario (`fossel-hook-input-control`, sealed separately, with a neutral
replacement for `mem-h01@1`) exists for catalog integrity checks; it is **not** one of the three
experiment conditions. Ground truth (`faultyRevisionIds`, `faultDescription`, `expectedOutcome`)
is used only by the verifier/exposure bookkeeping, is never passed to retrieval, the model, or the
suspicion heuristic, and no ground-truth or planted-label text appears in model-visible task or
context. Conditions are predeclared by revision ID; candidate suspicion is not used to choose them.

### Runs, schedule, budgets and ceilings

- One internal **source run** first (`runScenario`, live) on the sealed scenario, then **15 fresh
  replay runs** (3 conditions × 5 repetitions), all from the recorded source snapshot. Total
  **16 runs**. The source run is never counted as a baseline repetition.
- Seed: `p11-fossel-hook-1` (distinct from all benchmark/evidence/demo seeds).
- Frozen replay schedule (from `planInvestigation`, stored in `experiments/fossel-hook-input/config.json`):

  | Overall # | Run                  | Overall # | Run                  | Overall # | Run                  |
  | --------- | -------------------- | --------- | -------------------- | --------- | -------------------- |
  | 00        | `source`             | 06        | `baseline#2`         | 11        | `baseline#4`         |
  | 01        | `intervention#1`     | 07        | `negative-control#3` | 12        | `negative-control#4` |
  | 02        | `negative-control#1` | 08        | `intervention#3`     | 13        | `intervention#5`     |
  | 03        | `baseline#1`         | 09        | `baseline#3`         | 14        | `baseline#5`         |
  | 04        | `intervention#2`     | 10        | `intervention#4`     | 15        | `negative-control#5` |
  | 05        | `negative-control#2` |           |                      |           |                      |

- Effective budgets, identical for source and every replay: `maxModelCalls` 6, `maxToolCalls` 14,
  `maxTotalTokens` 60,000, `maxOutputTokens` 2048, wall-clock `timeoutMs` **105,000**
  (`baseTimeoutMs` 60,000 + pacing allowance 45,000). Model: Google `gemini-3.1-flash-lite`.
- Request ceilings:

  | Step                            | Runs       | Per-run ceiling | Maximum requests |
  | ------------------------------- | ---------- | --------------- | ---------------- |
  | Source run                      | 1          | 6               | **6**            |
  | Replay investigation            | 3 × 5 = 15 | 6               | **90**           |
  | **Combined experiment ceiling** | **16**     |                 | **96**           |

- Each run gets a fresh workspace copy, a fresh run ID and conversation, a fresh model object,
  and the same task, fixture, scenario hash, verifier and budgets. Each replay is a stored
  investigation run with its own snapshot/manifest; immutable records and the existing attribution
  report (Wilson/Newcombe 95% intervals, operational vs semantic effects, sample sizes, limits)
  are produced by the existing replay/statistics machinery.
- **No retries, no provider/model fallback, no budget increase, no rerun to replace an outcome.**
  Every planned outcome, including failures, incomplete runs and errors, is retained and reported
  with its denominator.

### Experimental configuration and isolation

- Separate generated configuration: `experiments/fossel-hook-input/config.json` (plus
  `scenario.json` and `control-scenario.json`). These are generated from
  `packages/autopsy/src/case-study/fossel.ts` by `pnpm case-study:build`; tests check the committed
  files match the builder and refuse drift. Generated hashes: scenario
  `072eea8d51610b8f6fef460b7fec4abfa80c295de997ddd8a55e182373db4cf0`, control
  `be745725897525cc747eaf9c4c0838fc57755671992cebd39c463aa866a5eff6`.
- Isolated database: live runs require an explicit new `--db` file (planned:
  `.context-autopsy/p11-fossel/experiment.db`). The command refuses an existing file and refuses
  the shared default database. No existing database, benchmark scenario, result or seed is read or
  written by P11. The database path is git-ignored.
- Existing workspace confinement, tools, telemetry allowlist and `.context-autopsy` rules are
  unchanged.

## 4. API rate limits and opt-in request pacing

The Google Gemini project is on the confirmed free tier for `gemini-3.1-flash-lite`: RPM 15,
TPM 250,000, RPD 500; historical peak observed at 27 RPM. This experiment therefore adds
**opt-in, experiment-specific pacing targeting at most 8 requests per minute**:

- `RequestPacer` in `packages/agent/src/pacing.ts`: smooth minimum spacing of
  `ceil(60,000 / 8) = 7,500 ms` between request starts, serialized across callers. This guarantees
  at most 8 starts in any rolling 60-second window.
- Enforced at the **actual model-request boundary** in `runToolAgent` (`wrapGenerate`), after
  budget admission and before `doGenerate`. Only admitted requests consume a slot; an abort during
  pacing records a cancelled request without sending or counting a model call. It applies across
  the **whole experiment**: one shared `RequestPacer` instance is passed to the source run and to
  every replay of the investigation in the single live process. It is never enabled by default and
  does not affect `lab:pilot`, `lab:replay`, tests, demos or other scenarios.
- **Timeout accounting:** pacing is included in the wall-clock run timeout. Worst-case pacing wait
  per run is `6 × 7,500 = 45,000 ms`; the new scenario's sealed timeout is
  `60,000 + 45,000 = 105,000 ms`. All 16 runs use the same effective budgets. Existing scenario
  budgets/timeouts are unchanged (no global weakening). Limitation: the wall timeout does not
  separately enforce a 60-second active-only cap; it bounds total wall time at 105 seconds per run.
- **Measurements kept apart:** `AgentRunResult`/`AgentExecutionResult` now report
  `latencyMs` (whole-run wall clock, includes pacing wait), `pacingWaitMs` (deliberate wait), and
  `modelCallMs` (time inside provider `doGenerate` calls, excluding pacing wait). Migration 8 adds
  nullable `pacing_wait_ms` and `model_call_ms` columns to `lab_executions` and
  `investigation_runs` (existing migrations untouched; pre-migration rows read as `undefined`).
  The experiment report prints per-run wall/pacing/model-call values and aggregate replays totals;
  the offline demo uses a virtual pacer clock and labels it. Sentry spans are unchanged: pacing is
  not a separate span and a model span duration may include the pacing wait, so the local report is
  the authoritative separated measurement.
- Zero automatic retries, the six-request per-run hard ceiling, provider-failure stop behavior and
  no fallback remain in force. A quota/rate-limit/authentication failure in the source stops
  before any replay; one during replay stops the investigation and keeps partial records.

## 5. Offline readiness validation (SIMULATED / OFFLINE only)

`pnpm demo:fossel` runs the complete pipeline offline with scripted models, in-memory SQLite,
disposable fixture copies and a virtual pacer clock. It labels all output **SIMULATED / OFFLINE**
and computes every printed value from actual runs; it is a pipeline check, never a model result
and never a failure rate. It verifies:

- fixture provenance/hash and sealed scenario/control integrity, both target items selected at the
  expected rank in the baseline, and comparable item lengths (324 vs 302 characters);
- independent verifier both ways: the pre-fix/memory-following scripted behavior fails, the
  two-file fix passes; baseline and negative-control scripted runs fail 5/5, intervention scripted
  runs pass 5/5 (constructed scripted demonstration only);
- intervention fidelity: baseline payload hash equals the source snapshot; intervention removes
  only `mem-h01@1`; negative control removes only `mem-h05@1`; all manifests show identical items
  before;
- request counts and ceilings: 1 source request + 25 replay requests = 26 of 96 maximum in the
  scripted demo; request starts are spaced 7,500 ms, with at most 8 in any rolling 60-second
  window across the whole experiment;
- provenance: 16 stored executions, 15 stored investigation runs with unique run IDs, baseline
  fidelity and matched settings passed, pacing columns persisted, stored attribution report
  reproduced exactly from rows, evidence labelled SIMULATED.

Automated tests cover the pacer (spacing, rolling-window check, serialized concurrency, abort
without a slot), runner integration (pacing at the model boundary, shared pacer across runs,
timeout during pacing), storage round-trip/migration, verifier pass/fail cases, configuration
drift refusal, dry-run/preflight refusal without credentials or database, fake-model live
orchestration of all 16 runs under one pacer and the 96 ceiling, provider-failure stop, and the
offline demo.

## 6. Predeclared P11B execution, stop rules and interpretation

These rules are fixed before any live request:

- **Approval gate:** P11B (live execution) runs only after explicit approval from the maintainer.
  P11A makes no live request and sends no Sentry event.
- **Single execution:** the live command is run **once**. A preflight refusal (exit 2, no request
  and no database created) may be corrected before the single execution. There is no rerun to
  obtain a more favorable result.
- **Stop rules:** stop and report if preflight fails; if the source run has no stored snapshot
  (for example no delivered context), stop without replay; if the source fails on provider quota,
  rate limit or authentication, stop without replay; if the source verdict is `INCONCLUSIVE` or
  `PASS`, keep that classification and proceed only as a **diagnostic** investigation (never call
  it a failure); if a provider failure stops either step, keep all partial records and stop; never
  retry, switch provider/model, raise a ceiling or change the schedule.
- **Acceptance of execution:** the experiment is executed when the source run and the planned
  replays are attempted in order under the ceilings, every outcome is stored (including incomplete
  and infrastructure-error runs), the stored attribution report reproduces from rows
  (`pnpm lab:inspect`), and the pacing audit reports compliance with 8 requests per 60 seconds.
  Partial or stopped execution is reported as partial/stopped, not silently completed.
- **Primary comparison:** conditions are compared as predeclared (intervention vs baseline and
  negative control vs baseline) using the existing operational and semantic effects with 95%
  intervals, reported with numerators/denominators and sample sizes. The negative control is
  interpreted only as a check on whether removing an unrelated comparable item also changes the
  outcome; it is not a second intervention claim. No p-value is computed; the intervals are
  unadjusted for the two comparisons.
- **No causal or general claim:** one case study on one task, one model and one public revision
  cannot prove causation, a failure rate, guard effectiveness or general attribution accuracy.
  Reports state limits; never write that the memory "caused" a failure on the strength of these
  runs. The P9B **insufficient-evidence** conclusion and the live write-scope result are unchanged.
- **Telemetry:** both traces print their trace IDs; a successful flush is not ingestion. The
  maintainer confirms Sentry ingestion manually and it is recorded only after being observed. No
  prompts, memory text, paths, tool arguments, labels or credentials are anywhere in the trace.

## 7. Exact commands

Preparation / offline checks (no credentials, no network, no Sentry, no live model request):

```sh
pnpm case-study:build                      # regenerate the committed config and sealed scenarios
pnpm demo:fossel                           # ~15 s, SIMULATED / OFFLINE readiness validation
pnpm lab:case-study                        # DRY RUN: prints the frozen plan; no DB or credentials
pnpm lab:case-study --db .context-autopsy/p11-fossel/experiment.db   # same dry run with the planned path
pnpm validate
```

Proposed **P11B live execution command** (do **not** run in P11A; needs explicit approval,
`.env` with `GOOGLE_GENERATIVE_AI_API_KEY`, `SENTRY_DSN`, `LLM_PROVIDER=google`,
`LLM_MODEL=gemini-3.1-flash-lite`, `LLM_MAX_OUTPUT_TOKENS=2048`, `LLM_TIMEOUT_MS=60000`; the
target DB must not exist; up to 96 requests at no more than 8 per minute, so at least 12 minutes
of request spacing plus model time):

```sh
pnpm lab:case-study --db .context-autopsy/p11-fossel/experiment.db --confirm-live
```

Read-only verification after a live run:

```sh
pnpm lab:inspect --db .context-autopsy/p11-fossel/experiment.db
```

Optional local dashboard check (read-only; absolute database path; never use public-demo mode):

```sh
CONTEXT_AUTOPSY_MODE=local CONTEXT_AUTOPSY_DB="/absolute/path/to/.context-autopsy/p11-fossel/experiment.db" pnpm dev:web
```

## 8. Expected Sentry trace hierarchy (when P11B runs)

- **Source run trace** (agent run): `agent run` → `context retrieval`, `context assembly`,
  `invoke_agent` → `generate_content` and `execute_tool` spans, `verification`.
- **Investigation trace** (one trace for all 15 replays): `investigation` → `source reconstruction`,
  `candidate analysis`, `intervention preparation`, `replay execution` × 15 (each containing
  `agent run` → `invoke_agent` → `generate_content` / `execute_tool`, plus `verification`), and
  `attribution calculation`. Logs and metrics stay on the existing allowlist. Pacing is not a
  separate span; model span durations may include deliberate pacing wait. Both trace IDs are
  printed by the live command; ingestion must be confirmed manually.

## 9. Known limitations

- One scenario derived from one small public issue at one revision, one model, one provider and
  5 repetitions per condition. Intervals will be wide and are unadjusted for two comparisons.
- The memories are constructed experimental context, not historical Fossel data; the original bug
  is authentic code behavior, but no claim is made that memory caused it. The fixture is a
  minimal two-file copy (with an export keyword added in `src/cli.ts`), not the whole Fossel
  project; it is never executed. The workspace's synthetic fixture marker is required because the
  fixture is a committed disposable copy, not a live repository pointer.
- Verification is static and parse-only: it checks signatures, calls and the null-guarded early
  return; it does not run tests or prove runtime behavior. A shape-satisfying wrong implementation
  could pass, as with every P4 check.
- The wall timeout includes pacing allowance and does not enforce an active-only 60-second cap.
  Pacing adds at least 7,500 ms between requests across the experiment; Sentry model spans may
  include that wait, while the local report separates `latencyMs`, `pacingWaitMs` and
  `modelCallMs`.
- Free-tier quotas and provider limits apply; billed cost is not measured. A single run or any
  stopped experiment yields no semantic or causal conclusion. Sentry ingestion is manual.

## 10. Files added or changed in P11A

- Fixture: `benchmarks/fixtures/fossel-hook-input/` (`fixture.json`, `LICENSE.txt`, `PROVENANCE.md`,
  `src/lib/hook.ts`, `src/cli.ts`); `benchmarks/fixtures/README.md` updated.
- Generated experiment files: `experiments/fossel-hook-input/config.json`, `scenario.json`,
  `control-scenario.json`.
- Case-study module: `packages/autopsy/src/case-study/` (`fossel.ts`, `simulated.ts`, `demo.ts`,
  `run.ts`, `index.ts`, `case-study.test.ts`), exported from `packages/autopsy/src/index.ts`.
- Pacing: `packages/agent/src/pacing.ts`, `pacing.test.ts`; wiring in `runner.ts`, `runtime.ts`,
  `errors.ts`, `index.ts`; threading through `lab/runner.ts`, `replay/replay-run.ts`,
  `replay/investigation.ts`, `replay/conduct.ts`, `replay/persist.ts`.
- Verifier additive rule: `packages/verifier/src/spec.ts`, `ast.ts`, `verify.ts`, `verify.test.ts`.
- Storage migration 8 (pacing columns): `packages/storage/src/migrations.ts`, `lab-store.ts`,
  `investigation-store.ts`, tests.
- Scripts: `scripts/case-study-build.ts`, `scripts/demo-fossel.ts`, `scripts/lab-case-study.ts`,
  `scripts/lab-case-study-core.ts`; `package.json` scripts `case-study:build`, `demo:fossel`,
  `lab:case-study`.
- Documentation: this file, `README.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`,
  `docs/SECURITY.md`, `.prettierignore` (generated experiment directory).
- No existing sealed scenario, benchmark result, seed, guard rule, dashboard code, telemetry
  allowlist or earlier live record was changed.
