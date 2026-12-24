---
bump: minor
type: fixed
---

PpgDex: the page and the fold no longer grade an absent value or a held session.

An absent pNN50 and an absent perfusion index print a dash with no colour. The HRV chip ("recovering", "steady", "declining") leaves an epoch with no rMSSD out of its median. A record with a refused, held or low-confidence rMSSD shows no chip. The hero cell "Pulse HR" prints the rate of the record, not the entered resting rate.

In the export, `personalization.restingHR` and `personalization.vo2maxEst` are null when the record cannot stand in for a resting rate. `restingHRReason` and `vo2maxEstReason` name the cause. `restingHRBasis` names the basis of a value.

In the trend block, a low-confidence session does not enter the mean, the trend or the z of rMSSD, SDNN and ln rMSSD. `lowConfidenceHeld` counts such sessions for each metric. The trend card prints a dash for an absent mean or CV.
