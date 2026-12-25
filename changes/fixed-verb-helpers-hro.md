---
bump: patch
type: fixed
brief: none
---

**The CPAP card harvest needs no broad root right.** The new helper `tepna-cpap-wifi.sh` has four fixed verbs, writes the config itself, and takes the network name and the key on standard input. The harvest refuses a copy of the helper that the service user can write.

**`tepna-btmon.sh` writes nothing as root in the capture folder.** It records in a folder that only root can open. The owner of the capture folder then writes the copy. A stop signal keeps the part that `btmon` recorded, and a failed copy keeps the recording and names its place.

The auto-update now installs both helpers. The unit of the daemon sets `PrivateTmp=yes`, because the new helper needs a `/tmp` that it can write.
