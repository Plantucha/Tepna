<!--
  COMBINATOR-2026-11-14-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS (the table of heart rate and breathing rate is BUILT, §7 gives the noise of each source over the box nights. The stamped score against the CPAP rate ran once and gave SHORTFALL. §8 gives the noise by motion state, and §9 and §10 give limits for heart-rate variability and the pulse arrival time. §11 gives the events to the Integrator. The EEG corner stays open.) · **Created:** 2026-11-14

# Combinator — raw signals in, one table of quantities with σ out

Owner idea, 2026-11-14. The Combinator reads every raw signal of a night through the DSP engines.
It finds what each signal misses, measures the σ of each sensor per window and per night, and
combines the sources of each quantity. The Integrator reads node JSON exports; the Combinator
reads raw streams. This brief depends on `SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md`.

## 1 · Prior work this brief builds on

| what | where |
|---|---|
| three-corner hat over multi-window trios, per-device σ, negative-variance checks | `sigma-no-reference-analysis.js` |
| fused-weight hat | `sensor-trio-worker.js`, `TCH-FUSED-ROBUST-HAT-2026-07-14` |
| σ window derivation | `tools/derive-sigma-window.mjs`, `docs/SIGMA-WINDOW-DERIVATION.md` |
| Verity σ corner | `briefs/VERITY-SIGMA-CORNER-BRIEF.md` |
| derived quantities across sensors | `MULTI-SENSOR-DERIVATIONS-2026-07-16-BRIEF.md` and its 2026-07-18 follow-ups |
| PPG channel combination, fit half and eval half | `tools/ppg-channel-combination.mjs` |
| one timebase for every device | `clock.js` `DexClock.hostAxis` |
| absence spans | the RUNS sidecars (`PPG-ABSENCE-AS-VALUE`) |

## 2 · Pipeline

1. Alignment. Put every stream on the host axis. Measure the lag of each pair before any
   comparison. A σ over misaligned streams measures the lag, not the sensor.
2. Coverage map. Mark each quantity per window as measured, derived, absent or refused, from the
   signal-quality table. An absent window is `null`, never a fill.
3. σ per window and per night, and σ against averaging time. Run the Allan deviation on the
   pairwise DIFFERENCES between sensors, never on one sensor's series alone. The physiology
   cancels in a difference, so the curve describes the sensors, not the sleep. The existing
   `integrator-tch.js` `allanTriplet` already does this split. The curve also sets the window
   length: the window sits where the curve is lowest.
   Use the three-corner hat where three independent sources exist.
   Use an N-corner hat with a covariance term where errors correlate, because two optical sensors
   on one wrist share motion error and break the plain hat.
4. Combination. Weight each source by inverse variance and remove its Bland–Altman bias first.
   When two sources disagree past their joint limits, flag the window. Never average the
   disagreement away.
5. Conditioning. Report σ by motion state and by sleep stage, because one night σ hides a
   sensor that fails only while the sleeper moves.
6. The quantity table. One row per quantity, one column per source, plus the combined value, its
   σ and its evidence badge.

## 3 · Quantities

| quantity | sources | note |
|---|---|---|
| heart rate | ECG, PPG (Verity, O2Ring) | HR from raw streams only (CLAUDE.md "Honest HR") |
| breathing rate | CPAP flow, ECG-derived, PPG-derived, ACC | CPAP flow is the measured corner |
| SpO₂ | O2Ring only | single source: σ reads `null`, reason `single-source` |
| pulse arrival time | ECG + PPG | a derived quantity with its own σ |
| HRV | ECG, PPG | ECG is the measured corner |
| apnea and hypopnea events | CPAP, SpO₂, HR | events, not a σ |
| posture and movement | ACC (H10, Verity, O2Ring) | |
| sleep stage | ECG today, EEG later | the EEG corner is not built: `tools/combinator.mjs` reads no EEG |

## 4 · Boundaries

- The Integrator keeps event fusion over exports. The Combinator owns per-window quantities from
  raw streams. Neither re-implements the other.
- The Combinator is a streaming Node tool. It holds one night at a time and stays under the 8 GB
  memory rule.
