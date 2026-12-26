<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** PROPOSED (core BUILT, remainder owner-gated — verified 2026-12-26: three of five boxes are done, and #8184 records the START factor. The box streams no gyro, so one gyro START waits for the owner. Then the owner reads the winner.) · **Created:** 2026-12-11

# Gyro scale — cross-calibrate each publisher against its own accelerometer

## 1 · The question

**Two publishers put different dps on one raw gyro count.** Our decoder `axis_scale` in
`capture-host/polar_pmd.py` applies `range / 2^(bits-1)`. That rule reads 61.035 mdps per LSB at range
2000, and 7.629 mdps at range 250. Polar Sensor Logger exports of the same device model quantize at
8.5695 mdps per LSB. No range Polar offers divides into that step by our rule, so only one publisher
can be right. Row `2026-12-09-no-polar-range-over-2-to-the-15-explains-the-vendor-gyro-step` logged the
disagreement and named no winner.

**One vendor file carries the step directly.** The minimum positive difference between its distinct
magnitudes reads 0.0085695 dps, and 5304 of 5304 values divide by that step to within 2 percent of an
integer (measured 2026-12-11, 1768 rows, three axes). The same test rejects all four of our rule's
steps on that file, at 180 to 214 values of 5304.

**The corpus answers the question without new hardware.** Each gyro file pairs with an accelerometer
file from the same session: 731 pairs, 34 vendor and 697 box (measured 2026-12-11 over
`/srv/data/tepna-corpus/uploads`). Gravity gives the accelerometer an absolute direction, so the
rotation of that direction measures the same rate the gyro reports. A publisher whose scale is wrong
by a factor reads that factor back.

## 2 · The pre-stated bar

**The oracle `tools/gyro-scale-oracle.mjs` decides, and this section states its bar before any run.**

**A unit is one session.** A session is one gyro file plus the accelerometer file whose filename stamp
matches, in the same directory.

**Each session declares its own class from its own bytes.** The class is the session's gyro step, taken
as the minimum positive difference between distinct magnitudes, matched to a known step within 2
percent. Three classes exist: `0.0610352` for our rule at range 2000, `0.0076294` for our rule at range
250, and `0.0085695` for the vendor step. A session that matches none reads `step-unknown` and leaves
the comparison.

**The statistic is a ratio of two rates.** For each consecutive accelerometer pair, the accelerometer
rate is the angle between the two unit vectors divided by the interval. The gyro rate is the
interpolated gyro vector's component perpendicular to that unit vector. The session slope is the median
of accelerometer rate over gyro rate across kept pairs.

**A pair survives four gates.** The accelerometer magnitude stays within 10 percent of the session
median. Both the accelerometer interval and the gyro bracket fall under 2.5 nominal periods. The
accelerometer rate reaches 20 dps. The gyro rate exceeds zero.

**A session is eligible at 200 kept pairs.** A session under that floor reads `underpowered` and leaves
the comparison, counted as excluded.

**Each class earns one verdict.** PASS when the class median slope lies within 0.95 to 1.05. FAIL when
it lies outside 0.90 to 1.10. SHORTFALL between those two bands. A class with no eligible session reads
NOT_RUN.

**The decision needs one winner.** The right rule is the class whose median slope lands inside the PASS
band while every other class lands outside the FAIL band. When two classes pass, or none does, the run
reads UNKNOWN and `axis_scale` stays as it is.

**One bias runs one way, and the oracle publishes it.** A difference over a noisy unit vector adds
angle, so every slope carries an upward bias. A 3-sample mean over the unit vector and the 20 dps floor
hold that bias down. The oracle reports the median accelerometer rate over pairs whose gyro rate stays
under 5 dps, which measures the noise floor that the bias comes from.

## 3 · The run

**The oracle ran over the whole paired corpus on 2026-12-11.** It read 708 paired sessions, and
44 gyro files carried no accelerometer file beside them. It skipped one synthetic directory. The
verdict object reads `UNKNOWN` over `checked: 421, eligible: 708, excluded: 287`, and the run wrote
`analysis/gyro_scale_crosscal_2026-12-11.json`.

| class | eligible | scored | median slope | noise floor dps | fit scale | bound sessions | median bound ratio | grade |
|---|---|---|---|---|---|---|---|---|
| `vendor-8.5695mdps` | 11 | 3 | 2.214 | 1.863 | 1.264 | 0 | absent | FAIL |
| `rule-2000dps` | 420 | 167 | 4.640 | 4.236 | 2.337 | 2 | 1.054 | FAIL |
| `rule-250dps` | 275 | 251 | 7.163 | 11.716 | 2.771 | 0 | absent | FAIL |
| `step-unknown` | 2 | 0 | absent | absent | absent | 0 | absent | NOT_RUN |

**Every class fails the bar of section 2, so no publisher wins.** The oracle names the reason: no
class median lands within 0.05 of 1. Each median slope sits far above 1, and each class median noise
floor sits above the rate floor the bar demands. The ratio estimator drowns in noise here.

**The corpus explains that noise.** These recordings are overnight nights, so the body barely rotates.
The accelerometer sees the rotation of gravity alone, and a near-still night offers that rotation no
signal above its own noise.

**The hard bound stays silent too.** A session needs 200 pairs above 100 dps before its ratio decides,
and only two of 708 sessions reach that count. Both sit in `rule-2000dps`, and their median ratio
reads 1.054. Noise biases that ratio upward, so a five percent excess over two sessions decides
nothing. Read the two numbers as a post-hoc diagnostic, never as a result against the bar.

**The decoder therefore keeps the scale it has.** Nothing in this run moves `axis_scale` in
`capture-host/polar_pmd.py`, and the residue row stays open. The run does name what a decisive answer
costs: deliberate motion.

### 3.1 · The bar for one attended capture

**One attended capture would settle the question, and its bar stands here before the run.** The owner
holds the Verity and rotates it by hand for two minutes. Each rotation reaches at least 150 dps about
one axis, and that axis stands near perpendicular to gravity. The hand rests between rotations.

- The session needs 500 pairs above 100 dps, else the run reads UNDERPOWERED.
- A median bound ratio above 1.05 FAILS its class: that publisher states too few dps.
- A median bound ratio under 1.05 clears the bound, which refutes nothing on its own.
- The slope statistic of section 2 decides the winner, over that one session.
- Report the session noise floor beside each ratio, as section 2 demands.

### 3.2 · The device states a factor, and the daemon dropped it

**The vendor SDK does not derive its gyro factor.** It reads the factor from the device's START reply,
as settings block `0x05`, an IEEE-754 float of four bytes. Then it multiplies each raw count by that
float. The source is `PmdSetting.updateSelectedFromStartResponse` and `GyrData` in the public
`polar-ble-sdk` repository at `191a7ad9e8`, read on 2026-12-18. Our daemon read the status byte of that
reply and dropped the blocks after it.

**This names a candidate cause for the vendor step, and no measurement supports it yet.** A float from
the device explains a step that no range divided by 2^15 gives. No stored START reply for a gyro stream
exists on the rig or on the box, so nobody has read that float.

**The daemon now records the float.** Each START writes `device_factor` and `start_params` to
`PMDNEG.csv`, and the log line names both factors. The decoder still applies `range / 2^(bits-1)`.

**One gyro START answers the question, with no hand rotation.** Read `device_factor` on that row.

- A value of 0.0085695 at the same range confirms the vendor step, and our rule is wrong there.
- A value equal to `range / 2^15` confirms our rule, and the vendor step needs another cause.
- A blank value beside `reply_more` 00 leaves section 3.1 as the only route.
- A blank value beside another `reply_more` value is an unread answer. The device had more frames to send.

The box does not stream gyro today, so this START waits for the owner to add the stream.

## 4 · Acceptance

- [x] The oracle lands with a selftest, a registered verdict and the bar of section 2.
- [x] Section 3 reports the per-class medians with their eligible and excluded counts.
- [x] The daemon records the factor that the device states at each START (section 3.2).
- [ ] One gyro START on the box gives that factor a value.
- [ ] The owner reads the winner before anybody changes `axis_scale`.
