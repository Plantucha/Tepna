---
bump: patch
type: fixed
brief: RESIDUE.md
---

WXT-20: eight tools refuse or annotate an input that they did not measure (Shrike 1086, 1054, 1053, 1090).

- `tools/o2ring-dat-timefit.mjs` exits 1 on the human path when the fit refuses, and it prints the refusal. It marks a lag at the ±maxLag boundary as no fit. Before, the path printed both boundary lags and exited 0.
- `tools/o2ring-frame-cadence.mjs` exits 2 when it cannot decide whether the stream is independent.
- `tools/o2ring-finger-validate-batch.mjs` skips a session with no foot list and counts it. Before, the tool wrote an absent list as 0 feet.
- `tools/known-clock-recovery.mjs` counts the sidecar rows that it cannot parse. A blank device stamp no longer reads as 0. It refuses a bad `--min-packets` and a blind prepare with no stream. It also refuses a blind score with no answered stream. The error figures carry the anchor count and the device span.
- `tools/h10-confidence-join-census.mjs` refuses when the ECG DSP has no `hrConfidence`. It counts the sessions with no host axis. A run narrowed by `--night` or `--limit` publishes the nights that it read.
- `tools/geometry-passthrough.mjs` judges the clean case on the bin probe too. An absent `relSec` axis is null, never the `index / fs` grid.
- `tools/geometry-scan.mjs` runs no axis stage when `relSec` is absent. A stage with one refused probe prints PARTIAL and keeps the run off PASS. A FAIL exits 1.
- `tools/tch-estimator-bakeoff.mjs` prints `⊘neg` for a negative GCOV σ² and keeps the signed value. The quiet-corner MAE leaves out that corner and counts it. An MAE with a corner left out does not qualify as a winner.
