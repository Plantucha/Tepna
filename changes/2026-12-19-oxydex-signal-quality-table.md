---
bump: minor
type: added
brief: SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md
---

OxyDex shows the shared signal-quality table above the results of each night. The table has one column each for SpO₂, pulse rate and motion.

The coverage cell gives the share of the recording that holds a value. The flatline cell counts a constant SpO₂ stretch only when the pulse is constant too.

The drift cell gives the rate of the ring clock against the host clock. It reads the ring clock log of the capture box. It needs 22 reads after the last clock set, and it gives its reason when it refuses.

A rich export carries the same facts in `signalQuality` on each night. The normal export does not change.
