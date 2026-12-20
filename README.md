# Context Autopsy

A forensic debugger for AI agents. It investigates silent semantic failures: runs where every model call and tool call succeeds, but the answer is wrong.

Built for the Sentry Agent Tracing Challenge. MIT licensed.

## Current status

**Milestones P0 to P11 are complete and merged. The public demo is published at https://7vignesh.github.io/context-autopsy/ as a server-free GitHub Pages static export of the committed SIMULATED dataset (P9C, pull request 11). P10 submission materials are in [`docs/submission/`](docs/submission/): a DEV article (not published), a 90–120 second demo script (recording not yet attached) and a screenshot checklist. The final pre-submission QA pass and the opt-in operator write-scope remediation are recorded in [`docs/FINAL-QA.md`](docs/FINAL-QA.md): browser/viewport QA in Chromium, Firefox and WebKit, four reproducible UI defects fixed, and a SIMULATED/OFFLINE regression for operator-defined file writes that does not change the P9B live result. A separate single authorized **LIVE** write-scope confirmation was later run on merged `main` (`4f01b75`): it ended **INCOMPLETE** (`request_budget_exceeded`) with an **INCONCLUSIVE** verifier verdict after rejecting two attempted `src/index.ts` writes (`write_scope_denied`); only `src/api.ts` was written, and the maintainer manually confirmed Sentry ingestion of its trace (16 spans, 2 logs, 4 metrics, 2 issues; 34.24 s root duration). See [docs/LIVE-VALIDATION.md](docs/LIVE-VALIDATION.md). **P11 is complete (Fossel real-project case study):** authentic historical Fossel issue #184 (public revision `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b`, MIT) in a minimal source fixture; the five experimental memories are deliberately constructed for the study and are **not historical Fossel memories**, and no claim is made that memory caused Fossel's original bug. The original six-request P11B investigation is preserved: 16 runs, 96/96 requests, all INCONCLUSIVE/complete-budget-exceeded (no verification reached). P11C, the separate experimental-only feasibility pilot (`p11-feasibility-v1`), reached a conclusive static **FAIL** (12/13 checks, 10/12 requests, 90,725 input / 1,038 output tokens; trace `af009b2d1bed46b6958fe06231b7fa33`; Sentry ingestion confirmed: 1.16 min root, 24 spans, 2 logs, 4 metrics, 0 issues) and became the read-only source for P11D. P11D (`p11-controlled-v1`) ran **15 controlled replays, five per condition**: baseline original context, intervention removing `mem-h01@1`, negative control removing `mem-h05@1`, using **155 of 180 approved replay requests**, **1,468,409 input / 19,172 output tokens**, **six conclusive static verifier failures** and **nine inconclusive runs** (eight request-budget stops, one output-limit stop). Baseline and suspected-memory removal each had **0/3 conclusive passes**; negative control had **no conclusive runs**; semantic effect **0 pp [−56, +56]**, formal conclusion **`no_supported_effect`** (not proof of no effect). There were no provider failures or retries; billed cost was unmeasured. Sentry ingestion of P11D trace `b1ca4dd8fd954f038167082115ecb971` was confirmed: 19.29 min root, 359 spans, 30 logs, 60 metrics, 3 issues, nested investigation/agent/model/tool hierarchy. Deliberate pacing was 941,860 ms of the 1,156,748 ms wall time; measured provider model-call time was 211,949 ms. Verification is static pattern conformance, **not runtime correctness**. See [docs/FOSSEL-CASE-STUDY.md](docs/FOSSEL-CASE-STUDY.md), [docs/FOSSEL-FEASIBILITY-PILOT.md](docs/FOSSEL-FEASIBILITY-PILOT.md), [docs/FOSSEL-CONTROLLED-INVESTIGATION.md](docs/FOSSEL-CONTROLLED-INVESTIGATION.md) and [docs/LIVE-VALIDATION.md](docs/LIVE-VALIDATION.md). The repository contains one set of offline benchmark results, and every number in it is SIMULATED: the model is a seeded random program, so nothing here is a real-model failure rate, a cost saving or evidence of production effectiveness.** The dashboard reads those results and a SIMULATED demonstration dataset; there is no real-model evaluation of any guard, and the public dashboard dataset remains **SIMULATED** (no P11 live data is used there). Earlier live pilots: P4 was inconclusive, P9B is **partial** with **insufficient evidence**, the write-scope confirmation was incomplete/INCONCLUSIVE, and the P11B/P11C/P11D Fossel case study is recorded above (no_supported_effect, static verification only). **This repository contains no measured failure rates and no measured attribution accuracy. Everything the dashboard, the replay demonstration and the benchmark print is SIMULATED.** What exists:

