---
bump: patch
type: fixed
brief: RESIDUE.md
---

ECGDex sorts a stampless file's events by their relative second.
The device RR fill takes a neighbour only when it is in the 300-2000 ms range.
A blank span now marks the epoch it falls in on the ECG axis, not one shifted by the ACC offset.
A zero-variance HR side reads the correlation as null with a reason.
An activity median over no measured epoch reads as null with a reason.
