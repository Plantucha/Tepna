---
bump: patch
type: fixed
brief: none
---

Seven fleet tools name an input they did not read, where each one printed a zero, an empty list or an ok before.

- `derive-open-ahi`: the row counts each unscored ISRUC epoch, and an unopened workbook writes `null` counts, not zeros. `pooled` refuses a row with no AHI.
- `ppi-jitter-vs-ecg`: the primary jitter line names its pair range and its 5-min epoch count.
- `residue-ids`: `--full-tree` and `--open` refuse a ledger row that the parser cannot read.
- `rebase-safe`: a union check or stamp read that fails prints `UNEXAMINED`, not silence.
- `residue-cite-drift`: a line that opens like a row and does not parse stops the gate with `UNEXAMINED`.
- `board`: an unread main CI raises an amber banner. The panel names a roster or walker queue that it cannot read.
- `doc-search`: the index count and the fallback name a corpus directory that the tool cannot read.
