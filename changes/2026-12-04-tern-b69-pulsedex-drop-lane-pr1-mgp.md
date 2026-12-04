---
bump: patch
type: fixed
brief: none
---

# The PulseDex drop lane runs every detector, on both roads

The node holds three drop-lane instruments: the distribution scan over the stamp column, the
two-clock cross-check between the host stamps and the RR values, and the reader of the seams the
capture box recorded at arrival. The export road ran all three. The app road ran the sidecar reader
alone, and it gave `windowAnalysis` a null scan. A planted back-step or a hole that the export road
refused therefore published whole-record variability on the browser road, and the 5-min windows
beside it saw no seam at all.

`pulsedex-dsp.js` now holds `pdClockCross` and `pdDropVerdict`. The second composes all three
instruments into one verdict, which carries the refusal, the reason name, the scan for the windows
and the scan for the export. Both roads call that body, so a refusal reaches the browser road and
the export road from the same code. The app road keeps no detector and no bound of its own.

The export road computes what it computed before: the paper-scale re-cut of the treatment-response
yield left every pinned count as it was, and both PulseDex corpus fixtures reproduced their bytes
under the new closure.

Tern batch 69 A1. 33 new assertions drive the shared body over a 120-beat record: a continuous
control, a 5-min back-step, a 21 h hole, a 5-min dropout that annotates instead of refusing, a
record with no stamp column, a contaminated correction, and a recorded sidecar seam.
