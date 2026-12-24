---
bump: patch
type: fixed
brief: none
---
The two readers of the merged ECG record now refuse over a hole with no measured length. `tools/trio-batch.mjs` refuses the ECG leg of the night, and `tools/derive-sigma-window.mjs` writes no ECG file. The reason is `ecg-unmeasured-hole`, from the new `unmeasuredHoleRefusal` of `tools/trio-fold-merge.mjs`. It gives the count of holes and the span that they shift. No parser writes such a hole today.
