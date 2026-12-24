---
bump: patch
type: fixed
brief: none
---

When a root helper that the daemon starts through `proc_util.py` runs past its time limit, the daemon now stops the helper too. Before, it stopped `sudo` only, and the helper went on as root after the daemon reported the timeout. The daemon now sends SIGTERM first, waits 1 second and then sends SIGKILL. When SIGKILL was necessary, the log says so.

Two callers do not use that path and stay as they are: `daemon_control.py` and `cpap_harvest.py`. One limit stays: a command that the helper started can still run to its own end. Install the new `tepna-btreset.sh` and `tepna-usbreset.sh` on the box before this version runs there.
