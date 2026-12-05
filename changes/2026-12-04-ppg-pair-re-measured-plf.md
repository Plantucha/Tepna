---
bump: patch
type: changed
brief: none
---

Two PPG preprints carry a block that states their bound numbers as the committed producer measures them on 2026-12-04. The producer and the DSPs that it loads changed after the earlier records, so `tools/ppi-jitter-vs-ecg.mjs` ran again at commit `90d50bf68`. Two new records hold the result. The earlier records and the markers that read them stay as they are. No conclusion of either paper moves.

- `papers/ppg-ecg-hrv-validation.html`: 30 nights of one subject, 1961 epochs. Eleven bound digits moved, for example the per-epoch rMSSD bias from 4.20 % to 4.08 %.
- `papers/ppg-quality-gate-pooling.html` §3.8: 19 nights of one subject, 1335 epochs. Eight bound digits moved, for example the pooled SQI AUC from 0.804 to 0.802.
