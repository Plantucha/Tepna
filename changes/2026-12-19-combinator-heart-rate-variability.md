---
bump: minor
type: added
brief: COMBINATOR-2026-11-14-BRIEF.md
---

`tools/combinator.mjs` gives heart-rate variability from the ECG, the Verity and the ring. The two pulse sources share an error, so the tool prints limits of each error and no standard deviation. It also prints the ratio of each pulse source to the ECG. For each pair it prints a robust spread and the share of windows that differ by more than 0.3. A date that is not 8 digits now stops the run.
