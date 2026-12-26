---
bump: patch
type: fixed
nodes: [CPAPDex]
brief: none
---

The tool that compares the CPAP oximeter with the ring gave numbers for nights that did not match, and lost desaturations after one high sample. Nine faults are repaired. No app changes.

- **Desaturation count.** One high sample hid each later dip. The baseline is now the 90th percentile of the last 2 minutes. A fall with no recovery in 3 minutes is no event. The 3 minutes are a choice of this tool. A gap in the signal stays a gap, and the hourly rate counts only the seconds with a sample.
- **Nights.** A night runs from noon to noon, as for the ring files. A mask removed over midnight no longer splits the night.
- **Clock.** The table prints the clock error alone. The later start of the mask has its own column.
- **File choice.** The file with the most real samples stands for the night, and the table prints its hours.
- **Match.** Each row prints the correlation and the count of pairs. A match needs 2 hours in common and a correlation of 0.90. Of 1,800 unrelated made-up pairs, none reached it; the highest was 0.852. A true night with much sensor noise can also fall below the limit. The tool then refuses it by name and prints no bias. `--null-pairs` repeats this measurement.
- **Refusals.** When no file can be read, the tool names each file and refuses. A night with only the "no sensor" value, one with no sample and one with values out of range have separate counts. The tool names an absent night and a bad `--max-lag`. One night alone has no SD.
