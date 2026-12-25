---
bump: patch
type: fixed
brief: none
---

`capture-host`: the manifest of the night EDF and of the night XDF has a new count, `no_device_stamp_rows`.
It gives the rows that hold samples but no device time. Before, these rows were part of `absent-row` only, so
a reader could not tell them from damaged rows.
