<!-- SPDX-License-Identifier: Apache-2.0 -->
**Status:** PROPOSED · **Created:** 2026-12-11

# The marker mask default — a movement bar cannot decide a correctness question

**The PAT foot legs detect over the O2Ring `156` beat-marker rows by default.** A marker row is not a
sample the device measured, so a foot detected on one is a fabricated measurement (§∅). Row
`2026-12-01-the-pat-marker-mask-is-opt-in-after-the-full-census-failed` holds that defect, and this
brief states the question the owner holds.

## 1 · What the fleet already measured

The whole history lives in commit messages, board posts and one tool header. No brief carried it until
now, and the question is an owner yes/no. Every number below comes from
`tools/pat-mask-census.mjs` and from row `2026-09-26-pat-finger-feet-detected-on-unmasked-156-rows`.

| date | who | what it measured or decided |
|---|---|---|
| 2026-09-26 | Wren | Masking shifts the finger feet by a constant −0.74 to −0.49 ms on 68 of 70 ring nights. On 6 older nights 2.0 to 3.3 percent of the feet move past 40 ms. The row calls masking an owner yes/no, never a unit |
| 2026-11-30 | Crane, decision #10512 | The default flipped in PR #6366: hold the markers over, and drop every foot that touches one |
| 2026-12-01 | the census | The full walk read 3,893 recordings and FAILED: 338 of 869 judged ring recordings moved past Wren's bar |
| 2026-12-01 | Kestrel, decision #10704 | The default went back to OFF, and the mask reads opt-in through `opts.holdGaps` |

**The shipped node already masks.** `PPGDSP.analyze` runs `holdOverGaps(c, rec.gap)` first, so every
PpgDex number ships over a masked channel. Only the PAT lane detects over the markers themselves.

## 2 · The instrument cannot answer the question it was pointed at

**Wren's bar measures MOVEMENT, and the question is CORRECTNESS.** The bar asks how far the foot set
moves when the mask runs. A recording that moves past it tells us the two foot sets disagree. It never
tells us which set is right.

**A movement bar therefore cannot license the honest default, and it cannot veto it either.** The 338
failures size the exposure: they count the published recordings whose feet depend on marker rows.
Read that count as the COST of a repair, never as evidence against it.

**The §∅ reading is not in doubt.** A `156` beat-marker row is a value the ring manufactured, so a
foot detected on one is a fabrication. The fleet treats that as a bug of wrong-unit severity
everywhere else in this repo.

## 3 · The pre-stated bar for the next attempt

**The tool header demands a new pre-statement before any new attempt at the default, and this is it.**
The measurement below is new, and the census does not report it today: the PROVENANCE of each moved
foot, not the size of its move.

- For each judged ring recording, count the moved feet whose own foot sample falls inside `rec.gap`.
- Report that count beside the moved total, and report `null` where `parsePPG` published no mask.
- A recording whose moved feet sit on marker rows reads `marker-dependent`, and the masked set wins.
- A recording whose moved feet sit on real samples reads `mask-sensitive`, and it owes a second look.
- The run PASSES the default flip when `marker-dependent` covers at least 95 percent of the 338.
- The run SHORTFALLS between 80 and 95 percent, and it FAILS below 80 percent.
- The population is every judged ring recording in the full walk, never the sample of 24.

**The flip stays the owner's call whatever the run reads.** This bar decides only whether the
evidence supports the recommendation below.

## 4 · The recommendation and the one owner question

**Recommendation: mask by default, and keep `holdGaps: false` as the explicit opt-out.** The node
already masks, the ring manufactures the markers itself, and a published number over a fabricated input is
the defect this repo ranks highest.

**The owner question: does a correctness repair wait for a stability bar?** The 338 recordings hold
published PAT numbers. Masking moves them, and the owner holds whether that cost lands now or after
the provenance run of section 3.

## 5 · Acceptance

- [ ] Section 3's bar lands before any census run that re-asks the default.
- [ ] The census reports the moved-foot provenance per recording, with `null` where no mask exists.
- [ ] The owner answers section 4, and the answer lands in this brief.
- [ ] Row `2026-12-01-the-pat-marker-mask-is-opt-in-after-the-full-census-failed` closes on that answer.
