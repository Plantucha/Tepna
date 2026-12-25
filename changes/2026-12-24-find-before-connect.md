---
bump: patch
type: fixed
---

**The capture-host looks for a Polar or the Muse with a short scan before it connects, and the scan holds the connect lock.**

- A connect to a sensor that nobody wears held the one connect lock for 30 s. A scan of 6 s now comes first, and no connect follows when the sensor does not answer.
- The presence scan before a clock sync ran with no lock and could break the connect of another sensor. It now holds the lock.
- A scan that cannot answer does not mean "absent", and no scan runs for a sensor that has a link. After 5 empty scans in sequence, one connect goes with no scan before it. The BLE statistics count these as `connect_unseen`.
- A scan that fails now writes one line at info level with its count for that sensor. Before, the journal could not tell an absent sensor from a failed scan.
