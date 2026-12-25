---
bump: patch
type: fixed
brief: none
---

`capture_status.py` now asks the daemon directly. It asked the web server, which wants a password after `expose-monitor.sh`, so the command gave no status.

`ppg_grid_check.py` now stops with exit 2 when its path is not a folder. It gave exit 0, the code of a clean corpus.
