<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** PROPOSED (deferred 2026-11-29 — The last section waits on the owner's ruling on sdb1 and the partial mirror. Crane triaged this for board #10106.) · **2026-12-23 (Plover), re-read against main:** #2675 merged on 2026-09-19 (`17c1b9eff`), so the vocabulary with `in-wear-rail` is on main, in `capture-host/writers.py`. The sentence below that calls it open is out of date. The one open box is still section 4. · Previous header: IN-PROGRESS (re-verified 2026-09-25, Kestrel triage, docs only: still the single §4 box, and still no owner ruling on sdb1 anywhere — searched the fleet's recorded owner decisions and this brief's history; a brief whose sole remainder is an owner decision with no fleet next step should be read as PARKED, not as live work; NO CHANGE. Previously re-verified 2026-09-21: the only open box is §4, an OWNER ruling on sdb1 — no ruling found, and the volume was seen mounting and unmounting on its own within eight hours overnight, which is the §4 finding continuing. Previously: parked 2026-09-05 — drain stamp, Magpie. §1 and §2 are EXECUTED (boxes ticked with their receipts); §3 is discharged by its own text — it is a design constraint for a *future* reopening, and with §1's H_axis failing confirmation that constraint is now the live one, so the box is ticked and the section is the record; **§4 — PUT TO THE OWNER 2026-09-06, who expressed NO PREFERENCE, so it is decided at session level and the actionable half is CLOSED.** Ruling: the incomplete `Ecg-nightly-archive` mirror is **KEPT, not deleted**, and its coverage is now stated where sessions actually look — `docs/CORPUS-LOCATIONS.md` carries a box recording the I/O failure, the 15-of-31 June 10–27 coverage, that it flattered two candidates here, and that the 2026-08-17 byte-identical verdict for the *CPAP* subtree predates the failure and is not evidence about the volume today (two subtrees, one volume — deliberately not merged). Deleting on a no-preference answer is the only irreversible option, and if the disk is unrecoverable those 15 nights may be the only copy; the hazard was misreading, and a coverage statement removes it. **Still owner/hardware, and not blocking this brief:** whether the disk is trustworthy and whether the partial mirror eventually goes. No session remounts it meanwhile. Next step: none schedulable by a session — the owner rules on sdb1, and this brief flips to DONE in the PR that records the ruling. Not PROPOSED: two of four items are executed work) ⚠️ **DRAIN R2 2026-09-19 — 13 landings, surface 2 files** (`ppgdex-dsp.js`, `tools/pat-per-led.mjs`), the files this brief names. ⚠️ **A 2-file surface is thin and the count is stated so a reader can weigh it.** 🔴 **CHECKED FOR A SPECIFIC HAZARD AND DID NOT FIND IT.** A finger-off capture was read as distinguishing two named span kinds — `absence` (value 100) and `in-wear-rail` (0/199) — so any claim here treating a PPG zero as a gap would be refutable. 🔴 **CORRECTION, SAME DAY: THOSE TWO NAMES WERE FALSIFIED WITHIN HOURS AND THIS STAMP CITED THEM AS LIVE.** The evening's pre-registered capture on a WORN finger refuted both in one consistent way (`capture-host/writers.py`, owner ruling D5, #2685): worn + disturbed AC — occlusion, strong light, handling — gives **flat 100 for up to 672 samples**, so 100 does not mean no-finger; and **0/199 never held as a steady rail under any stimulus**, arriving TOGETHER as short full-scale excursions in the same episodes. The sidecar now **emits the measurement and names nothing**. Not renamed — **refuted**. ⚠️ What SURVIVES is the conclusion (this brief makes no zero-is-a-gap claim, checked against its text rather than against the vocabulary); what does NOT survive is the framing, so any future check here reads `writers.py`, not this sentence. **This brief makes no such claim**: its `zero` references are §∅ denominator language and anchor-set arithmetic, not device value semantics. ⚠️ That vocabulary is **NOT on `main`** — pending in **#2675, re-checked 2026-09-19 and still OPEN**; `in-wear-rail` returns nothing from `origin/main`. Recorded as **WATCHED, not cleared**: a hazard cleared against an unmerged measurement is a verification against something that does not exist yet. 🔴 **That caution is why this correction is small** — #2675 was described as landed and was checked twice, both times OPEN; had the hazard been CLEARED, this brief would now assert a cleared hazard on a vocabulary that lasted one afternoon, **and a cleared hazard is not re-checked**. **A claim's half-life is a property of its SUBJECT, not of the writer's care**: a stamp about an actively-moving internal decision goes stale faster than a claim about an external project's release — the opposite of the instinct, and why the date is load-bearing. **Landings recorded, NOT assessed.** · ⚠️ **API-LANE TRIAGE 2026-11-04 — RE-VERIFIED BY MAGPIE, NOT TAKEN ON ITS WORD.** The managed-agent lane read this brief at `4ca6b91cc` and reported four acceptance items: two met, one open, one blocked. Both met checks reproduce here, over two tool selftests and one heading grep. The lane called the export-or-delete item open where the brief's own box reads ticked, and it was right about the substance: that tick asserts an identity with the node's channel scorer, the scorer moved, and the column then printed one number where the node scored another. Its patch restores the identity, proven red on `8162fb3dc` and green with it, so the item's note now records what expired. **The open and blocked verdicts stay the lane's self-report, unverified here.** · **Created:** 2026-09-01 · **Residue:** 2026-09-02-oracle-split-duplicated, 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock

