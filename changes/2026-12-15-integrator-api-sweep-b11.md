---
bump: patch
type: fixed
brief: RESIDUE.md
---
The Integrator keeps two absences visible (API sweep B11).
On the no-overlap path, the apnea null model now writes a null surge rate and a null expected count, with the reason `no-overlap`.
A night with no date no longer joins the clock-offset fit, and it comes back as a refusal with its reason.
