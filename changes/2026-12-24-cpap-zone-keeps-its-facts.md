---
bump: patch
type: fixed
brief: CPAP-CLOCK-CONSUMER-2026-11-28-BRIEF.md
---

A copy can move the files of one date by an offset that no zone has. The vote of the file times for the CPAP nights is now off in that case. Before, a copy that was 8 h or more late did not count, and a night could get a false zone. A night with a witness at one end only is read again when a later witness comes. A new write keeps the reason of a refused night, and it keeps a zone when only the folder of a witness is gone.
