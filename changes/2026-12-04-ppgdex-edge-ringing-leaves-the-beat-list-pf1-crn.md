---
bump: patch
type: fixed
brief: none
---

# PpgDex finds a pulse-less reference run in the raw channel and drops the beats its edge ringing moved

The step at each edge of a pulse-less run on the reference LED rings the band-pass filter. The
ringing reads as a loud beat, so the A2 amplitude floor saw only part of a run and missed a short
run. The ringing also moved the feet of nearby beats by up to 0.87 s, and by 43 ms at a normal
amplitude.

- The node now finds the pulse-less span in the raw reference channel. The test uses the same fraction and
  the same run length as the A2 floor.
- The node computes the ringing that a span injects through the same band-pass, by linearity.
- A beat whose foot search window carries ringing above the A2 floor leaves the beat list. The
  analysis publishes `refSettleBeats`, and `refFlatReason` names the count.
- The export carries `refSettleBeats` only when it is above 0, so a clean export keeps its bytes.

On the 300 s three-LED test record, rMSSD under a 6 s reference run fell from 6.3 ms to 0.6 ms. A
3 s run fell from 6.3 ms to 0.6 ms. The clean record reads 0.1 ms.

The seeded known-answer moved from 41.2 ms to 39.7 ms. Its synthetic window carries a 21.6 s
contact-loss dropout, and the vote certified 6 beats inside it, 2 to 6.5 s apart. Those 6 beats now
leave the list as pulse-less. Every committed fixture moved hash-only.
