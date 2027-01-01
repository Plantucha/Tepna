---
nodes: [PpgDex]
bump: patch
type: fixed
---

**The PpgDex pages agree with the export on the end time, the names and the decimals.** An audit compared each number of the pages with the export and found five differences.

- After a hole or a step of the clock, the page gave an end time that was too early. The axis, the end time and the two ends now use the time of the last sample. "Recorded" still counts the samples.
- The page said that the analysed length included a gap. That length counts the samples, so the page now says "not counted".
- In such a recording, the page left out the last part of the axis. The part at the end that the analysis leaves out is on the page again.
- The page of a loaded export and the comparison table now say "SDNN, whole record". The night page shows the median of the 5-minute windows, which is a different number.
- In the JSON and the CSV, the perfusion index of each 5-minute window has two decimals, as on the page. Before, the files had one.
- A loaded export with five sessions says "session 1 of 5" at its top. Its event list says that it holds the events of all sessions.
