---
bump: patch
type: fixed
nodes: []
---

This change repairs five small faults of the CPAP state.

- When BlueZ does not have a radio, that radio no longer counts as one that found no CPAP. The log names it `no-radio`.
- An error from a device that already answered, or an absent D-Bus socket, no longer counts as an absent CPAP.
- After a Bluetooth restart, one early failed poll no longer gives `not-returned`. That answer now needs a failed poll late in the window, or a failed first poll after it. The first poll after it counts only within one more window length.
- The journal row of a stop now holds the baseline that caused the stop.
- The first read of a session can lack the last-use marker. The next Therapy read then gives the baseline, and the new last column `baseline_late` says so.
