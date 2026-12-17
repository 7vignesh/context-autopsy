# Architecture

Status: design. P0 contains only empty package placeholders.

## Components

| Path                 | Responsibility                                                                                          | Milestone |
| -------------------- | ------------------------------------------------------------------------------------------------------- | --------- |
| `packages/telemetry` | Sentry initialization, span helpers, attribute redaction. The only package importing `@sentry/node`.    | P1        |
| `packages/agent`     | Agent loop on the Vercel AI SDK, provider selection, restricted tool set. Only package calling models.  | P2        |
| `packages/context`   | Context item model, retrieval from memory stores, provenance records.                                   | P3        |
| `packages/storage`   | SQLite schema and repositories for runs, items, replays, verdicts. Only package touching the DB driver. | P3        |
| `packages/verifier`  | Deterministic outcome checks against fixture ground truth. Pure functions, no I/O to models.            | P4        |
| `packages/autopsy`   | Suspicion detection, counterfactual replay orchestration, attribution statistics, guards.               | P5, P6    |
| `apps/web`           | Next.js and Tailwind dashboard for investigations.                                                      | P8        |
| `benchmarks/`        | Scenario definitions, disposable fixtures, runner, committed results.                                   | P4, P7    |

## Package dependency boundaries

```
apps/web ──> autopsy ──> agent ──> context
                │          │         │
                │          └──> telemetry
                ├──> verifier
                ├──> storage
                └──> context, telemetry
```

Rules:

- Arrows are the only allowed imports. No cycles.
- `verifier`, `storage`, `telemetry` import no other workspace package. `context` imports none except shared types it defines itself and exports.
- Shared domain types (context item, run, verdict) are defined in the lowest package that needs them and imported upward.
- Sentry, SQLite, and model SDKs are each confined to one package (see table). Domain packages receive them through small interfaces.
- `benchmarks/runner` consumes packages through public exports.

These rules should be enforced by a lint rule or test once P1 adds real imports.

## Agent execution lifecycle

1. Load a scenario and materialize its fixture into a fresh temporary directory.
2. Retrieve context items for the task. Record each as a provenance entry.
3. Assemble the prompt. Retrieved items are inserted as delimited, labeled data.
4. Run the model and tool loop with a step limit. Tools are restricted to the fixture directory.
5. Collect the outcome (answer and fixture state).
6. Run the independent verifier. Store the verdict.
7. Dispose of the fixture directory.

Each stage is a Sentry span. A model or tool error is a normal error. A verifier failure on an otherwise successful run is the silent-failure signal.

## Context provenance model

A context item records:

- `id`: stable identifier
- `contentHash`: SHA-256 of the content (the content itself stays in local storage)
- `source`: memory store, document, tool result, or system prompt
- `project`: owning project or namespace
- `createdAt`, `retrievedAt`, and `validAt` or `supersededBy` where known
- `rank` and `score` from retrieval
- `usedBySpans`: spans in which the item was in the prompt

Provenance is observational. It shows what the agent was given, not what influenced the output.

## Counterfactual replay flow

1. Select a failed run (verifier verdict is incorrect) and its recorded context set.
2. Select candidate items using heuristics: age against validity, conflict with other items, project mismatch, or a missing expected fact.
3. For each candidate, define interventions: remove, replace with a corrected item, or add the missing item.
4. Replay each condition N times in fresh fixtures, including N baseline replays with unmodified context.
5. Verify every replay independently.
6. Compare the pass rate per condition with the baseline and report the difference, N, and an interval.
7. Rank candidates. Report an item as a probable contributor only when the effect is consistent across repeats. Report weak or unclear evidence as such.

Interactions between items are real. Single-item interventions can miss combined effects, so pairwise interventions are an explicit follow-up for suspicious sets.

## Independent verification

A verdict comes from checks that do not rely on the agent's self-report or an LLM's opinion:

- exact or structured comparison of the answer against fixture ground truth,
- inspection of fixture state after the run (files, records),
- constraint checks (for example, the answer cites the current value, not the superseded one).

An LLM judge may add information to a report. It cannot be the only basis for a pass or fail.

## Sentry instrumentation strategy

- `@sentry/node` initialized from environment variables only. No DSN means Sentry is disabled and everything else still works.
- Model and tool spans come from the Sentry Vercel AI integration (`@sentry/node` 11.x with `ai` 7.x). This repository adds one parent `agent run` span for run IDs and verified outcomes. Retrieval, verification, and replay spans arrive with their milestones.
- Span attributes carry identifiers, hashes, counts, token usage, latency, model name, verdict, and condition names. They do not carry prompts, completions, memory text, source code, or file paths from user machines.
- Redaction happens in `telemetry` through `beforeSend`, `beforeSendSpan`, `beforeSendLog`, and `beforeSendMetric` hooks. Attributes are filtered through an explicit allowlist of exact keys with value rules, errors are reduced to a failure classification, and logs carry fixed event codes only. The SDK's own data collection is also switched off explicitly. Details and limits: [SENTRY.md](SENTRY.md).
- Full content stays in local SQLite and is linked to Sentry traces by trace ID.
- Opt-in content capture, if ever added, must be explicit and documented in SECURITY.md.

## Storage architecture

- Local SQLite file under a git-ignored data directory. No server.
- Tables (provisional): `runs`, `context_items`, `provenance_links`, `replays`, `verdicts`, `benchmark_results`.
- Schema migrations are versioned SQL applied at startup.
- The SQLite driver choice (built-in `node:sqlite` versus a native module) is deferred to P3. The decision must keep installation working on Windows and Linux without a compiler toolchain.
- Benchmark results are also written as JSON files in `benchmarks/results/` so they can be reviewed in git.

## Optional Fossel integration

Fossel may later be an adapter implementing the context retrieval interface. It is optional, read-only, and tested against synthetic fixtures. Nothing here depends on Fossel production data.
