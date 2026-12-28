---
bump: patch
type: fixed
nodes: [PAT]
---

The packet-arrival floor of the PAT pages no longer moves with the rate error of a device clock. Before, the floor of each 10-minute window was too low by about 0.25 ms for each ppm of rate error. On made-up arrivals that was 4 ms at 20 ppm and 25 ms at 100 ppm. The error left the corrected lag only when the two devices had the same rate error. The worker now removes the slope of the clock inside each window before it reads the floor, and uses the same slope for the first and the last 5 minutes of a record. A buffered stream with a large rate error also keeps the windows that the smear test refused before.
