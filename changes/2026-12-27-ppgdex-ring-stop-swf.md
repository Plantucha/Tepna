---
bump: patch
type: fixed
brief: none
---
PpgDex: a stretch where the finished ring wave stopped is now a gap.

- After a gain switch the ring wave can stop for a beat or longer. No beat and no interval is read there now, and nothing is filled in. The export counts these gaps in `flatGaps`, with the reason.
- A slow, weak or paused pulse keeps its beats. A stop shorter than one beat still looks like the rest between two beats, and stays unseen.
