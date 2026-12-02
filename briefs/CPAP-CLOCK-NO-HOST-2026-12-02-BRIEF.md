<!-- SPDX-License-Identifier: Apache-2.0 -->
**Status:** IN-PROGRESS — 2026-12-02 (the first unit holds a measured score, verified 2026-12-02; the later units stay open) · **Created:** 2026-12-02

**Follows:** `CPAP-CLOCK-CONSUMER-2026-11-28-BRIEF.md`, `POOLED-CLOCK-FIT-2026-07-31-BRIEF.md`, `CPAP-SA2-OXIMETRY-SOURCE-2026-08-01-BRIEF.md` · **Affects:** `analysis/cpap_no_host_clock_2026-12-02.json`

# The CPAP clock with no capture host

## The question

The owner asked for a CPAP clock fit that needs no vigil: the O2Ring and the CPAP card alone. Every
offset the suite trusts today comes from the box, as `Tepna_CPAPCLOCK.json` beside the night's EDFs
(`CPAP-CLOCK-CONSUMER`). A night harvested without the box carries no offset at all.

This brief scores what the two devices can recover on their own. It scores against measured truth,
which is new: `POOLED-CLOCK-FIT` had to use between-night agreement as its only accuracy
measure, because no reference clock existed then. 90 companion nights now carry one.

## The truth set

323 companion files sit under `/mnt/nas/vigil-archive/captures/cpap/DATALOG`. 90 of them carry an
`offsetSec`; 57 hold a PPS stratum-1 host sync and 33 are host-relative. The window runs 2026-08-25 to
2026-11-30. The sign is the contract's: `offsetSec = deviceEpochS - hostEpochS`.

The offsets run 1276.0 s to 1306.9 s. A Theil-Sen line fits them at 0.3101 s/day with a residual sd of
0.73 s and no step. So the offset travels about 30 s across the whole 97-day window.

**That 30 s is the number every method below has to beat.** It is the entire quantity in play.

The CPAP side is the real CPAPDex over all 323 day folders (`tools/cpap-corpus.mjs`: 6809 events, 0
problems). Every export reads `clockAlignment.rung: none`, so no method saw a corrected clock. The ring
side is the real OxyDex over the truth nights' `*_SPO2.csv` files: 136 sessions, of which 29 carry 5 or
more desaturations.

## Unit 1 — the three methods, scored (DONE 2026-12-02)

- [x] Score SA2 against the ring's SpO₂.
- [x] Score the CPAP's events against the ring's desaturations.
- [x] Score mask on and off against ring wear, as a bound.
- [x] Write the aggregates to `analysis/cpap_no_host_clock_2026-12-02.json`, and the per-night tables
      to the gitignored `analysis/local/`.

### Method A · SA2 against ring SpO₂ — UNAVAILABLE, lock coverage 0 of 87

The wired oximeter was not attached. I read all 386 distinct `SA2.edf` basenames across both corpus
roots, 0 unreadable. Exactly one file carries real saturations, 2.50 h in total, and it falls
before the truth window opens. Every other SA2 channel holds the constant −1 no-sensor fill
over a full-length, well-formed file.

The error is `null` with reason `no-wired-oximeter-in-window`, and never a zero (§∅).
`tools/cpap-sa2-agreement.mjs:172` already documents the same thing, so this leg confirms the shipped
tool rather than finding anything new. It also settles the method: a duration-based coverage number
makes SA2 look plentiful, at a median 6.4 h per file, and the channel carries nothing.

### Method B · CPAP events against ring desaturations — lock coverage 14 of 90

The instrument is the Integrator's own `estimateEventLag`, at its shipped lock floor
(`peakOverFloor` ≥ 3, hits ≥ 5), over ±3600 s at a 5 s step and a 60 s match window.

| floor | locked | signed median | absolute median | worst | within 120 s |
|---|---|---|---|---|---|
| `peakOverFloor` ≥ 3 | 14 of 90 | −47.5 s | 60.5 s | 1775 s | 9 of 14 |
| `peakOverFloor` ≥ 8 | 9 of 90 | −44.5 s | 44.5 s | 243 s | 7 of 9 |

Raising the floor buys away the gross failures and costs a third of the coverage. The 29 ring sessions
that carry 5 or more desaturations are what caps the coverage: the method cannot run on a quiet night.

