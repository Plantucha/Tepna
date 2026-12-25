---
bump: patch
type: fixed
---
PulseDex, OverDex and the Data Unifier now read a comma-separated RR file by its columns. Before, only a semicolon or a tab made a column. A row such as `2026-01-10 22:00:00,800` gave the intervals 2026, 22 and 800, with no warning. A made-up recording of 10 minutes at 75 bpm read as 96 minutes at 30.5 bpm. Our guides for the Wahoo and COOSPO straps ask for a file of this kind.

- The parser finds the interval column by its label, or by its range when the file has no label row. The stamp gives the start time.
- A stamp column after the interval column now gives the start time too. Before, that file lost its start time. A date and a clock in two columns are one stamp.
- The parser refuses a file whose columns it cannot name, with the reason `rr-columns-unidentified`. An example is `800,5` in one column, because that can be one value or two.
- A plain list of intervals, with commas or without, reads as before.
