<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Make `tools/ntfy-board-bridge.mjs` start one new subscription for each ended request.
A reset in the middle of a stream no longer leaves a topic dead.
A repeated stream error now prints once a minute, with the inner error codes.
A network watch recovery now closes the episode that its alert opened.
