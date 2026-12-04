---
bump: patch
type: fixed
---

HRVDex fixes three import defects (HS-2, Tern batch 155 D1 to D3). It reads a re-encoded morning as one row. It keeps a whole-night row beside a spot row. It counts a refused JSON envelope.

The row identity keyed on the full stamp. So one morning written as `09:00` and again as `09:00:07` became two rows, and the baseline counted it twice. The identity now keys the stamp to the minute. It also carries `_spanMin`, so a spot row no longer hides a whole-night row with the same minute and values. The JSON import dropped an envelope with no start stamp and published `rowsDropped: null`. It now counts each refused envelope in the shape that the summary reader uses.
