---
bump: patch
type: fixed
brief: none
---

**The stall log of a night tells a clean end at its row limit from a hard stop.** A night that ended with
exactly the maximum number of stall rows had an unknown loss in the loss report. The correct loss is 0.
The watch now writes one mark at the clean end of such a night. The report does not count the mark as a stall.

A night can also start again after its closing row. The next stall then gets its own row, so a hard stop
after that reads as unknown and not as the earlier count.
