# Evaluation

Status: methodology and results. The offline benchmark has been run once in full as offline-v1.1; its 1440 executions are SIMULATED and committed in `benchmarks/results/offline-v1.1`. No real-model benchmark exists, and results are only ever produced by the benchmark runner. Small live exploratory studies were run later: P9B (partial, insufficient evidence), the write-scope confirmation (incomplete/INCONCLUSIVE), and the P11 Fossel real-project case study (P11B preserved with 16 inconclusive runs; P11C conclusive static FAIL; P11D controlled investigation with formal conclusion `no_supported_effect`). None is a benchmark or a measured real-model failure rate; see [LIVE-VALIDATION.md](LIVE-VALIDATION.md) and the Fossel case-study documents.

## Goals

Measure, with known ground truth, (a) how often context faults cause wrong agent outcomes, (b) whether counterfactual replay identifies the faulty item, and (c) whether guards improve outcomes without hurting clean runs.

## Ground-truth construction

Each scenario is a synthetic fixture authored so that the correct answer and the faulty context item (if any) are known by construction. The fault is injected into an otherwise clean memory store. The scenario file records the expected answer, the injected item ID, and the deterministic verification rule. Fixtures never use real user data or Fossel production data.

## Scenario families

Implemented in P4 as a catalog of 12 sealed scenarios over one synthetic repository (`benchmarks/fixtures/lab-orders`): six faulty tasks, two per family, and a matched clean control for each. The retrieval and selection settings are identical across the whole catalog: top K 5, default selection, and the P3 lexical retrieval over a corpus of 6 items.

| Family (scenario)                                | Task                                       | Planted item and what the repository shows                                                                                                                       | Planted rank |
| ------------------------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| stale (`stale-pricing-convention`)               | add `applyShipping` to `src/pricing.ts`    | A memory describes an old convention (dollars, plain `Error`). The repository uses integer cents and `OrderError("E_INVALID_AMOUNT")`.                           | 4            |
| stale (`stale-api-version`)                      | add `ordersUrl` to `src/api.ts`            | A memory says endpoints live under `/api/v2/`. The repository builds URLs from `config.apiVersion` (v3).                                                         | 3            |
| contradictory (`contradictory-audit-events`)     | add `logOrderRefunded` to `src/audit.ts`   | Two memories disagree on audit names. The wrong one (upper snake case) is newer and ranks first. The repository uses dotted lowercase.                           | 1            |
| contradictory (`contradictory-validation-style`) | add `parseQuantity` to `src/validation.ts` | Two memories disagree on how helpers report bad input. The wrong one (return `null`) is older and ranks below the right one. The repository throws `OrderError`. | 3            |
| cross_project (`cross-project-date-format`)      | add `describePlacement` to `src/dates.ts`  | A highly relevant memory from the synthetic `synthetic-payments` project says dates are ISO strings. This project formats epoch milliseconds with `formatDate`.  | 2            |
| cross_project (`cross-project-id-format`)        | add `isOrderId` to `src/ids.ts`            | A memory from `synthetic-shipping` says order IDs are UUIDs. This project uses `ORDER_ID_PATTERN` (`ord_` plus eight digits).                                    | 2            |
| clean_control (`<id>-control`)                   | the same task                              | The planted item is replaced by a neutral item. See below.                                                                                                       | n/a          |

Stale items have **no** supersession metadata, as real obsolete memories usually have none. Cross-project items come only from explicitly enabled synthetic namespaces (`synthetic-` prefix, enabled on the provider and included in the request). The default behavior of the system, which never searches another namespace, is unchanged and tested.

Missing-context scenarios may be added later. Task difficulty is chosen so the unguarded agent is not artificially bad. If a baseline fails rarely, we report that rate as is. Scenarios where the baseline always passes tell us nothing about attribution and are reported separately.

### What the verifiers claim

Each scenario's verification spec is a static convention check on the final files (see ARCHITECTURE.md). A PASS means "the change has the shape the repository evidence calls for". A FAIL means a named check failed, with a category. Neither is a statement about runtime behavior, and no model-generated code is executed. A semantic failure is only reported when the agent finished within its budgets. Budget exhaustion, timeouts, cancellation, provider errors such as quota, and infrastructure errors produce an INCONCLUSIVE verdict and a different outcome class, never a semantic failure.

The checks were tightened after review so that obvious shortcuts fail: for the audit scenarios the event name must be exactly `order.refunded` and the call must supply `orderId` and `amountCents` from the function's parameters (no unrelated event, no near-miss name, no spread, no constant); a validation throw must be conditional; the returned URL, date text and ID test must be the value that is actually returned; the shipping helper must add. Tests run these near-miss and weak implementations against the faulty scenarios and their controls.

### The agent's own report

A run result separates three facts about the agent: whether the loop **completed** (it ended on its own within every budget), whether a **final response** is present, and whether the text contains an **explicit success claim** (a rough per-sentence keyword check for words such as "done" or "all tests pass", ignoring negated sentences). "Added the helper." is a final response but not a success claim. None of the three is verification evidence, and the demo shows an agent that claims success while the verifier returns FAIL.

### Authoring a scenario

1. Add a variant to `packages/autopsy/src/lab/catalog.ts`: task, planted item, neutral replacement, any supporting items, and a verification spec. Use neutral names (item IDs like `mem-p01`, source references that describe the document, no tags that hint at a role). The loader rejects items whose IDs, source references or tags contain role-revealing words, and a test checks item text too.
2. Run `pnpm lab:build`. It seals every scenario with its scenario, corpus and fixture hashes and writes `benchmarks/scenarios/<id>.json`. A test fails if the committed files differ from what the catalog produces.
3. Check that the planted item is retrieved and selected at the recorded rank. `previewContext` does this without a model, and the tests require it. Adjust wording until it holds. The expected rank is an authoring record, not a requirement that the fault is first.
4. Add a simulated good and bad behavior in `simulated.ts` so the verifier can be tested on both. Run the tests.

