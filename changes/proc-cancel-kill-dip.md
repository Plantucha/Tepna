---
bump: patch
type: fixed
---

fix(capture-host): a second cancel no longer stops the end of a child before the SIGKILL

`proc_util.kill` sends SIGTERM, waits for a grace time, and then sends SIGKILL. A cancel of the
caller during that wait left the function at once. The child, and the group of the child, then
stayed alive.

The SIGKILL to the child, the reap and the SIGKILL to the group now run in each case. The cancel
still reaches the caller after them.
