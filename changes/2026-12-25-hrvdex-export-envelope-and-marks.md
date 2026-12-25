---
bump: patch
type: fixed
---

**The HRVDex export states an envelope that holds every recording.** `coverage.spanSec` ended at the start of the last row. One night of 8 h thus had an envelope of 0 s beside 28,800 recorded seconds. It now ends at the latest end of all rows.

**An event from a generated row carries `meta.synthetic`.** Its measurement already carried the mark. The grade does not change.

**A measurement says why it has no length.** The new key `spanReason` holds `stage-block-partial` when the source gave only a part of its stage minutes. In all other cases it is null.
