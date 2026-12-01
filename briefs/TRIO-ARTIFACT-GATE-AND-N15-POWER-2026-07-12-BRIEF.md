<!-- SPDX: Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-08-14 (**all five Done-when boxes are closed**: two DONE/REFUTED on measurement, two RETIRED-in-place as *do not build* with their substance re-homed, one MEASURED — and the `ms;hr;c` ownership that was the last reason to keep it open was discharged 2026-08-09, see the ⊕ note below. **DONE here means every box is resolved — it does NOT mean superseded, dead, or safe to ignore**; that distinction is the whole point of the ⚠️ note below, and §1/§2's findings and the N=15 power tables remain live reading that `SENSOR-TRIO-NIGHTS-PAPER` still depends on. **What is NOT closed and is NOT owed by anyone:** §6.2/§6.3's corner attribution and correlated-error reading stay **open questions parked on corpus size** — §6.4 puts the bar at ~125 trio nights against the 40 available — and they are deliberately *parked, not delegated*, because `TCH-FUSED-ROBUST-HAT` is explicitly the path that does not require answering them. Recording that here so nobody later reads a routed item into a brief that never accepted one. — *previously:* PROPOSED (still LIVE — **do NOT retire this as superseded**; re-checked 2026-07-19; **Done-when reconciled with the ⚠️ DISPROVEN-§3 banner + degeneracy measured 2026-08-01, see §6**. Two Done-when boxes asked for exactly the cross-corner consensus gate the banner above declares dead — the banner landed 2026-07-18 and the list was never reconciled with it, so a reader working the list top-to-bottom would have built the forbidden thing; both are now RETIRED in place with the substance re-homed, not dropped. The residual-degeneracy box is ANSWERED: **8 of 39 nights (21 %)**, not "several" — but its two attributions do **not** survive measurement (the boundary corner is not attributable at n=8, p=0.088; and degenerate nights carry *less* co-motion ρ, 0.26 vs 0.41, which inverts the correlated-error reading). §1/§2's findings and the N=15 power material are untouched)) · **Created:** 2026-07-12 · **⚠️ NOT superseded by [`TCH-FUSED-ROBUST-HAT-2026-07-14-BRIEF.md`](TCH-FUSED-ROBUST-HAT-2026-07-14-BRIEF.md), despite its header saying it "executes its intent with a better estimator"** — that line describes the ESTIMATOR only (§3's cross-corner consensus gate is indeed replaced by the fused weighted-variance hat), and reading it as a full supersession is a trap this note exists to close: an open-brief review on 2026-07-19 did exactly that and nearly retired a brief that is on the critical path. ~~TCH-FUSED's own "Done when" **routes work BACK here** — its second box is still open on the power tool's REAL overlay, which needs a **confidence-carrying (`ms;hr;c`) corpus re-derivation** that THIS brief owns, and the same re-derivation is what [`TRIO-POWER-N15-FINDINGS-2026-07-12-BRIEF.md`](TRIO-POWER-N15-FINDINGS-2026-07-12-BRIEF.md) is blocked on. Retiring this brief would orphan that leg and leave both the paper chain and the fused hat stuck with no owner.~~ (superseded 2026-08-09 — see the later clause) **⊕ 2026-08-09 — that leg is now BUILT and this brief's ownership of it is discharged:** the `ms;hr;c` contract shipped in #1014 (`OxyDex timeseries.hr` 1 Hz + `ECGDex rr.conf` + `PpgDex ppi.conf`), and the re-fit has been RUN at N = 17 (`tools/tch-fused-corpus.mjs`). ⚠️ The header's framing was also too generous to itself: the leg was not merely un-owned, it was **structurally impossible** — 0 of 40 committed OxyDex exports carried any HR timeseries, so the O2Ring corner was absent from the file and the per-second hat could not run at ANY N. What remains is `TCH-FUSED-ROBUST-HAT`'s `loadReal` box (small, and deliberately not built until an input exists that exercises it) and a window-length decision — **not** a corpus derivation, and no longer a reason to keep this brief open on its own. · **Follows:** `PPGDEX-OPTICAL-DETECTOR-AND-SIGMA-REDERIVE-2026-07-11-BRIEF.md` §2 · **Feeds:** `SENSOR-TRIO-NIGHTS-PAPER-BRIEF.md` · `SIGMA-PAPER-REWRITE-2026-07-06-BRIEF.md` · `INTEGRATOR-THREE-CORNERED-HAT-FOLLOWUPS-III-2026-07-06-BRIEF.md`

# The three-cornered hat is not robust to artifact — two σ estimates were wrong in opposite directions

> **Night labels are ordinals, not dates (de-dated 2026-12-01).** Nights 1 to 9 are the nights this
> brief names, in capture order. The ordinals are local to this brief. A night here is one of the owner's
> own sleep recordings, and the owner ruled on 2026-09-24 that per-night values stay off the public repo.
> Run dates and brief filenames keep their dates.

> ### ⚠️ §3's SOLUTION IS DISPROVEN — do not build it (noted 2026-07-18)
> **§1 and §2 stand: they are findings and they are correct.** What is dead is **§3's proposed cross-corner
> consensus gate.** `TCH-FUSED-ROBUST-HAT-2026-07-14-BRIEF.md` prototyped it on the REAL corpus and found
> *"that gate (and every single-cue fix) is either unreliable or biases the noisiest corner."* Its validated
> replacement is a **fused-weight hat** — a per-second, per-sensor confidence `c = density_trust ×
> quality_trust` driving a weighted-variance TCH, which recovers the planted σ exactly with no corpus-tuned
> threshold anywhere. Build **that**, not §3.
>
> This is deliberately **not** a `Superseded-by:` link. That field is whole-brief and strictly 1:1
> (gate-enforced, `tests/dex-tests.js` check 5), and the fused hat replaces only §3 — the **N = 15 power
> material (§2, and the tables at ~L70–L150) is untouched by it** and still feeds
> `SENSOR-TRIO-NIGHTS-PAPER-BRIEF.md`. Stamping the whole brief superseded would bury live work.

> **One-line:** re-running the `SENSOR-TRIO-NIGHTS` power analysis at **N = 15** (the detector fix recovered
> 5 nights at zero capture cost) did **not** tighten the answer — it exposed that **both** the Verity and H10
> σ estimates were artefacts of *epoch hygiene*, in **opposite** directions: Verity's CI was optimistic
> because a quality gate had been **censoring the hard nights**, and H10's was pessimistic because **one
> night's 15-minute artifact burst** inflated its variance ~4×. The TCH is a **variance** estimator with **no
> robustness to brief contamination**, and that is the root defect. A **cross-corner consensus gate** fixes it
> and is validated below.

## Why this is not a data problem

TCH recovers each corner's σ from the *variances of pairwise differences*. Variance is dominated by outliers,
so a handful of bad epochs does not perturb σ̂ — it **replaces** it. Measured on the real corpus:
**3 bad epochs out of 86 (3.5%) inflated a corner's σ from 2.5 → 9.6 bpm.** No amount of extra nights fixes
this; N only averages the contamination in.

---

## §1 — H10: the "noisy corner" was one 15-minute artifact burst

Night 2 reports **σ_H10 = 9.60 bpm** — implausible for a chest-strap raw-ECG corner that sits at 1.3–2.5
bpm on every other night, and it single-handedly blows the H10 across-night CI out to ±1.28.

**It is not a mis-pairing, a clock shift, or poor contact.** The three corners' median HRs agree
(ECG 50.5 / Oxy 50.0 / PPG 51.0), their start times align, and ECG quality is 98% analyzable. It is a
**transient burst of spurious QRS detections**, ~5¾ h in:

| epoch (min) | ECG | PPG | OXY | beats/5 min | mean SQI |
|---|---|---|---|---|---|
| 340 | 50.7 | 52 | 51 | 253 | 0.518 |
| **345** | **91.2** | 53 | 52 | **458** | **0.385** |
| **350** | **118.1** | 52 | 50 | **593** | **0.369** |
| **355** | **63.1** | 50 | 49 | 347 | **0.453** |
| 360 | 49.6 | 50 | 50 | 250 | 0.583 |

The beat count **more than doubles** (253 → 593) while **SQI drops** (0.52 → 0.37). Per-epoch HRV goes
physiologically impossible with it (SDNN 288 ms, RMSSD 133 ms against a 30–120 / 28–42 baseline).

**Variance impact:** SD of (ECG − OxyDex) = **8.77 bpm** across the night; **2.51 bpm** with those three
epochs removed. A **3.5% contamination → 3.5× inflation.**

**Corpus-wide, night 2 is the ONLY night with a multi-epoch ECG burst.** 11 of 17 nights carry *some* artifact
epoch, but the rest are isolated PPG spikes that barely move the variance.

### Why the existing guards missed it
- `buildNN` corrects **per beat against a local median** (Malik 20%). When the artifact is **sustained**, the
  local reference is itself contaminated — the rule has nothing clean to compare against. (Same failure class
  as the PPG dicrotic-notch doubling: local adaptive methods collapse when the artifact dominates the window.)
- `buildNN`'s per-beat gate is `sqiThr = 0.30`. The burst beats sit at **0.37–0.45** — *above* the bar. They
  pass **individually**; only **collectively** are they nonsense.
- **ECGDex's 5-min epochs carry NO quality field at all** (`tMin, hr, rmssd, sdnn, lfhf, position`). The node
  computes per-beat SQI and then discards it, so no downstream consumer can tell a 118 bpm artifact epoch from
  a real one. **This is the actual gap.**

### ⚠️ The trap to avoid: do NOT gate on high RMSSD
A naive "RMSSD/SDNN implausible ⇒ reject" rule would **silently suppress atrial fibrillation**, which is
genuinely high-RMSSD — a far worse bug than the one being fixed. The safe discriminator is **SQI**:
- **artifact** ⇒ noisy QRS ⇒ **SQI falls** (0.52 → 0.37) *and* beat count inflates;
- **AF / ectopy** ⇒ **clean** QRS ⇒ **SQI stays high**, rate does not double.

Any gate must key on signal quality, never on rhythm irregularity alone.

## §2 — Verity: the CI was optimistic because the gate was CENSORING the hard nights

The detector fix (`PPGDEX-OPTICAL-DETECTOR…` §1) recovered the 5 nights `sensor-trio-worker.js`'s Verity gate
had been discarding as *"poor PPG contact"*. Re-running the power analysis at N = 15:

```
The 10 nights the gate KEPT     Verity σ: 0.95 … 3.30 bpm   (max 3.30)
The 5 nights it DROPPED         Verity σ: 1.40, 2.43, 5.00, 5.48, 6.19
```

**Three of the five sit above every one of the ten survivors.** The gate was dropping exactly the nights where
the optics were hardest — so the surviving ten were **the easy nights**, and the published Verity precision was
a **survivorship artefact**:

| | N=10 (censored) | N=15 (uncensored) |
|---|---|---|
| mean σ | 1.90 | **2.46** |
| SD | 0.67 | **1.73** |
| **median σ** | **1.94** | **1.85** ← barely moves |
| 95% CI half-width | ±0.396 | **±0.847** |

**More nights made the CI WORSE (+114%), against a 1/√N prediction of ±0.32.** The `1/√N` law assumes
**exchangeable** windows; a quality gate makes them non-exchangeable *by construction*.

The **median is robust** (1.94 → 1.85), so the papers' **headline σ stands**. It is the **mean and the CI**
that were optimistic. This also closes the `6.2 bpm` loop: night 6's recovered Verity σ is **6.19 bpm** —
**~6 bpm Verity nights are real, they live in the tail.** The original 6.2 was never a wrong measurement; the
error was calling a tail night *"the real estimate"* instead of *"the worst window"* — which
`papers/sigma-no-reference.html` had already said.

## §3 — SOLUTION: a cross-corner consensus gate (validated)

The system has the fix built in and unused: **three independent measurements of the same heart.** Drop an
epoch from the variance when **one corner disagrees with BOTH others by > 10 bpm**.

**It is AF-safe by construction:** real arrhythmia appears in *all three* corners, so no corner can disagree
with the other two. It keys on **cross-corner inconsistency**, never on rhythm.

Validated on the committed 17-night corpus (epoch-level TCH):

| night | dropped | σ ECG before → after | σ PPG before → after |
|---|---|---|---|
| **night 2** | 12 | **8.70 → 0.43** | 7.31 → 1.50 |
| night 7 | 7 | — | **6.16 → 1.27** |
| night 3 | 7 | — | **6.87 → 1.63** |
| night 4 | 2 | — | 4.38 → 0.83 |
| night 5 | 5 | — | 4.22 → 1.10 |
| 8 clean nights | 0 | unchanged | unchanged |

Every inflated corner collapses into the normal band; **untouched nights are bit-for-bit unchanged.**

### What excluding the single artifact night does to the paper's deliverable

| | H10 mean σ | SD | 95% CI half-width |
|---|---|---|---|
| N=15, night 2 **included** | 2.08 | 2.21 | **±1.278** |
| N=14, night 2 **excluded** | **1.50** | **0.49** | **±0.296** ← meets the ±0.5 target |

**One artifact night was costing a 4.3× CI inflation.** H10's true σ is **~1.5 bpm** and it is the **tightest,
most stable corner in the trio** (SD 0.49 across nights) — the opposite of what the uncorrected numbers say.

**Done when**
- [x] **DONE 2026-08-04 — `sqi` and `beats` ship on the exported 5-min epoch.**

      Per-beat SQI is carried into `epochEngine` in the **same pass that builds `nn`/`tt`**, which is the
      file's own existing idiom and is load-bearing: `peaks[i]`, `nnRes.nn[i]` and `sqi[i]` share an index
      only BEFORE the confidence filter, so deriving it afterwards would hand a consumer a mask of one
      length and a series of another. `beats` is the epoch's NN count after artifact gating.

      **Both are projected at the EXPORT seam as well as the internal builder**, because ECGDex builds its
      epoch twice and a field added only to the first never leaves the node — exactly how `hrStat` shipped
      inert, with every bundle carrying the string and every golden reading `undefined`.

      **An absent SQI is `null`, never a defaulted 1** — a fabricated 1 reads as "clean", which is §2.6's
      never-fabricate rule applied one signal over.

      Measured on 12 real H10 nights (573 exported epochs): `sqi` spans **0.47–0.97** with ~50 distinct
      values per night, `beats` spans **116–657**. So it is a measurement, not a constant.

      ⚠ **What it does and does not settle.** The 10 epochs at hr ≥ 100 in this corpus carry *higher* sqi
      than the rest (**0.753 vs 0.554**) and a beat count matching their rate — i.e. they are real
      tachycardia, and the new fields say so. That is the intended use. But note `beats / (hr × 5) ≈ 1.00`
      in **both** groups: `hr` is derived from the same gated NN that `beats` counts, so that ratio is
      near-tautological and is **not** an independent artifact check. `sqi` is the informative field;
      `beats` reports how much data backs the epoch.

      **Gated** by `ecgdex-dsp · epoch-quality` (14 assertions, both lanes), three mutants confirmed to
      red: dropping `sqi` from the export projection (2), defaulting an absent SQI to 1 (2), dropping
      `beats` (4). `epochEngine` is exposed on `ECGDSP` so the null-SQI leg is reachable — the first
      attempt attached it to `ECGDex` instead and **three legs skipped silently while the group still read
      10/10 green**, so the guard is now an assertion rather than an `if`.

      ECGDex re-bundled `c8a4977c79c4 → af1e7fabc235`; only `synthetic_ecgdex_rich_golden` moved
      (`sqi: undefined → 0.959`, `beats: undefined → 60`) — the light exports carry no `timeseries.epochs`
      at all, which is the same light/rich split this brief family noted. Regenerated with
      `tools/regen-ecgdex-goldens.mjs`, never hand-edited.
      but it moves the beat/export series ⇒ regenerate the ECGDex fixtures per §🔏 (re-run, never hand-edit).
- [x] **REFUTED 2026-08-04 — the proposed remedy cannot work, and the right-timescale one already ships.**

      The premise is correct: burst beats at 0.37–0.45 do pass `sqiThr = 0.30`. The proposed fix — "epoch
      mean SQI well below the record's own median" — is wrong in **TIMESCALE**, not in threshold. A burst
      lasts seconds; a 5-minute epoch mean dilutes it to a few percent.

      **Measured on the real corpus.** On **2026-06-12_2254**, a night carrying **664 s (2.59 %) of
      confirmed burst artifact**, the lowest epoch SQI is **0.938×** the record median — against
      **0.953×** on a night with **zero** artifact seconds. Pooled over **474 epochs across 7 real
      nights**, the entire ratio range is **0.879–1.364**. There is no low tail for a relative test to
      fire on; it would rank the burst night as clean.

      **The guard §2 asks for already exists, one level finer.** `beatConfidence` slides a **±30 s**
      window and requires beat density to be an upper outlier **and** SQI depressed, both against the
      record's own median — and it fires: 664 s on that night, 8 s on night 1. Raising the absolute
      per-beat threshold is also unnecessary, and the item's own objection to it (it would reject good
      beats on quiet records) stands.

      **The boundary is measured, not asserted** — gated in `ecgdex-dsp · burst-timescale` (8 assertions,
      both lanes, planted truth):

      | planted burst | share of its epoch's beats | ±30 s guard | epoch mean (worst / median) |
      |---|---|---|---|
      | 20 s | 37 % | flags 80 s | **0.787** — sees it |
      | 2 s | 5.4 % | flags 62 s | **0.969** — blind |

      So the epoch-mean test is **not useless — it is insensitive in the regime that actually occurs**.
      That bound is asserted in both directions deliberately: if a corpus ever shows epoch ratios far
      below 0.85, a relative epoch test becomes viable and this item can be reopened on evidence.
      Two mutants confirm the gate fails by value (`beatConfidence` trusting everything: 6 legs;
      `epochEngine` ignoring its SQI argument: 4).

      ⚠ The first version of this gate planted a 20 s burst and asserted blindness — and **its own
      assertion failed at ratio 0.787**, because a 20 s burst is 37 % of a 5-minute epoch and nothing
      like a real one. It also counted the ±30 s window's neighbouring seconds as false positives when
      they are the window working as designed. Both were corrected before landing; a synthetic burst
      must be sized against the corpus, or it refutes the wrong claim.
