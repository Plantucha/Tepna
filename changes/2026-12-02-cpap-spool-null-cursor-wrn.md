---
bump: patch
type: fixed
brief: none
---

The CPAP spool sync no longer commits a round that names no next address (Tern batch 25, P-1). A `MORE_DATA_PENDING` round with a null, empty or non-string next address now stops with `no-next-cursor` and a protocol failure. It writes no part file and no ledger line, so the next pass pulls the same address again. Before, the ledger got `committed_cursor: null`, and each restart stopped on that row.

`committed_rows` now refuses a row whose cursor is not a string. Thus a ledger from an older build resumes from the row before the null row. It also refuses a row whose `round` is present and is not a dict (P-2), which stopped `_row_key`. This changes capture-host only; no bundle, no DSP.
