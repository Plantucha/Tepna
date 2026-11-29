<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: minor
type: fixed
nodes: [PpgDex]
brief: none
---

Two builders serve the one PpgDex export, and only the summary one named the instrument. The `ganglior.node-export` builder wrote the optical site and no `device` key at all. So a node-export consumer could learn the instrument from the `fname` the scrub drops, and from nowhere else.

The node-export `recording` block now carries `device` and `deviceReason`, from the same `deviceIdentity` helper the summary builder asks. One call per export. An input that names no instrument exports a null device with the helper's reason beside it, never a default name.

`deviceKey` stays out of both exports. The privacy policy scrubs an identifier, and this block reaches a reader. Seven PpgDex fixtures gain the two additive keys. The Integrator fixtures do not move at all.
