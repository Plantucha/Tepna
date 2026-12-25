---
bump: patch
type: fixed
brief: none
---

`capture_status.py` now asks the daemon directly. It asked the web server, which wants a password after `expose-monitor.sh`, so the command gave no status.

`ppg_grid_check.py` now stops with exit 2 when its path is not a folder. It gave exit 0, the code of a clean corpus.

The battery page now names the time that a change covers. It said "/ 24 h" also for a change over some unworn days.

`unwedge.sh` now stops with exit 2 before its first step when a probe file is absent. It stopped the recording first. It also cycles each Bluetooth radio of the box, not two fixed ones.

`night_bids.py` now gives a second device of one model its own label. Two devices of one model shared one recording label.
