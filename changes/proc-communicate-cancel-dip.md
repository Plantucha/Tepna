---
bump: patch
type: fixed
---

fix(capture-host): a cancel of a command that runs also ends its child

`proc_util.communicate` stopped the child at the time limit only. A cancel of the caller left the
function at once, and the child stayed alive.

A cancel now runs `kill` first and then reaches the caller. The caller can thus wait a few seconds
for a child that refuses SIGTERM.
