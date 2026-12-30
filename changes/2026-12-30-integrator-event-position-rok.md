---
bump: patch
type: fixed
brief: none
---

The Integrator gives each breathing event the body position of the 5-minute part that holds it. Before, an event in the second half of a part got the position of the next part. An event with no measured position there has no position, and the export states the reason in `meta.positionReason`. The word `other` also has its reason there: the file names no mount, or it has the old axis rule. The counts on the back and in other positions now agree with the rates.
