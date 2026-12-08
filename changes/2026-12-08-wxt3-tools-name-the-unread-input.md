---
bump: patch
type: fixed
brief: none
---

WXT-3 fleet tools now name an input that they did not read.

- `cpap-sa2-agreement`: the SA2 `-1` fill becomes `null` before alignment and pairing, so it cannot enter Bland–Altman, ODI-4 or the nadir. The pass counts and prints each night that it drops.
- `ring-rate-cause`: a run that rated no fragment is UNKNOWN, not PASS. An underivable skip count is `null`, not 0 ppm. The night's cause prints with the count it covers. A read error exits 2.
- `ring-offset-census`: `--limit` excludes each night that it did not reach, so the population closes and the verdict does not throw.
