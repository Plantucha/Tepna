---
bump: patch
type: fixed
brief: none
---

PpgDex keeps the size of a clock step between two offset segments. The device counter of the ring or
the ankle band can step against the host clock by more than 10 s inside one file. The parse gave each
segment its own axis, but each axis starts at 0, so the step itself was lost. Every sample after a step
of 30 s then sat 30 s wrong to the end of the file, and two steps added up. A file without a step was
not affected.

Two cases do not change. A step of 10 s or less makes no segment. A step over 60 s is a resync, and the
parse handles it apart. But a smaller step before such a resync stays wrong: the samples between the two
keep an error of the size of the smaller step.

- Each segment now keeps the offset of its own anchors, relative to the first segment. A segment with
  too few anchors for an axis keeps its flat offset.
- The parse finds the row on which the step sits, from the two stamps of each row between the two
  anchors. Time does not run back at a step.
- When no single row shows the step, or time would run back, those rows have an absent time. The
  record marks them in `stepAbsent`, and the segment names the count and the reason. The analysis, the
  PAT worker and the trio worker drop the beats on such rows. The night merge keeps the marks.
- A host clock that ran back, as at the end of summer time, does not move the samples. A jump of one
  hour forward, the start of summer time, does not move them also. Another forward jump moves them.
  When a device step falls on the same row as the change to summer time, the parse does not see the
  hour, and the samples after it are late by about one hour.
- `recording.offsetSegments` has three new fields for each segment: `offsetAppliedMs`, `absentRows` and
  `absentReason`.

A file with one segment gives the same result as before.
