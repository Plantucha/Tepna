---
bump: minor
type: added
nodes: [ECGDex]
---

ECGDex has a second PVC caller, Klopytat. It reads each beat with small networks.

It runs in a worker after the page is ready, and its card shows the progress. The counts of the Ectopy card stay as they were.

The caller is experimental. No blind test ran, and a later form of it made many false calls on new people.

The export has a new block `klopytat` with its state. A record that the caller refuses gives no count and a reason.
