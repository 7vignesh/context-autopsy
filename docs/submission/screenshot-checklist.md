# Screenshot Checklist

Status: checklist for the DEV Community article and demo recording. Do not fabricate screenshots.
Only the dashboard files under `docs/screenshots/p8a/` currently exist in the repository. Sentry
screenshots are captured by the maintainer from Sentry; the P11C and P11D traces below were
manually confirmed from the maintainer's screenshots, but those screenshot files are not committed
to this repository. Placeholder or generated images must not be committed.

## Existing dashboard screenshots (committed)

All paths are relative to the repository root. Desktop captures are 1280×800; mobile captures are
390×844. They show the committed **SIMULATED** demonstration dataset.

| File                                                | What it shows                                                                                    | Where to use                                                         | Notes                                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `docs/screenshots/p8a/investigation-top-1280.png`   | Featured investigation: title, source/evidence labels, three-part case summary, failure section  | Article "What I Built", "Demo"; opening frame of the recording       | Primary hero image. Alt: "Context Autopsy featured investigation".                                                 |
| `docs/screenshots/p8a/investigations-list-1280.png` | Investigation list with filters and the "Start here" featured case                               | Article "Demo"; recording list/filter beat                           | Shows navigation and the first-time path.                                                                          |
| `docs/screenshots/p8a/replay-evidence-1280.png`     | Replay evidence drawer: pass rates with 95% intervals, run counts, usage and caveats             | Article "What the Traces Showed"; recording counterfactual beat      | Shows sample sizes, intervals and transparency.                                                                    |
| `docs/screenshots/p8a/guard-analysis-1280.png`      | Guard analysis table: NoGuard / BasicGuard / EnhancedGuard decisions and reasons                 | Article simulated-remediation section; recording guards beat         | Captured from the SIMULATED dataset; "Excluded" is a guard decision on simulated context, not a real-model result. |
| `docs/screenshots/p8a/benchmarks-1280.png`          | Simulated offline-v1.1 benchmark headline table with "Simulated results" warning and limitations | Article simulated-benchmark section; optional recording closing shot | Must keep the SIMULATED warning visible in any crop.                                                               |
| `docs/screenshots/p8a/investigation-top-390.png`    | Mobile layout of the featured investigation                                                      | Optional mobile proof in "Demo" or appendix                          | Include only if space permits; shows responsive layout.                                                            |
| `docs/screenshots/p8a/investigations-list-390.png`  | Mobile layout of the list                                                                        | Optional mobile proof                                                | Same.                                                                                                              |
| `docs/screenshots/p8a/replay-evidence-390.png`      | Mobile evidence drawer                                                                           | Optional mobile proof                                                | Same.                                                                                                              |
| `docs/screenshots/p8a/guard-analysis-390.png`       | Mobile guard analysis                                                                            | Optional mobile proof                                                | Same.                                                                                                              |
| `docs/screenshots/p8a/benchmarks-390.png`           | Mobile benchmark table                                                                           | Optional mobile proof                                                | Same.                                                                                                              |

The desktop images are already linked from [`dev-article.md`](dev-article.md) using repo-relative
paths. When publishing on DEV, upload the same image files to DEV's media library and keep the alt
text and captions below each image.

## Sentry screenshots to capture from Sentry (not in repository)

None of these exist in the repository and none may be generated or mocked. Capture them from the
maintainer's Sentry project after confirming the traces are visible. Do not include a DSN, API key,
local path, private data, browser profile, account email or unrelated tabs. Trace IDs are opaque and
may be shown; the scenario text is synthetic and is not in the traces.

Suggested filenames are only for the maintainer's local staging folder; the DEV upload names can be
whatever DEV assigns.

