---
bump: patch
type: fixed
brief: none
---

**The night pages keep the time of a CPAP file that has gaps, and they name what they left out.**

- Mask leak and Breathing rate: a card file can hold time gaps (EDF+D). The pages read such a file as one unbroken recording. Each sample after a gap got an earlier time. Each part now starts at its own time. The pages refuse a file when they cannot read the start of a record, and they give that reason.
- Mask leak: a leak channel with no number gave "no long leak". The page now says that the leak has no measurement.
- Mask leak and Breathing rate: the page counts the machine files that are not in the figures. It gives the reason for each.
- Mask leak: a stretch with no figure said that the SpO₂ had a gap. The page now gives one of three reasons. The first is too little SpO₂ in the stretch. The second is too little SpO₂ beside it. The third is other high leaks beside it.
- Four pages kept the name of the night before when a result had no start time. They now clear it. The pages are Mask leak, Breathing rate, Event response and Clock agreement.

The limits do not change. The figures change only for a night with an EDF+D file that has a gap or a late first record.
