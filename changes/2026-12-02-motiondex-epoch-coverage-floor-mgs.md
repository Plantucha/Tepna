---
bump: patch
type: fixed
---

MotionDex no longer reads a dropout as stillness (Tern batch 51 C1, batch 62 A3).

`actigraphy` marked an epoch as covered when one sample landed in it. A dropout that left a few samples then scored the epoch as immobile. An epoch under 80 % of its expected samples now gets `count: null`, `moving: null` and the reason `low-coverage`. The summary counts those epochs in `lowCoverageEpochs`.

`totalCounts` kept its initial 0 when no epoch had coverage. It now reads null, with `totalCountsReason: 'no-covered-epoch'`.
