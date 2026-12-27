---
bump: minor
type: fixed
brief: none
---

The AF screen of ECGDex prints the number of scored windows and the number of all windows beside its share. The share is over the scored windows only, so 4 scored windows of 900 looked like a full night. The export carries the two counts as `afScreen.windowsScored` and `afScreen.windowsTotal`. ECGDex sets no smallest share, because no source gives one. When scored windows give no share, the page says that no window gave a readable interval change.

With no assessed beat, the counts of couplets, ventricular runs, the longest run and bigeminy are now null. Before, each of them was 0, and the page painted them green. The page now prints a dash with no colour.

A couplet is now a run of exactly two PVCs. Before, a run of three was also two couplets. The couplet count of a record with ventricular runs goes down.

Each QTc window with no value now has its reason in `qtcTrendRefused`. Before, a window left the trend with no word when it had under 40 beats, no T end, no T wave or no median beat. The page prints the reasons with their counts. The end of the record cuts the last window, and that window is not in the list. A window that meets a blanked run gives that run as its reason, also when the run leaves few beats.

One line on the page says that the beat template comes from the first 400 good beats of the record.
