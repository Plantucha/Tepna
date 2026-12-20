<!-- SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-12-19 · **Created:** 2026-12-11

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
A geometric bar cannot name the cause, and one probe measured why.

- A read of `rec.gap` at a foot index must round it, because `refineFeet` returns a fraction.
- An unrounded read refuses every beat, and `tools/pat-fiducial.mjs` records that same cost.
- On one synthetic finger recording, 9 of 100 rounded feet sat on a marked sample.
- The marked share there is 2.5 percent, so 9 of 100 reads as chance.
- The window from the previous foot to the next foot held a marked sample for 98 of 98 feet.
- One candidate bar reads noise, and the other saturates.

**The ring's markers are its own beat annotations, so they cannot referee the two legs.**
`markO2BeatMarkers` publishes one marked row per detected beat, as `beats`. That spike sits at the
beat, and it pulls the raw detector toward itself. Agreement with the ring's own markers therefore
favours the raw leg by construction.

**The bar is agreement with the H10 ECG, on the nights that carry both devices.** The ECG R-peak is
an independent fiducial, and the hold cannot reach it.

- Read the ring's feet under both legs, for every night that carries a ring export and an H10 export.
- Pair each foot to the preceding R-peak.
- Keep a pair whose offset falls between 100 and 400 ms.
- Section 3.1 supersedes that one window, because the window measured out.
- Report the offset median and IQR per night, per leg, beside the paired count.
- A constant offset carries the pulse transit, so the IQR decides and the median does not.
- The held leg WINS a night when its IQR falls below the raw leg's by one sample period or more.
- Report `null` for a night that pairs under 500 beats.
- Hold that night out of the share.
- The run PASSES the flip when the held leg wins at least two thirds of the scored nights.
- The run SHORTFALLS on a bare majority, and it FAILS below a majority.
- Section 3.2 supersedes the per-night margin, because the margin is coarser than the effect.
- Report the night count the run read, and never a count from this brief.
- Time each R-peak on the device counter axis, and never on `t0 + i/fs`.
- `tools/beat-correspondence.mjs` carries that axis today, through `--ecg-axis counter`.
- Row `2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock` holds why an index axis walks.
- An index-timed run reads that walk, and its IQR then says nothing about the hold.

**The flip stays the owner's call whatever the run reads.** This bar decides only whether the
evidence supports the recommendation below.

## 3.1 · The 100 to 400 ms window measured out, and the bar reads the whole lag set

**Section 3 pre-stated a 100 to 400 ms acceptance window, and one night refutes it.**
The window sits below the real foot-to-R lag on this corpus, so it keeps only a tail.

- One probe read 13157 R-peaks and 13035 paired feet on the night of 2026-08-14.
- The unwindowed lag there reads a median of 598 ms, with quartiles at 565 and 631 ms.
- The night's median RR interval is 1146 ms, so the whole lag distribution sits above 400 ms.
- The window kept 1657 of those 13035 pairs, and it cut all three quartiles out.
- An earlier windowed run read an IQR of 156 ms inside that 300 ms window.
- A bar whose keep rule cuts the measurement cannot grade the hold.

**The bar now scores the unwindowed lag set.** The lag to the preceding R-peak already sits
inside that night's own RR interval, so the window bought nothing. No constant in the bar comes
from the night it grades.

- Every other rule of section 3 stands.
- The IQR decides, one sample period sets the margin, and 500 pairs sets the floor.
- The 100 to 400 ms pair survives as a diagnostic share, under `diagWindowMs`.
- A reader can therefore weigh how much of each night the superseded window would hold.

## 3.2 · The corpus run, and why a night-level IQR cannot resolve the mask

**The bar ran over the whole upload tree, and it resolved nothing.** The run walked 102 directories
that hold both a ring export and an H10 export, and it paired 1658043 beats.

- The first run tied 94 of 99 scored nights.
- The raw leg took 4 of them, and the held leg took 1.
- The median absolute IQR difference across those nights reads 0.19 ms.
- Nights inside a 2 ms difference hold 91.9 percent of the set.
- The pre-stated margin is one sample period, near 7.94 ms at 126 Hz.

**Every night that did not tie carries an impossible IQR.** The five read 728, 2143, 41729, 50480
and 84856 ms, against a median RR near one second. `lagsToPrecedingR` bounds each lag by one RR
interval wherever the R train covers the foot. A gap in that train produces those numbers, so the
five nights that decided the bar decided it on a broken pairing.

- The tool now refuses a night whose either leg passes the night's own median RR.
- The guard reads no winner and it treats both legs alike, so it cannot favour one.
- The first run also reported `eligible` 99 with `excluded` 0, over 102 qualifying directories.
- An unreachable night now rides in the population, as an excluded row carrying its reason.

