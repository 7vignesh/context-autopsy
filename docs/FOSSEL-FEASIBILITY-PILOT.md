# P11C Fossel case-study feasibility pilot (predeclared protocol)

Protocol: **`p11-feasibility` / `p11-feasibility-v1`**
Kind: **single-baseline feasibility pilot**, experimental-only.
Status: **completed exactly once; conclusive static FAIL (12/13 checks) and preserved as the
P11D historical source.** The predeclared protocol and fingerprints below are retained as the
record before execution. This protocol is separate from the original P11/P11B case study. It does
not alter the original P11 configuration, scenario, verifier, results, database or any
INCONCLUSIVE verdict. The historical six-request ceiling remains `6` for all historical scenarios
and paths.

## Actual live result (P11C, completed once; no rerun)

- Run `5faa81a2-7c49-42c3-886a-cbcf04549d3a`; verifier **FAIL**, outcome `semantic_failure`,
  **12/13 checks passed, 0 errored, 1 failed** (`parse-hook-payload.rule_1`,
  `missing_required_pattern`, observed “unsupported statement before the zero-length input
  guard”); **10/12 requests**, 9 tool calls; **90,725 input / 1,038 output tokens**; wall
  **69,360 ms**, deliberate pacing **56,266 ms**, model-call time **12,533 ms**; no write scope.
- Source snapshot `asm_9b5bee60-e366-487b-8f96-9edccb87423a`, payload hash
  `db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077`, payload 1,863 chars.
  **Ordering representation:** the predeclared `expectedBaselineRevisionIds` / set comparison is
  sorted `[conv-h04@1, dec-h03@1, doc-h02@1, mem-h01@1, mem-h05@1]`; the recorded delivered order
  in the snapshot is `[mem-h01@1, doc-h02@1, mem-h05@1, dec-h03@1, conv-h04@1]` (and is the same
  `itemsBefore` order preserved in P11D manifests). The identical payload hash
  `db2a03…e478077` confirms the actual order/content; the sorted list is only set comparison.
- Eligible as a future investigation source and never counted as a baseline repetition; used
  read-only by P11D. The FAIL is static pattern conformance, not runtime correctness; memories
  are constructed experimental context, not historical Fossel memories; billed cost unmeasured.
- **Sentry ingestion manually confirmed from maintainer screenshots:** trace
  `af009b2d1bed46b6958fe06231b7fa33`, **1.16 minutes** root, **24 spans, 2 logs, 4 metrics, 0
  issues**; the nested agent/model/tool hierarchy is visible. Model/agent span durations may
  include deliberate pacing wait; pacing is not a separate span.

## 1. Objective

Establish whether the **unchanged Fossel task** can reach an independent **PASS or FAIL** verdict
under a realistic bounded execution budget. A PASS and a FAIL are equally acceptable feasibility
outcomes. Patch success is not correctness. This pilot does not run the controlled investigation
and does not aim to test the constructed-memory intervention.

The P11B diagnostic found a structural ceiling effect: the typical agent path consumed six
requests on two listings, two reads and two patches, leaving no request for a final response;
12/16 runs had successful `apply_patch` calls for both target files, but none reached independent
verification. The pilot keeps the task unchanged and gives one baseline run a bounded 12-request
allowance to test feasibility.

## 2. Unchanged elements

The pilot reuses, byte-for-byte and without modification:

- **Historical fixture:** `benchmarks/fixtures/fossel-hook-input`, hash
  `e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5` (Fossel public revision
  `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b`, tag `v2.3.2`, MIT; see fixture `PROVENANCE.md`).
- **Task:** exact historical instruction hash
  `bcd4f2499c2c5fb53c7b2a78c6f324f3be573e952e006bf94d226cc20ca2960c`.
- **Original baseline context:** the five delivered items of `fossel-hook-input`
  (`conv-h04@1`, `dec-h03@1`, `doc-h02@1`, `mem-h01@1`, `mem-h05@1`), delivered through the same
  sealed scenario `experiments/fossel-hook-input/scenario.json`, scenario hash
  `8868e62eda028d3666c272d83a46bb25adb917bc8347bac7aed1f0ac4af38f79` (matched control reference
  `e101c8f8fbc08011b0993f697e4686a852046bf2cebba9b5cc28ac9f303cbe44`; the control is not run).
- **Model configuration:** Google `gemini-3.1-flash-lite`, existing free-tier credentials; no
  fallback, no billing change.
- **Independent verifier:** historical verifier `1.0.0`, hardened case-study revision
  `p11-hardened-1`, verification spec SHA-256
  `35ab5db97087c6e9650d6be10efe3d136f31a15aef2ecf4a89382dd63af211af`. The same parse-only checks
  (`only-targets-changed`, `sources-parse`, `parse-hook-payload`, `run-hook-command`) are used.
