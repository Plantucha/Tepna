<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-05 · **Created:** 2026-12-02

# Must one code change void every night stamp the fold wrote?

`tools/trio-batch.mjs` stamps each folded night with `CODE_DIGEST`. The digest is `sha16` over the
concatenated text of 13 `COMPUTE_MODULES`. `redoReason` answers `'code changed'` when a night's stamp
carries a different digest, so the fold re-plans that night.

One edit to any of the 13 files therefore voids all 99 night stamps at once. The box then owes a
full re-fold inside a 9900 s cap, and the cap stops it part way. Residue row
`2026-12-01-the-fold-timeout-is-below-the-cost-of-the-corpus-it-folds` asks for a cap raise.
`#6502` and `#6487` answered the damage, and I refused the raise (decision #11440). This brief holds
what is left: does a narrower digest cut the re-fold cost, and what does it cost in return?

## What the digest guarantees today

A night's stamp names the exact text of every module that could change its numbers. So a stamp is a
claim a reader can check, and `tools/fold-generation.mjs --era` checks it. The era brief
`FOLD-ERA-STAMP-CONTRACT-2026-10-28-BRIEF.md` settled the neighbouring question. The owner ruled
there that an unmeasured era stays absent rather than asserted, under §∅.

Any scoping option below trades part of that guarantee for throughput. So each option needs the
trade stated, not just the saving.

## What November measured

I read every commit on `origin/main` in November that touched one of the 13 modules.

| measure | value |
|---|---|
| commits touching a compute module | 152 |
| distinct days with such a commit | 27 of 30 |
| commits that moved comments only | **0 of 152** |
| days that moved an always-in-closure module | 16 |
| days that moved a device-scopable module only | 11 |

Per-module churn days:

| module | days | module | days |
|---|---|---|---|
| `ppgdex-dsp.js` | 23 | `sq-table.js` | 3 |
| `ecgdex-dsp.js` | 17 | `export-schema.js` | 3 |
| `oxydex-dsp.js` | 12 | `clock-seam.js` | 2 |
| `integrator-dsp.js` | 11 | `pat-align.js` | 2 |
| `dex-export.js` | 6 | `oxydex-util.js` | 1 |
| `clock.js` | 4 | `kernel-constants.js` | 0 |
| `muse-frame.js` | 3 | | |

A trio night reads an O2Ring, an H10 and a Verity, so it needs `oxydex-dsp`, `ecgdex-dsp` and
`ppgdex-dsp`. Those three moved on 26 of the 27 days.

## The options, each with its verdict

1. **Strip comments before the hash.** REFUTED by the table. 0 of 152 commits moved comments only,
   so this option saves nothing over the measured month.
2. **Scope the digest to the device set a night holds.** A night would carry the digest of the
   modules its own devices read. The three trio DSPs moved on 26 of 27 days, so a trio night still
   re-folds on 26 days instead of 27. The option buys the `muse-frame` and `pat-align` days, which
   is 2 to 5 days of the 27. REJECTED on cost: the change touches the stamp schema and every reader
   of it, and it buys under a fifth of the days.
3. **Re-stamp a night from a canary night.** The fold would prove the new code on one night, then
   copy the new digest onto the rest. This asserts an era nobody measured on 98 nights. §∅ and the
   2026-11-02 ruling both refuse that, so REJECTED on the contract.
4. **Hash per compute stage, not per fold.** Each export would carry the digest of the modules that
   produced it. An `oxydex-dsp` edit would then void the SpO₂ leg and leave the beat legs valid.
   This keeps every claim checkable, because each digest still names real text. The cost is a stamp
   schema change plus a per-leg plan inside `trio-batch.mjs`. VIABLE, and the only option that cuts
   cost without weakening a claim.
5. **Accept partial coverage.** The fold already plans newest-night-first and stops at a deadline.
   So the newest nights carry a current digest, and the oldest carry a stale one. Today the tool
   prints the shortfall as `⏱ deadline : stopped after N of M planned night(s)`. RECOMMENDED, with
   one addition below.

## The live limit is a mid-run code split, not the digest's breadth

The 2026-12-02 fold measures this better than any option above. I read the vigil journal for
`tepna-fold.service` directly.

| the run | what the journal reads |
|---|---|
| window | opened 15:09:26Z, closed 15:40:50Z — 31 min 25 s wall, 34 min CPU, 3 G peak |
| population | 60 nights under the source root, 58 planned, 42 complete trios on disk |
| reached | 4 of 58 planned nights, 54 never examined |
| stop | `⊘ STOPPED : code-split` at night 2026-11-28 |
| digests | parent `861ccc69a82fe3d4`, child `830e9603fb62dc1e` |
| verdict | UNDERPOWERED, unit exit status 3 |

So a deploy landed inside the 10:09 to 10:40 EST window, and the compute closure moved under the
running fold. The guard then refused to start a further night, because the nights after the seam
would carry different numbers. That refusal is correct under §∅, and the cap played no part — the run
stopped 2 h 45 min short of it.

This reorders the whole brief. A narrower digest saves nothing while a deploy aborts the run after
4 nights. So the deploy window is the first thing to fix, and I log it as a residue finding rather
than fold it into this brief's options.

Board #11444 (Muse) named this run first, and I corrected my own earlier reading of it, which had
said 7 nights with a stable digest.

## Recommendation

Take option 5 now. Hold option 4 for a measured need. The deploy window belongs outside the fold's
hours.

A digest move costs the whole corpus, and the box clears about 4 nights per attempt once a split
aborts it. So the published shortfall carries more weight than any saving options 1 to 4 offer.

What option 5 still owes is a published coverage number. A reader of an export cannot see how many
nights carry the current digest. So the fold should write that count beside its verdict, and
`fold-generation.mjs --era` should report it.

## Acceptance

- [x] `tools/trio-batch.mjs` reports the count of stamped nights whose digest equals the current one.
- [x] The same count reaches the fold's `tepna.verdict/1` object as evidence, per §🧾.
- [x] `tools/fold-generation.mjs --era` names the stale-digest nights, as it already names era-less ones.
- [x] A test pins the count against a fixture that holds one current and one stale stamp.
- [x] This brief records the option-4 trade, so a later session reads the measurement rather than
      re-deriving it.

## Outcome — 2026-12-05 (FD-1, option 5 built)

The tools now print the coverage that option 5 accepts. `trio-batch.mjs` counts the stamped nights
whose `codeDigest` equals today's, and prints the count as `digest cover`. The count rides the fold's
`tepna.verdict/1` object as `result.digestCoverage` plus one evidence string. A stamp with no readable
digest counts as `unrecorded`, never as current and never as stale.

`fold-generation.mjs --era` names the stale-digest nights on the console. The committed era artifact
does not carry the list, because the artifact is checked through `verdict.result` and the list moves
with every code change. On 2026-12-05, 0 of 127 stamped nights carry today's digest `56b315b2042e9bc7`.

Option 4 stays VIABLE and unbuilt. It needs a stamp schema change and a per-leg plan, and no measured
need has earned either yet. A later session reads this record, and does not re-derive the trade.

VERIFIED-BY tools/trio-batch.mjs#one current stamp and one stale stamp count 1 of 2
VERIFIED-BY tools/fold-generation.mjs#the digest this reader computes IS the digest trio-batch stamps

## What this brief does not do

- It raises no cap. `#6502` deployed the deadline, and decision #11440 refuses the raise.
- It changes no stamp schema. Options 2 and 4 both need one, and neither earns it today.
- It re-folds nothing. The 57 era-less nights stay era-less under the 2026-11-02 ruling.
- It touches `briefs/RESIDUE.md` in no way. The correcting row rides a RESIDUE-only PR.
