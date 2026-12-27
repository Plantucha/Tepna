---
bump: patch
type: fixed
---
A disk sync that fails counts as a failure in the capture daemon, and no longer as a completed one.

- **The count.** A failed sync adds to `flush_failures` in the status, on the Devices page and in the record of the file.
- **The journal** names the file and the error once. It says so again when the disk confirms rows, and that the rows before stay unconfirmed.
- **The slowest sync** holds only syncs that completed.
- **The page address.** A start with no `web.host` in the config writes a warning. The default address stays.
- **`capture_status.py`** asks the port of the daemon by default, and not port 80.
