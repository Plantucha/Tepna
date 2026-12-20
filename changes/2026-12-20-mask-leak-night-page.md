---
bump: minor
type: added
brief: FUSION-REPORTS-2026-10-11-BRIEF.md
---

The Nights view has a *Mask leak* column. It opens a page that shows what SpO₂ does during each stretch of high mask leak.

The page reads the leak file and the clock file of the card, and the SpO₂ of the ring. It compares each stretch with the 5 min on each side. It then moves the same stretches to other times of that night. A night with too little leak, or with no clock file, gets a reason and no figure.

On 33 archived nights a high leak changes SpO₂ by −0.08 points in the median. Two nights show a fall above chance.
