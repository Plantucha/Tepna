---
bump: patch
type: fixed
---

`capture-host/deploy/seal_config.py` refuses a config that is not UTF-8 with exit 3 and a sentence. Before, it ended with a traceback and exit 1. It also refuses a config that is a symbolic link when a write is due, and it names the target. Before, it put a plain file in the place of the link, and the target kept the old text.
