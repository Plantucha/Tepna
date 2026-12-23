---
bump: patch
type: changed
---
The heap probe of capture-host stops itself at the third capture stall. A capture stall is a session that the stall watchdog ends because its streams went silent. Only stalls after the start of the trace count. The probe takes no last snapshot. It keeps the rows that it has and names the reason and the count per device in `stopped`. The series reader passes `stopped` on.
