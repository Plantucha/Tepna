---
bump: patch
type: fixed
brief: none
---

`tools/cpap-oxy-couple.mjs` moves the CPAP stamps by the measured shift of the night. A night with no measured shift is not in the score. Before, the tool compared the clock of the device with the clock of the ring, and a wrong device clock hides a real coupling. Each night that it does not score has a count and a reason.

The tool now scores a CPAP event one time. Before, a night with two ring files counted each event again for each file. On every night it excludes an event in a hole of the ring recording or after its end. Before, a hole counted as observed, and a night with no desaturation excluded nothing.

An apnea with no kind has the class "unclassified". Before, it was obstructive. An apnea with no duration has its own row. Before, it was in the row for less than 15 s. A ring file with time-only stamps takes its date from its name.

The published result of this tool is older than these corrections. No run on aligned stamps exists.
