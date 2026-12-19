---
title: "Context Autopsy: tracing the context that silently breaks an AI agent"
tags: devchallenge, sentrychallenge
---

# Context Autopsy: tracing the context that silently breaks an AI agent

> Draft for the Sentry Agent Tracing Challenge. Tags: `devchallenge`, `sentrychallenge`.
> Not published yet. Public demo: <https://7vignesh.github.io/context-autopsy/>.
> Code: <https://github.com/7vignesh/context-autopsy>.
> Recording: follow `docs/submission/demo-script.md`; the demo recording is not yet attached.
> Screenshots to attach: see `docs/submission/screenshot-checklist.md`; no screenshots are fabricated.

## What I Built

Context Autopsy is a forensic debugger for a specific kind of AI coding-agent failure: the run
finishes without an error, the agent says it succeeded, and the change is wrong because the model
was given stale, contradictory, missing or cross-project context.

It does four things:

1. **Records what the agent was actually given.** Every retrieved context item has a source,
   project, revision, timestamp and content hash. The assembled context is stored as an immutable
   snapshot, so it can be reconstructed after the memory store changes.
2. **Verifies the outcome independently.** A deterministic verifier inspects the final workspace
   with static checks. It never trusts the agent's summary and never executes model-produced code.
3. **Replays the run as a counterfactual experiment.** Starting only from the stored snapshot, it
   re-runs the task with one context item removed, replaced or added, against fresh baseline runs
   with the same number of repetitions. The attribution report gives pass rates with sample sizes,
   Wilson and Newcombe 95% intervals, separate operational and semantic effects, and explicit
   limitations.
4. **Uses evidence to guard future context.** Basic and enhanced context guards remove or reorder
   items after retrieval and before the model call. The enhanced guard acts only on stored replay
   evidence that is repeated, independent, intervention-specific and integrity-checked. It never
   invents correction text, never edits a memory, and its remediation advice is advisory.

The repository is a TypeScript pnpm workspace: `context`, `agent`, `verifier`, `storage`,
`autopsy`, `telemetry`, `dashboard-schema` and a Next.js dashboard in `apps/web`. The public demo is
a static export of a committed **SIMULATED** dataset, served at
<https://7vignesh.github.io/context-autopsy/>.

## Demo

- **Live public dashboard:** <https://7vignesh.github.io/context-autopsy/>. The home page opens the
  featured case, "Audit event names: two memories disagree". No login, API key, database or setup is
  needed. The dataset is a committed demonstration dataset produced by the real pipeline with a
  seeded simulated model; everything shown there is labelled **SIMULATED**.
  ![Context Autopsy featured investigation, desktop view](../screenshots/p8a/investigation-top-1280.png)
- **Walkthrough script:** `docs/submission/demo-script.md` gives a 90–120 second recording plan
  covering the problem, the real dashboard, the confirmed live Sentry waterfall, the counterfactual
  comparison and guards, plus a short reproducible offline local demonstration. The recording has
  not been attached yet; the script is ready for it.
- **One-command offline runs:** `pnpm demo:autopsy` runs the replay pipeline offline with a
  simulated model; `pnpm demo:guards` runs the guard comparison and remediation demo offline; see
  the reproducible commands below.

The featured dashboard case makes the workflow visible in one screen: the verifier says the run
failed while the agent reported success, two delivered memories disagree on the identifier to use,
and the replay conditions produce opposite observations with intervals and sample sizes. A first-time
visitor can follow "what failed, what was suspicious, what the replays observed" and then open the
full investigation.

![Investigation list with filters](../screenshots/p8a/investigations-list-1280.png)

## Code

- Repository: <https://github.com/7vignesh/context-autopsy> (MIT).
- Architecture and boundaries: [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md).
- Security model and control-to-test matrix: [`docs/SECURITY.md`](../SECURITY.md),
  [`docs/SECURITY-REVIEW.md`](../SECURITY-REVIEW.md).
- Deployment (GitHub Pages static export, plus the Node server alternative):
  [`docs/DEPLOYMENT.md`](../DEPLOYMENT.md).
- Test and CI: unit/integration tests and Playwright browser tests run offline on Ubuntu and Windows
  in GitHub Actions. No test makes a live model call or sends a real Sentry event.

Reproduce the offline parts from a clean checkout (Node 22.13+ and pnpm 11.13.1; no API key, no
Sentry account, no network):

