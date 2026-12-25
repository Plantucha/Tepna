---
bump: patch
type: fixed
nodes: [OxyDex]
---

The charts of OxyDex draw each value inside the plot, and a value with no cited limit has no colour.

- A night line chart makes its axis longer when a value is outside the usual limits. T90 and mean SpO₂ now have their own charts.
- The spike timeline starts at noon. An event at 19:30 stands on the left, and the axis grows to hold an early or a late event.
- The readiness chart keeps a night with no readiness on its axis, and no line crosses that night.
- These values have no colour, because no source gives a limit for them: T90, ODI-3, NSI, SFI, WASO, RMSSD, motion.
- The same applies to the HR floor and to HR variation.
- In the Smart Summary, only the tile has a colour. The number in it and the border of the card have none.
