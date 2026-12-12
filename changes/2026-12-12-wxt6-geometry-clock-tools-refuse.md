---
bump: patch
type: fixed
brief: none
---

Seven analysis tools now report what they could not measure.

- geometry-probe lists each probe that refused.
- geometry-scan runs the PPG stages without an ECG. It prints NOT RUN for a stage that could not run.
- geometry-passthrough emits a verdict. It judges the clean lag against its band.
- hostaxis-estimator-bakeoff does not rank a window that has no interior.
- edge-settle exits 1 on FAIL.
- known-clock-recovery counts the sidecars that it cannot read.
- h10-confidence-join-census keys its confidence map on the host axis. It counts the nights that it did not measure.
