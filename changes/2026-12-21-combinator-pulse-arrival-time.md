---
bump: minor
type: added
brief: COMBINATOR-2026-11-14-BRIEF.md
---

`tools/combinator.mjs --pat DIR` gives the pulse arrival time from the H10 R peaks to the Verity feet. One pair of sources gives no standard deviation. So the tool prints two limits of the error of a 5-min window, and the verdict `combinator-pat-limits`. The ring has no device counter, so the tool names it with no pulse arrival time. Each 5-min bin of `tools/pat-floor-delay.mjs` now also holds the MAD of its delays, as a fifth field.
