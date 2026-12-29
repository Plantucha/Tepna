---
bump: patch
type: fixed
brief: none
---

The updater of the box now names each package that is below its floor in `requirements.txt`. It merges
code and installs no package, so a floor that moved left the old package in place with no message. Each
hourly run now makes the comparison, and it writes the two versions and the install command to the
journal. One alert goes out for each set of packages and floors. The updater still installs nothing. The
check has a time limit, and it never changes the exit code, the merge or the restart.
