# Evaluation

Status: methodology. No benchmark has been run. This repository contains no results, and none may be added except by the benchmark runner (P7).

## Goals

Measure, with known ground truth, (a) how often context faults cause wrong agent outcomes, (b) whether counterfactual replay identifies the faulty item, and (c) whether guards improve outcomes without hurting clean runs.

## Ground-truth construction

Each scenario is a synthetic fixture authored so that the correct answer and the faulty context item (if any) are known by construction. The fault is injected into an otherwise clean memory store. The scenario file records the expected answer, the injected item ID, and the deterministic verification rule. Fixtures never use real user data or Fossel production data.

## Scenario families

- **Stale context.** A memory holds an outdated value (for example, an old config setting or API version) that a newer item supersedes or that the fixture state contradicts.
- **Contradictory context.** Two items give conflicting instructions or facts. Variants differ in which item ranks higher and in recency.
- **Cross-project contamination.** An item from another project or namespace, with similar wording, is retrieved into this project's task.
- **Clean-context controls.** Same tasks and similar distractor content, with no injected fault. They measure false positives and guard side effects.

Missing-context scenarios may be added after the first three families are working. Each family needs multiple scenarios and variants. Task difficulty is chosen so the unguarded agent is not artificially bad. If a baseline fails rarely, we report that rate as is. Scenarios where the baseline always passes tell us nothing about attribution and are reported separately.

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

## Reproducibility requirements

A results file must include: git commit SHA, package versions, Node version, OS, scenario IDs and content hashes, model and provider identifiers, parameters, N, seeds, price table, start and end times, and raw per-run records. The runner refuses to write a results file when the working tree is dirty, unless a flag marks it as such. Anyone with their own keys can rerun the suite. Differences are expected because of model nondeterminism and provider updates, and are reported as intervals, not as exact matches.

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
