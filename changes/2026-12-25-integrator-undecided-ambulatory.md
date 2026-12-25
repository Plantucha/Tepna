---
bump: patch
type: fixed
nodes: [Integrator]
brief: none
---

The Integrator keeps an undecided ambulatory state as undecided.

ECGDex writes null when it cannot decide if the person walked, for example with no accelerometer. The Integrator read that null as false, so its summary said that the record was not ambulatory. The summary now keeps null, and `ambulatoryReason` carries the reason of the node. A decided true or false does not change.
