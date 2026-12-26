<!--
  EXTERNAL-METHODS-SURVEY-FOLLOWUPS-2026-08-23-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-08-23 · **Created:** 2026-08-23 · **Follows:** `EXTERNAL-METHODS-SURVEY-2026-08-20-BRIEF.md` · **Relates:** `PAT-NO-VALID-ANCHOR-2026-08-02-BRIEF.md`, `KNOWN-CLOCK-ADVERSARIAL-CAPTURE-FOLLOWUPS-2026-08-14-BRIEF.md`

# What executing the external-methods survey turned up

> **No follow-up brief is spawned, and this line is that decision rather than an omission.** All four
> items were answered inside this brief and the two things execution turned up were absorbed in
> place: the "of 38" ambiguity is now a table in `PAT-NO-VALID-ANCHOR` §10, and §5's shortlist-key
> lesson corrected §2 where it was written. The one thread still open belongs to
> `PAT-NO-VALID-ANCHOR`'s own unchecked item — a PAT verdict that survives a non-beat-derived anchor
> — and moving it here would only give it a second home.

The survey is DONE and **adopted nothing** — three method items measured, three negatives. That is a
result, not a failure, but the measuring produced findings the survey had no place to put. They are
here.

---

## 1 · 🔴 The candidate THRESHOLD is the lever the survey was looking for, and it is ours

**Owner:** `PAT-NO-VALID-ANCHOR`. **Cost:** one threshold sweep, no new capture.

§3 measured chest-movement candidates against arm-corroborated anchors on 36 nights and found the
failing nights are not movement-poor — they are movement-*noisy*:

| chest candidate rate | n | median corroboration | alignment refusals |
|---|---|---|---|
| ≤ 200 / h | 24 | **0.110** | 1 |
| > 200 / h | 12 | **0.005** | 4 |

Refusing nights fire at a median **559/h**, one candidate every four seconds. That is not gross body
movement, so `findAnchors` is admitting something local to the chest strap — respiration, cardiac
impulse, strap shift — which the arm cannot see by construction. Every one of those candidates is a
correlation lottery ticket against a 121-bin window, which is the same failure mode
`acc-acc-control.mjs` already documented for the coarse search: enough candidates and chance supplies
a peak.

**Do:** sweep `findAnchors`' threshold upward and re-measure corroboration and refusals per night.
The hypothesis is explicit and falsifiable — **raising the threshold should raise the corroboration
rate and leave the anchor COUNT roughly intact on the aligning nights**, because it is discarding
candidates that never corroborated anyway. **Done when:** the corroboration-vs-threshold curve is
recorded for the 36 nights with both quantities at each step, and the refusal count at the chosen
threshold is stated against the current 5.

⚠️ **Pre-state the decision band before running it** — a sweep that picks the threshold maximising
alignments is fitting the threshold to this corpus. The band should be set from what the detector is
*supposed* to catch (gross postural change, order tens per hour), not from the outcome.

### MEASURED 2026-08-23 — the band was NOT met. σ4 stays. This is not a lever.

> **Note, 2026-12-26: the corroboration figures in this section hold the old ratio.** They divide anchors by chest
> peaks. An accepted anchor closes the next 3 s, so a shared movement counted one time, but a movement
> that is not shared counted one time for each peak. An exact copy with more than one peak in each
> movement thus gave less than 1. `tools/acc-shared-movement.mjs` now divides confirmed movements by
> measured movements. This sweep was not run again, so there is no new figure here. Section 6 has the one
> run with the new share. The band of 0.20 was
> stated on the old ratio and does not apply to the new share.

`tools/acc-shared-movement.mjs --sigmas 3,4,5,6,8,10,12`, 37 of 39 nights (the corpus gained a night
mid-run; 2026-08-23 has no parseable H10 ACC yet). One parse per night, envelopes reused across every
step, so each night's seven rows differ **only** in `anchorSigma`.

| σ | median cand/h | median anchors | median corroboration | refusals | pooled cand | pooled anchors |
|---|---|---|---|---|---|---|
| 3 | 135.9 | 14 | 0.035 | **4** | 58308 | 666 |
| **4 (default)** | 67.1 | **10** | 0.064 | **4** | 20863 | 533 |
| 5 | 44.5 | 8 | 0.084 | 5 | 7512 | 414 |
| 6 | 25.3 | 7 | 0.101 | 5 | 3414 | 345 |
| 8 | 11.5 | 4 | 0.124 | 8 | 1818 | 251 |
| 10 | 8.9 | 3 | 0.138 | 10 | 1341 | 205 |
| 12 | 6.8 | 3 | 0.154 | 12 | 1041 | 169 |