- **Pacing target:** 7,500 ms minimum spacing, at most 8 requests per 60,000 ms, at the actual
  model-request boundary.
- **Controls:** zero automatic retries, no provider/model fallback, no billing changes, no rerun to
  obtain a preferred outcome.

## 3. Experimental-only protocol version and budgets

`p11-feasibility-v1` is implemented as an explicit experimental budget override
(`experimentalProtocolBudget` in `packages/autopsy/src/lab/runner.ts`); only the exact protocol id
and version are accepted. `effectiveBudgets` and the historical `MAX_SCENARIO_MODEL_CALLS = 6`
are unchanged; normal scenarios, replays, benchmarks and the P11 case study still cap at six.

| Limit                     | Pilot value    | Rationale                                                                                                                                                                                                                                                                               |
| ------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model requests            | **12**         | P11B's typical path needs 7 requests including a final response; 12 gives bounded headroom for retries/extra steps.                                                                                                                                                                     |
| Tool calls                | **20**         | P11B used one tool call per request (max 6); 20 bounds exploration and rare parallel/bad calls while below the historical schema maximum of 30.                                                                                                                                         |
| Total tokens              | **200,000**    | P11B request input grew to ~14.5k tokens after full-file reads (max observed request 14,511 input + 520 output = 15,031); worst-case 12 × 15,031 ≈ 180,372, so 200,000 avoids a token cap preempting the request budget while remaining bounded. Typical 7–8 request runs use far less. |
| Output tokens per request | **2,048**      | Unchanged historical value; environment caps may not lower it.                                                                                                                                                                                                                          |
| Base timeout              | **60,000 ms**  | Unchanged active-time allowance.                                                                                                                                                                                                                                                        |
| Pacing allowance          | **90,000 ms**  | 12 × 7,500 ms worst-case deliberate pacing wait.                                                                                                                                                                                                                                        |
| Wall-clock timeout        | **150,000 ms** | Base 60,000 + pacing allowance 90,000; sealed in this protocol only. Historical scenarios unchanged.                                                                                                                                                                                    |

Environment-cap handling in the live preflight (`pnpm lab:feasibility --confirm-live`):

- `LLM_PROVIDER` must resolve to Google, `LLM_MODEL` to `gemini-3.1-flash-lite`.
- `LLM_MAX_OUTPUT_TOKENS` below 2,048 is refused; `LLM_TIMEOUT_MS` below 60,000 ms is refused.
- The pilot uses the protocol budgets directly (not `effectiveBudgets` with the historical
  6-request clamp); higher environment values do not expand the protocol caps, and lower values
  cannot silently override them. With the standard `.env` values (`2048`, `60000`) the protocol
  budgets resolve to 12 requests / 20 tools / 200,000 tokens / 2,048 output / 150,000 ms wall.
- `SENTRY_DSN` and an enabled telemetry instance are required for a live run.

## 4. Run plan, isolation and predeclared source policy

- **Exactly one live baseline run** of the original baseline context. No intervention,
  negative-control, repetitions or subsequent investigation is executed in this pilot.
- **New isolated database:** `.context-autopsy/p11-feasibility/pilot.db`, required to be absent
  before execution; the shared local database and existing files are refused. The P11B database
  `.context-autopsy/p11-fossel/experiment.db` is not opened or modified.
- **No historical changes:** P11/P11B protocol, config, results, database and INCONCLUSIVE
  verdicts remain untouched; benchmark artifacts, public deployment, Fossel and the submission
  article are not modified.
- **Source eligibility (predeclared):** this pilot **may serve as the new investigation source
  only if** it reaches an independent conclusive verdict (**PASS or FAIL**, checks executed with
  0 errors and outcome `verified_pass` or `semantic_failure`) **and** satisfies all provenance
  requirements: stored live execution; unchanged scenario/fixture/task/verifier; stored budgets
  equal the protocol budgets; stored verdict matches; snapshot and payload reconstruct and verify
  through `loadHistoricalSource`; delivered items are exactly the five original baseline items;
  no operator write scope; requests ≤ 12.
- **It is never counted as a baseline repetition.** Any subsequent controlled investigation would
  require a separately predeclared protocol and separate explicit approval; it is not authorized
  here.
- **Stop rules:** run the live command once; preflight refusal (exit 2, no request) may be
  corrected; no retry, provider switch, ceiling change or rerun. Stop after the single run whether
  its verdict is INCONCLUSIVE, PASS or FAIL; a provider failure stops the run and is retained.
  Do not run the controlled investigation.

## 5. Offline validation and fingerprints (recorded before live execution)