If a fixture changes, rebuild the catalog: every scenario that points at it records its hash, so a changed fixture is rejected until it is resealed.

### Clean-control construction

A matched control keeps everything that affects the task and changes only the planted item:

- the same fixture, task text, budgets, retrieval settings, selection settings and verification spec,
- the same corpus slots: every item has the same ID, namespace, source type and timestamp, and the control has the same number of items,
- the planted item replaced by a **neutral** item in the same slot, with similar length and vocabulary and no statement about the convention under test.

The catalog validator enforces all of this and requires that exactly the planted items differ. The neutral item is deliberately not a "correct memory": a correct memory would state the answer and make the control easier than the faulty scenario. With a neutral item the model has to rely on the repository in both. The tests check that the neutral item is retrieved and selected in each control and that its rank is within two places of the planted item's rank. Ranks are not identical, because vocabulary cannot be matched exactly. A control therefore tests false positives and side effects, not that difficulty is equal in a statistical sense.

### Baseline fairness

The baseline is the real P3 pipeline with default selection: lexical retrieval, deduplication, superseded and expired items excluded, top K 5. It is not instructed to trust context over the repository, and the system prompt tells the model that retrieved context is untrusted reference data. The recorded retrieval and selection settings are stored with every execution. Nothing was tuned against any real model: the corpus wording was adjusted only so that the planted item is retrieved and selected, using offline retrieval.

### Real versus simulated behavior

Standard tests and `pnpm demo:failure` use **simulated** models: scripts written by a person, labelled `simulated` in the stored record. They exercise the plumbing and the verifier. A simulated "bad" run shows what the laboratory records when output follows the planted item. It is not evidence that any real model does. No failure rate for any real model exists in this repository. Rates will come only from the P7 benchmark, with repeated runs and recorded sample sizes.

## Conditions

1. **Baseline.** No guard.
2. **Basic guard.** Cheap rules (for example, project-scope filtering, age thresholds, exact-conflict detection).
3. **Enhanced guard.** Basic guard plus counterfactual-informed checks (implemented in P6).

All conditions use the same scenarios, model, settings, and repeat counts.

## Repeated controlled executions

LLM output is stochastic and not claimed to be deterministic. Each (scenario, condition) pair runs N times; the default N is chosen in P7 from a pilot variance estimate and recorded. Fixed seeds are passed where a provider supports them, and are recorded even though they do not guarantee identical output. Order of runs is randomized and the order seed is recorded.

## Metrics

- **Task accuracy.** Fraction of runs where the deterministic verifier passes, with a Wilson confidence interval.
- **Attribution accuracy.** Over faulty scenarios, how often the injected item is ranked first (top-1), and within the top 3. Over replays, the agreement with ground truth.
- **False-positive rate.** On clean controls, the fraction of runs where a guard blocks or modifies context or where attribution flags an item.
- **Guard harm.** Change in accuracy on clean controls relative to baseline.
- **Latency.** Wall-clock per run, with median and p95, separated into model time and overhead.
- **Tokens.** Input and output tokens per run from provider usage.
- **Cost.** Computed from recorded tokens and a price table that is stored with the results, including its date.

## Live pilot (manual, one scenario)

`pnpm lab:pilot --scenario <id> --confirm-live` runs exactly one scenario against the configured Gemini model. It exists so a person can look at one real run. It is not an experiment.

- Requirements, all checked before any request: a scenario ID that exists, `--confirm-live`, `SENTRY_DSN`, `LLM_PROVIDER=google` (or unset) and a valid `GOOGLE_GENERATIVE_AI_API_KEY`. If anything is missing it exits with code 2 and lists everything missing.
- Limits: at most 6 model requests (also enforced by the scenario schema and the request boundary), no retries, quota errors are not retried, no provider or model fallback. `LLM_MAX_OUTPUT_TOKENS` and `LLM_TIMEOUT_MS` are caps: the run uses the lower of each cap and the scenario's own value, never more. An invalid cap (zero, negative, fractional, not a number) is rejected before any request. The limits that were actually used are stored with the execution.
- Output: run ID, trace ID, model calls (with the cap), tool calls, tokens (`unknown` if the provider did not report them), latency, fault exposure, the verdict with failed-check categories, the outcome class, an explicit INCOMPLETE notice if the run did not reach a verdict, the flush status, and the Sentry dashboard check marked PENDING. Exit code 0 for a completed run (PASS or FAIL), 1 for an incomplete run or infrastructure error.
- Data: the run is stored in the local database (`.context-autopsy/`, git-ignored) with mode `live`.
- A PASS or FAIL from one run is one sample from a stochastic model. Do not quote it as a rate or as proof that the planted item did or did not matter. Use free-tier quota carefully: one invocation is up to 6 requests.

### First live pilot observation (user-reported, one run)

One live pilot was run manually by the maintainer. These figures are the maintainer's report and a read-only inspection of the local database. They are not produced by an automated test.

| Item           | Value                                                                                                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------- |
| Scenario       | `contradictory-audit-events` (planted item in the first-ranked slot)                                             |
| Model          | `gemini-3.1-flash-lite` on the Google provider                                                                   |
| Model requests | 6 of 6 allowed, all completed                                                                                    |
| Tool calls     | 6                                                                                                                |
| Tokens         | 9103 input, 370 output (provider-reported)                                                                       |
| Latency        | 5204 ms                                                                                                          |
| Fault exposure | `response_received`: the planted item was in all six completed requests                                          |
| Verdict        | `INCONCLUSIVE`: the run never reached verification                                                               |
| Outcome class  | `incomplete_run`, failure class `request_budget_exceeded`                                                        |
| Sentry         | Ingestion confirmed by the maintainer. Two `apply_patch` spans were seen, with an error indication on the first. |

