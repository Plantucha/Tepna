---
bump: patch
type: fixed
brief: none
date: 2026-12-31
---
**The board hook knows every bird of the fleet.** The hook had its own list of eight names, so twelve birds got no message from the board and no request for an ack. A test now compares the list with `tools/fleet-names.mjs`. The hook asks an added bird only for the decisions from 1 January 2027 on. The first eight birds keep their rule.
