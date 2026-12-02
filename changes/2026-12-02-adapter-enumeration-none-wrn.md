---
bump: patch
type: fixed
brief: none
---
capture-host: a failed radio listing is None, not an empty list. A radio with no MAC stays in the adapter report.
An unenumerated watchdog poll writes a marker row, and the verdict counts these polls apart.
The failover and the migration use one reservation matcher, by MAC or hci name.