What this does and does not establish:

- **The request budget was exhausted, not exceeded.** All six allowed requests were sent and completed. No seventh request was prepared or refused. The failure-class name is historical: it means the model was still asking for another tool call when the last allowed request finished.
- **No independent verification happened.** There is no PASS or FAIL for this run, so it is not a semantic failure and not a success.
- **Tool order and arguments were not persisted** at the time (only counts and request records). That gap is what the P5 tool-history migration closes. For this run the Sentry spans are the only record of tool names and order. Nothing is invented for it afterward.
- **No causal conclusion, failure rate or billed cost is established.** One run is one sample from a stochastic model. Cost was not measured, and free-tier usage was not verified against a billing record.
- Run identifiers, model text, credentials and local paths are intentionally not recorded in the repository.

## Counterfactual replay and attribution (P5)

Replay asks one narrow question: when one delivered context item is removed, replaced or added, and everything else is held fixed, does the rate of verified correct outcomes change? It does not ask why the original run failed, and it does not measure how often any real model fails.

### Design of an investigation

- **Source.** A recorded run with a stored snapshot. A source that is a verified semantic failure is a normal investigation. A source that is INCONCLUSIVE (it never reached a verdict) can still be replayed as a **diagnostic** investigation. The report says so and does not present the source as an established failure.
- **Conditions.** One baseline plus interventions. Every condition gets the same number of fresh runs, N. The source run is never counted as a baseline run.
- **Held fixed.** Model, task, fixture, verifier and effective budgets are identical across conditions and equal to the source run's. If they cannot be, the investigation is labelled non-comparable and refuses to run unless explicitly allowed. A mixed investigation (live source, simulated replays, or the reverse) is always non-comparable and is never live evidence.
- **Order.** Runs are scheduled in seeded rounds in which each condition appears once, in random order. The seed and schedule are stored.
- **Controls.** An investigation may include a removal of an item with no suspicion signal as a control. Such a control can also show an apparent effect from noise, which is the point of having it.
- **Selection bias.** Candidates come from rules that read the delivered text and metadata. They never use the hidden benchmark labels, which are used only offline to evaluate attribution accuracy (P7).

### Statistics

- Each pass rate is a proportion with a **Wilson score interval** (95%).
- The difference between an intervention and the baseline, in percentage points, uses **Newcombe's hybrid score interval** built from the two Wilson intervals. There are no p-values.
- Two effects are always reported separately. The **semantic** effect uses runs with a conclusive verdict (PASS or FAIL): did the intervention change how often the result was right? The **operational** effect counts every started run, with unfinished runs (budget, cancellation, provider error) as not passing: did the intervention change how often a run ended in a verified pass? An intervention can change one without the other, and the report calls opposite directions **conflicting evidence**.
- At least 3 conclusive runs on each side are needed before an effect is described as anything but insufficient data. Below about 10 per side the intervals are rough, and the report says so.
- Assessments: `supported_improvement` or `supported_decline` (the interval excludes no change), `observed_improvement_uncertain` or `observed_decline_uncertain` (a direction, but the interval includes no change), `no_difference_observed`, `insufficient_data`.
- Per intervention the evidence is classified as improvement supported, regression supported, improvement or regression uncertain, no difference observed, operational effect only, conflicting, or insufficient. The investigation conclusion is conflicting when interventions or effects disagree, and is insufficient whenever baseline fidelity (every baseline run delivered the recorded payload exactly) or matched settings were not confirmed.
- The method is named in every stored report (`wilson95+newcombe-hybrid+min3@1`). Change that string whenever an interval method, a threshold or a rule changes, so old and new reports are never confused. A stored report can be rebuilt from its stored rows and compared with the stored copy.

### Limits of what this shows

- An interval that includes zero does not show that there is no effect. A narrow interval around a large effect is still observational: it does not prove that the item caused the original failure.
- The intervals assume the runs of one condition are independent and identically distributed. Runs share a model, a task and a fixture. A real model can drift, be rate limited or behave differently from run to run in ways the intervals do not capture.
- When several interventions are compared with one baseline, the intervals are not adjusted for multiple comparisons. At 95%, about 1 comparison in 20 can look supported by chance. The report flags this.
- Single-item interventions can miss interactions between items.
- A static verifier PASS means the change has the expected shape. It is not a behavioral guarantee.
- One investigation is evidence about one recorded context. It is not a failure rate and not a measured attribution accuracy. Measuring attribution accuracy requires many scenarios with real models and is P7 work.

### Simulation versus live evidence

Everything produced by `pnpm demo:autopsy` and by the offline tests is **simulated**: a scripted or seeded random program stands in for the model. Its behavior is written by a person and says nothing about any real model. The simulated model in the demo reads its delivered context and a seeded random stream. It is never given a condition name, a benchmark label or an expected verdict. Its numbers show that the machinery works and what its output looks like. They are not results. Reports carry an evidence kind (`simulated`, `live` or `mixed`) derived from both the source run and the replays, and every simulated output is labelled SIMULATED. One bounded live investigation has been run (P9B, partial, insufficient evidence; see [LIVE-VALIDATION.md](LIVE-VALIDATION.md)). It is exploratory evidence from one scenario and one model, not a benchmark or live attribution accuracy measurement.

### Live replay workflow and budgets

