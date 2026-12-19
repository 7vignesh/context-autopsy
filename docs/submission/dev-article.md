---
title: "Context Autopsy: debugging the context that broke my agent"
tags: devchallenge, sentrychallenge
---

# Context Autopsy: debugging the context that broke my agent

## What I Built

The run that looked healthy: the agent finished, every tool call succeeded, and it wrote “done”. Then the independent verifier read the files and disagreed. Nothing had thrown an error; the model had simply been handed stale, contradictory or cross-project context — a failure error monitoring cannot see.

So I built **Context Autopsy**, a forensic debugger for silent semantic failures:

- **Provenance.** Every delivered item records source, project, revision, timestamp and content hash; the assembled context is an immutable, rebuildable snapshot.
- **Independent verification.** A deterministic TypeScript AST verifier judges the final workspace, never trusting the agent report and never executing model output.
- **Counterfactual replay.** From the snapshot alone it re-runs the task with one item removed, replaced or added against fresh baselines with equal repetitions, reporting operational and semantic pass rates separately with sample sizes, Wilson/Newcombe 95% intervals and limitations.
- **Evidence-aware guards.** Guards run after retrieval and before the model call, only removing or reordering selected items. EnhancedGuard acts only on repeated, independent, integrity-checked replay evidence; it never edits a memory, and its advice is advisory.

The public demo at <https://7vignesh.github.io/context-autopsy/> is a static export of a committed **SIMULATED** dataset: no login, API key or database. Code: <https://github.com/7vignesh/context-autopsy>.

## Demo

Open <https://7vignesh.github.io/context-autopsy/>. It lands on “Audit event names: two memories disagree”.

