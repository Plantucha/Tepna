---
bump: patch
type: fixed
---

The export of a night now names each ECG or PPG fragment that the merge left out because it has no valid start time. `recording.timing.noStartLeftOut` gives the reason, the number of samples, and the rate and length of each fragment. Before, only a warning on the console gave the number. A night whose fragments all have a start gets no new field.
