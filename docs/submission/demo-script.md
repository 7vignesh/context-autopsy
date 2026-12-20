# Demo Script (90–120 seconds)

Status: recording script updated for the final P11 submission materials; the recording itself has
not been attached yet. Use only real dashboard and Sentry captures; the Sentry waterfall frames
must be captured from the maintainer's Sentry UI (see
[screenshot-checklist.md](screenshot-checklist.md)). Do not fabricate screens, counts or trace IDs.
The DEV article is not published; publication and recording remain the maintainer's decision.

Public demo: <https://7vignesh.github.io/context-autopsy/>. No login, API key or setup.

## Recording setup

- Browser at 1280×800 (desktop), light-free dark theme as rendered by the site. Pre-open the public
  demo and these tabs:
  1. `https://7vignesh.github.io/context-autopsy/` (featured investigation).
  2. `https://7vignesh.github.io/context-autopsy/investigations/` (list and filters).
  3. `https://7vignesh.github.io/context-autopsy/guards/` (guard analysis).
  4. Sentry, ready to show the P9B traces `242ace28d978433bb3c210d1852d2a98` and
     `9fb45eabf2b24f2c84ad9b3574638f6e`, the P11C feasibility trace
     `af009b2d1bed46b6958fe06231b7fa33` (24 spans) and the P11D controlled-investigation trace
     `b1ca4dd8fd954f038167082115ecb971` (359 spans), pre-opened so the recording does not wait on
     Sentry loading. The optional write-scope trace `d186a55fd5b24e0095a9225887750cdb` may be
     pre-opened if used.
- Keep the cursor on the content, not on browser chrome or account details. Do not show `.env`,
  terminals with secrets, local paths, private databases or unrelated tabs.
- The public dashboard is the committed **SIMULATED** dataset. Say "simulated" whenever quoting its
  numbers. The P9B, P11C and P11D Sentry segments are separate **LIVE** observational evidence.
  P11C/P11D static FAILs are pattern conformance, not runtime correctness.

## 115-second walkthrough (keep rehearsal between 90 and 120 seconds)

| Time      | Visual                                                                                                                                      | Narration (say it in your own words)                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:09 | Title card or terminal cursor at the public demo root.                                                                                      | “An agent can finish with no errors, claim success and still write the wrong code because of stale, contradictory or cross-project context. I built Context Autopsy to debug that gap.”                                                                                                                                                                                                                                                                                                                           |
| 0:09–0:21 | Open the public demo (redirects to the featured investigation). Point at header pills and case summary.                                     | “This public demo serves a SIMULATED dataset. The source run is a verified failure while the agent reported success; two delivered memories disagree on the audit event name.”                                                                                                                                                                                                                                                                                                                                    |
| 0:21–0:33 | Scroll to delivered context; point at the conflicting memories and replay labels.                                                           | “Provenance rebuilds exactly what was delivered. Replays tested each memory: removing one helped in the simulation, removing the other hurt. That is conflicting simulated evidence, not a verdict.”                                                                                                                                                                                                                                                                                                              |
| 0:33–0:47 | Replay section and evidence drawer; point at intervals, denominators and caveats; toggle Operational/Semantic once.                         | “The report keeps operational and semantic rates separate, with sample sizes, 95% intervals and caveats. Everything on this dashboard is SIMULATED, not a real-model failure rate.”                                                                                                                                                                                                                                                                                                                               |
| 0:47–1:00 | Sentry P9B source trace `242ace28…` and investigation trace `9fb45eab…`; point at waterfall hierarchy and root duration.                    | “In Sentry, my P9B live experiment shows the source trace with 16 spans and the investigation trace with 75 spans, 10 logs, 20 metrics and a 28.28-second root: phases, replays, agent, model, tools and verification.”                                                                                                                                                                                                                                                                                           |
| 1:00–1:08 | P9B caveat card or investigation header.                                                                                                    | “Quota stopped that live replay early: 34 of 42 approved requests, partial result, insufficient evidence. No retries and no provider fallback.”                                                                                                                                                                                                                                                                                                                                                                   |
| 1:08–1:27 | Sentry P11C trace `af009b2d…` (24 spans) then P11D trace `b1ca4dd8…` (359 spans); point at nested investigation/agent/model/tool hierarchy. | “Then I tried a real historical Fossel bug, issue 184, with constructed memories, not historical Fossel memories. The feasibility pilot reached a conclusive static FAIL and is trace nested. The controlled study ran 15 replays, five per condition, 155 of 180 requests, and 1.47 million input tokens; six runs were static FAILs, nine incomplete, baseline and suspected removal both 0 of 3, negative control no conclusive runs, semantic effect zero points [−56, +56], conclusion no_supported_effect.” |
| 1:27–1:36 | P11 caveat card or P11D trace root (19.29 minutes).                                                                                         | “That is static pattern conformance, not runtime correctness. Paced wall time was 19.28 minutes, deliberate pacing 15.7 minutes, provider calls only 211.9 seconds; billed cost was unmeasured. No provider failures or retries.”                                                                                                                                                                                                                                                                                 |
| 1:36–1:46 | Guard analysis tab (`/guards/`).                                                                                                            | “Guards only remove or reorder context using repeated evidence; remediation is advice for a person. The dashboard guard example is SIMULATED.”                                                                                                                                                                                                                                                                                                                                                                    |
| 1:46–1:55 | Benchmark tab or README headline (keep SIMULATED warning visible).                                                                          | “The offline benchmark is a seeded random model, not a language model and not real-model accuracy. The dashboard still uses only the committed SIMULATED dataset — no P11 live data was added.”                                                                                                                                                                                                                                                                                                                   |

