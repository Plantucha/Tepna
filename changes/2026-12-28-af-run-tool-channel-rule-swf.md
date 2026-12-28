---
bump: patch
type: fixed
brief: none
---

`tools/af-run-rule-study.mjs` now has the second channel rule of the first false-alarm study. With no lead II, it takes the first channel with ECG in its name. The new mode `--headers` shows how many records the tool can read, and it opens no signal. A run stops before the first signal when more than 1 % of the records have no usable header. The result now shows half A by channel rule too. The rule under test, its length and the gates do not change.

The second study ran one time with the repaired tool, and its status is `FAIL`. The run rule of 6 windows did not remove enough false alarms, so the AF screen of ECGDex stays as it is.
