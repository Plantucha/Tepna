<!--
  COMBINATOR-2026-11-14-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS (the table of heart rate and breathing rate is BUILT, §7 gives the noise of each source over the box nights. The stamped score against the CPAP rate ran once and gave SHORTFALL. §8 gives the noise by motion state. §9 gives limits for heart-rate variability. The later phases stay open.) · **Created:** 2026-11-14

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
| sleep stage | ECG today, EEG later | the EEG corner waits for EEGDex |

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
- [ ] Phase 3: PAT, HRV and events. HRV is built, §9, 2026-12-19. PAT and events stay open.
- [ ] Phase 4: the EEG corner, after EEGDex ships.

## 6 · Questions that phase 1 answered

- **A page or a tool?** A tool, `tools/combinator.mjs`. It stays off the bundle spine.
- **Which grid?** Five minutes of the wall clock, the epoch of the signal-quality table. A source gives a value
  only when it covers 80 % of the window.

## 7 · The noise of each source over the box nights (2026-12-19, Heron)

The population is the archive from 2026-11-25 to 2026-12-18: each night with H10 ECG, H10 acceleration, Verity
pulse and ring pulse. That gives 24 nights, and none of them holds CPAP data. The pair differences of all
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

| 22 of 24 nights, 1458 windows | error of RMSSD | ratio to the ECG | error of SDNN | ratio to the ECG |
|---|---|---|---|---|
| H10 ECG | up to 19 % [16, 21] | 1 | up to 13 % [11, 14] | 1 |
| Verity pulse | 4 to 20 % [17, 22] | 0.93 [0.89, 0.96] | 8 to 15 % [13, 17] | 1.00 [0.98, 1.02] |
| ring pulse | 17 to 26 % [23, 28] | 1.17 [1.11, 1.22] | 14 to 19 % [16, 21] | 1.03 [1.00, 1.05] |

The brackets hold the 95 % interval of the upper limit or of the ratio, over whole nights drawn again. Still and
moved windows give the same picture: each limit stays within 3 points, and the intervals overlap.

**A few windows carry the spread.** The table gives each pair, each night less its own median.

| pair | RMSSD spread | robust spread | more than 0.3 low | more than 0.3 high |
|---|---|---|---|---|
| Verity less ECG | 21 % | 9 % | 13 % | 1 % |
| ring less ECG | 26 % | 18 % | 12 % | 9 % |
| ring less Verity | 18 % | 12 % | 2 % | 7 % |

In 185 windows the ECG RMSSD reads more than 0.3 above the Verity, and in 133 of them it also does so above the ring.
A look at the beats of six nights points
to one cause. The ECG detector puts a single R peak off by about 100 ms, so one interval reads long and the next reads short.
The pulse beats on both sides stay regular. This happens on 0.7 % of the paired beats, and ECGDex flags 29 %
of those as replaced. RMSSD squares each step, so two or three such beats change a window.

**What it says**
- SDNN agrees between all three sources within 3 % on average. RMSSD does not: the ring reads 17 % high and the
  Verity 7 % low.
- The ECG is not the best source in every window. Its upper limit holds these displaced peaks.
- The ring carries the largest error of the three for both statistics.

**Limits**
- One person gives all nights, and a night counts only with 24 common windows.
- The look at the beats used a script outside the repository. It matched beats by time, and it counted a beat when its
  delay left the delay of both neighbours by more than 40 ms.
- The cause of a displaced peak stays open. The signal near those peaks holds swings as large as an R peak, at the
  wrong place and at the expected one.
- PAT and events, the other parts of phase 3, stay open.