### Method C · mask on and off against ring wear — bound coverage 59 of 90

The therapy span and the wear span bracket the offset:
`offsetSec ∈ [maskEnd − wearEnd, maskStart − wearStart]`. The bound's width is the wear span minus the
mask span, so the premise is containment.

| statistic | value |
|---|---|
| nights with a bound | 59 of 90 (30 carry none, because therapy ran longer than wear) |
| bound width | median 96 s, 30 s at the 10th percentile, worst 3042 s |
| bounds that contain the truth | 32 of 59 |
| midpoint error | signed median −19.9 s, absolute median 55.2 s |
| midpoint error, bounds ≤ 120 s wide | n = 32, absolute median 33.8 s |

The width tells us something the owner's habit explains: the mask and the ring go on together, so the
bound is often tens of seconds wide. The containment column tells us the premise is not safe to
assert — 27 of 59 bounds exclude the truth, so this is a point estimate wearing a bound's clothes.

**One honest limit.** The integer-hour part of the bound came from the companion's `deviceZoneMin` and
`hostZoneMin`, so that term is not blind. A blind run must resolve the hour itself. A bound 96 s wide
does resolve it against a ±1 h prior, and I did not measure that step.

## The two findings that decide what comes next

**1. The two working methods share one negative bias.** Method B reads −47.5 s, method C −19.9 s, and
method C's 13 tightest nights −33.6 s. Remove that one constant from the tight subset and the residual
falls to a 13.7 s absolute median at a 27.3 s sd. Two unrelated estimators with one sign point at one
cause. The host stamps the ring at BLE arrival, and that arrival runs late by this order.

**2. Every method's error exceeds the whole drift.** The per-night errors run 34 s to 60 s. The drift
is 30 s across 97 days. So no method here measures the drift. All three pin the regime to about a
minute, which catches an hour-sized step at once and pairs events at a 60 s tolerance.

That minute is the honest ceiling of a no-host fit, as measured here.

## Unit 2 — score the pooled fit against the same truth (PROPOSED)

`fitClockOffsetPooled` (`integrator-dsp.js`, `POOLED-CLOCK-FIT-2026-07-31`) is the shipped instrument
with the best prior, and unit 1 did not test it. It anchors on the CPAP's own `_EVE.edf` scoring, pools
every wearable responder channel at one candidate lag, and carries an in-run permutation null. Its
calibration reports 22 confident nights of 36 at a 15 s support and a 17 s cross-night MAD
(`POOLED-CLOCK-FIT-FOLLOWUPS` §5).

Those numbers come from between-night agreement, never from a reference clock. The 90 truth nights can
now score it directly.

- [ ] Run `fitClockOffsetPooled` over the 90 truth nights and report error, confidence coverage and n.
- [ ] Check whether its own confidence flag predicts its error.
- [ ] Say whether it beats the 30 s drift. Nothing below that threshold replaces the companion.

## Unit 3 — remove the ring's arrival lag (PROPOSED)

The capture already writes the sidecars that carry the lag. `*_PMDARRIVAL.csv` holds `first_sensor_ns`
beside each `Phone timestamp`, and `*_RTCLOG.csv` holds `rtc_offset_s`. That is a second clock on the
ring, so `DexClock.hostAxis` is the instrument and no node may hand-roll the correction (§🔒.7).

- [ ] Read `independent` first, and never a near-zero ppm (§🔒.7).
- [ ] Re-run methods B and C on the corrected host axis.
- [ ] Report whether the shared bias of finding 1 falls away.

## What this brief does NOT propose

**A leak-burst against motion signal, the question this study had to decide.** It would have to
beat the 34 s that the mask-and-wear bracket already gives for nothing, and even at 10 s it still could
not see a 0.31 s/day drift. Units 2 and 3 cost far less and have better priors. Build the new signal
only if both fail.

## Acceptance

- [x] Unit 1 scores each of the three methods with its error in seconds, its coverage and its n.
- [x] The aggregates and the rebuild recipe sit in `analysis/cpap_no_host_clock_2026-12-02.json`.
- [x] The per-night tables stay local, under the gitignored `analysis/local/`.
- [x] No leg reads a corrected CPAP clock, and the brief says where truth leaked into method C.
- [ ] Unit 2 scores the pooled fit against the same 90 nights.
- [ ] Unit 3 reports whether the arrival lag explains the shared bias.
