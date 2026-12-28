---
bump: patch
type: fixed
---

fix(ecgdex,ppgdex): the EDF button of ECGDex writes a file again, and no record goes back in time

The EDF button of ECGDex refused each recording that we tried, and it said that the recording had no
clock stamp. The export read the clock of each sample from the analysis result, and that result does
not hold it. The page now keeps the parsed recording for the export, as PpgDex does. The analysis did
not change.

Both apps:

- A clock that steps back no longer writes records out of order. Such a record is left out, and the
  file and the message give the count. This is the rule of `capture-host/night_edf.py`.
- The file states the measured rate and the samples in one record. It no longer calls a rounded rate
  "nominal".
- A sample value that is too wide for its header field gives a refusal with a reason. Before, the
  button did nothing.

PpgDex: the file and the message give the count of samples whose clock the parser placed between
their neighbours.
