---
bump: patch
type: fixed
---
The radio clock (`radioclock.py`) has two repairs (board #23203, ruling #23220).

- At the first start, an adapter can be absent, down or silent. The radio clock now probes it again on the waits of a re-arm, with no end. Before the repair, it exited 0, and `Restart=on-failure` never started it again. The first reason and each change of reason log at WARNING. An absent permission, a vendor that is not Nordic and a refused enable still exit 0 at once.
- A connect on a handle drops the anchors of an older link on that handle. A controller reset and an adapter that goes away or comes up drop every handle, anchor and offset sample. Before the repair, a reset with no Disconnect event let new rows take an anchor of the old link.
