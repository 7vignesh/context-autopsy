# Roadmap

Milestones are sequential unless dependencies say otherwise. Each milestone ships on its own branch and pull request, with CI passing on Ubuntu and Windows. A milestone is complete only when every acceptance criterion has been checked.

Current milestone: **P11 complete; development frozen.** P0 to P11 are complete and merged; the DEV article has not been published and the recording has not been attached.

## Dependency overview

```
P0 Ã¢â€â‚¬> P1 Ã¢â€â‚¬> P2 Ã¢â€â‚¬> P3 Ã¢â€â‚¬> P4 Ã¢â€â‚¬> P5 Ã¢â€â‚¬> P6 Ã¢â€â‚¬> P7 Ã¢â€â‚¬> P9 Ã¢â€â‚¬> P10
                   Ã¢â€â€š                              Ã¢â€“Â²
                   Ã¢â€â€Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬> P8 (needs P3, P5; completes after P7 data) Ã¢â€â‚¬Ã¢â€Ëœ
```

P8 can start after P5, since it needs stored investigations. It needs P7 results to show benchmark views.

## P0: Repository and specification foundation

Depends on: none.

Acceptance:

- pnpm workspace installs with a lockfile.
- Lint, format check, typecheck, and tests pass locally and in CI on Ubuntu and Windows.
- Documents in `docs/`, README, and AGENTS.md exist and are consistent.
- `.env` is ignored and untracked; `.env.example` is tracked; no credentials are committed.
- Published to GitHub on `main`.

## P1: Sentry instrumentation and verified live model call

Depends on: P0.

Acceptance:

- `telemetry` initializes Sentry from environment variables, and is a no-op without a DSN.
- One live model call (opt-in script, not part of CI) appears in Sentry as an agent trace with model, token usage, and latency.
- Redaction tests pass with canary secrets. Offline tests use a fake transport.
- The user supplies keys locally. No key is committed.

## P2: Agent runtime and restricted tools

Depends on: P1.

Acceptance:

- Agent loop with step, token, and time limits, using the Vercel AI SDK.
- Allowlisted tools confined to a temporary fixture directory. Path escape tests pass on Windows and Linux.
- No shell tool. Offline tests use a fake model.

## P3: Context retrieval and provenance

Depends on: P2.

Acceptance:

- Context item and revision model with validation, hashing and immutable revisions.
- Retrieval interface and a deterministic lexical SQLite provider with namespace isolation.
- Deterministic assembly with exclusion reasons and immutable snapshots.
- Model request provenance captured at the request boundary, with prepared, attempted and completed states, linked to the run and trace.
- SQLite persistence (`node:sqlite`) with versioned migrations. The driver decision is documented and installs on both operating systems without a compiler.
- Sentry counts and opaque IDs only. No context content leaves the machine.
- Package boundaries enforced by a test.
- Retrieved content is passed to the model as delimited, untrusted data.

## P4: Controlled failure scenarios and independent verification

Depends on: P3.

Acceptance:

- A validated, versioned, hash-sealed scenario format that loads independently, with ground truth kept apart from everything the model sees.
- At least two task variants each for stale, contradictory and cross-project faults, with a matched clean control for each, and the planted item verified to be retrieved and selected before any model is involved.
- An independent verifier (`packages/verifier`): deterministic static convention checks on the syntax tree (not proof of behavior), never executes model output, returns PASS, FAIL or INCONCLUSIVE with checks, categories and evidence references.
- Semantic failures kept apart from budget, timeout, provider and infrastructure failures.
- A scenario runner on the existing runtime, retrieval, assembly and provenance, storing executions and verdicts (migration 2) and correlated with Sentry through opaque IDs.
- `pnpm demo:failure` (simulated models, labelled) and an explicit, capped live pilot command that is not run by tests.

## P5: Counterfactual replay and context attribution

Depends on: P4.

Status: implemented and merged. Delivered:

- Tool execution history, persisted and bounded (migration 3).
- Historical replay from a recorded, hash-checked snapshot (`fixedContext`), with remove, replace and add interventions and fresh baselines.
- Explainable candidate suspicion that never sees the hidden labels, with manual selection.
- A seeded, budget-bounded investigation runner, versioned attribution reports (Wilson and Newcombe intervals) and SQLite storage with immutable results and ownership leases (migrations 4 and 5).
- Investigation traces in Sentry, with allowlisted attributes only.
- `pnpm demo:autopsy` (offline, SIMULATED) and `pnpm lab:replay` (dry run by default; live needs explicit confirmation).