# PPG-FOOT-PLACEMENT follow-ups — what the closure surfaced

> **Night labels are ordinals, not dates (de-dated 2026-12-01).** Nights 1 to 3 are the nights this
> brief names, in capture order. The ordinals are local to this brief. A night here is one of the owner's
> own sleep recordings, and the owner ruled on 2026-09-24 that per-night values stay off the public repo.
> Run dates and brief filenames keep their dates. A capture folder named for a night reads <…>.

Spawned on executing the parent's last two boxes (CFD re-score REJECTED #2037; residual spread
CLOSED under §5 rule 3). Four residues, none blocking the parent's DONE.

## 1 · The slow-wander observation wants its own pre-registration

The strongest thing the residual campaign found was not a candidate passing — it was every
per-beat mechanism failing while the inter-LED difference showed strong POSITIVE lag-1
autocorrelation (to +0.78 on the widest night; never once ≤ −0.3 across 31 phone + 45 box nights).
The dispersion is **coherent over many beats**: a slow differential drift between co-located LEDs,
not per-beat noise. Candidate mechanisms worth pre-stating BEFORE anyone measures again: a
respiratory or vasomotor waveform-shape modulation that moves the tangent intersection differently
per LED (different tissue depths), or slow relative baseline drift interacting with `refineFeet`.
Signature sketch: coherence spectrum of the pairwise difference series should concentrate below
~0.1 Hz, and the wander amplitude should predict per-night IQR. **Do not measure first and
threshold after** — that is what §5's rule 3 just spent a campaign earning the right to say.

### §1 FROZEN PRE-REGISTRATION — H_axis (committed 2026-09-01, reviewed by Osprey pre-run; no P1/P2 number existed at commit time)

