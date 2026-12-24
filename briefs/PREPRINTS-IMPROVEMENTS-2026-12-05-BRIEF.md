<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-24 (PP-11, the last unit, adds the table to the papers index page) · **2026-12-22 (Heron), re-read against main:** each other unit of section 2.12 is on main, from #7180 to #7745. Kestrel decided section 2.11 on board #18482: the table takes the two SHHS1 rows only, and the optical rMSSD row stays out of each paper text. · **Created:** 2026-12-05

VERIFIED-BY tools/paper-claim-markers.mjs#export const INDEX_PAGE = 'papers/papers.html';

# Preprints: what the PP-1 re-read found, and eleven improvements

Unit PP-1 read each file in `papers/` against `origin/main`. This brief lists the improvements
that the re-read supports. Each item has a recommendation. Each number below is an aggregate
that a paper or a committed record already publishes.

## 1. What the re-read measured

- Population: 24 files in `papers/` at the start of the unit. A 25th, `wearable-clocks-stratum1`,
  landed on 2026-12-05 during the unit. At the start the gate `tools/paper-claim-markers.mjs`
  checked 21 files and read 435 CLAIM markers. It excluded 3 files, and the index
  `papers/papers.html` is one.
- The papers follow their records. In late November each paper with a producer got a dated
  block that binds its numbers to `analysis/published-numbers/`.
- The index did not follow the papers. 15 of its 22 cards and its header showed a number that
  the paper has withdrawn or measured again. PR #7102 corrected them.

### 1.1 The ledger on 2026-12-05

Each re-run used the committed producer. The PR or the record holds the command, the commit
and the population.

| paper | verdict | evidence |
|---|---|---|
| `papers.html` (index) | PROSE-ONLY | #7102 |
| `ppg-ecg-hrv-validation` | RECOMPUTED | #7116: 30 nights of one subject, 1,961 epochs, 11 bound digits moved |
| `ppg-quality-gate-pooling` | RECOMPUTED | #7116: 19 nights of one subject, 1,335 epochs, 8 bound digits moved |
| `null-calibration` | RECOMPUTED | `tools/acc-acc-control.mjs` reproduces the 2026-11-25 record (108 of 111 nights scored). The record of 2026-12-05 adds the ±240 s window: 5 of 12 nights |
| `wearable-clock-drift` | CURRENT | it binds the same 2026-11-25 record, and each claim reproduces |
| `sensor-trio-nights` | PROSE-ONLY | #7123; `tools/tch-pooled-hat.mjs` reproduces the record of 127 nights |
| `acc-respiratory-rate` | PROSE-ONLY | #7123 (banner); its re-run waits for the browser lane |
| `synthetic-data-frontier`, `dead-ends` | CURRENT | no producer; the text agrees with the papers that it cites |
| `wearable-clocks-stratum1` | CURRENT | written on 2026-12-05 by its own unit |
| `odi4-ahi-bias` | CURRENT | the 2026-09-22 record stands; no SHHS re-run (coordinator decision) |
| `oximeter-sleep-staging` | BLOCKED | its cache is private and its blind reads ran one time |
| `known-clock-recovery` | BLOCKED | its corpus sat in a temporary directory and is absent (2.9) |
| the papers with a browser producer | BLOCKED | the one browser lane of the machine was busy during the unit (2.10) |

The last row covers `timestamp-pathology`, `rmssd-equivalence`, `qrs-yield`,
`cgm-hrv-coupling`, `nights-icc`, `hrv-age-confound`, `treatment-response`,
`robustness-benchmark`, `cpap-flow-reference`, `sigma-no-reference` and the census of
`effort-typing-null`. The page `timestamp-pathology-analysis` is the harness of its paper and
has no verdict of its own. No conclusion moved in a paper that ran again.

## 2. Improvements

### 2.1 Bind the index cards to the records

The index has 0 CLAIM markers, so a card can drift from its paper and no gate reports it.
That is how 15 cards went stale in five weeks.

**Recommendation: do it.** Put a CLAIM marker on each number in a card. Then remove the index
from the exclusion list of `tools/paper-claim-markers.mjs`. Cost: one PR, no new tool.

### 2.2 A paper's abstract must agree with its own correction block

Three papers keep an original number in the abstract while a later block in the same paper
gives a different one.

| paper | abstract | later block in the paper |
|---|---|---|
| `null-calibration` | planted offset recovered on 1 night of 13 | 4 of 100 nights (2026-11-25) |
| `acc-respiratory-rate` | title says 172 hours | 71.5 h over 14 scored nights |
| `effort-typing-null` | 370 central and 31 obstructive, 401 events | record says 392 published, 340 by the rule |

