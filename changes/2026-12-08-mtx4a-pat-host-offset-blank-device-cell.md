---
bump: patch
type: fixed
brief: none
---
Keep a blank `sensor timestamp [ns]` cell out of the `pat-host-offset` anchors. The run now publishes the raw clock step beside the smoothed one, and it exits 2 when it scored no window.
