---
bump: patch
type: changed
brief: none
---

Remove `capture-host/ble_visibility.py`, its tests and each link to it.

- The module printed a report of which radio sees which sensor. No code in the repository writes the log that it reads.
- The capture daemon never imported it, so the capture does not change.