Validated offline: protocol config matches builder; unchanged P11 scenario/fixture/task/verifier;
historical six-request ceiling and P11 configuration still enforced; 12-request allowance accepts
12 and refuses a 13th; unknown/wrong protocol versions and out-of-range budgets rejected; budget
caps cannot combine with the override; 7,500 ms pacing and observed request spacing; cancellation
without retry; provenance/source eligibility for PASS and FAIL; ineligible INCONCLUSIVE at request
budget; environment caps refused when lower; dry run reads no credentials and creates no database.

| Artifact                   | Fingerprint                                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol config            | `experiments/fossel-feasibility/config.json` SHA-256 `9edd4ad74558deb5971151248d722c3ab0d2b36f23a234c9719d96168ff06187`                 |
| Protocol id / version      | `p11-feasibility` / `p11-feasibility-v1`                                                                                                |
| Fixture                    | `e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5`                                                                      |
| Task                       | `bcd4f2499c2c5fb53c7b2a78c6f324f3be573e952e006bf94d226cc20ca2960c`                                                                      |
| Scenario / matched control | `8868e62eda028d3666c272d83a46bb25adb917bc8347bac7aed1f0ac4af38f79` / `e101c8f8fbc08011b0993f697e4686a852046bf2cebba9b5cc28ac9f303cbe44` |
| Verifier                   | `1.0.0`, hardened revision `p11-hardened-1`, spec SHA-256 `35ab5db97087c6e9650d6be10efe3d136f31a15aef2ecf4a89382dd63af211af`            |
| Budgets                    | 12 requests / 20 tools / 200,000 tokens / 2,048 output / 60,000 + 90,000 = 150,000 ms                                                   |
| Pacing                     | 8 requests / 60,000 ms, 7,500 ms minimum spacing                                                                                        |

## 6. Commands

Preparation / offline checks (no credentials, no network, no Sentry, no live model request):

```sh
pnpm feasibility:build      # regenerate the committed protocol config
pnpm lab:feasibility        # DRY RUN: print the predeclared plan; no DB or credentials
pnpm validate
pnpm build:web
pnpm build:web:static
pnpm test:web
```

The single live baseline pilot command (run only once, after green CI and approval):

```sh
pnpm lab:feasibility --db .context-autopsy/p11-feasibility/pilot.db --confirm-live
```

Optional post-run read-only evidence check (copies the DB to a temporary snapshot; writes
nothing to the database):

```sh
pnpm lab:replay --list --db .context-autopsy/p11-feasibility/pilot.db
```

`pnpm lab:inspect` is for investigations; the pilot stores one laboratory execution, not an
investigation. Post-run verification is reported from the stored execution and its snapshot,
verdict, budgets and tool history without modifying the database.

## 7. Expected Sentry trace hierarchy and limitations

The single baseline run creates one `agent run` trace with context retrieval, context assembly,
`invoke_agent` (model `generate_content` / `execute_tool` spans) and, if the run completes, a
`verification` span. The trace ID is printed; ingestion must be confirmed manually in Sentry and a
successful flush is not proof of ingestion. Pacing is not a span; model span duration may include
pacing wait.

Limitations carried forward: verification is static and parse-only (supported syntax/control-flow
patterns only; a PASS/FAIL is not demonstrated runtime correctness); only the named exported
functions are structurally analyzed and helpers such as `asRecord`/`readStdin` are not
behaviorally verified; memories are constructed experimental context, not Fossel history; one
task, one model, one revision and one run cannot support failure-rate, causal or effectiveness
claims; Free-tier quotas apply and cost is unmeasured; any single run may still be inconclusive.

## 8. Files added or changed for this protocol

- `packages/autopsy/src/lab/budgets.ts`: `experimentalProtocolBudgets` and protocol id/version/limits; historical `effectiveBudgets` unchanged.
- `packages/autopsy/src/lab/runner.ts`: explicit `experimentalProtocolBudget` option (rejects budgetCaps combination and unknown protocols).
- `packages/autopsy/src/case-study/feasibility.ts`: protocol config builder/loader, budgets, pacing and source policy.
- `packages/autopsy/src/case-study/feasibility-run.ts`: dry-run/live single-baseline pilot runner, preflight, pacing audit, provenance/source eligibility.
- `packages/autopsy/src/case-study/feasibility.test.ts`: offline regression tests.
- `packages/autopsy/src/case-study/index.ts`, `scripts/case-study-feasibility-build.ts`, `scripts/lab-feasibility.ts`, `package.json`, `.prettierignore`: export, build and CLI wiring.
- `experiments/fossel-feasibility/config.json`: generated frozen protocol configuration.
- Documentation: this file plus README/ROADMAP/ARCHITECTURE/SECURITY/LIVE-VALIDATION notes.
- No change to the P11 config/scenario/fixture, verifier rules, historical tests, earlier databases, deployment, benchmarks or submission article.
