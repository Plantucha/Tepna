<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the OxyDex stage network on PSG-Audio

- **Pre-statement:** `pre-statements/2026-12-27-oxydex-psga-read.md`, stamped 2026-12-27 06:03:10 GMT
  (DigiCert and Sectigo). An earlier text, `oxydex-psga-read.md`, has a stamp too. No run followed it.
- **The read:** one run, from 2026-12-27 06:05 UTC to 10:11 UTC, at commit `1fa117db19`.
- **Output of the tool:** SHA-256 `339623959210df2a90e73014bdeaeb1a3a8d97f6f9faab6531f4e382f39c5139`.

## The answer

**Gate B1: PASS.** The labels sit where the pulse is, within the limits of the gate.

**Read B2:** the pooled four-class kappa is **0.3024** (0.2792 to 0.3244), over 284 nights and
161,944 epochs. The brackets hold the central 95 %, over nights drawn again 2,000 times. The
pre-statement set no pass line for B2, so this figure has no pass and no fail.

## Earlier use of the set

This is the first stage score of these networks on this set that a search of texts could find. It is
not the first read of the set. A search is not a proof.

- **The five networks of OxyDex:** the search found no score of them on this set, for all persons.
- **The labels had three uses:** a rejected fit, the Lapat apnoea study and the OxyDex event study. No
  person is untouched.
- **The oximeter formula of the Klimbat release: not blind.** It ran on this set and gave hours of
  sleep to the Lapat study. Part B scores no formula.
- **The test networks of the rejected fit: not blind.** They learned from these labels. Their stored
  output stayed closed.
- **A known bad sign:** the rejected fit did worse on the other sets when it used this set (Klimbat
  oximetry paper, section 4.5).

## The recordings

| | checked | excluded | eligible |
|---|---|---|---|
| recordings, read B2 | 284 | 3 | 287 |
| nights, gate B1 | 224 | 63 | 287 |
| epochs with a human stage, on the nights of B2 | 161,944 | 170 | 162,114 |

- **Out of both:** 1 recording has fewer than 240 epochs with a human stage. In 2 recordings the hour
  files do not follow each other.
- **Out of B1 only:** 60 nights have too few epochs of wake or of sleep at one shift or more.
- **Out of B2:** 170 epochs have too little measured blood oxygen, so the page shows no stage there. The
  page refused no whole night.
- 2,246 epochs come after the start of the last mark and have no label. 1 mark is not a stage.
- Each recording has a usable header time, and the disk refused no file.

## Gate B1

| part of the night | nights | best shift | draws within 1 minute of zero | difference at zero, central 95 % |
|---|---|---|---|---|
| all | 224 | 0 | 100.0 % | 1.61 (1.51 to 1.71) |
| first half | 143 | 0 | 100.0 % | 1.36 (1.22 to 1.50) |
| second half | 126 | 0 | 100.0 % | 1.79 (1.63 to 1.94) |

The difference is the mean pulse in wake minus the mean pulse in sleep, in standard deviations of the
night. The gate asks for 95 % of the draws, for at least 100 nights, and for a difference above zero.

**The control.** The gate first ran on four sets with known labels, on 2026-12-27, and it passed. Its text is
`pre-statements/2026-12-27-oxydex-psga-control.md`, and its sentence is: "B1 sees labels that are 90
seconds off."

**A pass can hide late labels on some nights.** This table comes from the pre-statement. It gives the largest
count of late nights, of 285, that B1 passed on made-up sets. The first number is for all 10 sets, and the
second is for at least one set.

| delay of the late nights | rise 1 | rise 0.5 | rise 0.25 |
|---|---|---|---|
| 5 epochs | 110 / 120 | 110 / 130 | 80 / 120 |
| 10 epochs | 120 / 130 | 110 / 130 | 80 / 120 |
| 20 epochs | 110 / 130 | 100 / 140 | 70 / 130 |
| 5 to 20 epochs, mixed | 160 / 170 | 150 / 170 | 100 / 160 |

Late labels make the kappa of B2 lower. This read cannot tell how much of the figure comes from them.

## Read B2

| view | nights | epochs | kappa | central 95 % | nights: lower quartile / median / upper quartile |
|---|---|---|---|---|---|
| **main: all nights** | 284 | 161,944 | 0.3024 | 0.2792 to 0.3244 | 0.158 / 0.268 / 0.395 |
| second: at least 4 hours of scored sleep | 159 | 105,483 | 0.3144 | 0.2838 to 0.3431 | 0.170 / 0.280 / 0.403 |

| class | recall, main | precision, main | recall, second | precision, second |
|---|---|---|---|---|
| wake | 78.7 % | 25.9 % | 80.7 % | 25.5 % |
| light | 66.1 % | 92.4 % | 66.0 % | 92.0 % |
| deep | 51.5 % | 29.4 % | 51.0 % | 30.9 % |
| REM | 63.6 % | 33.2 % | 65.3 % | 37.1 % |

The table gives the epochs of the main view.

| the person says | network: wake | light | deep | REM |
|---|---|---|---|---|
| wake | 9,741 | 2,045 | 216 | 368 |
| light | 26,763 | 88,614 | 9,306 | 9,357 |
| deep | 599 | 2,943 | 3,993 | 223 |
| REM | 492 | 2,285 | 54 | 4,945 |

The networks give wake to 37,595 epochs, and the person gives it to 12,370. So about one epoch in four that
the networks call wake is wake for the person.

## Part A and part B, side by side

| | part A | part B |
|---|---|---|
| set | Challenge 2018 | PSG-Audio |
| nights | 994 | 284 |
| pulse | from the beats of the ECG | from an oximeter |
| start of the code | stored feature tables | the two series, as on the page |
| kappa, on the epochs that the page shows | 0.4676 (0.4568 to 0.4783) | 0.3024 (0.2792 to 0.3244) |

Part B is lower. The sets differ in persons, in pulse source and in the start of the code, so this
difference has no single cause. Part A is not a blind test
(`pre-statements/2026-12-26-oxydex-solo-nights.result.md`).

## Limits

- These are nights in a clinic, and none holds a ring.
- The header date is not read, so a gap of whole days between two hour files does not show.
- The limits of the pre-statement apply without a change.

The grade stays `experimental`. This result changes no weight, no refusal rule and no text of the page.
