---
bump: patch
type: fixed
brief: none
---

- **The trio batch reads the stored ring file of `capture-host`.** The name of that file holds no device id, and the batch wanted one. The id is now optional.
- **One recording stays one anchor.** The batch leaves out a stored file that overlaps a ring CSV in time. It prints the name and the hours.
- **Limit:** a short overlap also leaves the full stored file out.
- **A stored file of another format never enters a night.** The batch names it.
