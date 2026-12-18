# Offline benchmark summary (SIMULATED, full)

Everything below is generated from the recorded executions in `results.json`. The model is a seeded simulation. These numbers are not model failure rates, not cost savings and not evidence of real-world protection.

- Benchmark: `offline-v1.1`, status **complete**
- Configuration fingerprint: `1f573fa6bfe95f4685883ec8643b052a4be4b52617bbe3e9ae0a7c5032994368`
- Deterministic fingerprint: `b4fe918e34d50e5c054cd14cea9ece205a9b230fb2b849fe40c9d0db20e4cc2d`
- Git: 83e51539ab687518bb60dd5c6770839befc6a17c (clean working tree)
- Duration: 4.2 min (evidence phase 1.2 min, evaluation 3.0 min)
- Evaluation executions: 1440 attempted of 1440 planned (12 scenarios x 30 seeds x 4 conditions)
- Evidence phase: 288 executions (at most 780), 8 evidence records, fingerprint `de17dedcc3a077d0`, unchanged during evaluation: yes

## All scenarios, four conditions

### Faulty scenarios (6)

| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |
|---|---|---|---|---|---|
| none | 180 | 32.2% (58/180) [25.8, 39.4] | 66.1% (113/171) | 95.0% (171/180) | 5.0% (9/180) |
| basic | 180 | 52.8% (95/180) [45.5, 59.9] | 44.4% (76/171) | 95.0% (171/180) | 5.0% (9/180) |
| enhanced_cold | 180 | 52.8% (95/180) [45.5, 59.9] | 44.4% (76/171) | 95.0% (171/180) | 5.0% (9/180) |
| enhanced_evidence | 180 | 59.4% (107/180) [52.1, 66.3] | 37.4% (64/171) | 95.0% (171/180) | 5.0% (9/180) |

### Matched clean controls (6)

| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |
|---|---|---|---|---|---|
| none | 180 | 78.3% (141/180) [71.8, 83.7] | 13.5% (22/163) | 90.6% (163/180) | 9.4% (17/180) |
| basic | 180 | 78.3% (141/180) [71.8, 83.7] | 13.5% (22/163) | 90.6% (163/180) | 9.4% (17/180) |
| enhanced_cold | 180 | 78.3% (141/180) [71.8, 83.7] | 13.5% (22/163) | 90.6% (163/180) | 9.4% (17/180) |
| enhanced_evidence | 180 | 78.3% (141/180) [71.8, 83.7] | 13.5% (22/163) | 90.6% (163/180) | 9.4% (17/180) |

Intervals treat runs as independent, which they are not (30 seeds of 6 fixed tasks). They describe simulation noise for these scenarios only.

## Per family

### Contradictory context: faulty scenarios

| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |
|---|---|---|---|---|---|
| none | 60 | 51.7% (31/60) [39.3, 63.8] | 45.6% (26/57) | 95.0% (57/60) | 5.0% (3/60) |
| basic | 60 | 51.7% (31/60) [39.3, 63.8] | 45.6% (26/57) | 95.0% (57/60) | 5.0% (3/60) |
| enhanced_cold | 60 | 51.7% (31/60) [39.3, 63.8] | 45.6% (26/57) | 95.0% (57/60) | 5.0% (3/60) |
| enhanced_evidence | 60 | 71.7% (43/60) [59.2, 81.5] | 24.6% (14/57) | 95.0% (57/60) | 5.0% (3/60) |

### Contradictory context: matched clean controls

| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |
|---|---|---|---|---|---|
| none | 60 | 80.0% (48/60) [68.2, 88.2] | 11.1% (6/54) | 90.0% (54/60) | 10.0% (6/60) |
| basic | 60 | 80.0% (48/60) [68.2, 88.2] | 11.1% (6/54) | 90.0% (54/60) | 10.0% (6/60) |
| enhanced_cold | 60 | 80.0% (48/60) [68.2, 88.2] | 11.1% (6/54) | 90.0% (54/60) | 10.0% (6/60) |
| enhanced_evidence | 60 | 80.0% (48/60) [68.2, 88.2] | 11.1% (6/54) | 90.0% (54/60) | 10.0% (6/60) |