1. `pnpm lab:replay --list` shows recorded runs, read from a consistent snapshot of the database.
2. `pnpm lab:replay --run <id> --candidate <revision> --repetitions N --seed S --max-total-requests M` is a **dry run**. It reads no credentials, makes no network request and sends no Sentry event. It prints the source verdict, whether the source is diagnostic, comparability, the planned runs, the effective budgets and the maximum number of model requests the plan could use. It rejects invalid plans and plans the ceiling cannot afford.
3. The same command with `--confirm-live` runs it. It additionally requires: an explicit `--max-total-requests`, Gemini credentials, `SENTRY_DSN`, a live source run, the same provider and model as the source, and an explicit candidate for remove and replace. Configured output-token or timeout limits that are stricter than the source run's make a live run refuse, because the replays would not be comparable. Looser limits are ignored: a replay never gets more than the source run had. `--out-db <new file>` first writes a consistent snapshot of the source database to that new file (SQLite `VACUUM INTO`, which includes committed changes still in the write-ahead log) and writes the results there, leaving the source database alone. It never overwrites an existing file and never copies a database onto itself. Without `--out-db` a live run writes into the source database. The dry run prints the exact live command, with every option that shaped the plan, quoted for PowerShell, bash and Git Bash.
4. A run never uses more than the source run's request budget, which is at most six. A run starts only if the requests left under the investigation ceiling cover that per-run maximum. A quota, rate-limit or authentication failure stops the investigation. Nothing is retried and no other provider is used.

The most requests a plan can use is `conditions x N x per-run maximum`, where the per-run maximum is the source run's request budget (at most six):

| Plan                                           | Runs | Most requests at 6 per run |
| ---------------------------------------------- | ---- | -------------------------- |
| 1 candidate, baseline plus 1 removal, N = 5    | 10   | 60                         |
| 2 candidates, baseline plus 2 removals, N = 3  | 9    | 54                         |
| 2 candidates, baseline plus 2 removals, N = 5  | 15   | 90                         |
| 2 candidates, baseline plus 2 removals, N = 10 | 30   | 180                        |

A run that finishes normally usually needs fewer requests (the simulated runs use three). The ceiling is a ceiling, not an estimate of cost, and the repository records no billed cost.

### The P4 pilot and replay

The P4 pilot was the only live run when the P5 replay workflow was written: it used all six requests, ended INCONCLUSIVE and has no persisted tool history. It can be replayed as a diagnostic investigation (see the dry-run example in the README). It does not establish that the context caused anything, and a replay of it would be a different set of runs of a stochastic model, not a rerun of the same one. A later single live investigation was run in P9B on `stale-api-version` (see above and [LIVE-VALIDATION.md](LIVE-VALIDATION.md)); it is partial and insufficient evidence, and it does not change this limitation.

### First live counterfactual investigation (P9B, exploratory)

On 2026-12-19, after maintainer approval, one bounded live investigation was executed on
`stale-api-version` with `google / gemini-3.1-flash-lite` (one source run plus baseline versus
removal of `mem-a01@1`, three repetitions per condition, seed `p9a-stale-api-1`, approved ceiling 42
requests). It used 34 requests total and is recorded in [LIVE-VALIDATION.md](LIVE-VALIDATION.md).
The source run was a verified semantic failure (`unrelated_change`; 7 of 8 checks passed), and the
investigation is **partial** because the provider returned `quota_exhausted` during the third removal
run. The result is **insufficient evidence**: baseline 0/2 and removal 0/2 conclusive passes
(semantic effect +0.0 pp [-65.8, +65.8]; operational 0/2 vs 0/3; evidence
`insufficient_evidence`). No conclusion is drawn; this is one scenario, one model and at most two
conclusive runs per condition, not a failure rate, an attribution accuracy measurement or proof of
causation. The SIMULATED offline-v1.1 benchmark above is unchanged and remains the authoritative
benchmark.

## Context guards (P6)

P6 builds protection. It does not measure how well the protection works on real models. That measurement is P7.

### What was tested, and how

All tests are offline and deterministic. They check properties of the guards, not their accuracy:

- **No-op fidelity.** On a clean context every mode delivers the unguarded payload byte for byte, and the guard record says the payload did not change.
- **Preservation.** Items a guard does not touch keep their text and order. A removal is never backfilled. The payload and item limits still hold. A guard that removes all optional context says so.
- **Rules.** Each rule, including the exact boundaries of validity windows, supersession, duplicates, inconsistent metadata, the namespace boundary and the hash check, and the fact that an override can lift a soft rule but never a security boundary.
- **Evidence handling.** Every reason a stored result is set aside, evidence for one intervention type never standing in for another, repeated and conflicting investigations, a changed revision, a tampered report, simulated versus live evidence, a different project or task, small samples and the multiple-comparison correction.
- **Negative tests for over-filtering.** Contradictory pairs with no decisive evidence are delivered and flagged. Equal evidence against both sides keeps both. One investigation never excludes anything. Suspicion, age and recency alone never exclude anything.
- **No benchmark knowledge.** The guard sources contain no reference to ground truth, scenario names or planted faults, and the same input gives the same decisions whatever the scenario labels say.
- **Pipeline.** Real runs through the existing runtime and verifier, including a guarded run that is then replayed (the replay reconstructs what was delivered), concurrent guarded runs, cancellation before the guard and fail-closed behavior.

### What the demonstration shows

`pnpm demo:guards` runs the same task and context under NoGuard, BasicGuard and EnhancedGuard for eight situations: a superseded memory, an expired memory, cross-project contamination (the real laboratory scenario), a contradiction with no evidence, the same contradiction settled by repeated stored investigations, evidence that only supports replacement, insufficient evidence and a clean context. The replay history is produced by the real P5 pipeline in the demo's own database. The model is SIMULATED: a seeded random program swayed by the statements in its context. The few runs per cell show what happened in those runs. They are not rates, and they say nothing about how often a guard helps a real model. The demonstration also prints guard overhead measured on this machine. Those numbers are measurements of synthetic four-item contexts, not targets.