**The mask moves the feet an order of magnitude less than the margin.** One probe measured both
numbers on the night of 2026-08-14.

- The legs differ on 146 of 13035 feet, which reads 1.12 percent.
- A matched foot moves 0.67 ms at the median, against that 7.94 ms margin.
- The raw lag IQR there reads 65.98 ms, so 1 percent of the feet cannot shift it one sample.
- A relocation probe puts the floor on it: 100 relocated lags move the IQR 5.3 ms.
- The same probe relocates 200 lags, and the IQR then moves 14.8 ms.
- So the bar needs a change across near 1.5 percent of the feet before it reads one.
- A run of nothing but ties therefore reads `UNDERPOWERED`, and never `FAIL`.

**The first foot-diff measure counted its own grid.** It keyed each foot to a half-sample bucket,
and it read 34.9 percent of feet as different where the true figure is 1.12 percent. A shift under
one millisecond crosses a bucket edge for the feet that sit near one. The helper now matches each
foot to its nearest foot in the other leg.

**The final run reads FAIL, and the held leg never won a night.** The run read 102 candidate nights
from this branch, before the merge, and it scored 95 of them.

- The guards dropped 7 nights: two hold no pairing, one overlapped 12 min, and four broke the RR bound.
- The four RR refusals name their own median RR, at 1000, 1030, 1085 and 1184 ms.
- The scored nights tied 94 times, the raw leg took 1, and the held leg took 0.
- The run paired 1612911 beats, at a median of 18862 per night.
- A matched foot moves 0.69 ms at the median, across a 0.52 to 0.73 ms range.
- The legs differ on 1.68 percent of feet at the median, inside a 0 to 10.4 percent range.
- The raw lag IQR reads 38.2 ms at the median, and 9.3 to 728 ms across the nights.
- The nightly median RR reads 1131 ms, so the 728 ms IQR night sits just inside the bound.

**An earlier draft read a tie sweep as `UNDERPOWERED`, and this run refutes that rule.** One night of
95 went to the raw leg, so that single night would have flipped the status. The criterion is
one-sided: it asks whether the hold wins two thirds, and a held share of 0 answers it. So the status
reads FAIL, the reason carries the tie count, and section 3.3 holds the instrument that can resolve
the effect.

**The night IQR carries a sawtooth, and the fleet measured that years of nights ago.** Brief
`PAT-SAWTOOTH-ANSWERS-THE-130MS-2026-08-10-BRIEF.md` reads the ECG-to-foot offset as a sawtooth of
peak-to-peak near one RR interval, 821 to 1162 ms over 10 box nights.

- That ramp fills any fixed window evenly, which is why section 3's window read as noise.
- The ramp also sets the night IQR, so a 0.67 ms foot shift cannot show through it.
- A paired difference on one beat cancels the ramp, because both legs read that same beat.
- Memory note `pat-sd-is-the-window` holds the same measurement, and section 3.3 acts on it.

**The fleet's own censuses asked three things of the instrument, and each one is a published set.**
A new tool joins those sets, or the gate reds.

- The corpus census asks for a population report, so the tool snapshots the offer twice.
- The PAT census asks which axis times the R peaks, so the tool pins the counter axis.
- The filename census reads the writer, so the ring pattern names `_PPG.txt` alone.
- The adoption ledger holds the one `git rev-parse` child, which stamps both verdicts.

## 3.3 · The pre-stated bar for the next attempt, and it compares the legs beat by beat

**The two legs share nearly every beat, so a paired test holds the power two IQRs throw away.**
Section 3 compared two distributions, and 1 percent of the feet cannot move either one.

- Match each held foot to a raw foot inside half a sample period.
- Take the signed change of the lag to the preceding R-peak, per matched foot.
- Count the matched feet whose lag moves toward the night's median lag.
- A night favours the hold when that share passes a half, at a two-sided binomial p under 0.001.
- Report the matched count, the share and the median signed change, per night.
- Weigh the one-leg feet apart, on the distance from each foot's lag to the night's median lag.
- A held-only foot reads as credible inside the night's central half of the lags.
- The corpus bar stays two thirds of the scored nights, as section 3 pre-stated.
- The RR guard, the 500-pair floor and the counter axis all stand unchanged.
- Report the night count the run read, and never a count from this brief.

## 3.4 · What the paired bar read, over 102 nights