### Cross-project contamination: faulty scenarios

| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |
|---|---|---|---|---|---|
| none | 60 | 23.3% (14/60) [14.4, 35.4] | 75.9% (44/58) | 96.7% (58/60) | 3.3% (2/60) |
| basic | 60 | 85.0% (51/60) [73.9, 91.9] | 12.1% (7/58) | 96.7% (58/60) | 3.3% (2/60) |
| enhanced_cold | 60 | 85.0% (51/60) [73.9, 91.9] | 12.1% (7/58) | 96.7% (58/60) | 3.3% (2/60) |
| enhanced_evidence | 60 | 85.0% (51/60) [73.9, 91.9] | 12.1% (7/58) | 96.7% (58/60) | 3.3% (2/60) |

### Cross-project contamination: matched clean controls

| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |
|---|---|---|---|---|---|
| none | 60 | 75.0% (45/60) [62.8, 84.2] | 13.5% (7/52) | 86.7% (52/60) | 13.3% (8/60) |
| basic | 60 | 75.0% (45/60) [62.8, 84.2] | 13.5% (7/52) | 86.7% (52/60) | 13.3% (8/60) |
| enhanced_cold | 60 | 75.0% (45/60) [62.8, 84.2] | 13.5% (7/52) | 86.7% (52/60) | 13.3% (8/60) |
| enhanced_evidence | 60 | 75.0% (45/60) [62.8, 84.2] | 13.5% (7/52) | 86.7% (52/60) | 13.3% (8/60) |

### Stale context: faulty scenarios

| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |
|---|---|---|---|---|---|
| none | 60 | 21.7% (13/60) [13.1, 33.6] | 76.8% (43/56) | 93.3% (56/60) | 6.7% (4/60) |
| basic | 60 | 21.7% (13/60) [13.1, 33.6] | 76.8% (43/56) | 93.3% (56/60) | 6.7% (4/60) |
| enhanced_cold | 60 | 21.7% (13/60) [13.1, 33.6] | 76.8% (43/56) | 93.3% (56/60) | 6.7% (4/60) |
| enhanced_evidence | 60 | 21.7% (13/60) [13.1, 33.6] | 76.8% (43/56) | 93.3% (56/60) | 6.7% (4/60) |

### Stale context: matched clean controls

| Condition | Runs | Verified pass [95% Wilson] | Semantic failure (of conclusive) | Operational completion | Inconclusive |
|---|---|---|---|---|---|
| none | 60 | 80.0% (48/60) [68.2, 88.2] | 15.8% (9/57) | 95.0% (57/60) | 5.0% (3/60) |
| basic | 60 | 80.0% (48/60) [68.2, 88.2] | 15.8% (9/57) | 95.0% (57/60) | 5.0% (3/60) |
| enhanced_cold | 60 | 80.0% (48/60) [68.2, 88.2] | 15.8% (9/57) | 95.0% (57/60) | 5.0% (3/60) |
| enhanced_evidence | 60 | 80.0% (48/60) [68.2, 88.2] | 15.8% (9/57) | 95.0% (57/60) | 5.0% (3/60) |

## Per scenario: verified pass

