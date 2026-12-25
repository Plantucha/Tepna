---
bump: patch
type: fixed
brief: none
---
ECGDex: the resting heart rate of a recording is its own, and only an entry reads as entered.

- The second recording showed the resting rate and the VO₂max of the first one. The order is now: the entry, this recording, a rate from an earlier recording.
- A rate from an earlier recording says so on the page.
- A VO₂max estimate of the app no longer shows as "Your entered ground truth". The same is true in the export.
- `restingHREntered` and `vo2maxGroundTruthEntered` hold a manual entry only.
- A record gives a resting rate only with 5 minutes or more, no low-confidence flag, and 40 to 100 bpm. In each other case the VO₂max has no grade, and a short record says "session mean".
- A record of a walk gives no resting rate.
- A held long record says "HR floor plus 8, not a resting rate" with the reason. Its VO₂max has no grade.
- A held record hands on no resting rate and no VO₂max to the other apps.
- The export has two new fields: `restingHRBasis` and `restingHRHoldReason`.
