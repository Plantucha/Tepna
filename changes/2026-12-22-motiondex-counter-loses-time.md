---
bump: patch
type: fixed
brief: none
---
MotionDex refuses a stream whose device counter lost more than 60 s, with the reason `counter-lost-time`. A counter that stood still while rows arrived made the night short and put the rest of it into one epoch. A counter that steps back now re-anchors on the host stamps. The sample rate now reads the whole stream, and a rate that changes inside a recording shows on the page. The shared timing block gives the seam count of the sidecar, so one export no longer states two counts.
