---
bump: patch
type: fixed
brief: none
---

PpgDex: the tachogram and the epoch trend now break their lines at a hole in the record.

Before, each chart drew one straight line across a hole. The correction drops each interval across a hole of 1 s or more. The kept `spansGap` mask then lost the mark of that interval. The DSP gives no epoch row in a hole, so the epoch trend also joined the rows on each side.

Now `analyze` gives `epochSec` and `gapBeforeRuns`. The second field keeps the mark of a dropped interval across a hole. The tachogram breaks when a mark lies between two drawn points. The epoch trend breaks where two rows lie more than one epoch apart. A dropped artefact with no hole does not break the line. The export carries neither field (Tern #23058, Lark #23053).
