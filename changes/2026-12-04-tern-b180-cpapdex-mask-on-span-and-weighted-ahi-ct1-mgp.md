---
bump: patch
type: fixed
brief: none
---

# The CPAPDex card states the mask-on span a rate was measured over, and the month weights by it

Three surfaces over one root: a therapy rate printed with no exposure beside it.

The hero graded the residual AHI alone. Four events over ten mask-on minutes read "Poorly
controlled", and the same four events over eight hours read "Well-controlled". The headline word came
from a rate with no span. The hero now withholds the tier below the same 4 h adherence floor the
compliance chip already applies, and the note carries the rate and the span.

The number stays, because reduced coverage annotates rather than refuses (the owner's 2026-09-17
ruling). The AHI tile sub now names the mask-on hours too. A night that never stated a span says that
in words.

The hourly coverage read each session's wall span. A mask-off stretch inside one session therefore
drew as a covered therapy hour, and only the gaps between sessions ever read as off-mask. The EDF
session now states its own mask-on runs and its own mask-off minutes, and `ahiByHourBuckets` answers
over the runs whenever it has them. `coverageBasis` names which of the two answered. The axis keeps
the wall span, because an hour with no therapy must still exist to be drawn as unmeasured. The session
row prints the mask-off minutes inside its own span.

The 30-day AHI trend averaged the nights equally. One 3-minute night at AHI 60 therefore moved the
month as far as a full 7 h night. The mean and the dispersion now weigh each night by its mask-on
hours, and `basis`, `weightHours`, `nWeighed` and `nAbsentWeight` travel with them. A month with no
measured mask-on hours refuses and names the reason.

The weight is the uncapped mask-on hours, so the mean equals the pooled events over the pooled hours.
The envelope's `nightWeight` caps at 6 h, which is right for a regression slope and wrong for a rate
mean. The two weights answer opposite questions, so this fold does not reuse that one.

Tern batch 180, folds 219 T1, 189 A2 and 189 A1. Each helper holds one body, so the EDF road and the
codegen road keep no second copy. 40 new assertions, which include the planted in-session mask-off
stretch that the committed corpus does not express. Four existing expectations state the weighted
arithmetic now, and each one carries that arithmetic in its comment.
