---
bump: minor
type: fixed
---

PpgDex: the page and the fold no longer grade an absent value or a held session. An absent pNN50 and an absent perfusion index print a dash with no colour. The "HRV recovering / steady / declining" chip leaves an epoch with no rMSSD out of its median, and a record whose rMSSD is refused, held or low-confidence shows no chip. The hero cell "Pulse HR" prints the rate of the record, not the entered resting rate. In the export, `personalization.restingHR` and `personalization.vo2maxEst` are null when the record may not stand in for a resting rate; `restingHRReason` and `vo2maxEstReason` name the cause, and `restingHRBasis` names the basis of a value. In the trend block, a low-confidence session does not enter the mean, the trend or the z of rMSSD, SDNN and ln rMSSD; `lowConfidenceHeld` counts such sessions per metric. The trend card prints a dash for an absent mean or CV.
