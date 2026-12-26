---
bump: patch
type: fixed
brief: none
---

The SpO₂ road of the Data Unifier and OverDex reads one night and states what it dropped. It names no maker that the file does not show.

- A file with two recording sessions gave one night with one ODI. `OxyDex.compute` now builds no night from it. The reason is `multiple-sessions`, and both pages show it. Open such a file in OxyDex, which reads each session.
- The count of dropped rows was null in the export of a frame. It is now the count of the parser.
- `Timestamp`, `DateTime`, `spo2_pct` and `pulse_bpm` are header names that the parser reads. The adapter now claims such a file at 0.8. One row must name a time, an oxygen value and a pulse.
- A file whose name has no ring token has a null vendor and a null device. The pages print "maker not stated". Before, each general oximetry file had the vendor "Wellue / Viatom".
- `trio-batch` prints why OxyDex built no night, and how many ring files it joined. Two files that overlap by more than one minute give no night. Before, OxyDex counted the overlap two times.
