# GXC-1 — a GlucoDex day weighs the share of itself it covers

- **unit:** GXC-1 (Shrike 308 F1 and F2)
- **branch:** `claude/gxc1-osp` · **worktree:** `/srv/data/wt/wt-gxc1-osp` · **base:** `e106e2173`
- **Rule 0:** `node tools/doc-search.mjs "GlucoDex cross day coverage weight GMI short record"`

## What shipped

| row | file | change |
|---|---|---|
| F1 | `glucodex-cross.js` | `weightOf` reads `coveragePct`, and `coverageWeighted` reads true |
| F2 | `glucodex-dsp.js` | `perDay` writes the record wear days onto every day row as `gmiDays` |

The report's own four-day population moves `tir.central.mean` from 75 to 13.04.

## Lessons

- The envelope's absent arm already existed. A null weight holds the row at full vote and reads
  `lowQuality` null, so §∅ needed no new code in the envelope.
- The suite's GMI label legs built their own stubs, so the GH-1 remedy passed and reached no record.
  A stub that supplies the field under test hides the road.

## Next step

The IZ-1 relay: cherry-pick `631b09c17` only, never the ledger commit `828a4d1a9`.
