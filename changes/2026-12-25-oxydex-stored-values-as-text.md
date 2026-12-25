---
bump: patch
type: fixed
nodes: [OxyDex]
---

OxyDex shows each stored value of a loaded night as text.

- A file with a night date that is not `YYYY-MM-DD` does not load, and the page names the reason. In a line file, OxyDex skips that line and counts it.
- The word `Unknown` stays valid. OxyDex writes it for a night with no time stamp.
- A date must be a day of the calendar. 31 February does not load.
- A loaded night keeps its count of measured seconds. The T90 tile prints that count in a small note.
