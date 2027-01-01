---
nodes: [OxyDex]
bump: patch
type: fixed
date: 2027-01-01
---

**OxyDex shows an ECG resting floor only when the ECG file has one for that night.** Before, a typed rate or the mean of a short recording could stand there as a floor.

- A night floor in the file stays as it was.
- Without a night floor, the resting rate of the file does not count as one.
- In that case the card shows a dash and the reason.
- An older ECG file does not name the source of its resting rate. Without a night floor, the reason says so.
- The export has one new field: `ecgFusion.hrCrossCheck.ecgFloorReason`. It gives the same reason as the card.
