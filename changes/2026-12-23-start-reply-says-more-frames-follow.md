---
bump: patch
type: fixed
---
`PMDNEG.csv` has a new last column, `reply_more`. It holds the byte with which a Polar device says that more frames of its START reply follow. The daemon reads one frame. Before, a factor in a later frame looked the same as a device that states no factor. The log line now names the two cases apart.
