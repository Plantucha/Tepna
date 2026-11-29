<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Stop `tools/unit-health.mjs` from reporting a healthy timer as `stopped` after a short run.
The tool now reads the next elapse again in the per-timer `show` call.
