<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Make two operator-facing storage-target strings state the check that ran. An rsync push now reports the same size and mtime, rather than byte-for-byte. A mount probe now names its two filesystem checks, rather than the word writable.