*(Re-measured under §2's corrected fragment selection. The first run of this table used the
size-ranked shortlist and is superseded: every refusal count was one higher, and the σ3/σ4 candidate
rates were inflated — 420.8 and 103.2 per hour against 135.9 and 67.1 — because a wrong-span fragment
contributes candidates over a span the other device never covered. **Nothing else moved and no
conclusion changed**: corroboration is identical to three decimals at σ4, still never reaches 0.20,
refusals still rise monotonically, still zero conversions and zero non-monotone anchor counts.)*

**Against the band as written:** TARGET (≤ 60 cand/h) is essentially met at σ4 itself (67.1) and
fully from σ5. **CONFIRMS (corroboration ≥ 0.20) is never met** — the maximum is 0.154 at σ12. GUARD
(refusals ≤ 5, and the floor is now 4) holds only at σ3–σ5. **The TARGET and the CONFIRMS clause are
unreachable together on this corpus**, and that is the result: there is no threshold that buys the
corroboration rate without buying refusals with it.

**σ4 is already the answer.** It is the largest σ at the refusal minimum of 4, and σ3 buys nothing for
twice the candidates. Going up: **zero** nights convert refusal → alignment at any σ above 4, while **8
nights that align at σ4 are LOST** (2026-07-16 goes 16 anchors → 1 at σ8; 07-19 goes 18 → 1 at σ10).

⚠️ **THE HYPOTHESIS ABOVE WAS HALF WRONG, AND THE WRONG HALF WAS THE OPERATIONAL ONE.** Its mechanism
holds: pooled candidates fall **20×** (20863 → 1041) while pooled anchors fall only **3.2×**
(533 → 169), so the efficiency ratio climbs 0.026 → 0.162 and the threshold genuinely does discard
uncorroborated candidates preferentially. But the conclusion drawn from it — that this could reduce
refusals — is impossible **by construction**, and the draft should have said so before any sweep ran:
anchors are a SUBSET of candidates, a refusal is `anchors < minAnchors`, so raising a threshold can
only hold the anchor count or lower it. Measured across all 37 nights, the anchor count is
non-increasing in σ with **zero exceptions** — the gap-rule unblocking that could in principle have
made it non-monotone never occurs.

So the sweep answers a **different and smaller** question than §1 posed: whether an anchor found among
1459 candidates is a chance correlation hit. It is largely not — the surviving anchors are the same
ones. That is reassuring about anchor QUALITY and says nothing about anchor QUANTITY, which is what
alignment is short of.

**And this is §3's floor again, one layer down.** The refusing nights hold ~1 corroborated movement
whatever the threshold: 2026-08-18 keeps exactly 1 anchor from σ3 through σ12 while its candidates
fall 1459 → 8. There is no detector setting that manufactures a second shared movement, because the
arm never saw one. **The candidate threshold is not the lever. Do not tune it.**

*(Fourth consecutive negative on this alignment surface, after §1's fiducial, §2's Nearest Advocate
and §3's Brønd. The pattern in §3 of this brief now has a fourth instance, and this one is the
cleanest: the quantity to check first was not empirical at all — it was that anchors ⊆ candidates.)*

## 2 · 🟡 The two PAT tools disagree about which ACC a night has

**Cost:** a reconciliation run; possibly a shared helper.

`pat-matchrate-strict.mjs` picks ACC fragments by **time proximity** to the chosen ECG/PPG pair
(`nearInTime`); `acc-shared-movement.mjs` picks the **pair maximising mutual overlap**. On the same
corpus they disagree: §1's run recorded 5 alignment refusals, §3's also 5 — but the two tools skipped
different nights for different reasons, so the sets are not the same 5.

Neither rule is obviously wrong. Time-proximity is right when the beat pipeline has already fixed the
span; overlap-maximising is right when nothing else has. But **a night's alignability should not be a
property of which tool asked**, and today it is.

