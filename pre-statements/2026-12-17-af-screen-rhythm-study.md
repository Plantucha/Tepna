<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: the AF screen of ECGDex against annotated rhythm

- **Study:** study 3 of `briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md`.
- **Written:** 2026-12-17, before any score of the screen on the data below.
- **Author:** the fleet session Finch, an AI session, for the owner.
- **Result file:** `pre-statements/2026-12-17-af-screen-rhythm-study.result.md`.

## The question

ECGDex shows an AF screen. Its registry grade is `experimental`, and its citation says "directional
only". No measurement against a rhythm reference exists for it. This study asks two questions.

1. Does the rule flag atrial fibrillation, and only that, when the beat times are correct?
2. Does the shipped path from raw ECG to the screen give the same answer?

## The code under test

- `ECGMorph.afScreen` in `ecgdex-morph.js`: the rule.
- `ECGDSP.analyze` in `ecgdex-dsp.js`: the detector, the quality gate and the call of the
  morphology module.
- `ECGMorph.classifyBeats` in `ecgdex-morph.js`: the beat types that the rule reads.

The code is the code of commit `3b885a405` on `main`. The study does not edit it.

| file | SHA-256 |
|---|---|
| `ecgdex-morph.js` | `80693fc81bf520683bfb4d6bd4e6b9baef13beaafaae4814216e238e357833dd` |
| `ecgdex-dsp.js` | `96b29858aea550a3ebdf4eaf368a53955f258a525c43809a6dc896e8aa087feb` |
| `tools/af-screen-rhythm-study.mjs` (the scoring tool) | `593ae8a31c180c2073c3a9c0df933f4c3067ce846a031fdb385c9ea8cce99db9` |

## The data

Three open ECG sets from PhysioNet. Each has an open licence. The tool reads the first signal of
each record.

| short name | set | records | role |
|---|---|---|---|
| `afdb` | MIT-BIH Atrial Fibrillation Database 1.0.0 | 25, of which 23 have a signal | sensitivity, and specificity inside AF patients |
| `mitdb` | MIT-BIH Arrhythmia Database 1.0.0 | 48 | ectopy and other rhythms: a stress population |
| `nsrdb` | MIT-BIH Normal Sinus Rhythm Database 1.0.0 | 18 | specificity in normal rhythm |

The digest of each set is the SHA-256 of the sorted `sha256sum` lines of the files that the tool
reads (`.hea`, `.dat`, `.atr`, and for `afdb` also `.qrs` and `.qrsc`).

| set | files | digest |
|---|---|---|
| `afdb` | 100 | `c6e79bf6b11f07c0f3fce59bd020003de3647175edb18b5ca89e79fb8b95ad1b` |
| `mitdb` | 144 | `da7faaeeb4f8d982fc86e4ca0cc684dc16dd13a964bf7107259d0300f51e0386` |
| `nsrdb` | 54 | `519c13f311e589079621b0ec647289ba71bb9b1d9916b57902e07f875d7126df` |

No record is left out. A record that the tool cannot read is a refusal. The result counts each
refusal and gives its reason.

## The reference

- **Rhythm, `afdb` and `mitdb`:** the rhythm labels of the `.atr` file. A label holds from its
  sample to the next label. Time before the first label has no rhythm.
- **Rhythm, `nsrdb`:** the set has no rhythm labels. Its publisher states that the subjects had no
  significant arrhythmia. The time from the first to the last beat annotation is one span of normal
  rhythm by that statement.
- **Beats, `afdb`:** the `.qrsc` file where it exists, and the `.qrs` file for the other records.
  The publisher did not audit the `.qrs` files.
- **Beats, `mitdb` and `nsrdb`:** the beat annotations of the `.atr` file.

## The two arms

**Arm R** tests the rule alone. The screen reads the intervals between reference beats. Each beat
has quality 1. The screen gets no gap mask.

- **R1:** each beat has the type `N`. All three sets.
- **R2:** the type comes from the annotation of the beat that ends the interval. Normal beats and
  bundle-branch-block beats are `N`. Each other beat type is not `N`. Only `mitdb` and `nsrdb`,
  because `afdb` has no beat types.

**Arm P** tests what the page shows. `ECGDSP.analyze` reads the first signal in microvolts, from
sample 0 to one second after the last reference beat. The screen reads the intervals, the quality
values, the beat types and the gap mask that the shipped path makes. The tool catches those four
inputs at the call of the morphology module. Records without a signal are not in arm P.

## The windows

The shipped screen cuts the intervals of a record into windows of 32 intervals with no overlap. The
tool uses the same windows.

- **The verdict of a window** comes from the shipped function. The tool gives the function the
  window two times in a row. The function then answers 0 %, 100 % or `insufficient`. The tool holds
  no threshold of the rule.
- **The check:** the flagged share over the windows of a record must equal the `suspiciousPct` of
  the shipped function for the full record. In arm P, the function result must also equal the
  result that `ECGDSP.analyze` published. One record that fails the check makes the full result UNKNOWN.
- **The span of a window** runs from one beat before its first interval to one beat after its last
  interval.
- **The class of a window:**

| class | rule | use |
|---|---|---|
| AF | the full span is in `(AFIB` | sensitivity |
| non-AF | no part of the span is in `(AFIB` or `(AFL`, and the full span has a rhythm | specificity |
| AFL | the full span is in `(AFL` | counted apart, in no rate |
| mixed | each other span with a rhythm | counted apart, in no rate |
| unknown | a part of the span has no rhythm | counted apart, in no rate |

