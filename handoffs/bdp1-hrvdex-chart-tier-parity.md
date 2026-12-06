# BDP-1 · HRVDex chart cards state the registry tier

- **state:** RUNNING
- **session:** Magpie
- **unit:** BDP-1 (Shrike report 353; the BD-1 label went to #7270)
- **branch:** `claude/bdgparity-mgp`
- **worktree:** `/srv/data/wt/wt-bdg-mgp`
- **base:** `3e4c4fa5b`
- **row:** Shrike 353, triage #13571. Its own framing is REFUTED: the report reads
  `hrvdex-chart.js` and `hrvdex-render.js` and never names `hrvdex-chartbadges.js`, which HRVDex
  loads and which badges every chart card. The measured finding replaces it (board #13601).

## The defect

`hrvdex-chartbadges.js` kept `CHART_EV`, a canvas-id → tier map in its own words, while CLAUDE.md
§🎫 holds that a tier is a node fact from `hrvdex-registry.js`. Measured 2026-12-06 over the 61
chart calls in `hrvdex-render.js`: 25 draw at least one series the registry grades, 19 agreed with
the card disc and 6 did not.

| card | card disc | registry tier | direction |
|---|---|---|---|
| `ch_efc` | experimental | heuristic (`efc`) | over-claims |
| `ch_crs` | experimental | heuristic (`crs`) | over-claims |
| `ch_otr` | experimental | heuristic (`otr`) | over-claims |
| `ch_welfare` | experimental | heuristic (`welfare`) | over-claims |
| `ch_vlf_pct` | emerging | validated (`vlfPct`) | under-claims |
| `ch_hrv_sdnn` | experimental | experimental + validated | one disc over two tiers |

The cause is the rule in the file's own header, which grades a multi-signal score `experimental`.
That rule is right for a card mapping to no registered metric, and wrong for these six.

## The fix

- `CHART_METRIC` names the registry metric ids each card draws, 25 entries, 4 of them lists.
- `decorate()` reads the tier from `HrvRegistry.REGISTRY` and states the WEAKEST tier of the
  card's series, with that metric's own `cite` when the card draws one metric.
- A card whose series do not share a tier also gets a disc per series. The discs sit in a DOM row
  under the title, from `MetricRegistry.badge()`. Only `ch_hrv_sdnn` is such a card today.
- A registry that cannot answer for every metric of a declared card falls back to `CHART_EV` and
  the console names that card once (`reportNoRegistry`).
- `run()` returns when there is no document, so a DOM-less realm can read the maps.
- This change corrects the 5 single-metric `CHART_EV` entries, and a test group recomputes
  every entry from the render source and the registry.

## Done when

- `CHART_EV` equals the weakest registry tier of every card's graded series, by gate.
- `ch_hrv_sdnn` draws a disc per series.
- The full node suite, `npm run check`, the browser lane and `verify-fixtures.mjs` are green, and
  every build output sits at main's bytes.

## Doc-search

`node tools/doc-search.mjs --brief "hrvdex chart card badge map parity with the metric registry
tiers"` → `hrvdex-chartbadges.js`, `tests/dex-tests.js`,
`briefs/BADGE-PLACEMENT-SWEEP-2026-06-24-BRIEF.md:81-96`,
`ext:memrepo/code-and-capture/badge-coverage-already-solved.md`.

## Stopping point

Source and tests hold the whole fix. `node tests/run-tests.mjs --only chartbadges` reads 41 of 41 over 3
groups: 13 on the older absence group, 11 on `tier parity`, 17 on `decorate reads the registry`.
Lint and format are clean on both files.

## Next step

Run the full node suite, then `node tools/build.mjs --app HRVDex` (the only carrier of
`hrvdex-chartbadges.js`), `regen-goldens.mjs --all`, `npm run check`, the browser lane, and
`verify-fixtures.mjs`. Restore every build output to main's bytes, then open the draft PR.

## Open questions

- The new DOM row is a surface the render-coverage lane may want its own leg for. The behaviour
  group covers the row in a stub realm, not in the page.
