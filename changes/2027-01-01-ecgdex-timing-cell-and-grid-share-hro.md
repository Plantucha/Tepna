---
bump: patch
type: fixed
brief: none
---

The timing cell of the ECGDex signal-quality table no longer shows a second rate beside a refused rate. Before, the value was empty, but the export still held a span rate in the same cell. The axis block keeps that figure.

The export of a recording with a drawn device counter now names both shares of the clock check. Before, it held only the first share. That share can be below its limit when the second share finds the counter. No grade and no limit changes.