```sh
pnpm install --frozen-lockfile
pnpm validate                      # lint, format, typecheck, unit/integration tests
pnpm demo:autopsy                  # offline counterfactual replay demo, SIMULATED
pnpm demo:autopsy --inspect        # reopen stored reports and rebuild them from rows
pnpm demo:guards --verbose         # offline NoGuard / BasicGuard / EnhancedGuard demo, SIMULATED
pnpm bench:offline --dry-run       # print the frozen offline benchmark plan; runs nothing
pnpm build:web && pnpm test:web    # production build and Playwright suite
pnpm build:web:static              # build the GitHub Pages static export
```

The dashboard can also be run locally with `pnpm dev:web` on `http://127.0.0.1:3000`. Local-only
database mode (`CONTEXT_AUTOPSY_MODE=local` with an absolute `CONTEXT_AUTOPSY_DB`) opens an existing
SQLite database read-only; it is never reachable from the public static export.

## How I Traced My Agent with Sentry

Sentry is the observability spine, not an afterthought. The model and tool spans come from Sentry's
Vercel AI SDK integration; the repository adds only the span structure the integration does not
provide, all through one telemetry boundary (`packages/telemetry`) with explicit redaction.

What is traced:

- **Agent run** (`context_autopsy.run`): run and conversation IDs, provider, model, token usage,
  outcome, verification result, failure class, stop reason and tool/file counts.
- **Context retrieval and assembly** (`context_autopsy.retrieval`, `.assembly`): counts, timings,
  payload size and opaque random snapshot/retrieval IDs. Content hashes, queries, memory text,
  project names and paths stay in the local SQLite store.
- **Independent verification** (`context_autopsy.verification`): verdict, check counts, failure
  category and verification time; no expected values, observations or source locations.
- **One investigation = one trace** (`context_autopsy.investigation`): a root span with four phases
  (source reconstruction, candidate analysis, intervention preparation, attribution calculation) and
  one `context_autopsy.replay` span per attempted replay run. Each replay span contains the existing
  agent run, model spans and tool spans; every replay in the investigation shares the investigation
  trace ID. No model or tool span is duplicated.
- **Context guard** (`context_autopsy.guard`): mode, policy version, counts (evaluated, allowed,
  warned, demoted, excluded), conflict/evidence counts, payload reduction and latency, with phases
  for conflict analysis, evidence lookup, decision processing and remediation advice.

Privacy and integrity are enforced by construction and tested offline with canary strings through the
real SDK with an in-memory transport:

- An exact-key attribute allowlist accepts only listed keys with valid value rules. Unknown keys and
  values that fail their rule are dropped, so free text cannot ride in an allowed key.
- Prompts, completions, memory text, source code, tool arguments, file paths, revision IDs, content
  hashes, verifier observations and credentials are never sent. Errors are rebuilt with a failure
  classification only; logs carry fixed event codes.
- Every rate in a report has a numerator and denominator; missing measurements are `null`.
- The privacy guarantees and their limits are documented in [`docs/SENTRY.md`](../SENTRY.md). A
  successful flush is not treated as proof of ingestion: the maintainer confirms traces manually in
  Sentry.

## What the Traces Showed

I ran one approved, bounded live experiment after predeclaring the scenario, intervention, seed and
ceiling in [`docs/LIVE-VALIDATION.md`](../LIVE-VALIDATION.md). The model was Google
`gemini-3.1-flash-lite`; the scenario was `stale-api-version` (chosen for task simplicity, not for
its outcome); the intervention was removing `mem-a01@1` from the recorded context. Three repetitions
per condition were planned (baseline and removal), with at most 6 model requests per run and 42
approved requests combined.

**Confirmed Sentry traces.** The maintainer manually confirmed ingestion in Sentry:

| Trace         | Trace ID                           | Confirmed in Sentry                                  |
| ------------- | ---------------------------------- | ---------------------------------------------------- |
| Source run    | `242ace28d978433bb3c210d1852d2a98` | 16 spans                                             |
| Investigation | `9fb45eabf2b24f2c84ad9b3574638f6e` | 75 spans, 10 logs, 20 metrics, 28.28 s root duration |

The investigation waterfall visibly confirms the custom hierarchy: investigation → phases → replay → agent
run → model/tool spans → verification. The source run has its own trace with retrieval, assembly,
agent and verification spans. This is the first live counterfactual investigation sent to Sentry, and
it shows the trace structure and correlation working on real provider calls with redacted telemetry.

