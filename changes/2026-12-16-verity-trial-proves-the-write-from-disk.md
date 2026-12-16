---
bump: patch
type: fixed
brief: none
---

After the write, `verity_sdk_trial.py apply` reads the config and the backup back from disk and runs the parse proof again. On a problem it restores the config from the backup and refuses.
