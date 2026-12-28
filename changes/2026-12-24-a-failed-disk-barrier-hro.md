---
bump: patch
type: fixed
brief: none
---

**capture-host: each file gets its disk barrier, and the last rows of a file get one too**

- The RR file of a strap had no barrier at all. It shared one flag with the HR file. Its failures are now in the count of the strap.
- A flush during a running barrier starts one more barrier after it. The last rows of a file at `close` had none.
- The gap file of the ring SpO2 now holds the gap between two links. A torn last row still gives no gap.
