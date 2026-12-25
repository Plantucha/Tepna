---
bump: minor
type: fixed
nodes: [ECGDex]
---

In a drop of several ECG recordings, each recording now takes its own companion files.

Before, the page kept one RR, one HR and one ACC file for the whole drop. The last file that the page read won.

- In a drop of two nights, the first recording could take the RR of the second.
- In a drop of two straps, a recording could take the files of the other strap, gap files included.
- The new files also went to a recording that was already on the page.

Now:

- Each RR, HR, ACC and gap file goes to the nearest recording of the same device.
- The page reads the time from the file name. Two names that are more than one day apart never pair.
- The page uses the RR file instead of the PPI file for each recording. A night with a PPI file only now keeps it.
- An RR, HR or ACC file with no time in common with the recording is not used. The page names the file.
- The page names each file that no recording of the drop takes.
- The page also names an ECG gap file that has no time in its name, when the recording has one. The page does not use its rows.
- A file that the page loads later goes to the recording on the page only when the two share time. If not, it waits for the next recording. The next recording no longer takes a file that another one already used.
- The gap file of the ACC now has effect in a drop with an ECG. Before, only the ACC button read it.

An RR, HR or ACC file with no time stamps in its rows is still used, because its time is not known.
