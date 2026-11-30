---
bump: patch
type: fixed
brief: none
---

The trio night page now labels its fit residual in bpm², the unit of its own series. `AnalysisStats.nCornerHat` labelled every residual `ms^2`, the unit of the PAT pages. It now takes `opts.unit` and keeps `ms^2` when a caller names none, so the PAT pages do not change.

At four corners the fit residual has two free values, not six. The two pairs that share no corner always get the same residual, and the three values sum to zero. The residual chart on the three fused night pages drew each value twice, and the repeat looked like a fault. It now draws one row for each set of opposite pairs, with a note that states the rule.

A residual that does not have this shape keeps its six rows. Five or more corners keep one row for each pair. When two pairs tie for the largest residual, the trio page now names both.

The trio page header, overlap KPI and Figure 1 text no longer say "three": a night can have three or more corners.