- A strict TypeScript pnpm workspace with seven packages (`agent`, `context`, `verifier`, `telemetry`, `storage`, `autopsy`, `dashboard-schema`) and the Next.js dashboard in `apps/web`.
- ESLint, Prettier, Vitest and Playwright, wired to root scripts, with CI (install, lint, format check, typecheck, unit tests, web build, Playwright and static export build) and a GitHub Pages deployment workflow, running on Ubuntu and Windows.
- Repository invariant, package-boundary and security tests, including a security control-to-test matrix in [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md).
- A complete offline pipeline test from a sealed scenario through retrieval, execution, verification, replay, attribution, an evidence-aware guard and the dashboard read model.
- The specification and operations documents in `docs/`.
- P1: validated configuration, a Sentry telemetry boundary (`packages/telemetry`) with privacy filtering, a Google and OpenAI model adapter with bounded requests and error classification (`packages/agent`), and `pnpm smoke:agent`, a live smoke test that makes at most 3 model requests, with deterministic verification, and that requires both provider credentials and `SENTRY_DSN` before it makes any request. See [docs/SENTRY.md](docs/SENTRY.md).

- P11: a Fossel real-project case study on authentic historical issue #184 (a minimal fixture from public revision `8d8a8e7`), with deliberately constructed experimental memories that are not historical Fossel memories. P11B (six-request ceiling) preserved 16 inconclusive runs; P11C feasibility pilot reached a conclusive static FAIL (12/13 checks, confirmed Sentry trace); P11D ran 15 controlled replays (five baseline, five remove `mem-h01@1`, five remove `mem-h05@1`) using 155/180 approved replay requests, 1,468,409 input/19,172 output tokens: six conclusive static verifier failures, nine inconclusive runs, baseline 0/3 conclusive passes, suspected-removal 0/3, negative control no conclusive runs, semantic effect 0 pp [−56, +56], conclusion `no_supported_effect`; no provider failures/retries, billed cost unmeasured. Static verification is pattern conformance, not runtime correctness; the public dashboard remains SIMULATED. See docs above.
- P8: an investigation dashboard (`apps/web`, Next.js and Tailwind). It reads a versioned, validated dataset read-only: by default the committed demonstration dataset `apps/web/data/demo-dataset.json`, produced by running the real investigation pipeline with a **simulated** model (`pnpm dashboard:dataset`), or a local database in read-only mode (`CONTEXT_AUTOPSY_MODE=local` with `CONTEXT_AUTOPSY_DB`). The investigations page opens with a featured case: what failed, which context was suspicious and what the replays observed, with a direct link to the full investigation. Pages: investigation list with search and filters, an investigation view (verifier findings, execution timeline, delivered context with side-by-side comparison, replay conditions with intervals, recommendations, technical details), the committed benchmark summary, and guard analysis. Every rate shows its numerator and denominator; a missing value is a dash, never zero. Nothing is labelled live unless it was recorded live, a trace link is built only for a live trace with a configured URL, and no Sentry link is built for simulated evidence. Playwright tests run against seeded data in demo mode and against small synthetic fixture databases in local mode, and check that the database is byte-identical after access. The dashboard scripts bind to `127.0.0.1`. No real-model result is shown anywhere. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#investigation-dashboard-p8).
- P7: an offline benchmark. `pnpm bench:offline` runs NoGuard, BasicGuard and EnhancedGuard (cold start and evidence-assisted) over all twelve scenarios and their matched controls with a **simulated** model, from a frozen, fingerprinted configuration (`benchmarks/configs/offline-v1.1.json`, 30 predeclared seeds, 1440 evaluation executions). Historical replay evidence is generated first, from separate seeds and in a separate database, then frozen before any evaluation sample runs. The first full run is committed in `benchmarks/results/offline-v1.1/` with a generated summary. Headline, from that file (a test checks that this table matches it):