- [x] ~~**Add the cross-corner consensus gate to the TCH path**~~ — **RETIRED 2026-08-01, do not build.**
      This box asked for exactly the thing the ⚠️ banner at the top of this brief says is **DISPROVEN**:
      `TCH-FUSED-ROBUST-HAT` prototyped the gate on the real corpus and found it *"either unreliable or
      biases the noisiest corner"*. The banner was added 2026-07-18 and this list was never reconciled with
      it, so a reader working the Done-when list top-to-bottom would have built the thing the header
      forbids. Its validated replacement is the fused-weight hat (per-second `c = density_trust ×
      quality_trust` driving a weighted-variance TCH) — build that, in `TCH-FUSED-ROBUST-HAT`.
- [x] ~~**Re-run `SENSOR-TRIO-NIGHTS` with the gate on**~~ — **RETIRED 2026-08-01 with the box above**: it is
      conditioned on "with the gate on", and there is no gate. The *substance* survives and is NOT dropped —
      the paper must still state both corrections (censoring of hard nights, and epoch hygiene), which push
      in opposite directions. That obligation now belongs to the re-run under the FUSED hat, and is tracked
      by `TCH-FUSED-ROBUST-HAT`'s own second Done-when box (the real-overlay re-derivation this brief owns
      the `ms;hr;c` corpus for).
