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

## 90–120 second walkthrough

| Time      | Visual                                                                                                                                                                                                    | Narration (say it in your own words)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:15 | Title card or terminal cursor at the public demo root.                                                                                                                                                    | "An agent can finish with no errors, say it succeeded, and still write the wrong code. The usual reason is the context it was given: a stale memory, two contradictory instructions, or a fact from another project. Normal error monitoring sees a clean run. Context Autopsy is a forensic debugger for that gap."                                                                                                                                                                                                                                           |
| 0:15–0:35 | Open the public demo (`/` redirects to the featured investigation). Point at the header pills, then the "Failure" and "Suspected context" cards.                                                          | "This is the live public demo, serving a committed simulated dataset. The source run is a verified failure: the verifier disagrees with the agent's own success report. Two delivered memories disagree on the event name — one says upper snake case, one says lowercase dotted words — and the suspicion ranking alone cannot say which one is right."                                                                                                                                                                                                       |
| 0:35–0:55 | Scroll to the delivered context section. Tick or point at the two conflicting items; show the replay labels on each item.                                                                                 | "Every delivered item was recorded with provenance and its content hash, and the snapshot can be rebuilt after the store changes. The dashboard shows the exact delivered context side by side. Each suspect has already been tested by a counterfactual replay: removing one improved the verified pass rate, removing the other regressed it. That is conflicting evidence, not a verdict."                                                                                                                                                                  |
| 0:55–1:15 | Open the Replay section. Show the baseline and condition rows, intervals, sample sizes, then open one evidence drawer and point at "95% intervals", counts and caveats. Switch Operational/Semantic once. | "Each condition re-ran the task against a fresh baseline with the same number of runs. The report keeps operational and semantic pass rates separate, shows every numerator and denominator, shows the 95% intervals, and states its limitations. Clicking a condition opens the evidence: pass rates, runs that did not finish, token usage and latency. This is an experiment with uncertainty, not a screenshot of one lucky run."                                                                                                                          |
| 1:15–1:38 | Cut to Sentry. Source trace waterfall (`242ace28…`), then investigation trace (`9fb45eab…`). Point at the hierarchy and the root duration.                                                                | "Sentry traces the whole thing. The source run trace has 16 spans: retrieval, assembly, the agent, model and tool spans, and independent verification. The live investigation is one trace with 75 spans and a 28.28-second root: the investigation root, its four phases, one replay span per attempted run, and the agent, model, tool and verification spans underneath. Ten logs and 20 metrics are attached; only allowlisted attributes leave the process — no prompts, memory text or source code."                                                     |
| 1:38–1:52 | Back to the dashboard or a text card with the live-result caveat.                                                                                                                                         | "That live experiment used 34 of the 42 approved Gemini requests. The provider hit a quota during the third removal run, so it is partial. The source failed because of an unrelated file change, both sides had two conclusive runs with no passes, and the report says insufficient evidence. It does not claim the removed memory fixed anything. Refusing an unsupported conclusion is the point."                                                                                                                                                         |
| 1:52–2:08 | Guard analysis tab (`/guards/`). Then optionally the Benchmark tab or README headline table.                                                                                                              | "Finally, guards run after retrieval and before the model call. They only remove or reorder context. The enhanced guard acts only on repeated, independent, integrity-checked replay evidence; it never edits a memory, and remediation is advice for a person. In the simulated guard demo you can run the same comparison yourself. The offline benchmark is explicitly simulated: a seeded random model over twelve fixed scenarios, not a real-model failure rate. The public demo, code, limitations and Sentry privacy model are all in the repository." |

Total: about 128 seconds of narration as written. Trim the last row or the 0:35 narration to land
inside 120 seconds; target 110–120 seconds.

## Captions to keep on screen when quoting results

- Dashboard segment: **"SIMULATED demo dataset"**.
- Sentry segment: **"P9B live experiment: partial, insufficient evidence"**.
- Benchmark segment: **"SIMULATED offline-v1.1 benchmark — not real-model accuracy"**.

Do not say that removing `mem-a01@1` fixed the live failure, that the memory caused the failure, or
that the simulated benchmark is evidence of real-world guard effectiveness. Do not say "billed
cost": cost was not measured.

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
```

If you want to show the live evidence without making any request, open the two Sentry traces from
the table above in Sentry (read-only) and run `pnpm lab:inspect --db .context-autopsy/p9a-live/investigation.db`
if the isolated experiment database is still present locally. Do not run `pnpm lab:pilot`,
`pnpm smoke:agent` or a live `lab:replay` during the demonstration.

## Pre-recording checklist

- [ ] Public demo is up (`/investigations/`, `/benchmarks/`, `/guards/` return 200).
- [ ] Sentry source and investigation traces are open and expanded with the counts visible.
- [ ] Dashboard zoom/contrast is readable at the recording resolution.
- [ ] No secrets, `.env`, local paths, personal database or account chrome on screen.
- [ ] Captions include SIMULATED and insufficient-evidence qualifiers.
- [ ] Demo script timings land within 90–120 seconds after a rehearsal.