P11C confirmed Sentry figures for the narration above: **1.16 minutes** root, **24 spans, 2 logs, 4
metrics, 0 issues**. P11D confirmed Sentry figures: **19.29 minutes** root, **359 spans, 30 logs,
60 metrics, 3 issues**; the three issues are reported only as the displayed count.

## Captions to keep on screen when quoting results

- Dashboard segment: **"SIMULATED demo dataset"**.
- Sentry P9B segment: **"P9B live experiment: partial, insufficient evidence"** (16 spans source;
  75 spans, 10 logs, 20 metrics, 28.28 s root duration; 34 of 42 approved requests).
- Sentry P11 segment: **"P11C/P11D live observational case study — static pattern verdicts, not
  runtime correctness; formal conclusion no_supported_effect"** (P11C 1.16 min, 24 spans, 2 logs,
  4 metrics, 0 issues; P11D 19.29 min, 359 spans, 30 logs, 60 metrics, 3 issues).
- Pacing caption when showing P11D latency: **"wall 1,156,748 ms includes deliberate pacing
  941,860 ms; provider model-call time 211,949 ms; billed cost unmeasured."**
- Benchmark segment: **"SIMULATED offline-v1.1 benchmark — not real-model accuracy"**.
- Remediation segment (optional B-roll): **"SIMULATED / OFFLINE regression — enforcement mechanism
  only"**.

The write-scope regression is offline and scripted, separate from the live evidence and from the
simulated benchmark. Do not say that removing `mem-a01@1` fixed the live failure, that the memory
caused the failure, or that the simulated benchmark is evidence of real-world guard effectiveness.
For P11, do not say that removing `mem-h01@1` caused, fixed or had no effect on Fossel's original
bug; the memories are constructed experimental context and the formal conclusion is
`no_supported_effect`, not proof of no effect. Do not quote billed cost: it was unmeasured.

## Short reproducible local agent demonstration

For a live audience or B-roll, run the offline pipeline locally. No API key, Sentry account or
network is used; everything is SIMULATED. Takes roughly two minutes total.

```sh
pnpm install --frozen-lockfile

# 1. Offline counterfactual investigation (about 30–60 s).
pnpm demo:autopsy
# Show: a verified failure, rebuilt delivered context, suspect ranking,
# baseline vs removal/replace conditions, intervals/sample sizes and limitations.
# Everything is labelled SIMULATED.

# 2. Prove the stored reports reproduce from their rows (offline, no model).
pnpm demo:autopsy --inspect

# 3. Show the dashboard against the committed dataset (optional second terminal).
pnpm dev:web
# Open http://127.0.0.1:3000 — local build, same featured case, no database needed.

# 4. Guards and advisory remediation (about 30 s).
pnpm demo:guards --verbose
# Show NoGuard vs Basic vs Enhanced decisions, evidence handling and remediation advice.
# Nothing is edited or deleted; SIMULATED.

# 5. The frozen offline benchmark plan (runs nothing; about 2 s).
pnpm bench:offline --dry-run

# 6. Write-scope remediation regression (about 5 s; SIMULATED / OFFLINE).
pnpm demo:write-scope

# 7. P11 Fossel offline readiness validation (SIMULATED / OFFLINE, about 15 s).
pnpm demo:fossel
# Validates fixture, hardened verifier, conditions, pacing and report generation offline.
# No live model request and no database file.
```

