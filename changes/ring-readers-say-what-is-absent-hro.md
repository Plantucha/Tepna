---
bump: patch
type: fixed
brief: none
---

`capture-host`: three readers of the ring now say what is absent.

- A ring with 128 to 255 stored sessions gives its list. The frame limit removed a list of that length.
- The trailer of a stored session gives no SpO₂ and no heart rate for the bytes 0 and 255. The consistency check of `parse_dat.py` then says that it did not compare the mean.
- The daemon counts each wave reply that holds fewer samples than it declares, and the log names the loss.
