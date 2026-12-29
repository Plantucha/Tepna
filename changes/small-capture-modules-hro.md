---
bump: patch
type: fixed
brief: none
---

This change repairs three faults in the ring tools of `capture-host`.

- **O2Ring pull:** the CSV file uses the recording interval that the trailer implies, as `parse_dat.py` does.
- **`ring_config.py --get`:** a reply that is too short now shows its bytes and exits 1.
- **`ppg_grid_check.py`:** a grid that claims too little time now reads `short-grid` and exits 1. Before, it read `ok`.
