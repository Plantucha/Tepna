---
bump: patch
type: fixed
brief: none
---

This change repairs four small faults in the reports of the capture box. None of them lost a recorded byte.

- **Stall report:** a step of the box clock ahead no longer makes a night that just ended look stalled.
- **Loss verdict:** the poller judges a night again when its verdict has a time stamp later than the clock.
- **Memory peak:** the line on which a peak reset fails keeps its correct peak. The next line has the reason.
- **Link file:** after a radio failover, the first connect and disconnect rows go to the new file.
