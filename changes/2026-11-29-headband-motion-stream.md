---
bump: minor
type: added
brief: MUSE-ATHENA-PROTOCOL-2026-11-14-BRIEF.md
---

Write the headband's motion records as their own capture stream.

The decoder read the motion record already. No call site in the capture path called it, so the
records reached the raw frame file and no decoded stream. A reader needed a tokeniser to see motion
at all, and nothing beside the files could say whether a span of motion was absent or merely never
decoded.

The new `<base>_MOTION.txt` carries six channels in wire order, in raw counts, with both clocks on
every row. The sidecar beside it steps on the record index and writes one row for each gap. Its
header line names that basis, because the raw frame stream steps on a different counter of the same
modulus.

No column names an axis. The brief measured the first field triple as an accelerometer on one
record of one capture, and it holds the units and scales of every field open. Nothing can correct a
captured byte later, so the recorder writes counts and puts the gravity reading in the sidecar,
dated. The reading says what the first sample measured at one instant. It is not a verdict on a
recording, and it never gates one.

A session that records frames but no motion record keeps a header-only file and a sidecar that
reads `examined=0`. That pair is how a reader tells "this preset carried no motion" from "nobody
decoded any".