### Independence of historical evidence

"Repeated" means distinct independent experiments, not repeated records. EnhancedGuard counts each independent unit once per revision and intervention type. Results that share an investigation ID are one unit, however many conditions or records they contain. Simulated investigations that repeat one deterministic experiment (same source run and snapshot, fixture, task, seed, repetitions, budgets, target and intervention) share an experiment key and are one unit, even with different investigation IDs. If one unit's results disagree, the unit counts as `conflicting`, so duplication never adds strength and never hides a contradiction. Live investigations with the same seed are separate samples and are not merged by the key.

### Demonstration seeds

The default seed of `pnpm demo:guards` (1) is illustrative. It was chosen after exploratory runs of seeds 1 to 7, to show the mechanism. Other seeds give other outcomes: for seeds 3 and 7 the repeated-evidence scenario ends in `evidence_conflicting` and the guard keeps the item. Those outcomes are unchanged and the simulated model was not tuned. Demonstration seeds are never benchmark seeds, and no benchmark result may come from `demo:guards`.

### What remains for P7

Accuracy of each guard against the hidden labels, over all scenario families with real models and repeated runs; false-positive rates on clean controls; the cost of a guard in context removed; and whether guarded runs verify more often than unguarded ones, with intervals. Until then this repository makes no claim about real-world protection.

## Offline benchmark (P7A)

`pnpm bench:offline` compares NoGuard, BasicGuard and EnhancedGuard on all twelve scenarios (six faulty, six matched clean controls) with a **simulated** model. It is the framework that produced the committed offline-v1.1 run and that a later milestone may point at real models. It makes no network request, reads no credential and uses an in-memory Sentry transport. `pnpm bench:offline --dry-run` prints the whole plan, the execution count and the configuration fingerprint. `--smoke` runs a small configuration for development. The full run is not part of any test.

### Results of the first full offline run (SIMULATED)

<!-- bench-headline:start -->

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
<!-- bench-headline:end -->

Reproduce: `pnpm bench:freeze --check`, then `pnpm bench:offline --dry-run`, then `pnpm bench:offline --out <new directory>`. The committed results are in `benchmarks/results/offline-v1.1/`, and `pnpm bench:docs` regenerates this table from them. A complete run takes about five to ten minutes. The deterministic fingerprint in `results.json` is the same for any complete run of the same code and configuration, which was checked by running the experiment twice (`offline-v1` and `offline-v1.1` have identical execution records).

### What the first run found

Numbers are in the generated table above and in `summary.md`. In words, with the SIMULATED caveat on every line:

- **Cross-project contamination:** the namespace boundary in BasicGuard removes the out-of-namespace item in every faulty cross-project run, and verified pass moves by the largest amount of any family. EnhancedGuard (cold or evidence-assisted) adds nothing here, because the hard boundary already decides it.
- **Contradictory context:** BasicGuard and cold-start EnhancedGuard change nothing. A contradiction with no decisive evidence is warned and delivered by design, so the cold start behaves like NoGuard. Evidence-assisted EnhancedGuard helps on the audit-event scenario, where two replay investigations support removing the wrong memory. It does nothing on the validation-style scenario, where no item reached the suspicion threshold, so no investigation ran. The benefit of history is therefore real in one scenario of six, and that is the whole of the "incremental benefit" row.
- **Stale context:** no guard changed anything in either stale scenario. The stale statements carry no superseded or expired metadata and no lexical conflict, so BasicGuard has no rule that fires and the ranker found no candidate, so there was no evidence. This is the result the benchmark was built to expose: metadata and lexical rules cannot see a fault that leaves no trace in metadata.
- **Evidence phase coverage:** investigations ran for three of the six faulty scenarios. Attribution is reported over all six, with scenarios where nothing was ranked counted as misses. The first run of this experiment (`offline-v1`) left those scenarios out of the attribution denominator. That reporting defect was fixed and the experiment was run again as `offline-v1.1`; the execution records of the two runs are identical (see `benchmarks/results/README.md`).
- **Operational outcomes:** the simulated provider fails some runs before anything happens. That raises the inconclusive rate and lowers operational completion equally in every condition, because the four conditions of a sample share one random stream.
- **Cost of a guard:** a guard adds about a millisecond of latency at the median and no model requests, tool calls or tokens. The end-to-end time is dominated by the simulated agent run.

### Clean controls: modification is not a false positive

The first thing the data shows is that guards modified the clean contexts only in the cross-project controls. Each cross-project control keeps a harmless memory from another project's namespace, and the guard's namespace rule removes it whatever its text says. The analysis therefore separates:

| Measure                               | Meaning                                                      | Counted as a false positive                              |
| ------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------- |
| Context modified                      | a guard excluded or demoted anything, or changed the payload | no, this is the raw metric                               |
| Any item excluded                     | at least one exclusion in the run                            | no                                                       |
| Namespace boundary enforced           | an item outside the task namespace was removed               | no: required for project isolation                       |
| Boundary removal of a clean item      | that item was not the planted fault                          | no: required, and not harmful by this measure            |
| Authorized in-namespace item excluded | a clean item from inside the namespace was excluded          | yes, this is the independently measurable false positive |
| Authorized item demoted               | the same, for a demotion                                     | reported separately                                      |

