---
bump: patch
type: fixed
brief: none
---

The capture-host finds a packet-arrival sidecar that stops for one stream while another stream still
adds rows. The daemon publishes a sidecar count for each stream of a Polar device, and the check reads
each one. The alert names the stream. The daemon now sets the counts for a frame with no device time
too. Before, such frames added sample rows beside a count that did not move, and that reads as a stop.
