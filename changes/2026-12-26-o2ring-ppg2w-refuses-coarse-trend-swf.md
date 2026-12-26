---
bump: patch
type: fixed
brief: none
---
The Unifier no longer runs the oximetry event analysis on the O2Ring waveform trend. That trend has one
value each 60 s, and the event analysis needs a finer record. The adapter now refuses with that reason,
and OxyDex still draws the trend from the same files.

- The warnings of the adapter now reach the frame. They give the count of refused bins, the count of
  blanking runs that have no place in time, and the fact that a row of the runs file was bad.
- A runs file that is not a runs file (a web page, damaged text) is now "could not be read". Before, it
  read as a file with zero runs. The parsers of OxyDex and PpgDex use the same rule.
- A runs file whose rows are all bad now gives no answer, with a reason. Before, it read as zero runs.
- A waveform row with an empty channel cell gives no sample. Before, it gave a sample of 0. A written 0
  is still a sample.
