---
bump: patch
type: fixed
brief: none
---

capture-host: `POST /api/settings` now checks a request on a copy of the configuration and writes the
copy to the file. The live objects get the new values in place only after a good write. Before, a
request that was refused at a later key, or whose write failed, left its first keys in memory and not
in the file: the same request sent again answered `changed: []` and wrote nothing, and a later request
wrote the refused key with no name in its answer. A refused request also kept `pmd_supported_seen` and
`pmd_options_seen` in the live device entry.

The ten `watchdog.*`, `link.rssi_*` and `time.*` keys now say `needs_restart: true`. Each task reads
its key one time before its loop, so the page must offer the restart button for them.