<!-- bench-headline:start -->

**SIMULATED.** `offline-v1.1`, configuration `1f573fa6bfe95f46`, 1440 of 1440 executions, 4.2 minutes. Seeded random model, not a language model. Not a real-world, cost or production result.

| Condition         | Faulty scenarios: verified pass | Clean controls: verified pass | Planted item removed | Controls: namespace boundary enforced | Controls: authorized item excluded | Guard latency median / P95 ms |
| ----------------- | ------------------------------- | ----------------------------- | -------------------- | ------------------------------------- | ---------------------------------- | ----------------------------- |
| none              | 32.2% (58/180)                  | 78.3% (141/180)               | 0.0% (0/180)         | 0.0% (0/180)                          | 0.0% (0/180)                       | 0.12 / 0.25                   |
| basic             | 52.8% (95/180)                  | 78.3% (141/180)               | 33.3% (60/180)       | 33.3% (60/180)                        | 0.0% (0/180)                       | 0.52 / 1.07                   |
| enhanced_cold     | 52.8% (95/180)                  | 78.3% (141/180)               | 33.3% (60/180)       | 33.3% (60/180)                        | 0.0% (0/180)                       | 1.06 / 2.26                   |
| enhanced_evidence | 59.4% (107/180)                 | 78.3% (141/180)               | 50.0% (90/180)       | 33.3% (60/180)                        | 0.0% (0/180)                       | 1.07 / 2.26                   |

Paired change in verified pass rate on the faulty scenarios, percentage points (mean of per-scenario differences, bootstrap interval):

- EnhancedGuard (evidence-assisted) versus NoGuard: 27.2 [5.6, 50.0] (6 scenarios)
- BasicGuard versus NoGuard: 20.6 [0.0, 45.6] (6 scenarios)
- EnhancedGuard (evidence-assisted) versus BasicGuard: 6.7 [0.0, 21.1] (6 scenarios)
- Evidence-assisted versus cold start (benefit of history): 6.7 [0.0, 21.1] (6 scenarios)

