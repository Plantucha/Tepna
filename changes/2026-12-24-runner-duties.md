---
bump: patch
type: fixed
---

**Each live runner now does the same duties, and a test reads the list of runners from the dispatch.**

- The ring and the Muse publish their write failures, their lost rows and their longest `fsync`. Before, only two runners did, so the monitor could not show a loss on the other two.
- The write health of a device is the sum over all its files. Before, a good packet of one Polar stream erased the loss of another stream from the status.
- The Muse runner waits while an adapter recovery runs, and ends its session when one starts.
- The link error rate now includes the link failures of the Muse. The host records the GATT table of the Muse one time per session.
- The BLE statistics now count the scan and the connect of the ring, each with its own failure class.
