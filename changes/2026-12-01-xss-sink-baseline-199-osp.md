---
bump: patch
type: changed
---

The `xss-sink-gate` whole-tree baseline falls from 205 to 199, which is the count the tree holds.

`node tools/xss-sink-gate.mjs --full-tree` at `c6989b66e` reads 329 `innerHTML` sinks in the tree, 199
carrying an unescaped identifier across 42 files, and 18 exempt by ALLOW. The gate answered SHORTFALL
against the baseline of 205, because a ratchet nobody tightens stops being one.

The fall is EXEMPTION, not repair, and the ledger note says so. The ALLOW table grew from 5 entries
exempting 5 sinks at `c8ddb9933` (#5113, the commit that set 205, where the tree read 205 and the gate
PASSED) to 16 entries exempting 18. Exactly 6 of the 13 new exemptions cover sinks that counted as
violations at `c8ddb9933`: 3 pattern-card subtitles in `hrvdex-render.js`, the `hypnoBody` sink in
`ecgdex-app.js`, the `escHtml(m.fingerError)` box in `pat-feasibility.js`, and the `svgEl('svg', ...)`
host in `sensor-trio-night.js`. The other 7 cover sinks added after `c8ddb9933`, so they never raised
the count. The per-file violation deltas are the whole fall — ecgdex-app.js 22 → 21, hrvdex-render.js
12 → 9, pat-feasibility.js 15 → 14, sensor-trio-night.js 8 → 7 — and no other file moved, although the
tree gained 9 sinks. `files` stays 42, because no file lost its last sink.

This changes the number alone. A diff that moves the gate and the ratchet together leaves no reader
able to say which moved the count (board #5229).
