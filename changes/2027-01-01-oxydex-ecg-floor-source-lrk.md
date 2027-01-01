---
nodes: [OxyDex]
bump: patch
type: fixed
date: 2027-01-01
---

**OxyDex shows an ECG resting floor only when the ECG file has one for that night.** Before, a typed rate or the mean of a short strip could stand there as a floor.

- A night floor in the file stays as it was.
- Without a night floor, the resting rate counts only when the file names its own recording as the source.
- In each other case the card shows a dash and the reason.
- An older ECG file does not name the source of its resting rate. It gives a floor only when it holds a night floor.
- The export has one new field: `ecgFusion.hrCrossCheck.ecgFloorReason`. It gives the same reason as the card.
