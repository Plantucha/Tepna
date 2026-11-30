---
bump: patch
type: added
brief: AS11-AUTO-SESSION-DETECTION-2026-08-24-BRIEF.md
---

Record the AS11 `Leak` object-validity in the shadow poll.
The brief's one open item asks whether validity flips cleanly enough to promote
`Leak` from corroborator to primary. Nothing recorded the object, so nothing
could ask. The poll now reads it on a second `Get` over the link it already
holds, and writes two tail columns to `SESSIONDETECT.csv`.

`Leak` stays OUT of `POLL_ITEMS`. The device refuses the object while it idles,
and a refusal that fails the whole primary read would turn every idle poll into
an unreachable observation. A separate read is correct either way.

Four readings, never three: the served number, the refusal, a read that carried
no number, and a blank state for the validity this poll did not measure.
