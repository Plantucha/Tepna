<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Make a `tools/rebase-safe.mjs` refusal name the three mode flags and say that a mode flag comes first.
Before, `--onto <ref> --resolve <p>` named only the rebase flags, so `--resolve` looked absent.
