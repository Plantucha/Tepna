---
bump: patch
type: fixed
brief: none
---
The CPAP clock measurement sees a step. A step is a change of more than 10 s in the offset between the device clock and the host clock. The next reading must hold it. The reading does not say which clock moved, and the text does not say it.

- A live stream gets the offset from the readings after the last step. With fewer than two such readings it gets no offset.
- The companion file of a night with a step has no offset, and it gives the reason `clock-seam`. Before this change it gave the median of the two sides.
- One reading that jumps and comes back does not count. The companion file states the number of such readings in `anchorsLeftOut`.
- The newest reading is the last row of the file. Before this change, a host clock that went back could hold an old offset for hours.

The box writes each companion file again one time after the update.
