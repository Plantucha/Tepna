---
bump: patch
type: fixed
brief: none
---

**A trend across nights needs nights in a known order.** When all recordings carry one start time, or one of them has no start time, the list order is only the order of arrival. The cross-night engine still gave the label `improving` or `declining`, and a change between the first and second half. The normal export already refused both. The OxyDex and PpgDex pages, and the export that runs without the shared builder, did not.

Now all eight engines give `insufficient` with a reason, and no change between the halves. Recordings with different start times keep their label.

The trend cells of the ECGDex, PulseDex, PpgDex and OxyDex pages show the reason beside the word.
