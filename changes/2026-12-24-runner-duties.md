---
bump: patch
type: fixed
---

**Each live runner now does the same duties, and a test reads the list of runners from the dispatch.**

- The ring and the Muse publish their write failures, their lost rows and their longest `fsync`. Before, only two runners did, so the monitor could not show a loss on the other two.
- The write health of a device is the sum over all its files. Before, a good packet of one Polar stream erased the loss of another stream from the status.
- The Muse runner waits while an adapter recovery runs, and ends its session when one starts.
- The link failures of the Muse are in the link error rate, and its GATT table is recorded one time per session.
- The scan and the connect of the ring are counted in the BLE statistics, each with its own failure class.