Not done at P5: no live replay had been run, and no measured attribution accuracy exists. One bounded live investigation was later executed in P9B (partial, insufficient evidence; see docs/LIVE-VALIDATION.md).

Acceptance:

- Replay with remove, replace, and add interventions, N repeats, and a baseline with the same N.
- Attribution reports effect size, N, and interval. No single-replay causal claims.
- Replay confined to disposable fixtures. Tested offline with a stochastic fake model.

## P6: Context guards and remediation

Depends on: P5.

Status: implemented and merged. Delivered: a typed guard interface with NoGuard, BasicGuard and EnhancedGuard; a versioned, validated policy with a configuration hash; guards applied after assembly without backfill and with byte-identical no-op payloads; evidence-aware protection from stored P5 investigations with intervention-specific, corrected, repeated and integrity-checked evidence; a deterministic advisory remediation engine; guard persistence (migration 6); guard spans and allowlisted attributes in Sentry; `pnpm demo:guards`.

Not done, by design: no real-model evaluation of any guard, so no measured accuracy, false-positive rate or benefit. That is P7.
Acceptance:

- Basic and enhanced guards behind one interface.
- Guards are tested for blocking faulty items and for not altering clean contexts.
- Remediation suggestions are produced from attribution results.

## P7: Reproducible benchmark experiments

Depends on: P4, P5, P6.

Status: implemented and merged (pull request 7). The offline benchmark framework (P7A) and its first complete run (P7B) are done: a frozen configuration, isolated evidence and evaluation phases, interleaved execution, metrics with explicit denominators, paired and clustered intervals, verifiable results and `pnpm bench:offline`. Results for 1440 SIMULATED executions are committed in `benchmarks/results/offline-v1.1/`. Not done, by design: any run against a real model, any cost figure, and any claim of real-world accuracy. Those need a later milestone with real providers and explicit approval.

Acceptance:

- Runner executes baseline, basic guard, and enhanced guard over all scenario families, with repeats.
- Results file meets the reproducibility requirements in EVALUATION.md, produced by the runner and not edited by hand.
- Report includes accuracy, attribution accuracy, false positives, latency, tokens, and cost with intervals.
- README links to real results only after they exist.

## P8: Investigation dashboard

Depends on: P3 and P5, with benchmark views after P7.

Acceptance:

- Next.js and Tailwind app reads from local storage.
- Shows a run's context provenance, verdict, replay conditions, and attribution with sample sizes.
- Playwright end-to-end tests pass on seeded data in CI.

Status: implemented and merged (pull request 8). Demo mode reads a committed SIMULATED dataset generated by the real pipeline; local mode reads a database read-only. The investigations page opens with a featured case that answers what failed, which context was suspicious and what the replays observed. Playwright tests run in CI on Ubuntu and Windows against a production build: demo mode, local mode on synthetic fixture databases (read-only access checked by file hash), unreadable data, keyboard focus and client-bundle boundaries. Everything shown in demo mode is SIMULATED; no real-model result exists.

## P9: Security hardening, integration testing and deployment

Depends on: P7, P8.

Acceptance:

- Review against SECURITY.md, with tests for each stated control.
- End-to-end integration test of run, replay, and report on Windows and Linux.
- Documented local install and run. Any deployment is optional and documented.
- Dependency audit completed, and findings recorded.

Status: P9A merged (pull request 9): security review, control-to-test matrix and dependency audit in `docs/SECURITY-REVIEW.md`; complete-pipeline integration test in `tests/pipeline-integration.test.ts` (CI on Ubuntu and Windows); public-demo deployment guide in `docs/DEPLOYMENT.md`. P9B executed the predeclared live experiment once after explicit approval: one source run (`stale-api-version`, verified FAIL) and one live investigation (`baseline` vs removing `mem-a01@1`, three repetitions per condition), which is **partial** because it stopped on provider `quota_exhausted`. Actual use was 34 of the approved 42 model requests; result is **insufficient evidence** (baseline and removal both 0/2 conclusive passes; semantic effect +0.0 pp [-65.8, +65.8]) and no conclusion is drawn. Sanitized results, trace IDs and limitations are in `docs/LIVE-VALIDATION.md`; the SIMULATED benchmark and all scenario, verifier, budget and seed definitions are unchanged. P9B was merged as pull request 10 after CI on Ubuntu and Windows, and the maintainer confirmed Sentry ingestion of both live traces (source 16 spans; investigation 75 spans, 10 logs, 20 metrics, 28.28 s root duration). P9C (pull request 11, merged) published the read-only public demo on GitHub Pages at https://7vignesh.github.io/context-autopsy/ as a server-free static export of the committed SIMULATED dataset (`pnpm build:web:static`, `.github/workflows/pages.yml`, base path `/context-autopsy`); the Pages workflow succeeded, and live smoke checks confirmed the featured redirect, investigation list and filters, benchmarks, guard analysis, the 404 fallback and desktop/mobile layouts with no console errors. The dynamic server and the local developer workflow are unchanged. P10 submission materials are prepared in docs/submission/ (DEV article draft, demo script, screenshot checklist); the DEV article is not published and no recording is attached.

