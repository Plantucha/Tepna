<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Make the ring config write judge refuse a read-back of a different length. The byte diff walks the shorter of the two buffers, so a tail was never compared. A 25-byte read-back of a 40-byte struct read back as a verified write. The judge had looked at none of the 15 bytes behind it. A short read-back of a switch field read back as the ring ignoring the write. The judge now names both lengths and the size of the uncompared tail.
