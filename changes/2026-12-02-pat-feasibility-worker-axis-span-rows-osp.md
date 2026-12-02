---
bump: patch
type: fixed
---
The PAT feasibility worker named an ECG axis it did not use. A request for the `counter` or `piecewise`
axis fell back to the mean rate when the record carried no counter and no host map. The return still
read `counter`, so a card named an axis that timed none of its beats. The worker now publishes the axis
it used, the axis the caller asked for, and a named reason when the two differ. A counter axis also
counts the beats it could not place. (Tern batch 12, row P-1.)

The drift rate divided by the wrong span. `driftRange` is the spread of the bin medians, and a bin
exists only where beats paired, so the nominal ECG∩PPG overlap charged that spread to stretches which
gave it no bin. A night can pair beats over 20 min inside a 5 h overlap, and there the rate read 15×
low. `coupledPAT` now reports the paired span, first paired beat to last, and the rate divides by it.
The payload carries both spans and the card prints them, so the reader sees the coverage the number
describes. (Row P-2.)

The arrival sidecar dropped rows without counting them. `floorMap` skipped a row for another
measurement and a row its extractor declined, then refused with a bare packet count. The reader could
not tell an empty sidecar from a full one whose every row lacks a device position, and those two states
need different repairs. Each refusal now carries the data-row count, the rows for another measurement,
the declined rows and the kept rows, and the first refusal names them in its text. (Row P-4.)

Source: Tern batch 12, rows P-1, P-2 and P-4.
