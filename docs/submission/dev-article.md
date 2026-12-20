---
title: "Context Autopsy: debugging the context that broke my agent"
tags: devchallenge, sentrychallenge
---

# Context Autopsy: debugging the context that broke my agent

## What I Built

The run looked healthy: the agent finished, every tool call succeeded, and it wrote “done”. Then the independent verifier read the files and disagreed. Nothing had errored; the model had been handed stale, contradictory or cross-project context — a failure error monitoring cannot see.

So I built **Context Autopsy**, a forensic debugger for silent semantic failures:

- **Provenance.** Every delivered item records source, project, revision, timestamp and content hash; the assembled context is an immutable, rebuildable snapshot.
- **Independent verification.** A deterministic TypeScript AST verifier judges the final workspace, never trusting the agent report and never executing model output.
- **Counterfactual replay.** From the snapshot it re-runs the task with one item removed, replaced or added against fresh baselines, reporting operational and semantic pass rates separately with sample sizes, Wilson/Newcombe 95% intervals and limitations.
- **Evidence-aware guards.** Guards run after retrieval and before the model call, only removing or reordering selected items. EnhancedGuard acts only on repeated, independent, integrity-checked replay evidence; it never edits a memory.

The public demo at <https://7vignesh.github.io/context-autopsy/> is a static export of a committed **SIMULATED** dataset: no login, API key or database. Code, security model and docs: <https://github.com/7vignesh/context-autopsy>.

## Demo

Open <https://7vignesh.github.io/context-autopsy/>. It lands on “Audit event names: two memories disagree”.

