---
bump: patch
type: fixed
brief: none
---

ECGDex no longer compares the sleep stages with accelerometer noise. The motion vote scales each night by its own median and 95th percentile. On a made-up night with no movement it called about a third of the epochs awake. The card then printed `Weak — review staging`.

The vote now needs a 95th percentile of at least 1.2 times the median. Below that the result is empty and the card reads `No movement range`. The export names the cause in `sleepStageConsensusReason`. A night with 1 to 3 moving epochs can also get no vote.

The share of awake votes no longer makes a recording `Ambulatory` by itself. Walking still does. No recording of a person set the limit of 1.2.
