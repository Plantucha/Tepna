<!-- SPDX-License-Identifier: Apache-2.0 -->
# OXC-1 — a night element carries its own coverage claim

**state:** REVIEW
**unit:** Put the per-night coverage block on the OxyDex export element, so a multi-night export states a ring dropout.
**bird:** magpie
**branch:** claude/oxcov-mgp
**worktree:** /srv/data/wt/wt-oxc-mgp
**doc-search:** a multi night export writes no per night coverage so the fusion counts a dropout as recorded time
**stopping-point:** Four commits are on the branch, head 195ac6e55. #7280 waits on CI. The full gate, the browser lane and `verify-fixtures.mjs` all read green locally.
**next-step:** Read the CI aggregate on #7280. After the merge run `node tools/wt-done.mjs /srv/data/wt/wt-oxc-mgp`, then take GRD-1 (Shrike 349) and BD-1 (Shrike 353) from triage #13571.
**done-when:** `npm run check` passes all 78 steps, `verify-fixtures.mjs` reports the suite green, and every build output sits at main's bytes.

## What moved

`oxyBuildNightElement` now writes `coverage` when the night holds a claim, as a conditional spread
beside `sessionSplit` and `startSource`. A night with no claim writes no key, so a contiguous
night's export bytes do not move.

`adaptOxyDex` already reads `n.coverage` before the envelope block, so the fusion layer needs no
change. `oxydex-app.js` keeps the single-night `recording.coverage` road.

The regen moved six fixtures. `synthetic_oxydex_gap_golden.node-export.json` gains the block, and
the five others move only their two hashes.

## The scrub half

The browser GATE C leg `app exportJSON() ≡ compute()` went red on the first head. `window._oxyScrub`
is ON by default, so every app export leaves through `dexScrubExport`, and `ALLOW.element` in
`export-schema.js` declared no `coverage`. A vm realm over `export-schema.js` + `dex-export.js`
reported `scrubDropped: ["nights[].coverage"]` on a two-segment night, while the envelope twin
`recording.coverage` survived. `export-schema.js` now declares the key, which makes this a spine
change: 11 bundles inline the file, `regen-goldens.mjs --all` moved 17 fixtures on hashes alone,
and `verify-fixtures.mjs` stamped 20.

## Open questions

- The treatment-response yield pin took the `oxydex-dsp.js` re-cut (233 tx / 239 flat of 900 / 900
  candidates from 18,291 seeds, the yield it held). The later `export-schema.js` edit moved no
  digest the pin reads, and step 27 of the full gate reads green after it.
