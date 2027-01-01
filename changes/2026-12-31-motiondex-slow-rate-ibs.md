---
nodes: [MotionDex]
bump: patch
type: fixed
---

**MotionDex reads a slow breathing rate correctly.** Under 12 breaths per minute, the rate of a window now comes from the autocorrelation peak.

- Before, the filter of the spectrum cut the slow side of a slow peak. A made-up breath at 8 per minute read 8.4, and an irregular one read about 9.
- From 12 breaths per minute up, each rate stays the same.
- A night keeps the same windows as before, because the rule for short runs still reads the old rates.
- The comparison with the CPAP flow used the old method. The guide and the registry now say this beside the figure.
- The evidence grade stays `emerging`.
