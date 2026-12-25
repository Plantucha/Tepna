---
bump: patch
type: fixed
brief: none
---

**Five setup scripts of `capture-host` check the result of each step, and one duplicate script is gone.**

- `enable-clock-control.sh` restarts the daemon. It now refuses during a recording. The flag
  `--during-recording` goes on. The script gives exit 1 when the daemon is not active after the restart.
- `enable-restart-control.sh` now installs and grants `tepna-usbreset.sh`, `tepna-btmon.sh` and
  `tepna-cpap-wifi.sh`. No script did that before.
- `enable-night-seal.sh` gives exit 0 only when the daemon that runs now says `ARMED`.
- `enable-cpap-wifi.sh` refuses when the box has no default route, and when the named interface is absent.
- `install-services.sh` prints a tick only for a step that worked. It counts the failed steps and gives exit 1.
- This change deletes `fix-clock-write.sh`. `enable-clock-control.sh` writes the same file.
