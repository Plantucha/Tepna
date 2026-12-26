---
bump: patch
type: fixed
brief: none
---

PpgDex keeps the size of a clock step between two offset segments. The device counter of the ring or
the ankle band can step against the host clock by more than 10 s inside one file. The parse gave each
segment its own axis, but each axis starts at 0, so the step itself was lost. Every sample after a step
of 30 s then sat 30 s wrong to the end of the file, and two steps added up. A step of 10 s or less, a
step over 60 s, and a file without a step were not affected.

- Each segment now keeps the offset of its own anchors, relative to the first segment. A segment with
  too few anchors for an axis keeps its flat offset.
- The parse finds the row on which the step sits, from the two stamps of each row between the two
  anchors. Time does not run back at a step.
- When no single row shows the step, or time would run back, those rows have an absent time. The
  record marks them in `stepAbsent`, and the segment names the count and the reason. The analysis, the
  PAT worker and the trio worker drop the beats on such rows. The night merge keeps the marks.
- A host clock that ran back, as at the end of summer time, does not move the samples.
- `recording.offsetSegments` has three new fields for each segment: `offsetAppliedMs`, `absentRows` and
  `absentReason`.

A file with one segment gives the same result as before.
