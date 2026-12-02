---
bump: patch
type: fixed
brief: none
---

The trio worker's two row parsers built an instant with a bare `Date.UTC` over regex groups, so month 13 rolled into the next year (§2.7). Both now hand their groups to a local `_mkTMs`, which range-validates every component and refuses with `null`.

The O2Ring CSV parser read DMY and locked no order for the file (§3). The order now locks once over every line, before the parser reads the first row, as `sensor-trio-power-analysis.js` does.

The bootstrap payload renames `blockSec` to `blockSamples` and `tauIntSec` to `tauIntSamples`. Both count indices of the seconds the corners share, and a sample is a second only where that overlap has no gap.

Source: Tern batch 12, rows S-1, S-2 and S-3.
