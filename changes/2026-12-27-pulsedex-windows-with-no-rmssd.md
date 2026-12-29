---
bump: patch
type: fixed
brief: none
---

On a long record, PulseDex reads the night medians from the windows that hold an rMSSD. A window where a premature beat stands beside every difference has no rMSSD. Before, the median counted that window as 0. When over half of the windows were like that, the coherence fell to 0 and ln(rMSSD) had no value.

The medians of rMSSD, SDNN and pNN50 now read the same windows. When some windows have no rMSSD, the page and the export note state how many windows the medians read.
