---
bump: patch
type: fixed
---

MotionDex no longer scores a constant-magnitude epoch as still (Tern batch 149 F1, IM-2).

A device on a table reports one value for every row. Its dynamic-g is about zero, so the epoch scored `moving: false` and counted as immobile. Forty minutes off the wrist could flip the quiet gate.

`actigraphy` now reads the longest run of identical rows in each epoch. An epoch at 90 % or more, in a stream whose median epoch is under 50 %, reads `moving: null` with the reason `constant-magnitude`. The epoch leaves the covered set and the immobile fraction. The detector never keys on the value 1 g, and a worn still wrist keeps its sensor noise and stays covered. A stream that is flat in most epochs has no noise to compare against, so it flags nothing.

The node-export carries `constantMagnitudeEpochs` beside `lowCoverageEpochs`. `computeHash` moves, so I regenerated the MotionDex fixtures.
