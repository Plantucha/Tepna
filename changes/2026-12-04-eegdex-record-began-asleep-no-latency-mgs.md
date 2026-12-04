---
bump: patch
type: fixed
---

EEGDex publishes no sleep latency and no REM latency over a record that begins asleep (EG-8, residue row `2026-12-04-eegdex-rem-latency-zero-over-an-unobserved-onset`).

When the first scored epoch was already a sleep epoch, no epoch witnessed the onset. The sleep latency read 0.0, and the REM latency measured from the same unseen instant. Both now read null with the reason `record-began-asleep`. A record with no REM epoch still names `no-rem-epoch`.

A witnessed onset keeps its latencies. REM at an onset behind a scored wake epoch keeps its measured zero. `onsetEpoch` stays published.

`computeHash` moves for the EEGDex bundle, so I regenerated its fixtures.