## P10: Demo, documentation and hackathon submission

Depends on: P9.

Acceptance:

- Demo script and recording based on real, reproducible runs.
- Documentation and README match the final implementation, including limitations.
- Submission materials reference actual results and the Sentry traces.

Status: submission package prepared in docs/submission/: dev-article.md (draft, not published), demo-script.md (90–120 s script; recording not attached) and screenshot-checklist.md (existing dashboard captures plus Sentry captures still to be taken by the maintainer). README updated with the public demo, reproducible commands, evidence and limitations. All submission links verified; no benchmark results, scenarios, verifiers, seeds or live traces were changed. The DEV article must not be published until the maintainer attaches the Sentry screenshots and reviews the draft.

## P11: Controlled real-model case study on Fossel (P11A preparation)

Depends on: P9B/P10. P11A runs no live model request; P11B (live execution) requires explicit approval.

Acceptance:

- Inspect Fossel issues #184, #185 and #189 and select the most feasible small task involving outdated context, using an isolated minimal fixture derived from a pinned public revision with licensing and provenance. Real historical code is kept distinct from deliberately constructed experimental memories; no claim is made that faulty memory caused the original bug. Fossel's working repository, production memory database, hooks and user configuration are never modified.
- Design a three-condition study (baseline; intervention removing one suspected item; negative control removing an unrelated comparable item), 5 repetitions per condition plus one source run, at most 16 runs, 6 model requests per run and a combined ceiling of 96. Fresh workspaces, matched settings, frozen schedule, independent verification and existing provenance/replay/statistics machinery; labels and expected answers never reach the model or suspicion heuristics. Retain every outcome and never rerun for favorable evidence.
- Prepare opt-in experiment-specific request pacing of at most 8 requests per minute, enforced at the model-request boundary across the entire experiment, with timeout accounting that leaves previous experiment budgets and global protections unchanged. Distinguish deliberate pacing time from model latency. Preserve six-request ceiling, zero retries, provider-failure stop and no fallback. Test offline.
- Preserve existing sealed scenarios/results/seeds/verifier expectations, deployment/dashboard, telemetry allowlist, workspace confinement and no execution of model code. Use separate experiment configuration and isolated database; report a blocker instead of bypassing safeguards.
- Offline readiness validation of fixture, verifier, negative control, intervention fidelity, pacing, provenance and report generation; full regression suite, `pnpm validate`, builds and dashboard checks; predeclared protocol with exact revision, task, conditions, schedule, budgets, acceptance criteria, limitations, stop rules and commands.
- Mandatory stopping point: no live model request, Sentry event, billing or 96-request execution in P11A.

