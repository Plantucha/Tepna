---
bump: patch
type: fixed
brief: none
---

Show SDNN and pNN50 in PulseDex and HRVDex with no color and no reference range, because no published limit fits a short record. In PulseDex, SDANN and the SDNN index lose theirs too. In the result CSV of PulseDex, the cells `Normal Range` and `Status` of the rows SDNN, pNN50, SDANN and SDNN index no longer hold a limit or a grade word. Each number stays. The SDNN Z card names the published mean that it uses when the log holds fewer than three records, and it has no color then.
