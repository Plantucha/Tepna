---
bump: patch
type: fixed
brief: none
---
`tools/trio-batch.mjs` now publishes the ring-clock roll-up on every night that has a ring sidecar (Tern batch 46 T-2). `writeArrival` now reads the `*_RTCLOG.csv` roll-up before its PMD-arrival gates. A ring night with no PMD row thus still writes its `ringClock`. A matched sidecar with no row in the night now gives a refusal with `rowsSeen` and a reason. `null` now means only that no sidecar file matched.

The roll-up publishes `filesRead` beside `filesMatched`, to match `nightqc.rtc_drift_summary`. The fold prints `ring-clock : N night(s) carried an RTC roll-up, M disagreement(s)` on every run. A clean run and a run that examined nothing no longer print the same silence. Eleven `--selftest` legs execute each case on planted files, and the source-scan pin for the old null posture now holds the refusal.
