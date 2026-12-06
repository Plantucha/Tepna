# EVC-1 — PulseDex and HRVDex count the impulses they cannot place

**Unit:** EVC-1 · **Branch:** `claude/evc1-osp` · **Worktree:** `/srv/data/wt/wt-evc1-osp` ·
**Base:** `688efb1ca` · **Session:** Osprey · **Date:** 2026-12-06

**Rule 0:** `withheld impulse census on a node export when the stamp is absent` → `cpapdex-coimport.js`
chunk 4 (the node writes the reason where the absence starts), `ext:shrike-outbox/ABS-motiondex-dsp.md`,
`tests/dex-tests.js` chunk 1500 (an absent node is not a refused metric).

**Source:** `/srv/shrike-outbox/EXPORT-ABSENCE-dex-export-writers-288.md` §3, finding F3 (medium). The
report covers three nodes. This unit takes the PulseDex and the HRVDex halves. The OxyDex half is
OT-1's, and it has not landed.

## What shipped

- `pulsedex-dsp.js` — `pdEventsFromResult(r, census)` takes an OPTIONAL out-parameter, last in the
  signature, so the published one-argument surface keeps its array return. The impulse tests run
  outside the old `if (t0 != null)` block, and a test that fires with no anchor raises a count under
  `no-date-anchor` instead of a push. A window that measured an rMSSD and carries no `tMin` counts
  under `no-window-stamp`.
- `hrvdex-dsp.js` — `hrvWithheldFromRows(rows)` counts the impulses an undated row would have raised
  under `no-row-stamp`. `HRVDex.withheldFromRows` publishes it, and `_bare` lists it. One
  predicate `_hrvStamped` now serves the event road and the census, so the two cannot disagree.
- Both exports carry `nEventsWithheld` and `eventsWithheldByReason`, UNCONDITIONALLY.
- `tests/dex-tests.js` — a 26-assertion group at the `EVC-1 (Shrike 288 F3)` header.

## The two guards that read absence as a zero

`isFinite(null)` is TRUE: the global coerces, and `+null` is 0.

1. `pdWindows` writes `{ rmssd: null, hr: null, reason }` for a REFUSED window, and the global guard
   admitted it to `wins`. The median then ran over a list holding nulls, which `(a, b) => a - b`
   sorts as zeros, and `null < 0.7 * med` read 0. A refused window therefore pushed an `hrv_drop` of
   its own at the 0.92 clamp with `meta.rmssd: null` inside it.
2. `hrvEventsFromRows` skipped a row on `!isFinite(r._tMs)`. NaN is this file's sentinel for an
   unparsed stamp, so the in-tree ingests were safe. A row from an outside caller of the published
   surface carries `tMs: null`, and it raised both impulses at the wall clock 00:00:00.

**Measured:** the six regenerated goldens take INSERTIONS only (27 lines, 0 deletions), so no
exported impulse moved. Both defects are latent on the committed fixtures, and the test group plants
each one by hand.

## Open

- The field names `nEventsWithheld` and `eventsWithheldByReason` are my choice under CLAUDE.md §7,
  because OT-1's OxyDex half has not landed and Kestrel asked for one name across the three nodes.
  The board decision post names the rejected options so OT-1 can mirror them or overrule them.
