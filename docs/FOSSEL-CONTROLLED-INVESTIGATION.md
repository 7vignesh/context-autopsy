# P11D Fossel controlled counterfactual investigation (predeclared protocol)

Protocol: **`p11-controlled` / `p11-controlled-v1`** (experimental-only controlled investigation).
Status at declaration: **prepared and validated offline; awaiting green CI and live execution.**
This protocol is separate from P11/P11B and P11C. It preserves the P11B experiment, all earlier
INCONCLUSIVE verdicts, the completed P11C feasibility pilot and all historical six-request limits
and configurations.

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
