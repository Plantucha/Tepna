---
bump: patch
type: fixed
---

`DexExport.coverageFromSegments` keeps a segment with no end as a point with `durSec: null`. Before, it dropped the segment and counted nothing, so an open tail shortened `spanSec`. `n` minus `nWithDuration` now counts the open segments. The writer also reads its own `{ startMs, durSec }` output. No caller passes an open segment today, so no fixture output changes (DW-1, Tern batch 122 A2).

The shared timing block now carries `fsSource`, the node's label for where its sample rate came from (Tern batch 121 A2). ECGDex falls back to 130 Hz with `fsSource: 'assumed'`, and no export clock block said so. The block carries the label as the node writes it, and `null` when the node states none.
