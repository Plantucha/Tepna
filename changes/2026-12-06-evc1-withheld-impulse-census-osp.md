---
bump: minor
type: changed
brief: ABSENCE-SURVEY-2026-09-22-BRIEF.md
---

PulseDex and HRVDex count every impulse they cannot place, and each node-export states that count
with its reason beside it. Both fields are present on every export, so a reader never reads an absent
block as a night that lost nothing. A PulseDex recording with no date anchor publishes the number of
impulses the absent anchor cost. A window that measured an rMSSD and carries no minute stamp counts
under its own reason.

Two roads also stopped reading absence as a zero. The global `isFinite` accepts `null`, so a REFUSED
PulseDex window joined the measured set: it shifted the window median and it pushed an `hrv_drop` at
the confidence clamp with an absent rMSSD inside it. An HRVDex row whose stamp arrived as `null`
raised both of its impulses at the wall clock 00:00:00. Both guards now read `Number.isFinite`.
