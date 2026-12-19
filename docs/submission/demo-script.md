# Demo Script (90–120 seconds)

Status: recording script prepared for P10; the recording itself has not been attached yet. Use only
real dashboard and Sentry captures; the Sentry waterfall frames must be captured from the
maintainer's Sentry UI (see [screenshot-checklist.md](screenshot-checklist.md)). Do not fabricate
screens, counts or trace IDs.

Public demo: <https://7vignesh.github.io/context-autopsy/>. No login, API key or setup.

## Recording setup

- Browser at 1280×800 (desktop), light-free dark theme as rendered by the site. Pre-open the public
  demo and these tabs:
  1. `https://7vignesh.github.io/context-autopsy/` (featured investigation).
  2. `https://7vignesh.github.io/context-autopsy/investigations/` (list and filters).
  3. `https://7vignesh.github.io/context-autopsy/guards/` (guard analysis).
  4. Sentry, ready to show the source trace `242ace28d978433bb3c210d1852d2a98` and investigation
     trace `9fb45eabf2b24f2c84ad9b3574638f6e` (waterfalls pre-opened so the recording does not wait
     on Sentry loading).
- Keep the cursor on the content, not on browser chrome or account details. Do not show `.env`,
  terminals with secrets, local paths, or private databases.
- The public dashboard is the committed **SIMULATED** dataset. Say "simulated" whenever quoting its
  numbers. The live Sentry segment is the separate P9B experiment and its result is **insufficient
  evidence**.

## 100-second walkthrough

| Time      | Visual                                                                                                                         | Narration (say it in your own words)                                                                                                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:12 | Title card or terminal cursor at the public demo root.                                                                         | “An agent can finish with no errors, say it succeeded, and still write the wrong code because of stale, contradictory or cross-project context. Error monitoring sees a clean run. I built Context Autopsy to debug that gap.”                                                                                               |
| 0:12–0:27 | Open the public demo (it redirects to the featured investigation). Point at the header pills and the case summary.             | “This is the public demo, serving a SIMULATED dataset. The source run is a verified failure while the agent reported success. Two delivered memories disagree on the audit event name.”                                                                                                                                      |
| 0:27–0:42 | Scroll to the delivered context. Point at the two conflicting memories and their replay labels.                                | “Provenance lets us rebuild exactly what was delivered and compare the two memories side by side. Replays already tested each: removing one helped, removing the other made it worse — conflicting evidence, not a verdict.”                                                                                                 |
| 0:42–0:59 | Replay section and evidence drawer. Point at intervals, counts and caveats; toggle Operational/Semantic once.                  | “The report keeps operational and semantic rates separate, with sample sizes, 95% intervals and caveats. Open a condition to see run counts, tokens and latency. It is an experiment with uncertainty, not one lucky run.”                                                                                                   |
| 0:59–1:16 | Sentry source trace (`242ace28…`), then investigation trace (`9fb45eab…`). Point at the waterfall hierarchy and root duration. | “In Sentry, the source trace has 16 spans: retrieval, assembly, agent, model, tools and verification. The live investigation is one trace with 75 spans, 10 logs, 20 metrics and a 28.28-second root — investigation, phases, replays, agent, model, tools and verification. Only allowlisted attributes leave the process.” |
| 1:16–1:29 | Live-result caveat card or back to the investigation header.                                                                   | “That run used 34 of the 42 approved Gemini requests before quota stopped it. The source failed on an unrelated file change; both sides had two conclusive runs with no passes. The report says insufficient evidence and refuses a stronger claim.”                                                                         |
| 1:29–1:41 | Guard analysis tab (`/guards/`); optionally the benchmark tab or README headline.                                              | “Guards only remove or reorder context using repeated evidence; remediation is advice for a person. EnhancedGuard excludes `mem-u02@1`, keeps `dec-u01@1`, and suggests a review. The offline benchmark is a seeded random model, not a real-model rate. Run the offline demos yourself.”                                    |

Total: about 101 seconds of narration as written. Rehearse and keep it between 90 and 120 seconds.

## Captions to keep on screen when quoting results

- Dashboard segment: **"SIMULATED demo dataset"**.
- Sentry segment: **"P9B live experiment: partial, insufficient evidence"**.
- Benchmark segment: **"SIMULATED offline-v1.1 benchmark — not real-model accuracy"**.
- Remediation segment (optional B-roll): **"SIMULATED / OFFLINE regression — enforcement mechanism only"**.

The write-scope regression is offline and scripted, separate from the P9B live evidence and from
the simulated benchmark. Do not say that removing `mem-a01@1` fixed the live failure, that the
memory caused the failure, or that the simulated benchmark is evidence of real-world guard
effectiveness. Do not say "billed cost": cost was not measured.

## Short reproducible local agent demonstration

For a live audience or B-roll, run the offline pipeline locally. No API key, Sentry account or
network is used; everything is SIMULATED. Takes roughly two minutes total.

```sh
pnpm install --frozen-lockfile

# 1. Offline counterfactual investigation (about 30–60 s).
pnpm demo:autopsy
# Show: a verified failure, the rebuilt delivered context, the suspect ranking,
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
# Shows the scenario count, seeds, execution count and fingerprint. For the committed
# results, open the SIMULATED headline table in README.md or docs/EVALUATION.md.

# 6. Write-scope remediation regression (about 5 s; SIMULATED / OFFLINE).
pnpm demo:write-scope
# Shows: unrestricted writes fail only-target-changed (7/8) after editing src/index.ts;
# opt-in scope src/api.ts rejects that edit as write_scope_denied and passes 8/8; a
# failing single-file patch changes no file. Scope metadata is stored locally and a
# scoped run is refused for replay. Verifies the enforcement mechanism only, not model
# behavior. No live request and no database file.
```

If you want to show the live evidence without making any request, open the two Sentry traces from
the table above in Sentry (read-only) and run `pnpm lab:inspect --db .context-autopsy/p9a-live/investigation.db`
if the isolated experiment database is still present locally. Do not run `pnpm lab:pilot`,
`pnpm smoke:agent` or a live `lab:replay` during the demonstration.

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

## Pre-recording checklist

- [ ] Public demo is up (`/investigations/`, `/benchmarks/`, `/guards/` return 200).
- [ ] Sentry source and investigation traces are open and expanded with the counts visible.
- [ ] Dashboard zoom/contrast is readable at the recording resolution.
- [ ] No secrets, `.env`, local paths, personal database or account chrome on screen.
- [ ] Captions include SIMULATED and insufficient-evidence qualifiers.
- [ ] Demo script timings land within 90–120 seconds after a rehearsal.
