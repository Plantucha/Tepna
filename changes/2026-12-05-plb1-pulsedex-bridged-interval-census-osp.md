---
bump: minor
type: added
brief: ABSENCE-SURVEY-2026-09-22-BRIEF.md
---

PulseDex counts the intervals a dropped beat made long, and counts the pairs that read a value the cleaner wrote. The artifact cleaner compares each interval to the median of its 11-beat neighbourhood, so a run of 11 or more bridged intervals sets its own median and only the two edges of a strap loss get a flag: a record with 40 bridged intervals published `coverage 100`, rMSSD +32.9 %, SDNN +134.5 % and no reason at all. The new `longBeats` census reads the record's own median, which a local run cannot move, and reports the count, the excess seconds, the longest interval and the share. It refuses nothing, because a dropout inside one continuous recording is reduced coverage, and reduced coverage annotates. `pairsCorrected` states how many of the read pairs carry a value the cleaner manufactured; it overlaps `pairs` and changes no metric.
