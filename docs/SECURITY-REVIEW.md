# Security Review (P9A)

Status: review completed against [SECURITY.md](SECURITY.md) during P9A. No live model request or
real Sentry event was made for the review. A separately approved P9B experiment later executed one
bounded live investigation (partial, insufficient evidence) and its two traces were confirmed in
Sentry by the maintainer; see [LIVE-VALIDATION.md](LIVE-VALIDATION.md). The review below reuses
existing tests and adds regression tests only where a control had no enforcement or a defect was
found.

## Method

The review walked each section of `docs/SECURITY.md` and checked what the code actually does, which
test would fail if the control regressed, and whether that test runs offline on Windows and Linux.
It also ran the dependency audit and reviewed the new dashboard and live-pilot boundaries. No
production data, `.env` file or personal database was opened.

## Findings and fixes

No injection, privilege-escalation or secret-leakage defect was found in the existing controls
(workspace confinement, tool boundaries, telemetry redaction, replay/guard integrity). Five
hardening gaps were closed:

1. **Public demo could not be forced away from local mode (deployment risk).** Local mode was
   selected by `CONTEXT_AUTOPSY_MODE=local` alone, so a misconfigured public deployment with that
   variable set could read a server-local database. Added `CONTEXT_AUTOPSY_PUBLIC_DEMO=1`, which
   always serves the committed dataset and ignores `CONTEXT_AUTOPSY_MODE`, `CONTEXT_AUTOPSY_DB` and
   `CONTEXT_AUTOPSY_DEMO_DATASET`. Logic is in `apps/web/src/lib/data/mode.ts`; covered by
   `mode.test.ts` and the public-demo Playwright server and test.
2. **Demo dataset was read from a runtime file path (deployment risk).** `apps/web/data/demo-dataset.json`
   was read with `node:fs` from the process working directory, so a clean production deployment
   depended on a file outside the build graph. The committed dataset is now a static import bundled
   into the server build (`demo-source.ts`) and validated at load; the file override remains for
   development and tests only, and is ignored in public demo mode. Verified by a production build
   serving the dashboard with the data file temporarily removed.
3. **Dashboard import boundary was not enforced by CI (test gap).** `tests/package-boundaries.test.ts`
   covered `packages/*` only, and `tests/foundation.test.ts` did not list `dashboard-schema`. Added
   a `dashboard boundaries` suite: `apps/web/src` may import only the allowed public workspace
   exports (`autopsy`, `autopsy/dashboard`, `dashboard-schema`, `storage`), never package internals,
   `@sentry/*`, `node:sqlite` or model SDKs; client components must not import `node:` modules,
   `server-only` or server data modules; and `dashboard-schema` is now in the foundation package
   list.
4. **Server-only modules were not all marked (defence in depth).** `src/lib/data/index.ts` and
   `demo-source.ts` now import `server-only`, as `local-source.ts` already did, so the data layer
   cannot be pulled into a client bundle by mistake. Checked by the boundary test and the existing
   client-bundle scan in `apps/web/e2e/boundaries.spec.ts`.
5. **Live pilot always wrote to the shared local database (experiment isolation).** `pnpm lab:pilot`
   had no way to choose another database, so preparing a live experiment would have modified
   `.context-autopsy/context.db`. Added a strictly parsed `--db <file>` option and rejected unknown
   or incomplete flags. `lab:replay` already had `--db` and `--out-db`. The planned commands point
   only at an isolated git-ignored directory; `lab:inspect` opens a database read-only for
   verification. Covered by `tests/lab-pilot.test.ts`, `tests/lab-replay-live.test.ts`, and the
   integration test.

Residual risks documented in `docs/SECURITY.md` remain and are not fixed by this milestone: the
workspace is path confinement in Node.js, not an OS sandbox; the local database is unencrypted with
default file permissions; the dashboard has no authentication and relies on binding; Sentry tests
use an in-memory transport and do not prove what the real endpoint stores; at the time of the P9A
review no live counterfactual investigation had been executed, and the later P9B investigation is
partial and insufficient evidence, so these residual risks are unchanged.

## Control-to-test matrix

Every row names the tests that fail if the control regresses. All tests are offline and deterministic;
the Playwright rows run in the `web` CI job on Ubuntu and Windows, the rest in the `validate` job.

