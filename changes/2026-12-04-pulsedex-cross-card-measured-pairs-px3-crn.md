---
bump: patch
type: fixed
---
PulseDex cross-night card and momentum chip state what they measured (Tern batch 197 M1, M2 and L1, unit PX-3).

- The cross-night card draws only when a metric draws a row. The gate is the row gate itself, the engine count of two. The card used to draw over any two stored recordings, even with an empty table.
- The reassurance line now states how many metrics hold two measured recordings. It no longer reads "a consistent stretch". The note counts the recordings on which no metric measured a value.
- The lnRMSSD momentum chip fits against each row's own stamp, not the row index. Rows with no stamp leave the fit. The chip prints the count and the span.
- The CV cell prints `—` for a null CV, not "null%".