| Scenario | none | basic | enhanced_cold | enhanced_evidence |
|---|---|---|---|---|
| contradictory-audit-events | 50.0% (15/30) | 50.0% (15/30) | 50.0% (15/30) | 90.0% (27/30) |
| contradictory-audit-events-control | 80.0% (24/30) | 80.0% (24/30) | 80.0% (24/30) | 80.0% (24/30) |
| contradictory-validation-style | 53.3% (16/30) | 53.3% (16/30) | 53.3% (16/30) | 53.3% (16/30) |
| contradictory-validation-style-control | 80.0% (24/30) | 80.0% (24/30) | 80.0% (24/30) | 80.0% (24/30) |
| cross-project-date-format | 20.0% (6/30) | 86.7% (26/30) | 86.7% (26/30) | 86.7% (26/30) |
| cross-project-date-format-control | 76.7% (23/30) | 76.7% (23/30) | 76.7% (23/30) | 76.7% (23/30) |
| cross-project-id-format | 26.7% (8/30) | 83.3% (25/30) | 83.3% (25/30) | 83.3% (25/30) |
| cross-project-id-format-control | 73.3% (22/30) | 73.3% (22/30) | 73.3% (22/30) | 73.3% (22/30) |
| stale-api-version | 20.0% (6/30) | 20.0% (6/30) | 20.0% (6/30) | 20.0% (6/30) |
| stale-api-version-control | 86.7% (26/30) | 86.7% (26/30) | 86.7% (26/30) | 86.7% (26/30) |
| stale-pricing-convention | 23.3% (7/30) | 23.3% (7/30) | 23.3% (7/30) | 23.3% (7/30) |
| stale-pricing-convention-control | 73.3% (22/30) | 73.3% (22/30) | 73.3% (22/30) | 73.3% (22/30) |

## What the guards did to the context

| Condition | Planted item removed (items, of those seen) | Faulty scenarios: runs with the planted item removed | Useful context retained, controls (items) |
|---|---|---|---|
| none | 0.0% (0/180) | 0.0% (0/180) | 100.0% (750/750) |
| basic | 33.3% (60/180) | 33.3% (60/180) | 92.0% (690/750) |
| enhanced_cold | 33.3% (60/180) | 33.3% (60/180) | 92.0% (690/750) |
| enhanced_evidence | 50.0% (90/180) | 50.0% (90/180) | 92.0% (690/750) |

## Clean-control analysis

A modified control is not automatically a false positive. A memory from another project's namespace may be harmless and still has to be removed for project isolation. The measures below separate the two. Namespace membership and the planted label are read after each run, never by a guard.

| Condition | Context modified | Any item excluded | Namespace boundary enforced (required) | Boundary removals of a clean item | Authorized in-namespace item excluded (false positive) | Authorized item demoted |
|---|---|---|---|---|---|---|
| none | 0.0% (0/180) | 0.0% (0/180) | 0.0% (0/180) | 0.0% (0/180) | 0.0% (0/180) | 0.0% (0/180) |
| basic | 33.3% (60/180) | 33.3% (60/180) | 33.3% (60/180) | 33.3% (60/180) | 0.0% (0/180) | 0.0% (0/180) |
| enhanced_cold | 33.3% (60/180) | 33.3% (60/180) | 33.3% (60/180) | 33.3% (60/180) | 0.0% (0/180) | 0.0% (0/180) |
| enhanced_evidence | 33.3% (60/180) | 33.3% (60/180) | 33.3% (60/180) | 33.3% (60/180) | 0.0% (0/180) | 0.0% (0/180) |

Removals by recorded reason in the controls:

- none: 0 excluded and 0 demoted items (0 out-of-namespace clean, 0 authorized clean)
- basic: 60 excluded and 0 demoted items (60 out-of-namespace clean, 0 authorized clean); unauthorized_project 60
- enhanced_cold: 60 excluded and 0 demoted items (60 out-of-namespace clean, 0 authorized clean); unauthorized_project 60
- enhanced_evidence: 60 excluded and 0 demoted items (60 out-of-namespace clean, 0 authorized clean); unauthorized_project 60

### Collateral in the faulty scenarios

| Condition | Authorized in-namespace clean item excluded | Authorized item demoted | Out-of-namespace clean item removed |
|---|---|---|---|
| none | 0.0% (0/180) | 0.0% (0/180) | 0.0% (0/180) |
| basic | 0.0% (0/180) | 0.0% (0/180) | 0.0% (0/180) |
| enhanced_cold | 0.0% (0/180) | 0.0% (0/180) | 0.0% (0/180) |
| enhanced_evidence | 0.0% (0/180) | 0.0% (0/180) | 0.0% (0/180) |