- [x] **Diagnose the residual TCH degeneracy — MEASURED 2026-08-01, see §6.** It is **8 of 39 nights (21 %)**,
      not "several"; the boundary corner is **not attributable** at this n; and the correlated-error reading
      is **not supported by the one proxy available** — degenerate nights carry *less* co-motion ρ, not more.
      It remains a defect distinct from artifact contamination, as this box said.

## §6 — The residual degeneracy, MEASURED 2026-08-01 (and two of its three claims do not survive)

The last Done-when box asserted three things. Only one of them was a measurement.

**Reproduce:**
```sh
node tools/tch-multinight.mjs --dir uploads/trio > /tmp/tch.txt
node tools/tch-degeneracy-stats.mjs /tmp/tch.txt      # --selftest runs with no corpus
```
The estimation is entirely `tch-multinight`'s (the shipped `IntegratorTCH.threeCorneredHat`); the new tool
only counts and tests, so nothing here re-estimates σ.

### 6.1 "several nights" → **8 of 39 (21 %)**

A fifth of the corpus, not a handful. Every one is the same failure: negative classic variance, so the
correlated fit lands on the non-negativity boundary and the boundary member's σ is ~0 **by construction,
not by measurement** — which `tch-multinight` already says in its own excluded-night banner.

### 6.2 "which corner" → **not attributable at this n**

