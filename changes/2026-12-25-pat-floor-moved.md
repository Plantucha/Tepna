---
bump: patch
type: fixed
nodes: [PAT]
---

The PAT pages now refuse a packet-arrival floor window in which the floor moves, with the reason `floor-moved`. A host-clock step of less than 30 seconds does that: it bent about 14 minutes of the corrected axis. The beats between the last good window and the next one leave the corrected figures. The limit is 15 ms, or five times the noise of the stream when that is more. A step below the limit stays in.

A new card on both pages gives the number of refused windows and the limit of each device. The line for the recorded clock seams now names the step limit of each seam file, because a count of 0 says nothing about a smaller step.
