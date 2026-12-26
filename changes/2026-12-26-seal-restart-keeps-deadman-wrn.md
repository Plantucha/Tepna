---
bump: patch
type: fixed
nodes: []
---

The script that switches the night seal on no longer removes the automatic start of the daemon before its restart.

Before, `enable-night-seal.sh` stopped the timer `tepna-capture-deadman.timer` and then restarted the daemon. A failed restart thus left a stopped daemon and no timer. Now the script stops the timer only after a good restart. When the restart fails, a pending timer stays, and the script says so.

The `restart` verb of `tepna-restart.sh` had the same order. It now stops the timer only when the daemon is active again.
