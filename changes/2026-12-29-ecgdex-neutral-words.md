---
bump: minor
type: changed
apps: [ECGDex]
brief: none
---

**The comparison cards of ECGDex name a range and give no praise.** Each colored mark now says which range holds the value, such as "below 5 %" or "2 to 4 br/min". Before, it said "excellent", "tight" or "Strong agreement". The Device RR card no longer claims a validation. It says that rMSSD and SDNN agree with the device RR, and that both come from the same strap. The limits did not change.

**A normal interval has no green.** One lead cannot say that QRS, PR or QTc is healthy, so a value inside its range is neutral. "Clear" in the AF screen is neutral too. The warning colors stay.

**The table and the pills use neutral words.**

- A status in the table reads "in range", "outside the range" or "far outside the range". Before, it said "Good", "Watch" or "Concern".
- The column has the name "Reference range".
- A count of 0 early beats, couplets or runs has no grade. The range of PVCs and PACs reads "below 0.5 %".
- HRV stability reads "Falling through the night", "Rising through the night" or "No clear trend".
- The AF pills read "Watch: occasional irregularity" and "Flag: possible AF, confirm with a 12-lead ECG".

**The charts of a night show the time of day.** Before, the charts of Sleep & Surges and of Cross-checks showed the hours since the start. The labels stand on full hours. A short recording keeps its minutes.

**The box of the cross-night card names its basis.** It now separates three cases: no baseline yet, a newest recording with no usable value or no date, and a newest recording near its baseline. It also says how many metrics have a baseline, such as "in 5 of the 7 metrics". The box counts only the newest dated recording. Before, a deviation of an older recording could stand in for it.

**Small corrections of the text.**

- The correction rate names its basis: all found intervals.
- A count of 0 beats says that it does not prove that none occurred.
- A night with no REM in the estimate says so.
- The breathing rate names its source, the R-peak height.
- The breathing rates of the motion card name the stretch that each one covers.
- The ectopy card says "No ventricular run of 3 or more found".
- The note on HRV stability names one study that linked a rising trend to glucose metabolism. ECGDex has not tested the link.
- The motion trace has its own color. It has surge marks only where the recording has a surge index.

No metric, limit or grade changed. The summary CSV has the same numbers. Its note column has the new words. Its status column has the new words for each row. The column is empty where a row has no grade. The other exports did not change.

**A report prints again after an opened export.** After a user opened an ECGDex export file, each later print was one empty page. The report of a recording now prints without the opened export. "Save as PDF" on the opened export prints that export alone. The opened export stands on Whole Night, and a new recording or a made-up night replaces it.