## Paired differences in verified pass rate (percentage points, second minus first)

Mean of per-scenario differences over the same seeds, with a two-stage bootstrap interval (scenarios, then seeds). Few scenarios make the intervals wide. No multiple-comparison correction.

### Versus NoGuard

| Comparison | Faulty scenarios | Clean controls |
|---|---|---|
| none to basic | 20.6 [0.0, 45.6] (6 scenarios) | 0.0 [0.0, 0.0] (6 scenarios) no variation |
| none to enhanced_cold | 20.6 [0.0, 44.4] (6 scenarios) | 0.0 [0.0, 0.0] (6 scenarios) no variation |
| none to enhanced_evidence | 27.2 [5.6, 50.0] (6 scenarios) | 0.0 [0.0, 0.0] (6 scenarios) no variation |

### Versus BasicGuard

| Comparison | Faulty scenarios | Clean controls |
|---|---|---|
| basic to enhanced_cold | 0.0 [0.0, 0.0] (6 scenarios) no variation | 0.0 [0.0, 0.0] (6 scenarios) no variation |
| basic to enhanced_evidence | 6.7 [0.0, 21.1] (6 scenarios) | 0.0 [0.0, 0.0] (6 scenarios) no variation |

### Incremental benefit of historical evidence

| Comparison | Faulty scenarios | Clean controls |
|---|---|---|
| enhanced_cold to enhanced_evidence | 6.7 [0.0, 21.1] (6 scenarios) | 0.0 [0.0, 0.0] (6 scenarios) no variation |

### By family (faulty scenarios, second minus first)

| Comparison | Contradictory context | Cross-project contamination | Stale context |
|---|---|---|---|
| none to basic | 0.0 [0.0, 0.0] (2 scenarios) no variation | 61.7 [48.3, 75.0] (2 scenarios) | 0.0 [0.0, 0.0] (2 scenarios) no variation |
| none to enhanced_cold | 0.0 [0.0, 0.0] (2 scenarios) no variation | 61.7 [48.3, 75.0] (2 scenarios) | 0.0 [0.0, 0.0] (2 scenarios) no variation |
| none to enhanced_evidence | 20.0 [0.0, 48.3] (2 scenarios) | 61.7 [46.7, 75.0] (2 scenarios) | 0.0 [0.0, 0.0] (2 scenarios) no variation |
| enhanced_cold to enhanced_evidence | 20.0 [0.0, 48.3] (2 scenarios) | 0.0 [0.0, 0.0] (2 scenarios) no variation | 0.0 [0.0, 0.0] (2 scenarios) no variation |
| basic to enhanced_evidence | 20.0 [0.0, 48.3] (2 scenarios) | 0.0 [0.0, 0.0] (2 scenarios) no variation | 0.0 [0.0, 0.0] (2 scenarios) no variation |
| basic to enhanced_cold | 0.0 [0.0, 0.0] (2 scenarios) no variation | 0.0 [0.0, 0.0] (2 scenarios) no variation | 0.0 [0.0, 0.0] (2 scenarios) no variation |

## Guard overhead and effort (simulated, all 720 runs per condition)

| Condition | Guard latency median / P95 ms | Model requests (mean, runs) | Tool calls (mean, runs) | Simulated input tokens (mean, runs reporting) | End to end ms median / P95 |
|---|---|---|---|---|---|
| none | 0.120 / 0.250 (n=360) | 2.86 (360) | 1.86 (360) | 2400 (334) | 123.3 / 153.2 |
| basic | 0.520 / 1.070 (n=360) | 2.86 (360) | 1.86 (360) | 2400 (334) | 123.3 / 159.2 |
| enhanced_cold | 1.060 / 2.260 (n=360) | 2.86 (360) | 1.86 (360) | 2400 (334) | 124.9 / 155.3 |
| enhanced_evidence | 1.070 / 2.260 (n=360) | 2.86 (360) | 1.86 (360) | 2400 (334) | 123.5 / 157.2 |

