---
bump: minor
type: fixed
brief: none
---
PulseDex keeps the HRV of a record that holds a short run of flagged beats. The beats of such a run leave the whole-record HRV, and the page states their share beside each value that did not read them. Above a share of 3 % the record still refuses as `ectopic-run`. Before, one run of 11 beats refused the HRV of a whole night.