Full tables: [`benchmarks/results/offline-v1.1/summary.md`](https://github.com/7vignesh/context-autopsy/blob/main/benchmarks/results/offline-v1.1/summary.md).
<!-- bench-headline:end -->

What it does not show: it does not measure a real model, a real provider, a cost, or production effectiveness. The guards helped where the planted fault is visible to their rules (namespace boundary, and a contradiction that replay evidence settles) and did nothing for the stale and validation-style scenarios, whose faults leave no metadata or lexical signal. See [docs/EVALUATION.md](docs/EVALUATION.md) for the method, the clean-control analysis and the limitations.

- P6: context guards. `NoGuard`, `BasicGuard` and `EnhancedGuard` run after context assembly and before the model request. They only remove or reorder items already selected, never add or backfill, and a context with no change is byte-identical to the unguarded one. BasicGuard applies metadata rules (superseded, expired, not yet valid, unauthorized project, exact duplicate, invalid metadata). EnhancedGuard adds contradiction and ambiguity handling and uses stored P5 investigations as evidence, only when that evidence is intervention-specific, repeated, integrity-checked and corrected for multiple comparisons; suspicion alone never removes an item. Guards read no ground truth, make no model call and fail closed. A deterministic advisory remediation engine proposes operator actions without inventing text or changing anything. Guard decisions are stored (migration 6) and traced in Sentry with allowlisted attributes. `pnpm demo:guards` shows it offline with a **simulated** model. No guard has been evaluated against a real model, so there is no measured accuracy or benefit. See [docs/EVALUATION.md](docs/EVALUATION.md).
- P5: counterfactual replay and context attribution. A recorded run can be replayed from its stored, hash-checked context snapshot with one change at a time (remove, replace or add an item), against fresh baseline runs, on the existing runtime and independent verifier. Candidate suspicion uses transparent rules and never the hidden benchmark labels. Investigations run on a seeded schedule under per-run and investigation-wide request ceilings, are stored in SQLite (migrations 3 to 5) with immutable results and ownership leases, and produce a versioned attribution report: operational and semantic effects reported separately, with Wilson and Newcombe 95% intervals, sample sizes and stated limitations. Each investigation is one Sentry trace. `pnpm demo:autopsy` shows all of it offline with a **simulated** stochastic model. `pnpm lab:replay` is a dry run by default and needs explicit confirmation, a request ceiling and credentials for a live run. One bounded live investigation was later run in P9B (partial, insufficient evidence; see [docs/LIVE-VALIDATION.md](docs/LIVE-VALIDATION.md)). Nothing here proves that a context item caused a failure. See [docs/EVALUATION.md](docs/EVALUATION.md).
- P4: a failure laboratory. 12 hash-sealed scenarios (`benchmarks/scenarios`) over a synthetic repository: two stale-context, two contradictory-context and two cross-project tasks, each with a matched clean control. An independent verifier (`packages/verifier`) judges the final workspace with static convention checks on the TypeScript syntax tree. A PASS means the change has the expected shape, not that it is behaviorally correct. It never runs model output and does not trust the agent's own report. A runner (`packages/autopsy`) executes a scenario on the existing runtime, tracks how far the planted item got (not retrieved, excluded, selected, attempted, response received), stores the execution and verdict, and correlates them with Sentry using opaque IDs. `pnpm demo:failure` shows it with **simulated** models. `pnpm lab:pilot` is an explicit, capped live command. It has been run once by the maintainer on one scenario: the run used all six allowed requests and ended `INCOMPLETE` with an INCONCLUSIVE verdict, so no semantic result exists (see [docs/EVALUATION.md](docs/EVALUATION.md)). **This repository contains no failure rates.**
- P3: a local context store on `node:sqlite` (`packages/storage`), validated immutable context revisions (`packages/context`), deterministic lexical retrieval, deterministic context assembly with exclusion reasons, and model request provenance captured at the request boundary. Each run's assembled context is saved as an immutable snapshot, so it can be rebuilt after a memory changes. Run `pnpm demo:provenance` for an offline demonstration with a mock model and synthetic memories. It is a plumbing demonstration, not a benchmark: delivery is recorded, influence is not. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- P2: `runAgentTask`, a bounded coding-agent runtime that works on a disposable copy of a synthetic fixture through four restricted tools (`list_files`, `read_file`, `search_files`, `apply_patch`), with request, token and tool budgets, timeout and cancellation, structured execution records, and a demo fixture in `benchmarks/fixtures/ts-notes-demo`. Workspace operations are serialized, and verification uses a complete snapshot or fails. An optional operator-defined write scope restricts single-file `apply_patch` writes to named files; omitted, the original workspace-wide write behavior is unchanged, and each single-file patch remains all-or-nothing for its own edits (separate tool calls are not a transaction). The scope is recorded in local execution metadata, and scoped runs are explicitly refused for replay. `pnpm demo:write-scope` demonstrates the regression offline with a scripted model (SIMULATED / OFFLINE). It has only been run against mock models. No live P2 run has been made. Filesystem confinement is not an OS sandbox; see [docs/SECURITY.md](docs/SECURITY.md) and [docs/FINAL-QA.md](docs/FINAL-QA.md).

P1 is verified two ways. The automated tests are offline: mock models, a fake HTTP endpoint, and an in-memory Sentry transport. In addition, the maintainer ran `pnpm smoke:agent` once against Gemini (`gemini-3.1-flash-lite`: 2 model calls, 1 tool call, 315 input and 31 output tokens, verification passed) and confirmed the trace in Sentry. Details and caveats are in [docs/SENTRY.md](docs/SENTRY.md).

Context guards and remediation (P6), benchmark experiments (P7), the P8 dashboard, the P9A release-readiness work and the P9C public demo are implemented. Everything they report is SIMULATED: no benchmark has been run against a real model, and this repository contains no measured real-model results. P9B executed the predeclared bounded live experiment once: one verified-failure source run, a partial live investigation that stopped on provider `quota_exhausted`, and an **insufficient-evidence** result (baseline 0/2 conclusive passes vs removal 0/2; 34 of 42 approved requests used). The maintainer confirmed Sentry ingestion of both live traces (source 16 spans; investigation 75 spans, 10 logs, 20 metrics, 28.28 s root duration). It is exploratory evidence about one scenario and one model, not a failure rate or a causal claim; the sanitized results and limitations are in [docs/LIVE-VALIDATION.md](docs/LIVE-VALIDATION.md). The public demo is published at https://7vignesh.github.io/context-autopsy/ as a read-only GitHub Pages static export (the committed SIMULATED dataset only; no server, database or credentials); the build, configuration and smoke checks are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), and the dynamic server build remains available for local use. P10 submission materials are in [`docs/submission/`](docs/submission/); the DEV article has not been published. See [docs/ROADMAP.md](docs/ROADMAP.md).

Windows was verified locally. Linux is covered only by the CI matrix; check the CI badge or Actions tab for its actual state.

## Five-minute offline quickstart

Needs Node.js 22.13 or newer and pnpm. Install dependencies once with network access (`pnpm install --frozen-lockfile`). After installation, none of these commands needs an API key, a Sentry account or network access.

```
pnpm install --frozen-lockfile
pnpm demo:autopsy                 # about 30 to 60 seconds. Everything is SIMULATED.
pnpm demo:autopsy --inspect       # reopen the stored reports from disk and verify them
pnpm demo:autopsy --seed 8        # another seed: the numbers move, the method does not
pnpm demo:guards                 # about 30 seconds. SIMULATED. NoGuard vs Basic vs Enhanced
pnpm demo:guards --verbose       # add per-decision evidence and remediation advice
pnpm demo:write-scope            # about 5 seconds. SIMULATED / OFFLINE write-scope regression
pnpm demo:fossel                 # about 15 seconds. SIMULATED / OFFLINE P11 case-study readiness validation
pnpm lab:case-study              # DRY RUN: print the frozen P11 plan (no credentials or database)
pnpm lab:feasibility             # DRY RUN: print the P11C feasibility protocol (no credentials or database)
pnpm lab:controlled              # DRY RUN: verify P11C source and print the P11D controlled investigation plan
pnpm bench:offline --dry-run      # print the benchmark plan, execution count and fingerprint (runs nothing)
pnpm bench:offline --smoke        # small offline benchmark, SIMULATED, writes results to .context-autopsy/bench/
pnpm bench:offline --out <dir>   # the complete frozen benchmark into a new directory (about 5 to 10 minutes)
pnpm bench:docs                  # regenerate the headline table in the README and EVALUATION.md from the committed results
pnpm dev:web                     # dashboard on http://127.0.0.1:3000 with the committed SIMULATED demo dataset
pnpm build:web && pnpm test:web  # production build, then Playwright tests (desktop and mobile, seeded data)
pnpm fixture:web                 # build the synthetic local-mode fixture databases the tests use (about 25 s)
pnpm dashboard:dataset           # regenerate apps/web/data/demo-dataset.json (about 2 minutes, SIMULATED)
```

The dashboard needs no `.env`, no credentials and no database in demo mode, and it ignores `CONTEXT_AUTOPSY_DB` there. To view a local database instead, set `CONTEXT_AUTOPSY_MODE=local` and `CONTEXT_AUTOPSY_DB` to an absolute path; the dashboard opens it read-only, runs no migration, shows scrubbed excerpt text only and never writes to it. A live trace link appears only when the stored investigation is live, it recorded a trace ID, and `CONTEXT_AUTOPSY_SENTRY_TRACE_URL` holds an https template with `{traceId}`. The project's dashboard scripts bind to `127.0.0.1`; there is no authentication. `pnpm fixture:web` builds two small synthetic databases under the git-ignored `apps/web/.e2e-data/` for the local-mode tests: one SIMULATED and one recorded in live mode with a scripted stand-in model and in-memory telemetry, so the trace-link path can be tested offline. Neither is a result. Review screenshots of the key pages at 1280 and 390 pixels wide are in [`docs/screenshots/p8a`](docs/screenshots/p8a).

What you will see, in order: an agent that finishes a task incorrectly and an independent verifier that says so; the context it was really given, rebuilt from a stored snapshot; a ranking of suspect items that cannot tell two conflicting items apart; a screening investigation with fresh baselines and a removal for each suspect plus a control; a follow-up with a replace and an add; a diagnostic investigation of a source run that never reached a verdict; and, for each, sample sizes, 95% intervals, the operational and the semantic effect side by side, and the limits of the evidence. The reports are then rebuilt from the database rows to prove they are reproducible.

Files written: `.context-autopsy/demo/autopsy-demo.db` (its own database, git-ignored) and `autopsy-demo-export.json` next to it, a sanitized export of IDs, hashes, counts and statistics (no memory or correction text). The demo reads no `.env` and sends nothing to Sentry. To plan a replay of a real recorded run without running it:

```
pnpm lab:replay --list
pnpm lab:replay --run <run ID> --candidate <revision> --repetitions 3 --max-total-requests 36
```

That prints the plan and the most model requests it could ever use. It is a dry run: no credentials, no network, and the source database is not modified.

To check stored investigation reports read-only (no model, no credentials, no write):

```
pnpm lab:inspect --db .context-autopsy/p9a-live/investigation.db
```

Public deployment of the read-only dashboard is live at https://7vignesh.github.io/context-autopsy/ (GitHub Pages static export of the committed dataset) and documented in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), which also covers the `CONTEXT_AUTOPSY_PUBLIC_DEMO=1` Node server mode. The first bounded live experiment, its predeclared plan and its actual sanitized results (partial, insufficient evidence) are in [docs/LIVE-VALIDATION.md](docs/LIVE-VALIDATION.md).

## Problem

An agent can finish with no errors and still be wrong. The usual causes are context problems:

- a stale memory that was true last month,
- two instructions that contradict each other,
- a missing fact that was never retrieved,
- a memory from another project leaking into this one.

Error-based observability does not flag these runs, because nothing failed. Reading the trace rarely shows which context item caused the wrong answer.

## Approach

1. **Context provenance.** Record every context item an agent receives (source, project, timestamp, retrieval rank, content hash) and link it to the spans that consumed it.
2. **Independent verification.** Judge outcomes with deterministic checks against fixture ground truth. An LLM may assist but is never the only verifier.
3. **Controlled counterfactual replay (P5, implemented).** Re-run the task in a disposable fixture with a suspect item removed or replaced, several times, and compare verified outcomes against a baseline with the same number of repeats.
4. **Attribution with stated uncertainty.** Report which items changed outcomes and how often, with sample sizes. One successful replay is never reported as proof of causality.
5. **Guards.** Basic and enhanced context guards that block or repair suspicious context, evaluated against a no-guard baseline.

## Architecture overview

```
apps/web              Investigation dashboard (P8) and GitHub Pages static demo (P9C), implemented
packages/dashboard-schema  Typed, validated read-only view models and dataset audit for the dashboard (P8)
packages/agent        Model adapter (P1) and agent runtime with restricted tools (P2), implemented
packages/context      Context model, ranking, assembly, provenance interfaces (P3, implemented)
packages/verifier     Independent outcome verification (P4, implemented)
packages/autopsy        Failure laboratory (P4); replay, investigations and attribution (P5), implemented; guards and remediation (P6)
packages/telemetry    Sentry instrumentation and redaction (P1, implemented)
packages/storage      SQLite persistence, retrieval provider, provenance store (P3, implemented)
benchmarks/           Scenarios, fixtures, runner, results (P4, P7)
```

Details and dependency rules: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Evidence and limitations

- **Verified live traces (P9B):** the source run trace has 16 spans; the investigation trace has 75 spans, 10 logs and 20 metrics with a 28.28 s root duration, confirmed by the maintainer in Sentry. The detailed result, trace IDs, request accounting and limitations are in [docs/LIVE-VALIDATION.md](docs/LIVE-VALIDATION.md).
- **Live result:** one predeclared scenario (`stale-api-version`), one model, baseline versus removing `mem-a01@1`, three repetitions per condition. The investigation is **partial** (provider `quota_exhausted`), both conditions had 0/2 conclusive passes, and the conclusion is **insufficient evidence**. The verified source failure was an `unrelated_change`; the context hypothesis was investigated but remained inconclusive. Billed cost was not measured.
- **Simulated evidence:** the dashboard public demo and the guard demonstration are SIMULATED. The offline-v1.1 benchmark table above is produced with a seeded random model over twelve fixed scenarios; its limitations are spelled out in [docs/EVALUATION.md](docs/EVALUATION.md). It is not a real-model failure rate, cost saving or proof of real-world protection.
- **Offline remediation validation (SIMULATED / OFFLINE):** after P9B, an optional operator-defined file-write scope was added to the original single-file `apply_patch` interface. Against the same sealed `stale-api-version` scenario with a scripted model, default writes allowed the unintended `src/index.ts` edit and failed `only-target-changed` (7/8); opt-in scope `src/api.ts` rejected that edit as `write_scope_denied` and passed all 8 checks; a failing single-file patch changed no file and failed the verifier. The scope is stored in local execution metadata, and a scoped run is explicitly refused for replay rather than silently replayed as unrestricted or labelled comparable. This verifies the enforcement mechanism only, not model behavior.
- **Live write-scope confirmation (one run, INCONCLUSIVE):** one authorized live run was later executed on merged `main` (`4f01b75`, Google `gemini-3.1-flash-lite`, same scenario/budgets as P9B, six-request ceiling, isolated database, scope `src/api.ts`). It ended **incomplete** (`request_budget_exceeded`) before verification: verifier **INCONCLUSIVE** (0 checks), 6 of 6 requests, 6 tool calls, 8,286 input / 278 output tokens, 34,247 ms. Only `src/api.ts` was written; two attempted `src/index.ts` edits were rejected as `write_scope_denied`. Trace ID `d186a55fd5b24e0095a9225887750cdb`, flush `flushed`; Sentry ingestion **manually confirmed** by the maintainer: 34.24 s root duration, 16 spans, 2 logs, 4 metrics, 2 issues, with the waterfall showing the model/tool hierarchy including one 29.75 s model call. The two rejected writes are confirmed from local execution history. One incomplete run is not a semantic verdict, failure rate or evidence of causation/effectiveness, and the P9B insufficient-evidence conclusion is unchanged. See [docs/LIVE-VALIDATION.md](docs/LIVE-VALIDATION.md).
- **No causal or general-accuracy claim:** one replay never proves causation; attribution reports state intervals, sample sizes and limits; the system refuses unsupported conclusions. See [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md) for the control-to-test matrix and residual risks.

## Documentation

- [docs/PRD.md](docs/PRD.md) product requirements
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) design
- [docs/EVALUATION.md](docs/EVALUATION.md) benchmark methodology
- [docs/SECURITY.md](docs/SECURITY.md) security model
- [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md) P9A security review, control-to-test matrix and dependency audit
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) published GitHub Pages static demo, Node server alternative, environment variables and smoke checks
- [docs/LIVE-VALIDATION.md](docs/LIVE-VALIDATION.md) predeclared plan and actual results of the first bounded live counterfactual investigation (P9B)
- [docs/FINAL-QA.md](docs/FINAL-QA.md) final judge-perspective QA (deployed site, static export, three browsers, four viewports), defects fixed, regression tests and the offline write-scope remediation validation
- [docs/FOSSEL-CASE-STUDY.md](docs/FOSSEL-CASE-STUDY.md) P11 Fossel case-study record: fixture provenance, pacing, verifier hardening and final P11B/P11C/P11D results
- [docs/FOSSEL-FEASIBILITY-PILOT.md](docs/FOSSEL-FEASIBILITY-PILOT.md) P11C single-baseline feasibility pilot (`p11-feasibility-v1`): predeclared protocol and conclusive static FAIL result (Sentry confirmed)
- [docs/FOSSEL-CONTROLLED-INVESTIGATION.md](docs/FOSSEL-CONTROLLED-INVESTIGATION.md) P11D controlled counterfactual investigation (`p11-controlled-v1`): 15 replays, result no_supported_effect and confirmed Sentry trace
- [docs/ROADMAP.md](docs/ROADMAP.md) milestones P0 to P11
- [docs/submission/dev-article.md](docs/submission/dev-article.md) DEV article draft for the Sentry Agent Tracing Challenge (tags `devchallenge`, `sentrychallenge`; not published)
- [docs/submission/demo-script.md](docs/submission/demo-script.md) 90–120 second demo script and reproducible local offline demonstration
- [docs/submission/screenshot-checklist.md](docs/submission/screenshot-checklist.md) which dashboard and Sentry screenshots to attach, and where
- [docs/screenshots/p8a](docs/screenshots/p8a) existing desktop and mobile dashboard screenshots (SIMULATED dataset)
- [AGENTS.md](AGENTS.md) contributor and coding-agent conventions