![Replay evidence drawer with sample sizes, intervals and caveats](../screenshots/p8a/replay-evidence-1280.png)

**The source run.** It completed in 6 of 6 allowed model requests, 5 tool calls, 8,295 input and 239
output tokens (provider-reported), and 8,144 ms latency. The independent verifier returned **FAIL**:
7 of 8 checks passed and 1 failed, `only-target-changed` — expected "only `src/api.ts` may change",
observed "changed `src/index.ts`". The outcome class was `semantic_failure` (`verification_failed`);
the fault exposure stage was `response_received`. The other seven checks passed, including
`target-parses` and the `ordersUrl` checks for existence, parameters, return type, calling `buildUrl`
with the right argument, returning a value, and containing no hard-coded version or `/api` literal.

That distinction matters: the observed, verified failure in the source run is an **unrelated file
change**. The stale-memory hypothesis was the reason for choosing the intervention; it was not
established as the cause of the failure.

**The live investigation.**

- State: **partial**. During the third removal run the provider returned `quota_exhausted`; the last
  planned baseline run was skipped. Nothing was retried, no other provider or model was used, and
  the request ceiling was not raised.
- Runs: 6 planned, 5 attempted (baseline 2, removal 3), 1 inconclusive infrastructure error
  (`quota_exhausted`). All four conclusive runs failed with the same `unrelated_change` category as
  the source.
- Requests: **34 of 42 approved** were used (6 source + 28 replay); per-run maximum was 6 and the
  investigation ceiling was 36 with 28 observed and 0 reserved.
- Tokens and latency: baseline 16,590 input / 478 output tokens, mean 7,594.5 ms across 2 attempted
  runs; removal 19,227 input / 606 output tokens, mean 4,135.7 ms across 3 attempted runs; all
  replay runs 35,817 input / 1,084 output tokens, mean 5,519.2 ms across 5 attempted runs.
- Condition results: baseline 0/2 conclusive passes (0%, 95% Wilson 0.0–65.8%) and 0/2 operational;
  removal 0/2 conclusive (0%, 0.0–65.8%) and 0/3 operational (0%, 0.0–56.1%), with one inconclusive
  infrastructure error excluded from the semantic rate.
- Effect versus the fresh baseline: semantic +0.0 pp [−65.8, +65.8]; operational +0.0 pp [−65.8,
  +56.1]; assessment `insufficient_data`; evidence `insufficient_evidence`; conclusion **insufficient
  evidence** — "Not enough conclusive runs to compare. No conclusion is drawn."
- Billed cost: **unmeasured**. The provider is on a free tier and no billing record was checked; no
  cost figure is claimed.

**What the live experiment does not show.** It does not show that removing `mem-a01@1` fixed the live
failure, that the removed memory caused the original failure, or that removing it had no effect. Two
conclusive runs per side are below the minimum for a comparison, the investigation is partial, and
the verified failure itself was an unrelated change. The corpus item's influence remains an untested
hypothesis in the live setting. What the experiment does show is that the end-to-end live path —
bounded requests, independent verification, snapshot-based replay, attribution reporting with
refusal of an unsupported conclusion, SQLite persistence, and redacted Sentry tracing — works with a
real provider and that the report refuses to turn insufficient data into a story.

## Traces and Screenshots

Sentry traces (confirmed by the maintainer):

- Source trace `242ace28d978433bb3c210d1852d2a98` — 16 spans.
- Investigation trace `9fb45eabf2b24f2c84ad9b3574638f6e` — 75 spans, 10 logs, 20 metrics, 28.28 s
  root duration.

Screenshots to attach are listed exactly in
[`docs/submission/screenshot-checklist.md`](screenshot-checklist.md), including the Sentry waterfall
shots that must be captured from the maintainer's Sentry UI (none are committed or fabricated in the
repository) and the existing dashboard images:

- `docs/screenshots/p8a/investigation-top-1280.png` — featured investigation, case summary, start of
  "What failed"; used in **What I Built** / **Demo**.
- `docs/screenshots/p8a/investigations-list-1280.png` — list and filters; used in **Demo**.
- `docs/screenshots/p8a/replay-evidence-1280.png` — evidence drawer with pass rates, intervals,
  sample sizes and caveats; used in **What the Traces Showed**.
