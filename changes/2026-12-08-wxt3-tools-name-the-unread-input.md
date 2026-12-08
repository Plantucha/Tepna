---
bump: patch
type: fixed
brief: none
---

WXT-3 fleet tools now name an input that they did not read.

- `cpap-sa2-agreement`: the SA2 `-1` fill becomes `null` before alignment and pairing, so it cannot enter Bland–Altman, ODI-4 or the nadir. The pass counts and prints each night that it drops.
- `ring-rate-cause`: a run that rated no fragment is UNKNOWN, not PASS. An underivable skip count is `null`, not 0 ppm. The night's cause prints with the count it covers. A read error exits 2.
- `ring-offset-census`: `--limit` excludes each night that it did not reach, so the population closes and the verdict does not throw.
- `wearable-sync`: the tool counts and skips each motion stamp that `DexClock` refuses. It no longer rolls one onto a wrong second. The run prints the count for each device.
- `wrist-stage-agreement`: the population counts nights, not hypotheses. H3 NOT_MET is FAIL and exits 1. Each non-PASS status names its reason.
- `flag-exit-scan`: the argv alias set runs to a fixpoint, so a flag read through a second alias counts. The baseline grows from 41 to 63 tools for this reason. A PASS over 0 judged tools is UNKNOWN and exits 2. An unreadable spawn-scan file voids the lower bound, and the verdict names that file.
- `gemini-review`: the run path now calls the cross-provider key guard. A reply with no finish reason is UNKNOWN, not PASS, and exits 2. The run names each prompt module that the export does not carry.
