---
bump: patch
type: fixed
brief: none
---

Three ECG tools now count what they did not measure (Tern batch 26 V5, rows F4, F5, F6). `ecg-physionet-differential` reads UNKNOWN, not PASS, when a met band has no manifest to size the corpus. `ecg-rate-transfer` reads NOT_RUN when it found records and measured none, where it read UNKNOWN with population 0, 6, 6. `ecg-template-xcorr-residual` makes the control a term of its criterion and counts the failed terms. A hand plant of each fix turns a named assertion red. No bundle or export changes.
