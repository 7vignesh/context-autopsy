# Evaluation

Status: methodology. No benchmark has been run. This repository contains no results, and none may be added except by the benchmark runner (P7).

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
3. **Enhanced guard.** Basic guard plus counterfactual-informed checks (to be defined in P6).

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