| boundary member | nights |
|---|---|
| OxyDex | 5 |
| PpgDex | 2 |
| ECGDex | 1 |

OxyDex leads, and it is tempting: it is the 1 Hz-quantised corner, so a quiet-order story writes itself.
But `P(X ≥ 5 | n = 8, uniform ⅓) = 0.088`. **That is not a finding**, and recording it as one would be the
`estimatedAHI` mistake in miniature — a plausible mechanism resting on a correlation nobody tested.

### 6.3 "the known quiet-order / correlated-error regime" → **the one available proxy points the other way**

`ρ` is the per-night co-motion correlation (mean of the positive pairwise motion Pearsons, clamped to
[0, 0.9]) — and it is precisely the parameter the correlated fit uses to *rescue* these nights; the tool's
own header says the motion-ρ "RESCUES the quiet-order nights".

| | n | median ρ |
|---|---|---|
| degenerate | 8 | **0.26** |
| estimated | 31 | **0.41** |

Two-sided permutation p = **0.090** — suggestive, not significant. Two-sided **on purpose**: the direction
was chosen after seeing the medians, and a one-sided p there is the garden of forking paths.

So the honest reading, offered as a hypothesis and not a result: these nights may fail **not** because they
carry more correlated error, but because they carry **too little co-motion for the ρ-correction to grip** —
the rescue mechanism has nothing to work with, so the solve stays on the boundary. That inverts the box's
attribution. At n = 8 it cannot be settled either way, and the deliverable is saying so rather than
producing a number.

