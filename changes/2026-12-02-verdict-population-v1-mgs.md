---
bump: patch
type: fixed
---

Five verdict tools now report the right population and result (Tern batch 21, F1, F3, F4, F5, F7).

`adev-curve` counted a curve with a null slope outcome as a checked pass. It now excludes that curve. A run with such a curve reads SHORTFALL, and a run with only such curves reads NOT_RUN.
`argv-probe-reach` published `checked` over the reach on a NOT_RUN. It now checks zero rows and excludes the whole abstention column.

`argv-survey` gave a FAIL count with no tool names. The result now lists the swallowing tools.
`astgrep-gate` gave a FAIL over a population of zero when a control failed. It now counts the rule control pairs.
`brief-header-claims` counted only the located debt as checked. It now checks every baselined tuple, and the result carries `undischarged`.
