<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Read an equivalence entry whose function is out of the diff as out of scope, not as unmeasured — the
Python mutation gate refused a run over a mutant it had killed, because a twin line in a function the
diff did change carries the same key.
