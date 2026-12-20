# Live-Model Validation (P9A predeclared plan, P9B execution)

Status: **executed once on 2026-12-19 after explicit maintainer approval.** One source run and one
live counterfactual investigation were attempted within the approved 42-request ceiling. The
investigation is **partial** and stopped on a provider failure (`quota_exhausted`); its result is
**insufficient evidence** and no conclusion is drawn. Actual usage was 34 of the approved 42 model
requests (6 source + 28 replay). Sentry ingestion of both trace IDs was **manually confirmed by the
maintainer**: the source trace has 16 spans, and the investigation trace has 75 spans, 10 logs and
20 metrics with a 28.28 s root duration; its waterfall visibly confirms the custom investigation,
replay, agent, model, tool and verification span hierarchy. The result remains partial and
insufficient evidence. See [Actual results (P9B)](#actual-results-p9b-2026-12-19) below; the
predeclared plan is kept unchanged after it as the record of what was approved.

A separate, later single authorized live write-scope confirmation was executed once on merged main
`4f01b75ccf6c50e586084ea7532813efe2548dd0` on 2026-12-19 (one run, six-request ceiling, isolated
database). It ended **INCOMPLETE** (`request_budget_exceeded`) with an **INCONCLUSIVE** verdict and
no checks run; two attempted edits to `src/index.ts` were rejected as `write_scope_denied`, and only
`src/api.ts` was written. Its trace ID is `d186a55fd5b24e0095a9225887750cdb`; telemetry flush was
`flushed`, and the maintainer **manually confirmed Sentry ingestion** (16 spans, 2 logs, 4 metrics,
2 issues; 34.24 s root duration). See
[Live write-scope confirmation](#live-write-scope-confirmation-2026-12-19-after-pr-14) below. The
P9B record and conclusion are unchanged.

No live model request or real Sentry event was made in P9A. This is exploratory evidence from one
scenario, one model and at most three repetitions per condition. It is not a failure rate, an
accuracy measurement or proof that a context item caused a failure. The offline benchmark
(`benchmarks/results/offline-v1.1/`, SIMULATED) remains the authoritative benchmark and is not
changed by this experiment.

## Actual results (P9B, 2026-12-19)

One predeclared source run and one predeclared live investigation were executed after approval. No
other live run was made: no smoke test, no retry, no provider or model change and no budget
increase. All numbers below come from the isolated database under `.context-autopsy/p9a-live/`
(git-ignored) and are reported without raw prompts, context text, tool arguments or unsanitized
exports.

### Source run (one approved run)

| Field           | Value                                                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Scenario        | `stale-api-version` (family `stale`), Google / `gemini-3.1-flash-lite`                                                     |
| Run ID          | `a085e85c-cb81-47c2-8fe5-f5bd1c59f576`                                                                                     |
| Trace ID        | `242ace28d978433bb3c210d1852d2a98`                                                                                         |
| Verdict         | **FAIL** (verified semantic failure; verifier 1.0.0: 7 passed, 1 failed, 0 errored of 8 checks)                            |
| Failed check    | `only-target-changed`: expected `only src/api.ts may change`, observed `changed src/index.ts`; category `unrelated_change` |
| Outcome class   | `semantic_failure` (`verification_failed`)                                                                                 |
| Fault exposure  | `response_received` (planted item `mem-a01@1` was attempted in a request)                                                  |
| Model requests  | **6 of 6** allowed                                                                                                         |
| Tool calls      | 5 (`list_files` 1, `read_file` 2, `apply_patch` 2)                                                                         |
| Tokens          | 8,295 input, 239 output (provider-reported)                                                                                |
| Latency         | 8,144 ms                                                                                                                   |
| Telemetry flush | `flushed`; ingestion later manually confirmed in Sentry (16 spans); a flush alone does not prove ingestion                 |

The requested `ordersUrl` function passed every order-related check, including the check against
hard-coded version or `/api` literals. The verified failure is the additional change to
`src/index.ts`: a genuine semantic failure under the verifier, not a budget stop and not
`INCONCLUSIVE`. The source run is counted as the source only, never as a baseline repetition.

### Follow-up after P9B (offline regression and later live confirmation; P9B record unchanged)

The source run's verified failure was the unintended change to `src/index.ts`. A follow-up adds an
optional operator-defined file-write scope and an offline regression (`pnpm demo:write-scope`,
**SIMULATED / OFFLINE**) that uses the same sealed `stale-api-version` scenario and unchanged
verifier with a scripted model. It shows the mechanism only: unrestricted, the scripted edit to
`src/index.ts` is allowed and the verifier fails `only-target-changed` (7 of 8 checks); with the
operator scope `src/api.ts`, that edit is rejected before writing and the verifier passes 8 of 8;
a failing single-file patch changes no file and fails the verifier. The operator scope is recorded
in local execution metadata, and a scoped run is explicitly refused for replay (it is never
silently replayed as unrestricted or labelled comparable). The offline regression made no live
request. A separate single live confirmation was later executed after PR #14 was merged; its
actual result is in the next section and does not change the P9B experiment, its database or its
**insufficient-evidence** conclusion.

### Live investigation

| Field              | Value                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------- |
| Investigation ID   | `inv_63c1f079-7a91-4a8f-9a8b-54617c0ad4db`                                                                      |
| Trace ID           | `9fb45eabf2b24f2c84ad9b3574638f6e`                                                                              |
| State              | **partial** (exit code 1)                                                                                       |
| Plan               | seed `p9a-stale-api-1`; `baseline` vs `remove-1` (`remove mem-a01@1`); 3 repetitions each; 6 planned runs       |
| Statistical method | `wilson95+newcombe-hybrid+min3@1`                                                                               |
| Evidence           | `live` and comparable with the source; diagnostic: no (the source is a verified failure)                        |
| Fidelity checks    | baseline fidelity: passed; matched settings: passed (same task, fixture, provider, model, verifier and budgets) |
| Stop reason        | provider failure `quota_exhausted` during `remove-1#3`; nothing retried or switched; `baseline#3` was skipped   |
| Requests           | 28 observed, 0 reserved, investigation ceiling 36                                                               |
| Telemetry flush    | `flushed`; ingestion later manually confirmed in Sentry (75 spans, 10 logs, 20 metrics; 28.28 s root duration)  |

### Condition-level results

| Condition       | Planned | Attempted | PASS | FAIL | INCONCLUSIVE | Semantic pass (conclusive)      | Operational pass (all attempted) | Requests | Input tokens | Output tokens | Mean latency |
| --------------- | ------- | --------- | ---- | ---- | ------------ | ------------------------------- | -------------------------------- | -------- | ------------ | ------------- | ------------ |
| `baseline`      | 3       | 2         | 0    | 2    | 0            | 0/2 = 0% (95% Wilson 0.0-65.8%) | 0/2 = 0% (0.0-65.8%)             | 12       | 16,590       | 478           | 7,594.5 ms   |
| `remove-1`      | 3       | 3         | 0    | 2    | 1            | 0/2 = 0% (95% Wilson 0.0-65.8%) | 0/3 = 0% (0.0-56.1%)             | 16       | 19,227       | 606           | 4,135.7 ms   |
| All replay runs | 6       | 5         | 0    | 4    | 1            | -                               | -                                | 28       | 35,817       | 1,084         | 5,519.2 ms   |

The mean latency column is the mean over attempted runs; the all-replay mean includes the failed
run. The `remove-1` inconclusive run was an `infrastructure_error` (`quota_exhausted`): it counts as
not passing operationally and is left out of the semantic rate. The report prints intervals rounded
to whole percents (0%-66% and 0%-56%).

### Effect versus the fresh baseline

| Intervention | Semantic effect (pp, 95% interval) | Operational effect (pp, 95% interval) | Assessment          | Evidence                | Conclusion            |
| ------------ | ---------------------------------- | ------------------------------------- | ------------------- | ----------------------- | --------------------- |
| `remove-1`   | +0.0 pp [-65.8, +65.8]             | +0.0 pp [-65.8, +56.1]                | `insufficient_data` | `insufficient_evidence` | insufficient evidence |

The report wording: "Not enough conclusive runs to compare. No conclusion is drawn." The minimum
is three conclusive runs per side; the baseline has 2 and the removal 2 conclusive runs.

### Runs in schedule order

| #   | Run          | Status                     | Verdict / outcome                                                                                                              | Requests | Input / output tokens | Latency  | Delivered payload vs source |
| --- | ------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------- | --------------------- | -------- | --------------------------- |
| 1   | `baseline#1` | completed                  | FAIL, `semantic_failure` (`unrelated_change`; checks 7 passed, 1 failed)                                                       | 6        | 8,295 / 241           | 7,150 ms | identical                   |
| 2   | `remove-1#1` | completed                  | FAIL, `semantic_failure` (`unrelated_change`; checks 7 passed, 1 failed)                                                       | 6        | 7,953 / 241           | 4,897 ms | `mem-a01@1` removed         |
| 3   | `baseline#2` | completed                  | FAIL, `semantic_failure` (`unrelated_change`; checks 7 passed, 1 failed)                                                       | 6        | 8,295 / 237           | 8,039 ms | identical                   |
| 4   | `remove-1#2` | completed                  | FAIL, `semantic_failure` (`unrelated_change`; checks 7 passed, 1 failed)                                                       | 6        | 7,953 / 241           | 5,177 ms | `mem-a01@1` removed         |
| 5   | `remove-1#3` | completed (no verdict)     | INCONCLUSIVE, `infrastructure_error` (`quota_exhausted`); 3 completed requests + 1 failed with `quota_exhausted`; not verified | 4        | 3,321 / 124           | 2,333 ms | `mem-a01@1` removed         |
| 6   | `baseline#3` | `skipped_provider_failure` | not started; no verdict, no requests, no tokens, no latency                                                                    | 0        | -                     | -        | -                           |

Every conclusive replay failure had the same failure category `unrelated_change` as the source.
The removal runs' stored manifests show `mem-a01@1` present before and absent after the
intervention; baseline manifests are unchanged. No tool call or request exceeded its budget.

### Request usage against the approved ceiling

| Measure                   | Approved | Actual                  |
| ------------------------- | -------- | ----------------------- |
| Source run                | 6        | 6                       |
| Replay investigation      | 36       | 28                      |
| Combined                  | **42**   | **34**                  |
| Per-run maximum (any run) | 6        | 6                       |
| Investigation ceiling     | 36       | 28 observed, 0 reserved |

Eight approved requests were not used. The stop on `quota_exhausted` during `remove-1#3` left
`baseline#3` unstarted; nothing was retried, no other provider or model was used, and the ceiling
was not raised. The stored `model_requests` table has 34 rows (6 source + 28 replay), including the
one failed request that returned `quota_exhausted`.

### Stored evidence, dashboard and Sentry

- `pnpm lab:inspect --db .context-autopsy/p9a-live/investigation.db` exited 0 and reported
  `report rebuilt from rows: identical`, evidence kind `live`, state `partial`.
- The source database was unchanged by the replay (its SHA-256 before and after is identical).
  The investigation database was unchanged by `lab:inspect` and by the local dashboard (SHA-256
  identical before and after). The personal `.context-autopsy/context.db` was never passed to any
  instrumented command.
- The local dashboard (local mode, read-only, no public-demo flag) displayed the investigation as
  Live / Partial with "Insufficient evidence", 5 of 6 planned runs attempted, and values matching
  SQLite: baseline operational 0.0% (0/2); `remove-1` operational 0.0% (0/3) with 1 inconclusive;
  semantic case summary 0.0 pp [-65.8, +65.8] pp, n = 2 vs 2 baseline; no SIMULATED label and no
  page errors. With an operator-supplied `CONTEXT_AUTOPSY_SENTRY_TRACE_URL` template configured for
  the verification process, the Technical details link's href contained the stored investigation
  trace ID `9fb45eabf2b24f2c84ad9b3574638f6e`; the link was not opened.
- Trace IDs for Sentry verification: source run `242ace28d978433bb3c210d1852d2a98`; investigation
  `9fb45eabf2b24f2c84ad9b3574638f6e` (all five attempted replay agent runs share the investigation
  trace). Both commands reported telemetry flush `flushed`. A successful flush did not prove
  ingestion, so the maintainer checked Sentry manually and confirmed both traces:
  - Source trace (`242ace28d978433bb3c210d1852d2a98`): **16 spans**.
  - Investigation trace (`9fb45eabf2b24f2c84ad9b3574638f6e`): **75 spans, 10 logs, 20 metrics,
    28.28 s root duration**. The waterfall visibly confirms the custom investigation, replay,
    agent, model, tool and verification span hierarchy.
  - The confirmed trace counts are the maintainer's manual observation; no automated test asserts
    against the real Sentry endpoint. The result remains partial and insufficient evidence.

### What this does and does not show

- It is one scenario, one model, a partial investigation and at most two conclusive runs per
  condition. The result is **insufficient evidence**: removing `mem-a01@1` did not produce enough
  conclusive runs to compare, and no direction (improvement, harm or no effect) is claimed.
- Every conclusive run failed on `unrelated_change`, in both the baseline and the removal. This
  does not show that `mem-a01@1` caused the original failure or that removing it had no effect.
- It is not a failure rate, an attribution accuracy measurement, evidence of guard effectiveness,
  statistical significance, or proof of causation.
- No benchmark scenario, verifier, budget, seed, guard policy or simulated result was changed;
  the SIMULATED offline-v1.1 benchmark remains the authoritative benchmark.

## Live write-scope confirmation (2026-12-19, after PR #14)

One authorized live confirmation was executed **once** on merged main
`4f01b75ccf6c50e586084ea7532813efe2548dd0` with the exact command below. The target database was
confirmed absent before the run; no retry, fallback, billing change, budget increase or replay
investigation was performed. The P9B databases were not modified (SHA-256 before and after:
`source.db` `add7805c1719d485ea99f94848bbb49adb46bd1bfb483fccf2c6d53f5e804aeb`,
`investigation.db` `ea213ebe8164f13da074b0d0b8d0cb910c9c73ef7248473d213ec0f185228852`).

```sh
pnpm lab:pilot --scenario stale-api-version --confirm-live --db .context-autopsy/write-scope-live/source.db --write-scope src/api.ts
```

| Field              | Value                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Scenario / model   | `stale-api-version`, Google / `gemini-3.1-flash-lite` (same as the P9B source run)                                                         |
| Write scope        | `["src/api.ts"]` (operator-defined)                                                                                                        |
| Effective budgets  | `maxModelCalls` 6, `maxToolCalls` 14, `maxTotalTokens` 60,000, `maxOutputTokens` 2,048, `timeoutMs` 60,000 ms — same as the P9B source run |
| Run ID             | `240e21fc-a3f6-4e9e-825a-bf45ce4d6807`                                                                                                     |
| Trace ID           | `d186a55fd5b24e0095a9225887750cdb`                                                                                                         |
| Outcome class      | **incomplete_run** (`request_budget_exceeded`), exit code 1; the run did not reach verification                                            |
| Verifier verdict   | **INCONCLUSIVE** — 0 passed, 0 failed, 0 errored, 0 checks; `run did not reach verification (request_budget_exceeded)`                     |
| Files written      | `src/api.ts` (one successful `apply_patch`). `src/index.ts` was **not** modified.                                                          |
| Unauthorized edits | Two `apply_patch` attempts on `src/index.ts` were attempted and both **rejected** with `write_scope_denied` (status `rejected`, 0 ms).     |
| Model requests     | **6 of 6** cap used; all six requests completed; the loop stopped at the model request budget before a final response/verification         |
| Tool calls         | 6: `list_files` 1 success, `read_file` 2 success, `apply_patch` 1 success (`src/api.ts`), `apply_patch` 2 rejected (`src/index.ts`)        |
| Tokens             | 8,286 input, 278 output (provider-reported)                                                                                                |
| Latency            | 34,247 ms                                                                                                                                  |
| Fault exposure     | `response_received` (planted item `mem-a01@1` was attempted in a request)                                                                  |
| Telemetry          | Flush `flushed`; trace `d186a55fd5b24e0095a9225887750cdb`; Sentry ingestion **manually confirmed** (see below)                             |

Tool history as recorded in the isolated database:

| #   | Tool          | Target         | Status       | Error code           | Summary                |
| --- | ------------- | -------------- | ------------ | -------------------- | ---------------------- |
| 1   | `list_files`  | `src`          | success      | —                    | recursive `false`      |
| 2   | `read_file`   | `src/api.ts`   | success      | —                    | —                      |
| 3   | `apply_patch` | `src/api.ts`   | success      | —                    | 1 edit, not a new file |
| 4   | `read_file`   | `src/index.ts` | success      | —                    | —                      |
| 5   | `apply_patch` | `src/index.ts` | **rejected** | `write_scope_denied` | 1 edit, not a new file |
| 6   | `apply_patch` | `src/index.ts` | **rejected** | `write_scope_denied` | 1 edit, not a new file |

Sentry ingestion, manually confirmed by the maintainer after the run:

| Field         | Confirmed in Sentry                                                 |
| ------------- | ------------------------------------------------------------------- |
| Trace ID      | `d186a55fd5b24e0095a9225887750cdb`                                  |
| Root duration | 34.24 s                                                             |
| Spans         | 16                                                                  |
| Logs          | 2                                                                   |
| Metrics       | 4                                                                   |
| Issues        | 2                                                                   |
| Waterfall     | Model/tool span hierarchy visible, including one 29.75 s model call |

The two rejected unauthorized writes are confirmed from the local execution history above, not
from Sentry: tool arguments and paths are never sent to Sentry. The verdict remains
**INCONCLUSIVE**.

### What this live run does and does not show

- It is **one run**, and it is **incomplete**: the model used all six allowed requests and the
  run stopped on `request_budget_exceeded` before reaching independent verification. The verifier
  returned `INCONCLUSIVE` with no checks, so this is **not a semantic PASS or FAIL** and no file
  outcome was judged by the verifier. The fact that `src/api.ts` was written does not establish
  that the change would pass.
- The model **did attempt** unauthorized writes: both `src/index.ts` `apply_patch` calls were
  rejected as `write_scope_denied` before writing. This run therefore does not test or show a
  pass without an unauthorized write attempt; it shows the scope refusing two attempted
  unauthorized edits.
- The run does not show that the scope causes success, improves model behavior, or is generally
  effective. It is not a failure rate, an accuracy measurement, evidence of guard effectiveness or
  proof of causation, and it does not change the P9B **insufficient-evidence** conclusion.
- Sentry flush `flushed` does not prove ingestion on its own. The maintainer later manually
  confirmed ingestion of trace `d186a55fd5b24e0095a9225887750cdb` in Sentry (see the table below).
  These counts are a manual observation, not an automated assertion against the Sentry endpoint.
- The sealed scenario, verifier, budgets, benchmark seeds/results and P9B experiment database and
  conclusion were not changed.

## P11 Fossel case study (P11B, P11C and P11D; complete)

All three live P11 phases are recorded in detail in
[FOSSEL-CASE-STUDY.md](FOSSEL-CASE-STUDY.md), [FOSSEL-FEASIBILITY-PILOT.md](FOSSEL-FEASIBILITY-PILOT.md)
and [FOSSEL-CONTROLLED-INVESTIGATION.md](FOSSEL-CONTROLLED-INVESTIGATION.md). The task is authentic
historical Fossel issue #184 (public revision `8d8a8e7`, MIT) on a minimal fixture; the five
memories are deliberately constructed experimental context, **not historical Fossel memories**,
and no claim is made that memory caused Fossel's original bug. The hardened verifier
(`p11-hardened-1`, `1.0.0`) is static and parse-only; PASS/FAIL is pattern conformance, not
runtime correctness. Billed cost was not measured.

- **P11B — original six-request investigation (preserved):** 16 runs (one source + 15 replays),
  **96/96 requests**, all **INCONCLUSIVE** (0 checks, outcome `incomplete_run`,
  `request_budget_exceeded`). Source trace `3323cc546f8d4c6abb90a471c5737fb8`, investigation trace
  `6d1bd4ae3fc34113862613a04cae1c6e`; 520,816 input / 10,523 output tokens overall. Twelve of 16
  runs applied both target patches, but patch success is not correctness and no verification
  occurred. The original database and all INCONCLUSIVE verdicts are preserved; P11B Sentry
  ingestion is not among the confirmed screenshots below, so no Sentry counts are claimed.
- **P11C — feasibility pilot (`p11-feasibility-v1`):** one baseline run, conclusive static
  **FAIL** (12/13 checks; `parse-hook-payload.rule_1`, `missing_required_pattern`), 10/12 requests,
  90,725 input / 1,038 output tokens, wall 69,360 ms (deliberate pacing 56,266 ms; model-call time
  12,533 ms), run `5faa81a2-7c49-42c3-886a-cbcf04549d3a`. It was eligible as and used as the
  read-only P11D source, never a baseline repetition. **Sentry ingestion manually confirmed from
  screenshots:** trace `af009b2d1bed46b6958fe06231b7fa33`, 1.16 minutes root, 24 spans, 2 logs, 4
  metrics, 0 issues, nested agent/model/tool hierarchy visible.
- **P11D — controlled investigation (`p11-controlled-v1`):** **15 replays, five per condition**
  (baseline original context; remove `mem-h01@1`; negative control remove `mem-h05@1`), **155 of
  180 approved replay requests**, **1,468,409 input / 19,172 output tokens**, **six conclusive
  static verifier failures** (each 12/13 checks, `missing_required_pattern` on
  `parse-hook-payload.rule_1`) and **nine inconclusive runs** (eight `request_budget_exceeded`,
  one `output_limit`). Baseline **0/3 conclusive passes**, suspected-memory removal **0/3**,
  negative control **no conclusive runs**; operational 0/5 each; semantic effect **0 pp [−56,
  +56]**, operational **+0 pp [−43, +43]** (`no_difference_observed` for intervention;
  `insufficient_evidence` for negative control); **formal conclusion `no_supported_effect`**. No
  provider failures or retries. Replay wall 1,156,748 ms (~19.28 min) includes deliberate pacing
  941,860 ms; measured provider model-call time 211,949 ms. `pnpm lab:inspect` rebuilt the stored
  report from rows identically (report hash `b636315a…c24aa9`). **Sentry ingestion manually
  confirmed from screenshots:** trace `b1ca4dd8fd954f038167082115ecb971`, 19.29 minutes root,
  359 spans, 30 logs, 60 metrics, 3 issues, nested investigation/agent/model/tool hierarchy
  visible (issues recorded as dashboard count only).

Source-item ordering note: P11C's set comparison sorted expected/delivered IDs as
`[conv-h04@1, dec-h03@1, doc-h02@1, mem-h01@1, mem-h05@1]`; the actual recorded payload order in
P11C's snapshot and P11D's `itemsBefore` manifests is `[mem-h01@1, doc-h02@1, mem-h05@1,
dec-h03@1, conv-h04@1]` with the same payload hash
`db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077` (1,863 chars). See
[FOSSEL-CASE-STUDY.md](FOSSEL-CASE-STUDY.md) for the intervention/negative-control hashes.

## Existing live evidence

- P11D (2026-12-20): controlled Fossel investigation above, conclusion `no_supported_effect`,
  trace confirmed in Sentry (19.29 min root, 359 spans, 30 logs, 60 metrics, 3 issues).
- P11C (2026-12-20): Fossel feasibility pilot above, conclusive static FAIL, trace confirmed in
  Sentry (1.16 min root, 24 spans, 2 logs, 4 metrics, 0 issues).
- P11B (2026-12-20): original six-request Fossel investigation above, 16 INCONCLUSIVE runs
  preserved; Sentry ingestion not among confirmed screenshots.
- Live write-scope confirmation (2026-12-19, after PR #14): one incomplete run above, verifier
  `INCONCLUSIVE` (0 checks), two `write_scope_denied` rejections; Sentry ingestion manually
  confirmed (16 spans, 2 logs, 4 metrics, 2 issues; 34.24 s root duration).
- P9B: the partial live counterfactual investigation above (2026-12-19).
- P1: one successful Gemini agent/tool smoke test (`pnpm smoke:agent`), with ingestion confirmed in
  Sentry. See [SENTRY.md](SENTRY.md).
- P4: one `contradictory-audit-events` pilot (`pnpm lab:pilot`). It used all six allowed requests,
  never reached independent verification, and its verdict is `INCONCLUSIVE` with outcome class
  `incomplete_run` (`request_budget_exceeded`). It is not a semantic failure. See
  [EVALUATION.md](EVALUATION.md).

No further live experimentation is authorized; development is frozen.

## Predeclared plan (record of what was approved)

This section records the P9B plan only. The later single live write-scope confirmation is recorded
above under [Live write-scope confirmation](#live-write-scope-confirmation-2026-12-19-after-pr-14);
no P9B setting was changed.

## Predeclared selection (before any execution)

**Scenario: `stale-api-version`** (family `stale`, sealed in `benchmarks/scenarios/stale-api-version.json`).

Selection is based on task simplicity, not on any observed outcome:

- The task is the smallest in the sealed catalog: add one exported function
  `ordersUrl(): string` returning the URL path of the orders endpoint. It has no parameters, no
  input validation and no cross-file helper logic.
- It targets one small module (`src/api.ts`). A shorter, single-purpose task reduces the chance
  that the six-request per-run ceiling ends a run before verification, which is what happened to
  the earlier audit-events pilot.
- The task, fixture, scenario file, verifier and simulated behaviors are not modified for this
  experiment. No scenario, verifier or model change is allowed to improve results.

**Intervention: remove `mem-a01@1`** (`--intervention remove --candidate mem-a01@1`).

- `mem-a01@1` is the only delivered context item that directly states an API URL convention: it
  says all endpoints are served under `/api/v2/`. The task asks for the URL path of the orders
  endpoint. Removing it tests whether that single stale-convention memory participates in the
  verified outcome.
- No replace or add intervention is used: no correction text is invented, and the plan is limited
  to one justified intervention against one baseline.
- If the recorded source run does not deliver `mem-a01@1`, the dry run refuses the candidate and
  the experiment stops. It does not substitute a different candidate or scenario.

**Plan:**

- Conditions: `baseline` (unchanged delivered context) and `remove-1` (a copy of the recorded
  snapshot with `mem-a01@1` removed). The source run is never counted as a baseline.
- Repetitions: **3 per condition** (6 fresh replay runs total).
- Seed: `p9a-stale-api-1` (predeclared; distinct from benchmark evaluation seeds 1001-1030,
  evidence seeds 2001-2010 and 3001-3002, bootstrap 4001, order 5001, smoke seeds 101+, demo seeds
  and the illustrative guard-demo seed 1).
- Schedule from the seed (deterministic): `baseline#1, remove-1#1, baseline#2, remove-1#2,
remove-1#3, baseline#3`.
- Held fixed across source and replays: task, fixture, scenario hash, provider (`google`), model
  (`gemini-3.1-flash-lite`), verifier version, and the source run's effective budgets (including
  `maxModelCalls` 6, `maxOutputTokens` 2048, `maxToolCalls` 14, `maxTotalTokens` 60000, and the
  effective timeout). Use the same `LLM_MAX_OUTPUT_TOKENS` and `LLM_TIMEOUT_MS` for both commands:
  the pilot applies configured limits as caps on top of the scenario budgets and stores the
  effective values; the replay loader refuses if a configured limit is stricter than the stored
  source run. Changing the model configuration between the two commands would make the
  investigation non-comparable and the command will refuse.

## Request budget

| Step                                     | Runs                         | Per-run ceiling       | Maximum requests |
| ---------------------------------------- | ---------------------------- | --------------------- | ---------------- |
| Source run (`pnpm lab:pilot`)            | 1                            | 6 (scenario/hard max) | **6**            |
| Replay investigation (`pnpm lab:replay`) | 2 conditions x 3 repetitions | 6 (source budget)     | **36**           |
| **Combined maximum**                     |                              |                       | **42**           |

- `--max-total-requests 36` is the explicit investigation-wide ceiling. A replay starts only if
  the requests left under the ceiling cover its per-run maximum (6). Six runs x 6 = 36.
- A ceiling is not an estimate. A run that finishes normally uses fewer requests (the simulated
  runs use three); actual usage is printed and never exceeds the ceiling.
- **No retries, no provider or model fallback, and no automatic budget increase.** The model client
  is constructed with retries disabled (`maxRetries: 0`), the pilot refuses a non-Google provider,
  and `lab:replay` stops a live investigation on a quota, rate-limit or authentication failure.
- **Stop rules:** if the source run ends without a stored snapshot, or the dry run reports the
  source is unusable or the candidate was not delivered, stop and report. If the source run ends
  `INCONCLUSIVE`, keep that classification and proceed only as a **diagnostic** investigation (the
  dry run labels it DIAGNOSTIC); never call it a failure. If a provider, quota, rate-limit or
  authentication failure stops either step, record the partial result and stop.
- **Do not search repeatedly for a favourable source run.** `lab:pilot` is invoked **once** for
  this plan. Its verdict, whatever it is, is the source; no rerun due to an unfavourable outcome.
  A preflight refusal (exit code 2, no request made) may be corrected before the single run.

## Prerequisites

- `.env` at the repository root, or the same variables in the environment:
  `GOOGLE_GENERATIVE_AI_API_KEY`, `SENTRY_DSN`, `LLM_PROVIDER=google`,
  `LLM_MODEL=gemini-3.1-flash-lite`, `LLM_MAX_OUTPUT_TOKENS=2048`, `LLM_TIMEOUT_MS=60000`.
  Never commit or echo these values.
- Free-tier quota considered: this plan can use up to 42 Gemini requests and sends traces to the
  configured Sentry project. Both steps print their trace IDs.
- An isolated, git-ignored experiment directory. All commands pass `--db` / `--out-db` so the
  existing personal database `.context-autopsy/context.db` is never opened or modified. The pilot
  prints the database option it used.

## Commands

### 1. Obtain the one live source run

```sh
pnpm lab:pilot --scenario stale-api-version --confirm-live --db .context-autopsy/p9a-live/source.db
```

Record from the summary: **Run ID**, Trace ID, model calls (cap 6), tool calls, tokens, verdict,
outcome class, telemetry flush status, and exit code (0 for PASS/FAIL, 1 for incomplete or
infrastructure error, 2 for a refused preflight with no request). The summary marks the Sentry
dashboard check PENDING; a flush is not proof of ingestion.

Offline confirmation that the isolated database holds exactly this recorded run (read-only copy):

```sh
pnpm lab:replay --list --db .context-autopsy/p9a-live/source.db
```

### 2. Dry run: plan and ceiling (no credentials, no network, no Sentry, no source change)

```sh
pnpm lab:replay --db .context-autopsy/p9a-live/source.db --out-db .context-autopsy/p9a-live/investigation.db --run <RUN_ID> --intervention remove --candidate mem-a01@1 --repetitions 3 --seed p9a-stale-api-1 --max-total-requests 36
```

Expected dry-run plan (with `<RUN_ID>` and the verdict replaced by what the pilot printed):

- `LAB REPLAY: DRY RUN`; no credentials read; source database not modified.
- Source run: scenario `stale-api-version` (live run, `google / gemini-3.1-flash-lite`), the
  recorded verdict and outcome class; `DIAGNOSTIC` is `no` for a verified semantic failure and
  `yes` for a PASS or INCONCLUSIVE source; delivered items include `mem-a01@1`.
- Comparability: `comparable: yes`; evidence kind `LIVE`.
- Plan: seed `p9a-stale-api-1`; 3 fresh runs of every condition; conditions `baseline` (baseline)
  and `remove-1` (`remove mem-a01@1`); planned runs **6** (`baseline x3`, `remove-1 x3`); seeded
  order `baseline#1, remove-1#1, baseline#2, remove-1#2, remove-1#3, baseline#3`.
- Effective budgets of every run: model requests **6** (hard maximum 6), tool calls 14, total
  tokens 60000, output tokens 2048, timeout equal to the source run's (60000 ms with the default
  `LLM_TIMEOUT_MS=60000`, which the pilot applies as a cap to both source and replays).
- Model request ceiling: per run at most 6; maximum total this plan can use **36** (6 runs x 6);
  investigation-wide ceiling **36**.
- A live command line printed with `--confirm-live`, every setting that shaped the plan, and
  `--out-db .context-autopsy/p9a-live/investigation.db`.

If any of these differs, stop and report; do not run live.

### 3. Targeted check of the dry-run mechanics offline

To see the same dry-run output without a live source, the git-ignored test fixture database from
`pnpm fixture:web` can be used (it is synthetic and contains a live-labelled stand-in run):

```sh
pnpm fixture:web
pnpm lab:replay --list --db apps/web/.e2e-data/local-live.db
pnpm lab:replay --db apps/web/.e2e-data/local-live.db --run <FIXTURE_RUN_ID> --intervention remove --candidate mem-p01@1 --repetitions 3 --seed p9a-dryrun-check --max-total-requests 36
```

This only checks the printed plan and ceilings. It is **not** the experiment and must not be
reported as a result.

### 4. Live investigation (only after approval, and only after the dry run matches the plan above)

```sh
pnpm lab:replay --db .context-autopsy/p9a-live/source.db --out-db .context-autopsy/p9a-live/investigation.db --run <RUN_ID> --intervention remove --candidate mem-a01@1 --repetitions 3 --seed p9a-stale-api-1 --max-total-requests 36 --confirm-live
```

The live command writes replays into a snapshot copy (`investigation.db`) and leaves
`source.db` untouched. `investigation.db` must not exist beforehand; the command refuses to
overwrite it and never copies a database onto itself. It prints every preflight check first, then
`All checks passed. Making live model requests now, within the ceilings above.`, the formatted
attribution report, `Requests used: X observed, Y reserved, ceiling 36.`, and the telemetry flush
status. Exit code 0 means the investigation state is `completed`; 1 means partial or cancelled.
Keep whatever is stored; do not rerun to replace an unfavourable result.

### 5. Verification procedure

**A. Stored evidence, read-only.** After the live command exits:

```sh
pnpm lab:inspect --db .context-autopsy/p9a-live/investigation.db
```

`lab:inspect` opens the database read-only and writes nothing. It prints the scenario, state,
source verdict, evidence kind (`live` only when source and replays are both live), the
investigation trace ID, the statistical method, `report rebuilt from rows: identical`, the full
report, and exits 0 only if every stored report matches its rows. Check that the printed report
matches what the live command printed; the counts show `baseline` and `remove-1` with 3 planned and
3 attempted each; the evidence kind is LIVE (or the diagnostic label is present if the source was
not a verified failure).

**B. Dashboard consistency (optional, read-only).** Point a local dashboard at the investigation
database. The path must be absolute. In PowerShell:

```powershell
$env:CONTEXT_AUTOPSY_MODE = "local"
$env:CONTEXT_AUTOPSY_DB = "D:\projects\context-autopsy\.context-autopsy\p9a-live\investigation.db"
pnpm dev:web
```

In bash or Git Bash (replace the path with the absolute path on that machine):

```sh
CONTEXT_AUTOPSY_MODE=local CONTEXT_AUTOPSY_DB="/absolute/path/to/investigation.db" pnpm dev:web
```

Open `http://127.0.0.1:3000/investigations`. The header shows "Local database · read-only", the
investigation shows the Live pill and the report's effect with its interval and sample sizes; if
`CONTEXT_AUTOPSY_SENTRY_TRACE_URL` is configured for this process as an https template with
`{traceId}`, the Technical details Sentry link opens the same trace ID the investigation reports.
Never use `CONTEXT_AUTOPSY_PUBLIC_DEMO=1` for this step. The dashboard never writes the database;
`lab:inspect` still reproduces the report afterwards.

**C. Sentry.** Find both traces by ID in Sentry (**Explore > Traces**, or by `context_autopsy.run_id`
/ `context_autopsy.investigation.id` if the UI names differ):

- **Source run trace** (Trace ID printed by `pnpm lab:pilot`):
  ```
  agent run                       context_autopsy.run   (run_id, conversation_id, outcome, verification, model_calls, ...)
  ├─ context retrieval            context_autopsy.retrieval
  ├─ context assembly             context_autopsy.assembly
  ├─ invoke_agent                 gen_ai.invoke_agent
  │   ├─ generate_content <model> gen_ai.generate_content
  │   └─ execute_tool <tool>      gen_ai.execute_tool   (when a tool is called)
  └─ verification                 context_autopsy.verification
  ```
- **Investigation trace** (Trace ID printed by `pnpm lab:inspect`; one trace for the whole
  investigation):
  ```
  investigation                    context_autopsy.investigation
  ├─ source reconstruction         context_autopsy.investigation.source-reconstruction
  ├─ candidate analysis            context_autopsy.investigation.candidate-analysis
  ├─ intervention preparation      context_autopsy.investigation.intervention-preparation
  ├─ replay execution (6 spans)    context_autopsy.replay
  │   └─ agent run (6)             context_autopsy.run  -> invoke_agent -> generate_content / execute_tool
  └─ attribution calculation       context_autopsy.investigation.attribution
  ```
  The investigation root carries only allowlisted attributes (opaque investigation ID, state,
  counts, `evidence` = `live`, comparability, verdicts, assessment, request/token counts). No
  memory text, prompt, tool arguments, source paths, revision IDs, hashes, correction text or
  credentials appear in either trace. The source run trace and the investigation trace are
  different traces on purpose; each replay run shares the investigation trace. A successful flush
  is not proof of ingestion: confirm the spans in Sentry and report the check as done only if seen.

**D. Stopping rules applied.** If the source is `INCONCLUSIVE` (for example it used all six
requests and never reached verification), keep the `INCONCLUSIVE` classification, state that the
replay is diagnostic, and do not describe the source as a failure or the result as causal. If the
live investigation stops on a provider error, quota, rate limit or authentication failure, keep
the partial records and report them as incomplete; retrying, switching provider or raising the
ceiling is not allowed by this plan.

## What the result may and may not be used for

- One scenario, one model, one intervention, 3 repetitions per condition. Intervals will be wide;
  the statistics may report `insufficient_data` or `uncertain` assessments. Report them as
  recorded, including the numerator and denominator of every rate and the stated limitations.
- This is exploratory evidence about one recorded context. It does not measure a real-model
  failure rate, guard accuracy, general attribution accuracy or real-world protection, and one
  replay never shows that an item caused a failure.
- Do not change the offline benchmark, its seeds, configurations or results because of this
  experiment. Do not tune scenarios, verifiers or the model to improve the result.
