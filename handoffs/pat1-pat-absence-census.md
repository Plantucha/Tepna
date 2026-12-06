# PAT-1 — the PAT surfaces count what they drop

- **unit:** PAT-1 (Shrike 321 F1-F2, 325 F1-F2, 336 A1)
- **branch:** `claude/pat1-osp` · **worktree:** `/srv/data/wt/wt-pat1-osp` · **base:** `6d6cc0fbc`
- **Rule 0:** `node tools/doc-search.mjs --read "PAT alignment absent window census"`

## What shipped

| row | file | change |
|---|---|---|
| 321 F1 | `pat-align.js` | a seam census: applied, count, run breaks, excluded spans and ms |
| 321 F2 | `pat-classic-vs-fused.js` | the window figure breaks at an absent bin and prints the skip count |
| 325 F1 | `analysis-stats.js` | `excludedPairs` separates a step mismatch from a non-finite leg |
| 325 F2 | `analysis-stats.js` | the bootstrap return names its window count |
| 336 A1 | `pat-feasibility-worker.js`, `pat-feasibility.js` | `matchRateAdmitted`, `nLocalOutliers`, and the coupling sub-line |

`tools/pat-dip-index.mjs` rows carry `seamsApplied` and `seamExcludedMin`, because that tool passes no
seam list. `matchRate` does not move: `COUPLING_MIN` and the verdict's `goodMatch` leg read it.

## Lessons

- `isFinite(null)` is TRUE, because null coerces to 0. The type test comes first.
- `verify:fixture-currency` reads the bundle bytes. Order: build, gate, verify-fixtures, restore, commit.

## Next step

Kestrel's relay order #13506: GZ-1, then GXC-1, then IZ-1. Never touch a `claude/*-ptr` tree.