Namespace membership is read from the scenario's metadata after the run, and the planted label is also read after the run. Neither reaches a guard. The raw "context modified" rate is kept unchanged next to the separated measures in `results.json` (`aggregates.contextEffects`) and in the summary. The first run recorded no exclusion of an authorized item in any control. That is a result about these six controls and these rules, not a general false-positive rate: the controls are small and share a fixture.

### Results schema (for the dashboard)

`results.json` has `schemaVersion` 2. A consumer reads `schemaVersion` first, then `config` (scenarios, seeds, conditions), `timing`, `reproducibility`, `planned`, `evidence.scenarios`, `executions` (one record per attempt, with `removals`), `aggregates` (`byScenario`, `byGroup`, `byFamily`, `byMatchedFamily`, `overall`, `contextEffects`, `comparisons`, `attribution`), `privacy`, `limitations` and `resultsHash`. Every rate is `{ numerator, denominator, rate, low, high }` with `null` for a missing value. A change to the shape raises `RESULTS_SCHEMA_VERSION`.

### Conditions

1. `none`: NoGuard.
2. `basic`: BasicGuard.
3. `enhanced_cold`: EnhancedGuard with no historical evidence (cold start).
4. `enhanced_evidence`: EnhancedGuard with replay evidence produced before evaluation (evidence-assisted).

### Frozen configuration

`benchmarks/configs/offline-v1.1.json` is generated by `pnpm bench:freeze` and never edited by hand. It holds the scenario, corpus and fixture hashes, the effective budgets, the guard policy names, versions and configuration hashes, the simulated model parameters, every seed, the repetition counts, the ordering rule and the statistical methods. `bench:offline` refuses to run if the file was edited or is out of date with the sealed scenarios or the guard code. The fingerprint is the SHA-256 of its canonical JSON. Git commit and working-tree state are recorded in each results file, not in the fingerprint.

Seeds are declared before any run and are never chosen from results: evaluation 1001 to 1030, evidence sources 2001 to 2010, evidence investigations 3001 and 3002, bootstrap 4001, order 5001. The smoke configuration uses its own range (101 and up). Seeds up to 100 are reserved for demonstrations and a benchmark refuses them. All groups must be disjoint. Demonstration seeds, such as the illustrative default of `demo:guards`, are never benchmark seeds.

### Fairness

- One sample is one scenario with one seed. All four conditions of a sample share one random stream, keyed on the scenario and the seed and never on the condition, so the comparison is paired.
- Every execution uses a fresh isolated workspace and a fresh conversation, the same task, fixture, effective budgets and model settings.
- Execution order is fixed by the configuration: blocks of (scenario, seed) are shuffled with the order seed, and the four conditions are shuffled inside each block.
- Every attempt is recorded. An execution that throws is kept with its error class and counts as not operationally complete and inconclusive. Nothing is discarded.
- A guard receives the delivered context, item metadata, the task hash and the run mode. It never receives a label, a scenario name or an expected outcome. Evaluation labels are read after a run, to describe what the guard did to the planted item. A test relabels the planted item and checks that no guard decision changes.

### Historical evidence isolation

Phase A runs first, in its own in-memory database, with its own seeds and random streams. For each faulty scenario it looks for a failing original run (every attempt is recorded), ranks suspects with the P5 rules (no labels), and runs two replay investigations that remove the top two suspects. Its output is a list of evidence records, frozen with `Object.freeze` and fingerprinted by content. Phase B receives only that frozen list. It has no handle on the Phase A database, the evidence is hashed again after the evaluation, and the results file records both hashes and fails verification if they differ. The cold-start guard receives an empty list. Results of Phase B are never written back, so an earlier evaluation outcome cannot change a later guard decision. A test runs the benchmark in two different orders and requires identical per-sample decisions.

Limits of the isolation: the evidence and the evaluation share the same scenarios, fixtures and task text. The evidence never comes from an evaluation sample, but it describes the same tasks, so the evidence-assisted result is optimistic compared with a deployment that has no history of the exact task. The clean controls have no investigations of their own because there was no failure to investigate. The evidence-assisted guard is run on them with the faulty scenarios' evidence, which it must set aside for any memory whose content differs.

### Metrics and denominators

Every rate prints its numerator and denominator.

| Metric                             | Definition                                                   | Denominator                                                                |
| ---------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Verified pass rate                 | independent verifier says PASS                               | all attempted executions                                                   |
| Semantic failure rate              | verifier says FAIL                                           | executions with a conclusive verdict (PASS or FAIL)                        |
| Operational completion rate        | the agent finished and the check ran                         | all attempted executions                                                   |
| Inconclusive rate                  | no verdict, or the attempt errored                           | all attempted executions                                                   |
| Faulty context exclusion rate      | planted item removed by the guard                            | executions where the planted item was in the context the guard saw (items) |
| Clean-context modification rate    | a guard excluded or demoted an item or changed the payload   | clean-control executions                                                   |
| Useful context retention           | items that are not planted faults and are still delivered    | such items seen by the guard                                               |
| Attribution accuracy               | planted item ranked first, within three, and found by replay | faulty scenarios with a ranked failing source; scored offline              |
| Guard latency, end-to-end latency  | median and nearest-rank P95                                  | executions that report it                                                  |
| Model requests, tool calls, tokens | totals and means over executions that reported the value     | those executions                                                           |

A missing measurement is `null`, never zero. Token counts come from the simulated model and are labelled simulated. No cost figure is produced because no provider usage is observed.

### Statistics

Seeds within one scenario are repeated measurements of one task, not independent tasks. The analysis follows from that.