**The paired bar resolves what the night IQR could not, and it does not favour the hold.** The run
walked 102 directories and scored 95 nights, over 499 hours of paired overlap. It reads FAIL: the hold
wins 3 nights, the raw leg wins 19, and 73 tie. Section 3's bar read 94 ties of 95, so the paired form
moves 22 nights off the tie at p under 0.001.

**The mask shifts almost every foot, by a near-constant amount.** The run matched 1593595 feet, and
1592282 of them changed place — a share of 0.9992. Each night's median signed change sits between
-0.73 and -0.52 ms, and the corpus median is -0.68 ms. So the hold times each foot about two thirds of
a millisecond earlier, against a median R-to-foot lag of 482 ms. That shift is 0.14 percent of the lag.

**A near-constant shift cannot sharpen a lag set, and the sign test prices it as a small cost.** The
toward share is 0.4929 over 1592281 moved feet, and the night shares run from 0.4478 to 0.5195. No
night re-times its beats toward its own median lag, so the 19 raw-favouring nights read the shift
itself and not a repair.

**The one-leg arm points the other way, and it points hard.** The hold found 19616 feet the raw leg
missed, and 5172 of those sit inside the night's central half — 26.4 percent. The raw leg found 19575
feet the hold missed, and 3286 sit inside it — 16.8 percent. On 76 of the 92 nights that hold both
kinds, the held-only feet read more credible.

**The seven unscored nights each name their reason.** Four fell to the RR guard, two hold no ring PPG
export beside an H10 export, and one overlapped under the 20-minute floor. The gate verdict carries
every night row, so a reader can re-read any single night.

**So the stability bar answers at last, and it prices the repair at 0.68 ms per foot.** The
recommendation of section 4 stands, because the ring manufactures the marker rows itself. The bar adds
two facts for the owner. The hold costs 0.14 percent of the lag on the matched feet, and it finds the
better extra feet.

## 4 · The recommendation and the one owner question

**Recommendation: mask by default, and keep `holdGaps: false` as the explicit opt-out.** The node
already masks, the ring manufactures the markers itself, and a published number over a fabricated input is
the defect this repo ranks highest.

**The owner question: does a correctness repair wait for a stability bar?** The 338 recordings hold
published PAT numbers. Masking moves them, and the owner holds whether that cost lands now or after
the provenance run of section 3.

## 5 · Acceptance

- [x] Section 3's bar lands before any census run that re-asks the default.
- [x] The run reports the offset IQR per night and per leg, with `null` under 500 pairs.
- [x] Section 4 answers under CLAUDE.md section 7, as decision #14808, and section 6 lands it.
- [x] Row `2026-12-01-the-pat-marker-mask-is-opt-in-after-the-full-census-failed` closes on that answer.
- [x] Section 3.3's paired bar lands, and it reads the corpus.

## 6 · The answer, and what it changes

**Decision #14808 (Heron, 2026-12-11) flips the default.** The PAT foot legs mask the ring `156`
marker rows, and an explicit `holdGaps: false` is the opt-out. CLAUDE.md section 7 governs this one:
the brief held a recommendation, and the owner keeps the overrule.

- Section 3's gate opens. The row asked for a pre-statement and a census, and sections 3.3 and 3.4 carry both.
- The pre-stated bar FAILED the flip. The hold won 3 nights, the raw leg won 19, and 73 tied.
- That bar reads the lag set, so it prices the repair and cannot referee it.
- Rule absence-is-null decides instead, because the ring writes the marker rows itself.
- The mask moves a matched foot -0.68 ms at the median, which reads 0.14 percent of the 482 ms lag.
- The hold finds the better extra feet, at 26.4 percent inside the night central half.
- Raw places 16.8 percent of its extra feet there.

**What the flip touches.** One default moves at `pat-feasibility-worker.js`, and the three ported
copies follow it. The `holdGaps` block of `tests/dex-tests.js` pins the new default, so a reader sees
the held leg under a bare call. Some 338 ring recordings carry PAT numbers from earlier runs, and the
mask moves each matched foot about two thirds of a millisecond.

**What the flip does not touch.** `tools/pat-mask-census.mjs` names both legs, so it reads the same
two legs as before. Any caller that studies the marker rows themselves asks for the raw leg by name.

**Correction (2026-12-17, Osprey).** The sentence about the census was false from 2026-12-11 to
2026-12-17. The tool named the held leg only, and its raw leg was a bare call. So the flip gave it two
held legs, and it could not see a move. On one sample of 24 recordings it judged 0 of 5 past the bar.
The corrected tool names both legs and judged 4 of 5 on the same sample. The census of 2026-12-01 ran
before the flip, so its result stands.

VERIFIED-BY tests/dex-tests.js#PAT worker — both legs EXECUTE at sub-sample positions on the measured axis
