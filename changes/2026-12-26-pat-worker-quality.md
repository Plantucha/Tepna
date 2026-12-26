---
bump: patch
type: fixed
---

fix(analysis): the optical weights of the trio page and the PAT page read a real beat quality

The two workers read the quality of each optical beat at a fractional sample. Each value was absent,
so each second got the weight 1. The workers now read whole samples.

With one voting optical channel, the workers now read the quality on the channel that gave the feet.
With two or more voters the channel stays.

The weights of the trio page and the fused PAT column can change on a new run. The published figures
stay as they are, and this change makes no new run. The heart rate and the foot times do not change.
