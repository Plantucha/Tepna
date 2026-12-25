---
bump: patch
type: fixed
nodes: [PAT]
---

The PAT pages now refuse each 5-minute window that holds a recorded clock seam of one of its streams. Before, only the forehead leg had this step, and it never ran because the foot reader did not pass the seams on. The refused windows leave the drift figures and the three-site solve. The night lag and the match rate keep all beats.

Both pages show the number of recorded seams for each stream, or the reason why it is unknown. A seam file that is absent, unreadable or from a different stream refuses nothing.

The PAT pages now read the seam file of the headband. Before, its stream name made it look like the file of a different device.
