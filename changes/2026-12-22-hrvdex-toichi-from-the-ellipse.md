---
bump: minor
type: fixed
brief: none
---
HRVDex computes the Toichi CVI and CSI from the Poincaré ellipse, as the guide states: CVI = log10(16 × SD1 × SD2) and CSI = SD2 ÷ SD1. The old CVI used rMSSD and the mean RR, and the old CSI used MxDMn and the mean RR. Thus a change of heart rate alone changed both numbers. **The values on this version do not compare with the values of an older version.**

The colour limits belonged to the old numbers, so the tiles, the table and the charts show no verdict for CVI and CSI. A row with no SDNN or no rMSSD shows no CVI and no CSI. An alert says when the rMSSD or the SDNN behind the two numbers is outside the plausible range.

"DFA α1" in HRVDex is 1 − 0.5 × SD1/SD2, not a real scaling exponent. Its grade is now heuristic, it shows no verdict, and the guide prints the real formula.

The names of the CSV and JSONL files count calendar days, as the bus export does. Seven mornings read `7d` in each name, not `6d` in two of them.
