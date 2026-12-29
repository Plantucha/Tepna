---
bump: patch
type: fixed
brief: none
---

The storage test of capture-host shows the key of the server.

- The first contact with a new storage host makes the box trust the key of that host. No page showed the key.
- The test button now shows it, and it says when the key is new. Compare it with the key on the server.
- The box refuses a changed key, as before.
