---
bump: patch
type: fixed
---

`DexExport.coverageFromSegments` keeps a segment with no end as a point with `durSec: null`. Before, it dropped the segment and counted nothing, so an open tail shortened `spanSec`. `n` minus `nWithDuration` now counts the open segments. The writer also reads its own `{ startMs, durSec }` output. No caller passes an open segment today, so no fixture output changes (DW-1, Tern batch 122 A2).
