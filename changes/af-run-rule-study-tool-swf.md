---
bump: patch
type: added
brief: none
---

`tools/af-run-rule-study.mjs` is a new study tool for the AF screen of ECGDex. It compares the shipped screen with
a rule that counts a flagged window only in a run of six or more. It shows the false alarms that the rule removes
beside the true alarms that the rule loses. The screen itself does not change.

The one run of the study gives no answer, by a fault of the tool. The tool takes only a channel with the name of
lead II, and it left out each record with one channel of the name `ECG`. **Do not use this tool again without a
second rule for such a record.** The tool stays as it ran, because the result names its commit.
