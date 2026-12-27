---
bump: patch
type: changed
brief: none
---

The study tool `ecg-apnea-correlate` reads only the nights that a `--nights` file names. It refuses a run without that file, a run below 38 nights, and a run where one listed night cannot pair. A run on 38 nights judges no published figure, because those figures have 39 nights. It prints no coefficient before a refusal. It finds a listed night with no CPAP score before it opens the first ECG export.

`--count` opens no night and prints the folder and the counts. The tool also refuses an unknown flag, and two different CPAP scores for one date give no score.
