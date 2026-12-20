# P11D Fossel controlled counterfactual investigation (predeclared protocol)

Protocol: **`p11-controlled` / `p11-controlled-v1`** (experimental-only controlled investigation).
Status: **completed exactly once; formal conclusion `no_supported_effect`.** The predeclared
protocol and fingerprints below are retained as the record before execution; after the live
report the maintainer authorized documentation finalization and dependency-ordered PR merge
without changing results, protocol or verifier. This protocol is separate from P11/P11B and
P11C. It preserves the P11B experiment, all earlier INCONCLUSIVE verdicts, the completed P11C
feasibility pilot and all historical six-request limits and configurations.

## Actual live result (P11D, completed once; no rerun)

- Investigation `inv_7c88d9b9-cb1d-4f1b-9d3c-ee6dc1a62fee`, protocol
  `p11-controlled/p11-controlled-v1`, state `completed`, evidence `live`, source FAIL
  non-diagnostic/comparable, baseline fidelity passed, matched settings passed; **15 replays**
  attempted on the frozen balanced schedule: **five baseline, five remove `mem-h01@1`, five
  remove `mem-h05@1`**; **155 of 180 approved replay requests** (0 reserved).
- **Tokens:** 1,468,409 input / 19,172 output across replays. **Latency separated:** wall
  **1,156,748 ms** (~19.28 min) includes deliberate pacing **941,860 ms**; measured provider
  model-call time **211,949 ms** (remainder tool/workspace/verification overhead). Pacing audit:
  155 starts, min spacing 7,501 ms, max 8 in any 60,000 ms window, compliant.