## Local development

Requirements: Node.js 22.13 or newer (tests ran on 22.21). `node:sqlite` prints an experimental warning, pnpm 11 (pinned in `packageManager`). Works from PowerShell, Git Bash, or a POSIX shell.

```
pnpm install
cp .env.example .env     # then edit .env locally; it is git-ignored
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm validate            # all of the above
pnpm smoke:agent         # live model call; needs credentials in .env, never run by CI
pnpm demo:provenance     # offline context provenance demo (mock model)
pnpm demo:failure        # offline failure laboratory demo (SIMULATED model behavior)
pnpm lab:build           # re-seal benchmarks/scenarios after editing the catalog
pnpm lab:pilot --scenario <id> --confirm-live   # live, one scenario, up to 6 requests (not run in CI)
pnpm demo:autopsy        # offline counterfactual replay demo (SIMULATED), see the quickstart
pnpm demo:guards         # offline guard comparison demo (SIMULATED)
pnpm demo:write-scope    # offline write-scope remediation regression (SIMULATED / OFFLINE)
pnpm lab:replay --run <id> --candidate <revision>   # dry run by default; --confirm-live needs a ceiling and credentials
pnpm case-study:build    # regenerate the committed P11 experiment config and sealed scenarios
pnpm demo:fossel         # offline P11 readiness validation (SIMULATED / OFFLINE)
pnpm lab:case-study      # P11 dry run by default; --confirm-live needs approval, --db and credentials
pnpm feasibility:build   # regenerate the committed P11C feasibility protocol config
pnpm lab:feasibility     # P11C single-baseline pilot dry run by default; live needs --confirm-live, --db, credentials
pnpm controlled:build    # regenerate the committed P11D controlled investigation protocol config
pnpm lab:controlled      # P11D controlled investigation dry run by default; live needs --confirm-live, --db, credentials
```

`pnpm format` rewrites files with Prettier. `pnpm build` runs workspace package builds, including `apps/web`; `pnpm build:web` builds the dynamic server and `pnpm build:web:static` builds the GitHub Pages export.

`.env` is read only by `pnpm smoke:agent`, and never overrides variables already set in your shell. The default provider is Google Gemini. Never commit `.env` and never paste real keys into issues or logs.

## License

MIT, see [LICENSE](LICENSE).