⚠️ This is the surface that already produced one defect during execution: selecting each device's
LARGEST fragment independently reported *"the two ACC recordings do not overlap"* on 13 of 38 nights,
and `pat-matchrate-strict.mjs` carries a verbatim warning against exactly that
(*"Prefilter ACC candidates by TIME, not size"*) which was read during the work and did not prevent
it. A third selection rule is a third chance to get it wrong.

**Do:** run both rules over all 38 nights, tabulate where they differ and why. **Done when:** either
one rule is adopted by both tools with the difference table as the evidence, or the divergence is
recorded as intentional with the condition that selects each.

### MEASURED 2026-08-23 — the shortlist is the defect, and it was never needed

`tools/acc-select-compare.mjs`, 37 of 39 nights. It bounds **every** ACC fragment from its first and
last LINE — no parsing — computes the true best-overlapping pair over the complete set, and asks what
each rule's top-3 would have kept.

**The economy that justified the shortlist does not exist.** Bounding every fragment on all 39 nights
takes **0.77 s**; parsing them takes ~20 minutes. The two numbers a shortlist needs are the two ends
of the file. Both PAT tools were guessing which fragments to parse when they could simply have looked.

**The rules agree on 36 of 37 nights.** The exception is **2026-07-30**, where the size-ranked top-3
picks a **0.08 h** overlap against a true **0.39 h**. Feeding the true pair to
`acc-shared-movement.mjs` flips that night **REFUSES (60 candidates, 0 anchors) → ALIGNS (18, 2)**:
the shortlist was manufacturing a refusal. Nights here run to **162** Verity fragments — a top-3 over
162 is a lottery that mostly wins.

⚠️ **§2 as drafted mis-attributed the divergence, and the measurement says so.** The two tools do NOT
mainly disagree because of the shortlist — they agree on 36/37. They disagree because
`pat-matchrate-strict` intersects with the **beat pipeline's span** while `acc-shared-movement` takes
the best ACC↔ACC overlap. **That difference is INTENTIONAL and stays**: one is selecting ACC that
covers the beats being aligned, the other is selecting the best shared-movement evidence, and those
are different questions with different right answers. What is *not* intentional, and is now gone from
`acc-shared-movement`, is the arbitrary top-3 in front of both.

**Resolution — one bounding mechanism, two target criteria.** `acc-shared-movement.mjs` now
enumerates every fragment and parses only the winning pair. `pat-matchrate-strict.mjs` keeps both its
time-targeting and its shortlist, because §5 measured that shortlist and **it loses nothing**.

⚠️ **AMENDED by §5, and the amendment matters more than the fix did.** The sentence this paragraph
originally carried — that the arbitrary top-3 in front of *both* tools was the defect — is **wrong**.
Measured against each shortlist's own criterion, `pat-matchrate-strict`'s ECG/PPG top-4-by-size keeps
the true pair 37/37 and its ACC top-3-by-time-proximity keeps the best beat-span overlap 37/37. The
discriminator is not whether a shortlist exists but **what it is keyed on**: time overlap against a
target span is the quantity being optimised, so shortlisting on it is sound; file size is a *proxy*
for it, and proxies decouple — ACC fragments are short and numerous, so the largest is routinely not
the best-overlapping, which is exactly how 2026-07-30 was lost. Enumerating everything is still
preferable at 0.77 s because it removes the question, but "shortlists are the bug" was a
generalisation from one instance.

**Re-running §3 under the corrected selection changed the answer in no material way**, which is worth
recording as plainly as the bug: 37 nights measured, refusals 5 → **4** (the 07-30 conversion),
corroboration median **0.064 → 0.064**, candidates 247 → 248, anchors 10.5 → 10.0. The relationship
that carries §3's conclusion got *stronger* — Spearman(candidates, corroboration) **−0.663 → −0.768**
— and the rate split sharpened: ≤ 200/h corroborates at **0.111** with 1 refusal in 25 nights,
> 200/h at **0.005** with 3 in 12. Refusing nights still carry more chest movement than aligning ones
(median 322 vs 246). **§3's verdict is unchanged.**

## 3 · 🟢 Three method swaps, three negatives, one shape — record it before the next survey

Not a task. A pattern that cost three measurements to establish and should cost the next survey none:

- **§1** — swap the PAT fiducial (Ajtay 2023). Median paired Δ **−0.0000**; the same 15 of 30 nights
  beat their null under both. The offset between fiducials is a near-constant 89.5 ms, and the
  estimator's leave-one-block-out centre absorbs a constant *by design*.
