---
bump: minor
type: added
brief: none
---

Draw the fourth corner (Muse S forehead) on the three fused night pages, with one shared chart panel.
`fused-night-ui.js` draws sigma per corner, each corner in every sub-hat, the pairwise variance heatmap and the signed residual.
A corner that the hat did not solve shows its reason as text, never a bar.
`fused-night.css` gives the three pages one full-width frame without the empty sidebar column.
`tools/build-analysis.mjs` now builds a tool from `analysis-src/<tool>.html.src` when that file exists, so an author PR can change the markup of a tool.
The Muse column leaves the monitor's Fused tab. It stays on the Devices tab.
