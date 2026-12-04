---
bump: patch
type: fixed
---

An absent pulse no longer reads as a dead pulse, so a night with no pulse column keeps its desaturations (OX-3, Tern batch 168 F2).

`selfGateDesat` counted every row with a measured SpO2 into the pulse-window denominator, and it credited only an in-band pulse. A row the oximeter never wrote therefore read as a measured dead pulse. A three-column CSV with the header `Time,Oxygen Level,Motion` published `odi4 0`, `odi4.rate 0`, `artifactExcluded 12` and `minSpo2 94` over a recording that held 12 desaturations down to 88 %. The denominator now counts the rows that carry a pulse.

`pulseWindowPulseAbsent` gives the absent count, and `pulseLaneAbsent` names a window with no measured pulse. An unwritten pulse at the nadir is no longer the bad half of an edge collapse. A measured out-of-band pulse, and a measured 40 bpm step, still stamp `perfusion-collapse`.

Both ingestion roads read one plausibility band of 20 to 250 bpm. `parseCSV` dropped the whole row when the pulse sat outside that band. A contact-loss row at 0 bpm therefore lost the SpO2 of 88 it had measured. The pulse now reads `null` and the row survives, with `rowsDropped.pulseNulled` beside it. `_oxyEnsureRows` copied the same 0 through as a measured pulse. A 10-minute stretch at 0 bpm then published `minHr 0` and `hrv.hrFloor 0`.

An unparseable pulse cell still drops its row, because a cell we cannot read is not a reading outside the body's range.

`odi4.countUngated` rides beside `odi4.count` whenever the gate subtracted an event, so a reader can separate a gate verdict from a calm night.
