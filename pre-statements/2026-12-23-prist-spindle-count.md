<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: the EEGDex spindle counts against expert marks (Prist)

**The stamped text.** Nobody edits this file after its stamp. A correction is a new file,
`2026-12-23-prist-spindle-count.note-N.md`, with its own stamps. No run starts before the GO of
the coordinator.

- **Study:** row Prist of `briefs/DEX-STUDY-SERIES-2026-12-22-BRIEF.md`. The row is not in the
  chart of `briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md`.
- **Written:** 2026-12-23, from the source of the shipped code at `origin/main` 1a87fc771, the
  registry, and the public page of each candidate set. The author downloaded nothing. The author
  opened no data file and read no label.
- **Changed:** 2026-12-23, after the answers of the coordinator in the pane. The author read the
  Results and the Methods of the MODA paper in full on its open page, and the rights box of the
  DREAMS record page. The closed list has the sets of the coordinator.
- **Changed:** 2026-12-23, after the statistics read of Lark (board #20902, S1 to S7). The match
  rule has an order. L3 to L5 read each cohort. The statuses have an order.
- **Changed:** 2026-12-23, later. The author read Warby 2014 in full. Only "The papers" changed,
  and no line moved.
- **Changed:** 2026-12-23, after the second read of Lark (board #20929, a pass on the statistics).
  N1 to N4 are in the text.
- **Stamped:** 2026-12-23, after the pass of Lark (board #21471) and the order of the coordinator
  (board #21469, item 2). The last change: the merge clause of Lark #21471, N1. The text fixes
  the seed and the t table.
- **Changed:** 2026-12-23, 17:20Z, after the EEG method read of Finch (board #21432) and the
  verdicts of Tern (board #21457). The band at each rate is a limit. The stage vote has four rules.
  A mark outside the span is not a refusal. Two overlapping marks merge.
- **Changed:** 2026-12-23, 16:40Z, after the read of Lark (board #21409) and the ruling of Tern
  (board #21411). The span of each expert has a test on the positions of its marks. A tie of
  `light` and `deep` gives `light`. The rates use the NREM minutes. L1, L2 and L3 come a second
  time with the removed marks as FN.
- **Changed:** 2026-12-23, 16:20Z, after the yes of the coordinator to open point 6. The freeze
  sentence was in the text first (draft `cbda3627…`). Then the author read the PDF of the set, pages
  1 to 22. Only facts of the set came in, each with its page. No line, no limit and no minimum count
  moved. Two input rules are new, and Lark reads them: the 30 s stage of an epoch, and the epochs
  that the rule does not read.
- **Changed:** 2026-12-23, 15:45Z, after the read of Lark (board #21363) and the ruling of Tern
  (board #21365). The lower end of L1, L2 and L3 is now a jackknife with a t factor. L5 has a
  leave-one-out condition. The span edge has a rule. The PDF has a freeze sentence.
- **Changed:** 2026-12-23, 15:14Z, after the answer of the owner (board #21338, relayed by the
  coordinator): the set is DREAMS, candidate B. The author read the readme and the licence file of
  the set, and took the digest of each file. The archive stays packed. The author opened no data
  file, no label and no page of the PDF. The sections for the data, the references, the statistics,
  the lines, the statuses and the limits now read one set.
- **Ordered:** the coordinator, typed in the pane of the author on 2026-12-23.
- **Author:** the fleet session Rook, an AI session, for the owner.
- **Result file:** `pre-statements/<date>-spindle-count-study.result.md`.
- **Trigger:** the owner permitted the download on 2026-12-23 (board #21338). The files are on the
  rig. The run waits for the stamp, the stamp check and the GO of the coordinator.

## The question

Do the spindle detections of EEGDex agree with the spindle marks of sleep experts on an open set?

1. **Primary:** by event. Does a detection of the shipped rule overlap an expert mark, and does
   each expert mark get a detection?
2. **Secondary:** by record. Does the count of detections for each record follow the count of
   expert marks for the same record?

The study does not ask if the spindle density has a meaning for health. The study does not test
the stage model of EEGDex.

## The metric

| Metric | Unit | Depth | Grade on main | Source |
|---|---|---|---|---|
| `spindleDensity` | /min | `research` | `heuristic` | `codegen/generated/eegdex-registry.js:45` |

The source comment of the rule says that no expert-scored spindle has judged it. That is the
reason for the grade `heuristic`. This study is that judgement.

## The code under test

The study tests `EEGDSP.detectSpindles(sig, fs, hypnogram)` in `eegdex-dsp.js` at `origin/main`
1a87fc771. The SHA-256 of the file is
`c9b370742c1b832dd641dd92ddedd007146ab6ec14074ac2536f442f20890cfa`. The stamp covers this commit
and this digest. The study changes no constant and no line of this file.

The rule, as main has it:

```js
var SPINDLE = { loHz: 11, hiHz: 16, envSec: 0.25, hiMult: 2.0, loMult: 1.4, minSec: 0.4, maxSec: 3.0,
  mergeSec: 0.2, holeGuardSec: 1.0, stages: { light: 1, deep: 1 } };
```

1. **Filter.** One band-pass biquad with a peak gain of 0 dB. The centre is 13.5 Hz and Q is 2.7.
   The filter makes one forward pass. A sample that is not finite goes in as 0, and a mask keeps
   its position.
2. **Envelope.** A centred moving RMS of `round(0.25 × fs)` samples.
3. **Epochs.** The rule reads each 30 s epoch whose stage is `light` or `deep`. It does not read
   an epoch shorter than 0.4 s.
4. **Baseline.** For each epoch, the baseline is the median of the envelope at each fourth sample.
   A sample in a counted flat run is not in the median. A baseline of 0 or less makes the epoch
   not eligible.
5. **Candidate.** A run of samples with the envelope above 1.4 × baseline. Two runs with a dip of
   0.2 s or less become one run.
6. **Detection.** A run of 0.4 s to 3.0 s whose peak is above 2.0 × baseline.
7. **Hole guard.** The rule drops a detection that is nearer than 1.0 s to a masked sample, and it
   counts the drop in `excludedByHole`.
8. **Epoch edge.** A run does not cross an epoch edge. A spindle on an edge can become two
   detections or none.

The output is a list of `{ atSec, durSec, peakRatio, epoch, stage }`, a `density` in detections
for each covered minute, a `population` object and a `reason`. The `reason` is `null` or one of:
`no-samples`, `no-sample-rate`, `no-hypnogram`, `no-staged-epoch`, `no-staged-nrem-epoch`,
`no-baseline-in-any-staged-epoch`, `every-staged-epoch-too-short`, `no-eligible-staged-epoch`.

The rule compares the envelope with its own median. Thus the unit of the signal does not change
a detection.

## The data

**The set: the DREAMS Sleep Spindles Database** (Zenodo record 10.5281/zenodo.2650142), the choice of
the owner on 2026-12-23. Candidate A, the MODA marks on MASS, is not in this study. The MODA paper
stays a source for the match rule and for the lines.

**What the readme of the set says.**

- 8 excerpts of 30 minutes of a central EEG channel, from whole-night PSG recordings.
- Two experts marked the spindles, each one independently.
- A sleep laboratory of a Belgian hospital recorded them with a digital 32-channel polygraph
  (Brainnet, MEDATEC, Brussels). The files are in EDF.
- The readme gives no count of persons, no sample rate and no scored span.

**What the PDF of the set says** (`The DREAMS Databases and Assessment Algorithm.pdf`, read on
2026-12-23 after the freeze). Each fact names its PDF page:

- The 8 recordings come from patients with different pathologies: dysomnia, restless legs
  syndrome, insomnia, and apnoea/hypopnoea syndrome (p. 19). They are not healthy sleepers.
- The ages are 31 to 53 years. Four excerpts are of women and four of men (pp. 19 and 20). The PDF
  gives one recording for each excerpt and no person names.
- The sample rate is 200 Hz for excerpts 2 and 4 to 8 (pp. 19 and 20). It is 100 Hz for excerpt
  1 and 50 Hz for excerpt 3.
- The channel that the experts scored is C3-A1 for excerpts 1 and 3, and CZ-A1 for the other six
  (pp. 19 and 20).
- Each excerpt is 30 min of a whole night. The PDF gives its start and end in the night (pp. 19 and
  20). The authors chose no good spindle epochs and no clean epochs (p. 19).
- Expert 2 scored only the first 6 excerpts (p. 19). Excerpts 7 and 8 have no file of expert 2
  (p. 20).
- The experts did not see the sleep stages (p. 19).
- Each excerpt has a hypnogram file. It gives one Rechtschaffen and Kales stage for each 5 s
  (pp. 20 and 21). The codes: 5 wake, 4 REM, 3 S1, 2 S2, 1 S3, 0 S4, −1 movement, −2 or −3
  unknown.
- The marks are start and duration in seconds, from the start of the excerpt (p. 20).
- The PDF gives the count of marks of each expert for each excerpt (pp. 19 and 20). Expert 1 has
  355 marks in total. The smallest count is 5, in excerpt 3. Expert 2 has 409 marks on excerpts 1
  to 6.

**The span.** The PDF names 30 min of scoring for each excerpt and no shorter span. The record page
said that the marks of expert 1 stop after 1,000 s. The PDF does not say that, and the author did
not read a mark. The two sources disagree, so the study fixes a test now, before any read of a
mark (Lark #21409, M1).

**The span test.** The stamp check counts the marks of expert 1 that start after 1,000 s, for each
excerpt:
- If that count is 0 in all 8 excerpts, expert 1 has the span 0 to 1,000 s. That span
  holds for each excerpt. The edge rule of the input path applies at 1,000 s.
- Otherwise the scored span of expert 1 is the full excerpt.
- The marks of expert 1 can stop at 1,000 s in some excerpts only. Then the span stays the full
  excerpt. The result then names those excerpts beside L1 and L3 as a limit (Tern #21414).
- The same test applies to expert 2 by itself, on its 6 excerpts.
- The span that both experts scored is the overlap of the two spans.

This test reads the positions of the reference only, never a detection. Thus no result of the rule
can move it. It overrides the rule "not from the positions of the marks" for this case only.

**Why the test matters.** If expert 1 stopped at 1,000 s and the span were 30 min, 800 s of each
excerpt would have no reference. Each detection there would be an FP. L1 and L3 would then fail
for a fault of the reference.

**The minimum counts against the PDF.** 8 excerpts and 355 marks of expert 1 are above 6 and 200.
These counts come before the exclusions of the input path, so the run can still give
`UNDERPOWERED`. The freeze holds: the limits of 6 and 200 did not move.

**The files on the rig,** in `/srv/data/prist-dreams-2026-12-23/`, with the digest of each:

| File | Bytes | SHA-256 |
|---|---|---|
| `DatabaseSpindles.rar` | 47,193,215 | `4eee1f20141a3496c45b241c6b8cee7701774596c9a717c4c6a9e0f347b45818` |
| `Dreams License.txt` | 16,125 | `e030564aa40b253ae5f3cca57344ea66d81e3a360b70c2a951985498f8cc08e4` |
| `readme.txt` | 3,467 | `d9b556900d0308cd9d23d13229055472525e7e1c6380ec187c329286e3588f39` |
| `The DREAMS Databases and Assessment Algorithm.pdf` | 1,551,338 | `ac4cc4560c7afb75b58cd5c04a6a88854738a5835d5fdde1d3b0d439e0e69fa2` |

The stamp covers these four digests. After the GO of the coordinator, the tool unpacks the
archive. The result lists the digest of each unpacked file.

**The licence, read in the licence file and in the readme.** The set is under Creative Commons
Attribution-NonCommercial-NoDerivs 3.0 Unported. The study obeys each term as follows:

1. **Attribution.** The readme asks that each use of the set credits University of Mons, TCTS
   Laboratory (Stéphanie Devuyst, Thierry Dutoit), and Université Libre de Bruxelles, CHU de
   Charleroi Sleep Laboratory (Myriam Kerkhofs). The result file and each surface that shows a
   result of this study carry that credit, the name of the set and the licence name.
2. **No endorsement.** Section 4(c) forbids a claim of a link to the authors or of their support. No
   text of the study says that the authors checked, supported or agreed with EEGDex.
3. **Non-commercial.** Section 4(b). The study is research on an Apache-2.0 open-source product. It
   sells nothing and charges nothing.
4. **No derivatives.** Section 3 gives no right to make an Adaptation. The tool reads the files of
   the set as they are. It writes no converted copy of a signal or of a mark list. It writes only
   counts, rates and statistics.
5. **No copy leaves the rig.** The study distributes no file of the set. No file of the set and no
   part of one goes into a repository, a fixture, a board post or a result file (board #21338).

**One fact for the owner.** A `PASS` changes a grade in the shipped product. The licence forbids a
use "primarily intended for or directed toward commercial advantage". The product has no commercial
use now. If that changes, the owner reads the licence again.

## The input path

1. **Channel.** The one central channel of each excerpt, the channel that the experts saw. EEGDex
   reads one channel. No other channel goes in.
2. **Sample rate.** The rate of the file. The study does not resample and adds no filter. The rate
   in the EDF header must equal the rate of the PDF, else the tool refuses. Excerpt 3 at 50 Hz is
   above the 40 Hz floor of the tool, and its Nyquist limit of 25 Hz is above the 16 Hz band edge.
   - The band filter of the rule keeps Q = 2.7 at each rate. Thus its band gets narrower near the
     Nyquist limit. Finch and Tern computed the −3 dB band from the shipped coefficients (board
     #21432, #21457): 11.28 to 16.12 Hz at 200 Hz, 11.44 to 15.83 Hz at 100 Hz, and 12.04 to
     14.93 Hz at 50 Hz.
   - The study tests the shipped rule, so it changes no filter. The result reports L1, L2 and L3 a
     second time for the six excerpts at 200 Hz. That set is a description with no line.
3. **Signal file.** The tool reads the EDF file of each excerpt. It does not read the text copy of
   the signal.
4. **Stages.** The rule needs a hypnogram of 30 s epochs. The set gives a hypnogram file for each
   excerpt, with one stage for each 5 s. The study uses it:
   - Each 5 s value maps first. S1 and S2 map to `light`, and S3 and S4 to `deep`. Code 5 maps to
     `wake`, and code 4 to `rem`. Movement and unknown map to no stage.
   - Each 30 s epoch takes six values, from the start of the excerpt. Its stage is the most frequent
     mapped value. The four rules of the vote (Tern #21457):
     1. Movement and unknown values vote, as "no stage". Thus two S2 and four unknown values give
        no stage.
     2. A tie of `light` and `deep` alone gives `light`, because both are NREM (Lark #21409). A tie
        of three values gives no stage. Each other tie gives no stage.
     3. An epoch with fewer than six values gets no stage, and the result counts it. A hypnogram
        that differs from the signal by more than one epoch is a refusal.
     4. An epoch that a span edge cuts takes its stage from all six values. Only its part inside
        the span has a score.
   - The result counts each kind of tie.
   - The result reports the count of tie epochs and of epochs with no stage.
   - The study never uses the EEGDex stage model and never takes a hypnogram from another DREAMS
     archive.
5. **Epochs that the rule does not read.** The rule reads only `light` and `deep` epochs. The
   experts scored with no stages, so a mark can fall in a wake, REM or unstaged epoch. The study
   removes such a mark from the reference. A mark that crosses into such an epoch counts by its
   start. The result reports the count of removed marks for each excerpt. The minimum counts read
   the reference after this removal.
   - A mark that starts in a wake epoch and ends in an NREM epoch leaves the reference. A detection
     on its NREM part then counts as an FP. This works against the rule, and the study accepts it.
   - **This rule came after the PDF read,** and thus after the author saw the counts of marks. It
     can only raise recall and F1. Thus the result reports L1, L2 and L3 a second time, with each
     removed mark as an FN. That second set is a description with no line (Tern #21411).
   - If a line passes only with the removal, the result says so in its first lines.
6. **Span.** The rule runs only on the span that the experts scored. The span comes from the
   document of the set, not from the positions of the marks. If the span of expert 1 stops before
   the end of the excerpt, that end is an edge like the start of the excerpt:
   - The rule runs once for each span, on the signal cut to that span. Each edge is then a start
     or an end of the signal, with the cold filter of a start (Lark #21391, N1).
   - The signal stops at the edge, so no detection crosses it.
   - A mark that crosses the edge is cut at the edge. A mark that starts after the edge is not in
     the reference.
   - The same rule applies to the span of expert 2 and to the span that both experts scored.
7. **No warm-up cut.** The filter starts cold at the start of each block. The study removes no
   detection for that reason.

## The references

- **Reference 1, for the lines:** the marks of expert 1, on the span that expert 1 scored in each
  excerpt.
- **Reference 2, a description only:** the marks of expert 2, on the excerpts and the span that
  expert 2 scored. It has no line.
- **The two experts against each other,** on the span that both scored: the same match rule, with
  expert 2 in the place of the rule and expert 1 as the reference. Thus the recall is the share of
  the marks of expert 1 that expert 2 found. The precision is the share of the marks of expert 2
  that expert 1 also marked. The two change places if expert 2 becomes the reference.
- This agreement is a reference level, not a ceiling. A detector can agree with expert 1 better
  than expert 2 does. It has no line. The study does not merge the two experts.

## The statistics

**Match rule.** The overlap of a detection and a mark is their intersection divided by their
union. The tool makes the list of all pairs with an overlap of 0.2 or more. It sorts the list by
overlap, largest first. It takes a pair when neither its detection nor its mark is in a taken
pair.

Between two pairs with the same overlap, the pair with the earlier start of the detection
goes first. If the detection is the same, the pair with the earlier mark goes first. A taken pair is a TP. A detection in no taken pair is an FP. A mark in no taken pair
is an FN.

The two papers report this rule, and this draft adds the order. One point is not certain. The
MODA paper explains the union as the "sum of the length of the event and the detection". If it
divides by that sum, its limit of 0.2 is a limit of 0.25 for the usual union. Then the rule of
this draft is a little easier than the rule of that paper.

No line depends on it, because the
lines are the lines of this study. The study also reports the result at 0.1, 0.25 and 0.3, with
no line on them.

The rule has two known costs. A detection across two marks gives one TP and one FN. A spindle
that an epoch edge splits gives one TP and one FP.

**The unit.** The unit is the excerpt. The readme gives no count of persons, so the study does not
assume one person for each excerpt.

**By event.** Recall = TP / (TP + FN). Precision = TP / (TP + FP). F1 is their harmonic mean. The
study pools the counts over the checked excerpts. An excerpt with no mark stays in the pool, and
each detection in it is an FP.

**By excerpt.** The rate of an excerpt is a count divided by its NREM minutes: the `light` and
`deep` minutes inside the scored span (Lark #21409). The ratio of L5 uses the same minutes. The study reports
the Spearman correlation between the rate of detections and the rate of marks over the excerpts, as
a description with no line: 8 values are too few for a line on a correlation. The study computes
the ratio detections / marks for each excerpt with 5 marks or more, and the median of the ratio. It
reports the count of excerpts with fewer than 5 marks, and the F1 of each excerpt.

**Lower end for L1, L2 and L3: a jackknife with a t factor.** Let m be the count of checked
excerpts. The tool computes the pooled quantity Q on all m excerpts. Then it computes Q again m
times, each time without one excerpt. These are the leave-one-out values Q(1) to Q(m), and Q(.)
is their mean.

The delete-one jackknife standard error is SE = sqrt( (m − 1) / m × Σ (Q(i) − Q(.))² ). The lower
end is Q − t × SE. Here t is the upper 0.975 point of the t distribution with m − 1 degrees of
freedom. For m = 8 that is 2.365, for m = 7 it is 2.447, and for m = 6 it is 2.571. This table is
fixed. An m below 6 gives `UNDERPOWERED`, so it needs no t.

**Why not the bootstrap.** A percentile bootstrap on 8 units gives an interval narrower than its
nominal 95 %. In made-up sets of Tern (board #21365), its lower end was above the true F1 in 5.8
to 8.9 % of the sets. The nominal share is 2.5 %. The jackknife with t gave 2.9 to 5.5 %.

The jackknife is still too narrow when the excerpts have unequal counts of marks. Thus the lower end
says less than a nominal 95 %, and the result states this.

**The bootstrap, a description only.** The result also reports a percentile bootstrap of 2,000
draws, 95 %, with the fixed seed 20261223. A draw takes the checked excerpts with
replacement, the same count as the check.

With n values, the lower end is value number
k = ceil(0.025 × n) from the smallest, and the upper end is value number n + 1 − k. No line reads
this interval. A draw in which a quantity has no value is not in the interval of that quantity.
The result reports the count of such draws.

**Leave-one-out for L5.** The tool computes the median ratio again m times, each time without one
excerpt. The result reports the smallest and the largest of these m medians.

**A leave-one-out value with no value.** If Q has no value without one excerpt, the lower end of
that line has no value. The line then does not pass, and the result names the excerpt.

**Absence.** A record with no mark has no recall, and the value is `null`. A record with no
detection has no precision, and the value is `null`. Neither value is 0.

## The lines

The author proposes these lines. The coordinator can change them before the stamp. After the
stamp, no line moves. Each line reads reference 1.

| Line | Quantity | Passes when |
|---|---|---|
| L1 | F1 by event | the jackknife lower end is 0.40 or more |
| L2 | recall by event | the jackknife lower end is 0.30 or more |
| L3 | precision by event | the jackknife lower end is 0.30 or more |
| L5 | median ratio detections / marks, by excerpt | the median and each of its m leave-one-out medians are from 0.67 to 1.50 |

L4 of the earlier draft, the correlation by person, is now a description (see "By excerpt"). The
name L5 stays, so that the reads of Lark stay valid. L5 has no interval. The leave-one-out
condition stops one excerpt from carrying it.

**The expected result, stated before the run.** Warby 2014 gives an F1 from 0.21 to 0.52 for six
detectors of this family in an older cohort. Lark estimates that a lower end of 0.40 on 8
excerpts needs a point F1 of about 0.47 or more, if the spread of F1 between excerpts is near
0.1. That is an estimate, not a measurement. Thus a `FAIL` on L1 is the likely result. A `FAIL`
is a valid answer of this study, not a surprise.

**Why the lower lines.** The earlier draft had 0.50 for F1 in the younger cohort of MODA and 0.40
in the older one. The reference here is one expert, not a consensus of five. One expert against a
consensus has an F1 of 0.76 and 0.65 in the two MODA cohorts. Thus one expert is a noisier
reference, and the study takes the lines of the older cohort.

**Minimum counts.** The study needs 6 checked excerpts or more, and 200 marks of reference 1 or
more on the checked spans. The counts come from the reference after the exclusions, after the
merge of overlapping marks and after the removal of step 5 (Lark #21471, N1). The L5 rule of "5
marks or more" reads the same reference. No result of
the rule decides them. Below that, the status is `UNDERPOWERED`.

**Where 200 comes from.** The mean density of the MODA consensus is 3.8 marks each minute, in N2.
If expert 1 scored 1,000 s of each excerpt, 8 excerpts give 133 min. Only a part of that is N2.
Thus the author expects some hundreds of marks, and 200 is below that. This is an estimate, not a
count: the author did not read a mark.

**No minimum for detections.** With 200 marks, a recall of 0.30 needs 60 TP. Thus few detections
are a `FAIL` on L2, on purpose, and not `UNDERPOWERED`.

**What a line needs.** These are estimates, not measurements. With 8 excerpts, the lower end of F1
is set by the spread between the excerpts, not by the count of marks. The author does not compute
the needed value, because the spread is not known before the run.

**Where the lines come from.** The MODA paper reports a mean F1 of 0.76 for one expert against
the consensus of the other experts in the younger cohort, and 0.65 in the older cohort. Its best
detector reaches 0.72 on all persons, and the next one 0.71 with a recall of 0.80 and a precision
of 0.65. Warby 2014 reports an F1 from 0.21 to 0.52 for six detectors in an older cohort. The lines
are below the experts, because the grade that a pass proposes is `emerging`, not `validated`. The
author read these numbers in the Results of the two papers.

**What the full read of MODA gives for the match rule.**

- The match rule of this draft is the rule of the paper: intersection divided by union, a limit
  of 0.2, and one detection for each mark. The other detections on the same mark are FP.
- The paper says "union (sum of the length of the event and the detection)". The study uses the
  union in its usual sense: the span that the two cover together.
- The MODA consensus has no mark shorter than 0.3 s or longer than 2.5 s. The rule keeps 0.4 s to
  3.0 s. The spans of the DREAMS marks are not known before the run. The result reports the count
  of marks of reference 1 shorter than 0.4 s.

## The statuses and the grade rule

The study gets one status, in this order:

1. `NOT_RUN`: no stamp, no permit, or a refusal of the tool.
2. `UNDERPOWERED`: a minimum count is not met. The lines get no reading.
3. `FAIL`: one line or more of L1, L2, L3 and L5 does not pass.
4. `PASS`: L1, L2, L3 and L5 pass.

A `PASS` proposes `emerging` for `spindleDensity`, in a pull request of its own. Each other
status keeps `heuristic`. A `FAIL` closes the idea: the study does not tune a multiple and does
not run again.

A `PASS` on 8 excerpts is a small base for `emerging`. The pull request states the count of
excerpts, the count of marks and that one expert is the reference. The coordinator or the owner can
refuse the grade on that base. This is the choice of the author.

A status of `UNDERPOWERED` does not close the idea. A later study on another open set, with its own
pre-statement, can ask the question again. This is the choice of the author.

A line that fails only because its interval is wide is a `FAIL` too. The minimum counts are the
only guard against that, and the author accepts the cost.

There is one run. The result file reports each line, each count and each excluded record.

## What we expect

The author expects a `FAIL` on L3 for precision. The multiples of the rule come from a simulator
that plants a 13.5 Hz burst on a clean background. A real N2 record has alpha bursts and muscle
activity in the 11 Hz to 16 Hz band, and a rule with one relative threshold marks them. The author
does not expect a problem with recall.

## The known-answer test and the refusal test

The scoring tool has a self-test on made-up input. The self-test runs before each real run, and
it joins the tool test run.

**Known answers.** A made-up signal of noise with planted 13.5 Hz bursts at known times, and a
made-up list of marks:

- marks equal to the planted bursts: recall 1, precision 1;
- marks moved by 2 s: TP 0, and recall and precision 0, not `null`;
- an empty list of marks: recall `null`, and each detection is an FP;
- a signal with no burst: precision `null`, and each mark is an FN;
- two detections on one mark: one TP and one FP;
- two detections with the same overlap on one mark: the earlier one is the TP;
- one detection across two marks: one TP and one FN;
- an excerpt with marks and no detection, and a draw of that excerpt only: precision `null`;
- a pair with a ratio of 0.19 does not match, and a pair with 0.20 matches.
- the jackknife on 8 made-up excerpts of 10 marks each. With 2, 4, 6, 8, 2, 4, 6 and 8 TP, the
  pooled recall is 0.5, SE is 0.0845 and the lower end is 0.3001, to 4 places;
- the same excerpts with 6 TP each: SE 0, and the lower end equals the pooled recall of 0.6;
- an L5 case in which one excerpt moves a leave-one-out median out of 0.67 to 1.50: `FAIL`.

**Refusals.** The tool refuses, with a named reason and exit 2, in each of these cases:

- the commit or the digest of `eegdex-dsp.js` is not the stamped one;
- the count of files or the digest of a file is not the stamped one, before or after the unpack;
- the tool would write a file of the set, or a converted copy of a signal or a mark list;
- a path is in a closed set of the list below;
- a record has marks but no signal, or a signal but no marks file of expert 1;
- a marks file of expert 2 is absent for one of excerpts 1 to 6. For excerpts 7 and 8 its absence
  is a fact of the set (PDF p. 20), not a refusal;
- the hypnogram differs from the signal by more than one 30 s epoch;
- the sample rate is absent, or it is below 40 Hz;
- a mark is outside the full excerpt. A mark outside the scored span only follows the edge rule of
  the input path (Finch #21432, F3);
- the stamp file is absent.

**Two marks of one expert that overlap** become one mark, from the first start to the last end.
The result counts these pairs for each expert. Two marks that only touch stay two marks (Finch
#21432, F4; Tern #21457).

**Exclusions.** A record for which the rule gives a `reason` is not a refusal. The tool excludes
it, names the reason and counts it. The checked count plus the excluded count is the eligible
count.

## The closed sets

This study reads no file of these sets. The coordinator holds the list and completes it.

- SHHS, MESA, CFS, STAGES, ISRUC and DREAMT.
- The last 9 records of `nsrdb` (board #19340).
- The held-out clinic sets of the stage net. The coordinator holds their names.
- From the coordinator, 2026-12-23: INCART, SVDB, LTAFDB, SHDB-AF, Fantasia, BUT QDB,
  mimic-perform-af, cinc2017 half C, slpdb, dcsm, the edb labels, the held qtdb records, EESM17,
  EESM19, EESM23, cmeeg-osf-gx36m, sleep-edfx for stages, the blind POPANE studies and the 21
  CVHR second-read nights.
- Each MASS record. Candidate A is not in this study.
- Each other DREAMS archive of Zenodo 2650142. The study opens `DatabaseSpindles.rar` only.
- The `Automatic_detection_excerpt` files in the archive. They hold the output of the detector of
  the authors of the set. The tool does not read them.
- The text copy of the signal, `excerpt.txt`. The tool reads the EDF file only.

## The papers

| Paper or page | Used for | Read state |
|---|---|---|
| Lacourse, Yetton, Mednick, Warby 2020, Sci Data 7:190, doi 10.1038/s41597-020-0533-4 | candidate A, the match rule, the expert F1, the counts | FULL TEXT READ for Results, Methods, Data availability and the rights text, on the open page of the publisher, 2026-12-23. Introduction, Discussion, the tables, the figures and the supplement: not read |
| Warby et al. 2014, Nat Methods 11:385-392, doi 10.1038/nmeth.2855 | the origin of the by-event method, of the 0.2 limit and of the tie rule | FULL TEXT READ, 2026-12-23: the author manuscript PMC3972193, as text from the open archive. All sections and the figure legends. The figures, the supplement and its pseudo-code: not read |
| Zenodo record 10.5281/zenodo.2650142 (the DREAMS sets) | the set, its licence and its limit | the record page, through a tool summary with quotes; a direct read got a 403 |
| `readme.txt` and `Dreams License.txt` of the set | the set, the attribution and the licence terms | FULL TEXT READ on the rig, 2026-12-23, 15:13Z |
| `The DREAMS Databases and Assessment Algorithm.pdf` of the set | the scored span, the sample rate, the stage files | FULL TEXT READ for pages 1 to 22 on the rig, 2026-12-23, after the freeze. Pages 3 to 18 and 22 are of other DREAMS sets. Pages 23 to 37: not opened |
| Devuyst et al. 2011, the paper of the DREAMS spindle set | the set | NOT READ; the author has no verified reference for it |

**What the read of Warby 2014 gives.**

- The match rule is the same: intersection divided by union, a limit of 0.2, and one detection for
  one mark. With an exact tie, the paper takes the pair that is first in time. The tie rule of
  this draft agrees with it.
- Its set is another one: 110 persons of the Wisconsin Sleep Cohort, mean age 57 years, 1,987
  marks. That set is not a candidate here.
- Its six detectors have an F1 from 0.21 to 0.52 in that older cohort. The best one stays at 0.53
  after a tuning on the same marks. One expert against the other experts has 0.67.
- For the density by person, its detectors have an r squared from 0.01 to 0.38.
- Three of its detectors use a band-pass filter, a moving RMS and a constant threshold. The EEGDex
  rule is of that family. Thus the older cohort is the harder one for the rule, and L1 at 0.40
  there is near the best published value of that paper.
- The paper says that a tuning with no reference marks is arbitrary. This study tunes nothing.

The MODA paper is under CC BY 4.0. The numbers of its Supplementary Table 2 (each detector in
each cohort) are not in this draft, because the author did not read the supplement.

## Limits

1. The study gives the rule the expert stages of the set. The
   product gives the rule its own stages. A pass does not cover the product path from a raw night
   to a density.
2. 8 excerpts of 30 min are a small set. The interval is wide, and one odd excerpt moves it.
3. The reference is one expert. The result also gives the agreement of the two experts, as a
   reference level.
4. The lower end of L1, L2 and L3 is a jackknife on m excerpts. It is narrower than a nominal 95 %,
   mainly when the counts of marks differ between excerpts.
5. The stages are Rechtschaffen and Kales stages for each 5 s. The study maps them to 30 s epochs by
   a rule of its own. An expert who scored 30 s epochs can give another stage at a stage change.
6. The set uses a laboratory electrode at a central site. EEGDex also reads headbands with frontal
   channels. A pass supports `emerging` and no more.
7. The recordings are of patients with sleep disorders, aged 31 to 53. The authors chose no clean
   epochs. A pass or a fail on them does not describe healthy sleepers.
8. The removal of marks in wake, REM and unstaged epochs fits the product, which reads NREM only.
   It drops a part of what the experts saw, and the result reports that part.
9. Excerpt 3 has 5 marks of expert 1 and 44 of expert 2. The two experts differ much there. Expert 1
   stays the reference, and the leave-one-out values show the effect of that excerpt.
10. Against 200 Hz, the band of the rule is 40 % narrower at 50 Hz and 9 % narrower at 100 Hz.
    Excerpts 1 and 3 thus read less of a spindle at 11 to 12 Hz or 15 to 16 Hz. The second set of
    L1 to L3 reads the six 200 Hz excerpts. It shows if the rate carries a result.
11. The multiples of the rule come from a simulator, and no expert mark tuned them. The study tunes
   nothing.

## Open points for the coordinator

1. The set is DREAMS (owner, board #21338). Closed.
2. The lines now take the older limits of the earlier draft. These are L1 0.40, L2 and L3 0.30,
   and L5 0.67 to 1.50. L4 is a description. They are the choice of the author. Lark reads them.
3. The minimum counts: 6 excerpts and 200 marks of reference 1. The choice of the author.
4. The stage rule. The set has a hypnogram for each excerpt, so the `light` branch of the earlier
   text left. The 30 s rule and the removal of marks outside `light` and `deep` are new. The author
   wrote them after the PDF read and before any read of a mark. Lark reads them.
5. The 40 Hz floor of the tool is the choice of the author. The rule has no floor.
6. **The PDF of the set.** Closed: the coordinator said yes. The author read it after the freeze
   below.
   - **Freeze, fixed now, before any read of the PDF.** No line, no limit and no minimum count moves
     after the read of the PDF. The stamp adds only facts of the set: the scored span, the sample
     rate, the montage and the stage files. This text names each fact that it took from the PDF,
     with the page.
7. A `PASS` on 8 excerpts proposes `emerging`. The coordinator or the owner can refuse that.

## Deviations

None. The study has not started.
