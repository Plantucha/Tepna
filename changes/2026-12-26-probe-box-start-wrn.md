---
bump: patch
type: fixed
nodes: []
brief: CAPTURE-DEVICE-CONTRACT-2026-12-24-BRIEF.md
---

**The radio probes refuse a status file from before the last start of the box.**

`probe_find_time.py` and `probe_two_radios.py` take the radio numbers from the status file of the daemon. A start of the box can change these numbers. The only limit was an age of 45 min, so a new start left an old file in use. The probes now also compare the age of the file with the time since the start.
