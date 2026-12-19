---
bump: minor
type: fixed
brief: COMBINATOR-2026-11-14-BRIEF.md
---

ECGDex takes a long and short interval pair out of the heart-rate variability. Noise can put one R peak about 100 ms early or late, and the pair then passed the 20 % rule. An early beat with a full pause makes the same pair, and it leaves too. The quality block of the export counts these intervals as `longShortPairBeatsCorrected`.
