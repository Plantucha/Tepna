---
bump: patch
type: fixed
---
A withdrawal record keeps its earlier lines when a write fails. `verdict.withdraw` writes a temporary file and then puts it in place. Before, a full disk emptied the record, and the caller reported the loss of the new line only.

`verdict.withdraw` no longer raises on a damaged input. A record with a byte that is not UTF-8 keeps that line and takes the new entry. A `producedBy` that is not an object gives no commit. Before, each of the two stopped the new verdict.

The ring ledger skips a line with a byte that is not UTF-8 and reads the other lines. Before, one such byte made the full ledger unreadable.

A live ring file that the daemon resumed has the completeness UNKNOWN, not COMPLETE. The daemon did not see the start of that file.
