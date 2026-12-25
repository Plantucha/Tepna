---
bump: patch
type: fixed
brief: none
---

A poll of the CPAP machine that gives no therapy state now counts as "not observed". Before, the box published "no therapy" for it. The therapy minutes of a night then lost these minutes, and the journal could show an end or a second start in one therapy.

The session journal has a new last column, `fg_raw`. It holds the state word that the machine sent, so a word that the box does not know is visible.

A failed connection, or a poll that the box skips during the live recording, now ends a run of standby polls. Before, two standby polls on the two sides of a two-hour recording read as two hours of standby.

A machine that answers and then gives no state now has its own fault kind, `read-refused`. The monitor says so, the box counts these polls, and the watchdog never restarts Bluetooth for them.
