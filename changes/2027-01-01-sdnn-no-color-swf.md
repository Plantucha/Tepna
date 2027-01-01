---
bump: patch
type: fixed
brief: none
---

Show SDNN and pNN50 in PulseDex and HRVDex with no color and no reference range, because no published limit fits a short record. In PulseDex, SDANN and the SDNN index lose theirs too. In the result CSV of PulseDex, the rows SDNN, pNN50, SDANN and SDNN index lose the limit in `Normal Range` and the grade word in `Status`. Each number stays. The SDNN Z card names the published mean that it uses when the log holds fewer than three records, and it has no color then.
