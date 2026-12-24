---
bump: patch
type: changed
---

**The cross-night spec names its tau.** `docs/CROSSNIGHT-ENVELOPE-SPEC.md` now says that `trend.mannKendall.tau` is Kendall's tau-a with no correction for ties, and that the variance in its `p` has no tie term. With equal values, both make the trend gate stricter. The spec also says that a `NaN` reads as a tie, and that no path reaches it. No code changed.
