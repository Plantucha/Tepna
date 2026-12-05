---
bump: minor
type: fixed
brief: none
---

CPAPDex: an event of a session with no parsed start leaves the export with `tMs: null` and a `tMsReason`, in place of a 1970 stamp (CEX-1). Each session row of the export carries `nEventsUnplaced`, the count of its events that took no stamp.