**Recommendation: do it, one PR for each paper.** State the current number first and keep the
original as history. A reader who stops at the abstract must get the number that reproduces.
PP-1 did not make this change. These papers keep the original text beside a dated correction
as a convention, and a change of that convention is an editorial decision.

### 2.3 Redraw or mark the figures that show a superseded result

`qrs-yield` Figure 1 (bottom panel) and `rmssd-equivalence` Figure 1 draw the July 2026 run.
The text beside each figure now states the opposite sign or a larger bias.

**Recommendation: redraw both from `tools/analysis-rerun.mjs --figures`.** If a redraw is not
possible, print "superseded" on the figure itself. A caption alone is not sufficient.

### 2.4 `ppg-quality-gate-pooling`: change the title

The title states an inversion. The committed producer does not reproduce it: the shipped SQI
ranks first pooled (AUC 0.804) and within nights (0.874), over 1,335 epochs and 19 nights.

**Recommendation: retitle the paper as a method note** ("evaluate a gate within recordings").
Keep the original result as a section that says it has no producer.

### 2.5 `cpap-flow-reference`: one drift value, with its interval

The drift slope has three values over three runs: +0.589, +0.791 and +0.839 s/day. Only the
last has a committed record (19 nights, residual SD 6.52 s).

**Recommendation: state the committed value with a bootstrap interval** from
`tools/resp-acc-headless.mjs`, and say that the first two have no record.

### 2.6 `effort-typing-null`: close the census gap or withdraw the counts

The paper's own rule keeps 340 apneas over 28 nights. The published total is 52 above that,
and no cut of the corpus reaches it.

**Recommendation: re-run the effort ratios and the AUC on the 340 events** and replace the
counts. The paper has the status PARKED, so this has low priority.

### 2.7 Retire or refresh `papers/PAPERS-AUDIT.md`

Its last reconciliation is 2026-07-08. It gives a status for each paper that the papers no
longer hold.

**Recommendation: replace it with a generated table.** A small tool reads each record's
`producerCommit` and date and prints one row for each paper. A hand ledger went stale twice.

### 2.8 Remove the stale labels

`cpap-flow-reference` says "DRAFT — figures pending" and has no figure. Its numbers have a
committed record, so a figure can come from the producer. The `dead-ends` card says seven
walls and its tag says 23. #7123 removed the same banner from `acc-respiratory-rate`, which
has three figures.

**Recommendation: draw the figure for `cpap-flow-reference` in the PR of 2.5, and correct the
tag in the PR of 2.1.**

### 2.9 Give `known-clock-recovery` a substrate that outlives a reboot

Its record names `/tmp/kc-corpus`. That directory is absent, so the paper cannot run again.

**Recommendation: build the substrate from the corpus with a committed command,** and write
the command into the paper's reproducibility section.

### 2.10 A re-run schedule in place of a manual re-read

The synthetic producers are deterministic, and their records give the run times: about 45 min
for the seven pages of `tools/analysis-rerun.mjs --paper-scale`.

