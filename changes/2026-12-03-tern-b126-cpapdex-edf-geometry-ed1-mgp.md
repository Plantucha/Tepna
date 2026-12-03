---
bump: patch
type: fixed
brief: none
---

The EDF reader refuses a record of zero bytes. It reads truncation from the bytes when the header declares no count. An absent rate and an absent calibration both read null.

Four defects in the EDF header geometry (`cpapdex-edf.js`):

- A file whose every lane declares 0 samples per record made the record stride 0. A `-1` record count then read as Infinity. The decode loop ran without a terminator, because a zero-sample lane never advances its pointer. The probe hung, and `timeout 5` killed it at exit 124. The reader now refuses that file. It names both unreadable fields. The refusal is narrow. A 0 record duration stays legal, because two real event nights declare it. A single lane at 0 samples per record also stays legal.
- A `-1` record count overwrote the declared count from the file size. It then compared the clamp against that same number. The truncation flag therefore read false for every such header. The reader now reads the declared count first. For a `-1` count it answers from the payload instead. A payload that does not divide into whole records ends in a partial one.
- A lane declaring 0 samples per record published a rate of 0 Hz. It now publishes null.
- A header writing an equal physical minimum and maximum passed the calibration test. That test read the digital range alone. The scale was then 0, and every sample decoded to the physical minimum. The flat lane published full usage hours and a constant median pressure. Such a lane now takes the uncalibrated arm.

No file in the 25-file EDF corpus declares any of the four shapes. Both fixture regenerations report content unchanged.
