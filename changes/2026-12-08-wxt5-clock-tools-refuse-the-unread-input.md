---
bump: patch
type: fixed
brief: none
---

WXT-5 clock and offset tools now refuse an input that they cannot read as a measurement.

- `adev-curve`: the verdict names each export that the tool cannot read. The run is then a SHORTFALL, never a PASS. The exit code follows the status.
- `derive-sigma-window`: an unknown flag, a non-numeric `--sqi-gate` and a run with no leg each exit 2. A leg whose record has no finite clock anchor writes no file.
- `dual-clock-rate`: a device with one usable fragment is UNCHALLENGED and gets no device rate. The roll-up takes a true median and prints the span of its fragments.
- `aperiodic-offset`: a lag surface needs 10 envelope bins for each lag. The result names its bins and lags. A flat window gives no correlation, and a refusal exits 2.
- `closure-tol-hac`: a lag-L standard error needs 4(L+1) blocks. Each HAC row prints how many nights pass that floor. The median SE is a true median.
- `deep-flow-join`: an epoch outside the flow record leaves the denominator. A malformed anchor row stops the run. The anchored and extrapolated split prints on every run.
