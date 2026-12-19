---
bump: patch
type: added
brief: none
---

The capture daemon records the raw-to-physical factor that a Polar device states in its START reply. `PMDNEG.csv` gains the columns `device_factor` and `start_params`, and the log names the stated factor. The decoder applies the same scale as before.
