---
bump: patch
type: fixed
brief: none
---

Each CPAP spool ledger row now names the real AS11 serial, or `null` when no source names it. Before, every row read `"AS11-01"`. Each pull also writes a host-authored run id as its session, in place of an empty string. The daemon reads the serial on each pull, so a serial that a later harvest writes reaches the next pull. A caller of `spool_pull_cycle` that passes no identity writes `null` for both fields.
