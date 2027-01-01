---
nodes: [ECGDex]
bump: patch
type: fixed
date: 2027-01-01
---

**Each ECGDex recording now uses its own resting heart rate.** Before, a second recording could show the rate and the VO₂max of the first one.

- The order is: your entry, this recording, an earlier recording. Only an entry reads as entered.
- A record gives a resting rate only with 5 minutes or more and a rate from 40 to 100 bpm. A low-confidence record or a walk gives none.
- In those cases the page says what the number is. The shared profile does not receive it, and the export names its source.
- The export has two new fields: `restingHRBasis` and `restingHRHoldReason`.
- A recorded clock break from before the first sample counts as unplaced. Before, it went on the first beat.
- An epoch with no gravity vector has no posture and counts no change of position.
