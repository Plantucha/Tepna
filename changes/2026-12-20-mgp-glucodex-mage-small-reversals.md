---
bump: minor
type: fixed
brief: none
---

**MAGE in GlucoDex no longer reads low.** The old code took each small wobble as a turn, so one large swing became many small pieces. The pieces under 1 SD then left the mean.

A turn now needs a reversal above 1 SD. On 107 open CGM recordings, the old value was a median of 18 % under the reference program. The new value is within 5 % in 106 of them.

Expect a higher MAGE for the same recording. The glycemic variability score uses MAGE, so it can also rise.

The guide said that the excursion count goes into MAGE. It does not: it counts fast rises, and the guide now says so.
