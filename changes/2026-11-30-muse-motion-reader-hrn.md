---
bump: minor
type: added
brief: MUSE-ATHENA-PROTOCOL-2026-11-14-BRIEF.md
---

Read the headband's motion stream in MotionDex.

#6194 began writing `<base>_MOTION.txt` and its gap sidecar. Nothing on this side read either file,
so the decoded six-channel stream reached no consumer. `parseMuseMotion` now reads both.

The channels come back as an ARRAY in the file's own order, under the file's own labels. Brief §4
holds the units and scales open, so this reader names no axis. The 16 384 counts per g of §2.6 rides
beside the rows as a citation, and it scales nothing.

Absence stays absence. An empty column reads `null`, because 0 is a legal accelerometer reading. A
short row keeps its place and loses only the fields the decoder did not produce. A record-index step
reads a gap whose size is `null` when the sidecar did not count the absent records.

The sidecar's own `rule=` decides whether this reader trusts the columns. A `stuck`-rule file writes
run lengths into the same column names, so it refuses by name instead of reporting plausible wrong
numbers.
