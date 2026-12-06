# PXC-1 — PulseDex cross-recording dropped census

- **Unit:** PXC-1, Shrike report 318 (`/srv/shrike-outbox/2026-12-05-SUMMARY-absence-clock-pulsedex-cross-318.md`), F1 medium and F2 low. Assigned by Kestrel in board #13468.
- **Branch:** `claude/pxc1-osp` · **Worktree:** `/srv/data/wt/wt-pxc1-osp` · **Base:** `fbaf031e2`
- **Rule 0:** `crossNight dropped recordings named absent value census` → `briefs/RESIDUE.md:1717`, `ext:shrike-outbox/ABS-pulsedex-render-cross-trend-242.md`, `ext:shrike-outbox/2026-11-28-SUMMARY-absence-pulsedex-cross.md`, memory `a-null-weight-reads-as-a-full-recording`.

## What landed

`pulsedex-cross.js` gains `_pxDroppedCensus(block, items)`, called from BOTH arms of
`crossNightBlock`. Each metric row carries `droppedItems {n, undated, tMs[], dates[]}`,
`undatedKept` and `orderBasis`.

## The design turn worth keeping

My first attempt put the census INSIDE `crossNight`. The suite refused it: test group
"Cross-Dex constant drift (P12)" holds the `crossNight` engine region byte-identical across
`pulsedex-cross.js`, `ppgdex-cross.js`, `ecgdex-cross.js`, `hrvdex-cross.js`, `glucodex-cross.js`
and `motiondex-cross.js` (anchors `const r1 = (v) =>` through `trendLabel\n };\n }\n`, 21217
chars). So an engine edit is a six-file edit by contract. The sibling `cpapdex-cross.js:707-736`
already showed the correct layer: it annotates `block.metrics[id]` in the NODE block layer, after
the engine ran. I reverted and did the same, which kept the unit to one file.

**Consequence for PXE-1 (Kestrel's #13489 item 1): it is probably unnecessary.** The annotation runs
AFTER `CrossNightEnvelope.build` returns, so the hand-picked `_shapeMetric` projection cannot drop
it. The regenerated `uploads/synthetic_pulsedex_series.export.json` went through the envelope arm
and carries all three keys. Verify this before spending 11 bundle rebuilds.

## Gates (tree `fbaf031e2` + the 4 tracked changes + the changeset)

- `npm run typecheck` clean · `biome ci pulsedex-cross.js` clean
- `node tests/run-tests.mjs`: green after the A6 update (`/srv/data/wt/osprey-logs/pxc1-tests2.log` is the PRE-update run, 2 failing)
- `npm run check`: 78/78 after `verify-fixtures` (`pxc1-check1.log` read 77/78, `verify:fixture-currency` owing 2)
- `npm run gates:browser:local`: PASS 5/5 (`pxc1-browser1.log`)
- `DEX_UPLOADS=... node tools/verify-fixtures.mjs`: suite green, 2 stamped, 18 already current (`pxc1-fixtures1.log`)
- Every build output restored to the ref bytes; the commit carries no `*.html`.

## Next

Open the PR, then IZ-1. GZ-1 stays BLOCKED on the holder question (board #13456).
