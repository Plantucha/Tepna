---
bump: patch
type: fixed
brief: none
---

HRVDex chart cards read their evidence tier from `hrvdex-registry.js` instead of a hand-written
map. Measured over the 61 chart calls in `hrvdex-render.js`: 25 draw at least one series the
registry grades, 19 agreed with the card disc and 6 did not. `ch_efc`, `ch_crs`, `ch_otr` and
`ch_welfare` each drew one heuristic metric under an experimental disc, so the card claimed more
trust than the metric earns. `ch_vlf_pct` drew a validated metric under an emerging disc.

`CHART_METRIC` now names the registry metrics each card draws, and the decorator states the
weakest tier of them, with that metric's own citation when a card draws one. `ch_hrv_sdnn` draws
experimental `hrvScore` beside validated `sdnn`, so it also carries a disc per series in a DOM row
under the title, from `MetricRegistry.badge()`. A card whose metric the registry cannot answer for
keeps a disc from the declared map, and the console names that card once.

`CHART_EV` is now a projection: a test group recomputes every entry from the render source and the
registry, so a tier can no longer drift from the node fact.
