<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-12-01 · **Created:** 2026-12-01 · **Relates:** `HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md` §5d (the run that produced the gap) · residue `2026-11-30-the-aai-scorer-reads-a-third-of-the-expert-arousal-index` (OPEN, and this brief does not close it)

# Why the AAI reads a third of the expert arousal index

## 1 · The question

The held-out run of 2026-11-30 decided that OxyDex's AAI reads **0.3047** of the expert arousal index
on 494 records it had never seen, against a band frozen at **[0.8, 1.25]** — a FAIL some 16 half-widths
wide. The residue row records the result and says the finding has no home, because two readings fit the
same number and they ask for opposite remedies:

- **(A) The detector under-counts.** Its events are arousals, there are too few of them, and a
  the AAI owes a sensitivity fix.
- **(B) The reference counts a different event.** Its events are a real subset of the expert arousals,
  and the AAI owes no sensitivity fix, because a subset cannot reach 1.0 against its own superset.

**A ratio is identical under both.** This brief measures the thing that separates them.

## 2 · The discriminator, frozen before the run

Temporal association separates the two readings. If the AAI's own events land ON expert-scored
arousals more often than their own rate puts them there by chance, the events are arousals. If they
land at the chance rate, the deficit is not subset-ness.

`tools/nsrr-aai-overlap.mjs` measures that, as a pool scorer. The statistic is the **LIFT** —
per-record precision divided by the share of the recording that the tolerance-expanded arousal
windows cover. Lift 1.0 is chance.

- **Raw precision alone decides nothing.** Expert arousals cover a large share of a SHHS1 night
  (a measured median of 11.6 % after expansion), so a detector firing at random already scores a
  high raw precision. Dividing by the coverage share is what makes the number readable.
- **Two independent nulls.** The analytic union coverage of the expanded windows, and the same
  spikes circularly shifted by 20 deterministic offsets. They agree (§4), which is the point of
  running both.
- **The tolerance cannot choose the answer** (±5 s before, +15 s after, frozen in the file). The lift
  divides by the coverage share, so a wider window raises precision and chance together. The
  selftest holds a chance detector at lift ≈ 1 across a 20× range of tolerances.
- **The ceiling is `1/chance`**, because precision cannot exceed 1. A record whose expanded windows
  already cover most of the night cannot evidence a lift whatever its detector does, so each record
  publishes its own ceiling. The measured median ceiling is **8.63**, so the windows left ample room
  for the 1.81 the run found. A result near its own ceiling would have been a statement about the
  window.

**The threshold is PASS at median lift ≥ 1.5**, and `git log --diff-filter=A --
tools/nsrr-aai-overlap.mjs` names the commit that froze it. That commit carried the tool alone and
preceded every run, so git shows that the threshold predates every number. 1.5 is a
deliberately low bar for "better than chance".

**It reads the HR spikes, and that is a decision.** The shipped index (`oxydex-dsp.js:5972`) is
`(spikes.length + odi4.count) / durationHr`, so its numerator SUMS a pulse-surge count and a
DESATURATION count. Only the first half is an arousal-like event, and only the first half carries
per-event times a consumer can reach — `detectODI` returns `{ count, rate }` and no event list.
Claiming an overlap for events whose times were never read would be a fabricated number.

## 3 · The run

Positions **61–560** of `shuffledOrder(ids, 'shhs1')` at the default seed — the same held-out slice
§5d scored, so this brief and the row speak about one population. 500 records offered, 6 workers, the
canonical TrueNAS trees. **Pooled figures only, per the owner's NSRR ruling.** Run record:
`analysis/nsrr_aai_overlap_2026-12-01.json`.

The run measured the association on signal that was present: the median SpO₂ data coverage of these
records is **95.5 %**, so the overlap is not an artefact of gap-filled stretches.

**The pipeline is the same pipeline.** This run reproduced §5d's headline ratio to every printed
digit — `0.3046809654677978`, half-width 0.0299, n 494 — from an independently written scorer. So the
figures below are not about a different reading of the corpus.

## 4 · The answer: the events ARE arousals, and the construct is still different

**VERDICT PASS** — median lift **1.8107** ±0.1733 (n 493 of 500 offered, 7 excluded).

| measurement | value | n |
|---|---|---|
| median lift over the analytic null | **1.8107** ±0.1733 | 493 |
| median lift over the empirical shift null | **1.791** ±0.193 | 492 |
| median precision | 0.2195 ±0.0176 | 493 |
| median analytic chance rate | 0.1162 ±0.0058 | 494 |
| median empirical null precision | 0.1180 ±0.0063 | 493 |
| median recall of expert arousals | **0.0355** ±0.0055 | 493 |
| records above their OWN chance rate | **347** vs 146 below, 0 tied | 493 |

The sign test over records is two-sided **p < 1e-12**, so the association is a property of the cohort
and not of a few records.

**Reading (B) holds, and (A) does not.** The AAI's pulse surges are not noise: they land on
expert-scored arousals 1.81× as often as their own rate puts them there, under two nulls that agree
to within 0.02. A detector firing on something that is not an arousal would read 1.0.

**But it is a SPARSE subset, and not a clean one.** Recall is **0.0355** — the spikes mark about 1 in
28 of the arousals an expert scored. Precision is 0.2195, so about 78 % of the spikes are not on a
scored arousal either. The honest description is a weak, genuine autonomic correlate of cortical
arousal, which is what `OxyDex Reference.html` has called it since 2026-09-15.

### 4a · The ratio, on each denominator

