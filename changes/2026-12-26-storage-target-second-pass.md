---
bump: patch
type: fixed
brief: none
---

Accept a stored target on its second validation, ask for the mount before each cycle, and refuse the captures folder as a destination.
Validate the input of the mount unit, keep its credentials file, and stop the copy loop on three more exit codes.
Give no ready answer for a target with no sender.
Send no copy to a destination that is not at the mountpoint of the target.