A window that the shipped function does not score has too few usable beats or holds a gap. The
result counts these windows for each class. They are in no rate.

## The record level

- **Fibrillation share:** the time in `(AFIB` divided by the time with a rhythm. The flutter share
  is the same for `(AFL`.
- **Record class:** Z has no fibrillation and no flutter. F has flutter only. L has a fibrillation
  share above 0 and below 30 %. H has a share of 30 % or more.
- **Record verdict:** the verdict of the shipped function for the full record: `no-af`,
  `occasional-irregular`, `possible-af` or `insufficient`.

## The statistics

For each arm and each set:

1. Window sensitivity: flagged AF windows divided by scored AF windows, pooled over records.
2. Window specificity: scored non-AF windows that are not flagged, divided by scored non-AF windows,
   pooled over records.
3. A 95 % interval for each rate from a bootstrap over records: 2000 resamples, seed 20261217,
   percentile limits.
4. The median, the minimum and the maximum of each rate over the records with 10 or more scored
   windows of the class.
5. The area under the curve of the interval CV and of the interval-change entropy, AF windows
   against non-AF windows.
6. The counts of windows in each class and state, and the share of each beat type in each class.

For each arm, over all sets:

7. The table of record verdict against record class.
8. The share of class Z records that read `possible-af`, and the share of class H records that read
   `possible-af`.
9. The rank correlation of the flagged share with the fibrillation share.

## The gates

All gates read arm P, because arm P is what the page shows.

| gate | quantity | needs |
|---|---|---|
| G1 | window sensitivity on `afdb` | 85 % or more, and a lower limit of 80 % or more |
| G2a | window specificity on `nsrdb` | 97 % or more, and a lower limit of 95 % or more |
| G2b | window specificity on the non-AF windows of `afdb` | 90 % or more, and a lower limit of 85 % or more |
| G3a | class Z records of all sets that read `possible-af` | 5 % or less |
| G3b | class H records of all sets that read `possible-af` | 80 % or more |

The window specificity on `mitdb`, the AFL windows, arm R and the two areas under the curve are in
the result. They are not gates.

## What each outcome means

- **All gates met, all records scored, each check passed:** the result proposes the grade
  `emerging` for `afScreen`. The citation then gives the measured rates, the three sets and the
  limits below. It does not propose `validated`.
- **One or more gates missed:** `afScreen` stays `experimental`. The result names each missed gate
  and proposes a citation with the measured rates. This study changes no threshold and no code.
- **Arm R1 meets the three window floors and arm P does not:** the rule is sound on correct
  beats. The fault is in the path before the rule. The result says so and names the cause that
  the beat-type table shows. A repair is a different unit of work.
- **Arm R1 also misses the floors:** the rule itself is the fault.
- **A repair that uses these three sets to set a threshold** needs a different set for its test.
- **The status is UNKNOWN:** no grade proposal. A note gives the cause.

The grades of `afIrregularity` and `afEntropy` do not change in this study. Their areas under the
curve are a record for a later proposal.

## What I expect

I state this before the read, so that a reader can see what the read changed.

- Arm R1 on `afdb`: window sensitivity between 85 % and 97 %.
- Arm R1 on `nsrdb`: window specificity between 90 % and 99 %.
- Arm R1 on `mitdb`: window specificity between 60 % and 90 %, because every ectopic beat has the
  type `N` there.
- Arm P: sensitivity far below arm R1, possibly below 50 %. I expect that arm P misses G1.

The cause that I expect is in the code. The classifier gives the type `S` to a narrow beat that
comes more than 16 % early against the local median interval. Fibrillation has many such beats.
The rule does not flag a window in which 25 % or more of the beats are not `N`.

## What is known before the stamp

- The self-test of the tool passes: 49 assertions on made-up input.
- A smoke run sent the first three records of each set through arm P. It printed the run time, the
  count of intervals, the count of windows and the result of the check. It printed no flag, no class
  and no rate.
- On a made-up signal with an irregular rhythm, the classifier gave every beat the type `U`, a beat
  that it cannot describe. The rule reads `U` as not `N`, so it flagged no window, and the record
  verdict was `no-af`. With every type set to `N`, the same intervals gave `possible-af`. This is a
  fact about the code on made-up input. It is the reason for the beat-type table.
- I know no score of the screen on any record of the three sets.

## Limits

- No set comes from a chest strap. The sample rates are 250 Hz, 360 Hz and 128 Hz. The strap
  gives 130 Hz. A pass supports `emerging` and not `validated`.
- Windows at a rhythm change are in no rate. That helps the screen.
- The sets do not have the share of fibrillation that a user of the page has. The study gives no
  predictive value.
- `nsrdb` has no rhythm labels. A short arrhythmia in it counts against the screen.
- The beat annotation of most `afdb` records is not audited. It affects arm R only.
- The rates are for use inside this repository. An older ruling of the owner holds the quotation of
  a rate on these public sets outside the repository until the owner opens that gate.

## Deviations

A change to this plan after the stamp is a new file, `2026-12-17-af-screen-rhythm-study.note-N.md`,
with its own stamps, written before the result. This text does not change.
