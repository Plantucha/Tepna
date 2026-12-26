---
bump: patch
type: fixed
---

fix(tools): a hole of unknown length in the ECG takes out only the samples that it moves

One such hole refused the ECG of the whole night in the trio fold and in the sigma-window tool. Now the part of the
recording ends at the hole, and the next part starts at its own stamp. The time between them is a gap of known length.

The export names each stretch that was left out, under `recording.timing.unmeasuredLeftOut`, with the reason
`ecg-unmeasured-hole`. The hours that stay must still meet the overlap floor. A night with no sample left still refuses.
No parser writes such a hole today.
