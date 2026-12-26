---
bump: minor
type: fixed
nodes: [PulseDex]
brief: none
---

PulseDex keeps exercise out of a trend at rest, and a small band power keeps its figures.

- **Exercise:** a recording of the type exercise now has its own class in the cross-night trend. Before, a short one joined the readings at rest. The page counts what it left out. The type is the automatic one or the one that you set. The automatic rule takes a mean heart rate of 100 or more as exercise, so set the type to spot for a reading at rest that it takes wrongly.
- **No length:** a recording with no stated length has the class `unknown`. Before, it counted as spot, and it could push measured nights out of the trend. It now takes the trend only when no recording has a stated length.
- **Export:** `rowSelection` has two new counts, `exerciseRows` and `unknownRows`. The census has two new reasons, `exercise-recording` and `no-record-length`.
- **Band power:** a band below 100 ms² keeps three significant figures. Before, a band from 1 ms² was a whole number, so a true 1.445 ms² printed as 1. The HF and LF shares and the RSA value read the band and move with it.
