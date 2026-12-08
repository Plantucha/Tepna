---
bump: patch
type: fixed
brief: none
---

WXT-3 fleet tools now name an input that they did not read.

- `cpap-sa2-agreement`: the SA2 `-1` fill becomes `null` before alignment and pairing, so it cannot enter Bland–Altman, ODI-4 or the nadir. The pass counts and prints each night that it drops.