![Context Autopsy featured investigation](https://raw.githubusercontent.com/7vignesh/context-autopsy/main/docs/screenshots/p8a/investigation-top-1280.png)

The first card answers what failed, which context was suspicious and what changed when context changed. The source run is a verified failure while the agent reported success. Two memories disagree on the audit event name; removing one improved the simulated pass rate, the other made it worse. Everything shown is **SIMULATED**.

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
pnpm bench:offline --dry-run # benchmark plan
pnpm dev:web                 # local dashboard
```

## How I Traced My Agent with Sentry

Sentry's Vercel AI SDK integration already creates model and tool spans. Through one telemetry boundary (`packages/telemetry`), Context Autopsy adds:

- **Agent run** (`context_autopsy.run`): run/conversation IDs, provider, model, tokens, verification result, failure class and stop reason.
- **Retrieval and assembly**: counts, timings, payload size and opaque IDs; memory text, queries, hashes, projects and paths stay local.
- **Verification** (`context_autopsy.verification`): verdict, check counts, failure category and time.
- **One investigation = one trace** (`context_autopsy.investigation`): a root span with four phases — source reconstruction, candidate analysis, intervention preparation, attribution calculation — and one `context_autopsy.replay` span per attempted run containing the existing agent run, model and tool spans. Every replay shares the investigation trace ID; no model span is duplicated.
- **Guard** (`context_autopsy.guard`): mode, policy version, decision/evidence counts, payload reduction and latency.

An exact-key allowlist drops unknown attributes and bad values. Prompts, completions, memory text, source code, tool arguments, paths, revision IDs, hashes, verifier observations and credentials are never sent; canary tests run through the real SDK into an in-memory transport. A flush is not proof of ingestion, so I confirmed both traces myself.

## What the Traces Showed

I ran one bounded live experiment with a predeclared scenario, intervention, seed and ceiling ([docs/LIVE-VALIDATION.md](https://github.com/7vignesh/context-autopsy/blob/main/docs/LIVE-VALIDATION.md)): Google `gemini-3.1-flash-lite`, `stale-api-version` (chosen for its simple task), removing `mem-a01@1`, baseline and removal at three repetitions each, at most six requests per run and 42 approved combined.

Both traces were confirmed in Sentry:

| Trace         | Trace ID                           | Confirmed in Sentry                                  |
| ------------- | ---------------------------------- | ---------------------------------------------------- |
| Source run    | `242ace28d978433bb3c210d1852d2a98` | 16 spans                                             |
| Investigation | `9fb45eabf2b24f2c84ad9b3574638f6e` | 75 spans, 10 logs, 20 metrics, 28.28 s root duration |

The investigation waterfall shows the hierarchy: investigation → phases → replay → agent run → model and tool spans → verification. The source trace has retrieval, assembly, agent and verification spans. The 10 logs and 20 metrics stay allowlisted; no prompt or memory text appears.

![Replay evidence drawer](https://raw.githubusercontent.com/7vignesh/context-autopsy/main/docs/screenshots/p8a/replay-evidence-1280.png)

**The source run** used 6 of 6 allowed requests, 5 tool calls, 8,295 input and 239 output tokens, and 8,144 ms. The verifier returned **FAIL**: 7 of 8 checks passed; `only-target-changed` failed — expected “only `src/api.ts` may change”, observed “changed `src/index.ts`”. The other seven checks passed. The verified failure is an **unrelated file change**, not a confirmed bad-context failure.

**The live investigation** is **partial**: during the third removal run the provider returned `quota_exhausted`; the last baseline run was skipped. Nothing was retried, no other provider or model was used, and the ceiling was not raised.

| Condition  | Planned / attempted | Conclusive | PASS / FAIL / INCONCLUSIVE | Semantic pass (95% Wilson) | Operational pass     | Tokens in / out | Mean latency |
| ---------- | ------------------- | ---------- | -------------------------- | -------------------------- | -------------------- | --------------- | ------------ |
| `baseline` | 3 / 2               | 2          | 0 / 2 / 0                  | 0/2 = 0% (0.0–65.8%)       | 0/2 = 0%             | 16,590 / 478    | 7,594.5 ms   |
| `remove-1` | 3 / 3               | 2          | 0 / 2 / 1                  | 0/2 = 0% (0.0–65.8%)       | 0/3 = 0% (0.0–56.1%) | 19,227 / 606    | 4,135.7 ms   |

The inconclusive removal run was an infrastructure error (`quota_exhausted`): not passing operationally, excluded from the semantic rate. Every conclusive replay failed with the same `unrelated_change` category. Against the fresh baseline: semantic +0.0 pp [−65.8, +65.8], operational +0.0 pp [−65.8, +56.1], assessment `insufficient_data`, evidence `insufficient_evidence`. The report says: “Not enough conclusive runs to compare. No conclusion is drawn.”

Removing `mem-a01@1` is not shown to have fixed the live failure, caused it or had no effect: the hypothesis was investigated but remained inconclusive. Two conclusive runs per side are below the comparison minimum, the investigation is partial, and the verified source failure was an unrelated change. The experiment used **34 of the 42 approved requests** (6 source + 28 replay; ceiling 36); billed cost was **unmeasured**. It shows the bounded pipeline, verifier, replay, attribution and redacted tracing working end to end.

## Traces and Screenshots

Confirmed traces: source 16 spans; investigation 75 spans, 10 logs, 20 metrics, 28.28 s root.

![SIMULATED offline benchmark on the dashboard](https://raw.githubusercontent.com/7vignesh/context-autopsy/main/docs/screenshots/p8a/benchmarks-1280.png)

## Bonus, only if supported by evidence

### One concrete simulated remediation example

In the **SIMULATED** demo dataset, two memories contradict: `mem-u02@1` claims upper snake case event names, `dec-u01@1` claims lowercase dotted words. NoGuard and BasicGuard leave both. EnhancedGuard reads stored replay evidence: removing `mem-u02@1` improved the simulated verified outcome in two independent investigations (+40 pp, 95% interval 5.4 to 65.9), while removing `dec-u01@1` made it worse (−55 pp, −78.1 to −20.2). It excludes `mem-u02@1`, keeps `dec-u01@1`, uses 6 of 7 evidence records (one set aside as diagnostic) and shrinks the payload 21.2%.

The remediation is advice, not an edit: “Review the memory. If you confirm it is obsolete, mark it as superseded with a new revision. The guard has not changed the memory.” It requires a person's approval. This shows the mechanism on simulated evidence, not a real-model result; no memory was modified.

![Guard analysis](https://raw.githubusercontent.com/7vignesh/context-autopsy/main/docs/screenshots/p8a/guard-analysis-1280.png)

### The offline benchmark

The offline-v1.1 benchmark is a seeded random program, not a language model; every number below is **SIMULATED**. The generated headline:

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

These numbers describe a framework check over twelve fixed scenarios sharing tasks and fixtures, not real-model accuracy, cost or proof of real-world protection. Intervals are approximate and uncorrected for multiple comparisons; clean controls are small; a harmless out-of-namespace removal by the hard boundary is not a false positive; no cost is computed; guards changed nothing in stale and validation-style families; and evidence-assisted results are optimistic because evidence and evaluation share task text ([docs/EVALUATION.md](https://github.com/7vignesh/context-autopsy/blob/main/docs/EVALUATION.md)).

### Other supporting evidence

- The public demo is a server-free static export of the committed **SIMULATED** dataset: no database, local mode, credentials or telemetry ([docs/DEPLOYMENT.md](https://github.com/7vignesh/context-autopsy/blob/main/docs/DEPLOYMENT.md)).
- The [security review and control-to-test matrix](https://github.com/7vignesh/context-autopsy/blob/main/docs/SECURITY-REVIEW.md) maps controls to tests and records a dependency audit with no known vulnerabilities at review time; [docs/SENTRY.md](https://github.com/7vignesh/context-autopsy/blob/main/docs/SENTRY.md) states what reaches Sentry.

#devchallenge #sentrychallenge
