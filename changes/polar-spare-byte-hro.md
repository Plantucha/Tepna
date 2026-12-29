---
bump: patch
type: fixed
brief: none
---

`capture-host`: a Polar frame that ends inside a block header is now dropped. Before, one spare byte after
the last block read as a whole frame, so the samples took the time of a block that did not arrive.

The frame probe takes its shipped limit when `max_frames` in the config is infinite. Before, that value
stopped the start of the probe settings with an error.
