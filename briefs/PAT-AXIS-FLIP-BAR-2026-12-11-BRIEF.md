<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-19 · **Created:** 2026-12-11

# The axis-flip bar must name the admissibility class it judges

The owner ruled on 2026-11-06, in chat to Kestrel, over row
`2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock`: **measure first**. The `ecgRpeakTimes`
default stays `linear` until a measurement explains the worse 07-24 narrowSD under the measured axis.
`OWNER-DECISION-QUEUE-2026-09-03-BRIEF.md` carries that ruling. This brief re-states the bar the
measurement has to clear, because the old wording holds two different populations against each other.

## 1 · Why the old bar cannot decide

Row `2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock` states the bar as a 20 percent clause:
no frozen box night's narrowSD may read worse by more than 20 percent under the candidate axis. That
row reads 2026-07-24 as 15.1 to 20.7 ms, and it labels the night `RECOVERED` on one arm.

On the linear arm that night now carries a lag mode of 185 ms, under `PHYS_LO` of 200 ms. The oracle
labels the night an ARTIFACT REFUSAL, prints "mode diagnostic only, not a PAT" and counts it in
`excluded`. The counter arm puts the mode at 225 ms, inside the window, and scores the night. So the
20 percent rise crosses an admissibility change, and the two numbers describe different populations.

The refusal rule landed 2026-10-19 under row `2026-09-14-oracle-mode-not-stable-across-halves`, after
the bar named its number. The `RECOVERED` label the bar read for 07-24 no longer exists.

## 2 · The re-stated bar

**This bar judges a FUTURE run.** The read in §3 already saw the data, so a threshold that reads it
reports `UNKNOWN` under §🧾.

- **Population.** Each arm offers the six frozen box nights, so `eligible` reads 6 per arm.
- **Refusals.** A `REFUSED` or `ARTIFACT REFUSAL` night counts in `excluded`, under the §🧾 identity.
- **Comparison class.** A night enters the narrowSD comparison only when BOTH arms score it. Call that
  class `both-scored`. A night either arm refuses stays out of the comparison.
- **Clause one, narrowSD.** Over `both-scored`, no night may read worse than 20 percent above the
  incumbent arm.
- **Clause two, refusals.** The candidate arm may file no more ARTIFACT REFUSALs than the incumbent
  arm.
- **Clause three, validity.** Each night names its validity sidecar count. A night with no sidecar
  reads stream validity `UNKNOWN`, and the run says so beside the verdict.
- **Verdict.** Each arm emits one `tepna.verdict/1` object, and the `both-scored` count travels with it.

The run is `node tools/pat-window-oracle.mjs --dir <captures root> --ecg-axis linear|counter`, with the
half-width, fiducial and mode search the row names.

## 3 · The 2026-12-10 read, post-hoc

Heron measured this on 2026-12-10 over the six frozen box nights, code `d86e94a6e`, flags
`--half-width 100`, fiducial foot, refine on, mode search 0 to 2000 ms. Board entry #14680 carries the
full read, and row `2026-12-10-the-axis-flip-bar-compares-a-refused-arm-to-a-scored-one` logs it.

| night | linear mode | linear narrowSD | linear label | counter mode | counter narrowSD | counter label |
|---|---|---|---|---|---|---|
| 07-24 | 185 | 14.4 | ARTIFACT REFUSAL | 225 | 21.1 | PARTIAL |
| 08-12 | 325 | 16.7 | RECOVERED | 355 | 14.5 | RECOVERED |
| 08-17 | 215 | 58.6 | PARTIAL | 315 | 56.4 | NO RECOVERY |
| 08-18 | 615 | 58.8 | NO RECOVERY | 305 | 57.8 | NO RECOVERY |
| 09-22 | 365 | 53.6 | PARTIAL | 415 | 33.7 | PARTIAL |
| 09-25 | 995 | 57.5 | ARTIFACT REFUSAL | 585 | 35.8 | PARTIAL |

Four nights read `both-scored`: 08-12, 08-17, 08-18 and 09-22. Every narrowSD improves there, by 13.2,
3.8, 1.7 and 37.1 percent. The linear arm files two ARTIFACT REFUSALs and the counter arm files none.
Night 08-17 falls to NO RECOVERY on the counter arm, because its own shifted null drops from 60.7 to
48.4 ms. Validity sidecars read 0 of 2 per night, so stream validity stays `UNKNOWN`.

**This read voids the old comparison, and it does not clear the re-stated bar.** The bar postdates the
data, so only a fresh run can report a status against it.

## 3a · A second bar, on 46 nights that no arm had judged (2026-12-19, Heron)

The six frozen nights cannot give a fresh read, because §3 already saw them. The radio floor axis gives 46
box nights, and it needs no beat to place a stream. Board entries 17428 and 17430 held the criteria before
the run. `RADIO-DELAY-FLOOR-2026-11-03-BRIEF.md` §5g has the table.

- `counter` holds the delay on 46 of 46 nights, and `linear` on 6.
- Paired by night, `linear` widens the hour IQR by 81 ms (95 % interval 58 to 99).
- No night reads better on `linear`.

**This is not the bar of §2.** That bar reads narrowSD over the frozen nights, and nobody has run it fresh.

## 4 · Who decides

**The owner ruled on 2026-12-19: flip the tools.** Board entry 17505 carries the answer. `pat-hrv-windows`,
`pat-window-scaling`, `pat-literature-spec`, `pat-three-corner` and `pat-drift-attribution` now start on
`counter`. `beat-correspondence` keeps `linear`, because the ruling does not name it. The text below is the
question as it stood.

The `ecgRpeakTimes` default belongs to the owner, and so does the ruling this brief serves. A session
delivers the bar and the fresh run. The owner then flips the default or holds it.

**Recommendation, 2026-12-19: flip the five tools that still start on `linear` to `counter`.** They are
`pat-hrv-windows`, `pat-window-scaling`, `pat-literature-spec`, `pat-three-corner` and
`pat-drift-attribution`. The shared `rPeakTimesOnAxis` already takes `counter` when nobody names an axis.
`--ecg-axis linear` stays, so each published figure can still run again. §3a carries the evidence.

**The earlier recommendation**, from 2026-12-11: run both arms once against §2 on the next frozen-night
refresh, then put the two verdicts to the owner.

## 5 · Done when

- [x] Withdrawn 2026-12-19: a fresh both-arm run against the §2 bar. The owner ruled on the run of §3a, so the
      §2 bar has no decision left to make. Nobody ran it.
- [x] The owner rules on the `ecgRpeakTimes` default. The shared function took `counter` with PR 4783, and the
      five tools follow now.

VERIFIED-BY tests/dex-tests.js#PAT ECG axis — how many tools still time R peaks on a private whole-file fs