Status: P11A/P11B completed and preserved (PR #16). Issue #184 selected (smallest, statically verifiable parser + guard fix) over #185 and #189. Fixture `benchmarks/fixtures/fossel-hook-input` from public Fossel revision `8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b` (MIT, provenance recorded); five deliberately constructed context items distinguish suspected `mem-h01@1` and negative control `mem-h05@1`. Frozen configuration and sealed scenarios in `experiments/fossel-hook-input/`; opt-in `RequestPacer` (8 rpm, 7,500 ms minimum spacing, shared across source + all replays), sealed timeout 60,000 + 45,000 = 105,000 ms; migration 8 stores pacing wait and model call time separately. A pre-live hardening amendment (2026-12-20, before any observation) replaced loose verifier call checks with conservative control-flow and parser rules (`early_return_if_null` and `json_object_or_null`, case-study verifier revision `p11-hardened-1`), rejected the previously identified false positives, regenerated the scenario/control hashes, and left the task, fixture, context, conditions, schedule, budgets and 96-request ceiling unchanged. Offline demo (`pnpm demo:fossel`), adversarial tests, dry run and validation passed. **P11B live result:** the single six-request investigation ran exactly once (source trace `3323cc546f8d4c6abb90a471c5737fb8`; investigation trace `6d1bd4ae3fc34113862613a04cae1c6e`): 16 runs (one source + 15 replays), 96/96 requests, every verdict INCONCLUSIVE (0 checks, `incomplete_run`/`request_budget_exceeded`), no verification reached; 12/16 runs applied both target patches but patch success is not correctness. All outcomes and INCONCLUSIVE verdicts are preserved; see [FOSSEL-CASE-STUDY.md](FOSSEL-CASE-STUDY.md).

## P11C: Fossel case-study feasibility pilot (experimental-only protocol)

Depends on: P11A/P11B. Preserves the original P11/P11B experiment and all INCONCLUSIVE verdicts.

Acceptance:

- Declare a separate versioned experimental protocol (`p11-feasibility-v1`) allowing at most 12 model requests for one baseline pilot, without changing the historical six-request ceiling or any historical configuration.
- Use the identical historical fixture, task, original baseline context, provider, model and hardened verifier (`p11-hardened-1`); retain 7,500 ms pacing; predeclare bounded token, tool and timeout limits accounting for accumulated full-file context and pacing and verify environment caps cannot override them; zero retries, no fallback, no billing changes, new isolated database.
- Predeclare that the pilot may serve as a new investigation source only if it reaches an independent conclusive PASS/FAIL verdict and satisfies all provenance requirements; never counted as a baseline repetition; PASS and FAIL equally acceptable.
- Validate offline (ceiling, pacing, cancellation, provenance, regression compatibility), record protocol/fingerprints before live execution, obtain green CI, then execute exactly one live baseline pilot and report; stop after reporting whether PASS, FAIL or INCONCLUSIVE.

Status: **completed once; conclusive static FAIL.** Protocol/config `p11-feasibility-v1` in `experiments/fossel-feasibility/config.json` (SHA-256 `9edd4ad74558deb5971151248d722c3ab0d2b36f23a234c9719d96168ff06187`); P11C trace `af009b2d1bed46b6958fe06231b7fa33`, 10/12 requests, 90,725 input/1,038 output tokens, 12/13 checks passed (failed `parse-hook-payload.rule_1`, `missing_required_pattern`, static pattern only), verdict FAIL/`semantic_failure`; Sentry ingestion manually confirmed from screenshots: 1.16 min root, 24 spans, 2 logs, 4 metrics, 0 issues. It is preserved as the P11D historical source (not a baseline repetition); billed cost unmeasured. See [FOSSEL-FEASIBILITY-PILOT.md](FOSSEL-FEASIBILITY-PILOT.md).

## P11D: Fossel controlled counterfactual investigation (experimental-only protocol)

Depends on: P11C conclusive FAIL source. Preserves all earlier experiments, databases, configurations and INCONCLUSIVE verdicts.

Acceptance:

- Use the completed P11C pilot as historical source (read-only; never a baseline repetition); baseline original context, intervention remove `mem-h01@1`, negative control remove `mem-h05@1`, five fresh repetitions per condition, original frozen balanced schedule and intervention definitions.
- Matched settings: gemini-3.1-flash-lite, 12 requests/run, 20 tools, 200,000 tokens, 2,048 output, 150,000 ms timeout, 7,500 ms global pacing, zero retries/no fallback/no billing/no operator write scope, combined maximum 180 requests; separate investigation database preserving pilot DB.
- Verify effective settings and source fidelity before execution; commit protocol/fingerprints and obtain green CI for implementation changes; execute one investigation only; stop after final report; no further live experimentation authorized; no merge/dashboard/submission-article changes.

Status: **completed once; formal conclusion `no_supported_effect`.** Protocol `p11-controlled` / `p11-controlled-v1` config in `experiments/fossel-controlled/config.json` (SHA-256 `266699ee691467ec83ca43e81acbad45730a678bcf98bbda716b13af19067b53`); migration 9 records the protocol. 15 replays, five per condition (baseline original context; intervention remove `mem-h01@1`; negative control remove `mem-h05@1`); 155/180 approved replay requests; 1,468,409 input / 19,172 output tokens; six conclusive static verifier failures, nine inconclusive runs (eight request-budget stops, one output-limit stop); baseline 0/3 conclusive passes, suspected-memory removal 0/3, negative control no conclusive runs; operational 0/5 each; intervention semantic effect 0 pp [−56, +56] (`no_difference_observed`), negative control `insufficient_evidence`; no provider failures/retries; billed cost unmeasured; static verification, not runtime correctness. Sentry trace `b1ca4dd8fd954f038167082115ecb971` manually confirmed from screenshots: 19.29 min root, 359 spans, 30 logs, 60 metrics, 3 issues, nested investigation/agent/model/tool hierarchy. See [FOSSEL-CONTROLLED-INVESTIGATION.md](FOSSEL-CONTROLLED-INVESTIGATION.md).
