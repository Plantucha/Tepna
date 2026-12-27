---
bump: minor
type: added
nodes: [ECGDex]
---

ECGDex has a second PVC caller, Klopytat. It reads each beat with small networks.

It runs in a worker after the page is ready, and its card shows the progress. The counts of the Ectopy card stay as they were.

The caller is experimental. No blind test ran. It failed a second line, about PVCs inside noise that it does not refuse. Later work did not pass its own limits.

The nets are Klopytat v0.1.0, under CC BY 4.0.

The export has a new block `klopytat` with its state. A record that the caller refuses gives no count and a reason.
