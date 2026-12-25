---
bump: patch
type: fixed
brief: none
---

The password of `expose-monitor.sh` covers each site, and the last check proves it on each one.

- **The check:** it asks each site without the password. The script exits 1 when a site does not refuse.
- **The process list:** the password goes to `caddy` and `curl` on standard input, not as an argument.
- **Lines added by hand:** the script names each line that the new file drops, and stops. The flag `--drop-edits` goes on without them.
- **`fix-web-origin.sh` is gone.** It replaced the live file with an old one that had no monitor and no password.
