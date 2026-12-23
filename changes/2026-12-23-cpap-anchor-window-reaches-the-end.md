---
bump: patch
type: fixed
brief: none
---
The CPAP clock file of a long night now reads the clock anchors that follow the therapy, so such a night gets its offset. A file length above 24 hours, or one that is no number, reads as unread. The next harvest writes the clock file of each night again.
