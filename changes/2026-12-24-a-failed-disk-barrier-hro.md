---
bump: patch
type: fixed
brief: none
---

**capture-host: the writers count a disk barrier that failed, and each file gets its barrier**

- A write can succeed into memory while the disk refuses it later. The system reports that one time, and the writer lost the report. It now counts it and writes one log line for each file.
- The count `fsync_failures` is in the device status, in the metrics and on the monitor page. For a strap it covers all files of the strap.
- A failed barrier gives no time.
- The RR file of a strap had no barrier at all. It shared one flag with the HR file.
- A flush during a running barrier starts one more barrier after it. The last rows of a file at `close` had none.
- The gap file of the ring SpO2 now holds the gap between two links. A torn last row still gives no gap.
- The texts on the slowest barrier are correct: it runs off the event loop.
