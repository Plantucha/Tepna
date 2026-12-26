<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS — 2026-12-26 (Plover: the owner chose the measured counts as the reference of this brief, board #27403. The first item stays open, because `SURVEY` in `tools/derive-open-ahi.mjs` still holds the hand figures and the tool reports `FAIL` against them) · Previous header: PROPOSED, deferred 2026-11-29, for the owner's choice of reference (Crane, board #10106) · Earlier header: IN-PROGRESS — 2026-10-21 · ⚠️ **API-LANE TRIAGE 2026-11-04 — RE-VERIFIED BY MAGPIE, NOT TAKEN ON ITS WORD.** The tool's selftest, its argv refusal and the `docs-ledger` group all re-ran green here, so the ticked items hold. The first item stays blocked on the owner's choice of reference. With no corpus mounted the tool refuses by itself and names the absence, which is the contract rather than a failure. · **Created:** 2026-10-12 · **Relates:** `AHI-SURROGATE-REFIT-SIZING-2026-10-12-BRIEF.md` (PROPOSED, §5 and §8), `docs/SHHS-COHORT-REFERENCE.md`, `docs/CORPUS-LOCATIONS.md`

# Deriving an AHI from open-dataset annotations — 156 distinct of 579 recordings, and the four sets that carry no respiratory event at all

The sizing brief put the open sets at "**842 EDFs**, none carrying a published AHI column", and sent the
derivation here as R3. The owner ruled that the open sets join the refit once this brief reaches DONE.
I walked the mount and counted. Both halves of that sentence need correcting, and the correction cuts
the usable set by three quarters.

**Search first (Rule 0):** `derive AHI from open-dataset annotations scorer agreement TST denominator`
→ `nsrr-adapter.js` · `ext:literature/10.3389_frsle.2026.1858267` · `tools/nsrr-ahiest-validate.mjs` ·
`AHI-SURROGATE-REFIT-SIZING-2026-10-12-BRIEF.md` · `docs/SHHS-COHORT-REFERENCE.md`. No derivation
brief exists yet.

## 0 · What the mirror says about terms — and what it does not say

Finch read ISRUC as internal-use only on 2026-10-12, and pulled an ISRUC figure from a public doc.
Kestrel asked me to cite the governing clause. **I cannot, because no such file exists on the mirror.**
Here is what the disk holds, per set:

| set | terms on disk | checksum record |
|---|---|---|
| `hmc-sleep-staging` | `LICENSE.txt` — CC BY 4.0 | `sums.norm`, `SHA256SUMS.txt` |
| `boas` | `dataset_description.json` — `"License": "CC0"` | `verify.out` |
| `capslpdb` | **none** | `sums.sel`, `verify.out` |
| `ucddb` | **none** | `sums.sel`, `verify.out` |
| `isruc` | **none** | **none** — only `megadl.log`, and no row in `.verdicts` |
| `isleeps` | **none** | `verify.out`, and a bare `isleeps edf: 40` in `.verdicts` |

The root `README.md` does grant publication. It calls its sets "attribution-only or public-domain",
and it permits derived results with attribution.

That sentence covers the five sets its own table names, and it names none of these six. It dates to
2026-09-26 and files CAP, UCDDB, HMC and BOAS under **"Not fetched"**. Those directories arrived
between 2026-09-27 and 2026-10-04, after the sentence.

**So the two sets that carry respiratory events are the two with no terms on disk.** An absent licence
grants nothing, and `§📚` forbids fabricated authority. This brief therefore withholds every derived
clinical value for `isruc` and `isleeps`, and keeps the structural counts, which describe the mirror
rather than a subject.

The held numbers live in one private note outside the repo,
`memory/osprey-open-ahi-numbers-2026-10-12.md`. **The owner decides whether they may surface.** Finch's
reading and my measurement agree on the practical answer, by different routes.

## 1 · The inventory, measured

Root: **`/mnt/nas/nsrr/open-datasets`**. I counted files, not directory labels, on 2026-10-12.

| set | PSG recordings | other EDF in the tree | annotation files | respiratory events? |
|---|---|---|---|---|
| `hmc-sleep-staging` | **151** (`<id>.edf`) | 151 `<id>_sleepscoring.edf` | 151 `<id>_sleepscoring.txt` | no |
| `boas` | **128** (`sub-N…psg_eeg.edf`) | 128 `…headband_eeg.edf` | 256 `*_events.tsv` | no |
| `isruc` | **127** (`.rec`, zero `.edf`) | — | 254 `.xlsx` + 252 `.txt` | **yes** |
| `capslpdb` | **108** | — | 108 `.txt` + 108 `.edf.st` | no |
| `isleeps` | **40** | — | 40 `S<n>.xlsx`, 24 sheets each | **yes** |
| `ucddb` | **25** (`.rec`) | — | 25 `<id>_stage.txt` | no |
| **total** | **579** | 279 | | **167 recordings** |

Three corrections to §5 of the sizing brief:

- 858 EDF-family files sit under that root, not 842. The one differing cell is `isruc`.
- Only **579** of them hold a PSG recording. The rest are annotation containers and headband EEG.
- `isruc` holds **127** recordings, all with a `.rec` extension, and holds no `.edf` at all.

## 2 · ISRUC carries a full AASM respiratory vocabulary

The `.xlsx` beside each `.rec` runs positionally: A epoch number, B sleep stage, E event, F body
position. Column E holds the respiratory tokens. **61 of the 126 workbooks open on epoch 1 and the
other 65 open on a header row** — `Stage` beside `Events` — which §2c measured on 2026-10-20 after
this section first read "no header row".

Scorer-1 token totals over 126 workbooks: `OH` 3805 · `MH` 2700 · `OA` 1469 · `CA` 354 · `CH` 77 ·
`MA` 63. That is **8468 events**, spanning obstructive, central and mixed, apnea and hypopnea alike.
The tool reads the same six tokens higher on 2026-10-21: **9478 occurrences anywhere in the
workbook**, of which **9356 sit in a scored sleep epoch** and reach the numerator. The survey counted
occurrences under no sleep restriction, so 9478 is the figure that stands beside its 8468. Per token,
in sleep: `OH` 4052 · `MH` 3015 · `OA` 1521 · `CA` 373 · `CH` 215 · `MA` 180. The tool's JSON carries
no per-token breakdown outside sleep, so that line reports the in-sleep population and does not
replace the survey's six numbers.

Two parser repairs landed between the two measurements: #3847 placed the event column on the 65
workbooks whose rows shift, and #3848 glued the tokens an HR cell had absorbed. The count rose, which
is the direction those two repairs predict, and I did not split the gap between them. The survey
figure above stays as the survey measured it, because §6 pre-stated its criterion against it, and a
criterion that moves to meet its own data decides nothing.

**Two parsing traps, both of which silently shrink the count:**

- Some cells carry a leading epoch integer — `66 AR`, `84 MChg`. A parser must strip `^\d+\s+`.
- A cell may list several tokens, and may repeat one: `AR,AR`, `OH,AR`. Split on comma and semicolon.

Skipping the first trap costs roughly a third of the tokens. Treating a cell as one event costs the
rest.

### 2a · The second scorer did not score respiration — and its zero is not a zero

ISRUC ships two scorings per recording, `<n>_1.xlsx` and `<n>_2.xlsx`. Only the first one holds
respiratory events:

| scorer | workbooks | workbooks with ≥1 respiratory token | tokens |
|---|---|---|---|
| 1 | 126 | **120** | 8468 |
| 2 | 126 | **5** | 159 |

Scorer 2 scored stages and arousals. Its empty respiratory column records **no scoring**, never an
absence of events. A derivation that pools or averages the two scorings halves every AHI it touches,
and that is the `∅ ABSENCE IS NULL` bug in its classic form.

**So this corpus offers no inter-scorer control on the respiratory events.** It offers one on staging,
and the derivation owes the refit that limit in writing.

### 2b · The derived distribution

Denominator: epochs whose column B reads `N1 N2 N3 N` or `R`, at 30 s each. Numerator: apnea plus
hypopnea tokens from column E, with the integer prefix stripped.

- **115 recordings yield an AHI.** 12 yield `null`: 11 where scorer 1 left no respiratory token, and
  one whose workbook carries no `_1` or `_2` suffix, so the tool cannot name its scorer.
- The derived index, its quartiles, its severity bands and the TST: **measured, held under the set's
  terms** (§0). The spread does cover every severity band, including 11 recordings in the top one.

Those 12 nulls refuse the record. They do not round it to zero. An unscored recording must never reach the refit as an
AHI of 0. The suffix-less one holds 6 respiratory tokens, so its null says "no named scorer", not
"no events".

### 2c · The vocabulary the derivation declines, and the one it cannot name

Measured 2026-10-20 over all 126 scorer-1 workbooks, closing residue row
`2026-10-12-isruc-second-scorer-zero-reads-as-an-ahi-of-zero`.

**No consumer in the tree pools the two scorings.** `tools/derive-open-ahi.mjs` enumerates the
scorer-1 workbook alone and names `scorer: 1` in every row it emits. `tools/stage-lab.mjs:394` reads
the second scorer into `labels2`, and no other line of that file reads the field. Neither tool
derives an index from scorer 2, so §2a's defect has no instance in the code today.

**The six null records are not empty records.** Each carries 116 to 587 event cells, and not one
respiratory token among them. Their cells hold arousals, limb movements, lights and stage changes. So
`no-respiratory-scoring` names the real cause rather than a borrowed one, which is what the row asked.

**Occurrences and epoch rows are two measurements, and this table carried one under the other's
name.** The field was `unnamedCells` and the printer said "N cell(s)", while the loop incremented once
per token. The two part wherever a scorer repeats a name inside one epoch, which `PAC` does: 46
occurrences over 36 rows. The field is now `unnamedOccurrences`, the row tally `unnamedRows` and
`unnamedRowsByName` are new, and the figures below are re-read from the tool on 2026-10-21. Rows
`2026-10-20-forty-seven-isruc-event-names-stay-unplaced` and
`2026-10-21-three-ecg-looking-names-in-the-isruc-event-column-have-no-source` each say "46 cells", and
`2026-10-21-the-unplaced-tally-counted-occurrences-and-named-them-cells` states the correction.

| token group | records | occurrences | epoch rows | what the derivation does |
|---|---|---|---|---|
| `OA` 1521 · `CA` 373 · `MA` 180 · `OH` 4052 · `CH` 215 · `MH` 3015 | 120 | 9356 | not tallied | the numerator |
| `Desat` 191 · `SN` 148 · `CSBr` 11 | 34 | 350 | not tallied | declines **by name** |
| `AR` · `PLM` · `Awake` · `LM` · `MChg` · `REM Aw` · `L Out` · `Per Slp` · `L On` | 126 | 21801 | not tallied | knows and ignores |
| 40 bare numbers · `PAC` · `PVC` · `UD1` | 13 | 110 | 100 | reports by name as unnamed |

The numerator row counts the in-sleep population; the same six tokens occur 9478 times anywhere in
the workbooks. `not tallied` is not a zero — the tool counts rows for the unnamed group alone, so the
other three rows have no row figure to report, and the per-token breakdown of the ignored group stays
at the 2026-10-20 reading (`AR` 11706 · `PLM` 4220 · `Awake` 2072 · `LM` 822 · `MChg` 763 · `REM Aw`
146 · `L Out` 104 · `Per Slp` 77 · `L On` 72) because the JSON reports that group as one count. **Four
names left the unnamed tally** between the two runs, so it reads 43 names over 13 records where it
read 47. The four are `B`, `L`, `R` and `N`, which §2 names as column F's body-position codes. A
selftest leg still places `B` in the tally for a shape that reaches it, so the corpus no longer
carries that shape rather than the tool no longer being able to report it.

**`CSBr` is the one respiratory token outside the numerator list, and it stays outside.** An AHI
counts apneas and hypopneas, and AASM counts the events inside a Cheyne-Stokes run one by one. Each
of those carries its own numerator token. What changes is that the tool now declines `CSBr` by name
instead of dropping it, because a record scored in that vocabulary alone has respiratory scoring.
Such a record reads `null` under the new reason `respiratory-context-only`. **No record in this
corpus reads that reason today**, so the guard protects a future scoring rather than a present one.

**The control is a paired run over all 168 records**, this branch against `origin/main`'s copy of the
tool, on the same mount within one hour. Not one record moves an AHI, a null reason or a TST. Every
quartile, every severity band and every distinct-subject figure reads identical. `epochsWithStage`
falls by exactly one in exactly 65 records, which is the header row and nothing else.

The iSleeps path carries the same tally since 2026-10-21 and reports 1 occurrence of 1 token over 1
epoch row. One `Event name` cell holds one event there, so its two figures must agree, and a selftest
leg pins that equality as a control on the ISRUC half.

### 2d · The three names that look like ECG annotations, and what the corpus says about them

Residue `2026-10-21-three-ecg-looking-names-in-the-isruc-event-column-have-no-source` asked where
`PAC`, `PVC` and `UD1` come from, because all three read as cardiac annotations in a respiratory
column. Measured from the tool on 2026-10-21:

| name | occurrences | epoch rows | records |
|---|---|---|---|
| `PAC` | 46 | 36 | `subgroupII/8` |
| `PVC` | 2 | 2 | `subgroupII/8` |
| `UD1` | 2 | 2 | `subgroupII/13`, `subgroupII/21` |
| 40 bare numbers | 60 | 60 | 11 others |

**No document on the mirror defines any of them.** §0 measured the ISRUC directory as carrying no
terms, no checksum record and no description, so there is no key to read a vocabulary out of. The
names are therefore unsourced in the strict sense: not "undocumented by a file I have not found", but
"the set ships nothing that documents any token at all".

**One structural hypothesis, tested and refuted.** If a name repeated inside one epoch marked a
beat-level annotation — several ectopic beats in a 30 s window — then multiplicity would separate
beat-scored names from epoch-scored ones, and `PAC` is the only unnamed token where occurrences
exceed rows. The corpus refutes it: repetition inside one cell is ordinary across the whole
vocabulary. A separate probe over column E alone put the highest multiplicity in one cell at `SN` 6,
`PLM` 4, `LM` 4, `AR` 2, `OH` 2 and `MH` 2, against `PAC` 6 — and the two instruments agree on `PAC`
to the token, 46 over 36 cells. Multiplicity therefore discriminates nothing, and no structural
route runs from these counts to a source. **A name reaches a class only with a citation a reader can
check**, so these three stay in the unnamed tally, reported by name.

**No index and no null reason in this corpus depends on them.** The classification is four disjoint
branches over one token, and the last one increments the unnamed tally alone — it never touches
`counts`, the context tally or the ignored count. The null decision reads the respiratory counter,
which an unnamed token cannot reach. A later reading could put all three in any class, or drop
them, and every derived figure in §2b would read the same. The records carrying them all derive an
index with no null reason, from numerator tokens the tool already counts; the index values stay in
§0's private note.

## 3 · iSleeps carries AASM event names outright

Each `S<n>.xlsx` holds 24 sheets. `Flow Events` and `SpO2 Events` are the respiratory ones, and both
name their events in plain language. Columns: A start, B end, C duration in seconds, D event name,
E sleep stage. Times arrive as Excel serial days.

Vocabulary over all 40 workbooks: `Hypopnea` 4260 · `Obstructive Apnea` 749 · `Central Apnea` 435 ·
`RERA` 53 · `Mixed Apnea` 32, plus `Desaturation` 246 on the SpO2 sheet. The `Obstruction` sheet holds
zero rows in every file.

**The AHI counts the four apnea and hypopnea names and leaves `RERA` out**, which belongs to an RDI.
The stage column places each event, and only 1.7 % of the 5450 event rows fall outside sleep.

- **39 recordings yield an AHI.** One yields `null`.
- The derived index, its quartiles, its severity bands and the TST: **measured, held under the set's
  terms** (§0). This cohort sits markedly sicker than `isruc`, with most records above the mild band.

### 3a · The null I nearly manufactured myself

`SN28.xlsx` has a `Flow Events` sheet of dimension `A1:D37`. **It has no column E.** My first pass
filtered events by sleep stage, found no stage on any row, and reported an AHI of **0.0** for a
recording holding 26 scored apneas and hypopneas.

An absent column read as "no events in sleep". That is the same bug as §2a, written by my own survey
script within an hour of my writing §2a down. The corrected pass returns `null` with the reason
`no-event-stage-column`, and the derivation tool must carry that check as a test.

## 4 · The four sets that carry no respiratory annotation

- **`hmc-sleep-staging`** — 151 scoring files, 7 distinct labels: five stages plus `Lights on` and
  `Lights off`. Staging only.
- **`boas`** — 256 `events.tsv`, columns `stage_hum` and `stage_ai`, at 30 s epochs. Staging only.
- **`capslpdb`** — "RemLogic Event Export"; the declared set is `MCAP-A1..A3` and `SLEEP-S0..S4`,
  `SLEEP-REM`, `SLEEP-UNSCORED`. A grep across all 217 text files returns zero respiratory tokens.
- **`ucddb`** — only bare per-line stage integers. The upstream `*_respevt.txt` files are absent here.

One near miss worth recording: a case-insensitive grep for respiratory vocabulary hits **104 `boas`
files**. Every hit is a `channels.tsv` row naming an `SPO2` **channel**. A channel name is not an
event, and a grep that counts one as the other would have put `boas` in §3.

`boas` having an SpO2 channel still matters. It makes those 128 recordings a target for a
**signal-based** instrument, which is a different brief and a different control.

## 5 · What the derivation tool must do

`tools/derive-open-ahi.mjs`, one record in and one record out, streaming per workbook under the 8 GB
rule.

1. **Name the root with every count.** The mount, the set, the file, and the recording id.
2. **Refuse, never default.** No respiratory scoring, no stage column, or no sleep epoch yields
   `null` plus a named reason: `no-respiratory-scoring`, `no-event-stage-column`, `no-sleep-epoch`.
3. **One scorer, named.** ISRUC uses scorer 1 for respiration. Record that choice in every row.
4. **Strip the epoch prefix, then split the cell.** §2 names both traps.
5. **Keep `RERA` separate** from the AHI numerator, and emit it beside the index.
6. **Emit the AASM subtype counts**, so a reader can rebuild an obstructive-only index.
7. **Emit one `tepna.verdict/1`** over the population it examined.
8. **Carry both source distributions as fixtures**, so a later parser change reds the gate.

The output feeds the refit through the existing sink `opts.scoredAHI` with `opts.ahiVar`, which
`nsrr-adapter.js:448-450` already reads. No new consumer surface.

## 6 · The pre-stated criterion

The derivation is a second instrument, so it owes a control before it calibrates anything. The
control is not an agreement with a published AHI, because no published AHI exists for these sets. The
control is **reproduction**: the tool must land on the counts this survey measured by hand.

```json
{ "schema": "tepna.verdict/1", "gate": "derive-open-ahi",
  "status": "NOT_RUN",
  "population": { "checked": 0, "eligible": 167, "excluded": 0 },
  "criterion": { "name": "survey_count_match", "threshold": 0, "unit": "records", "direction": "lte" },
  "result": null,
  "evidence": ["briefs/OPEN-DATASET-AHI-DERIVATION-2026-10-12-BRIEF.md"],
  "reason": "the tool does not exist yet; this brief states the criterion before the data",
  "producedBy": { "tool": "briefs/OPEN-DATASET-AHI-DERIVATION-2026-10-12-BRIEF.md", "commit": null },
  "at": "2026-10-12T00:00:00Z" }
```

`survey_count_match` counts the records where the tool and the private note of §0 disagree on the
derived AHI or on the null reason. The threshold is **0 records**. Any disagreement is a `FAIL`, and the tool
reporting more derived records than 154 is also a `FAIL`.

### 6a · The derivation ran on 2026-10-20, and the survey is the side that moved

`tools/derive-open-ahi.mjs` reproduces the iSleeps half exactly. It refutes four ISRUC counts.

| figure | the hand survey, 2026-10-12 | the tool, 2026-10-20 |
|---|---|---|
| ISRUC records enumerated | 127 | **128** |
| ISRUC derived | 115 | **120** |
| ISRUC null `no-respiratory-scoring` | 11 | **6** |
| ISRUC null `no-scorer-1-workbook` | 1 | **2** |
| iSleeps records enumerated | 40 | 40 |
| iSleeps derived | 39 | 39 |
| iSleeps null `no-event-stage-column` | 1 | 1 |

So the verdict reads **FAIL over four disagreements**, and §6 keeps the criterion it pre-stated. A
criterion that moves to meet its own data decides nothing. Each disagreement names its cause.

**The two unsuffixed workbooks.** `subgroupII/65` and `subgroupII/95` each hold a workbook with no
`_1` or `_2` suffix, so neither names a scorer. §0 above names both directories in its privacy
paragraph, and the survey counted one of them. The tool counts two. It identifies each as
`<dir>#unsuffixed`, so a name-bearing basename never leaves the process.

**The five records the survey called unscored.** 120 of 126 scorer-1 workbooks carry a respiratory
token, which is the figure #3499 published the same day. The survey's own list of eleven holds those
six, plus `subgroupI/8`, `subgroupII/16`, `subgroupII/17`, `subgroupII/33` and `subgroupIII/2/1`. All
five of those carry tokens in column E — 41, 70, 191, 65 and 191 event cells. One survey therefore
disagrees with itself, and the instrument agrees with the half that reached the repository.

**iSleeps agrees on every count and differs on two quantiles.** The tool reproduces 5356 apnea and
hypopnea rows in sleep of 5450 scored, 53 `RERA`, both extremes of the spread, all four severity
bands, and the note's TST summary to two decimals. The index values stay held under §0, in the
private note. Two quantiles of the distribution differ from that note, and one choice explains the
whole gap. The hypnogram carries 352 epochs of stage `A`, over 35 of the 40 records. Count those as
sleep and both quantiles land exactly on the note's figures, which is how the hand pass computed them.

This tool counts `N1 N2 N3 N4 REM` and nothing else, because an artifact epoch is not scored sleep.
No respiratory event sits in an `A` epoch — 0 of 5450 — so those epochs only ever enlarged a
denominator. **A sleep test written as "not Wake" admits every token it never heard of.**

**Three ISRUC workbooks are byte-identical across subgroups.** The 126 scorer-1 files hash to 123
distinct contents: `subgroupII/17` repeats as `subgroupIII/2/1`, `subgroupII/34` as `subgroupIII/3/1`,
and `subgroupII/38` as `subgroupIII/4/1`. A cohort built by a tree walk weights three subjects twice,
and no filename says so. Every row now carries a `contentHash`, and a later copy names the record it
repeats.

**One Excel owner file is not a recording.** A glob over `*.xlsx` picked up `~$SN1.xlsx` and
`~$SN2.xlsx`, which hold no zip directory, and reported iSleeps as 42 records. The enumerators skip
a `~$` basename by name.

**What the owner decides.** Whether the measured counts replace the hand figures as this brief's
reference. Until then §6 stands as written, the tool reports FAIL against it, and the per-record
indices stay in the private note of §0.

**The owner decided on 2026-12-26: use the measured counts** (relayed by Kestrel, board #27403). The
column "the tool, 2026-10-20" in the table above is the reference from that date. The hand figures stay
in the text as history, and the `FAIL` of 2026-10-20 stays the result of the criterion in §6. The answer
names the counts only, so the per-record indices stay in the private note of §0. The tool does not
follow the decision yet: its `SURVEY` table holds the hand figures.

## 7 · Acceptance

- [ ] 1. `tools/derive-open-ahi.mjs` reproduces 115 ISRUC and 39 iSleeps AHIs, and the 13 nulls with
      their reasons. **Refuted for ISRUC on 2026-10-20 — §6a.** iSleeps reproduces exactly; ISRUC reads
      120 derived of 128 with 6 unscored, and the item waited on the owner's choice of reference.
      **2026-12-26:** the owner chose the measured counts (§6a). The item closes when `SURVEY` in the
      tool holds them and a run over both sets agrees.
- [x] 2. A test covers the `SN28` shape: scored events, no stage column, result `null`.
- [x] 3. A test covers the ISRUC epoch-prefix strip, with a fixture cell reading `66 AR`.
- [x] 4. The tool refuses an unread argv token, as `tools/verify-fixtures.mjs` now does.
- [x] 5. The verdict object validates, and `checked + excluded = eligible` holds.
- [x] 6. `npm run check` passes, and `docs-ledger` passes with the `DOCS-INDEX.md` row in place.

## 8 · What this changes upstream

The sizing brief sized the open sets at 842 records. **154 recordings can carry a derived AHI**, so
the open sets add under a fifth of what that figure implied.

**Amended 2026-10-20 by the tool.** The derivation yields **159 rows over 156 distinct recordings**:
120 ISRUC rows of which three repeat another row's bytes, plus 39 iSleeps. The 154 above was the hand
count, and §6a reconciles every difference. Their value is the range, not the volume.
The two sets sit in different severity bands, and between them they populate all four.

That spread is the argument for using them. The SHHS fit cohort is large and single-protocol, and
these two sets come from different labs, different scorers and different event-export software.

### 8a · What the three repeated workbooks do to the pooled figures (measured 2026-10-20, re-measured 2026-10-21)

The row `2026-10-20-three-isruc-workbooks-repeat-another-subgroups-bytes` named the duplication and
left the cost unmeasured. The tool now reports the distinct-subject population beside the all-files
one, through one code path, so the two cannot drift apart.

**Every ISRUC pooled figure moves except the extremes.** 128 records, 120 derived, 117 distinct.

| figure | over 120 files | over 117 subjects |
|---|---|---|
| p25 | 4.7 | 4.7 |
| median | 10 | 9.8 |
| p75 | 19.5 | 19.5 |
| mean | 13.8 | 13.5 |
| min · max | 0.1 · 92 | 0.1 · 92 |
| bands, under 5 · 5–15 · 15–30 · 30+ | 32 · 45 · 33 · 10 | 32 · 44 · 32 · 9 |

**Every figure here is a re-run, not a re-type.** The 2026-10-20 table read median 7.9 and mean 12.5
over 120 files. The row `2026-10-21-a-respiratory-event-glued-into-the-hr-cell-never-reaches-the-ahi`
then found 2,814 events glued into the heart-rate cell, and the tool now reads them. So the table
above comes from the tool on 2026-10-21, and the duplication story it tells is unchanged.

The three repeated workbooks derive 48.3, 24.0 and 9.8, one in each of the three upper bands, which
is why each of those bands loses exactly one record. The extremes cannot move, because no repeated
copy is the smallest or the largest.

**iSleeps is the corpus-level control.** It holds no duplicate, so its distinct block repeats its
all-files block figure for figure. A `distinct` block that differed there would be filtering on
something other than `duplicateOf`.

**The subject rule is explicit, not inferred.** `markDuplicates` keeps the first copy in sorted
record-id order and makes every later copy name it. So `subgroupII/17` is the subject and
`subgroupIII/2/1` is its repeat, rather than the other way round. Nothing in the mirror ranks the two,
and a rule that depended on the directory walk would answer differently on another machine.

**What this does not decide.** Which pooled figure a later consumer should quote. Both now exist and
carry their population, and a cohort that treats the three as independent subjects is making a claim
the bytes refute.

## 9 · Out of scope

- A signal-based AHI over the four annotation-free sets, including `boas` and its SpO2 channel.
- The zipped-only sets named in the sizing brief. Count those from the archive index, never a walk.
- Any change to `computeAHIestimates`. A coefficient change re-bundles OxyDex and stalens every
  folded night, so it must follow the trio re-fold rather than sit beside it.
- The two visit-level SHHS rulings. The owner settled those on 2026-10-12.
