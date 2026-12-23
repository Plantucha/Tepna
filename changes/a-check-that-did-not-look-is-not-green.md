---
bump: patch
type: fixed
---
Three capture-host checks no longer read an absent result as a good one. The run verdict of `check.sh` follows the table of the verdict contract. A child with SHORTFALL makes the run SHORTFALL, and a child with UNDERPOWERED makes it UNKNOWN. Both read PASS before. A Bluetooth scan that fails with an empty message counts as a failed scan, not as a scan that saw 0 devices. The jitter floor needs 99 measured gaps, not 100 frames, so a few large batches no longer give a floor of 0 ms.