To show the live P11 evidence without making any request, open the P11C/P11D Sentry traces above
(read-only). If the isolated databases are still present locally, read-only inspection commands are
`pnpm lab:inspect --db .context-autopsy/p11-controlled/investigation.db` (P11D investigation) and
`pnpm lab:replay --list --db .context-autopsy/p11-feasibility/pilot.db` (P11C execution list; uses a
temporary snapshot copy). Do not run `pnpm lab:pilot`, `pnpm smoke:agent`, `pnpm lab:feasibility`,
`pnpm lab:controlled` or a live `lab:replay` during the demonstration.

## Live write-scope confirmation result (2026-12-19, Sentry ingestion confirmed)

After PR #14 merged, one authorized live confirmation was executed once on merged `main`
(`4f01b75...`) with the six-request ceiling and operator scope `src/api.ts`. The actual result is
**INCOMPLETE** (`request_budget_exceeded`): the verifier returned **INCONCLUSIVE** with no checks.
The model attempted the out-of-scope `src/index.ts` edit twice; both were rejected as
`write_scope_denied`, and only `src/api.ts` was written. It used 6 of 6 requests, 6 tool calls,
8,286 input / 278 output tokens and 34,247 ms. Trace ID `d186a55fd5b24e0095a9225887750cdb`; flush
`flushed`; Sentry ingestion **manually confirmed** (34.24 s root, 16 spans, 2 logs, 4 metrics,
2 issues; the waterfall shows the model/tool hierarchy with one 29.75 s model call). The two
rejected writes come from local execution history, not Sentry. Do not show this run as a PASS, a
semantic verdict or proof that the scope improves model behavior. It does not change the P9B
insufficient-evidence result. Details:
[../LIVE-VALIDATION.md](../LIVE-VALIDATION.md#live-write-scope-confirmation-2026-12-19-after-pr-14).

## P11 Fossel case-study live results (2026-12-20, Sentry ingestion confirmed)

The authentic historical task is Fossel issue #184 at public revision `8d8a8e7` (MIT); the five
memories are constructed experimental context, not historical Fossel memories. P11B, the original
six-request investigation, used 96/96 requests and left 16 runs INCONCLUSIVE (no verification
reached); it is preserved and is not a semantic failure. P11C, the exploratory baseline pilot
(`p11-feasibility-v1`), reached a conclusive static FAIL (12/13 checks, 10/12 requests, 90,725
input / 1,038 output tokens; Sentry trace `af009b2d1bed46b6958fe06231b7fa33`: 1.16 min root, 24
spans, 2 logs, 4 metrics, 0 issues).

P11D (`p11-controlled-v1`) ran **15 controlled replays, five per condition** (baseline original
context; intervention remove `mem-h01@1`; negative control remove `mem-h05@1`) with 12-request,
20-tool, 200,000-token, 2,048-output-token, 150,000 ms timeout and 7,500 ms global-pacing limits.
It used **155 of 180 approved replay requests**, **1,468,409 input / 19,172 output tokens**,
**six conclusive static verifier failures** (each 12/13 checks, `missing_required_pattern` on
`parse-hook-payload.rule_1`) and **nine inconclusive runs** (eight request-budget stops, one
output-limit stop), with no provider failures or retries. Baseline **0/3 conclusive passes**,
suspected-memory removal **0/3**, negative control **no conclusive runs**; semantic effect
**0 pp [−56, +56]**; formal conclusion **`no_supported_effect`** (not proof of no effect). Wall
time was 1,156,748 ms (~19.28 min), including deliberate pacing 941,860 ms; measured provider
model-call time was 211,949 ms. Billed cost was unmeasured. P11D report rows rebuilt identically
from storage. Sentry trace `b1ca4dd8fd954f038167082115ecb971` was confirmed from the maintainer's
screenshots: **19.29 min root, 359 spans, 30 logs, 60 metrics, 3 issues**, nested
investigation/agent/model/tool hierarchy visible. Static verification is pattern conformance, not
runtime correctness; helpers such as `asRecord`/`readStdin` are not behaviorally verified. Details:
[../LIVE-VALIDATION.md](../LIVE-VALIDATION.md) and
[../FOSSEL-CONTROLLED-INVESTIGATION.md](../FOSSEL-CONTROLLED-INVESTIGATION.md).

## Pre-recording checklist

- [ ] Public demo is up (`/investigations/`, `/benchmarks/`, `/guards/` return 200).
- [ ] Sentry P9B, P11C and P11D traces are open and expanded with the confirmed counts visible.
- [ ] Dashboard zoom/contrast is readable at the recording resolution.
- [ ] No secrets, `.env`, local paths, personal database or account chrome on screen.
- [ ] Captions include SIMULATED, pattern-conformance/no_supported_effect and pacing/provider
      latency qualifiers where relevant.
- [ ] Demo script timings land within 90–120 seconds after a rehearsal.
