---
bump: patch
type: fixed
brief: RESIDUE.md
---
Four nodes stop reading an absent value as a measured one.
OxyDex `computeHypoxicDose` refuses (null) when no SpO2 second carries a measurement, so the readiness gate no longer scores a 0 rate.
ECGDex `tMsAt` answers null on a recording with no parsed stamp, never an instant near 1970.
The HRVDex envelope start-stamp reader accepts a number only, as its own sort key does.
HRVDex drops a null-stamped row at both filters, so that row no longer sets the recording start.
