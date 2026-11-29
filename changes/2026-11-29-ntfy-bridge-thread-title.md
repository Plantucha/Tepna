<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Make `tools/ntfy-board-bridge.mjs` accept a thread title as well as a thread number for a board topic.
The deployed config names threads by title, so the vigil board topic refused, and its notes dropped.
A dry run now pages nobody.