| Area (SECURITY.md)               | Control                                                                                                                                                            | Tests                                                                                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Secret management                | `.env` ignored, `.env.example` empty, no secret-shaped literals in tracked/new files                                                                               | `tests/foundation.test.ts`                                                                                                                                                                                                                    |
| Secret management                | Config validation names variables and never echoes credentials                                                                                                     | `packages/agent/src/config.test.ts`, `packages/telemetry/src/config.test.ts`                                                                                                                                                                  |
| Secret management                | Live commands refuse without credentials/DSN/confirmation and never print values                                                                                   | `tests/smoke-preflight.test.ts`, `tests/lab-pilot.test.ts`, `tests/lab-replay.test.ts`, `tests/lab-replay-live.test.ts`                                                                                                                       |
| Filesystem isolation             | Path validation (traversal, drives, UNC, NTFS, reserved names, 8.3, case, separators)                                                                              | `packages/agent/src/workspace/paths.test.ts`                                                                                                                                                                                                  |
| Filesystem isolation             | Fresh copy per run, synthetic marker, links/hardlinks/special files/size limits, byte-identical fixture                                                            | `packages/agent/src/workspace/workspace.test.ts`, `workspace-hardening.test.ts`                                                                                                                                                               |
| Filesystem isolation             | Serialized operations, exact parallel limits, cancellation, complete or failed snapshot, safe cleanup                                                              | `packages/agent/src/workspace/workspace-hardening.test.ts`, `workspace.test.ts`                                                                                                                                                               |
| Restricted tool execution        | Four tools only, unknown tool rejected, strict argument schemas, literal search, atomic patches                                                                    | `packages/agent/src/runtime.test.ts`, `runner.test.ts`, `runner-concurrency.test.ts`, `tool-history.test.ts`                                                                                                                                  |
| Restricted tool execution        | Request, token, tool, output and wall-clock limits; no retries; tool execution stops after cancel/budget                                                           | `packages/agent/src/runtime.test.ts`, `runner.test.ts`, `runner-concurrency.test.ts`, `packages/autopsy/src/lab/budgets.test.ts`                                                                                                              |
| Untrusted context / injection    | Context is a JSON document with an untrusted-data notice, not system instructions; hostile text stays data                                                         | `packages/context/src/assembly.test.ts`, `packages/agent/src/runtime-context.test.ts`, `tests/pipeline-integration.test.ts`                                                                                                                   |
| Independent verification         | Verifier parses only (never executes model output), independent of agent claims, validates specs                                                                   | `packages/verifier/src/verify.test.ts`, `packages/autopsy/src/lab/claims.test.ts`, `lab/runner.test.ts`                                                                                                                                       |
| Replay fidelity                  | Snapshot hashes verified, tampered snapshots rejected, baseline delivered byte for byte, no retrieval                                                              | `packages/context/src/assembly.test.ts`, `intervention.test.ts`, `packages/autopsy/src/replay/replay-run.test.ts`, `packages/agent/src/fixed-context.test.ts`                                                                                 |
| Replay integrity                 | Fresh run, conversation and workspace per replay; no ground-truth labels; same effective budgets                                                                   | `packages/autopsy/src/replay/replay-run.test.ts`, `investigation.test.ts`, `tests/pipeline-integration.test.ts`                                                                                                                               |
| Replay integrity                 | Six-request per-run ceiling, investigation-wide ceiling, stop on quota/auth/rate limit, no retries/fallback                                                        | `packages/autopsy/src/replay/plan.test.ts`, `investigation.test.ts`, `hardening.test.ts`, `tests/lab-replay-live.test.ts`, `packages/autopsy/src/lab/budgets.test.ts`                                                                         |
| Replay integrity                 | Reports reproducible byte for byte, no causal wording, stated limitations, immutable/leased storage records                                                        | `packages/autopsy/src/replay/report.test.ts`, `persist.test.ts`, `packages/storage/src/investigation-store.test.ts`, `tests/pipeline-integration.test.ts`                                                                                     |
| Replay safety                    | `lab:replay` is a dry run by default; credentials only for live; `--out-db` safe copy; never overwrites                                                            | `tests/lab-replay.test.ts`, `tests/lab-replay-live.test.ts`, `packages/storage/src/snapshot.test.ts`                                                                                                                                          |
| Context guard safety             | Hard boundaries cannot be overridden; guard only shrinks/reorders; no-op payload byte-identical                                                                    | `packages/context/src/guard/guard.test.ts`, `packages/autopsy/src/guard/guard-integration.test.ts`                                                                                                                                            |
| Context guard safety             | No ground truth or scenario names; fail closed; known input gives known decisions                                                                                  | `packages/context/src/guard/guard.test.ts`, `packages/autopsy/src/guard/enhanced.test.ts`, `packages/agent/src/guard-runtime.test.ts`                                                                                                         |
| Guard evidence integrity         | Integrity checks, simulated/live separation, independence dedup, multiple-comparison correction, sample size                                                       | `packages/autopsy/src/guard/enhanced.test.ts`, `guard-integration.test.ts`, `packages/autopsy/src/replay/suspicion.test.ts`                                                                                                                   |
| Guard storage                    | Immutable guard records, no memory text, one record per run, atomic writes                                                                                         | `packages/storage/src/guard-store.test.ts`                                                                                                                                                                                                    |
| Telemetry redaction              | Allowlist keys/values, secret/path scrubbing, error classification only, fixed log codes                                                                           | `packages/telemetry/src/redact.test.ts`, `telemetry.test.ts`, `guard.test.ts`, `investigation.test.ts`, `disabled.test.ts`                                                                                                                    |
| Telemetry privacy                | Runtime, context, lab, investigation and guard canaries never leave the process                                                                                    | `packages/agent/src/runtime-telemetry.test.ts`, `runtime-context-telemetry.test.ts`, `telemetry-integration.test.ts`, `packages/autopsy/src/lab/telemetry.test.ts`, `replay/investigation-telemetry.test.ts`, `guard/guard-telemetry.test.ts` |
| Telemetry privacy                | Whole pipeline sends no canary, makes zero provider/network calls, uses only allowlisted attributes                                                                | `tests/pipeline-integration.test.ts`                                                                                                                                                                                                          |
| Data / local privacy demos       | `demo:autopsy` and `demo:guards` read no `.env`, ignore credentials, never init Sentry, own DB only                                                                | `tests/demo-autopsy.test.ts`, `tests/demo-guards.test.ts`                                                                                                                                                                                     |
| Benchmark privacy and isolation  | Offline, in-memory transport, canary scan after every 50 runs, no `.context-autopsy/context.db`, no fetch                                                          | `tests/bench-offline.test.ts`, `tests/benchmark-results.test.ts`, `packages/autopsy/src/bench/benchmark.test.ts`, `config.test.ts`                                                                                                            |
| Dashboard read-only access       | Open read-only, refuse every write, no create, no migration, byte-identical file, no side files                                                                    | `packages/storage/src/read-only.test.ts`, `apps/web/e2e/local-mode.spec.ts`                                                                                                                                                                   |
| Dashboard data validation        | Schema version and strict shapes, forbidden fields/text audit, tampered results refused                                                                            | `packages/dashboard-schema/src/schema.test.ts`, `tests/dashboard-dataset.test.ts`                                                                                                                                                             |
| Dashboard public demo isolation  | Public flag or static export forces demo, ignores local mode/DB/override; decoy DB never created; request params ignored; static build strips local/credential env | `apps/web/src/lib/data/mode.test.ts`, `apps/web/src/lib/static-export.test.ts`, `scripts/build-web-static.ts` checks, `apps/web/e2e/boundaries.spec.ts`, `apps/web/e2e/local-mode.spec.ts`                                                    |
| Dashboard client/server boundary | Allowed workspace exports only; no confined modules; server-only data out of client components                                                                     | `tests/package-boundaries.test.ts` (dashboard boundaries), `apps/web/e2e/boundaries.spec.ts`                                                                                                                                                  |
| Dashboard Sentry links           | Link only for live trace + valid ID + https template; simulated/mixed never linked; same trace shown and linked                                                    | `tests/dashboard-dataset.test.ts`, `apps/web/e2e/local-mode.spec.ts`                                                                                                                                                                          |
| Dashboard rendering safety       | No private path, credential or env name in pages or client bundles; 404 for malformed IDs                                                                          | `apps/web/e2e/investigation.spec.ts`, `pages.spec.ts`, `errors.spec.ts`, `boundaries.spec.ts`, `local-mode.spec.ts`                                                                                                                           |
| Live experiment isolation        | Pilot `--db` written only after all checks pass; strict flags; inspect read-only; personal DB untouched                                                            | `tests/lab-pilot.test.ts`, `tests/lab-replay-live.test.ts`, `tests/pipeline-integration.test.ts`                                                                                                                                              |
| Repository hygiene               | Package boundaries, no dependency cycles, Sentry/SQLite/model SDK confinement, layout                                                                              | `tests/package-boundaries.test.ts`, `tests/foundation.test.ts`                                                                                                                                                                                |

## Dependency audit

Run on 2026-12-19 with Node v22.21.1 and pnpm 11.13.1:

```
pnpm audit
No known vulnerabilities found
```

The JSON report covered 348 dependencies (87 production, 194 development, 134 optional) and
reported zero advisories of any severity. No dependency or lockfile change was made for this audit
and no blind upgrades were performed. Direct versions stay pinned: `@sentry/node` 11.27.0, `ai`
7.1.6, `@ai-sdk/google` 4.0.140, `@ai-sdk/openai` 4.0.135, `zod` 4.6.7, `next` 16.5.3, `react` 19.3.1,
`typescript` 5.9.3. Re-run `pnpm audit` before any deployment or dependency upgrade, and re-run the
telemetry preservation tests if `@sentry/node` or `ai` changes.