- The Combinator emits a `tepna.verdict/1` object for each σ claim, with the population and the
  pre-stated window.
- Per-night values stay off the public repo.

## 5 · Phases

- [x] Phase 0: the signal-quality table exists on ECGDex and PpgDex.
- [x] Phase 1: HR and breathing rate, three-corner and N-corner hat, quantity table for one night.
      `tools/combinator.mjs --night`, 2026-12-19.
- [x] Phase 2: the same over the tri-device nights of the box, with σ by motion state. §7 and §8, 2026-12-19.
- [x] Phase 3: PAT, HRV and events. HRV is built, §9, 2026-12-19. PAT is built, §10, 2026-12-21.
      Events go to the Integrator, §11, 2026-12-21.
- [ ] Phase 4: the EEG corner, after EEGDex ships. The bundle shipped on 2026-11-15 (#5043), so that
      condition is met. `tools/combinator.mjs` reads no EEG yet.

## 6 · Questions that phase 1 answered

- **A page or a tool?** A tool, `tools/combinator.mjs`. It stays off the bundle spine.
- **Which grid?** Five minutes of the wall clock, the epoch of the signal-quality table. A source gives a value
  only when it covers 80 % of the window.

## 7 · The noise of each source over the box nights (2026-12-19, Heron)

The population is the archive from 2026-11-25 to 2026-12-18: each night with H10 ECG, H10 acceleration, Verity
pulse and ring pulse. That gives 24 nights, and the run read no CPAP data. The pair differences of all
nights pool into one hat. The interval resamples whole nights. The figures come from the R-peak detector of PR 8266.
The earlier detector gave each σ of these two tables within 0.10 of the value here.

| heart rate, 22 nights | σ, bpm | 95 % interval | weight |
|---|---|---|---|
| H10 ECG | 0.15 | 0.08 to 0.20 | 0.66 |
| Verity pulse | 0.24 | 0.20 to 0.28 | 0.27 |
| ring pulse | 0.49 | 0.29 to 0.70 | 0.06 |
| combined | 0.13 | | |

| breathing rate, 24 nights | σ, breaths per minute | 95 % interval | weight |
|---|---|---|---|
| chest acceleration | 0.83 | 0.58 to 1.04 | 0.80 |
| Verity beat timing | 2.59 | 2.33 to 2.79 | 0.05 |
| ring beat timing | 2.85 | 2.65 to 3.03 | 0.05 |
| ECG beat timing | 2.90 | 2.69 to 3.05 | 0.03 |
| ECG amplitude | 2.96 | 2.65 to 3.24 | 0.06 |
| combined | 0.75 | | |

**What it says**
- For heart rate the ECG is the best source, and each other source adds a little.
- For breathing rate the chest acceleration carries the answer. The other four err by three to four times as much.
- The combination states 0.75 against 0.83 for the chest acceleration alone. That gain is smaller than the interval.

**Limits**
- The hat sees errors only where two sources differ. An error that all sources share stays invisible, so each σ is
  a lower limit. Every source here reads the same body, and no outside reference enters.
- The hat declares each pair of beat-timing sources, because they read one modulation of one heart. It does not
  declare the ECG amplitude.
- Two of the 24 nights gave no pair difference for heart rate.
- **Correction, 2026-12-22:** this section said that none of the 24 nights holds CPAP data. That was wrong. The
  archive holds the CPAP flow for 23 of them, in its own folder tree. No figure here changes.
- One person wore one device of each kind.
- One night alone often gives the best source a negative variance. Such a night gets no combined value, because a
  table without its best source looks complete and reads worse.

**The score against the CPAP rate.** It ran once on 2026-12-19, from a plan with time stamps that stood before any
score. The status is SHORTFALL, and the plan expected it. The criterion was a one-sided sign test, p of 0.05 or
less: the combined rate errs less than the best single source on more nights than chance gives. It
read the beats of the earlier detector. The figures stay private.

**What follows from it.** A breathing rate takes the chest acceleration where it exists. The combined rate does not
go to a surface. The heart rate table has no outside reference yet, so its gain is a statement of the hat alone.

## 8 · The noise of each source by motion (2026-12-19, Heron)

The population is the same 24 box nights. MotionDex gives each 30 s epoch of the chest acceleration a state, and
one moving epoch makes a window of 5 minutes `moved`. A night counts when both states hold 24 windows or more.
The interval belongs to the difference of the two variances, and it resamples whole nights.

| heart rate, 8 nights | σ still, bpm | σ moved, bpm | variance, moved less still | 95 % interval |
|---|---|---|---|---|
| H10 ECG | 0.14 | 0.22 | 0.03 | -0.01 to 0.06 |
| Verity pulse | 0.03 | 0.31 | 0.10 | 0.07 to 0.12 |
| ring pulse | 0.54 | 0.59 | 0.06 | -0.03 to 0.19 |

| breathing rate, 8 nights | σ still, breaths per minute | σ moved | variance, moved less still | 95 % interval |
|---|---|---|---|---|
| chest acceleration | 1.11 | 0.87 | -0.48 | -2.05 to 0.62 |
| ECG beat timing | 2.74 | 3.26 | 3.11 | 1.31 to 4.71 |
| ECG amplitude | 2.24 | 3.28 | 5.75 | 3.07 to 8.87 |
| Verity beat timing | 2.82 | 2.94 | 0.71 | -1.83 to 3.59 |
| ring beat timing | 2.61 | 3.34 | 4.37 | 2.45 to 6.67 |

**What it says**
- For heart rate the Verity errs more when the sleeper moves. The intervals of the ECG and the ring hold 0, so the
  data does not decide these two. With the earlier detector, 6 nights counted and the ECG interval stayed above 0.
- For breathing rate three of the five sources err more in movement: both ECG sources and the ring.
- The data does not decide the chest acceleration or the Verity beat timing, because each interval holds 0.

**Limits**
- Most nights drop out, because few nights hold 24 windows of each state. Eight nights of one person make
  a small sample.
- The motion state comes from the same sensor as the chest breathing rate. So that row is not independent of the
  split.
- A source that errs more in movement could earn a weight per state. No code does that yet, and these counts are
  too small to set such weights.

**A fault on the way.** The first run gave no motion state on any night. The tool read the unit of the
acceleration from a field that the parser does not write, and it dropped the reason of the refusal. The tool now
reads the right field and prints the reason. The breathing rates of all 24 nights stayed byte-identical.

## 9 · Heart-rate variability: limits and no σ (2026-12-19, Heron)

The tool gives RMSSD and SDNN per window of 5 minutes from the ECG, the Verity and the ring. Each value is a natural
logarithm, so an error reads as a share of the value. The beats come from the shipped engines, and all three sources
go through one statistic. A beat that an engine replaced takes no part.

**Why no σ.** A pulse wave varies in its travel time, and both pulse sources carry that variation. So the Verity and
the ring share an error, and three sources with one shared error have no unique solution. The shared part cannot be
negative, so the pairs still give limits: an upper one for each source, and a lower one for the two pulse sources.

| 22 of 24 nights, 1519 windows | error of RMSSD | ratio to the ECG | error of SDNN | ratio to the ECG |
|---|---|---|---|---|
| H10 ECG | up to 12 % [10, 13] | 1 | up to 12 % [10, 14] | 1 |
| Verity pulse | 3 to 12 % [10, 14] | 1.01 [0.99, 1.03] | 7 to 14 % [12, 16] | 1.02 [1.00, 1.03] |
| ring pulse | 18 to 22 % [19, 24] | 1.27 [1.22, 1.33] | 15 to 19 % [17, 22] | 1.04 [1.02, 1.05] |

The brackets hold the 95 % interval of the upper limit or of the ratio, over whole nights drawn again. Still and
moved windows give the same picture: each limit stays within 4 points, and the intervals overlap.

**The first run found a fault in the detector.** The ECG detector put single R peaks off by about 100 ms, so one
interval read long and the next read short. PR 8261 takes such a pair out of the normal-to-normal series. PR 8266
repairs the search that put the peak there. The table gives each pair before and after the two changes, each night
less its own median.

| pair, RMSSD | spread, before → after | robust spread | more than 0.3 low | more than 0.3 high |
|---|---|---|---|---|
| Verity less ECG | 21 → 13 % | 9 → 4 % | 13 → 5 % | 1 → 1 % |
| ring less ECG | 26 → 22 % | 18 → 15 % | 12 → 5 % | 9 → 8 % |
| ring less Verity | 18 → 19 % | 12 → 12 % | 2 → 2 % | 7 → 7 % |

The two pairs with the ECG moved, and the pair without it did not. So the error sat in the ECG beats. Before, the
upper limit of the ECG was 19 %, and the Verity read 7 % low.

In 70 of 1519 windows the ECG RMSSD still reads more than 0.3 above the Verity, and in 48 of them also above the
ring. Before, the counts were 185 and 133 of 1458.

**What it says**
- The ECG and the Verity agree on RMSSD within 1 % on average, and on SDNN within 2 %.
- The ring reads RMSSD 27 % high and SDNN 4 % high. It carries the largest error of the three for both.
- The ECG is not the best source in every window, because some displaced peaks stay.

**Limits**
- One person gives all nights, and a night counts only with 24 common windows.
- The two changes of the detector came from a look at some of these nights. The test of PR 8266 used other nights.
- PAT has its own section, §10. §11 gives the events, the last part of phase 3, to the Integrator.

## 10 · Pulse arrival time: limits and no σ (2026-12-21, Heron)

`node tools/combinator.mjs --pat DIR` gives the delay from the H10 R peak to the Verity foot, per 5-min window.
Each stream goes on the host clock through its own radio delay floor (`tools/pat-floor-delay.mjs`). A unit is one
H10 connection and one Verity connection that overlap for 30 min or more.

One pair of sources gives no spare equation, so no hat and no σ. Two limits bracket the error of one window:

- **Lower:** the standard error of the window median, 1.2533 × 1.4826 × beat MAD / √beats. An error that all
  beats of a window share stays out of it.
- **Upper:** the Allan deviation of the window series at one window. A slow change of the body adds to it, so the
  true error of a window is not larger.

The criteria stood on the work thread of the board (entry 18187) before the first run. PASS needs a median upper
limit of 10 ms or less over 20 units or more. Limits that cross in more than 10 % of the units give UNKNOWN.

**Result over the archive of the box: `combinator-pat-limits` PASS.**

| figure | value |
|---|---|
| units with both limits | 48 of 48 |
| units whose limits cross | 0 |
| lower limit, median over units | 0.4 ms |
| upper limit, median over units | 3.8 ms |
| Allan deviation at 1, 2, 4 and 8 windows | 3.8 · 4.3 · 4.8 · 5.5 ms |

The archive nights that gave no unit, with the reason: 85 have no floor line for both devices. 15 hold no
ECG and PPG captures together, and in 2 no pair of connections overlaps for 30 min.

**What it says**
- One 5-min window reads the pulse arrival time with an error of 3.8 ms or less in the median unit.
- The Allan deviation grows with the step, so the window-to-window movement holds a slow change of the body.
- The lower limit sits ten times below the upper. Errors that beats share, or the body, make the rest.

**Limits**
- The window error says nothing about the level. The difference of the two radio floors is a constant inside each
  delay, so the absolute level waits on the `pat-floor-band` gate of `tools/pat-floor-delay.mjs`.
- The ring carries no device counter, so no floor line places its feet. It gives no pulse arrival time
  (`no-device-counter`).
- One person gives all units.

## 11 · Events: the Integrator owns them (2026-12-21, Heron)

The Combinator builds no event table. §4 gives event fusion over exports to the Integrator, and the Combinator
owns per-window quantities from raw streams. The decision stood on the work thread of the board (entry 18212).

- CPAPDex emits `apnea`, `hypopnea` and `rera` on the bus, with `meta.class` and `meta.durSec`
  (`docs/EVENT-LEXICON.md`).
- `FUSION-REPORTS-2026-10-11-BRIEF.md` §2a measured the CPAP and SpO₂ coupling on 2026-12-19. No archived night
  holds enough of both event types for its own chance level, so the pooled `tools/cpap-oxy-couple.mjs` stays the
  report.
- An event table here would copy the Integrator and the coupling tool, against §4.