- **§2** — swap the aperiodic aligner (Schranz 2024). Nearest Advocate replaces a visibly broken
  estimator with a quietly broken one; the marker is not in the data.
- **§3** — swap the dual-ACC alignment method (Brønd 2021). ~94 % of chest movements have no arm
  counterpart. The method would consume an input that is not there.

**Each negative was predictable from a property of OUR data that we could have measured first**, and
in each case measuring it was cheaper than implementing the method. The order that would have saved
the work: *what does this method consume, do we have it, and is our estimator even able to respond to
what it would change?* — before *is the method better?*

That question is also what separates §1 from the others and is the subtlest of the three: our data
was fine, the *estimator* was structurally incapable of responding. A method comparison run through
an estimator that cannot express the difference returns a null for a reason that has nothing to do
with the method.

**Do:** nothing here. Cite this section from the next survey's framing.

## 4 · 🟡 §1's real finding was not about fiducials

PAT recovery on this corpus is gated **upstream of the estimator**: of 38 nights, 8 never reach the
comparison (5 fail clock alignment, 2 have no parseable pair, 1 has zero overlap), and of the 30 that
do, **only 15 beat their own circular-shift null — under every fiducial tested.**

So "PAT recovers on 6 of 38 nights" and "PAT recovers on 15 of 30" are both true and measure
different things, and neither is a fiducial fact. `PAT-NO-VALID-ANCHOR` owns this; recorded here so
the number is not re-derived a third time.

**Do:** state in `PAT-NO-VALID-ANCHOR` which denominator its headline uses. **Done when:** the
recovery figure there carries its denominator and its acceptance rule.

---

## 5 · Done when

- [x] §1 — **DONE 2026-08-23. The band was pre-stated in source before the run, and NOT met. σ4
      stays; the candidate threshold is not a lever.** Seven σ values over 37 nights. TARGET
      (≤ 60 cand/h) is essentially met at σ4 itself, CONFIRMS (corroboration ≥ 0.20) is never met at all (max 0.154),
      and GUARD (refusals ≤ 5) holds only at σ3–σ4 — the target and the guard are mutually
      unsatisfiable here. Zero refusal→alignment conversions above σ4; 8 nights that align at σ4 are
      lost above it. The hypothesis' mechanism held (pooled candidates fall 20× against anchors 3.2×)
      but its operational claim was impossible by construction, since anchors ⊆ candidates makes the
      anchor count non-increasing in σ — measured with zero exceptions across 37 nights. Table
      re-measured 2026-08-23 under §2's corrected fragment selection; no conclusion changed.
- [x] §2 — **DONE 2026-08-23. Both, as it turns out.** The rules agree on 36 of 37 nights, so the
      real divergence is not the shortlist but the target: `pat-matchrate-strict` selects ACC
      covering the BEAT SPAN, `acc-shared-movement` the best ACC↔ACC overlap. That difference is
      intentional and is recorded with its condition. The shortlist in front of both is not, and is
      removed from `acc-shared-movement`: bounding every fragment across 39 nights costs **0.77 s**
      against ~20 min to parse them, and the size-ranked top-3 was manufacturing a refusal on
      2026-07-30 (0.08 h chosen against a true 0.39 h; the night flips to ALIGNS once corrected).
      Re-running §3 under the corrected selection left every headline unchanged and strengthened the
      key relationship (ρ −0.663 → −0.768).

- [x] §5 — **DONE 2026-08-23, and it is a NO-OP. `pat-matchrate-strict.mjs`'s shortlists lose
      nothing, so §1's published numbers stand and no re-run is owed.** Measured with the same cheap
      bounds, against each shortlist's OWN criterion: the ECG/PPG top-4-by-size keeps the true best
      pair on **37 of 37** nights (including nights of 323 and 344 PPG fragments), and the ACC
      top-3-by-time-proximity keeps the best beat-span overlap on **37 of 37**, per device.

      **The correction this forces is worth more than the change would have been.** §2 recorded "the
      arbitrary top-3 in front of both" as the defect. It is not. A shortlist keyed on the quantity
      being optimised — time overlap against a target span — is sound; one keyed on a PROXY for it —
      file size — is not, and that is the only one that lost a night. `nearInTime` was already
      right. Enumerating everything remains preferable because at 0.77 s it removes the question
      rather than answering it, but the defect was **the key, not the shortlist**.
