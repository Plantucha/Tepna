---
bump: patch
type: fixed
---

MotionDex publishes the rows its parser dropped, and a two-axis header refuses (Tern batch 51 C3, C4, C5; batch 62 A4).

`compute` now carries `ingest` per stream (`implausible`, `unmapped`, `unmappedReason`, `short`, `blankX`), and the export carries it in `motion.ingest`. A stream no parser saw reads `null`, never 0. A short row and a blank X cell are now counted. A header that names one or two of X, Y and Z now refuses with the reason `missing-axis`, where the tail map used to read the wrong columns under it. This reverses an older test pin on purpose. An empty stream reads "no row was kept" in place of "no row carried a host stamp". The empty state on the page names the streams it read and the rows dropped, so a GYRO-only drop no longer reads "No IMU samples parsed".
