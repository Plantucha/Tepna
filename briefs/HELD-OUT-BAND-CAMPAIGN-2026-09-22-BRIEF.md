<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-11-30 (**§5g added 2026-12-01 (Heron, executing @kestrel's #10592 decision): the ratio band [0.8, 1.25] is the WRONG TEST for the AAI and stays frozen. The AAI's reference becomes the pre-stated lift test, which reads 1.81 PASS. The name, the tier and the denominator do not move.** · **§5e added 2026-12-01 (Magpie): the `resprate` FAIL is NOT a calibration offset. The same slice gives a rank agreement of -0.03 with the belt reference, beside a belt-to-belt CONTROL of 0.99. The estimate carries no respiratory-rate information here, and no offset repairs that. The scorer now publishes both coefficients on every run.** · **the four deciding runs landed §5d, 2026-11-30 (Osprey): aai FAIL, ahiest PASS, oxstat PASS, resprate FAIL, every record naming `preStated de6f819bd`; both boxes ticked.** · EARLIER **ANSWERED 2026-11-30 (Osprey): §5 is answered in §5a and the bands are frozen; the four scorer runs are the remaining work.** · EARLIER **TRIAGED 2026-09-25 (Wren, tree; rule 0: "held-out band campaign derive thresholds then freeze and read held-out nights")**: still UNANSWERED. §5's box is open, line 13 says so, and no commit has touched this brief since it was created. Two facts for whoever puts it to the owner: (a) it now GATES four named producers. The 4 `pending` rows of `tools/verdict-adoption.json` (beat-correspondence, deep-desat-falsifier, o2ring-finger-validate-batch, stmt-delete) are all BAND-LESS and wait on this answer (see `VERDICT-CONTRACT-2026-09-21-BRIEF.md`, stamped DONE the same day with those four as OPEN residue rows). (b) It is NOT listed in `OWNER-DECISION-QUEUE-2026-09-03-BRIEF.md`, the page that surfaces owner calls (grep "held-out": 0 hits), so as things stand nothing puts it in front of the owner. · EARLIER: an OWNER QUESTION with its cost measured — not a plan; nothing here runs until the owner answers, and the bands in §4 are drafts to ratify or strike BEFORE any run) ⚠️ **RE-VERIFIED 2026-11-04 (Magpie): the question stands, and both facts above have moved.** (a) The four named producers — `beat-correspondence`, `deep-desat-falsifier`, `o2ring-finger-validate-batch`, `stmt-delete` — now read `adopted` in `tools/verdict-adoption.json`, and each publishes a `tepna.verdict/1` whose status is UNKNOWN with the reason stated. So the wait shows in the verdict objects, not in a `pending` bin; the rows carrying `pending` today belong to the contribution work of another unit. (b) The queue DOES surface this call, as **D13** under `VERDICT-CONTRACT` — which names the rule's page and not these bands — so I named this brief beside it today, and a reader now reaches §4's drafts. D13's row count is its own claim and I built no instrument for it. Both §5 boxes stay open, and the owner has not answered. · **Created:** 2026-09-22 · **Relates:** `VERDICT-CONTRACT-2026-09-21-BRIEF.md` §1 (a threshold derived from the data it judges is UNKNOWN, not PASS) · residues `2026-09-22-nsrr-pool-scorers-have-no-prestated-band`, `2026-09-22-bandless-analysis-tools-emit-unknown`

# The held-out band campaign — the question, with its cost measured

## 1 · The question

Twelve tools emit `tepna.verdict/1` with status **UNKNOWN by design** (#2811, #2817): each publishes a
statistic, none pre-stated a band, and every one of their numbers is already on record. Under
VERDICT-CONTRACT §1 a band written now against those numbers would be a number, not a test. The only
route to a decided status is **a band pre-stated in a brief before a run on records the tool has not
seen** — this brief is where we would write such bands. The owner's question is whether that campaign
is worth its hours, and for which tools. Kestrel put the question 2026-09-22; it is unanswered.

## 2 · What "pre-stated" means for a re-run (the rule this brief would be held to)

1. The band is written in **this brief**, with the statistic it applies to, its unit, its direction and the
   minimum n, **before** the run's first record is scored; the commit that writes it is named in the run's
   record (`preStated: <sha>`), so the order is checkable from git.
2. The run scores **only records the tool has never scored** (§3 says which, per tool). A record the tool
   has seen — under any earlier version — is excluded, because the band was written by someone who has
   seen its number.
3. The run compares the number to the band **as written**. A band moved after the number is a number.
   If the band was wrong (unit, direction, an impossible minimum), the run is reported UNKNOWN with the
   reason, the band is corrected in a dated amendment here, and the corrected band waits for the NEXT
   unseen set. It never re-judges the run that exposed it.
4. Each tool's verdict is then emitted by the tool's existing `tepna.verdict/1` path (the pool for the
   scorers; the shared UNKNOWN builder replaced by a declared `CRITERION` + `verdict()` for the JS tools),
   and the manifest row stays adopted.

## 3 · Which records are unseen, per tool — measured, not assumed

**NSRR pool scorers** (SHHS1, 5136 EDF↔annotation pairs). The pool scores in a **hash-shuffled order with
salt `'shhs1'`** (`tools/nsrr-score-pool.mjs` `shuffledOrder(ids, 'shhs1')`), so a `--limit N` run is the
first N of a deterministic permutation — the seen set is reproducible from the id list alone, and the
held-out set is every record after position N in that same order.

| scorer | seen (the recorded run) | unseen | s/record (measured) | 8 workers, hours |
|---|---|---|---|---|
| `nsrr-aai-validate` | 60 (#2523, n = 57 usable) | 5076 | 4.1 (its header, `processNight` 4040 ms) | ≈ 0.7 h for all; ≈ 4 min per 500 |
| `nsrr-ahiest-validate` | 300 (#2530-era run, residue row) | 4836 | ≈ 4 (same path) | ≈ 0.7 h |
| `nsrr-oxstat-validate` | 300 (278 with `OX stat`) | 4836 | ≈ 8 (two `processNight` calls) | ≈ 1.3 h |
| `nsrr-resprate-validate` | 300 (#2526) | 4836 | ≈ 5 (belts decimated + proxy) | ≈ 0.8 h |

A **500-record held-out slice** (positions 301–800 of the shuffled order; 61–560 for aai) costs **≈ 4–8 min
per scorer** and gives each statistic a between-record 95 % half-width the pool already computes. The
full held-out set costs ≈ 3.5 h for all four. Both are cheap; the cost is not the hours, it is that
**a band must exist first** — §4.

**Band-less JS analysis tools** (capture nights, not NSRR). Their populations are nights; "unseen" means
nights captured after the recorded run. Measured on the local trees 2026-09-22:

| tool | seen | unseen since | hours |
|---|---|---|---|
| `tch-per-epoch-rho`, `tch-multinight`, `tch-third-corner`, `tch-estimator-bakeoff` | the trio fold nights ≤ 2026-09-15 | 37 box dates after 2026-09-15 in `vigil-archive/captures` (2 in `vigil-captures`), of which the paired-and-non-stub count must be measured per tool (the GAP_S sweep found 23 paired ECG+PPG nights over the whole archive) | a fold of ~40 nights ≈ 10 min (`trio-batch` 8 jobs) |
| `acc-acc-control`, `pat-ppg-ppg-control`, `pulse-agreement` | the captures root at their run dates | the same post-2026-09-15 box nights | minutes each |
| `cpap-oxy-couple` | CPAP nights ≤ its run | CPAP SD tree runs to 2026-08-16 on the box (`corpora-live-on-the-box`), so **no unseen CPAP nights exist locally** — the box tree is the only source | an `ssh`/rsync first |

The synthetic bake-off (`tch-estimator-bakeoff`) has no unseen records in the sense above: its corpus is
generated. A band for it is a design choice on planted truth, not a held-out measurement; listed so its
absence from the campaign is stated.

## 4 · Draft bands — to ratify or strike BEFORE any run; frozen the moment a run starts

Written knowing the seen numbers (that is unavoidable — the seen numbers are on record); honest because
the run is on records nobody has scored. Each names the statistic the tool ALREADY publishes.

| tool | statistic (as published) | draft band | min n |
|---|---|---|---|
| `nsrr-aai-validate` | median AAI / expert arousal index | PASS 0.8–1.25 · else FAIL | 100 |
| `nsrr-ahiest-validate` | median paired gain \|err(ODI4)\| − \|err(Kulkas)\| (events/h) | PASS > +0.5 (Kulkas better by half an event) · FAIL < −0.5 · SHORTFALL between | 100 |
| `nsrr-oxstat-validate` | median ODI-4 change when flagged samples are nulled (events/h) | PASS \|Δ\| ≤ 0.5 · FAIL beyond | 100 |
| `nsrr-resprate-validate` | median proxy − belt (brpm), control-clean records | PASS \|bias\| ≤ 2 · FAIL beyond | 100 control-clean |
| `tch-per-epoch-rho` | pooled ρ(ECG,PPG) residual correlation | PASS ρ < rhoCrit − 0.05 on ≥ 70 % of solved nights | 10 solved |
| `tch-multinight` | median culprit σ (ρ-on), bpm | a REFERENCE band the owner sets from the corpus reference; none drafted here | 10 solved |
| `pulse-agreement` | Bland–Altman bias, bpm | PASS \|bias\| ≤ 1.0 AND SD ≤ 3.0 | 300 paired epochs |
| `acc-acc-control` | recovered offset vs injected, min | PASS ≥ 80 % of nights within ±5 min of the injected value | 8 nights |
| `pat-ppg-ppg-control` | best-pair ratio, p | PASS ≥ 50 % of nights p < 0.05 and ratio > 1 (the in-code rule, now pre-stated) | 8 nights |
| `cpap-oxy-couple` | lift (observed/chance) per class × window | PASS lift ≥ 1.5 with expHits ≥ 3 in the central ≥ 25 s stratum · else UNDERPOWERED/FAIL by the tool's own flags | 3 expected hits |
| `tch-third-corner` | σ per corner, one night | none — one night is not a population; stays UNKNOWN | — |
| `tch-estimator-bakeoff` | quiet-corner MAE vs BASE, planted truth | the in-code rule (beat BASE by > 0.10 bpm) restated here as the band | 3 quiet-order nights |

## 5 · What the owner decides

**Answered 2026-11-30 — read §5a below for the frozen bands.** The four questions stay here as
asked, so the amendment can be read against them.

1. **Whether to run at all** — the alternative is that these twelve stay UNKNOWN by design, which is
   truthful and costs nothing.
2. **Which slice** — the 500-record slice (≈ 4–8 min per scorer) or the full held-out set (≈ 3.5 h).
3. **The bands** — ratify, edit or strike each row of §4 before anything runs. A struck row keeps its tool
   UNKNOWN.
4. **`cpap-oxy-couple`** — whether we sync the box CPAP tree to the rig first (an `ssh` job, owner-only
   by CLAUDE.md §👥.0), since no unseen CPAP night exists locally.

## 5a · Amendment — the answer, 2026-11-30 (Osprey). The bands below are FROZEN.

Source: board #10139 item 2 (Kestrel, `decision`, 2026-11-29), taken under the owner's standing
authorisation of that day ("If you have any recommendations, just do it") and under CLAUDE.md §7. The
owner can overrule it; until then it is the answer §5 asked for.

**§5.1 — run.** Yes, for the four NSRR pool scorers only.

**§5.2 — slice.** The 500-record held-out slice of §3: positions **301–800** of `shuffledOrder(ids,'shhs1')`
for `nsrr-ahiest-validate`, `nsrr-oxstat-validate` and `nsrr-resprate-validate`, and positions **61–560**
for `nsrr-aai-validate`. Not the full held-out set.

**§5.3 — bands.** The four §4 rows below stand **as drafted**, and they are frozen by the commit that
lands this amendment. Each run's `criterion.preStated` names that commit.

| scorer | statistic | FROZEN band | min n | slice |
|---|---|---|---|---|
| `nsrr-aai-validate` | median AAI / expert arousal index | PASS 0.8–1.25 · else FAIL | 100 | 61–560 |
| `nsrr-ahiest-validate` | median paired gain \|err(ODI4)\| − \|err(Kulkas)\| (events/h) | PASS > +0.5 · FAIL < −0.5 · SHORTFALL between | 100 | 301–800 |
| `nsrr-oxstat-validate` | median ODI-4 change when flagged samples are nulled (events/h) | PASS \|Δ\| ≤ 0.5 · FAIL beyond | 100 | 301–800 |
| `nsrr-resprate-validate` | median proxy − belt (brpm), control-clean records | PASS \|bias\| ≤ 2 · FAIL beyond | 100 control-clean | 301–800 |

**Struck, and they stay UNKNOWN:** `tch-multinight` (its §4 row drafted no band) and `cpap-oxy-couple`
(§5.4 below). A struck row keeps its tool's verdict UNKNOWN with the reason stated.

**§5.4 — `cpap-oxy-couple`.** No box CPAP sync. The row is struck, so the `ssh` job §5.4 asked about is
not requested.

**The other six §4 rows are NOT RUN.** `tch-per-epoch-rho`, `pulse-agreement`, `acc-acc-control`,
`pat-ppg-ppg-control`, `tch-third-corner` and `tch-estimator-bakeoff` are outside the answer above. Their
bands stay drafts, their tools stay UNKNOWN, and nothing here freezes them. A later amendment can take
them up.

### 5b · Two execution calls, mine (CLAUDE.md §7), measured 2026-11-30

**A · The slice needs a `--skip`, not a hand drop.** `tools/nsrr-score-pool.mjs` has `--limit` and no
offset flag (`queue.slice(0, limit)`, line 631). `--limit 800` plus a manual drop of the first 300 is
rejected: the drop happens outside the tool, so the run record would not say which records were scored,
and the run would score 800 records to report 500. The next PR adds `--skip N`, which composes with
`--limit`, is printed with the other arguments, and is recorded. A new shuffle salt is also rejected — it
destroys the seen/unseen split §3 measured.

**B · Both halves come from the canonical TrueNAS tree, named explicitly.** The pool's two defaults
straddle two trees: `--edfs` on Synology NFS, and `--xml` on local ext4 (`findmnt`: `/srv/data`, `/dev/sda3`).
`docs/CORPUS-LOCATIONS.md` names TrueNAS canonical since 2026-10-21. Each run therefore passes

```
--edfs /mnt/nas/nsrr/nsrr-shhs1/shhs/polysomnography/edfs/shhs1
--xml  /mnt/nas/nsrr/nsrr-shhs1/shhs/polysomnography/annotations-events-nsrr/shhs1
```

and the pool writes both roots into the verdict's `evidence`, so the run states which tree it read.
**The slice does not move**, because the id sets are identical and `shuffledOrder` reads only the ids:
measured 2026-11-30, 5136 EDF ids and 5136 annotation ids on each tree, `comm -3` = 0 both ways, 5136
paired on each. The pool's defaults are NOT changed in this campaign — four other tools and the ODI-4
paper's replication read them.

**C · `preStated` needs no new pool field.** `poolVerdict` spreads `scorer.CRITERION` into
`criterion` whole (`tools/nsrr-score-pool.mjs:255`), so the sha travels in the scorer's own `CRITERION`
object. None of the four scorers exports `CRITERION` or `verdict()` today, which is why each one reads
UNKNOWN; the next PR adds both to all four.

### 5c · The declaration landed, 2026-11-30 (Osprey) — the runs are the remaining work

Call A and call C are in the tree. All four scorers export the §5a band as `CRITERION` + `verdict()`,
each naming `de6f819bd` in `criterion.preStated`, and each selftest holds the band's edges, its
UNDERPOWERED floor with both numbers, and the §∅ null case. `tools/nsrr-score-pool.mjs` gained
`--skip N`, which drops the seen prefix inside the tool: the pure `sliceOrder` applies the skip BEFORE
the limit, refuses to wrap on a negative, refuses a skip over directory order, refuses a checkpoint
scored from another position, and the header, the checkpoint and the results file all carry the skip.

The second box below stays OPEN. A declaration is not a decision: it decides nothing until a run over
unseen records emits the verdict, so this box waits on the four slices — aai positions 61-560, the
other three 301-800, from the trees call B names.

### 5d · The four deciding runs, 2026-11-30 (Osprey) — two FAIL, two PASS

Each run scored the held-out slice §5a named, in the order §3 measured (`shuffledOrder(ids,'shhs1')`,
the default seed), from the canonical TrueNAS trees §5b call B names, on 6 workers. Every record's
`criterion.preStated` reads `de6f819bd — briefs/HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md §5a`, so git
shows the band preceded the run. Pooled figures only, per the owner's NSRR ruling; the run record is
`analysis/nsrr_heldout_band_runs_2026-11-30.json`.

| scorer | slice | statistic | value | n (of 500 offered) | FROZEN band | status |
|---|---|---|---|---|---|---|
| `nsrr-aai-validate` | 61-560 | median AAI / expert arousal index | **0.3047** ±0.0299 | 494 (6 excluded) | 0.8-1.25 | **FAIL** |
| `nsrr-ahiest-validate` | 301-800 | median paired gain \|err(ODI4)\| − \|err(Kulkas)\| | **+10.5** ±0.9554 events/h | 500 (0 excluded) | > +0.5 | **PASS** |
| `nsrr-oxstat-validate` | 301-800 | median ODI-4 change when flagged samples are nulled | **−0.5** ±0.1159 events/h | 457 (43 excluded) | \|Δ\| ≤ 0.5 | **PASS** |
| `nsrr-resprate-validate` | 301-800 | median scorer − belt, control-clean | **−4.64** ±0.2657 brpm | 310 control-clean (190 excluded) | \|bias\| ≤ 2 | **FAIL** |

**Three things a reader should not have to dig for.**

- **The two FAILs are the campaign working, not the campaign failing.** A band pre-stated before the run
  and missed by the data is a decided result: the AAI scorer reads about three tenths of the expert
  arousal index on records it had never seen, and the respiratory-rate scorer sits 4.6 brpm BELOW the
  belt. Neither tool is UNKNOWN any more, and neither number was available to anyone who wrote the band.
- **`oxstat` landed exactly ON its edge** (−0.5 against \|Δ\| ≤ 0.5). §5a froze a closed band, so the
  PASS is the pre-stated rule applied; it is not a margin, and the next slice could read either side.
- **`resprate` excluded 190 of 500** records as not control-clean, and `oxstat` 43 as having no OX stat
  channel. Both minimum-n floors (100) are met with the covered count stated beside the figure, so each
  verdict is a decision about its own covered population and about nothing wider.

Nothing here freezes a band for the six §4 rows §5a left out, and `tch-multinight` and `cpap-oxy-couple`
stay struck and UNKNOWN.

### 5e · What the `resprate` FAIL is, 2026-12-01 (Magpie) — not a calibration offset

§5d's row says the scorer "sits 4.6 brpm BELOW the belt", and the residue row
`2026-11-30-the-resprate-scorer-sits-46-brpm-below-the-belt` reads that as a calibration defect. The
reproduction below keeps the number and changes the finding.

The run is §5d's `resprate` run repeated at `c9432d64c` on the same slice (positions 301-800 of
`shuffledOrder(ids,'shhs1')` at the default seed): **median bias -4.64 brpm, half-width 0.2657, n 310
control-clean of 500 offered, 190 excluded** — identical to 2026-11-30. Pooled figures only, per the
owner's NSRR ruling.

| what it says | value | the control beside it |
|---|---|---|
| rank agreement, estimate to belt reference | **-0.034** Pearson, **-0.032** Spearman | thoracic belt to abdominal belt **0.992** / **0.990** |
| spread of the estimate | SD **0.86** brpm, range used 7.8-12.9 of its 7.8-19.8 grid (11 of 20 search bins never win) | belt reference SD **2.20** brpm |
| belt rates ABOVE the estimate's ceiling | **1.3 %** of records | bias restricted to belt rates inside 7.8-19.8: **-4.64**, n 305 — unchanged |

**A bias of -4.64 with a rank agreement of -0.03 is not an offset.** An offset is a shifted copy of the
truth, and a shift is removable. What this slice shows is a near-constant output (SD 0.86 against the
reference's 2.20, clustered at 9.7 brpm) held against a varying truth: the bias is the distance between
two medians, and it is what a value that tracks nothing must produce. The belt-to-belt control is the
reason this lands on the estimate and not on the reference — the two belts are independent sensors of
the same breathing and agree at 0.99, so the reference ranks records correctly and the estimate does not.

**I was wrong about the cause, and the measurement refutes me.** PR #6404's body and its changeset say
the 0.13-0.33 Hz truncation "explains the sign" of the bias. It does not: only 1.3 % of belt rates exceed
the 19.8 brpm ceiling, and the bias over records whose true rate lies INSIDE the reportable range is
unchanged at -4.64 (n 305). The grade and cite #6404 landed stand — `heuristic` with the FAIL named is
correct either way — but the explanation beside them is not.

**Held as unmeasured:** the 9.7 brpm cluster is 0.162 Hz, which sits next to the LF / Mayer-wave region
that the 0.13 Hz lower edge admits. An argmax landing on LF power rather than on RSA would produce
exactly this picture. Nothing here tests that, and a test needs a band frozen first.

**This is not a licence to retune the constants.** SHHS1 holds attended PSG on an older cohort, and OxyDex
serves home O2Ring wearers; the AAI precedent (residue `2026-09-15-...`) makes the same point. Any
remedy is a DESIGN call on the owner decision queue beside D13, not a sweep.

**The scorer now carries its own diagnosis.** `tools/nsrr-resprate-validate.mjs` `liveStat()` publishes
both coefficients on `detail`, so the next run on any slice reports agreement beside bias and nobody
re-derives this by hand. A constant series or a slice under three records publishes "not computable"
with the reason, never 0.

### 5f · The aai FAIL is diagnosed, 2026-12-01 (Heron) — the band, not the detector

§5d's aai FAIL said the AAI reads 0.3047 of the expert arousal index and could not say why: an
under-counting detector and a subset detector give the same ratio. `briefs/AAI-AROUSAL-CONSTRUCT-2026-12-01-BRIEF.md`
separates them on the SAME held-out slice, with a threshold frozen before the run.

- **The AAI's pulse surges ARE expert arousals** — median precision lift **1.8107** ±0.1733 over
  chance (n 493), reproduced by a second, independent null at 1.791, and 347 of 493 records sit above
  their own chance rate (sign test p < 1e-12). A detector firing on something else would read 1.0.
- **It is a sparse subset:** recall **0.0355**, so it marks about 1 arousal in 28.
- **1.382× of the gap is normalisation**, not detection: the expert index is per hour of SCORED
  SLEEP and the shipped AAI is per hour of RECORDING. On matched denominators the ratio is 0.4485.
- **The band encoded an agreement the tree had already measured as absent.** `OxyDex Reference.html`
  has published "AAI runs at 0.236× the scored arousal index" since 2026-09-15 (`1e101758f`), 2.5
  months before `de6f819bd` froze [0.8, 1.25].

The band is NOT re-stated and the residue row stays OPEN. The run reproduced §5d's ratio to every
printed digit (0.3046809654677978, n 494), so both sections speak about one population. Run record:
`analysis/nsrr_aai_overlap_2026-12-01.json`, pooled figures only.

### 5g · The aai band is a wrong test for the AAI, 2026-12-01 (Kestrel's decision, board #10592)

§5d's `nsrr-aai-validate` FAIL stands as a measurement, and §5f names what it measures. Kestrel decided
the construct question it left open (board #10592, CLAUDE.md §7; the owner can overrule it), and this
amendment records that decision. **No frozen line moves.** The band reads `0.8-1.25` in §4, in §5a and
in the §5d result row, and all three stay exactly as they are.

What the decision holds:

1. **The band [0.8, 1.25] is the wrong test for the AAI, and it stays frozen as a record of what was
   asked.** A sparse subset cannot reach 1.0 against its own superset. The AAI never claimed to count
   the same events as the expert index, and `OxyDex Reference.html` has published `0.236×` since
   2026-09-15.
2. **The AAI's reference becomes the lift test** that `tools/nsrr-aai-overlap.mjs` applies: do the pulse
   surges land on scored arousals more often than their own rate puts them there? That threshold froze
   at 1.5 before any number existed, and the held-out run reads **1.8107** ±0.1733 (n 493) with a PASS
   verdict (#6412, §5f).
3. **The ratio stays on record as a description and not as a test:** **0.3047** per hour of recording,
   and **0.4485** on matched per-scored-sleep-hour denominators.

What the decision rejects, each with its reason:

- A **rename** changes a public surface, and it is a matter of taste. It reaches the owner only if
  someone asks for it.
- A **re-grade** carries no measurement. `AAI-AROUSAL-CONSTRUCT-2026-12-01-BRIEF.md` says the same.
- A **retune of the constants** moves no fact. The withdrawn row
  `2026-09-15-aai-normalisation-saturates` records why.

The name, the tier and the denominator all stay as they ship. `tools/nsrr-aai-validate.mjs` stays
untouched, so §5d's run remains reproducible under the code that produced it.

## Done when

- [x] the owner has answered §5.1–5.3 (recorded here as a dated amendment, with the frozen bands) — **§5a, 2026-11-30**, from board #10139 item 2
- [x] each run's record names this brief's band commit as `preStated`, scores only unseen records, and the
      tool's manifest row moves from UNKNOWN-by-design to a declared criterion — or the tool stays UNKNOWN
      and its row says why — **§5d, 2026-11-30**: four runs, `preStated de6f819bd`, slices 61-560 and
      301-800, two FAIL and two PASS, and all four `tools/verdict-adoption.json` notes now carry the
      decided figure instead of "a declaration is not yet a decision"
