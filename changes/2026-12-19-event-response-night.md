---
bump: minor
type: added
brief: FUSION-REPORTS-2026-10-11-BRIEF.md
---

The Nights view has an *Event response* column. It opens a page that shows the heart rate around each breathing event that the CPAP scored.

The page reads the event file and the clock file of the card, and the heartbeats of the chest strap. It compares the mean change with the same events moved to other times of that night. A night with no clock file, or with under 5 usable events, gets a reason and no figure.

On 75 archived nights the heart rate rises before the event and not after it. The median rise is 6.0 bpm in the 15 s before the start, and 56 nights show it above chance.