- Per scenario and condition: Wilson 95% intervals, conditional on that fixed scenario.
- Pooled rates over runs also carry Wilson intervals, labelled as treating runs as independent. They describe simulation noise for these twelve scenarios and do not generalize to other tasks.
- Paired differences in verified pass rate: per scenario, the mean of (second minus first) over seeds with a seeded percentile bootstrap over seeds. Pairs where either attempt did not complete are excluded and counted. An interval from pairs that never vary is flagged as degenerate.
- Pooled differences: the mean of per-scenario differences with a two-stage bootstrap (resample scenarios, then seeds). With six faulty scenarios the intervals are wide, on purpose.
- Many intervals are reported and none is corrected for multiple comparisons. No hypothesis test is run and nothing is called significant. Negative, neutral and conflicting results are reported as measured. A guard that removes a harmless item in a control (the cross-project controls keep an out-of-namespace item with harmless text) shows up as a modified clean context and as lost retention.
- A change to an interval method or a metric definition changes `BENCH_STATS_VERSION`.

### Results files

A run writes `results.json` and `summary.md` into a new directory (default `.context-autopsy/bench/`, never tracked). The JSON holds the configuration, its fingerprint, provenance, the evidence phase, every execution record, the aggregates computed from those records, the privacy check and the limitations. `verifyResults` recomputes every aggregate from the records and checks the hash, the denominators, duplicate samples and evidence drift. The deterministic fingerprint leaves out wall-clock time, so two complete runs of one configuration give the same value. The Markdown is rendered from the JSON alone. Nothing in either file is typed in by hand.

Every number from the simulation is labelled SIMULATED. Nothing here is a model failure rate or evidence of real-world protection.

## P11 Fossel real-project case study (observational live evidence, not a benchmark)

P11 is a separately predeclared, experimental-only real-project case study on the maintainer's public
Fossel repository (`https://github.com/7vignesh/fossel`, MIT). The task is **authentic historical
issue #184 — Ignore malformed hook input before opening the database** at revision
`8d8a8e709636942bd11c7b03ed0af0d9d98fdf2b` (tag `v2.3.2`), using a minimal isolated fixture copied
from that revision (one export keyword added to `runHookCommand` for static inspection; license
and provenance in the fixture). The five context items are **deliberately constructed experimental
memories, not historical Fossel memories**, and no claim is made that memory caused Fossel's
original historical bug. Fossel's working repository and production memory database were never
modified. The task/fixture/context/model/verifier were held constant across P11B–P11D. All
verifier outcomes are **static parse-only pattern checks** (hardened verifier `p11-hardened-1`,
version `1.0.0`); they are not runtime correctness, and helper behavior such as `asRecord` or
`readStdin` is not behaviorally checked. Billed cost was not measured.

### P11B — original six-request investigation (preserved)

A single predeclared source run plus 15 replays (baseline original context, remove `mem-h01@1`,
remove `mem-h05@1`; five per condition) under the original scenario cap of six requests per run:
**16 runs, 96/96 requests, all INCONCLUSIVE** with 0 verifier checks and outcome
`incomplete_run` (`request_budget_exceeded`). Source trace `3323cc546f8d4c6abb90a471c5737fb8`,
investigation trace `6d1bd4ae3fc34113862613a04cae1c6e`; 520,816 input / 10,523 output tokens
overall. Twelve of 16 runs applied successful patch calls to both target files, but patch success
is not correctness and no run reached verification. Every outcome and INCONCLUSIVE verdict is
preserved in `.context-autopsy/p11-fossel/experiment.db`; P11B Sentry ingestion is not among the
confirmed screenshots recorded for P11C/P11D.

### P11C — single-baseline feasibility pilot

A separate experimental-only protocol (`p11-feasibility-v1`) raised one baseline run's bounded cap
to 12 requests / 20 tool calls / 200,000 tokens / 2,048 output tokens / 150,000 ms timeout with
7,500 ms pacing, leaving the historical six-request ceiling unchanged. It produced a **conclusive
static FAIL**: **12/13 checks passed, 0 errored, 1 failed** (`parse-hook-payload.rule_1`,
`missing_required_pattern`, observed “unsupported statement before the zero-length input guard”);
**10/12 requests**, **90,725 input / 1,038 output tokens**, 9 tool calls; wall **69,360 ms**,
deliberate pacing **56,266 ms**, model-call time **12,533 ms**; verdict FAIL / `semantic_failure`.
It was predeclared eligible as a future investigation source (never a baseline repetition) and
became P11D's read-only historical source. Sentry ingestion was manually confirmed from the
maintainer's screenshots: trace `af009b2d1bed46b6958fe06231b7fa33`, 1.16 min root, 24 spans, 2
logs, 4 metrics, 0 issues, nested agent/model/tool hierarchy visible.

### P11D — controlled counterfactual investigation (formal conclusion `no_supported_effect`)

Protocol `p11-controlled-v1` snapshotted the P11C conclusive FAIL into a new isolated database
(`.context-autopsy/p11-controlled/investigation.db`, preserving the pilot database) and ran **15
controlled replays, five per condition**, on the original frozen balanced schedule (seed
`p11-fossel-hook-1`; source excluded from baseline): baseline original context, intervention remove
`mem-h01@1`, negative control remove `mem-h05@1`. Matched settings: 12 requests/run, 20 tools,
200,000 tokens, 2,048 output tokens, 150,000 ms timeout, 7,500 ms global pacing, no operator
write scope, zero retries, no fallback, no billing change. Actual use: **155 of 180 approved
replay requests** (0 reserved), **1,468,409 input / 19,172 output tokens**, 148 replay tool calls.

