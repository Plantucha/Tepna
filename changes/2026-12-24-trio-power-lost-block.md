---
bump: patch
type: fixed
---

**The sensor trio power page no longer loses a block of trials without a note.** A block that failed late was put back in the list, but no worker read it again. The run then said "done" on fewer trials. A block that failed each time held the run with no end.

A block now gets two tries. After that the run counts it as lost. A run with a lost block says "stopped early" and keeps the checkpoint. The status gives the count of the blocks, the first cause and the short cells. The export has the same data in `shortRun`.

A worker that fails ends its job at once with the cause, and it takes no more jobs. Cancel stops the workers. A run that threw releases the lock and the Run button. A correlation row with no trial gives null and a reason, not 0.
