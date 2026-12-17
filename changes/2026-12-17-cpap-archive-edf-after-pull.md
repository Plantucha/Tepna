---
bump: minor
type: added
brief: CPAP-AS11-BLE-WIRE-NOW-2026-09-07-BRIEF.md
---

Write the CPAP archive EDF files after each pull, so a night without a card needs no command.

The daemon writes the last 7 days into `<spool root>/edf`. A later pull can bring a signal that failed
before. The run then renames its earlier file to `*.superseded`, so CPAPDex counts each hour one time. Set
`cpap.spool_pull.archive_edf: false` to turn the step off.