- **Six conclusive static verifier failures** (three baseline, three intervention): each 12/13
  checks passed, 0 errored, category `missing_required_pattern` on `parse-hook-payload.rule_1`,
  observed “unsupported statement before the zero-length input guard”. **Nine inconclusive runs**
  (0 checks): eight `incomplete_run` on `request_budget_exceeded` and one
  (negative-control#2) on `output_limit`. No provider quota/rate-limit/authentication failures;
  no retries or fallback.
- **Rates (Wilson 95%):** baseline operational 0/5 = 0% [0%–43%], semantic 0/3 = 0%
  [0%–56%]; remove `mem-h01@1` operational 0/5 = 0% [0%–43%], semantic 0/3 = 0% [0%–56%];
  negative control operational 0/5 = 0% [0%–43%], no conclusive runs (semantic no estimate).
  **Effects vs baseline:** intervention semantic **+0 pp [−56, +56]** and operational **+0 pp
  [−43, +43]** (`no_difference_observed`); negative control semantic no estimate, operational
  **+0 pp [−43, +43]** (`insufficient_evidence`). **Formal conclusion: `no_supported_effect`** —
  not proof of no effect; intervals approximate/wide/unadjusted.
- **Tool calls (15 replays):** 148 total: 55 successful `apply_patch`, 1 `apply_patch` error
  (`patch_no_match`), 33 `list_files`, 44 successful `read_file`, 1 `read_file` error
  (`invalid_request`), 14 `search_files`.
- **Manifests / recorded ordering:** source snapshot payload hash
  `db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077`; actual payload order
  `[mem-h01@1, doc-h02@1, mem-h05@1, dec-h03@1, conv-h04@1]` (P11C sorted set-check list was
  `[conv-h04@1, dec-h03@1, doc-h02@1, mem-h01@1, mem-h05@1]`; actual payload/hash unchanged).
  Baseline `itemsBefore/itemsAfter` identical with hash `db2a03…e478077`; intervention removes
  `mem-h01@1`, leaving `[doc-h02@1, mem-h05@1, dec-h03@1, conv-h04@1]`, result hash
  `b893d6830a7767650e18d8e85ef69d3c68cfdce2891caf303acc2b68189ef228`; negative control removes
  `mem-h05@1`, leaving `[mem-h01@1, doc-h02@1, dec-h03@1, conv-h04@1]`, result hash
  `002b600578b9fe521ed9b51a5fef5aac02adde1436f920697e7ccb9ae9022d72`.
- **Report integrity:** schema 1, method `wilson95+newcombe-hybrid+min3@1`, report hash
  `b636315a9d2cfe1d59422564d33b9b671fb23b911634e3cc31196ae09dc24aa9`; `pnpm lab:inspect` rebuilt
  the report from rows **identically**; per-run cap 12, combined cap 180; stored protocol
  `p11-controlled/p11-controlled-v1`; source pilot DB unchanged
  `d703b9e5c4018faec7fa63e393f31880eac4c32273de8c28cc98637b3a8427fc`; investigation DB SHA-256
  `dce0e84693f9fa648c5629d9872edfb43ab1b7bddbd486f8c82c8da4f1dabad4`.
- **Sentry ingestion manually confirmed from maintainer screenshots:** trace
  `b1ca4dd8fd954f038167082115ecb971`, **19.29 minutes** root, **359 spans, 30 logs, 60 metrics,
  3 issues**; nested investigation/agent/model/tool hierarchy visible (3 issues recorded only as
  the dashboard count, not interpreted). Root duration includes deliberate pacing; pacing is not
  a span, and model span duration may include pacing wait. The source pilot trace is
  `af009b2d1bed46b6958fe06231b7fa33` (1.16 min, 24 spans, 2 logs, 4 metrics, 0 issues).
- **Limits:** static parse-only verification is pattern conformance, not runtime correctness;
  supported syntax patterns only and helper behavior (`asRecord`/`readStdin`) unchecked;
  constructed memories are not historical Fossel memories; one task/model, small denominators,
  wide intervals, no causal claim; billed cost unmeasured; no further live experimentation
  authorized.

## 1. Historical source (read-only, never a baseline repetition)

The source is the completed P11C single-baseline feasibility pilot in
`.context-autopsy/p11-feasibility/pilot.db`:

| Field                      | Value                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Source database            | `.context-autopsy/p11-feasibility/pilot.db`                                                                     |
| Source database SHA-256    | `d703b9e5c4018faec7fa63e393f31880eac4c32273de8c28cc98637b3a8427fc`                                              |
| Source run ID              | `5faa81a2-7c49-42c3-886a-cbcf04549d3a`                                                                          |
| Source trace ID            | `af009b2d1bed46b6958fe06231b7fa33`                                                                              |
| Source verdict             | `FAIL` (verified semantic failure; 12/13 checks passed, 0 errored)                                              |
| Source snapshot / payload  | `asm_9b5bee60-e366-487b-8f96-9edccb87423a` / `db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077` |
| Source protocol / verifier | `p11-feasibility-v1` / `p11-hardened-1` (`1.0.0`)                                                               |

The pilot source is only read. Its database is snapshotted into the new investigation database; the
predeclared file hash above is verified before any request, and the source database is never
modified. The source is not counted as, or substituted for, a baseline repetition.

## 2. Experimental design and unchanged elements

- **Baseline:** original baseline context (unchanged five items: `conv-h04@1`, `dec-h03@1`,
  `doc-h02@1`, `mem-h01@1`, `mem-h05@1`).
- **Intervention:** remove `mem-h01@1`.
- **Negative control:** remove `mem-h05@1`.
- **Five fresh repetitions per condition**, 15 fresh replays total, from the recorded source
  snapshot; the source run is excluded from the baseline count.
- **Original frozen balanced schedule** (seed `p11-fossel-hook-1`, same condition IDs and
  intervention definitions as P11):
  `intervention#1, negative-control#1, baseline#1, intervention#2, negative-control#2,
baseline#2, negative-control#3, intervention#3, baseline#3, intervention#4, baseline#4,
negative-control#4, intervention#5, baseline#5, negative-control#5`.
- **Unchanged:** historical fixture `benchmarks/fixtures/fossel-hook-input`
  (`e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5`), task
  (`bcd4f2499c2c5fb53c7b2a78c6f324f3be573e952e006bf94d226cc20ca2960c`), sealed scenario
  `8868e62eda028d3666c272d83a46bb25adb917bc8347bac7aed1f0ac4af38f79` (matched control reference
  `e101c8f8fbc08011b0993f697e4686a852046bf2cebba9b5cc28ac9f303cbe44`, not run), model Google
  `gemini-3.1-flash-lite`, and hardened static verifier `1.0.0` / `p11-hardened-1` (spec SHA-256
  `35ab5db97087c6e9650d6be10efe3d136f31a15aef2ecf4a89382dd63af211af`).

## 3. Matched execution settings and ceilings

Identical to the P11C pilot budgets for the source and every replay, enforced through the explicit
`experimentalProtocolBudget` path only:

| Limit                                          | Per run                               | Whole investigation                     |
| ---------------------------------------------- | ------------------------------------- | --------------------------------------- |
| Model requests                                 | **12**                                | **180 combined maximum** (15 runs × 12) |
| Tool calls                                     | 20                                    | —                                       |
| Total tokens (input + output)                  | 200,000                               | —                                       |
| Output tokens per request                      | 2,048                                 | —                                       |
| Base timeout / pacing allowance / wall timeout | 60,000 / 90,000 / **150,000 ms**      | —                                       |
| Workspace write scope                          | **none** (operator write scope unset) | —                                       |

- **Pacing:** one shared `RequestPacer` at 7,500 ms minimum spacing (at most 8 requests per 60,000
  ms) at the actual model-request boundary across the entire 15-run investigation, not merely
  between runs.
- **No retries, no provider/model fallback, no billing change.** A provider quota, rate-limit or
  authentication failure stops the investigation and retains partial records per the established
  policy. No run is skipped silently and every outcome is preserved.
- **Source fidelity and matched settings checks before execution:** source file fingerprint,
  readable snapshot/payload/verdict/verifier/budgets/delivered items/trace ID, comparable target
  settings, frozen schedule equality, environment-cap checks (`LLM_PROVIDER=google`,
  `LLM_MODEL=gemini-3.1-flash-lite`, `LLM_MAX_OUTPUT_TOKENS >= 2048`,
  `LLM_TIMEOUT_MS >= 60000`; higher environment values do not expand protocol caps), `SENTRY_DSN`
  enabled, new isolated `--db` absent, not the source database and not the shared local database.
- **Separate investigation database:** planned path
  `.context-autopsy/p11-controlled/investigation.db` (must not exist). The source pilot DB
  `.context-autopsy/p11-feasibility/pilot.db`, P11B DB `.context-autopsy/p11-fossel/experiment.db`
  and all earlier databases are preserved unchanged.
- **Migration 9:** adds `protocol_json` to investigations and permits a per-run cap above six
  (up to 12) only when an explicit protocol is recorded; historical investigations remain limited
  to six by both the schema check and `MAX_RUN_REQUESTS = 6` / `MAX_SCENARIO_MODEL_CALLS = 6`.
  The new investigation records `p11-controlled` / `p11-controlled-v1` in storage.

## 4. Stop rules, integrity and commands

- Execute **one investigation only**. Preflight refusal (exit 2, no request) may be corrected;
  there is no rerun to obtain favorable results, no schedule/result-dependent change to task,
  fixture, memories, verifier, model, conditions, schedule or budgets, and no fallback.
- Retain every attempted run and its independent verdict; state the denominators and intervals as
  computed by the existing Wilson/Newcombe attribution report. Static PASS/FAIL is pattern
  conformance, not demonstrated runtime correctness; no causal claim about Fossel's original bug
  is implied by the constructed memories.
- **Stop after the final report.** No further live experimentation is authorized. Do not merge any
  PR, change the public dashboard or update the submission article.

Preparation / dry run (no credentials, no network, no Sentry, no new database):

```sh
pnpm controlled:build       # regenerate committed protocol config
pnpm lab:controlled         # DRY RUN: verify source fidelity and print plan
pnpm validate
```

Single live investigation command (run exactly once after green CI):

```sh
pnpm lab:controlled --db .context-autopsy/p11-controlled/investigation.db --confirm-live
```

Post-run read-only verification of the stored report:

```sh
pnpm lab:inspect --db .context-autopsy/p11-controlled/investigation.db
```

## 5. Fingerprints recorded before live execution

| Artifact              | Fingerprint                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol config       | `experiments/fossel-controlled/config.json` SHA-256 `266699ee691467ec83ca43e81acbad45730a678bcf98bbda716b13af19067b53`                  |
| Protocol id / version | `p11-controlled` / `p11-controlled-v1`                                                                                                  |
| P11C source config    | `experiments/fossel-feasibility/config.json` SHA-256 `9edd4ad74558deb5971151248d722c3ab0d2b36f23a234c9719d96168ff06187`                 |
| Source database       | `.context-autopsy/p11-feasibility/pilot.db` SHA-256 `d703b9e5c4018faec7fa63e393f31880eac4c32273de8c28cc98637b3a8427fc`                  |
| Source run / trace    | `5faa81a2-7c49-42c3-886a-cbcf04549d3a` / `af009b2d1bed46b6958fe06231b7fa33`                                                             |
| Fixture / task        | `e383251de20cda26f19b95404e99b9429f5f8f60000b069e7682bfed790b1eb5` / `bcd4f2499c2c5fb53c7b2a78c6f324f3be573e952e006bf94d226cc20ca2960c` |
| Scenario / control    | `8868e62eda028d3666c272d83a46bb25adb917bc8347bac7aed1f0ac4af38f79` / `e101c8f8fbc08011b0993f697e4686a852046bf2cebba9b5cc28ac9f303cbe44` |
| Verifier              | `1.0.0`, `p11-hardened-1`, spec SHA-256 `35ab5db97087c6e9650d6be10efe3d136f31a15aef2ecf4a89382dd63af211af`                              |
| Schedule seed / runs  | `p11-fossel-hook-1` / 15 (`baseline`, `intervention`, `negative-control` × 5)                                                           |
| Budgets / pacing      | 12 requests, 20 tools, 200,000 tokens, 2,048 output, 150,000 ms wall; 7,500 ms spacing, 8/60,000 ms                                     |

## 6. Expected output and Sentry traces

One investigation trace (all 15 replays share it) under which each run has its own agent trace
hierarchy (`agent run` → retrieval-free snapshot delivery/agent span → `invoke_agent` → model/tool
spans → `verification`). The source trace ID is `af009b2d1bed46b6958fe06231b7fa33`; the
investigation trace ID is printed and stored. Flush is not ingestion; Sentry ingestion remains
manually confirmed. Reports state limits and never claim causation from one replay or static
pattern conformance as runtime correctness.