**Recommendation: a weekly timer runs them and compares each result with its record.** A
difference opens one RESIDUE row. The browser lane rule (board #12867) decides the hour.

### 2.11 A real-versus-synthetic table (owner question, 2026-12-04)

The NAS holds the real corpora on this machine: the owner's recordings and five NSRR sets. The
records already allow three comparisons with no new run.

| quantity | synthetic | real | real population |
|---|---|---|---|
| optical rMSSD bias against ECG | +8.2 % (`rmssd-equivalence`, 220 windows) and −10.4 % (`qrs-yield`, 365 windows) | +4.08 % (2026-12-04) | 30 nights, 1 subject, 1,961 epochs |
| ODI-4 against AHI, slope | 0.812 (`robustness-benchmark`, 20,000 patients) | 0.107 against scored AHI, 0.536 against the expert index | SHHS1, 5,136 and 4,932 records |
| severe-stratum ODI-4 bias, events/h | −7.24 | −50.4 | SHHS1, 3,008 severe records |

The two synthetic harnesses disagree in sign on the optical bias, and the real value is
between them. The synthetic ODI slope is far above each real slope.

**Recommendation: add this table to the index page, and add one real leg for each synthetic
paper.** Two legs need a new run and a plan first:

- `hrv-age-confound`: rMSSD against age and AHI on SHHS1 and MESA. Multi-hour; aggregates only.
- `nights-icc`: the night-to-night CV of one subject over the 127 trio nights, against the
  synthetic within-subject CV (6.5 % for rMSSD, 36 % for ODI-4). An n-of-1 gives no ICC.

`treatment-response` and `cgm-hrv-coupling` have no real population on this machine.

#### Open corpora are the better real leg (owner, 2026-12-04)

`/mnt/nas/nsrr/open-datasets` holds 37 directories of open sets. Its `README.md` grants
publication with attribution for the nine sets it lists. An NSRR set does not allow that, so
a public paper gets more from an open set than from SHHS.

| synthetic paper | open set, from the README | what it supplies |
|---|---|---|
| `rmssd-equivalence`, `qrs-yield` | `aauwss` (13 subjects, CC BY 4.0) | wrist PPG at 64 Hz beside PSG ECG at 200 Hz |
| `odi4-ahi-bias`, `robustness-benchmark` | `psg-audio` (287 recordings, CC BY 4.0) | SpO2 at 1 Hz with human-scored events |
| `odi4-ahi-bias` | `respiratory-oximetry-apnoea`, `hugcdn2014-oxi` (CC BY 4.0) | oximetry around known apnoea events |
| `nights-icc` | `bidsleep-dataset` (253 nights, 47 adults, ODC-By 1.0) | repeated nights of one person, heart rate only |

Three limits apply before a run:

- A licence decides, and a directory name does not. `dreamt` carries the PhysioNet Restricted
  Health Data License. `isruc` and `isleeps` carry no licence file, and
  `briefs/OPEN-DATASET-AHI-DERIVATION-2026-10-12-BRIEF.md` withholds their indices until the
  owner rules.
- The README lists nine sets and the directory holds 37. Each of the other 28 sets needs its
  licence row first. That inventory is an item of its own.
- `challenge-2018` is a cohort of `oximeter-sleep-staging`, and this lane reads no challenge
  set. `hrv-age-confound` thus has no open leg in this list.

**Recommendation: start with `aauwss` and `psg-audio`.** Each has a clear licence, a small
size and a direct synthetic counterpart. Each value follows the `cite-literature` skill.

### 2.12 Decisions (Kestrel, board #13028, 2026-12-05)

| item | decision | unit |
|---|---|---|
| 2.1 CLAIM markers on the index cards | accept | PP-3, done in this PR |
| 2.2 the abstract states the current number | accept, one PR for each paper | PP-4, done: `null-calibration` (PP-4a), `acc-respiratory-rate` (PP-4b), `effort-typing-null` (PP-4c) |
| 2.3 redraw the two superseded figures | accept. Print "superseded" on a figure only when a redraw fails | PP-5, done: both figures redrawn from `tools/analysis-rerun.mjs --figures`; no figure carries "superseded" |
| 2.4 retitle `ppg-quality-gate-pooling` as a method note | accept | PP-6, done: the new title is "Evaluate a signal-quality gate within recordings, not on pooled epochs" |
| 2.5 one drift value with its interval, and the figure from 2.8 | accept | PP-7, done: `cpap-flow-reference` states 0.636 s/day (95 % interval 0.597 to 0.679) and has Figure 1 |
| 2.6 `effort-typing-null` census | defer. The paper is PARKED | none |
| 2.7 a generated table for `PAPERS-AUDIT.md` | accept | PP-8, done: `node tools/papers-audit.mjs` prints the table; the old ledger stays as a dated historical record |
| 2.8 stale labels | accept, inside 2.1 and 2.5 | PP-3 and PP-7, done: the "DRAFT — figures pending" banner is gone |
| 2.9 a committed substrate for `known-clock-recovery` | accept | PP-9, done: `node tools/known-clock-substrate.mjs` builds the 61-row substrate from the capture archive; the re-measure with today's estimator belongs to PP-2 |
| 2.10 weekly re-run | build the compare tool only. A new timer on the rig is the owner's call | PP-10, done: `node tools/record-rerun-compare.mjs --run <report>` compares a re-run with the newest record of each page; no timer is built |
| 2.11 a real-versus-synthetic table | accept with the two SHHS1 rows only (Kestrel, board #18482, 2026-12-22). Each row pools thousands of records. The optical rMSSD row comes from the owner's own nights, so it stays out of each paper text | PP-11, done 2026-12-24: `papers/papers.html` has the two rows, each number bound to its record |

PP-3 bound 155 numbers on 22 of the 23 cards to the records that the papers cite. The card of
`synthetic-data-frontier` states no result. A number with no record in its paper has no marker.
The gate `tools/paper-claim-markers.mjs` now checks the index: a marker must stand directly
before the number it binds. For 2.8, the paper `dead-ends` holds 23 wall sections, so the tag
was correct and the card text ("seven walls") was stale. PP-3 corrected the text.

## 3. Limits that stay

- Aggregates only. No per-night value and no night id of the owner's recordings or of an NSRR
  set goes into a paper.
- `oximeter-sleep-staging` stays out of each re-run: its cache is private and its blind reads
  ran one time.

## 4. Acceptance

- [x] The owner or Kestrel accepts, changes or rejects each item of section 2. ✅ met 2026-12-22 —
  Kestrel decided item 2.11 on board #18482 (section 2.12).
- [x] Each accepted item has a unit or a RESIDUE row (section 2.12).
