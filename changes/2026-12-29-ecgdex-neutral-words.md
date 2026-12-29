---
bump: minor
type: changed
apps: [ECGDex]
brief: none
---

**The comparison cards of ECGDex name a range and give no praise.** Each colored mark now says which range holds the value, such as "below 5 %" or "2 to 4 br/min". Before, it said "excellent", "tight" or "Strong agreement". The Device RR card no longer claims a validation. It says that rMSSD and SDNN agree with the device RR, and that both come from the same strap. The limits did not change.

**A normal interval has no green.** One lead cannot say that QRS, PR or QTc is healthy, so a value inside its range is neutral. "Clear" in the AF screen is neutral too. The warning colors stay.

**The charts of a night show the time of day.** Before, the charts of Sleep & Surges and of Cross-checks showed the hours since the start. A short recording keeps its minutes.

**The box of the cross-night card names its basis.** It now separates three cases: no baseline yet, a newest recording with no usable value or no date, and a newest recording near its baseline. The box counts only the newest dated recording. Before, a deviation of an older recording could stand in for it.

**Small corrections of the text.**

- The correction rate names its basis: all found intervals.
- A count of 0 beats says that it does not prove that none occurred.
- A night with no REM in the estimate says so.
- The breathing rate names its source, the R-peak height.
- The note on HRV stability names one study that linked a rising trend to glucose metabolism. ECGDex has not tested the link.
- The motion trace has its own color. It has surge marks only where the recording has a surge index.

No metric, limit or grade changed. The summary CSV has the same numbers. Its note column has the new words. Its status column is now empty for QTc, PR, QRS and the AF screen where it said "Good". The other exports did not change.
