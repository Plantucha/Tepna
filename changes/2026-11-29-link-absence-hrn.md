---
bump: patch
type: fixed
---

Stop the LINK sidecar from re-stamping an old battery level, and declare the two columns nothing fills.

A battery level arrives over a link. The daemon keeps the last one in STATUS after the link drops, on purpose, because the monitor card and the flat-battery detector both need it. The row writer read it unconditionally, so every row of a disconnected span carried that one reading under a new stamp. The archive holds 155 669 such rows, and a reader cannot tell them from live reads. A disconnected row is now blank, and STATUS keeps the value.

Keep the `connected != 1` skip in `battery_health` and in `battery_history`. Captured bytes are immutable, so every archived night still repeats the level.

`frames_dropped` and `frames_duplicated` have a reader for every row and no producer anywhere: 450 LINK files, 705 328 rows, 0 values. They are not wired, because a BLE notification stream exposes no app-layer loss counter. `loss_audit` already measures per-stream loss against each device's own timestamp axis. They are not retired either, because `link_epoch` and `address` sit after them. The night's README now names the pair and says the blank is the absence of a measurement. One tuple generates that text and documents the pair, so the note cannot drift from the header.
