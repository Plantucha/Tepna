---
bump: patch
type: fixed
brief: PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md
---

Four oracles now state the part that did not match, and a verdict no longer passes on the matched part alone.

- `tools/oracle-ppg-device-beats.mjs` judges the share of ring markers that got a foot, with the band of 97 % and 90 %.
- `tools/oracle-ecg-firmware-rr.mjs` counts the nights that gave a value against its floor of 10. The verdict also holds the beat count band, the covered share and the names of the low nights.
- `tools/oracle-beat-statistics.mjs` needs three records for each figure, so a run with no sample entropy does not pass.
- `tools/oracle-ecg-model.mjs` prints the largest beat offset and fails above 25 ms.
