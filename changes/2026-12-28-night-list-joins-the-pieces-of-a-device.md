---
bump: minor
type: changed
brief: none
---

The Nights page of `capture-host` counts the pieces of one device together.

- A device that drops its link starts a new file when it comes back. The cell gave the hours of the largest file alone. It now gives the recorded time of all pieces, without the holes in them.
- The cell shows the number of pieces and the time between them. That time counts as lost in the coverage, and no code fills it.
- A break of one hour or more is not in the coverage. The cell names it and gets no grade, because a file cannot tell a lost link from a device on the table.
- A piece with no readable time gives "at least" before the hours. Two pieces that overlap by more than 60 s give no hours, with the reason `pieces-overlap`.
- A night where no piece has a readable time says "no readable time", not "not measured yet".
- A clock that goes back in one piece still gives no hours, with the reason `clock-seam`.
