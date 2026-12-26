---
bump: patch
type: fixed
nodes: [OxyDex]
---

OxyDex names why a cross-night value is absent, and four small faults leave.

- Export: a night with an absent ODI-4, mean SpO₂, T90, NSI, sleep efficiency, mean HR or PB index has a new `absentReasons` key. It gives a reason for each one. A night with all seven values has no such key.
- The cross-night block counts these reasons in `refused.byReason` and `droppedItems.byReason`. An older export gives a reason only for a motion fault.
- An ECG export whose start time or length is a text gives no ECG window. OxyDex joined the two texts, and the window then ended far in the future.
- A sleep stage with no recorded desaturation depth has an empty bar.
- A stored HRV sample count of 0 stays 0 when OxyDex loads its own export again.
- The registry names no better side for HR Asymmetry and for the night drift, because the best value is in the middle.
