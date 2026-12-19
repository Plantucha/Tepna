# Note 1 to the plan of the Busit false-alarm study

Date: 2026-12-19. This note belongs to `PLAN.md` version 2, SHA-256 `854e4b7a1c04082e583a868064c7db96bb395274e012e1190d71572e0a310ee0`.

The writer of this note has opened no file of the three sets. A second session read the headers and reported the facts below. It reports that nobody has read an ECG sample.

## The repair

A header states a gain together with a unit. The reader took each gain as units per millivolt. BUT QDB states its gains per microvolt. Thus its 18 records came out 1000 times too large.

The reader now reads the unit of the gain. It accepts `uV` and `mV` in any case of letters. A gain with no unit is per millivolt, which is the rule of the file format. The reader refuses each other unit, and that record counts as an error of the plan.

`--check` now prints the unit. `--run` now refuses to start when this note or one of its two signed stamps is absent.

The self-test has 31 tests, and all pass. Five of them are new. They cover a gain per microvolt, a gain per millivolt, a gain with no unit and a refused unit.

| file | SHA-256 |
|---|---|
| `fa-study.mjs`, this note | `01ef0fb5d810b640a57a007097c42263a179d9cf08d4dd725b30847c41e88b7c` |
| `fa-study.mjs`, the plan | `577d47f3c06ba0c9fbb980b40568b02869c29853aef04d9e3016b47117b00e02` |

This hash replaces the hash of `fa-study.mjs` in the plan. Each other hash in the plan stays.

## Three facts from the headers

1. Record `0400` of Autonomic Aging has a header and no signal file. The checksum list of that set has no such file. By the rule of the plan, the record counts as one alarm. With 1121 people, the limit then permits 13 other alarms.
2. Fantasia record `f2y02` has 333 Hz, and the plan says 250 Hz for that set. The tool gives it no conversion, because the plan keeps each rate from 125 Hz to 360 Hz.
3. In Autonomic Aging, 621 records have the channels `ECG1` and `ECG2`, and the tool takes `ECG2`. The other 500 records have one channel with the name `ECG`.

## What does not change

No gate, no limit and no population changes. The published rule does not change. The gains of Autonomic Aging are all per millivolt, so the repair does not change the primary figure.