### 6.4 What would settle it

More degenerate nights — which means more nights, since the rate is ~1 in 5. The corner attribution needs
roughly n ≥ 25 degenerate nights to separate 5/8-style leads from chance at this effect size, i.e. ~125
trio nights against the 40 available. Until then §6.2 and §6.3 stay open questions, and the fused-weight
hat (`TCH-FUSED-ROBUST-HAT`) is the path that does not depend on answering them: it replaces the
boundary-prone solve rather than diagnosing when it fails.

## Inputs (already committed)

`uploads/trio/` — 17 concurrent trio nights × 3 `ganglior.node-export` JSONs. The per-second sweep that produced
the N=10 vs N=15 tables drives the **real committed `sensor-trio-worker.js`** (its own channel pick, consensus,
foot-to-foot PPI, TCH kernel and Verity gate), swapping only `ppgdex-dsp.js` old↔new — so the comparison is
like-for-like against the published estimator.

---

## ⊕ 2026-10-12 — the canonical estimator is now the UNWEIGHTED hat, and this brief's N=15 material was always on it

The owner picked **option A** of `TCH-FUSED-DEGENERACY-MECHANISM-2026-10-12-BRIEF.md` §5 (relayed by
Kestrel, 2026-10-12): the unweighted artifact-robust hat is canonical, and the fused-weight hat of
`TCH-FUSED-ROBUST-HAT-2026-07-14-BRIEF.md` is retired to a diagnostic. This section records what that does
to the N=15 power material, because the answer is "nothing", and that is worth being able to check.

