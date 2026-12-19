# Product Requirements

Status: specification. Nothing here is implemented in P0.

## Problem

Agents fail silently when their context is wrong. Existing tracing shows what happened but not which context item made the result wrong.

## Target users

- **Agent developers** who ship tool-using agents with memory or retrieval and need to debug wrong-but-successful runs.
- **Agent platform and QA engineers** who want regression benchmarks for context hygiene.
- **Researchers** who want a reproducible harness for context-attribution experiments.

## User journeys

1. **Investigate a bad run.** A developer sees a wrong answer with a clean trace. They open the investigation for that run, see the context items the agent received with provenance, and see which items are suspicious. They run counterfactual replays and read a ranked attribution with sample sizes and confidence limits.
2. **Verify a fix.** The developer removes or fixes the flagged item, reruns the scenario repeatedly, and sees verified task accuracy before and after.
3. **Evaluate guards.** A researcher runs the benchmark with no guard, a basic guard, and an enhanced guard, and gets a report with accuracy, attribution accuracy, latency, tokens, cost, and false positives.
4. **Inspect in Sentry.** A developer opens the Sentry trace for a run and finds spans for retrieval, model calls, tools, verification, and replay, with redacted attributes and context item identifiers.

## Functional requirements

- FR1. Run an agent task against a disposable fixture with restricted tools.
- FR2. Record context items with source, project, timestamp, rank, content hash, and the spans that used them.
- FR3. Verify outcomes with deterministic checks against fixture ground truth. LLM judges are optional supplements.
- FR4. Replay a run with context items removed or replaced, N times per condition, including an unmodified baseline.
- FR5. Attribute outcome changes to context items and report effect size, sample size, and uncertainty.
- FR6. Detect suspected stale, contradictory, missing, or cross-project context.
- FR7. Apply basic and enhanced guards and measure their effect.
- FR8. Run a benchmark suite and write results with full configuration.
- FR9. Emit Sentry agent traces with redaction by default.
- FR10. Persist runs, context items, replays, and verdicts in local SQLite.
- FR11. Show investigations in a local web dashboard.

## Non-functional requirements

- NFR1. Runs on Windows and Linux. macOS is expected to work but is not a stated target.
- NFR2. No external service is required except an optional model provider and optional Sentry.
- NFR3. Default tests are offline and deterministic.
- NFR4. No raw prompts, source code, memory contents, or credentials reach Sentry by default.
- NFR5. Every reported number is reproducible from recorded configuration, seeds, model identifiers, and versions.
- NFR6. Replay never touches files outside its disposable fixture.
- NFR7. Strict TypeScript, linted and formatted, enforced in CI.

## MVP scope

Milestones P1 to P8: Sentry-traced live model call, restricted-tool agent, provenance, four failure scenario families with verifiers, counterfactual replay with attribution, guards, a benchmark runner, and a local dashboard. P9 adds release readiness and the public demo; P10 prepares the hackathon submission materials in `docs/submission/`.

## Non-goals

- Proving causality. Replay gives experimental evidence under stated assumptions, not proof.
- Deterministic LLM behavior.
- A general agent framework or hosted service.
- Production-data debugging. Investigations run on fixtures and recorded runs.
- Dependence on Fossel or its data. A Fossel adapter may exist later as an optional integration.
- Docker, cloud, or hosted-database requirements.

## Acceptance criteria

Per milestone in [ROADMAP.md](ROADMAP.md). The product-level criteria:

- A benchmark run on Windows and Linux produces a results file containing configuration, seeds, model identifiers, repeat counts, and per-condition metrics.
- Attribution reports include sample sizes and never present a single replay as established cause.
- Clean-context control scenarios report a measured false-positive rate.
- A secret scan of a Sentry event payload from a default run finds no prompt, memory, or credential content.
