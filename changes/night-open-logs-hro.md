---
bump: patch
type: fixed
brief: none
---

`capture-host`: a finished night no longer stays open in the Nights list until the next midnight. The daemon opens
its link log after midnight, and the stamp of the log gives it to the night before. The log grows all day, so the
night never became quiet and got no row. The logs of the box and the clock logs of a device now count by name
alone, as the host clock log did. No figure of a night changes.