![Context Autopsy featured investigation](https://raw.githubusercontent.com/7vignesh/context-autopsy/main/docs/screenshots/p8a/investigation-top-1280.png)

The summary answers what failed, which context was suspicious and what changed. The source run is a verified failure while the agent reported success. Two memories disagree on the audit event name; removing one improved the simulated pass rate, the other made it worse. Everything is **SIMULATED**.

## Code

Repository (MIT): <https://github.com/7vignesh/context-autopsy>. Docs: [architecture](https://github.com/7vignesh/context-autopsy/blob/main/docs/ARCHITECTURE.md), [security model](https://github.com/7vignesh/context-autopsy/blob/main/docs/SECURITY.md), [control-to-test matrix](https://github.com/7vignesh/context-autopsy/blob/main/docs/SECURITY-REVIEW.md), [Sentry](https://github.com/7vignesh/context-autopsy/blob/main/docs/SENTRY.md), [deployment](https://github.com/7vignesh/context-autopsy/blob/main/docs/DEPLOYMENT.md).

Install once with network access:

```sh
pnpm install --frozen-lockfile
```

After installation, these run offline with no API key, Sentry account or model call:

```sh
pnpm validate                # checks
pnpm demo:autopsy            # replay demo, SIMULATED
pnpm demo:autopsy --inspect  # rebuild reports from rows
pnpm demo:guards --verbose   # guard demo, SIMULATED
pnpm demo:write-scope        # write-scope regression, SIMULATED / OFFLINE
pnpm bench:offline --dry-run # benchmark plan
pnpm dev:web                 # local dashboard
```

## How I Traced My Agent with Sentry

Sentry's Vercel AI SDK integration creates model and tool spans. `packages/telemetry` adds:

- **Agent run** (`context_autopsy.run`): run/conversation IDs, provider, model, tokens, verification result, failure class and stop reason.
- **Retrieval and assembly**: counts, timings, payload size and opaque IDs; memory text, queries, hashes, projects and paths stay local.
- **Verification** (`context_autopsy.verification`): verdict, check counts, failure category and time.
- **One investigation = one trace** (`context_autopsy.investigation`): a root span with four phases — source reconstruction, candidate analysis, intervention preparation, attribution calculation — and one `context_autopsy.replay` span per attempted run containing the agent, model and tool spans. Every replay shares the investigation trace ID; no model span is duplicated.
- **Guard** (`context_autopsy.guard`): mode, policy version, decision/evidence counts, payload reduction and latency.

An exact-key allowlist drops unknown attributes and bad values. Prompts, completions, memory text, source code, tool arguments, paths, revision IDs, hashes, verifier observations and credentials are never sent; canary tests run through the real SDK into an in-memory transport. A flush is not ingestion proof, so I confirmed the live traces I cite below in Sentry myself.

## What the Traces Showed

I ran one bounded live experiment with a predeclared scenario, intervention, seed and ceiling ([docs/LIVE-VALIDATION.md](https://github.com/7vignesh/context-autopsy/blob/main/docs/LIVE-VALIDATION.md)): `gemini-3.1-flash-lite`, `stale-api-version`, removing `mem-a01@1`, three repetitions per side, at most six requests per run and 42 approved.

Both traces were confirmed in Sentry:

| Trace         | Trace ID                           | Confirmed in Sentry                                  |
| ------------- | ---------------------------------- | ---------------------------------------------------- |
| Source run    | `242ace28d978433bb3c210d1852d2a98` | 16 spans                                             |
| Investigation | `9fb45eabf2b24f2c84ad9b3574638f6e` | 75 spans, 10 logs, 20 metrics, 28.28 s root duration |

The source trace shows retrieval, assembly, agent and verification; the investigation waterfall shows phases → replay → agent → model/tool spans → verification. Logs and metrics stay allowlisted, with no prompt or memory text.

![Replay evidence drawer](https://raw.githubusercontent.com/7vignesh/context-autopsy/main/docs/screenshots/p8a/replay-evidence-1280.png)

**The source run** used 6 of 6 requests, 5 tool calls, 8,295 input and 239 output tokens, in 8,144 ms. The verifier returned **FAIL**: 7 of 8 checks passed; `only-target-changed` failed — expected “only `src/api.ts` may change”, observed “changed `src/index.ts`”. This is an **unrelated file change**, not a confirmed bad-context failure.

**The live investigation** is **partial**: during the third removal run the provider returned `quota_exhausted`; the last baseline run was skipped. Nothing was retried, no other provider or model was used, and the ceiling was not raised.

| Condition  | Planned / attempted | Conclusive | PASS / FAIL / INCONCLUSIVE | Semantic pass (95% Wilson) | Operational pass     | Tokens in / out | Mean latency |
| ---------- | ------------------- | ---------- | -------------------------- | -------------------------- | -------------------- | --------------- | ------------ |
| `baseline` | 3 / 2               | 2          | 0 / 2 / 0                  | 0/2 = 0% (0.0–65.8%)       | 0/2 = 0%             | 16,590 / 478    | 7,594.5 ms   |
| `remove-1` | 3 / 3               | 2          | 0 / 2 / 1                  | 0/2 = 0% (0.0–65.8%)       | 0/3 = 0% (0.0–56.1%) | 19,227 / 606    | 4,135.7 ms   |

The inconclusive removal run was an infrastructure error (`quota_exhausted`): excluded from the semantic rate. Every conclusive replay failed with `unrelated_change`. Against baseline: semantic +0.0 pp [−65.8, +65.8], operational +0.0 pp [−65.8, +56.1], assessment `insufficient_data`, evidence `insufficient_evidence`: “Not enough conclusive runs to compare. No conclusion is drawn.”

Removing `mem-a01@1` is not shown to have fixed the failure or had no effect: the hypothesis was investigated but remained inconclusive. Two conclusive runs per side are below the minimum, the investigation is partial, and the source failure was an unrelated change. It used **34 of 42 approved requests** (6 source + 28 replay; ceiling 36); billed cost was **unmeasured**.

### Trace-driven follow-up: write-scope enforcement (OFFLINE and one LIVE run)

The source trace failed on an unintended change to `src/index.ts`; the live hypothesis about `mem-a01@1` stayed inconclusive. Context Autopsy now accepts an optional **operator-defined file-write scope**, off by default; here the operator allows only `src/api.ts`. `apply_patch` keeps its single-file interface: reads still work, and an out-of-scope path is rejected as `write_scope_denied` before touching disk. Each single-file patch is all-or-nothing for its own edits; separate calls are not a transaction. The scope is stored locally and scoped runs are refused for replay, not replayed unrestricted or labelled comparable.

I first validated it **OFFLINE with a scripted model**, same sealed scenario and unchanged verifier ([docs/FINAL-QA.md](https://github.com/7vignesh/context-autopsy/blob/main/docs/FINAL-QA.md)). Unrestricted, the script edits both files and fails `only-target-changed` (7/8). With scope `src/api.ts`, the `src/index.ts` edit is rejected, the valid API change remains, and the verifier passes 8/8. A failing patch changes no file and fails. That **SIMULATED / OFFLINE** validation covers the mechanism only, not model behavior.

After PR #14 merged, I ran the one authorized **LIVE** confirmation with `gemini-3.1-flash-lite` (same scenario, budgets and scope; new isolated database; six-request ceiling). It used all six requests and ended **INCOMPLETE** (`request_budget_exceeded`) before verification: the verifier returned **INCONCLUSIVE** with no checks. The model attempted the out-of-scope `src/index.ts` edit twice; both calls were rejected as `write_scope_denied`, and only `src/api.ts` was written. Flush was `flushed` to trace `d186a55fd5b24e0095a9225887750cdb`, and I confirmed it in Sentry: 34.24 s root duration, 16 spans, 2 logs, 4 metrics and 2 issues. The waterfall shows the model/tool hierarchy, and one model call took 29.75 s of the run. The two rejections come from local tool history, since paths and arguments never go to Sentry. This incomplete run is not a PASS or FAIL, does not show the scope causes success or improves model behavior, and leaves the P9B **insufficient-evidence** conclusion unchanged.

### Real-project follow-up: Fossel case study (LIVE observational evidence)

The public dashboard, simulated remediation example and offline benchmark remain **SIMULATED** and are separate from this live follow-up. I ran a bounded real-project case study on my public Fossel repository (MIT), selecting the authentic historical issue **#184 — Ignore malformed hook input before opening the database** at revision `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b` (tag `v2.3.2`). The fixture is a minimal isolated copy of the historical source files. The five context items are **deliberately constructed experimental memories, not historical Fossel memories**, and I do not claim that memory caused Fossel's original bug. The task, fixture, context, model (`gemini-3.1-flash-lite`) and hardened static verifier stayed fixed; verification is parse-only pattern conformance, **not runtime correctness**.

- **P11B, original six-request investigation (preserved):** 16 runs (one source + 15 replays) used all 96 requests and every verdict was INCONCLUSIVE because no run reached verification before the six-request cap; 12/16 runs applied successful patch calls to both target files, but patch success is not correctness. All outcomes remain preserved and that source is not counted as a baseline repetition.
- **P11C, feasibility pilot:** a separate experimental-only protocol (`p11-feasibility-v1`, 12 requests max) ran one baseline and reached a **conclusive static FAIL**: 12/13 checks passed, with `parse-hook-payload.rule_1` failing as `missing_required_pattern` (“unsupported statement before the zero-length input guard”). It used 10/12 requests and 90,725 input / 1,038 output tokens; wall time was 69,360 ms, deliberate pacing 56,266 ms and measured provider model-call time 12,533 ms. It was the read-only source for the controlled investigation.
- **P11D, controlled investigation:** 15 replays, **five per condition** on the original frozen balanced schedule: baseline original context, intervention removing `mem-h01@1`, negative control removing `mem-h05@1` (same 12-request, 20-tool, 200,000-token, 2,048-output, 150,000 ms timeout and 7,500 ms global-pacing limits; no write scope, retries or fallback). It used **155 of 180 approved replay requests** and **1,468,409 input / 19,172 output tokens** across replays.

| P11D condition     | Attempted | Conclusive (static FAIL) | Inconclusive | Conclusive passes (95% Wilson) | Pass among all attempted |
| ------------------ | --------- | ------------------------ | ------------ | ------------------------------ | ------------------------ |
| Baseline           | 5         | 3                        | 2            | 0/3 = 0% [0%–56%]              | 0/5 = 0% [0%–43%]        |
| Remove `mem-h01@1` | 5         | 3                        | 2            | 0/3 = 0% [0%–56%]              | 0/5 = 0% [0%–43%]        |
| Remove `mem-h05@1` | 5         | 0                        | 5            | No conclusive runs             | 0/5 = 0% [0%–43%]        |

**Six conclusive static verifier failures** (each 12/13 checks, category `missing_required_pattern`) and **nine inconclusive runs** (eight `request_budget_exceeded`, one `output_limit`); no provider quota/rate-limit/authentication failure occurred and nothing was retried. Baseline and suspected-memory removal each had **0/3 conclusive passes**; the negative control had **no conclusive runs**. The semantic effect vs baseline was **0 pp [−56, +56]** (operational +0 pp [−43, +43], `no_difference_observed`); negative control was `insufficient_evidence` (operational +0 pp [−43, +43]). The formal conclusion is **`no_supported_effect`**: not proof that there is no effect, since intervals are wide, approximate and unadjusted. Billed cost was **unmeasured**.

**Latency separation:** the 15 replays spent **1,156,748 ms wall time** (~19.28 min), of which **941,860 ms was deliberate request pacing**; measured provider model-call time was **211,949 ms** (the rest is tool/workspace/verification overhead). Pacing is not a Sentry span, and model spans may include the wait.

Confirmed in Sentry from my screenshots (nested hierarchy visible):

| Trace                         | Trace ID                           | Confirmed in Sentry                                      |
| ----------------------------- | ---------------------------------- | -------------------------------------------------------- |
| P11C feasibility pilot        | `af009b2d1bed46b6958fe06231b7fa33` | 1.16 min root, 24 spans, 2 logs, 4 metrics, 0 issues     |
| P11D controlled investigation | `b1ca4dd8fd954f038167082115ecb971` | 19.29 min root, 359 spans, 30 logs, 60 metrics, 3 issues |

These counts are manual dashboard observations from the maintainer's screenshots, not automated Sentry assertions; the three issues are noted only as the displayed count. The P11D report was rebuilt from stored rows identically (`pnpm lab:inspect`). Limitations: static pattern checks are not demonstrated runtime correctness and do not behaviorally verify helpers such as `asRecord`/`readStdin`; the memories are constructed experimental context, not historical Fossel memories; one task, one model and five repetitions per condition cannot support a failure-rate, causal or production-effectiveness claim. P11D is not benchmark data and does not change the SIMULATED dashboard.

## Traces and Screenshots

![SIMULATED offline benchmark on the dashboard](https://raw.githubusercontent.com/7vignesh/context-autopsy/main/docs/screenshots/p8a/benchmarks-1280.png)

## Bonus, only if supported by evidence

### One concrete simulated remediation example

In the **SIMULATED** demo dataset, two memories contradict: `mem-u02@1` claims upper snake case event names, `dec-u01@1` claims lowercase dotted words. NoGuard and BasicGuard leave both. EnhancedGuard reads replay evidence: removing `mem-u02@1` improved the simulated verified outcome in two investigations (+40 pp, 95% interval 5.4 to 65.9), while removing `dec-u01@1` made it worse (−55 pp, −78.1 to −20.2). It excludes `mem-u02@1`, keeps `dec-u01@1`, uses 6 of 7 evidence records and shrinks the payload 21.2%.

The remediation is advice, not an edit: “Review the memory… mark it as superseded with a new revision. The guard has not changed the memory.” A person must approve it; no memory was modified. This is simulated evidence, not a real-model result.

![Guard analysis](https://raw.githubusercontent.com/7vignesh/context-autopsy/main/docs/screenshots/p8a/guard-analysis-1280.png)

### The offline benchmark

The offline-v1.1 benchmark is a seeded random program, not a language model; every number is **SIMULATED**. The generated headline:

**SIMULATED.** `offline-v1.1`, configuration `1f573fa6bfe95f46`, 1440 of 1440 executions, 4.2 minutes. Seeded random model, not a language model. Not a real-world, cost or production result.

| Condition         | Faulty scenarios: verified pass | Clean controls: verified pass | Planted item removed | Controls: namespace boundary enforced | Controls: authorized item excluded | Guard latency median / P95 ms |
| ----------------- | ------------------------------- | ----------------------------- | -------------------- | ------------------------------------- | ---------------------------------- | ----------------------------- |
| none              | 32.2% (58/180)                  | 78.3% (141/180)               | 0.0% (0/180)         | 0.0% (0/180)                          | 0.0% (0/180)                       | 0.12 / 0.25                   |
| basic             | 52.8% (95/180)                  | 78.3% (141/180)               | 33.3% (60/180)       | 33.3% (60/180)                        | 0.0% (0/180)                       | 0.52 / 1.07                   |
| enhanced_cold     | 52.8% (95/180)                  | 78.3% (141/180)               | 33.3% (60/180)       | 33.3% (60/180)                        | 0.0% (0/180)                       | 1.06 / 2.26                   |
| enhanced_evidence | 59.4% (107/180)                 | 78.3% (141/180)               | 50.0% (90/180)       | 33.3% (60/180)                        | 0.0% (0/180)                       | 1.07 / 2.26                   |

Paired change on faulty scenarios, percentage points (mean per-scenario difference, bootstrap interval):

- EnhancedGuard (evidence-assisted) versus NoGuard: 27.2 [5.6, 50.0] (6 scenarios)
- BasicGuard versus NoGuard: 20.6 [0.0, 45.6] (6 scenarios)
- EnhancedGuard (evidence-assisted) versus BasicGuard: 6.7 [0.0, 21.1] (6 scenarios)
- Evidence-assisted versus cold start (benefit of history): 6.7 [0.0, 21.1] (6 scenarios)

Full tables: [`benchmarks/results/offline-v1.1/summary.md`](https://github.com/7vignesh/context-autopsy/blob/main/benchmarks/results/offline-v1.1/summary.md).

These numbers describe a framework check over twelve fixed scenarios, not real-model accuracy, cost or real-world protection. Intervals are approximate and uncorrected for multiple comparisons; clean controls are small; a namespace-boundary removal is not a false positive; no cost is computed; guards changed nothing in stale and validation-style families; evidence-assisted results are optimistic because evidence and evaluation share task text ([docs/EVALUATION.md](https://github.com/7vignesh/context-autopsy/blob/main/docs/EVALUATION.md)).

#devchallenge #sentrychallenge
