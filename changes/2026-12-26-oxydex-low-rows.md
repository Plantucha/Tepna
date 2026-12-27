---
bump: patch
type: fixed
nodes: [OxyDex]
---

OxyDex names why a cross-night value is absent, and small faults leave.

- Export: a night can lack its ODI-4, mean SpO₂, T90, NSI, sleep efficiency, mean HR or PB index. It then has a new `absentReasons` key. It gives a reason for each one. A night with all seven values has no such key.
- The cross-night block counts these reasons in `refused.byReason` and `droppedItems.byReason`. An older export gives a reason only for a motion fault.
- An ECG export whose start time or length is a text gives no ECG window. OxyDex joined the two texts, and the window then ended far in the future.
- A sleep stage with no recorded desaturation depth has an empty bar.
- A stored HRV sample count of 0 stays 0 when OxyDex loads its own export again.
- The registry names no better side for HR Asymmetry and for the night drift. Their best value is in the middle.
- The Cheyne-Stokes count states how many of its four indicators OxyDex could read (`csRead`). With none, the count is null. It was 0.
- The export always has the ring clock axis. A refused axis has no rate, and `ppmReason` names the cause.
- An empty value field in the blanking file of the ring gives null. It gave 0.
- For an export of more nights, the one-line summary names the night that it shows. OverDex and the Data Unifier print this line. An absent lowest SpO₂ has no percent sign.
- When each time stamp of a file states the same time zone, the export gives the zone offset. It gave `null`. Two different zones in one file give `null`.
