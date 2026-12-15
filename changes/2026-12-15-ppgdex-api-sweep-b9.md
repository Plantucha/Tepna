---
bump: patch
type: fixed
brief: RESIDUE.md
---
PPGDex keeps seven absences visible (API sweep B9). A refused PPI header now reaches the validation with its reason.
An unscored beat no longer counts as zero in an event's SQI mean.

A stampless record writes a null `t`, never elapsed time shown as a clock.
The measurement window names the record's own timing tier, or null with a reason.
An empty seam sidecar keeps its own token in the seam state.
The low-confidence reason no longer says "no beats" when beats exist.
The own-export loader guards its call to the shared clock.
