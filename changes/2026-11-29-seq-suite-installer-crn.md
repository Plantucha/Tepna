---
bump: patch
type: added
brief: none
---

Add `tools/systemd/install-seq-suite-timer.sh`, the script the owner runs on the rig to install and enable the ordered-suite timer. It needs no sudo. It makes the timer's own worktree and writes the env file only when it is absent. It links both units from that worktree, runs the suite once by hand, and enables the timer. It never enables the service, and it refuses a unit file of the same name that it did not link.

A test drives it against real git and a fake `systemctl`. It holds 16 assertions, and each refusal has a paired run that succeeds.
