<!-- SPDX: Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-08-03 (**§1 SHIPPED** — the coupled-pair-weighted ρ. Its first §1-RESULT wrongly refuted this: the measurement held (`nPairs` 1 on 24/24) but the cause did not — ECGDex's motion export had already landed and `uploads/trio` was the stale artefact. Refolded → `nPairs` 3 on 25/25, the A/B supports the hypothesis, and `Σr²/Σr` shipped. **§1.4 SHIPPED.** §2 optional, §3 still blocked) · **Created:** 2026-07-13 · **Executed-residue-of:** `INTEGRATOR-THREE-CORNERED-HAT-FOLLOWUPS-III-2026-07-06-BRIEF.md` (DONE 2026-07-13) · **Extends:** `INTEGRATOR-BUILD-BRIEF.md` §4.4 `fuseHRVConsensus` · **Evidence:** `docs/INTEGRATOR-TCH-REALDATA-VALIDATION-2026-07-06.md` §11

# Integrator three-cornered-hat — follow-ups IV (coupled-pair-weighted ρ · carried polish · N-cornered)

> **Night labels are ordinals, not dates (de-dated 2026-12-01).** Nights 1 to 11 are the nights this
> brief names, in capture order. The ordinals are local to this brief. A night here is one of the owner's
> own sleep recordings, and the owner ruled on 2026-09-24 that per-night values stay off the public repo.
> Run dates and brief filenames keep their dates.

> **One-line.** FU-III is DONE: its §1 owed leg landed (the real 17-night distribution + magnitude check, docs
> §11), and it produced **one actionable finding** — `_tchRhoFromMotion`'s mean-of-pairwise ρ is **diluted
> exactly in the quiet-order shape it exists to rescue**, which is why 5 of 11 quiet-order nights were left with a
> quiet corner pinned at σ ≈ 0. §1 below is that fix, now *indicated* by real data rather than hypothesized.
> §2 (LOW golden polish) and §3 (N-cornered, still blocked) are carried from FU-III so they survive its DONE stamp.

## 0. State recap — what FU-III settled (do NOT redo)
- The **distribution + reference-anchored magnitude check** — 24/24 nights solve (the full committed corpus after
  PR #81); median σ ECGDex **0.79** / OxyDex **1.08** / PpgDex **2.20** bpm; ranking preserved; the Verity corner
  falls between the two anchors that bracket it (§8's literature ≈1.8, §2's reference-free ≈2.8). **This is done.
  Do not re-run it as if it were open.**
- The **rescue mechanism** — real, reproduced on 6 of 11 quiet-order nights, incl. the §6 night (OxyDex σ
  0.04 → 1.00 bpm).
- **No HR-only estimator escapes the quiet-order ambiguity** (docs §10 bake-off: GCOV ≡ classic at N=3; GCOV/NNLS
  merely *relocate* which quiet corner is driven to ≈0). **Only external ρ recovers both quiet corners.** So the
  external ρ's *quality* is the binding constraint — which is precisely what §1 attacks.

---

## §1 — coupled-pair-weighted `_tchRhoFromMotion` 🔴 (the payload; INDICATED by real data)
**The finding (docs §11).** On every **rescued** night the measured ρ_motion (0.64–0.90) exceeded the ρ the
geometry needs; on every **failed** night it fell short (0.04–0.39 vs a required 0.59–0.69). When the supplied ρ
is too small to yield a non-negative solve, `threeCorneredHat` (`integrator-tch.js:275`) **falls through** the
`correlated-external` branch into the auto `correlated` min-ρ search — which is **boundary-seeking by
construction** (it returns the *smallest* ρ restoring non-negativity), so it pins the quiet corner's σ at the
≈0.0x boundary. **The kernel is not the bug** (it behaves as designed and flags the night via
`quietOrderUncertain`); the **ρ estimate feeding it** is too small.

**Why it is systematically too small.** `_tchRhoFromMotion` aggregates the **mean of the positive pairwise motion
correlations**. The quiet-order shape is *one tightly-coupled pair* (e.g. H10↔OxyDex r≈0.9) against two loose ones
(≈0.4) — so the mean **dilutes** the very signal the rescue depends on. FU-III §6 got a strong rescue partly *by
accident*: H10 motion was unavailable, so ρ came from the single coupled Verity↔OxyDex pair. This is FU-III §7's
hypothesis, now **confirmed on real nights**.

**The work.**
1. Replace the mean-of-positive-pairs aggregation with a **coupled-pair-weighted** ρ (weight each pairwise ρ by
   its own magnitude / couple-strength, or take the max-coupled pair, or solve per-pair) in `_tchRhoFromMotion`
   (`integrator-dsp.js`). Consider z-scoring per-node motion before correlating, and require a minimum aligned
   overlap `n` before trusting ρ (both were flagged as open in FU-III §1 and are still unaddressed).
2. **Acceptance = the five failed nights.** night 3 (needs 0.69, got 0.04) · night 4 (needs 0.39, applied
   but too small) · night 6 (needs 0.59, got 0.37) · night 7 (needs 0.71, got 0.13) · night 9 (needs
   0.64, got 0.49) must rescue — the quiet corner lifting clearly off the ≈0 boundary — **without disturbing the
   6 already-rescued nights or the 13 positive-variance ones** (the §5 invariant: ρ must not *lower* Σσ²).
   `node tools/tch-multinight.mjs --dir uploads/trio` prints the whole before/after in one command;
   `--selftest` (30/30) must stay green.
3. **Watch for over-correction.** A weighted ρ is strictly ≥ the mean, so it can push a *positive-variance* night
   into over-subtraction. The bound to respect is the geometry's own: the ρ that makes the solve non-negative is a
   *floor*, not a target — an aggregation that always returns ≈0.9 would "rescue" everything and mean nothing.
4. **Consider surfacing the fall-through.** When a consumer supplies `opts.rho` and the kernel silently falls
   through to the auto branch, the caller can only detect it by comparing `method` (`'correlated'` vs
   `'correlated-external'`). An explicit `externalRhoRejected: true` (additive, back-compat) would make the
   under-rescue legible instead of inferable. Cheap; decide during §1.

**Gate cost.** This CHANGES fusion output → `uploads/integrator_tch_golden.node-export.json` must be regenerated
and its GATE-B triple re-recorded (`_diag/tch-golden-gen.html`), the Integrator re-bundled, and
`Dex-Test-Suite.html?full` + `verify-provenance.html` re-run. Per §📦 this is a **MINOR** (the estimator's
recovered values move; no contract shape changes) and needs a changeset. Serialize against other bundle work.

### ⛔ §1-RESULT (2026-08-03) — the payload is REFUTED. There is no mean to dilute.

**§1's mechanism does not exist on this corpus, and the aggregation change is a provable no-op.**

`_tchRhoFromMotion` aggregates the *mean of the positive pairwise motion correlations*. §1 argued that
mean dilutes the quiet-order shape — "one tightly-coupled pair (H10↔OxyDex r≈0.9) against two loose ones
(≈0.4)". Instrumenting the aggregation and running all 24 committed trio nights:

```
24/24 nights:  MOTION have=[PpgDex,OxyDex]  missing=[ECGDex]  nPairs=1
```

**`nPairs` is 1 on every single night.** There are never three pairwise correlations, so there is nothing
to dilute: `mean`, `max`, a magnitude-weighted mean and a per-pair solve are all **the same number** on
all 24 nights. Any re-weighting of the aggregation moves exactly zero nights, and the §1 acceptance
criterion (the five failed nights rescuing) cannot be met by it *in principle*.

FU-III §6 read its strong rescue as lucky — *"H10 motion was unavailable, so ρ came from the single
coupled Verity↔OxyDex pair"*. That is not an accident. **It is every night.** The hypothesis was recorded
as "confirmed on real nights" (§1, from docs §11) on the strength of the *symptom* — small ρ on the failed
nights — without checking that the *mechanism* was present. It was not.

**The actual binding constraint: ECGDex exports no motion series.** Its `timeseries.epochs` carry
`tMin · hr · rmssd · sdnn · lfhf · position` and no `motionIndex`. This is **not** a missing sensor — the
H10 has an accelerometer, `ecgdex-dsp.js` reads it (`rec.deviceACC`) and already computes per-epoch gross
motion from jerk (`epochMotion`, `ecgdex-dsp.js:1844`, called into `_epochMot` at :2415). The third corner
exists in the DSP and is **dropped at the export boundary**. Until it is published there is one pair, ρ
rests entirely on PPG-wrist ↔ ring-finger, and the aggregation question is not yet askable.

**Routed, not attempted here:** publishing `motionIndex` on ECGDex's export epochs is additive but forces
an ECGDex re-bundle *and* regenerating the 24 committed trio ECGDex exports from raw ECG+ACC — a separate
deliberate pass. → `INTEGRATOR-TCH-FU-IV-FOLLOWUPS-2026-08-03-BRIEF.md`.

**What DID ship from §1, because it is real and unblocked — §1.4.** The kernel's silent fall-through is
now declared. When a consumer supplies `opts.rho` that is below the geometry's non-negativity **floor**,
`threeCorneredHat` falls into the auto min-ρ search — boundary-seeking by construction — and pins the
quiet corner at σ ≈ 0. The only way to detect that was to compare `method` against the ρ you passed.
`externalRhoRejected` + `externalRho` (additive, back-compat, `false`/`null` on every path that rejected
nothing) make it legible, and `tools/tch-multinight.mjs` now prints `⚠ρ-REJECTED`.

Running it corrects §1's own bookkeeping: the brief lists **five** failed nights as one population, but
they are **two different failures**, and only now can you see which is which —

| night | ρ offered | outcome |
|---|---|---|
| night 3 · night 6 · night 7 · night 9 | 0.04 · 0.37 · 0.13 · 0.49 | **ρ REJECTED** — below the floor, auto branch, corner pinned 0.01–0.07 |
| night 4 | 0.39 | ρ **applied** (`correlated-external`) and simply too small — corner 0.04 → 0.13 |

Four nights were never given the ρ they were offered. One was, and it did not help. Those need different
fixes, and the brief treated them as one.

**§1 is CLOSED as refuted**; §1.4 shipped; the real unblock is routed. §2 and §3 stand unchanged.

> ### ⚠️ §1-RESULT IS ITSELF CORRECTED (2026-08-03, same day) — the measurement held, the DIAGNOSIS did not
>
> The measurement above is reproducible and stands: `nPairs` **was** 1 on 24/24, and the aggregation
> change **was** a no-op on the corpus as committed. The stated cause was wrong.
>
> §1-RESULT concluded *"the third corner exists in the DSP and is dropped at the export boundary."*
> It is not. **`50545ad feat(ecgdex): the chest-ACC motion index reaches the bus, so the TCH rho has a
> third corner` had already landed**, and `ecgdex-dsp.js` publishes `timeseries.epochs[].motionIndex`
> today. What was actually stale was **`uploads/trio` itself** — 24 nights folded *before* that commit,
> so the committed exports carry no `motionIndex` and every reader of them sees two corners. The
> conclusion "the export drops it" was drawn from the corpus without checking the exporter, which is the
> same shape of error §1-RESULT was criticising one paragraph earlier.
>
> **Refolded 2026-08-03** (`trio-batch --src <capture dir>`; 25 nights, every one reporting
> `✓ ECGDex … motion`). `nPairs = 3` on **25/25**. The dilution question is therefore no longer
> unanswerable — it is answered, and **FU-IV §1's hypothesis is SUPPORTED**. A controlled A/B on the
> one refolded corpus, changing only the aggregation:
>
> | aggregation | ρ rejected | nights excluded | median σ E / P / O (ρ-on) |
> |---|---|---|---|
> | `mean` (shipped) | **12** / 25 | 3 | 0.79 / 2.71 / 1.09 |
> | magnitude-weighted | 8 | 2 | 0.87 / 2.54 / 1.14 |
> | max-coupled-pair | **5** | 2 | 1.01 / 2.54 / 1.23 |
>
> Monotone in aggressiveness, exactly as §1 predicted — and `max` still rejects 5 nights and excludes 2,
> so it is **not** the degenerate "always ≈0.9 rescues everything" that §1.3 warns against.
>
> **§5's invariant was then checked per-night, on all three variants: ρ lowered Σσ² on ZERO of 25
> nights.** So the invariant does not discriminate, and the choice rests on estimator properties.
>
> ### §1 SHIPPED — the magnitude-weighted aggregate `Σr²/Σr`
>
> **Not `max(r)`, which rescues more.** `max` is the maximum of three noisy correlation estimates, so
> it is biased **upward by selection** even when all three measure the same common mode — it would buy
> rescues with a systematic over-estimate. `Σr²/Σr` has neither problem, and the two properties that
> make it defensible are now gated directly rather than argued:
>
> - **inert when the pairs are equal** — it *is* the mean there, so ordinary nights do not move;
> - **bounded above by `max(r)`** — so it cannot become the degenerate always-≈0.9.
>
> Its most aggressive corner is stated rather than glossed: when one pair is perfectly coupled and the
> others show no positive common mode at all (`[1, 0, 0]` — the existing `#8` fixture), the weighted
> aggregate is 1.0 and clamps to 0.9 where the mean read 0.333. That is the documented cost of letting
> a dominant pair lead; `meanPairR` stays published beside `weightedPairR` so both readings remain
> visible, and `method` deliberately keeps its string because consumers branch on it.
>
> On the corpus the shipped change lands where the A/B said: **ρ-rejections 12 → 8, nights estimated
> 22 → 23.** `integrator_tch_golden` moved (ρ 0.356 → 0.381) and was regenerated + re-verified.

## §2 — carried golden polish from FU-III §2/§3 🟢 (LOW — optional, unchanged)
Both are **verbatim carries**, re-deferred at FU-III's DONE stamp, still LOW:
- **A real-signal golden variant** (FU-III §2) — a second golden produced by three *real* node `compute()` runs on
  co-recorded raw streams, pinning the node→Integrator seam end-to-end. Still blocked on a synthetic **raw-ECG**
  generator (`synth-gen.js` emits RR/PPG/O2Ring, not 130 Hz ECG µV). *Note: the 24 committed trio nights are
  node-**exports**, not raw streams, so they do not unblock this.*
- **A classic-solve (ρ-null) golden leg** (FU-III §3) — pins near-exact σ² magnitude recovery as a complement to
  the committed `correlated-external` golden, whose common-mode subtraction compresses magnitudes. Cheap, additive,
  low value (already unit-gated by `5e`/`5f`). Do only if a magnitude-pinned golden is wanted.

## §3 — N-cornered hat (3 → N sensors) 🟡 [STILL BLOCKED — carried verbatim from FU-III §4 / FU-I §4]
Unchanged and **not** executed: the estimator is fixed at THREE sensors (classic Gray–Allan closed form).
**Blocked on** a real **≥4-sensor co-recording** (a 2nd PPG site / a second Verity / a Muse S PPG channel) AND, for
the EEGDex corner, on **EEGDex shipping** (`EEGDEX-BUILD-BRIEF.md`). When unblocked: add a sibling
`nCorneredHat(seriesList, opts)` (least-squares over all pairwise AVARs → per-sensor σ² + inverse-var weights +
culprit + a covariance-ρ matrix; Ekström–Koppang / Premoli–Tavella), have `_tchHat` pick the estimator by sensor
count, keep the N=3 closed form byte-identical. Additive. **This is also where the ML-TCH / least-squares-AVAR
path lands** (docs §10): its advantages — non-negativity by construction, per-estimate uncertainties — only
materialize under **over-determination** (N≥4), which is exactly why the N=3 bake-off returned a clean negative.
*Recorded here so it survives FU-III's DONE stamp, exactly as it survived FU-I's.*

## §4 — two artifact nights, handed to the artifact gate 🟡 (small, cross-brief)
Docs §11 surfaced two nights whose recovered σ is not physiologically credible: **night 1** → σ[ECGDex] =
**8.64 bpm** (the H10 is the *criterion* device — an 8.6 bpm chest-strap σ is not a sensor property) and the
uncommitted **night 5** → σ[PpgDex] = **10.5 bpm**. Both most likely reflect an **alignment or beat-detection
failure on one corner**, not a noisy sensor. They are the intended prey of the cross-corner consensus gate in
`TRIO-ARTIFACT-GATE-AND-N15-POWER-2026-07-12-BRIEF.md` — **hand them over as two known positives** to test that
gate against. Do NOT hand-exclude them from the corpus here; a gate that cannot catch them is the actual finding.

## §5 — commit the remaining trio nights ✅ ALREADY DONE (by `TRIO-BATCH-O2RING-DAT`, PR #81)
Superseded before it was written. When this brief was drafted, seven trio night-dirs (nights 2, 5,
7, 8, 9, 10 and 11) existed only on the capture host, and committing them was going to be
an owner call. **PR #81 committed all seven**, taking the reproducible corpus **17 → 24 nights** — so §11's
distribution, and §1's acceptance set above, are stated on the full committed corpus. Nothing to do. *(Recorded
rather than deleted: the acceptance set in §1 grew from 3 nights to 5 precisely because of this, and night 5 —
one of §4's two artifact nights — is now a committed night.)*

---

## Ordering & dependency
**§1 is the only substantive item** and is unblocked *now* (the corpus, the harness, and the acceptance nights all
exist). §4 is a hand-off, not work. §5 is a 5-minute owner decision that makes §1's acceptance stronger. §2 is
optional polish; §3 stays blocked on hardware + EEGDex. Flip this brief to DONE once §1 lands (or is consciously
dropped) and §3 is either executed or — again — explicitly re-deferred.

## Scope guard
Integrator-local. Must NOT touch the shared `parseTimestamp` (Clock-Contract parser), the Ganglior event schema /
`fascia` alias, or re-ingest raw streams (`INTEGRATOR-BUILD-BRIEF.md` §0). §1 deliberately changes fusion output,
so it REQUIRES regenerating `uploads/integrator_tch_golden.node-export.json` + re-recording its GATE-B triple; the
N=3 *kernel* (`integrator-tch.js` `threeCorneredHat`) should stay byte-identical — the fix belongs in
`_tchRhoFromMotion` (`integrator-dsp.js`), i.e. in the ρ **estimate**, not the solver.
