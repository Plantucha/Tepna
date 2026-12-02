---
bump: patch
type: fixed
brief: none
---

The browser skip audit in `tests/browser-gates.mjs` now names each skip by the `group :: test` key that `browserLane.pins` matches, with the reason after it. Before, it printed `group :: reason`, which is not a key when a skip passes a reason. A pasted key then matched nothing, and the next run failed twice. A new selftest leg pastes the printed key into the pins and requires a clean audit.
