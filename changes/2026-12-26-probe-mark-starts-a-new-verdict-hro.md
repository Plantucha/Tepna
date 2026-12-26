---
bump: patch
type: fixed
brief: SOLID-NIGHT-COWEAR-AND-PROBE-2026-10-13-BRIEF.md
---

Judge a night again when its probe declaration changes after the verdict, for a new mark and for a mark that somebody took back. Before, the stored verdict stayed until the data or the judge code moved.

The button on the monitor now marks the night that the newest data belongs to. A session that starts after midnight belongs to the evening before, and the mark went into the folder of the next night. When the folder of that evening is absent, the monitor answers that there is no night folder to mark.

A marker file that does not parse goes into the history as text. A marker file that does not open stops the write with an error. Before, the next press lost each earlier statement.
