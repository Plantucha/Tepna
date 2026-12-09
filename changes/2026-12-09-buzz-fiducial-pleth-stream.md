---
bump: minor
type: added
brief: O2RING-BUZZ-FIDUCIAL-2026-08-19-BRIEF.md
---

- The buzz-fiducial probe can now poll the ring's 125 Hz pleth buffer. Two new modes do it: `--stream pleth` and `--stream both`. The raw 0x05 buffer back-times from a 1 s arrival. It therefore dates the buzz onset to about half a second. The pleth path carries one sample every 8 ms. The probe back-times it at the measured rate. It flags each beat marker in its own column. It then asks whether the spread after the buzz doubles and lifts by more than one count. A stream nobody polled reports null. A window with no unflagged row refuses with its own reason.
