---
bump: patch
type: fixed
brief: none
---

A pinned bound and a beat foot now meet on one grid, and an epoch drops what the record drops. Tern batch 53 rows C4 and C9.

**C4.** A pin range is a pair of integer sample indices, and its upper bound names the last held sample. A foot is fractional, because the detector interpolates between samples. So an interval that started inside the last held sample read as clear of the blanked run, and it stayed in the dispersion. Each endpoint snaps outward onto the sample grid now. The direction is deliberate: a sample index covers a span of time, so a foot inside the last held sample read that sample.

**C9.** `buildEpochs` passed a hardcoded null for `omit`, so the epoch path could not drop what the record path drops. One record then carried two grids. The record refused a blanked interval and the epoch counted it. The epoch walk reads the record's own `omit` channel now. The parameter is optional and last, so every other caller keeps its behaviour.

The new null path needs a name. An epoch whose kept intervals mostly stand over a blanked run leaves under two measurements, and the mean, the dispersion and the rate refuse. The epoch publishes `dispersionReason` on that refusal only, so a measured epoch keeps a byte-stable shape.

46 new assertions. Both sites are local to `analyze`, so each lifts out by anchored slice and runs in a realm over hand-built ranges, fiducials and intervals. 15 of the 46 red against `origin/main`.

Corpus: 26 PPG files of the primary checkout, 1 of them with pinned intervals. The pin count holds at 4 on that file, so the snap excludes no further interval there. Its one epoch moves: mean 1247 to 1246 ms, dispersion 42.2 to 42.5 ms. No whole-record number moves, and 1 of 82 epochs moves. PpgDex `manifestHash b26e408e9434 → 6b46842ba3dd` and `computeHash b519e66d3c3e → 95045606d1e4`. The 8 fixtures carry the new stamps and no moved metric.

Source: Tern batch 53 (board #11441), rows C4 and C9.
