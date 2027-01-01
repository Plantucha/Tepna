---
bump: patch
type: fixed
brief: none
---

The signal-quality table of ECGDex no longer shows a rate that the axis block of the same export refuses. This is the case for a drawn device counter with a real second clock. The heart cell and the motion cell now show no rate there, and the reason names the drawn column.

The heart cell also no longer holds a span rate beside a refused rate. The axis block keeps that figure.

The export of a drawn counter now names both shares of the clock check. Before, it held only the first share. That share can be below its limit when the second share finds the counter. No grade and no limit changes.
