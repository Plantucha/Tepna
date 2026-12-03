---
bump: patch
type: fixed
---

MotionDex publishes the rows its parser dropped, and a two-axis header refuses (Tern batch 51 C3, C4, C5; batch 62 A4).

`compute` now carries `ingest` per stream: `implausible`, `unmapped`, `unmappedReason`, `short` and `blankX`. The export carries it as `motion.ingest`. A stream that no parser saw reads `null`, never 0. The parser now counts a short row and a blank X cell.

A header that names one or two of X, Y and Z now refuses with the reason `missing-axis`. The tail map used to read the wrong columns under it. This reverses an older test pin on purpose.

An empty stream reads "no row was kept" in place of "no row carried a host stamp". The empty state on the page names the streams it read and the rows dropped. A GYRO-only drop no longer reads "No IMU samples parsed".
