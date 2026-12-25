<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the OxyDex event indices against laboratory scoring (Modrat)

**Status: FAIL, on code after PR #8732, not the stamped file. No index met all its gates.** One family has the status `UNKNOWN` on one set.

- **Pre-statement:** `pre-statements/2026-12-23-oxydex-event-indices-study.md`, SHA-256 `ed3aa9ca3f691da03440fef9c5eb024535e25176dddffa0401d67c2555191f8a`, stamped 2026-12-23 12:50:06 GMT (DigiCert) and 12:50:07 GMT (Sectigo).
- **Notes:** notes 1 to 4, each with its own stamps. Note 4 names the tool of this read. Its SHA-256 is `87b4ba8c9d9260b3f1df54989ff05ee6dd745221c325e04262e5b2079bd913cd`, stamped 2026-12-24 23:55:47 GMT (DigiCert) and 23:55:48 GMT (Sectigo).
- **The read:** one run, from 2026-12-24 23:56:21 UTC to 2026-12-25 04:54:44 UTC, in a tree at `0bca889cd`. The exit code is 1. The tool gives 1 when the worst status of a primary set is FAIL, so the run did not crash.
- **The run before it:** a first read stopped with an error before it wrote a figure. Note 4 describes it.
- **Tool:** `tools/oxydex-event-study.mjs`, SHA-256 `e40cb6cf263247119f53bb01f4fa8511afe3cb92881d612793636284a6e7f987`, the value in note 4.
- **Code under test:** `oxydex-cross.js` has the SHA-256 of the pre-statement. `oxydex-dsp.js` does not. Read "A deviation: the code under test".
- **Output of the tool:** SHA-256 `b84c8ca95d63a8e1a5971e9cc5fb06b0a4204001fd1eaad646b50ed55d74bd50`. It stays on the rig.
- **Who read what:** the reviewer read the output of the tool and posted the figures (board #25464). A second post corrects the counts (board #25465), and a third gives more figures (board #25475). The writer of this text is the fleet session Plover, an AI session. The writer took each figure of the read from those three posts, and opened no record and no output file.

## The records

| set | role | records found | refused | used |
|---|---|---|---|---|
| `challenge` | primary | 993 of 993 | 54, under 4 h of scored sleep | 939 |
| `psg-audio` | primary | 287 of 287 | 120, under 4 h of scored sleep; 2, under 4 h of valid saturation in scored sleep | 165 |
| `ucddb` | secondary | 25 of 25 | 25, no scoring file | 0 |

- The 993 records of `challenge` do not include `tr07-0231`, which the pre-statement excludes by name.
- The tool found the same files at the start and at the end of the run.
- **`ucddb` gave no figures, because its event files were not in the folder of the run.** That folder holds 25 `.rec` files and 25 `_stage.txt` files, and no `_respevt.txt` file. The tool needs them in one folder. The set is secondary and has no gate, so it can change no status and no proposal. There is no third read.

## The status of each family

| set | family | status | records checked | gates missed |
|---|---|---|---|---|
| `challenge` | H: `hypoxicBurden` | FAIL | 938 | C |
| `challenge` | P: `pbIndex` and `csScore` | FAIL | 939 | R, C and S, for each index |
| `challenge` | D: `clusteringIdx` | FAIL | 808 | L |
| `psg-audio` | H: `hypoxicBurden` | FAIL | 165 | C |
| `psg-audio` | P: `pbIndex` and `csScore` | UNKNOWN | 165 | no gate read: 15 positive records, and the floor is 20 |
| `psg-audio` | D: `clusteringIdx` | FAIL | 152 | L |
| `ucddb` | H, P and D | NOT_APPLICABLE | 0 | a secondary set has no gate |

One of the 939 records of `challenge` has no reference for H.

## The figures behind the gates

The brackets hold the 95 % interval from 2,000 bootstrap draws of records. The unit is the record. "Gain" is the rank correlation of the index less that of `odi4`, each with the same reference.

| index | set | records | rank correlation with its reference | gain over `odi4` |
|---|---|---|---|---|
| `hypoxicBurden` | `challenge` | 938 | 0.62 [0.57, 0.66] | −0.31 [−0.35, −0.26] |
| `hypoxicBurden` | `psg-audio` | 165 | 0.75 [0.66, 0.82] | −0.13 [−0.23, −0.04] |
| `pbIndex` | `challenge` | 939 | 0.17 [0.11, 0.23] | −0.16 [−0.22, −0.10] |
| `csScore` | `challenge` | 939 | 0.14 [0.08, 0.20] | −0.19 [−0.26, −0.12] |
| `clusteringIdx` | `challenge` | 808 | 0.91 [0.89, 0.92] | no gate C |
| `clusteringIdx` | `psg-audio` | 152 | 0.70 [0.57, 0.80] | no gate C |

| `clusteringIdx`, gate L | records | 95 % limits of agreement | permitted |
|---|---|---|---|
| `challenge` | 808 | −0.22 to 0.19 | −0.15 to 0.15 |
| `psg-audio` | 152 | −0.24 to 0.30 | −0.15 to 0.15 |

## What the figures say

- **`hypoxicBurden`:** on the two primary sets, `odi4` follows the reference better than the index does.
- **`pbIndex` and `csScore`:** on `challenge`, the two indices do not find the nights with many central apnoeas.
- **`clusteringIdx`:** it orders the nights as the reference does. The difference on one night can be larger than the gate permits.

## The proposals

The grade rule of the pre-statement gives these proposals. **They come from a run with a deviation.** The stamped rule speaks of the stamped file only. The reviewer accepted the three lower grades on that basis (board #25475). A lower grade claims less, and a later stamped study can correct it. The reviewer does not accept a higher grade from a run with this deviation. This text changes no grade.

| index | grade before the study | proposal | reason |
|---|---|---|---|
| `hypoxicBurden` | experimental | heuristic | no gain on each of the two primary sets |
| `pbIndex` | experimental | heuristic | no gain on `challenge`, the only primary set that decides |
| `csScore` | experimental | heuristic | no gain on `challenge`, the only primary set that decides |
| `clusteringIdx` | heuristic | none | gate L missed on each of the two primary sets; the grade stays |

The rank correlation of `clusteringIdx` does not support a higher grade, because gate L is part of the stamped rule.

## A deviation: the code under test

The pre-statement and note 2 fix `oxydex-dsp.js` at SHA-256 `e72a971aa6ca9c065c1277ae42271e841eb0b19ae75aa45e15d5ed2b675eba76`. Note 2 says that the read runs from a tree at `dead72a16`, because PR #8732 changes that file.

The read did not do that. The tree at `0bca889cd` holds the file after PR #8732, SHA-256 `d7940b5b073fa25f238462e0a234d71d415e9f5f6968fbe400728dc243821dd6`. Notes 3 and 4 name the new tool and do not name this change. The writer of this text found it after the read, so no note declared it before the result.

No figure existed when the tree changed, because the first read stopped with an empty output. Thus no result led to the choice of the code. The read is one test of the file `d7940b5b…`, and it is not the stamped test.

PR #8732 removes a desaturation that has no fall before it or no rise after it. From the code, the reviewer gives what it can move (board #25475):

| field | can PR #8732 move it? | why |
|---|---|---|
| `hypoxicBurden` | no | it sums the samples under 94 % and reads no event |
| `pbIndex` | no | it uses the oscillation detector and the minutes, and neither reads the changed function |
| `csScore` | yes, by one point | one of its rules reads `odi4` under 3 in one hour |
| `clusteringIdx` | yes | it counts the events themselves |
| `odi4` | yes | it is the comparator of gate C |

Thus each gain can move. These results do not depend on PR #8732: the rank correlation of `hypoxicBurden`, and gates R and S of `pbIndex`. On `challenge`, "no gain" ends when the upper limit of the gain is 0.05. That is a rise of about 0.31 for `hypoxicBurden`, 0.15 for `pbIndex` and 0.17 for `csScore`. The reviewer thinks that this is improbable, but no run shows it.

The writer ran the two versions on 12 made-up nights of 6 h:

| field | made-up nights where the two versions differ |
|---|---|
| `clusteringIdx` | 8 of 12, which are the 8 nights with a planted rise |
| `odi4`, the comparator of gate C | 0 of 12 |
| `hypoxicBurden`, `pbIndex`, `csScore` | 0 of 12 |

- `odi4` uses the same rule in the code. Thus 0 of 12 does not show that `odi4` is equal on real nights.
- On all 12 nights, `pbIndex` is 0 and `csScore` is 1. These nights thus do not test the two indices.
- The size of the effect on the figures of this read is not known. A figure of this text applies to the file with the SHA-256 `d7940b5b…` only. PR #8878 changed the file again after the read, so this study does not test the code after that PR.

## The expectation of the author

- **H:** the author expected a high rank correlation and no gain over `odi4`. Gate R is met and there is no gain.
- **P:** the author expected a missed gate A or S. On `challenge`, the two indices miss gates R, C and S, and meet gate A.
- **D:** the author expected a missed gate L. The index misses it on the two sets.

## Limits

1. **`psg-audio` lost 122 of its 287 records** to the two floors of 4 h. Many are possibly split nights. The paper of the set gives about 4 h for the first part of a split night. The other records thus lean to patients with no split night.
2. **Family P has the central apnoea index as its reference.** Only 3 records of `challenge` and 4 of `psg-audio` hold a scored episode of periodic breathing. The floor is 20. The study thus does not show how the two indices follow scored periodic breathing.
3. **One set decides family P, not two.** On `psg-audio` the family is `UNKNOWN`.

The limits of the pre-statement also apply. Two of them change how to read the figures:

- The reference of H is a fixed-window form of the published burden. It is not the published measure.
- A technologist scores hypopnoeas with the saturation in view. The references of H and D are thus not independent of the channel under test.

## More figures

These figures are from board #25475. No bootstrap draw dropped, on each index and each primary set.

**Gate A and gate S.** The area is the area under the curve of the screen "5 or more central apnoeas per hour".

| index | set | records with an answer | area under the curve | positive and negative records |
|---|---|---|---|---|
| `hypoxicBurden` | `challenge` | 100 % | no gate S | |
| `hypoxicBurden` | `psg-audio` | 100 % | no gate S | |
| `pbIndex` | `challenge` | 100 % | 0.57 [0.53, 0.61] | 214 and 725 |
| `pbIndex` | `psg-audio` | 100 % | 0.53 [0.39, 0.68], a figure only | 15 and 150 |
| `csScore` | `challenge` | 100 % | 0.54 [0.50, 0.58] | 214 and 725 |
| `csScore` | `psg-audio` | 100 % | 0.51 [0.35, 0.66], a figure only | 15 and 150 |
| `clusteringIdx` | `challenge` | 97.1 %, 808 of 832 | no gate S | |
| `clusteringIdx` | `psg-audio` | 92.7 %, 152 of 164 | no gate S | |

**The two sets side by side.**

| figure | `challenge` | `psg-audio` |
|---|---|---|
| `csScore` at 1 or more: sensitivity | 0.59 | 0.80 |
| `csScore` at 1 or more: specificity | 0.50 | 0.15 |
| `clusteringIdx`: bias | −0.014 [−0.021, −0.007] | 0.033 [0.013, 0.056] |
| `clusteringIdx`: records with a difference of 0.15 or less | 85.8 % | 82.9 % |
| `hypoxicBurden`: records at 0, reference and index | 8 and 16 | 0 and 1 |
| `pbIndex`: records at 0, reference and index | 137 and 357 | 40 and 43 |
| `csScore`: records at 0, reference and index | 137 and 449 | 40 and 26 |
| `clusteringIdx`: records at 0, reference and index | 11 and 17 | 0 and 0 |
| family D: records with fewer than 20 scored events | 107 | 1 |
| family D: records with fewer than 20 detected nadirs | 24 | 12 |
| family H: records with no reference | 1 | 0 |
| family H: events with no baseline | 32 | 13 |

**Metrics with no gate.** Each cell gives the median, then the rank correlation with the reference of the family.

| metric | `challenge` | `psg-audio` |
|---|---|---|
| `oscEpisodeCount` | 1; 0.17 | 2; 0.17 |
| `pbDivergeCount` | no value on any record | 0; −0.12 |
| `dipSlope` | −0.355; 0.19 | −0.411; 0.19 |
| `recoverySlope` | 0.362; −0.38 | 0.519; −0.25 |
| `desatAsym` | 0.98; 0.32 | 0.748; 0.18 |

**Family P, level 2.** The shares are means over the records with a scored episode.

| figure | `challenge` | `psg-audio` |
|---|---|---|
| records with a scored episode | 3 | 4 |
| share of the shipped episodes that are hits | 0 | 0 |
| share of the scored episodes that the index found | 0 | 0 |
| share of the night, scored episodes | 0.001 | 0.005 |
| share of the night, shipped episodes | 0.063 | 0.073 |

## The scoring rule of each set

The writer read the public texts on 2026-12-25.

| set | what the public text says | source |
|---|---|---|
| `challenge` | Stages: the manual of the American Academy of Sleep Medicine. Rule for a hypopnoea and its desaturation: not stated. | the page of the set on PhysioNet, `challenge-2018` |
| `psg-audio` | Events: scored by hand with all channels in view, by the protocol that the paper cites as the manual of the American Academy of Sleep Medicine, 2013. A desaturation event is a fall of 3 % or more. The desaturation that a hypopnoea needs: the writer did not find it. | the paper of the set, doi:10.1038/s41597-021-00977-w |
| `ucddb` | Stages: Rechtschaffen and Kales. Rule for a hypopnoea and its desaturation: not stated. | the page of the set on PhysioNet, `ucddb` |