| #   | Suggested filename                                            | What must be visible                                                                                                                                                                                     | Where it supports the article / recording                                                                                                                                                 |
| --- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `sentry-source-trace-waterfall.png`                           | Source trace `242ace28d978433bb3c210d1852d2a98` in Explore > Traces: 16 spans, with `agent run`, `context retrieval`, `context assembly`, `invoke_agent`, model/tool spans and `verification` readable.  | "How I Traced My Agent with Sentry", "What the Traces Showed", "Traces and Screenshots"; Sentry beat in the demo.                                                                         |
| 2   | `sentry-investigation-trace-waterfall.png`                    | Investigation trace `9fb45eabf2b24f2c84ad9b3574638f6e`: root `investigation` span with 28.28 s duration, total 75 spans, four phase spans, replay spans, and nested agent/model/tool/verification spans. | Same sections; proves the custom trace hierarchy on a real provider.                                                                                                                      |
| 3   | `sentry-investigation-trace-counts.png`                       | Investigation trace summary showing 75 spans, 10 logs and 20 metrics (or the same numbers visible in the trace header/attributes). The root duration should read 28.28 s.                                | "What the Traces Showed", "Traces and Screenshots"; caption must quote the confirmed counts.                                                                                              |
| 4   | `sentry-investigation-logs.png`                               | The 10 logs in the investigation trace, showing only fixed event codes/allowlisted attributes (no prompts, memory text, paths or credentials).                                                           | Optional detail for "How I Traced My Agent with Sentry" / "What the Traces Showed".                                                                                                       |
| 5   | `sentry-investigation-metrics.png`                            | The 20 metrics in the investigation trace, with allowlisted attribute names visible.                                                                                                                     | Optional detail beside #4.                                                                                                                                                                |
| 6   | `sentry-guard-span-or-p1-smoke.png` (optional)                | Only if already available: a guard span or the P1 `agent run` smoke trace waterfall (5 spans). Do not make new live requests to capture it.                                                              | Optional bonus in "How I Traced My Agent with Sentry"; omit if not already captured.                                                                                                      |
| 7   | `sentry-write-scope-trace-waterfall.png` (optional)           | Write-scope trace `d186a55fd5b24e0095a9225887750cdb`: 34.24 s root duration, 16 spans, 2 logs, 4 metrics, 2 issues; model/tool hierarchy with the 29.75 s model call readable.                           | Optional for the write-scope follow-up section; caption must say INCOMPLETE / INCONCLUSIVE.                                                                                               |
| 8   | `sentry-p11c-feasibility-trace.png` (confirmed by maintainer) | P11C trace `af009b2d1bed46b6958fe06231b7fa33`: 1.16 minutes root duration, 24 spans, 2 logs, 4 metrics, 0 issues; nested model/tool hierarchy visible.                                                   | P11C/P11D live case-study paragraph in article and demo Sentry beat; caption must say static pattern FAIL and constructed memories.                                                       |
| 9   | `sentry-p11d-controlled-trace.png` (confirmed by maintainer)  | P11D trace `b1ca4dd8fd954f038167082115ecb971`: 19.29 minutes root duration, 359 spans, 30 logs, 60 metrics, 3 issues; nested investigation/agent/model/tool hierarchy visible.                           | P11D controlled-investigation paragraph in article and demo Sentry beat; caption must say `no_supported_effect`, static not runtime correctness, and pacing is included in root duration. |

Do not make additional model requests to obtain screenshots. If a Sentry view is unavailable or a
count does not match what is shown, fix the caption or omit the screenshot; do not edit the image
to change numbers.

## Caption and privacy rules

- Dashboard captions include **SIMULATED** where numbers or decisions are shown.
- Sentry captions use only the confirmed facts: source 16 spans; investigation 75 spans, 10 logs, 20
  metrics, 28.28 s root duration; 34 of 42 approved requests; partial, insufficient evidence.
- Write-scope captions use only: trace `d186a55fd5b24e0095a9225887750cdb`, 34.24 s root duration,
  16 spans, 2 logs, 4 metrics, 2 issues, one 29.75 s model call; incomplete run, verdict
  INCONCLUSIVE. The two rejected writes come from local execution history, not from Sentry.
- P11C captions use only: trace `af009b2d1bed46b6958fe06231b7fa33`, 1.16 minutes root duration,
  24 spans, 2 logs, 4 metrics, 0 issues; `p11-feasibility-v1`, one baseline run, conclusive static
  FAIL (12/13 checks, 10/12 requests, 90,725 input / 1,038 output tokens). Do not call it runtime
  correctness or a failure rate.
- P11D captions use only: trace `b1ca4dd8fd954f038167082115ecb971`, 19.29 minutes root duration,
  359 spans, 30 logs, 60 metrics, 3 issues; `p11-controlled-v1`, 15 controlled replays (five per
  condition), 155/180 approved replay requests, 1,468,409 input / 19,172 output tokens, six
  conclusive static verifier failures, nine inconclusive runs, baseline 0/3, suspected removal 0/3,
  negative control no conclusive runs, semantic effect 0 pp [−56, +56], formal conclusion
  `no_supported_effect`, no provider failures/retries, billed cost unmeasured. The three issues
  are reported only as the displayed dashboard count; do not invent their contents. P11D root
  duration includes deliberate pacing (941,860 ms of 1,156,748 ms wall; measured provider
  model-call time 211,949 ms). Memories are constructed experimental context, never historical
  Fossel memories; do not claim memory caused Fossel's original bug. P11B six-request investigation
  traces are not among the confirmed Sentry screenshots and no Sentry counts are claimed for them.
- Never caption the live result as "removing the memory fixed the failure", "the memory caused the
  failure", or "no effect proven". The live source failure was an `unrelated_change`; the context
  hypothesis was investigated but remained inconclusive, and the investigation is insufficient
  evidence.
- Do not include a cost figure; billed cost was not measured.
- Check every Sentry screenshot for secrets, local paths, email/account names and unrelated tabs
  before publishing. Crop only surrounding chrome, never the numbers or labels being described.
- Record the final image file names and DEV upload URLs here once captured/published, so the
  article's image references can be verified.