**The tables here predate the fused point.** The fused hat entered `sensor-trio-worker.js` as the point
estimate on **2026-07-14** (`4d10a8164`). The 15-night hat row (2.60 / 1.58 / 1.85) comes from
`PPGDEX-OPTICAL-DETECTOR-AND-SIGMA-REDERIVE-2026-07-11-BRIEF.md` §2, executed **2026-07-12**, and the
published 10-night hat is older still. Both rows are therefore unweighted-hat numbers, and the owner's
pick re-points the code at the estimator those rows were already computed with.

**What the unweighted hat measures on today's corpus** (`tools/tch-fused-corpus.mjs --dir uploads/trio`,
run 2026-10-12 over 147 night folders; 90 solved, 57 missing a node export):

| | O2Ring | H10 | Verity |
|---|---|---|---|
| across-night median [IQR], unweighted | **2.91** [2.67–3.21] n=90 | **0.67** [0.45–0.97] n=87 | **0.79** [0.62–1.07] n=90 |
| across-night median [IQR], fused (retired) | 2.80 [2.54–3.07] n=90 | 0.91 [0.68–1.20] n=90 | 0.68 [0.40–1.10] n=65 |
| pooled-seconds broad hat, unweighted | **3.46** | **1.38** | **1.30** |

The pooled-seconds row is over **1 510 146** overlapping seconds, from the tool's own per-night pair
moments (`Σ w·Var + [Σ w·μ² − (Σ w·μ)²]`); adding the between-night bias term moves it by 0.4 % of
`V_HV`, so the number is a within-night quantity either way. **A median over nights is not the
pooled-seconds hat** — the tool prints that caveat itself — so the two rows answer different questions and
must not be swapped for one another.

**Why the corner counts differ.** The fused weighting nulls the Verity corner on **25 of 90** nights
(negative variance); the unweighted hat nulls H10 on **3** (nights 7, 8 and 9). The
weighting costs 22 corner-nights, and every one of them is a negative variance the weights produced
rather than the data. Neither estimator trips the Verity quality gate or the H10 lead gate on any of the
90 nights, so the re-point changes no night's skip decision.

**What is NOT changed here.** The planted σ stays at **2.72 / 1.86 / 1.94** and its single-value gate stays
pinned to it: the planted truth and the paper's Tables 1–3 are one atomic unit, and moving it needs the
publication-grade trial count that `TRIO-POWER-N15-FINDINGS-2026-07-12-BRIEF.md` blocker 1 still names.
§6.2 and §6.3 stay parked on corpus size; the estimator choice does not bear on them.
