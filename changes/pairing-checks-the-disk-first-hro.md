---
bump: patch
type: fixed
brief: none
---

The CPAP pairing checks that it can store the key before it starts, and again before it sends the code.
Before, a full disk lost the key of a client that the CPAP had already accepted. Now the page names the
fault, no code goes out, and the open exchange stays for a second try.
