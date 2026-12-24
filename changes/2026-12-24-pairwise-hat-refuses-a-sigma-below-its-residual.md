---
bump: patch
type: fixed
---

**The pairwise hat refuses a σ that the data cannot tell from 0.** `tchSigmasPairwiseFromVars` in `analysis-stats.js` accepted the variances 1e-12, 4 and 4, with a correlation of 0.2 on the pair bc. It gave the σ values 1.0e-6, 5.6e-37 and 2.0 as a valid result. These variances have no exact positive root. The damped step drove one σ toward 0, and the solve left a residual of 1.0e-12, under its absolute limit of 1e-6.

Now each σ must move its two equations by more than the residual that the solve left. If one σ does not, the result is a refusal with the code `sigma-below-residual`, and the reason names the corner. Both sides of the test scale as a variance, so the limit does not depend on the unit. The test can only add a refusal. It does not change a number that the function gave before. The nine analysis pages that carry `analysis-stats.js` have no provenance fixtures.
