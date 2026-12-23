<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: the OxyDex event indices against laboratory scoring (Modrat)

The coordinator answered the seven open lines on the board (#19703) and ruled on three more points
(#19735, item 4). This text holds those answers and the details that the build of the scoring tool
fixed. The coordinator gave the word for the stamp on 2026-12-23, after the O9 repair reached `main`.

- **Study:** study 4 of `briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md`, named Modrat.
- **Written:** 2026-12-22, from the registry, the source of the shipped code, the earlier
  pre-statements, the corpus table of the repository and the public page of each set.
- **Read from the sets, with the word of the coordinator:** the channel names of one header of
  `challenge` and of one file of `psg-audio` (board #19786), the README of `psg-audio` and the file
  names of its two scoring folders (board #19838). The author read nothing more: no signal value, no
  scoring file and no table of persons.
- **Ordered:** the owner, 2026-12-22, through the coordinator (board #19691, item 1).
- **Author:** the fleet session Jay, an AI session, for the owner.
- **Result file:** `pre-statements/2026-12-23-oxydex-event-indices-study.result.md`.

## The question

OxyDex reads one channel of oxygen saturation and one of pulse rate. From them it prints indices of
breathing events. Does each index agree with what a sleep technologist scored on the same night?

## Which metrics an open set can test

The brief names about 10 metrics at `advanced` depth. The registry at `8d04e465c` holds 58 metrics of
grade `experimental` or `heuristic` at that depth (a text parse; a row can be wrong). This table
holds the ones that are event indices.

| metric | grade now | what a scored night can say | in this study? |
|---|---|---|---|
| `hypoxicBurden` | experimental | the event-linked burden: the area under the baseline before each scored event, per hour of sleep | yes, family H |
| `pbIndex` | experimental | the hours of scored periodic breathing, and the central event index | yes, family P |
| `periodicBreathing` (the episode event) | experimental | overlap of each episode with a scored episode | yes, family P, if a set scores episodes |
| `oscEpisodeCount`, `pbDivergeCount` | experimental | the same reference as `pbIndex` | figures only, no gate |
| `csScore` | experimental | gates A, R and C: the level-1 reference of `pbIndex`, a rate. Gate S: the screen of level 1, yes or no | yes, family P |
| `clusteringIdx` | heuristic | the share of scored events in the second half of the night | yes, family D |
| `dipSlope`, `recoverySlope`, `desatAsym` | heuristic | the same shape measured on the scored desaturations | figures only, no gate |
| `arousalIndex` | experimental | no: the code reads it from the motion channel of the ring, and a laboratory record holds none | no |
| `uarsScore` | experimental | no: few sets score effort-related arousals, and the score also reads motion | no |
| `confirmedApnea` | experimental | no: it needs the ECG fold of a second node | no |
| `aai` (research depth) | heuristic | answered before: a held-out run failed the band (registry cite, `nsrr-aai-validate`) | no |
| `pbTrend`, `odi4Delta` | experimental | no: both compare nights of one person | no |

`odi4`, `odi3` and the apnoea estimate are not in this study. `papers/odi4-ahi-bias.html`,
`odi-bias-analysis.html` and the Lapat line answered them.

The coordinator accepted this list (board #19703). `arousalIndex`, `uarsScore` and `confirmedApnea`
stay out because a laboratory record holds no reference for the input they read.

## The code under test

The night function of `oxydex-dsp.js` (`processNight`), read through these fields of its result:
`hb.rate` for the burden, `osc` and `oscEpisodes` for the episodes, `patScore.csScore`,
`slopes.clusteringIdx`, and `odi4.rate` for the comparator. `pbIndex` is the shipped function
`OXY_DEFS.pbIndex` of `oxydex-cross.js` on the same result. The study does not edit this code.

**The commit** is `e32a792708c9748d0b2c094a85b1530e93ec9c25`, the merge of pull request #8527 on
2026-12-23. It is the first commit on `main` that holds the O9 repair of Plover (board #19653,
#19695). The stamp waited for that merge. The O9 repair changes the measure of a fall
and its rise, so it moves `dipSlope`, `recoverySlope`, `desatAsym` and the Recovery Index.
A read at an earlier commit would test code that the repository no longer ships.

| file | SHA-256 at the commit |
|---|---|
| `oxydex-dsp.js` | `e72a971aa6ca9c065c1277ae42271e841eb0b19ae75aa45e15d5ed2b675eba76` |
| `oxydex-cross.js` | `d419d851f1c122c2a5763fa9a81e1d3a7430d617ae6454650c91579167e557ca` |
| the scoring tool, `tools/oxydex-event-study.mjs` | `b77fe6bff4c4c9af4585b0ff82f7e0930f27826e5d5ae8e9c29985f0ae86bf0e` |

The input to the code is the saturation channel and the pulse-rate channel of the laboratory record,
brought to 1 Hz by the rule in "The input path". No other channel reaches the code. A set with no
pulse-rate channel gives the code the saturation alone. The tool derives no pulse rate from an ECG.

## The data

The coordinator compared each candidate with the closed list (board #19703). The licence of each set
is the one in the catalogue of the open-data folder, as the coordinator read it.

| set | licence | records | role | families |
|---|---|---|---|---|
| `challenge`, the training half | ODC-By 1.0 | 993, which is 994 less the excluded record | primary | H, D, P level 1 |
| `psg-audio` | CC BY 4.0 | 287 recordings | primary, if the hour files join (rule below) | H, D, P level 1 |
| `ucddb` | ODC-By 1.0 | 25 | secondary, figures only | H, D, P levels 1 and 2 |
| `hugcdn2014-oxi` | CC BY 4.0 | 83 | secondary, figures only; no reader at the stamp (below) | D, by a different reference |

- **`challenge`.** The corpus table of the repository says that 1 of its 3,981 files failed its
  checksum (`tr07-0231-arousal.mat`). The tool excludes record `tr07-0231` by name before the read
  and counts it. The test half holds no public scoring and is not read.
- **`psg-audio`, the join rule.** One night is cut into files of one hour. The tool joins the files
  of one recording in the order of their names. A recording counts when no hour is absent between
  its first and its last file. The tool excludes and counts a recording with an absent hour. `--smoke`
  reports the count of joined recordings. Under 60 joined recordings, the set gives no proposal.
- **The folders of `psg-audio`.** The author read the README of the set and the file names of its
  two scoring folders, with the word of the coordinator (board #19838). `V3/APNEA_EDF` holds the hour
  files of 287 recordings. `V3/APNEA_RML` holds one scoring file for each of the 287, written by the
  medical team. The tool reads these two folders, and no folder of `V1` or `V2`. `V3/APNEA_RML_clean` holds 194 scoring files after
  an automatic rejection of apnoeas. The tool does not read it, because a program changed that
  scoring.
- **The channels of `psg-audio`.** The README gives `SpO2` at 1 Hz and `PulseRate` at 1 Hz. The
  laboratory derived that pulse rate from the ECG. The README names "Cheyne Stokes Respiration" and
  "Periodic Respiration" among the scored types, so the set can hold scored episodes.
- **The count of each set.** The tool must find 993 records of `challenge`, 287 recordings of
  `psg-audio` and 25 records of `ucddb`. A different count is partial data.
- **`hugcdn2014-oxi`, assessed from its public page only.** It holds 83 subjects with saturation at
  50 Hz, and an expert labelled each minute as apnoea or not; the page shows no start and no end of an
  event, and no periodic breathing. It therefore has no reference for H or P. For D, the reference is
  the share of apnoea minutes in the second half of the recording.
- **Why `hugcdn2014-oxi` stays secondary.** The set stays secondary although it holds more than 60 records, for two reasons. Its reference is a different quantity. And its
  people come from the two ends (38 with under 5 events per hour, 45 with over 25), which
  raises each correlation above that of an unselected sample. The public page does not give the
  format of its files, so the tool holds no reader for it. If the coordinator allows a read of its
  format, the reader joins by a note before the read. If not, the set gives no figure.
- **Scoring of periodic breathing.** The public page of `ucddb` shows a scored column for it. The
  public description of `challenge` names Cheyne-Stokes breathing among its scored types. The author
  does not know how many records hold one. A set scores periodic breathing when 20 or more of its
  records hold a scored episode. On a set under that count, the P reference is the central apnoea
  index, and the result says so. The count 20 is a round number that no data chose. One record with
  an episode does not show that the clinic scored the pattern on each night.
- **The readers.** The reader of `challenge` uses the annotation parser that the repository holds.
  The author wrote the readers of `psg-audio` and `ucddb` from the public descriptions of the
  formats and tested them on made-up files. No reader has met a real file. `--smoke` prints each
  reason of refusal and each scored type that the tool does not use, so a wrong label shows before
  the read.

These rules chose among the sets. No set was open when the author wrote them:

- A primary set holds at least 60 records with a saturation channel and scored breathing events.
- A set under 60 records is a secondary set. It gives figures and no gate.
- A set that tuned or fitted any part of `oxydex-dsp.js` is not evidence. The text names each earlier
  use, as study 2 did.
- Only an open licence counts. A set behind a data-use agreement is not in this study.
- The digest of each set is the SHA-256 of the sorted `sha256sum` lines of its files, taken over
  bytes before the read. The files are those under the folders that the tool reads, each line holds
  the path from the set folder, and the sort is by byte order. The three digests are in the table after this list. Taking a digest reads
  bytes and no content; the author takes it after the coordinator's review and not before.
- The tool reads one record at a time, frees it before the next and stays under 8 GB of memory.

| set | files | digest, taken on 2026-12-23 |
|---|---|---|
| `challenge` | 3,981 | `58223206e84c91fd4fa99ced4fae3a4dd4ad609a8e109c75b904b433d4c97511` |
| `psg-audio` | 1,829 | `25f122e62b7794249c622a5a21e8bba13374a29d7e767874a81fed673bf1a690` |
| `ucddb` | 53 | `7fb69510622c33bb4f3e72175dbbfc0e962942576c93b1a606aa115fe7042034` |

`hugcdn2014-oxi` has no digest, because the tool has no reader for it and reads none of its files.

### Sets not used

| set | reason |
|---|---|
| `isleeps` | the doubt on its terms for the apnoea numbers stays |
| `osasud` | no licence line in the catalogue |
| `slpdb` | closed: its labels had their one read |
| Apnea-ECG | too small, and its labels are for each minute |
| SHHS, MESA, CFS, STAGES, ISRUC and each Lapat folder | behind an agreement, or closed by the coordinator; not opened |

## Earlier use

A set that shaped the code under test cannot judge it. This section names each earlier use that the
author found.

- **Set names in the OxyDex files.** A search without case, on 2026-12-22 at `8d04e465c`, over the 11
  OxyDex files (`oxydex-*.js` and `OxyDex.src.html`): `challenge` 0 lines, `psg-audio` 0, `ucddb` 0,
  `hugcdn` 0, `physionet` 0. One line of `OxyDex.src.html` names the hospital of `ucddb`; it is the
  licence notice of the sleep-stage network.
- **`challenge`: the stage models.** `tools/stage-lab.mjs` used it as a test cohort of the stage
  formula and as a fit cohort of the stage network. The stage network is `oxydex-stager.js`. The
  code under test, `oxydex-dsp.js`, holds no call to it (0 lines match `stager`), and no stage
  reaches H, P, D or `odi4`.
- **`ucddb`: the stage models.** The same fit used it. The same answer applies, and the set is
  secondary.
- **`psg-audio`: the apnoea fit.** The coordinator states that the apnoea fit used this set. That fit
  gave `oxydex-dsp.js` one pair of constants, `LAPAT_A2A_COEF`, which turns a count of desaturations
  into the apnoea estimate. This is an OxyDex constant with a path to a primary set. The pair
  reaches one field, the apnoea estimate, which is not in this study. It does not reach `hb`, the
  periodic-breathing block, `csScore`, `clusteringIdx` or `odi4`. The author did not open the fit's
  folder and cannot say whether the set fitted the pair or tested it. The coordinator ruled that
  the set stays primary, because no number under test reads the pair (board #19735, item 4).
- **The thresholds of the event indices.** The source comments of `oxydex-dsp.js` name SHHS records
  for the detector of desaturations, and no open set. SHHS is not in this study.
- **The author.** Jay fitted no model and read no record of any set in this text.

## The input path

- A saturation sample outside 50 to 100 % is absent. An absent sample stays absent; the tool writes
  no number in its place. A pulse rate outside 30 to 200 per minute is absent.
- The shipped code gets each second as a whole percent, as the ring gives it. The references read
  the median of the second before rounding.
- Down-sampling to 1 Hz takes the median of each second. A second with no valid sample is absent.
- A record with under 4 hours of valid saturation in scored sleep has no result, and the tool counts
  it. The floor is from reasoning (the shipped code needs a night); the coordinator accepted it.
- Where a set scores no sleep stages, "scored sleep" is the recording, and the result says so for
  that set.
- The time base is the recorder's own. One recorder holds the signals and the scored events. The tool
  counts seconds from the first sample and gives the code no hour of the day. The known-answer test
  proves that the indices do not change with the hour of the start.

## The references

**H, the event-linked hypoxic burden.** For each scored apnoea or hypopnoea, the tool takes the
saturation from the event start to 60 s after the event end. The baseline of the event is the
maximum of the saturation in the 100 s before the event end. The area between that baseline and the
curve, summed over events and divided by the hours of scored sleep, is the reference, in %·min/h.

A second inside two windows counts one time, with the larger deficit. An event with no valid
sample in its 100 s has no baseline. It adds no area, and the tool counts it. A second with no
saturation adds no area, and the tool counts it.

An absent area is not a measured 0, so a night with much absence gets no reference. The night has no
H reference when more than 10 % of its events have no baseline. The night also has no H reference
when more than 10 % of the seconds in its event windows hold no saturation. The tool counts each such
night with its reason. Under those two limits the reference stays, and the result prints the two
counts of the set. The limit 10 % is a round number that no data chose.

The shipped metric is a different quantity by design: the area under a fixed 94 % line over the
whole record. The study therefore does not ask for equal numbers. It asks whether the shipped
number orders nights as the reference does, and whether a simpler number does it as well.

*The published definition.* Azarbarzin A, Sands SA, Stone KL, et al. The hypoxic burden of sleep
apnoea predicts cardiovascular disease-related mortality: the Osteoporotic Fractures in Men Study
and the Sleep Heart Health Study. European Heart Journal 2019;40(14):1149-1157.
doi:10.1093/eurheartj/ehy624. The author read the methods of the paper on 2026-12-22. The citation
ledger of the repository holds this DOI with the same first author.

- **Same as the paper:** the baseline of an event is the maximum saturation in the 100 s before the
  end of the event. The burden is the sum of the areas divided by the sleep time, in (%·min)/h.
- **Different from the paper:** the paper takes the area in a search window that it fits to each
  subject. It averages the saturation curves of all events of the subject, aligned at the event end,
  and the window is the time between the two peaks of that mean curve. This study uses one fixed
  window for all subjects: from the event start to 60 s after the event end. A fixed window needs no
  fit and no choice by the tool, and it can cut a slow recovery short or include the next event.
  The reference of H is therefore a fixed-window form of the published burden, and the result names
  it so. The result does not compare its numbers with the quintiles of the paper.

**P, periodic breathing.** Level 1, the night: the scored minutes of periodic breathing or
Cheyne-Stokes breathing per hour of sleep, where the set scores them; else the central apnoea index.
A record with no scored episode on such a set reads 0 minutes.
Level 2, the episode: a shipped episode is a hit when at least half of it lies inside the union of
the scored episodes of the record. A scored episode is found when at least half of it lies inside
the union of the shipped episodes. Level 2 runs only on a record that holds a scored episode.

**D, the place of events in the night.** The share of scored apnoeas and hypopnoeas whose start lies
in the second half of the recording. The shipped `clusteringIdx` is that share for the detected nadirs.

A share of a small count is unstable. A record has a D reference only when it holds 20 or more
scored events. The index answers on such a record only when the code found 20 or more nadirs. Gate A
of D reads each record with a D reference, so a detector that finds few nadirs misses gate A. Gates R
and L read the records with a D reference and an answer. That is the one population of D.

The result prints the count of records left out for each of the two reasons. The count 20 is a round
number that no data chose.

## The statistics

The unit is the record. One person gives one record; where a person has two, the first by file name
counts and the tool counts the rest as excluded.

- Rank correlation of Spearman, for H, P level 1 and D. Tied values get the mean rank. The result
  prints, for each metric, the count of records at 0 on the reference side and on the index side.
- For D, also the bias and the 95 % limits of agreement, because both sides are one quantity. The
  limits are the bias less 1.96 standard deviations of the differences and the bias plus 1.96.
- For P level 1 as a screen: the area under the curve. The screen is "the night holds 10 or more
  scored minutes of periodic breathing per hour". On a set that scores no periodic breathing, the screen is "5 or
  more central apnoeas per hour", a round number that no data chose. Two records with the same index count one half in the area.
  The result prints the count of positive and of negative records. For `csScore`: also the
  sensitivity and the specificity of a score of 1 or more.
- `csScore` is a score and its level-1 reference is a rate. Gates A, R and C of `csScore` read that
  rate, the same reference as `pbIndex`. Gate S reads the yes or no of the screen.
- A metric with figures and no gate gets its median and its rank correlation with the reference of
  its family.
- For P level 2: the share of shipped episodes that are hits, and the share of scored episodes found.
- The level-2 figure of a set is a mean. Each record gives its own two shares, and the figure of
  the set is the mean of those shares over the records. Each night then has the same weight. The
  figure is not the share of all episodes of the set.
- Beside the hit share the result prints the share of the night that the scored episodes fill. An
  episode put at random hits at about that rate. Beside the found share it prints the share of the
  night that the shipped episodes fill. Level 2 has figures and no gate.
- **The comparator.** The tool compares each index with `odi4` of the same night from the same code. The
  gain is the rank correlation of the index with its reference minus that of `odi4` with the same
  reference. An index that orders nights no better than the validated count adds no information.
  Family D has no comparator: `odi4` is a rate and holds no time of the night. A second-half share
  of the `odi4` desaturations is the same quantity as the index, so it is no comparator.
- Each 95 % interval comes from 2,000 bootstrap draws of records, seed 20261222. A draw takes whole
  records, so the index, `odi4` and the reference of one record stay together, and one draw gives
  the gain. The interval is the percentile interval: the 2.5 % point and the 97.5 % point of the draws.
- A draw of the screen with only one class has no area. The tool leaves it out and prints the count
  of such draws.
- A draw where the index, `odi4` or the reference has only one value has no rank correlation. The
  gain is the difference of two correlations, so it has no value when one of the two has none. An
  absent correlation is not a correlation of 0. The tool leaves such a draw out for that quantity
  and prints the count of dropped draws for each quantity.
- The dropped draws are not a random part of the draws. A quantity therefore has an interval only
  when the tool drops at most 1 % of its 2,000 draws, which is 20 draws. The limit is under the 2.5 % of
  one tail, so the dropped draws cannot hold a full tail. Above the limit the quantity has no
  interval, and a gate that reads it gives `UNKNOWN`. The value 1 % is a round number that no data chose.
- The result gives each rate with its count, the population and the reasons of exclusion.

## The gates

Each gate applies to each family on each primary set. `hypoxicBurden` has gates A, R and C. `pbIndex`
and `csScore` each have A, R, C and S. `clusteringIdx` has A, R and L, and no gate C.

| gate | floor |
|---|---|
| A: the index answers | at least 80 % of the records that have a reference |
| R: rank correlation with the reference | at least 0.6, and the lower limit of the interval at least 0.4 |
| C (H and P): gain over `odi4` | the lower limit of the interval is more than 0 |
| S (P only): the screen | area under the curve at least 0.80, lower limit at least 0.70; the set must hold 20 or more positive and 20 or more negative records |
| L (D only): limits of agreement | the lower limit of agreement is -0.15 or more, and the upper limit is 0.15 or less |

The floors R, S and L are from the pattern of study 2 and from reasoning. No data chose them. The
coordinator accepted them as written (board #19703). They do not change after the stamp.

Gate L is one quantity: the two 95 % limits of agreement. It reads their point values and no
interval. The earlier text named a count of records within 0.15, which is a different quantity. A
reviewer found the two forms in one line (board #19935), and the author kept the limits because the
statistics section names them. The floors 20 of gate S are round numbers that no data chose. Under
them the interval of the area is too wide to read.

## The grade rule

The rule applies to each metric alone. Each primary set first gives the metric one of four outcomes.

- **Met:** all its gates are met on that set.
- **No gain:** the set misses gate C and the upper limit of the interval of the gain is under 0.05. Only
  then does the count of desaturations say as much as the index. A missed gate C with a wide
  interval is not proof of no gain. The value 0.05 is a round number that no data chose.
- **Not met:** the set misses a gate and does not show "no gain".
- **The index did not answer:** the index has one value on each record of the set, so it gives no
  order of nights. This outcome has its own name. It is not "no gain".

A set gives no outcome in these cases, and it does not decide:

- **Under 60 scored records for the metric:** `UNDERPOWERED`. The tool tests this first, so a set
  that also has a reference on under half of its records gives `UNDERPOWERED`.
- **The reference exists on under half of the records:** `UNKNOWN`.
- **Gate S with under 20 positive or under 20 negative records:** `UNKNOWN`.
- **A gate reads an interval that does not exist** (more than 1 % of its draws dropped): `UNKNOWN`.
- **The reference has one value on each record:** `UNKNOWN`.

The study has two primary sets, and a metric has one try, not two. The proposal reads the primary
sets that decide.

- **Met on each of them:** the result proposes `emerging`. It does not propose `validated`.
- **No gain on each of them:** the result proposes `heuristic`.
- **Different outcomes:** "not decided". No proposal.
- **Not met on each of them:** no proposal. The grade stays.
- **The index did not answer on each of them:** no proposal. The grade stays, and the result names the outcome.
- **No primary set decides:** no proposal.
- `clusteringIdx` has no gate C, and its grade is `heuristic` now. A missed gate leaves it there.
- **A partial set, or a set whose files change during the run:** `UNKNOWN`.
- A metric with figures and no gate gets no proposal from this study.

This study changes no code, no threshold and no grade. A grade change is a different pull request.

## What we expect

- H: a high rank correlation with the reference and no gain over `odi4`. A fixed line at 94 % mostly
  measures how long and how deep the desaturations are, which the count already follows.
- P: a failed gate A or S is probable. The detector reads saturation alone, and a scored central
  pattern often has small desaturations.
- D: the population holds only records with 20 or more scored events and 20 or more detected
  nadirs. Gate L is still probable to fail, because its limits read the full spread of the differences.

## The known-answer test

Before the read, the scoring tool runs on made-up records and must give these answers:

- a flat 96 % night with no event: each reference refuses or reads 0 events, and the tool scores no index;
- a night with planted dips of known area and known times: the reference burden equals the planted
  area within 1 %, and the reference share for D equals the planted share;
- a night with a planted 60 s cycle for one hour: the P reference reads that hour;
- the same night with the scoring moved to a different hour: the level-2 hit share falls to 0.
  (The first draft said 10 minutes. With the half rule a move of 10 minutes keeps the hit, so that
  known answer was wrong.)
- the same night at a different hour of the start: each index is the same;
- an index as good as `odi4` on 70 made-up records misses gate C with a wide interval: the outcome
  is "not met", and a copy of `odi4` gives "no gain";
- 19 made-up records with a scored episode: the set keeps the central index. 20 records: the minutes;
- 19 positive records: gate S gives `UNKNOWN`;
- an index of 0 on each of 70 made-up records: no correlation, no gain, each draw dropped, and the
  outcome is "the index did not answer";
- 12 made-up records with 10 at an index of 0: the tool counts the dropped draws. The gain has no interval;
- 96 % of records at a difference of 0 and 4 % at 0.6: the set misses gate L;
- an event window with 10 absent seconds of 81: the night has no H reference. With 5: the reference stays;
- "met" on one primary set and "not met" on the other: no proposal;
- made-up files in the format of each set give the same answers as the night in memory.

The tool ends its self-test with a pass line and joins the tool test run. It emits one
`tepna.verdict/1` object for each family and set.

## The order of the read

1. The coordinator reviews this text one more time.
2. The O9 repair reaches `main`. The author writes the commit, the hashes and the digests in the text.
3. The author stamps the text with `tools/pre-statement-stamp.mjs` and pushes it with its stamps.
4. The author runs the known-answer test of the scoring tool at the stamp commit and posts the
   SHA-256 of the tool. It must equal the hash in this text.
5. `--smoke N` can show time and counts. It shows no index and no correlation. It opens real files,
   so it runs after the stamp and only on a separate word of the coordinator. After a smoke run, only
   a repair of a reader can change. That repair is a dated note with the new tool hash. No floor, no
   reference and no statistic changes.
6. The coordinator gives the word to go.
7. The author, Jay, runs the one read. The result holds its output as it fell.

## Limits

- The saturation comes from a laboratory oximeter with its own averaging time. The ring averages
  differently, and the shipped thresholds were set for the ring. A pass supports `emerging` only.
- The people came to a sleep laboratory or a ward. They are not a sample of healthy users.
- A technologist scores hypopnoeas with the saturation in view, so the reference of H and D is not
  independent of the channel under test. Gate R alone overstates agreement. For D, the comparator
  question does not apply.
- Gate C of H can read too high. The reference of H is an area of the same saturation curve that the
  index reads, and `odi4` is a count from that curve. The index and its reference share the form
  "area", and the count does not. A met gate C of H therefore shows that an area follows an area
  better than a count does. It does not show that the index follows the breathing events better.
- Scoring rules differ between sets (3 % or 4 %, with or without arousal). The result names the rule
  of each set and pools no two sets.
- The study says nothing about one event. Its unit is the night, except P level 2.
- The author knows no primary set that scores periodic breathing. The only judge of family P is then
  the central apnoea index, which is a weaker reference, and level 2 has figures from 25 records only.
- The reference of H uses a fixed window, not the fitted window of the published method.
- The hours differ. Each reference is a rate for each hour of scored sleep. The shipped code has no
  stages, so each shipped rate is for each hour of the record. A person with much time awake gets a
  lower shipped rate for the same events. The rank correlation carries that difference, and the tool
  does not correct it, because the ring has no stages.
- On a set that scores periodic breathing, a record with no scored episode reads 0 minutes. The
  clinic possibly did not score the pattern on that night. Such a 0 lowers the agreement of an index
  that is correct.
- The cross-set rule can leave a metric "not decided". That is a result and not a failure of the study.

## Deviations

A change after the stamp is a new file, `<name>.note-N.md`, with its own stamps, written before the
result. This text does not change.
