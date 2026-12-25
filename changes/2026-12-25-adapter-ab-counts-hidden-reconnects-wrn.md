---
bump: patch
type: fixed
brief: none
---
`adapter_ab` counts the reconnects of a night from the counter of the daemon (`link_epoch`). Before, it
counted the changes of `connected` between two rows. The link file had no row while a radio recovered, so a
night with recoveries could read as 0 reconnects an hour.

A step down of the counter is a restart of the daemon and is not a reconnect. A file with no counter for a
device keeps the earlier count, and the report says so below the table.
