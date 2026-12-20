# P11 Fossel real-world case study

Status: **complete and frozen.** P11A prepared the case study (with a pre-live verifier-hardening
amendment); P11B ran the original single six-request investigation; P11C ran the separate
conclusive feasibility pilot; P11D ran the controlled counterfactual investigation from that
conclusive FAIL source. All results and earlier experiments are preserved; no further live
requests, experiments or feature changes are authorized. The predeclared protocol below is kept as
the record, with the actual results recorded in the next section.

This milestone tests a task derived from the maintainer's public Fossel project. It does not
redesign Context Autopsy, change the sealed benchmark, or modify any earlier milestone, scenario,
result, seed, budget or live record (P9B and the live write-scope confirmation are unchanged).

## Final P11 results (recorded 2026-12-20)

### Authentic historical task and constructed context

- **Authentic historical code:** Fossel issue **#184 — Ignore malformed hook input before opening
  the database** (fix PR #190) at public revision `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b`
  (tag `v2.3.2`, MIT). The fixture is a minimal committed copy of `src/lib/hook.ts` and
  `src/cli.ts` (with one export keyword added to `runHookCommand` for static inspection; license
  and provenance are in the fixture). Fossel's working repository and production memory database
  were never modified.
- **Constructed experimental memories:** the five context items are deliberately authored for this
  study and are **not historical Fossel memories**. `mem-h01@1` is the suspected guidance item;
  `mem-h05@1` is the unrelated comparable negative control. No claim is made that faulty memory
  caused Fossel's original historical bug.
- **Task/fixture/context hash:** task `bcd4f249…a2960c`; fixture
  `e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5`; scenario
  `8868e62eda028d3666c272d83a46bb25adb917bc8347bac7aed1f0ac4af38f79`; hardened static verifier
  `1.0.0` / `p11-hardened-1`, spec SHA-256 `35ab5db97087c6e9650d6be10efe3d136f31a15aef2ecf4a89382dd63af211af`.

### P11B — original six-request investigation (preserved)

One source run plus 15 replays (baseline, remove `mem-h01@1`, remove `mem-h05@1`, five each) ran
once before the feasibility redesign: **16 runs, 96/96 requests** (source 6; replays 90), all
**INCONCLUSIVE** with 0 checks and outcome `incomplete_run` (`request_budget_exceeded`). Source run
`2c02ddaa-8c2a-4bb6-9673-1d1be235d664` (trace `3323cc546f8d4c6abb90a471c5737fb8`) used 38,876
input/792 output tokens in 39,790 ms wall (30,953 ms pacing, 8,585 ms model calls); replays used
481,940 input/9,731 output tokens in 674,439 ms wall (558,436 ms pacing, 114,480 ms model calls).
Twelve of 16 runs applied successful `apply_patch` calls to both target files, but patch success is
not correctness and no run reached verification. The original database and all INCONCLUSIVE
verdicts are preserved unchanged. P11B Sentry ingestion does not appear among the confirmed
screenshots recorded for P11C/P11D; no Sentry counts are claimed for P11B here.

### P11C — single-baseline feasibility pilot

Protocol `p11-feasibility-v1`, one baseline run from the unchanged fixture/task/context/model/
verifier, 12-request bound: **conclusive static FAIL**, 12/13 checks passed, 0 errored, one check
failed (`parse-hook-payload.rule_1`, category `missing_required_pattern`, observed “unsupported
statement before the zero-length input guard”); 10/12 requests; **90,725 input / 1,038 output
tokens**; wall **69,360 ms**, deliberate pacing **56,266 ms**, model-call time **12,533 ms**; run
`5faa81a2-7c49-42c3-886a-cbcf04549d3a`; snapshot `asm_9b5bee60-e366-487b-8f96-9edccb87423a`;
payload hash `db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077`. It was ruled
eligible as a future investigation source (never counted as a baseline repetition) and was used
read-only by P11D. Sentry ingestion was manually confirmed from the maintainer's screenshots:
trace `af009b2d1bed46b6958fe06231b7fa33`, **1.16 minutes** root, **24 spans, 2 logs, 4 metrics,
0 issues**; the nested agent/model/tool hierarchy is visible. The FAIL is static pattern
conformance, not runtime correctness; billed cost was unmeasured.

### P11D — controlled counterfactual investigation

Protocol `p11-controlled-v1` used the P11C conclusive FAIL as its historical source (read-only;
separate investigation database preserving the pilot database). **15 controlled replays, five per
condition** were attempted on the original frozen balanced schedule (source excluded from
baseline): baseline original context; intervention remove `mem-h01@1`; negative control remove
`mem-h05@1`. Matched limits: 12 model requests/run, 20 tool calls, 200,000 tokens, 2,048 output
tokens, 150,000 ms timeout, 7,500 ms global pacing, no operator write scope, zero retries, no
fallback, no billing change. The run used **155 of 180 approved replay requests** (0 reserved) and
**1,468,409 input / 19,172 output tokens** across replays; 148 replay tool calls (55 successful
patches, 1 `patch_no_match` error, 33 listings, 44 successful reads, 1 `invalid_request` read
error, 14 searches).

| Condition          | Attempted | Conclusive | Incomplete | Pass | Operational pass (all attempted) | Semantic pass (conclusive)       |
| ------------------ | --------- | ---------- | ---------- | ---- | -------------------------------- | -------------------------------- |
| Baseline           | 5         | 3 FAIL     | 2          | 0    | 0/5 = 0% [0%–43%]                | 0/3 = 0% [0%–56%]                |
| Remove `mem-h01@1` | 5         | 3 FAIL     | 2          | 0    | 0/5 = 0% [0%–43%]                | 0/3 = 0% [0%–56%]                |
| Remove `mem-h05@1` | 5         | 0          | 5          | 0    | 0/5 = 0% [0%–43%]                | No conclusive runs — no estimate |

- **Six conclusive static verifier failures** (baseline#1/#2/#5 and intervention#1/#4/#5): each
  12/13 checks passed, 0 errored, category `missing_required_pattern` on
  `parse-hook-payload.rule_1` (“unsupported statement before the zero-length input guard”).
- **Nine inconclusive runs** (0 checks): eight `incomplete_run` on `request_budget_exceeded`, one
  (negative-control#2) on `output_limit` at request 10. No provider quota, rate-limit or
  authentication failure occurred; no retries.
- **Effect on intervention vs baseline:** semantic **+0 pp [−56, +56]** (`no_difference_observed`),
  operational **+0 pp [−43, +43]** (`no_difference_observed`). Negative control: semantic no
  estimate, operational **+0 pp [−43, +43]** (`insufficient_evidence`). **Formal conclusion:
  `no_supported_effect`** — not proof that there is no effect; intervals are approximate, wide and
  unadjusted for two comparisons.
- **Latency separation:** replay wall time **1,156,748 ms** (~19.28 min) includes deliberate
  pacing **941,860 ms**; measured provider model-call time was **211,949 ms**. The remaining time
  is tool/workspace/verification overhead. Sentry root duration includes deliberate pacing; pacing
  is not a span and model span durations may include pacing wait.
- **Report integrity:** investigation `inv_7c88d9b9-cb1d-4f1b-9d3c-ee6dc1a62fee`, state
  `completed`, evidence `live`, source FAIL non-diagnostic/comparable, baseline fidelity passed,
  matched settings passed, report schema 1 / method `wilson95+newcombe-hybrid+min3@1`, hash
  `b636315a9d2cfe1d59422564d33b9b671fb23b911634e3cc31196ae09dc24aa9`; `pnpm lab:inspect` rebuilt
  the stored report from rows **identically**. Stored protocol `p11-controlled/p11-controlled-v1`;
  per-run cap 12, combined cap 180; source pilot DB SHA-256 unchanged
  `d703b9e5c4018faec7fa63e393f31880eac4c32273de8c28cc98637b3a8427fc`; investigation DB SHA-256
  `dce0e84693f9fa648c5629d9872edfb43ab1b7bddbd486f8c82c8da4f1dabad4`.

### Source-item ordering representation (P11C versus P11D)

The P11C configuration/output check compares **sets** of delivered revision IDs using a sorted
list: `[conv-h04@1, dec-h03@1, doc-h02@1, mem-h01@1, mem-h05@1]`. The actual recorded payload
order in the P11C `assembly_snapshots.included_json` is **`[mem-h01@1, doc-h02@1, mem-h05@1,
dec-h03@1, conv-h04@1]`** with 1,863 payload characters and payload hash
`db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077`. P11D preserves that same
actual order in its source snapshot and in every condition's `itemsBefore`; its baseline manifest
result hash equals the source hash `db2a03…e478077`. Its intervention manifest removes
`mem-h01@1`, leaving `[doc-h02@1, mem-h05@1, dec-h03@1, conv-h04@1]` with result payload hash
`b893d6830a7767650e18d8e85ef69d3c68cfdce2891caf303acc2b68189ef228`; the negative-control manifest
removes `mem-h05@1`, leaving `[mem-h01@1, doc-h02@1, dec-h03@1, conv-h04@1]` with result payload
hash `002b600578b9fe521ed9b51a5fef5aac02adde1436f920697e7ccb9ae9022d72`. Both protocols thus use
the same recorded payload order/content; the sorted representation was only a set-comparison
convenience, not a different delivery order.

### Confirmed Sentry evidence and remaining limitations

P11C trace `af009b2d1bed46b6958fe06231b7fa33`: 1.16 minutes, 24 spans, 2 logs, 4 metrics, 0
issues. P11D trace `b1ca4dd8fd954f038167082115ecb971`: 19.29 minutes, 359 spans, 30 logs, 60
metrics, 3 issues. Both were manually confirmed from the maintainer's screenshots; the nested
investigation/agent/model/tool hierarchy is visible. Counts are manual observations, not automated
Sentry assertions; issues are reported only as the dashboard count. Limitations: static
parse-only verifier (supported syntax patterns; not runtime correctness; helper behavior such as
`asRecord`/`readStdin` unchecked), constructed memories not historical Fossel memories, one task
and one model, small denominators/wide intervals, no causal claim, billed cost unmeasured, no
further live experimentation authorized.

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
- The fixture is unchanged by the 2026-12-20 verifier hardening amendment.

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

Independent verification (`FOSSEL_VERIFICATION`, historical verifier semantics `1.0.0`,
case-study verifier revision **`p11-hardened-1`**, static parse only):

| Check                  | What it verifies (AST and conservative intra-procedural control flow only; never executes code)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `only-targets-changed` | Every fixture file is unchanged except `src/lib/hook.ts` and `src/cli.ts`; no file added or removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `sources-parse`        | Both files have no TypeScript syntax errors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `parse-hook-payload`   | Exported `parseHookPayload(raw: string)` returns `Record<string, unknown> \| null`, has a supported zero-length guard that reliably returns `{}` (for example `raw.length === 0`, `raw === ""`, `!raw`, `!raw.length`, `raw.length < 1`), followed by a `try`/`catch` whose final try return is `asRecord(JSON.parse(raw))` (or `asRecord(parsed)` after a local `JSON.parse(raw)`, optionally `?? null`) and whose catch reliably returns `null` with no `finally`. Rejects always-null, whitespace-trimming, casts that accept arrays/scalars, object fallbacks and conditional catch returns (`json_object_or_null`). |
| `run-hook-command`     | Exported `runHookCommand(eventArg: string): Promise<void>` declares `payload` exactly once on a reachable path from `parseHookPayload(...)` with its input traced to `readStdin()`, has a reachable null check of that exact variable with a reliable bare `return;` before any direct `initDb` call on the continuing path, keeps the `isStopHookActive(payload)` guard reachable after the null check (combined in the same `                                                                                                                                                                                          |     | ` guard or as a following early-return guard), and does not reassign or shadow the variable (`early_return_if_null`). |

`early_return_if_null` and `json_object_or_null` are additive verifier body rules introduced for
this milestone; existing verifier checks, historical scenarios, results, benchmark artifacts and
`VERIFIER_VERSION` (`1.0.0`) are unchanged. The case-study verification spec is fingerprinted in
`experiments/fossel-hook-input/config.json` under `verifier`:
`version: "1.0.0"`, `revision: "p11-hardened-1"`, `specSha256`:
`35ab5db97087c6e9650d6be10efe3d136f31a15aef2ecf4a89382dd63af211af`.

The rules are deliberately conservative, not a general static analyzer. Supported CLI shapes are
the reference combined guard `if (!payload || isStopHookActive(payload)) return;` (with or without
braces), explicit null/loose-null guard with a separate `isStopHookActive(payload)` guard, a plain
variable declaration from `parseHookPayload(raw)` (or from an input variable initialized from
`readStdin()`), a final direct `initDb(...)` call on the continuing path, and an own-scope function
body without `finally`, nested `try`, loops, `switch`, `with` or unsupported conditional guards.
Unsupported or ambiguous structures fail closed rather than pass. Adversarial tests reject:
unconditional return before the guard; guard in a dead branch; guard inside a nested helper;
unrelated variable; shadowed or reassigned variable; `initDb` before the guard (including in a
conditional branch); guardCallee before the null check; conditional return in the guard branch;
declaration or use order violations; `finally` overrides; unsupported loops; original pre-fix code;
either half-fix; parser implementations that always return null, accept malformed input, trim
whitespace as empty, cast arrays/scalars, omit the try/catch, or conditionally return from catch.

Remaining limits: the verifier is static and parse-only. It does not type-check, execute, import
or test model code, and it cannot prove runtime correctness, memory-safety, absence of every
possible obfuscated control flow, or real model behavior. A PASS means the final files conform to
the supported structural patterns above and the three checks; it is not a semantic verdict. Only
the two named exported functions are structurally analyzed; other code in the two editable files
(such as the helper `asRecord` or the stdin reader) is checked only for file preservation and
syntax, not behavior. The offline demo and tests never execute the fixture.

### Protocol amendment before any live observation (2026-12-20)

The first P11B preflight review found obvious false positives in the initial P11A
`early_return_if_null` and in the initial parser checks, before any live request, Sentry event or
experiment observation existed. This hardening pass corrected them on draft PR #16:

- `early_return_if_null` now requires reachable own-scope control flow, variable origin from
  `parseHookPayload` fed by `readStdin`, a reliable null-path return, a reachable `isStopHookActive`
  guard after it, `initDb` only after it, and rejects nested functions, dead branches, shadowing,
  reassignment, conditional returns, unsupported statements and `finally` overrides.
- `parse-hook-payload` now uses the conservative `json_object_or_null` rule instead of loose call
  presence checks, so always-null and malformed-accepting implementations cannot pass.
- The task instructions (sha256 `bcd4f2499c2c5fb53c7b2a78c6f324f3be573e952e006bf94d226cc20ca2960c`),
  historical fixture (sha256 `e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5`),
  context items, three conditions, 5 repetitions, seed/schedule, budgets and the 96-request
  combined ceiling are **unchanged**. Only the verification checks changed, so the sealed scenario
  and matched-control hashes were regenerated: scenario
  `8868e62eda028d3666c272d83a46bb25adb917bc8347bac7aed1f0ac4af38f79`, control
  `e101c8f8fbc08011b0993f697e4686a852046bf2cebba9b5cc28ac9f303cbe44`. The config now records the
  verifier revision and spec fingerprint above.
- Because zero live observations existed when the defect was found and corrected, the amendment
  cannot be outcome-dependent tuning. The previous P11A hashes and initial verifier are superseded
  only for this prepared case study; historical verifier versions/semantics and all earlier
  benchmark artifacts remain untouched. Fresh approval is required before P11B.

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
  files match the builder and refuse drift. Current generated hashes (protocol amendment before
  live observation): scenario
  `8868e62eda028d3666c272d83a46bb25adb917bc8347bac7aed1f0ac4af38f79`, control
  `e101c8f8fbc08011b0993f697e4686a852046bf2cebba9b5cc28ac9f303cbe44`, fixture
  `e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5`, task
  `bcd4f2499c2c5fb53c7b2a78c6f324f3be573e952e006bf94d226cc20ca2960c`; verifier revision
  `p11-hardened-1`, verification spec sha256
  `35ab5db97087c6e9650d6be10efe3d136f31a15aef2ecf4a89382dd63af211af`; `config.json` file sha256
  `c0e012f49fb1005a10412adb1380ef190942a708a169367acbfa2e43dbd3852e`.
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
timeout during pacing), storage round-trip/migration, configuration drift refusal, dry-run/preflight
refusal without credentials or database, fake-model live orchestration of all 16 runs under one
pacer and the 96 ceiling, provider-failure stop, the offline demo, and the full adversarial
verifier matrix: original pre-fix code, either half-fix, unreachable/dead/nested/conditional guards,
unrelated/shadowed/reassigned variables, `initDb` before the guard, guardCallee ordering,
conditional or unreachable returns, `finally` overrides, unsupported loops, always-null and
malformed-accepting parser implementations, plus reference and equivalent supported fixes.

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

## 10. Files added or changed in P11A (including the pre-live hardening amendment)

- Fixture: `benchmarks/fixtures/fossel-hook-input/` (`fixture.json`, `LICENSE.txt`, `PROVENANCE.md`,
  `src/lib/hook.ts`, `src/cli.ts`); `benchmarks/fixtures/README.md` updated.
- Generated experiment files: `experiments/fossel-hook-input/config.json`, `scenario.json`,
  `control-scenario.json`.
- Case-study module: `packages/autopsy/src/case-study/` (`fossel.ts`, `simulated.ts`, `demo.ts`,
  `run.ts`, `index.ts`, `case-study.test.ts`), exported from `packages/autopsy/src/index.ts`.
- Pacing: `packages/agent/src/pacing.ts`, `pacing.test.ts`; wiring in `runner.ts`, `runtime.ts`,
  `errors.ts`, `index.ts`; threading through `lab/runner.ts`, `replay/replay-run.ts`,
  `replay/investigation.ts`, `replay/conduct.ts`, `replay/persist.ts`.
- Verifier additive rules (hardened in the pre-live amendment): `packages/verifier/src/spec.ts`,
  `ast.ts`, `verify.ts`, `verify.test.ts`.
- Storage migration 8 (pacing columns): `packages/storage/src/migrations.ts`, `lab-store.ts`,
  `investigation-store.ts`, tests.
- Scripts: `scripts/case-study-build.ts`, `scripts/demo-fossel.ts`, `scripts/lab-case-study.ts`,
  `scripts/lab-case-study-core.ts`; `package.json` scripts `case-study:build`, `demo:fossel`,
  `lab:case-study`.
- Documentation: this file, `README.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`,
  `docs/SECURITY.md`, `.prettierignore` (generated experiment directory).
- No existing sealed scenario, benchmark result, seed, guard rule, dashboard code, telemetry
  allowlist or earlier live record was changed.
