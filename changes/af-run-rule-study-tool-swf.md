---
bump: patch
type: added
brief: none
---

`tools/af-run-rule-study.mjs` is a new study tool for the AF screen of ECGDex. It compares the shipped screen with
a rule that counts a flagged window only in a run of six or more. It shows the false alarms that the rule removes
beside the true alarms that the rule loses. The screen itself does not change.
