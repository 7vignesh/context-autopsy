# Context Autopsy

A forensic debugger for AI agents. It investigates silent semantic failures: runs where every model call and tool call succeeds, but the answer is wrong.

Built for the Sentry Agent Tracing Challenge. MIT licensed.

## Current status

**Milestones P0 to P3 are implemented and merged. P4 (failure laboratory and independent verifier) is implemented and under review.** There is no counterfactual replay, no attribution, no guards, and no dashboard yet. **No real model has been run on the laboratory scenarios, so this repository contains no failure rates.** What exists:

- A pnpm workspace with six empty package placeholders (`export {}`) and strict TypeScript.
- ESLint, Prettier, and Vitest, wired to root scripts.
- A small test suite for repository invariants (layout, `.env` handling, secret-shaped literals).
- A GitHub Actions workflow that runs install, lint, format check, typecheck, and tests on Ubuntu and Windows.
- The specification documents in `docs/`.
- P1: validated configuration, a Sentry telemetry boundary (`packages/telemetry`) with privacy filtering, a Google and OpenAI model adapter with bounded requests and error classification (`packages/agent`), and `pnpm smoke:agent`, a live smoke test that makes at most 3 model requests, with deterministic verification, and that requires both provider credentials and `SENTRY_DSN` before it makes any request. See [docs/SENTRY.md](docs/SENTRY.md).

- P4: a failure laboratory. 12 hash-sealed scenarios (`benchmarks/scenarios`) over a synthetic repository: two stale-context, two contradictory-context and two cross-project tasks, each with a matched clean control. An independent verifier (`packages/verifier`) judges the final workspace with static convention checks on the TypeScript syntax tree. A PASS means the change has the expected shape, not that it is behaviorally correct. It never runs model output and does not trust the agent's own report. A runner (`packages/autopsy`) executes a scenario on the existing runtime, tracks how far the planted item got (not retrieved, excluded, selected, attempted, response received), stores the execution and verdict, and correlates them with Sentry using opaque IDs. `pnpm demo:failure` shows it with **simulated** models. `pnpm lab:pilot` is an explicit, capped live command. It has been run once by the maintainer on one scenario: the run used all six allowed requests and ended `INCOMPLETE` with an INCONCLUSIVE verdict, so no semantic result exists (see [docs/EVALUATION.md](docs/EVALUATION.md)). **This repository contains no failure rates.**
- P3: a local context store on `node:sqlite` (`packages/storage`), validated immutable context revisions (`packages/context`), deterministic lexical retrieval, deterministic context assembly with exclusion reasons, and model request provenance captured at the request boundary. Each run's assembled context is saved as an immutable snapshot, so it can be rebuilt after a memory changes. Run `pnpm demo:provenance` for an offline demonstration with a mock model and synthetic memories. It is a plumbing demonstration, not a benchmark: delivery is recorded, influence is not. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- P2: `runAgentTask`, a bounded coding-agent runtime that works on a disposable copy of a synthetic fixture through four restricted tools (`list_files`, `read_file`, `search_files`, `apply_patch`), with request, token and tool budgets, timeout and cancellation, structured execution records, and a demo fixture in `benchmarks/fixtures/ts-notes-demo`. Workspace operations are serialized, and verification uses a complete snapshot or fails. It has only been run against mock models. No live P2 run has been made. Filesystem confinement is not an OS sandbox; see [docs/SECURITY.md](docs/SECURITY.md).

P1 is verified two ways. The automated tests are offline: mock models, a fake HTTP endpoint, and an in-memory Sentry transport. In addition, the maintainer ran `pnpm smoke:agent` once against Gemini (`gemini-3.1-flash-lite`: 2 model calls, 1 tool call, 315 input and 31 output tokens, verification passed) and confirmed the trace in Sentry. Details and caveats are in [docs/SENTRY.md](docs/SENTRY.md).

Everything described under "Planned" below is a design, not working code. No benchmark has been run, and this repository contains no results. See [docs/ROADMAP.md](docs/ROADMAP.md).

Windows was verified locally. Linux is covered only by the CI matrix; check the CI badge or Actions tab for its actual state.

## Problem

An agent can finish with no errors and still be wrong. The usual causes are context problems:

- a stale memory that was true last month,
- two instructions that contradict each other,
- a missing fact that was never retrieved,
- a memory from another project leaking into this one.

Error-based observability does not flag these runs, because nothing failed. Reading the trace rarely shows which context item caused the wrong answer.

## Approach (planned)

1. **Context provenance.** Record every context item an agent receives (source, project, timestamp, retrieval rank, content hash) and link it to the spans that consumed it.
2. **Independent verification.** Judge outcomes with deterministic checks against fixture ground truth. An LLM may assist but is never the only verifier.
3. **Controlled counterfactual replay.** Re-run the task in a disposable fixture with a suspect item removed or replaced, several times, and compare verified outcomes against a baseline with the same number of repeats.
4. **Attribution with stated uncertainty.** Report which items changed outcomes and how often, with sample sizes. One successful replay is never reported as proof of causality.
5. **Guards.** Basic and enhanced context guards that block or repair suspicious context, evaluated against a no-guard baseline.

## Architecture overview

```
apps/web              Investigation dashboard (P8)
packages/agent        Model adapter (P1) and agent runtime with restricted tools (P2), implemented
packages/context      Context model, ranking, assembly, provenance interfaces (P3, implemented)
packages/verifier     Independent outcome verification (P4, implemented)
packages/autopsy      Failure laboratory (P4, implemented); replay and attribution (P5), guards (P6)
packages/telemetry    Sentry instrumentation and redaction (P1, implemented)
packages/storage      SQLite persistence, retrieval provider, provenance store (P3, implemented)
benchmarks/           Scenarios, fixtures, runner, results (P4, P7)
```

Details and dependency rules: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Documentation

- [docs/PRD.md](docs/PRD.md) product requirements
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) design
- [docs/EVALUATION.md](docs/EVALUATION.md) benchmark methodology
- [docs/SECURITY.md](docs/SECURITY.md) security model
- [docs/ROADMAP.md](docs/ROADMAP.md) milestones P0 to P10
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
```

`pnpm format` rewrites files with Prettier. `pnpm build` runs `build` scripts in workspace packages that define one; none do yet.

`.env` is read only by `pnpm smoke:agent`, and never overrides variables already set in your shell. The default provider is Google Gemini. Never commit `.env` and never paste real keys into issues or logs.

## License

MIT, see [LICENSE](LICENSE).