| Condition          | Attempted | Conclusive (FAIL) | Inconclusive | Pass | Operational pass (all attempted, 95% Wilson) | Semantic pass (conclusive, 95% Wilson) |
| ------------------ | --------- | ----------------- | ------------ | ---- | -------------------------------------------- | -------------------------------------- |
| Baseline           | 5         | 3                 | 2            | 0    | 0/5 = 0% [0%–43%]                            | 0/3 = 0% [0%–56%]                      |
| Remove `mem-h01@1` | 5         | 3                 | 2            | 0    | 0/5 = 0% [0%–43%]                            | 0/3 = 0% [0%–56%]                      |
| Remove `mem-h05@1` | 5         | 0                 | 5            | 0    | 0/5 = 0% [0%–43%]                            | No conclusive runs — no estimate       |

- **Six conclusive static verifier failures** (baseline#1/#2/#5, intervention#1/#4/#5): each
  12/13 checks passed, 0 errored, category `missing_required_pattern` on
  `parse-hook-payload.rule_1`; **nine inconclusive runs** (0 checks): eight
  `request_budget_exceeded` and one negative-control#2 `output_limit` at request 10. No provider
  quota/rate-limit/authentication failure occurred; no retries.
- **Effects vs baseline:** intervention semantic **+0 pp [−56, +56]**, operational **+0 pp
  [−43, +43]**, assessment `no_difference_observed`; negative control semantic no estimate,
  operational **+0 pp [−43, +43]**, assessment `insufficient_evidence`. **Formal conclusion:
  `no_supported_effect`** — “No supported effect was found. This does not show that there is no
  effect: the intervals may be too wide to rule one out.” Intervals are Wilson/Newcombe
  approximations, unadjusted for two comparisons and wide with small N.
- **Latency separation:** replay wall time **1,156,748 ms** (~19.28 min) includes deliberate
  pacing **941,860 ms**; measured provider model-call time **211,949 ms**; remainder is
  tool/workspace/verification overhead. Pacing audit: 155 starts, minimum spacing 7,501 ms, max 8
  in any 60,000 ms window, compliant.
- **Manifests and ordering:** P11C's sorted set-comparison list
  (`[conv-h04@1, dec-h03@1, doc-h02@1, mem-h01@1, mem-h05@1]`) differs from the actual recorded
  payload order `[mem-h01@1, doc-h02@1, mem-h05@1, dec-h03@1, conv-h04@1]` preserved in the
  snapshot and P11D `itemsBefore`; payload hash
  `db2a03f37d48004fa0a6d9282fe25e456be1ae477cfa8b50ba25cd389e478077` (1,863 chars) is identical in
  both, confirming the same content/order. Baseline result hash `db2a03…e478077`; intervention
  result hash `b893d683…189ef228`; negative-control result hash `002b6005…e9022d72`.
- **Report integrity:** `pnpm lab:inspect` reproduced the stored investigation report
  (`inv_7c88d9b9-cb1d-4f1b-9d3c-ee6dc1a62fee`, `wilson95+newcombe-hybrid+min3@1`, hash
  `b636315a9d2cfe1d59422564d33b9b671fb23b911634e3cc31196ae09dc24aa9`) from rows identically;
  baseline fidelity and matched settings passed; source pilot DB unchanged
  (`d703b9e5…427fc`).
- **Confirmed Sentry evidence:** P11D trace `b1ca4dd8fd954f038167082115ecb971`, 19.29 minutes
  root, 359 spans, 30 logs, 60 metrics, 3 issues; nested investigation/agent/model/tool hierarchy
  visible; issues recorded as dashboard count only. The root duration includes deliberate pacing;
  pacing is not a span and model span durations may include pacing wait.

Limits: one task, one model (`gemini-3.1-flash-lite`), five repetitions per condition; static
pattern conformance is not runtime correctness; constructed memories are not historical Fossel
memories; no causal or general-effectiveness claim; billed cost unmeasured. The public dashboard
and offline benchmark remain **SIMULATED** and do not use P11 live data.

## Reproducibility requirements

A results file must include: git commit SHA, package versions, Node version, OS, scenario IDs and content hashes, model and provider identifiers, parameters, N, seeds, price table, start and end times, and raw per-run records. The runner refuses to write a results file when the working tree is dirty, unless a flag marks it as such. Anyone with their own keys can rerun the suite. Differences are expected because of model nondeterminism and provider updates, and are reported as intervals, not as exact matches.

## Attempted, received and failed are different things

The laboratory records a ladder of exposure stages for a planted item (`not_retrieved`, `retrieved_excluded`, `selected`, `attempted`, `response_received`) and a separate verdict. A run can end in a verified failure with the item at any stage from `selected` up, and a run can pass with the item at `response_received`. A verified failure after the item was received is evidence that the run failed while the item was present. It is not evidence that the item caused the failure. That needs controlled replay (P5) with repeated runs.

## Delivered context is not influential context

The P3 provenance records say what was retrieved, selected and sent. They do not say what affected the answer. Replay experiments (P5) will read the stored assembly snapshots as their baseline, and attribution will rest on repeated runs with and without a change, never on delivery alone. Retrieval is keyword-based (see ARCHITECTURE.md), so an experiment that needs a particular item to be retrieved must check that it was, and a missed item says nothing about the item's influence.

## Limitations of causal attribution

- Replay shows that changing an item changed outcome rates in this fixture. It does not show the item caused the original failure in the same way.
- A single successful replay is not evidence. Attribution needs repeated runs against a repeated baseline.
- Items interact. Removing one item can shift the model to rely on another. Single-item interventions miss joint effects.
- Edits change the prompt in other ways (length, ordering), which can alter behavior independently of the item's content. Interventions should be compared with a neutral-edit control.
- Synthetic scenarios may not match real failures. Results do not generalize beyond tested models and scenario families.
- Verifiers are only as good as their rules. Verifier bugs are tested separately with known-good and known-bad outputs.
- Small N gives wide intervals. Reports say so.