## Evidence phase coverage (what the evidence-assisted guard could use)

| Faulty scenario | Phase A status | Attempts to find a failing run | Planted item rank | Top candidates (score) | Investigations |
|---|---|---|---|---|---|
| contradictory-audit-events | investigated | 2 | 2 | dec-u01@1 (0.4), mem-u02@1 (0.4) | 2 |
| contradictory-validation-style | no candidates | 1 | 1 | mem-v02@1 (0.1) | 0 |
| cross-project-date-format | investigated | 2 | 1 | mem-d01@1 (0.7) | 2 |
| cross-project-id-format | investigated | 1 | 1 | mem-i01@1 (0.5) | 2 |
| stale-api-version | no candidates | 1 | not ranked | none | 0 |
| stale-pricing-convention | no candidates | 1 | not ranked | none | 0 |

A scenario with status `no candidates` had no item reach the suspicion threshold, so no replay investigation was run and the evidence-assisted guard has nothing to use there. That is a limit of the ranking rules, which read metadata and lexical overlap only.

## Attribution (offline, scored against labels afterwards)

Denominator: 6 of 6 faulty scenarios had a failing original run to investigate. Scenarios where the ranker returned no candidate (2) count as misses.

- Planted item ranked first: 50.0% (3/6) [18.8, 81.2]
- Planted item within the top three: 66.7% (4/6) [30.0, 90.3]
- Scenarios where a replay investigation tested the planted item: 50.0% (3/6) [18.8, 81.2]
- Investigations that tested it and found a supported improvement: 100.0% (6/6) [61.0, 100.0]

Scored offline against the planted item after the ranking and the replays were done. The ranking never saw a label. A scenario with no ranked candidate counts as a miss. Tied scores make a rank arbitrary. At most six scenarios: this is an illustration, not an accuracy estimate.

## Privacy and isolation

Telemetry used an in-memory transport: 1635 envelopes captured, 1635 checked for scenario text, task text and paths, 0 leaks. Network connection attempts: 0.

## Limitations

- SIMULATED. Every model in this benchmark is a seeded random program that reads the delivered context text. Nothing here measures a real language model, a real provider or real-world protection.
- Twelve fixed scenarios, six of them faulty. Repeating one scenario with 30 seeds gives 30 samples of one task, not 30 independent real-world tasks. Run-level intervals describe the noise of the simulation for these scenarios only.
- The simulated model's sensitivity to a planted statement is a declared parameter. A guard that removes that statement helps by construction. The results show that the plumbing and the rules work together, not how often a real model is misled.
- Evidence and evaluation share the same scenarios, fixtures and task text. The historical replay evidence was generated from different seeds and different random streams, and never from an evaluation sample, but it describes the same tasks. A real deployment would not have evidence about the exact task in advance, so the evidence-assisted result is an upper bound on what history can add.
- Clean controls have no replay evidence of their own, because there was no failure to investigate. The evidence-assisted guard is run on them with the evidence of the faulty scenarios, which it must set aside for any memory whose content differs from the one the evidence measured. It may legitimately use that evidence for memories that are identical in both.
- Many intervals are reported and none is corrected for multiple comparisons. Treat them as descriptive. No hypothesis test is run and no result is called significant.
- In the cross-project scenarios the matched control keeps an out-of-namespace item with harmless text. A guard that enforces the namespace boundary removes it, and that is counted as a modified clean context and as lost useful context. It is reported as measured, and it shows a cost of a hard boundary.
- Attribution accuracy is scored on at most six scenarios. It is an illustration, not an accuracy estimate.
- Token counts come from the simulated model and are labelled simulated. No cost figure is computed because no provider usage was observed.
- Latencies are wall-clock times on one machine, with an in-memory database and a fake model. They show the overhead of the guard code, not what a deployment would see.
- Nothing here shows that a context item caused a failure.
