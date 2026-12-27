---
bump: patch
type: fixed
brief: none
---
PpgDex: a stretch where the finished ring wave is flat for one beat or longer is now a gap.

- After a gain switch the ring wave can stop. PpgDex now reads no beat and no interval in such a stretch, and it fills nothing in. The export counts these gaps in `flatGaps`, with the reason.
- A stop and a true pause of the heart look alike in this wave. The interval over a true pause leaves too, and rMSSD then reads too low. `endInJump` counts the gaps after which the wave came back with a jump.
- A slow or weak pulse keeps its beats, and so does the part beside a pause. A stop shorter than one beat still looks like the rest between two beats, and stays unseen.
