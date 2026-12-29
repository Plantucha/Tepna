---
bump: minor
type: fixed
brief: none
---

A scrubbed export now keeps 15 facts that it lost before. The export of the time axis keeps its clock seams, gaps, seam windows and clock alignment. The export of the readings keeps its warm-up, duplicate and out-of-range counts. It also keeps its absent columns, lost counters, flat runs and long beats. PpgDex also keeps `channelStability` and `pulseAmplitudeVariability`.

- Each part of these structures has its own check. A part that nobody declared leaves the file, and `scrubDropped` names it.
- A name, a path or a file name in the place of a part does not pass. The names of the time servers of the capture box leave the file.
- A scrubbed export also keeps `inputsNotCompared`, the number of files that no check of content compared. Only a number or null passes.
- The parts of a split recording (`fileParts`) have the same checks: numbers, and one named reason. No file name can pass there.
- The scrub also has a guard for `dayOrderAssumed`, the day order that a glucose file does not prove. GlucoDex will write it.