- [x] §3 — recorded 2026-08-23. Nothing to execute.
- [x] §4 — **DONE 2026-08-23, and the ambiguity was worse than flagged.** `PAT-NO-VALID-ANCHOR` §10
      now carries a table giving each figure its denominator, its acceptance rule and its corpus.
      **The two "of 38" figures are a coincidence and the night sets barely intersect**: that brief's
      38 is 25 phone + 13 box nights, while the fiducial run's 38 is one capture-host tree starting
      2026-07-16 — and all six of its passing nights (06-15 … 07-09) predate that start and are
      phone nights. Recorded there too that **15/30 must not be read as "PAT recovers on half the box
      nights"**: beating a circular-shift null says a relationship exists, not that the level is
      locked, plausible or stable, and under that brief's own criterion the box tree still scores
      0 of 13.

---

## 6 · The decision rule for one new run on movements — written 2026-12-26, before the run

**Question.** Does the arm confirm chest movements more often than chance, and does it confirm most of
them? The answer to §3 of the survey brief stands on the old ratio, so this run tests it again.

**Run.** `tools/acc-shared-movement.mjs` with its defaults (sigma 4, 28 moves of the arm), one time. No
sweep. The input folder is `/srv/data/tepna-corpus/smoketest-captures`, and the run takes its night
folders before 2026-11-15. It leaves out a file whose name has a date of 2026-11-15 or later, and it
prints the count of such files and of the selected nights. The tool is the file at commit `6c0566c1e0`,
SHA-256 `75956a692d62c25982b3cae2e6d23b1b4f4bd8a6c88ff2b3313c1f6495f9f5d1`. The run
refuses each other version.

**One night.**

| State | Condition |
|---|---|
| not usable | no pair of recordings, no false share, a median false share of 1, or fewer than 20 measured movements |
| above chance | the share is larger than each false share of that night |
| at chance | each other usable night |

With no shared movement, the true share is the largest of 29 values in about 1 night of 29. Moves near
each other are not fully independent, so 1/29 is an approximation.

**The corrected share.** The raw share also holds the agreement by chance. The corrected share of a night
is `(share − median false share) / (1 − median false share)`. It is 0 at chance and 1 when the arm confirms
each movement.

**All nights.** `n` = usable nights. `k` = nights above chance.

| Result | Condition | What it means for §3 |
|---|---|---|
| UNDERPOWERED | `n` is less than 10 | no answer; the old answer stays with its note |
| MOST SHARED | `k` is half of `n` or more, and the median corrected share is 0.5 or more | the §3 answer is withdrawn, and the method question is open again |
| SOME SHARED | not MOST SHARED, and `P(X >= k)` is 0.01 or less for `X ~ Binomial(n, 1/29)` | the arm confirms real movements, but not most of them on most nights; the §3 answer stays |
| NOT ABOVE CHANCE | each other case | the run finds no shared movement; this does not prove that there is none |

The limit of 0.5 is a choice: a method that aligns on movements needs most of them on the two devices.
It is not fitted to a result, because no night was run with the new share. The rule does not change
after the run. The report gives the result name, `n`, `k` and the count of each night state.

### Result of the one run — 2026-12-26

**`SOME SHARED`.** The §3 answer stays: the arm confirms real movements, but not most of them on most nights.

| Night state | Nights |
|---|---|
| above chance (`k`) | 76 |
| at chance | 7 |
| usable (`n`) | 83 |
| not usable | 39 |
| all nights before 2026-11-15 | 122 |

Not usable: 11 nights have no pair of bounded ACC recordings, 13 have no false share, and 15 have fewer
than 20 measured movements. No night stopped with an error. No file was left out for a late date.

`k` is more than half of `n`. The result is not MOST SHARED only because the median corrected share is less
than 0.5.

**Limits.**

- It is one run on one subject, and nobody repeated it.
- The rule was in this brief before the run.
- The result covers the 83 usable nights and says nothing about the other 39.
- The values of single nights are not in this repository.

The 76 nights above chance are exactly the usable nights that the tool aligns, and the 7 nights at chance are
the usable nights that it refuses. Both answers come from the same movements, so this is no second proof.