- `docs/screenshots/p8a/guard-analysis-1280.png` — guard decisions and evidence handling; used in
  **Bonus, only if supported by evidence**.
- `docs/screenshots/p8a/benchmarks-1280.png` — the SIMULATED benchmark headline; used in the
  simulated-remediation section.
- The 390-pixel-wide versions of the same files are available for a mobile screenshot if space
  allows.

The Sentry screenshots to capture before publishing are: the source trace waterfall (16 spans), the
investigation trace waterfall (75 spans, 28.28 s root), and the investigation logs/metrics view (10
logs, 20 metrics), with trace IDs visible and no fabricated counts. The P1 smoke trace is optional
bonus material only if already available.

## Bonus, only if supported by evidence

### Simulated remediation and the offline benchmark

The dashboard demo and the guard demonstration are **simulated**. They show the mechanism and the
reporting style; they are not real-model results.

- **What `pnpm demo:guards` shows:** the same task and context under NoGuard, BasicGuard and
  EnhancedGuard across eight situations (superseded memory, expired memory, cross-project
  contamination, a contradiction with no evidence, the same contradiction settled by repeated stored
  investigations, evidence that only supports replacement, insufficient evidence and a clean
  context). The model is a seeded random program swayed by the statements in its context. Guard
  decisions are deterministic, fail closed, and only remove or reorder delivered items. Remediation
  suggestions are advisory: nothing is edited, superseded or deleted, and anything that would change a
  memory is marked as needing a person's approval.
  ![Guard analysis: what each guard decided on a recorded context](../screenshots/p8a/guard-analysis-1280.png)
- **Why guards do not act on suspicion:** a guard needs repeated, independent, intervention-specific
  evidence whose corrected interval excludes no change. One investigation is not enough, a simulated
  investigation never influences a live run, and a hard namespace or content-hash boundary cannot be
  overridden by any evidence. The live P9B investigation was insufficient evidence, so it would not
  justify an evidence-based exclusion.

The offline-v1.1 benchmark is the authoritative quantitative artifact in this repository. Its
model is a seeded random program, not a language model; every number is **SIMULATED**, and the full
generated headline from the committed results follows. It is a framework check over twelve fixed
scenarios, not a real-model failure rate, cost saving or proof of real-world protection.

<!-- Generated SIMULATED headline block from the committed offline-v1.1 results; do not edit numbers by hand. -->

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

<!-- End generated SIMULATED headline block. -->

![SIMULATED offline-v1.1 benchmark headline and limitations on the dashboard](../screenshots/p8a/benchmarks-1280.png)

Limitations that must travel with that table: the model is simulated; there are twelve fixed
scenarios with shared tasks and fixtures; clean controls are small; intervals treat runs and
scenarios as specified, are not corrected for multiple comparisons, and are not hypothesis tests;
cross-project controls include a harmless out-of-namespace item that a hard boundary removes, so
context modification there is not counted as a false positive; no cost figure is computed because
no provider usage is observed; guards changed nothing in the stale and validation-style families,
where the faults leave no metadata or lexical signal; and the evidence-assisted result is
optimistic because evidence and evaluation share the same task text. The live P9B result above is
separate, exploratory and insufficient evidence; it is not a benchmark result.

### Other supporting evidence

- **Public demo with no server or secrets:** <https://7vignesh.github.io/context-autopsy/> is a
  static export of the committed **SIMULATED** dataset, built with `pnpm build:web:static` and
  deployed by GitHub Pages. It has no database, no local-mode code path at runtime, no credentials
  and no telemetry. The build strips local and credential variables and asserts the exported pages.
- **Reproducible offline evidence:** the committed offline-v1.1 results are produced by the frozen
  benchmark configuration and verified by `verifyResults`; the README headline and the table above
  are generated from those results, never hand-typed.
- **Safety and privacy by construction:** [`docs/SECURITY-REVIEW.md`](../SECURITY-REVIEW.md) maps
  each security control to the tests that would fail if it regressed, and records a dependency audit
  with no known vulnerabilities at the time of review. [`docs/SENTRY.md`](../SENTRY.md) documents the
  allowlist and the limits of what the in-memory tests can prove.
- **An honest ceiling:** no real-model benchmark, no general attribution accuracy, no measured
  guard effectiveness on real models and no causal proof are claimed. The project is useful because
  it makes the evidence boundary explicit, not because it promises a score.

_Tags: `devchallenge`, `sentrychallenge`._