**Evidence base (two instruments, priors only):** (A) the oracle halves diagnostic (#2044): on the
four box signal nights the out-of-sample lag mode moves between scored halves 405→325 · 315→195 ·
215→315 · 355→505 (Δ = −80/−120/+100/+150 ms). (B) the residual sweep (#2040): inter-LED wander —
clock- and physiology-free by construction — is bounded on those same nights at worst-pair SD
3.48/1.94/6.51/1.08 ms, i.e. ≥12× below A's shifts, so the DIFFERENTIAL detector term is
pre-excluded at A's scale whichever way this lands. B cannot bound COMMON-MODE detector wander —
a stated limit, not an assumption.

**The code fact under test:** the oracle's trains ride different axis disciplines — PPG feet take
the full piecewise `hostAxis` correction (`ppgdex-dsp.js` per-sample `relSec`); ECG R-times take a
single-rate `fs` correction only (linear; steps deliberately reported-not-corrected). The H10↔host
divergence is documented NON-linear, order ~100 ms/night of linear-fit residual.

**H_axis: A's halves shift IS the ECG train's piecewise-minus-linear axis residual.**

- **P1 (anchors only, no oracle):** per signal night, build ECG-file anchors at TOOL level
  ({devMs from the sensor counter column, hostMs}, 1-in-500 rows — `rec.hostAxis` exposes
  diagnostics only, so tool-level is the only path), run `DexClock.hostAxis`, and compute
  Δaxis = mean(piecewise−linear residual over the 2nd scored half) − mean(over the 1st), on the
  oracle's own overlap split. Prediction: **|Δmode − Δaxis| ≤ 30 ms, sign included, on ≥3 of 4
  nights.** Δmode sign convention: mode(2nd scored half) − mode(1st) — matching #2044's published
  A→B order. Δaxis is compared directly, never re-rounded to 10 ms bins.
- **P2 (interventional):** re-run the oracle with the ECG train piecewise-disciplined the way the
  PPG already is — device times read from the sensor counter column and REPLACED (never stacked on
  the fs-corrected reconstruction, which would double-count the linear component), then
  `correctionAt` applied. Consume the correction **only when `hostAxis` returns `ok:true` AND
  `independent:true`**; a refusal or dependent axis annotates the night and removes it from the P2
  denominator — never a silent zero. Report `maxStepMs` per night beside the result (a mid-file
  step smears across one anchor gap under piecewise and could itself move a half-mode — to be
  discovered in the report, not post-hoc). Assert train sortedness after the transform.
  Prediction: **halves shift collapses to ≤30 ms on ≥3 of 4** scoreable signal nights, and — a
  prediction in its own right, not a side condition — the whole-night mode stays within ±20 ms of
  the frozen 405/315/215/355 (a 30 ms whole-night shift is a reportable deviation, not absorbed).
- **Collapse floor (stated before running):** even under perfect H_axis, P2 does not collapse to
  zero — the two piecewise corrections come from two files' anchor sets, both targeting the host,
  and cancel only up to anchor jitter (width-21 median leaves ~57 ms worst under ±100 ms planted
  jitter; box delivery jitter reaches 470 ms). The ≤30 ms criterion therefore carries the
  assumption that the two corrections agree to ~30 ms on box nights; a ~40 ms residual is a
  REPORTED DEVIATION, not a refutation.
- **Refutation:** shifts ≥80 ms persist on ≥2 nights under P2 ⇒ H_axis false; the remaining wander
  is PAT physiology and/or common-mode detector wander — and that branch is **DECLARED PARKED**:
  no instrument in this suite observes either independently (no BP/vascular reference; B is blind
  to common mode). The O2Ring second-site lever is noted for a future pre-registration only.
- **Power:** effect 80–150 ms vs 10 ms mode bins and ±30 ms tolerance; n=4 nights × two signed
  predictions; no correlation-style statistic at n=4.

Review record: Osprey (oracle-side data owner) approved 2026-09-01 with conditions (a)–(e) + sign
pin + direct-comparison pin + the whole-night-stability strengthener — all folded above verbatim;
thresholds unchanged from the pre-review draft.

### §1 RESULTS — measured 2026-09-01, same day, after the freeze; read strictly by the frozen rules

**Instrument note first (a reported deviation):** the P1 tool's first commit computed
mean_A − mean_B — the NEGATION of the frozen text's order — caught by checking the run against the
frozen wording, fixed, re-run; the selftest now pins the compliant sign with the derivation
(R_linear = R_true − c ⇒ measured lag = true + c). One threshold moved: none.

**P1 (anchors-only), against #2044's frozen Δmode = −80 / −120 / +100 / +150:**
Δmode_pred = **−84.2 / −4.6 / +0.1 / −2.6 ms** (tMsCorrected true and independent on all four;
maxStep 23 / 15 / 53 / **8654** ms). Night 1 matches at **4.2 ms with the right sign**; the other
three miss by 100–153 ms. **1 of 4 — P1 fails the ≥3/4 bar.**

**P2 (interventional, `--ecg-axis piecewise`):** denominator = 3 — **2026-08-18 is an ANNOTATED
exclusion**: its piecewise train breaks sortedness at beat 6015, the 8.6 s mid-file step (the
H10-2019-origin sync class) doing exactly what frozen condition (c) said a step would do. (The
first run swallowed that night SILENTLY through the oracle's catch — the tool now prints the
exclusion under `--ecg-axis piecewise`; the silent version existed for one run and is reported
here, not absorbed. **The GENERAL form is filed as a candidate with the oracle's owner** (Osprey,
by request): the catch-and-continue exists so a bad night cannot kill a corpus run, but it also
eats diagnostic-grade refusals silently on every path — surfacing all caught-exception nights as
`⊘ <reason>` is their unit, deliberately not built here.)

| night | halves Δ, linear | halves Δ, piecewise | whole-night mode |
|---|---|---|---|
| night 1 | 405→325 (−80) | 445→495 (**+50**) | 405→445 (**+40 — deviation, > ±20**) |
| night 2 | 315→195 (−120) | 315→195 (**−120**) | 315→315 (✓) |
| night 3 | 215→315 (+100) | 275→335 (**+60**) | 215→275 (**+60 — deviation**) |

Collapse ≤30 ms: **0 of 3 — P2 fails.** Strict refutation (≥80 ms persists on ≥2): only night 2 —
**also unmet.** And the intervention DEGRADED the oracle where it acted: night 1 narrowSD
15.3→49.7 (SIGNAL RECOVERED → PARTIAL), night 3 18.0→24.2 (also loses RECOVERED).

**Verdict, by the frozen rules: H_axis FAILS CONFIRMATION on both predictions, and is not
strictly refuted either.** What the measurements DO establish:

1. **Night 1's shift is axis-borne** (P1: 4.2 ms match on the one night with a large residual,
   c spanning −204 ms) — but even there the piecewise intervention did not yield a cleaner night.
   **Attribution ≠ correctability** (Osprey's phrasing, kept for the future reader): the
   host-anchor record's own ≥50 ms structure means the piecewise correction carries anchor noise
   INTO the train even where the axis story is true — knowing the cause does not hand you the fix.
2. **The collapse-floor assumption is FALSE on this corpus**: the two piecewise corrections do not
   agree to ~30 ms — applying the ECG-side one injected ≥50 ms of structure and degraded two
   nights. The host-anchor record itself carries the wander at this scale, so "just
   host-discipline everything" is measured dead as a next step, before anyone builds it.
3. **Night 2's −120 and night 3's +100 are real, non-axis wander** (P1 residuals ≈ 0; P2 barely moves
   them). Per the freeze, their further decomposition — PAT physiology vs common-mode detector vs
   host-anchor structure — is the **PARKED branch, now reached and stamped**: no instrument in
   this suite observes any of the three independently.

The slow-wander seed is therefore MEASURED, not reopened-by-default: one night axis-explained,
two nights real wander parked at the pre-declared boundary, one night unmeasurable under the
intervention (annotated). Any future attempt starts from a new pre-registration with an
instrument that can see one of the three parked terms independently (the O2Ring second-site
lever remains the candidate).


### 1b · Night 1's worse narrowSD on the counter axis is the WINDOW, not the axis (measured 2026-11-22)

Row `2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock` left one measurable item: what
night 1's worse narrowSD is. That night failed the pre-stated bar for flipping the default ECG axis,
at 15.1 ms on `linear` against 20.7 ms on `counter`, while 5 of 6 nights passed. PR #4783 flipped
the default to `counter` anyway, and the owner accepted it, so the exception stood with no reason
beside it.

**Reproduced on one night.** `tools/pat-window-oracle.mjs --half-width 100 --fiducial foot` over
`smoketest-captures/<…>` (142 MB, 172 raw streams, 1 night offered and 1 scored):

| axis | mode | narrowN | narrowSD | fullN | fullSD | nullSD | band |
|---|---|---|---|---|---|---|---|
| `linear` | 395 | 1438 | **14.68** | 2823 | 35.88 | 59.67 | SIGNAL RECOVERED |
| `counter` | 435 | 1585 | **21.10** | 2909 | 35.74 | 57.19 | PARTIAL |
| `piecewise` | 485 | 2888 | **40.50** | 2910 | 42.27 | 54.34 | PARTIAL |

The row's two figures reproduce to 0.4 ms, so the measurement holds.

**The counter axis is not less precise on this night. It admits more beats.** `narrowSD` is the
spread of the real lags the mode window accepts, so the window selects the population the spread
describes. At ±100 ms the counter axis accepts 1585 pairs against 1438, which is 10.2 % more, and
the extras sit in the window's outer ring. The axis-independent full-search spread holds at
35.88 ms against 35.74 ms, a difference of 0.14 ms.

**A half-width sweep separates the two readings.** Same night, same fiducial, both axes:

| half-width | `linear` narrowN / SD | `counter` narrowN / SD | axis gap |
|---|---|---|---|
| ±40 ms | 7 / 1.03 ms | 153 / 4.54 ms | 3.51 ms |
| ±60 ms | 232 / 6.20 ms | 474 / 9.08 ms | 2.88 ms |
| ±100 ms | 1438 / 14.68 ms | 1585 / 21.10 ms | 6.42 ms |
| ±150 ms | 2378 / 28.02 ms | 2618 / 29.28 ms | 1.26 ms |

`narrowSD` rises 27-fold with the window on the linear axis and 6-fold on the counter axis, while
`fullSD` never moves. So `narrowSD` measures the window first and the axis second. At ±40 ms the
linear axis rests its 1.03 ms on **7 of 2823 pairs**, and at ±150 ms, where both axes accept most
of the night, the two agree to 1.26 ms.

🔴 **A fixed-window `narrowSD` is therefore not comparable ACROSS axes, and the bar that rejected
the flip compared exactly that.** The quantity rewards whichever axis accepts FEWER pairs, because
a tighter population carries a tighter spread. The tool already prints `band label is w-dependent`
beside every row; the pre-stated bar read the w-dependent number as an axis property.

**What this does NOT establish.** The margin over the circ-shifted null stays wider on `linear` at
every half-width: 22.20, 28.86, 44.99 and 59.50 ms against 17.55, 25.26, 36.09 and 55.84 ms. So
the two axes are not equal on this night by the beat-the-null measure, and the counter axis buys
its larger population at some cost in contrast. The piecewise axis degrades for the separate
reason §1 already records, and the sweep adds nothing there: it accepts 99.2 % of the night at
±100 ms, which is why its `narrowSD` and `fullSD` converge.

**The row stays OPEN.** Its other item is the default for every `ecgRpeakTimes` caller, which the
row reserves for the owner and the PAT program. This section discharges the night 1 item only.

**Evidence.** `tools/pat-window-oracle.mjs` at `4b2572280`, 11 runs over the one night, every run
exit 0 with population `checked 1, eligible 1, excluded 0` and `movement PASS`. Both validity
sidecars read absent, so each stream's validity is UNKNOWN rather than clean, and that is true of
all three axes equally.

## 2 · `channelSNR` is un-exported and `pat-per-led.mjs` silently prints n/a

`channelSNR` is local to `ppgdex-dsp.js` (defined ~line 830, used internally, never on the
`PPGDSP` namespace). `pat-per-led.mjs`'s guarded read (`P.channelSNR ? … : NaN`) has printed n/a
for its SNR column since the tool was written — the half-wired-mechanism shape: the guard makes
the absence look like data. Either export it (a DSP text change — moves every carrying bundle's
`manifestHash`, so it rides the next real re-bundle, not its own) or delete the dead column and
note the in-tool ANR (`ppg-foot-residual-sweep.mjs medianAmp/noiseRms`) as the sanctioned
substitute. Deciding which is a coordinator/owner-lane call only because of the re-bundle cost.

✅ **RESOLVED 2026-09-01 — a third option beat both: the triage found `bandpass` and `std` ARE
exported**, so `pat-per-led` now computes the IDENTICAL spectral quantity by delegation (same
≤90 s mid-recording window, 0.7–3.0 Hz pulse over 4.0–8.0 Hz noise) — no DSP edit, no re-bundle,
no divergable filter copy. Selftest pins it against arithmetic (tone plant; doubling the noise
tone halves the ratio — a gain-independent known-answer a constant-returning or wrong-band wrapper
fails). Execution proven on 2026-08-16 box: the column printed **20.59 / 19.99 / 20.44** — its
first real values ever. The `channelSNR` export itself still rides the next real re-bundle, at
which point the wrapper deletes (marked at the wrapper). One residue kept honest: `pat-per-led`
walks only date-directory corpora — the flat canonical `Ecg nightly` prints an empty (headers-only)
run, an empty-result-is-not-a-negative shape left un-fixed here as out of §2's scope.

## 3 · Three candidates at 0.68–0.70 are one latent factor, not three near-misses

C1/C2/C3 all landed just under the pre-stated 0.7 bar and correlate with each other (noise, its
inverse, and yield). If §1's wander candidate fails too, the next design should test ONE latent
"night quality" factor properly (e.g. first principal component of the predictor set) rather than
re-running three correlated proxies — with its own pre-stated bar.

## 4 · The `data` (sdb1) USB volume: failing, and its mirror is stale — owner territory

The volume threw Buffer I/O errors WITH lost async page writes, stopped, re-attached, and now sits
unmounted (kernel log 2026-09-01 10:21). Its `Ecg-nightly-archive` mirror is also **incomplete**
(June 10–27 only, n=15 of 31 scorable nights) and measurably flattered two candidates before the
canonical re-run caught it. Owner decisions, not session ones: whether the disk is trustworthy,
and whether the owner should delete the stale mirror so no future session measures against it. No
session should remount it meanwhile.

## Done when

- [x] §1: a wander pre-registration exists (bands before measurement) or the item is explicitly
      declined in this header — **EXISTS, Osprey-reviewed, FROZEN, and EXECUTED 2026-09-01**
      (§1 results): H_axis fails confirmation (P1 1/4, P2 0/3) and is not strictly refuted;
      night 1 axis-explained, nights 2 and 3 real non-axis wander parked at the pre-declared boundary,
      08-18 annotated-excluded (8.6 s step breaks the piecewise train); the collapse-floor
      assumption measured false — piecewise host-disciplining degrades the oracle on this corpus
- [x] §2: export-or-delete decided and executed for `channelSNR` / pat-per-led's SNR column —
      resolved 2026-09-01 by DELEGATION (exported `bandpass`/`std`, identical quantity, selftested,
      execution-proven); the DSP export still rides the next real re-bundle.
      ⚠️ **2026-11-04 (Magpie) — the identity this tick rests on had expired.** The delegation
      rebuilt the quantity over one mid-record window, and since #3678 `pickChannel` ranks on the
      p25 over every 20 s window. On a channel clean only in its middle the column read 165.40
      where the node scored 2.02. The column now calls the node's own scorer, and an all-absent
      channel reads `null`, never `NaN` (§∅). An identity tick carries no watcher over the module
      it is identical TO. Proven: both assertions red on `8162fb3dc` and pass with the fix.
- [x] §3: recorded as the design constraint for any future residual reopening (no action beyond §1) —
      §3 itself is the record; ticked 2026-09-05 once §1 had run and failed confirmation, which is
      the case the constraint was written for
- [ ] §4: owner has ruled on sdb1 and the stale mirror — **RE-VERIFIED 2026-09-21, no ruling found, and the volume FLAPPED overnight:** `/run/media/michal/data` (sdb1, `ntfs3`) was mounted at ~22:00 on 2026-09-20 — carrying the `Ecg-nightly-archive/CPAP` mirror and an abandoned Tepna checkout whose last commit is 2026-07-22 — and is unmounted at 06:00 on 2026-09-21 with no session having touched it. A disk that attaches and detaches on its own in eight hours is the §4 finding continuing, not a session remount. The item is the owner's by its own text and stays open; nothing here changes the recommendation that no session mount it.

Related: [`PPG-FOOT-PLACEMENT-2026-08-12-BRIEF.md`](PPG-FOOT-PLACEMENT-2026-08-12-BRIEF.md)