| ratio | value | n |
|---|---|---|
| AAI / expert, the SHIPPED denominators | 0.3047 ±0.0299 | 494 |
| AAI / expert, BOTH per hour of scored sleep | **0.4485** ±0.0556 | 494 |
| HR spikes alone / expert, per hour of scored sleep | 0.1743 ±0.0417 | 494 |
| recording hours / scored sleep hours | **1.382** ±0.0274 | 494 |

**A measured 1.382× of the gap is normalisation, not detection.** The expert index is arousals per
hour of SCORED SLEEP; the shipped AAI is events per hour of RECORDING. On matched denominators the
ratio is 0.4485, not 0.3047 — so roughly 0.14 of the 0.50 shortfall below the band's floor is the two
indices counting per different hours.

🔴 **OxyDex cannot close that gap on this input, and this is not a defect in it.** Its only
sleep-time estimate is `computeMotionSleep`'s `sleepEff = quietCount / n`, which counts rows with
`motion === 0`. `nsrr-adapter.js:220` sets `motion: 0` on every row, so `sleepEff` reads **100.0 on
every SHHS1 record** and no sleep-hour denominator exists. OxyDex has no hypnogram; a per-sleep-hour
AAI is information it does not hold. The asymmetry is a property of the COMPARISON, which makes it a
band-design question and not a code fix.

### 4b · What the numerator is made of

| composition | median | n |
|---|---|---|
| HR spikes per record | 21 ±2.88 | 494 |
| ODI-4 events per record | 25 ±4.64 | 494 |
| **ODI-4 share of the numerator** | **0.5283** ±0.0253 | 494 |
| expert arousals per record | 118 ±6.23 | 494 |
| expert index, per hour of scored sleep | 19.5 ±1.18 | 494 |
| AAI, per hour of recording (shipped) | 5.88 ±0.66 | 494 |

**About half the "arousal index" is a desaturation count.** The ODI-4 term carries 52.8 % of the
numerator and has no arousal semantics; the only term this brief could test for arousal alignment is
the other half. The expert index's 19.5/h of scored sleep reproduces the 19.46/h measured on 492
in-sample records in 2026-09-15.

## 5 · What the band encoded

The band demanded that a derived metric — pulse surges plus desaturations, per hour of
recording — agree within [0.8, 1.25] with an EMG/EEG-scored cortical arousal index per hour of scored
sleep. **The tree already denied that agreement before anyone froze the band.**
`OxyDex Reference.html` has carried this since commit `1e101758f` of 2026-09-15, whose own title
states the finding:

```
AAI is named like a cortical arousal index and runs at a quarter of one
```


> AAI counts autonomic arousals visible in heart rate, which are a subset of the cortical arousals an
> EEG scorer marks. Measured against expert-scored arousals on 492 SHHS1 PSG records: AAI runs at
> 0.236× the scored arousal index.

`de6f819bd` froze the band on 2026-11-30, **2.5 months later**. The held-out 0.3047 is
consistent with — and slightly closer to parity than — the 0.236 that the guide published from
in-sample records.

**So the FAIL is a band that encoded an agreement the repo had already measured as absent, and not a
detector that stopped working.** The campaign is still working as designed: a band missed by the data
is a decided result, and this brief says which of the two readings of that result the data supports.

## 6 · What this does NOT license

- **The band stays frozen.** It is not re-stated, not widened and not re-aimed. A band rewritten after
  its number is a number and not a test (`VERDICT-CONTRACT-2026-09-21-BRIEF.md` §1).
- **The row stays OPEN and nothing here closes it.** This brief is the home the row said the finding
  lacked; whether to rename the AAI, re-grade it, re-base it on a different denominator or hold it
  against a different reference is a judgment, not a measurement, and no coder holds it.
- **This brief retunes no constant.** The fleet filed the 2026-09-15 row
  `2026-09-15-aai-normalisation-saturates` rather than fixing it, for exactly this reason, and later
  withdrew it in favour of `2026-09-15-aai-normalisation-fits-the-served-corpus`.
- **`tools/nsrr-aai-validate.mjs` is NOT changed.** It faithfully reproduces the shipped metric, which
  is what a validation tool owes, and editing the deciding tool would invalidate the campaign record.
  This brief reports its denominator asymmetry beside the number it produces.
- **The AAI's evidence grade already matches this finding.** It is `heuristic`, and
  `OxyDex Reference.html` already warns the reader not to read it against clinical arousal-index
  thresholds. Nothing measured here asks for a tier change.

## 7 · One finding that is not this row

`nsrr-adapter.js:220` writes `motion: 0` on every adapted row, and `computeMotionSleep` reads
`motion === 0` as "quiet". So every SHHS1 record analysed through this adapter publishes
`sleepEff 100.0` — a §∅ absence carried as a value, which then manufactures a maximal metric rather
than refusing. The finding stays inside the NSRR analysis path, and no consumer in this brief reads
it, so this brief reports it and does not fix it. **A code PR carries no residue row** (CLAUDE.md),
so it owes a RESIDUE-only PR.

## Done when

- [x] a measurement separates the two readings, and not an argument — **§4**, median lift
      1.8107 ±0.1733 over two agreeing nulls, sign test p < 1e-12 over 493 records
- [x] git carries the discriminator's threshold before the run that applies it — the commit that
      added `tools/nsrr-aai-overlap.mjs` carried the tool alone
- [x] the run reproduces §5d's figure, so both speak about one population — 0.3046809654677978, n 494
- [x] the normalisation share of the gap is a number — **§4a**, 1.382× recording to scored sleep, and
      0.4485 on matched denominators
- [x] the finding has a home the residue row can cite, and the row is not closed by prose — **this
      brief**; the row stays OPEN
