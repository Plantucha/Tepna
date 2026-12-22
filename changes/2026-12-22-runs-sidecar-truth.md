<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: []
---
The run sidecars of the capture host agree with their streams. A Muse motion record steps its counter sidecar once, a pruned ring writer removes its sidecar too, and a merged span keeps its `before` window. A resumed file loses its torn last line without a read of the full file. The night check reads the close line of each sidecar, and it reports UNKNOWN when the sidecar has errors, has no close line, disagrees with its stream or has no stream.
