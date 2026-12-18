# benchmarks/results

Generated results of the offline benchmark. Every file here is produced by `pnpm bench:offline` and is never edited by hand. Everything is SIMULATED: the model is a seeded random program, so nothing here is a real-model result.

## offline-v1 (first full run, superseded)

The first complete run of the frozen configuration `offline-v1` (fingerprint `0d2d1b6118ffede611b26cb5abc59918894ce74b404e7bfa501dde019318e372`, code at commit `507a7439445f6abbd5543bc9a15770bd516b87e6`, 1440 of 1440 evaluation executions). It is kept because every execution is preserved.

A reporting defect was found in it after the run. The attribution rates were computed only over faulty scenarios where the suspicion ranker returned at least one candidate. Two stale scenarios returned none, so they were silently left out of the denominator and the headline looked better (3 of 4 ranked first, instead of 3 of 6 with a failing source). The executions, the guard decisions and every other aggregate in this run are not affected. The defect is fixed in a separate commit, the statistics version is raised to `bench-stats@2`, and the experiment is run again as `offline-v1.1`. The per-execution records of the two runs are identical apart from wall-clock time, which a test checks. Read `offline-v1.1` for results. Do not quote the attribution line of `offline-v1`.
