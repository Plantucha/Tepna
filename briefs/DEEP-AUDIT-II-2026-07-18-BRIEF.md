<!--
  DEEP-AUDIT-II-2026-07-18-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->
**Status:** DONE — 2026-07-21 (**All punch-list findings CLOSED + gated — re-verified against the tree 2026-07-21.** The §7 MotionDex cluster is fully merged (#329–#333: §7.1–7.4, §7.6, §7.9, §7.5; §7.7/§7.8 were already closed). The Tier B/C rows the historical line below still lists as "STILL OPEN" — #36 · #10 · #15 · #18 · #5 · #6 · #38 · #26 · #37 · #16 — were each re-verified **fixed with a both-direction gate** (that line lagged the code, exactly as its own ⚠️ warns). **SOLE RESIDUE: §5 MotionDex/PMD corpus rescale — DEFERRED** as an owner corpus operation: there is no in-tree rescale tool and the real captures are out-of-git, so it is neither verifiable nor executable from the tracked tree (already-committed captures may still be 16.4×/655× off; a corpus re-run closes it, not code). The historical IN-PROGRESS execution log — itself a faithful record that its status line lagged the code — follows unchanged. · **~22 punch-list items EXECUTED + gated.** ⚠️ **This header was ~15 items behind the tree until 2026-07-19 and is now reconciled AGAINST THE CODE, commit by commit** — the previous summary still read "#11 MEASURED BUT NOT EXECUTED" and "#12 §9.2 + §9.3 still open" after all three had landed, which is exactly the drift `f517bdc` already fixed once and the failure this brief's own §"Done when" calls its highest-value follow-up. **Verify against the tree, not against this line.**
**Now closed:** #1+#2+#27 OxyDex desSev/SBII/gapPct (PR #229, + `tools/regen-oxydex-goldens.mjs`) · #3 ECGDex QT window-edge (PR #227) · #4 HRVDex absent column ⇒ NaN (`4370099`) · #7 Integrator multi-record events (PR #238) · #8 GlucoDex drift KPI (PR #232) · #9 Integrator long-gap interpolation is not coverage (`e262778`) · **#11 Lomb–Scargle Parseval — EXECUTED, no longer awaiting an owner decision** (`52a9aec` → PR #260): `totalFull` accumulates over the full support (`ppgdex-dsp.js:1032/1057/1070`), mirrored in `pulsedex-dsp.js`/`ecgdex-dsp.js`, and `audits/DEX-DSP-AUDIT-FREQ-HRV.md:54` now carries an explicit retraction of the form it had prescribed; registry cites re-stamped. The fixtures did move (real overnight RR ~2 %, events-fixture HF 382→1) — that WAS the decision. · **#12 FULLY closed** — §9.1 (PR #239) · §9.2 weighted personal baseline (`55680a1`, PR #243, `oxydex-cross.js:209`) · §9.3 direction from τ not OLS (`cba0752`, PR #262, `oxydex-cross.js:245` + `dirDisagree`) · #16 CPAPDex ODI over analyzable time (`2dcb116`) · #17 surge corroborates ONE apnea (`b6667c6`) · #19 ECGDex parked companion (`2ce2995`) · #20+#35 24 h norm scoping / last fail-open badge (`668e923`) · #21 PulseDex artifactClean median (`bf75ed3`) · #23 GlucoDex truncated grid (`ec819cc`) · #24 clampFloor per-event (`0601677`) · #25 roc() tied scores (`03fa765`) · #28 orchestrators boot their hosts (`1b41b66`) · #31 Integrator footer span (`1d8ec81`) · #31b PpgDex replicated channel (`ca80af4`) · #32 GATE B fails closed on a missing outputHash (`9cb9901`) · #40 parseNutrition row/date handling (`16132e2`). Each shipped its own both-direction mutation-verified gate, because this audit's structural finding is that six defects survived behind gates asserting the wrong thing.
**Still open — verified open in the tree 2026-07-19:** #14 MotionDex effort epochs (§7.1) — its stated blocker has PARTLY dissolved: `PMD-DECODE-SCALE-AND-RATE` §2/§3 ARE landed in the host (`polar_pmd.py:204/357`, `capture.py:462/512/647`, `writers.py:158`) so new captures are correctly scaled, and the precondition it named ("write `tools/regen-motiondex-goldens.mjs` FIRST — none exists") is met. What is NOT verifiable from the tree is §5's corpus rescale — no rescale tool exists in `tools/`, the corpus is out-of-git, and every §4 Done-when box at `:171-185` is still unchecked, so ALREADY-COMMITTED captures may still be 16.4×/655× off. · **Tier A — ALL CLOSED:** #33 (FALSE POSITIVE for five nodes — see §12.1 — but **OVERTURNED for OxyDex by DEEP-AUDIT-VI F14, 2026-09-01**: `oxydex-dsp.js` reaches `UP.age`/`upVO2category` inside `compute()`, so `oxydex-profile.js` is now inside the closure) · **#43 CLOSED 2026-07-20** (SpO₂ elevation norm-shift disclosed at the Oxygen KPI; render-only, `computeHash` stable) · **#42 CLOSED 2026-07-21** (`reconstructEventTMs` order-independent anchor documented) · **#39 CLOSED 2026-07-21** (`hrvStability` per-window epoch count `n` surfaced + gated). · **Tier B — 5 of 8 CLOSED** (reconciled 2026-07-21, tree drift): ✅ #13 (`006a8ac`) · ✅ #22 (PR #287) · ✅ #29 (`ab4b40d`) · ✅ #30 (PR #281) · ✅ #34 (PR #285) — each fixed + gated. **STILL OPEN:** #36 (PulseDex `hrv.time` scale-mix) · #10 (oxydex-fusion coverage trilogy) · #15 (CPAPDex `pressureChangePoints` — NB `PEN_K` absent from the tree + the fn now lives in render/cross, so re-scope against current code before executing). · **Tier C:** #18 (partial — §10.5 fixed, the guardless selector remains) · #5+#6 · #38 · #26 · #37. Rows carry ✅/⚠️ markers inline — trust the tree over both those and this line.) · **Created:** 2026-07-18 · **Executes:** `AUDIT-PROMPT.md` (the deep-audit charter) · **Follows:** `DEEP-AUDIT-2026-07-11-BRIEF.md` (DONE 2026-07-12, 21 findings) · **Sibling-axis:** `TEST-AUDIT-FINDINGS-2026-07-18-BRIEF.md` (gates that stay green) · `DEEP-SCOUT-HOLLOW-GATES-2026-07-18-BRIEF.md`

# Deep audit II — 64 correctness defects across the fleet

The second full-fleet execution of `AUDIT-PROMPT.md`, run 2026-07-18. Where `DEEP-AUDIT-2026-07-11`
found 21, this found **64 after dedup**, concentrated in the surfaces the first pass and the
mutation work did not reach: **node-side fusion, the orchestrators, worker realms, cross-night
statistics, and the newest node**.

## How it was run (so the coverage claim is checkable)

- **Baseline established green first**, per the charter: `node tests/run-tests.mjs` 2976 assertions /
  194 groups; `node tests/verify-manifest.mjs` GATE A 9/9, GATE B 25/25. No finding #1.
- **16 concurrent invariant hunters** — the charter's 10 bug classes, plus 6 end-to-end node traces
  (OxyDex · ECGDex/PulseDex · GlucoDex · CPAPDex · PpgDex/HRVDex · MotionDex+Integrator).
- **Every finding faced 3 independent adversarial refuters** with distinct lenses (does the
  reproduction actually reproduce · is it out-of-scope or already-tracked · steelman the current
  code), each instructed to default to *refuted* under uncertainty. Majority-refuted findings died.
- **A completeness wave** then asked what the method itself had structurally missed (untouched
  modules · defect shapes falling *between* the ten classes · claims resting on reading rather than
  execution), and 14 gap hunters ran against the named blind spots.
- **Method was invariant-first**, per the charter — state an invariant, hunt counterexamples;
  differential, metamorphic and adversarial-input reasoning. Findings were established by executing
  the real modules in `node:vm` realms, not by reading code.
- **Provenance of the line numbers.** The run was launched at `9029f86`, but 88 commits landed on
  `main` during it and this checkout is shared — the hunters read the working tree as it advanced, so
  the audit effectively covers **current `main` (`8588908`)**. This was confirmed, not assumed: all 13
  §7/§8 findings were re-verified line-by-line against `8588908`, **13/13 still present, 0 fixed**, and
  two of them (7.1, 7.7) *arrive with* commit `9697bd3` — inside the 88 — which the hunters could only
  have seen post-merge. Line numbers here align with current `main`; only 7.5's shifted (by 2).
- **The six commits touching the changed files in that range are feature additions, not fixes**
  (`9697bd3` effort series · `4fabb59`/`668253a` apnea typing · `32bf5e0` positional OSA ·
  `3e9792f` motion-gated HRV · `dba3ae7` respiration fusion). Two *introduced* audited defects. The one
  genuine fix in the range — `3e9792f`'s actigraphy coverage correction — is the contrast case that
  makes 7.4 (`bodyPosition`, never given the same treatment) indefensible.

## Severity vocabulary

| Tag | Meaning |
|---|---|
| **W** | Mis-states a surfaced number — the worst outcome in this domain |
| **A** | Fabricates absence or presence (an absent input rendered as a measurement) |
| **S** | Silent failure (data dropped or corrupted, headline still green) |
| **C** | Contract / provenance drift |
| **R** | Robustness / hardening |
| **(latent)** | Mechanism proven by execution, but no shipped-corpus input currently triggers it |

## ⚠️ The structural finding — read before touching any item

**Six defects survived because a gate asserted the wrong thing, and three of those gates would RED on
the correct fix.** Several punch-list items are therefore blocked by a test that is itself the bug:

| Gate | What it actually asserts |
|---|---|
| `tests/dex-tests.js:11381` | a source-regex pinning `d_welfare`'s **buggy text** — green through the bug, reds on the fix |
| `:7156` | labelled "any hypo ON the rail", actually asserts **ALL** — reds on the fix |
| `:14677` | pins `vo2Category`'s **drift** as "the ACSM band" — reds on the fix |
| `:14174` | source regex for a warning message that never reaches a user |
| `:12578` | passes the host explicitly, **bypassing** the path that fails in production |
| `:11386` | asserts a gate *exists*, not that it covers its factors |

Add four surfaces with **zero** behavioural coverage — `oxyComputeFusion`, `CpapCoimport`,
`WORKER_SRC`'s parse body, MotionDex's entire registry — and one feature untested **by construction**:
every crossNight test feeds a **uniform weight vector**, so coverage-weighting has never been
exercised, which alone explains four Tier-1 findings.

`TEST-AUDIT-FINDINGS-2026-07-18` closed 40 hollow gates in the shared suite. **These are a second
generation of the same species**, clustering exactly where the first pass did not reach. **Replace the
six hollow gates with both-direction-verified assertions before touching the code they guard.**

**Four DONE briefs assert more coverage than shipped** (e.g. `AUDIT-FOLLOWUPS-II §4` records the
HRVDex persistence quota as done — the warning is dead code; `DEEP-AUDIT §1` stamped the DMY file-lock
EXECUTED with 2 of 5 sites threaded). A dedicated **"does the DONE stamp match the code?"** pass is the
single highest-value follow-up this audit suggests.

---

# Findings by node

## 1 · HRVDex — `hrvdex-dsp.js` (11 defects, one root pattern)

A composite's presence gate validates *some* of the values it consumes; JS coerces the ungated `null`
to `0` (or passes it through `>= 0`), so an absent column becomes a confident measurement. The file
*knows* the rule — `_hasSubj` / `_hasLfHf` / `_hasNu` exist for exactly this — these sites never got it.

| § | Defect | Sev |
|---|---|---|
| 1.1 | `d_sd1 = r._rmssd / Math.sqrt(2)` **ungated** (`:507`) — `null/√2 === 0`, so SD1 renders 0.0 ms as a measurement and SD2 collapses to `sdnn·√2`. `d_dfa_proxy` then passes its `!isNaN` gate → **DFA α1~ 1.000 coloured GREEN** on a record with no vagal data. Committed repro: `ECGDex_2026-06-27_equiv.node-export.json` | **A** |
| 1.2 | `d_otr` gate is `r._pnn50 >= 0` (`:574`) — **`null >= 0` is `true`** in JS. Absent pNN50 → `100/0.01` → clamp → **OTR 500, red band, `d_otr_sat`**. Sibling `d_pns_eff:571` got this right with `>= 1` | **W** |
| 1.3 | `computeCAMQ` scores an absent parasympathetic input as a measured 0 — CAMQ 58 instead of 88; reachable from shipping emitters (`integrator-app.js:518`, `cohort-worker.js:224`) | **A** |
| 1.4 | `d_crs` / `d_pti` gate the subjective inputs, not the factors multiplied | **A** |
| 1.5 | `d_nn50` / `d_rmssd_circ` — fabricated 0 carrying a physical unit | **A** |
| 1.6 | `d_hfnu` / `d_lfnu` — the gate validates only the denominator | **A** |
| 1.7 | `d_abs` saturates to exactly ±1.000 on partial absence | **A** (latent) |
| 1.8 | four ratio metrics gate one operand and read the absent other as zero | **A** |
| 1.9 | `d_welfare` — denominator omitted from the presence gate | **W** (latent) |
| 1.10 | DMY file-lock never threaded into `_hrvParseSummaryRows` — `DEEP-AUDIT §1` stamped EXECUTED with 2 of 5 sites done | **C → latent W** |
| 1.11 | `persistHRVRows`' storage-failure warning is always overwritten — "✅ Added 30 measurements" over a truncated mirror | **S** |

## 2 · OxyDex — `oxydex-dsp.js`

| § | Defect | Sev |
|---|---|---|
| 2.1 | **SBII counts artifact desaturations ODI-4 already rejected** — `computeSBII` re-runs `detectDesatEvents` itself and never reads `desat.events`. Up to 6.5×; 3 of 11 nights change quintile. Do **not** touch the `durationHr` denominator (ratified) | **W** |
| 2.2 | `computeDesSev` uses `dropPct: 1, minSec: 0` and integrates half the night — **classifier saturated at "bad" on 37/37 nights**, the "good" band unreachable; also inflates exported `ahiKulkas` to 10× the sibling `ahiODI4` | **W** |
| 2.3 | `dataGaps.gapPct` (`:4060`) divides gap **seconds** by a **sample count** — 33.4 % for a true 25 %, unbounded above 100 %. Only looks right because the O2Ring samples at 1 Hz. **It is rendered**, via the generic auto-walk in `oxydex-fusion.js` (a literal grep misses the site) | **W** |

## 3 · PulseDex / ECGDex / PpgDex — shared spectral + beat detection

| § | Defect | Sev |
|---|---|---|
| 3.1 | **Lomb–Scargle Parseval calibration folds OUT-OF-BAND variance into VLF/LF/HF** — `sc = tp > 0 ? variance / tp : 1` with `tp` accumulated over 0.003–0.4 Hz only. Every ms² band power one-directionally inflated: +10 % on clean RR, ~5× at fast respiration, ~11× at Nyquist alternans — on a **`validated`** metric graded against literature thresholds. **Fleet-wide, 3 nodes.** `audits/DEX-DSP-AUDIT-FREQ-HRV.md` prescribed the current form and must be corrected too | **W** |
| 3.2 | **PpgDex ACF cadence locks onto the sub-harmonic — HR silently HALVED** at ≥60 bpm with pulsus alternans, every quality channel reading perfect. Latent (corpus is 52 bpm), high consequence. `detectBeats` is driven against a known beat count by **nothing** today | **W** |
| 3.3 | PulseDex `artifactClean`'s local median is contaminated by the artifacts it is correcting — rMSSD **+58 %**, and the recording reads *healthier*; corrected beats remain below the function's own floor. Corrupts whole-record export values. **One line; all 3 committed fixtures verified byte-identical under the fix** | **W** (latent) |
| 3.4 | HRV triangular index graded against a **24-h Holter** threshold on any-duration recording — bad→ok purely on recording length, on a `validated` mortality metric. **Three call sites incl. a hero KPI** (`pulsedex-overview.js:472`) | **W** |
| 3.5 | PulseDex export mixes analysis scales inside `hrv.time` — `lnRMSSD` is epoch-median while its siblings are whole-record, with no `windowNote` | **C** |

## 4 · ECGDex

| § | Defect | Sev |
|---|---|---|
| 4.1 | **QT/QTc silently pinned to the median-beat window edge** (`ecgdex-morph.js:527`) — **492/469 ms in a committed export**, false-reassuring across a clinical threshold; the `unstable` flag is **inverted**, so the export tells consumers to discard the good windows | **W** |
| 4.2 | `rec.gaps` is parsed and then discarded — `coveragePct 100` claimed, events time-shifted | **A** (mostly latent) |
| 4.3 | **`parseECG` infers fs from a SINGLE ms delta** — real-corpus part-files parse at 143/167 Hz for a 130 Hz stream: duration −22 %, rMSSD −22 %, HR ×1.28. **THREE mirrored sites must move in lockstep** (`ecgdex-dsp.js:3140`, `ecgdex-app.js:67` WORKER_SRC, `:219`). Median **plus** a stamp cross-check — median alone would not have caught the shipped 10 % error | **W** |
| 4.4 | Streaming worker: a mid-stream read error **DUPLICATES the already-parsed prefix** — rMSSD +11 %, triIdx crosses the normal cutoff, `coveragePct 100`; persistent failure hangs silently. **Nothing in any gate has ever executed `WORKER_SRC`'s parse body** | **S** |
| 4.5 | `hrvStability` admits a 3-epoch trailing group as a full 30-min window. Real-corpus effect immaterial; the useful half is surfacing each window's epoch count `n` | **R** |

## 5 · GlucoDex

| § | Defect | Sev |
|---|---|---|
| 5.1 | Silent truncation of a CGM record at 200 000 grid cells — the **silence** is the defect and is unconditional | **W** (latent on 5-min corpus) |
| 5.2 | Unbounded `Math.max(...xs)` spread in `detectSessions` overflows the stack. Land with 5.1 — fixing the cap alone converts a silent truncation into a crash | **R** |
| 5.3 | **"Largest drift" KPI is 18× overstated in mmol/L mode** — a KPI contradicting the table directly beneath it. Two characters | **W** |
| 5.4 | Every nocturnal hypo on a clipped export stamped `clampFloor` and halved in fusion — **32 of 37 real hypos** down-weighted ×0.5. A documented regression: inert when written, live since `DEEP-AUDIT §6` | **S** |
| 5.5 | `parseNutrition`: no DMY lock, and **date-only exports silently drop EVERY row** (the likelier real defect) | **R** (narrowed) |

## 6 · CPAPDex

| § | Defect | Sev |
|---|---|---|
| 6.1 | **`pressureChangePoints` mis-states before/delta and DROPS real steps** when a series has ≥2 changes — self-contradicting export (`cp[0].after ≠ cp[1].before`), a `before` value that was never a setting, and **appending later nights erases an earlier change point**. `PEN_K` must be re-tuned | **W** |
| 6.2 | ODI rated over total therapy span, not oximeter-analyzable time — up to 2× understated, and the field is literally named `analyzedHours`. The OxyDex §5 precedent already ratified the fix | **W** (latent) |
| 6.3 | `CpapCoimport` corroboration is **all-pairs, not a matching** — one surge corroborates five apneas (100 % from 1) | **W** |
| 6.4 | `CpapCoimport._hmsToMs` has **no start anchor** (rolls only against `prevMs`) — a t-only overnight ECG lands **24 h early**, rendering a confident "0 %" | **A** |

## 7 · MotionDex

Re-verified line-by-line against `8588908`: **9/9 still present, 0 fixed.**

| § | Defect | Sev |
|---|---|---|
| 7.1 | **Effort epochs indexed by SAMPLE NUMBER, not wall-clock** (`motiondex-dsp.js:333`) — `lo2 = e·EFFORT_CAD_SEC·hz` is a sample index while `tEp = t0Ms + e·EFFORT_CAD_SEC·1000` is uniform wall-clock; the two diverge on any gap or off-nominal rate, and `present:null` fires only on `hi2−lo2 < 3`. **Apnea typing comes out INVERTED.** Must be fixed together with 7.2 | **W** |
| 7.2 | Per-stream `relNs` treated as seconds-from-`t0Ms` (`:140` `relSecOf` returns `r.relNs/1e9` unconditionally; `relNs` is per-stream from `ns0` at `:129`, against a single global `t0Ms` at `:423`) — chest track time-shifted | **W** |
| 7.3 | Respiratory rate divided by the **LONGEST** stream's duration (`:321` over `durSec = Math.max(durationOf(…))` at `:427`) — halved by a longer wrist file. Second injection site at `:291` | **W** |
| 7.4 | `supineFrac` denominator counts epochs where the accelerometer was not recording — `dwell.unknown++` (`:203`) then `/nE` (`:213`). **`actigraphy` was given exactly this fix** in `3e9792f` (`seen`/`covered`, `:242-276`); `bodyPosition` never was — the in-repo contrast makes this indefensible | **W** |
| 7.5 | Signal quality measured on the **CHEST** stream (`:432` `motionSQI(posSrc, …)`) while actigraphy is computed from the **WRIST** (`:430`) — and the comment at `:424` disagrees with the code | **S** |
| 7.6 | `recording.durSec` emitted (`motiondex-dsp.js:540`); the Integrator's declared-end chain reads `endEpochMs / durationMin / durationSec` and **never `durSec`** (`integrator-dsp.js:258`) — all-node overlap reads 40 min for 480 | **W** |
| 7.7 | The effort-**PRESENT percentage** rendered under the "Effort amplitude" label and badge (`motiondex-render.js:162`, directly below the genuine amplitude row at `:161`). **The fix cannot be a pure relabel** — `motiondex-registry.js` has no `effortPresentFrac` entry, so renaming alone trips 7.8's fail-open path and the number ships unbadged | mislabelled |
| 7.8 | MotionDex's badge helper is the **only one in the fleet that fails OPEN** (`motiondex-render.js:46`, `badgeForLabel(label, false)`), and its registry is loaded by **neither** runner | **R** (latent) |
| 7.9 | `toG` tests `unit === 'mg'` case-sensitively (`:147`) while `UNIT_RE` (`:88`) captures case-insensitively — a `[mG]` header yields 1000× motion metrics. **CORRECTED 2026-07-18 by the `ENGINE-VERIFICATION-FINDINGS` cross-check** — there are *two* defects in this unit pair, and the sibling is the reachable one: the acc branch `/mg\|(^g$)\|G/` matches a **Gauss magnetometer** header `[G]` and returns `{kind:'acc', unit:'G'}`, so Gauss is read as gravity-g. That is **not** hypothetical — PSL itself writes Gauss, and a real corpus file (`Polar_Sense_0C301E3F_20260610_211540_MAGN.txt`) carries `X [G];Y [G];Z [G]`. **Fix MotionDex, not the capture host**: convert Gauss → µT at the parse boundary (1 G = 100 µT) per `CLAUDE.md` §📏. Latent only because routing is by filename (`motiondex-app.js:22-29`) and `_kind` is written at `:134`, read nowhere — a header-fallback route would make it live | **R** (latent — routing-gated, not shape-gated) |

## 8 · Integrator

Re-verified against `8588908` — this cluster moved most during the audit.

| § | Defect | Sev |
|---|---|---|
| 8.1 | **Every event in ECGDex/PpgDex/PulseDex multi-record exports is silently dropped** (`integrator-dsp.js:921`) — findings 2→0 with **zero warnings**, while longitudinal trends still render (confirming "the file loaded"). The `:918` comment's "generically" means *any node*, not *any carrier key*: the guard is still `Array.isArray(json.nights) && json.schema.multiNight`, but `ecgdex-app.js:2655` emits `multiRecording`+`recordings[]`, `ppgdex-app.js:1006` emits `multiSession`+`sessions[]`, `pulsedex-app.js:1208` emits `multiRecording`+`recordings[]` — **none sets `multiNight`, none uses `nights[]`**. All three fall through to `adaptEnvelopeNode`. Also surface `validateNodeExport`'s warnings (a one-line independent mitigation) and correct `EVENT-LEXICON §6.6` | **A** |
| 8.2 | `reconstructEventTMs` can only roll ONE day (`integrator-dsp.js:57`, fixed anchor `prevTMs: t0Ms`). **Do NOT thread `prevTMs` naively** — the current stateless roll is order-independent and exact under 24 h. Prefer documenting *why*, plus an explicit "day unknown" for >24 h t-only envelopes | **C** (latent) |
| 8.3 | Integrator counts long-gap interpolation as measured glucose — `if (win[i].f === 3) continue;` (`integrator-dsp.js:1627`) has no `f === 4` arm, and `coverage = win.length/expected` (`:1633`) counts interpolated cells. Node says TIR 0 %, Integrator says 11.6 %, and `coverage` self-reports 1.00 so the `minCoverage` gate is blind. The Integrator uses the **numeric literal**, never the name — `FLAG.GAP_LONG = 4` lives only in `glucodex-dsp.js:298`. `glucodex-app.js:1838`'s comment and `cellsNote:1843` are stale too | **W** |
| 8.4 | Longitudinal trend footer renders the **recording COUNT** with a `d` suffix (`integrator-longitudinal.js:673`) — "over 12d" for a 90-day span, always in the alarming direction | mis-stated label |

## 9 · Cross-night — the five `*-cross.js` clones

**Every crossNight test feeds a uniform weight vector**, so the entire coverage-weighting feature is
untested by construction. That single gap explains 9.1–9.4.

| § | Defect | Sev |
|---|---|---|
| 9.1 | **CV% divides an UNWEIGHTED sd by a coverage-WEIGHTED mean** (`oxydex-cross.js:157` `const m = wmean(vals, w), s = sd(vals)`) — 74.6 % vs 49.8 % on routine CPAP partial-use. A documented spec breach (`CROSSNIGHT-ENVELOPE-SPEC.md:157`) | **W** |
| 9.2 | Personal-baseline z unweighted while the displayed mean is weighted — a 6 %-coverage night masks a real −2.4σ event. Spec breach (`:97`) | **W** |
| 9.3 | `trendLabel` takes DIRECTION from OLS but SIGNIFICANCE from Mann–Kendall — reads "improving" beside τ −0.6 on 10.3 % of endpoint-outlier series | **W** |
| 9.4 | `slopePerDay` silently becomes slope-per-**RECORDING** when any item is undated — 7× overstatement, still labelled `/d`. `t0Ms === null` is a first-class Contract-mandated state | **W** |
| 9.5 | `bootstrapDeltaCI`'s LCG overflows 2^53 — CI ~1 % narrow, borderline "95 % CI excludes 0" verdicts flip, entropy collapses at n ≥ 18. Also `event-coupling.js:447` | **R** |

## 10 · Orchestrators, ingest, companion pairing

| § | Defect | Sev |
|---|---|---|
| 10.1 | **OverDex / Data Unifier cannot compute ECG, PPG or CGM** — the host shim is never booted; every such file silently excluded while the pill reads green "fused N recordings", and the error message blames a co-load that is present | **S** |
| 10.2 | `pickNearestByStamp` has **no max-distance guard** — a 5-day-old sidecar renders a green "98.3 % Agreement"; a foreign ACC silently changes which beats survive into the HRV numbers | **W** |
| 10.3 | An unparseable stamp scores as epoch 0 (`(candidates[i].stampMs \|\| 0)`) — absence ranked as the **WORST** evidence | **S** |
| 10.4 | ECGDex multi-night drop: `DEVICE_RR/HR/ACC` are single globals — "✓ Self-RR validated" off another night's beats; a wrong-night ACC **rewrites exported `ev.meta.position`** | **W** |
| 10.5 | **The other half of 10.2/10.3, found independently by `ENGINE-VERIFICATION-FINDINGS §1.1`** — `fnameStampMs` (`signal-orchestrate.js:397`) is an **unanchored** regex, so on a real Polar name it matches the **8-digit device serial** before the date: `Polar_H10_02849638_20260617_010616_ACC.txt` → `0292-01-07`. Two H10 nights three days apart collapse to an **identical** stamp, so `pairCompanions`' nearest-stamp tiebreak is inoperative for the H10 and degrades to "first same-device candidate of that kind". Device-shape-dependent — the Verity id contains letters and parses correctly. **The anchored fix already exists one file over** at `dex-ingest.js:42-47`. **10.2/10.3 and this are one bug reached from opposite ends: a broken parser upstream, a guardless selector downstream. Fixing either alone leaves wrong-night pairing reachable — land them together (punch-list #18).** | **W** |

## 10b · Fabricated redundancy — imported from `ENGINE-VERIFICATION-FINDINGS §1.3`

**A miss by this audit, in a class it explicitly hunted** (bug class 7, evidence honesty). Recorded here so
the punch-list is complete; the finding and its A/B evidence belong to that brief.

| § | Defect | Sev |
|---|---|---|
| 10b.1 | **`ledAgreementPct: 100` is fabricated on a one-photodiode device and reaches five surfaces.** `capture-host/capture.py:651` writes the decoded O2Ring pleth as `write_ppg(ph, ns, 0.0, (v, v, v), 0)` — **one 8-bit sample replicated across all three PSL channels**. `ppgdex-dsp.js consensusBeats` then sees `nCh = 3`, so the honest `nCh < 2` early return at `:544` never fires, `singleChannel` stays false, and every cluster resolves `nAgree = 3`. Executed A/B: replicated `(v,v,v)` → `ledAgreementPct` **100**, `ledAgree3of3Pct` **100**, `ledSeries` f3 = 1.0 every bin; honest single channel → all `null`. **HRV is byte-identical**, so this is a reporting-integrity defect, not a computation defect — but `ppgdex-registry.js:44-51` grades `ledAgreement` at **`measured`** tier citing *"% of kept beats where ≥2 of 3 photodiode channels place a systolic peak within ±50 ms"*, and it renders on five surfaces (green "3-LED agree 100%" KPI `ppgdex-app.js:348`, badged q-stat tile `:370`, an all-green ribbon captioned *"The Polar Sense streams 3 optical channels"* `:373`, the node export `:823` rich route, report row `:1173`). **No gate flips** — `integrator-dsp.js:2183` and `ppgdex-dsp.js:1677` treat `null` and `100` identically. Reachable by default (`capture.py:623` defaults `streams` to `['spo2','ppg']`). A **`measured`-tier claim about hardware the device does not have** — exactly what §🎫's COVERAGE MANDATE exists to prevent | **A** |

**Why this audit missed it:** the badges hunter checked *whether a number carries a badge* and *whether its
tier matches the registry*. Both are correct here — the number is badged and the badge agrees with the
registry. What is false is the **registry's own claim**, because the *upstream producer* fabricated the
independence the statistic measures. No amount of in-suite checking finds that; it requires reading the
capture layer that wrote the file. **This is now bug class 11 in `AUDIT-PROMPT.md`.**

## 11 · Node-side fusion — `oxydex-fusion.js` (three defects, one call chain, currently ungated)

| § | Defect | Sev |
|---|---|---|
| 11.1 | "Confirmed apnea %" counts desats the paired ECG never recorded as **misses** — `confPct` deflated | **W** |
| 11.2 | `oxyEcgForNight` pairs an ECG that **never overlaps** the night, then renders a green "0 confirmed" | **A** |
| 11.3 | Hypoxic dose/event divides a whole-night burden by an ECG-window-only count — 3.7× inflation on an irrelevant variable | **W** |

## 12 · Spine, provenance gates, analysis kernels

| § | Defect | Sev |
|---|---|---|
| 12.1 | ❌ **FALSE POSITIVE — verified 2026-07-19, no change made.** The denylist entry (`manifest-gate.js:152`) matches only `^(?:oxy|pulse|hrv|gluco|ppg|ecg|cpap|eeg)dex-profile\.js$`, i.e. the PER-NODE profile UI. The shared engine `dex-profile.js` — the one that feeds metrics — does **not** match and **is inside the closure** (`isComputeAsset('dex-profile.js') === true`). And the per-node files do not reach `compute()`: `PPGProfile` is consumed only as `.render(r)` / `.hide()` / `.init()` (`ppgdex-app.js:243/1364/1455`), each node's profile reads its own `localStorage` store, and none of `vo2`/`ansAge`/`hrvScore`/`personalize` appears anywhere in `ppgdex-dsp.js` or the export path. Their metric helpers are display-layer. ⚠️ **Do NOT "fix" this by widening the closure** — it would move `computeHash` on every profile-UI edit and force spurious re-verification of corpus-backed fixtures, which needs the corpus in hand. The original claim ⚠️ **OVERTURNED FOR ONE NODE — DEEP-AUDIT-VI F14, 2026-09-01.** The 07-19 verification checked the PpgDex side and generalised: `oxydex-dsp.js` DOES reach its profile inside `compute()` (`UP.age` / `UP.hrRestOverride` / `upVO2category` — vo2est + karv), so editing `oxydex-profile.js` moved the export (age 49→35: vo2est 50.9→53.9) while `computeHash` stayed `f61b09629fa7`. `oxydex-profile.js` is now OUT of the denylist (`manifest-gate.js`); the other five node profiles stay excluded, and each exclusion is now pinned to a source scan of its DSP in the `Fixture verification` group, so a future reach-in reds the gate instead of blinding it. The "do not widen" advice stands for the five it was true of. | **C** (downgraded) → **reopened for OxyDex, fixed (F14)** |
| 12.2 | `gateBEvaluate` reports a fixture with **NO `outputHash`** as `reproducible` — the one fail-**open** path in a function whose every sibling fails closed. Mirror the fix in `tests/reconcile-provenance.mjs`. **Also verify `computeHashFromText` is actually live** — `run-tests.mjs:320` currently SKIPs it silently | **R** (latent) |
| 12.3 | `clock.js` accepts out-of-range date/time components and rolls them. Route as a **contract amendment + code**, not a bug. **Do not add an `h > 23` guard** — it breaks ISO `24:00:00` | **R** (contract gap) |
| 12.4 | `analysis-stats.js roc().auc` mis-handles ties — order-dependent AUC that falsifies `hrv-confound-analysis.js:30-31`'s own order-invariance comment, made **run-to-run nondeterministic** by worker completion order | **W** (papers layer) |

## 13 · Profile layer — `dex-profile.js` / `oxydex-profile.js`

| § | Defect | Sev |
|---|---|---|
| 13.1 | **`vo2Category` fabricates an ACSM citation** — it is a ratio heuristic against `vo2Norm`, a full band off, giving two answers on one page | **W** |
| 13.2 | `vo2Norm` plateaus at 65 with no chip and no disclosure | **W** |
| 13.3 | ⚠️ **CONFIRMED AND WORSE THAN FILED — verified 2026-07-19.** Scope is not just elevation: **NONE** of the `pd_*` ids exists anywhere in the repo — not in `OxyDex.src.html`, not created dynamically, nowhere. `pd_hrmax` · `pd_bmi` · `pd_vo2abs` · `pd_vo2cat` · `pd_elev` all write through `pd(id,html)` (`oxydex-profile.js:259`), which is `getElementById(id); if (el) …` — so the **entire OxyDex profile-derived panel silently renders nothing**. **Severity is higher than "dead disclosure"**: `upSpo2Adj()` is live and actively shifts the SpO₂ verdict thresholds in `oxydex-render.js:933` (`95 - upSpo2Adj()`), `:2044`, `:2045` (`93/95`, `85/90` all shifted) — so entering an elevation **re-judges a health number against moved norms while the only text explaining it never appears**. That is an undisclosed change to how a measurement is graded, which is the COVERAGE-MANDATE failure class, not a cosmetic one. **Fix needs an owner decision** (render-only, no fixture movement, re-bundle OxyDex): either add the container + ids so the panel renders, or delete the dead branch and surface the elevation adjustment where the SpO₂ KPIs actually are — the second is probably right, since a norm adjustment belongs next to the number it moves. ✅ **CLOSED 2026-11-29 — the deletion arm, as this row predicted.** `oxydex-profile.js` no longer writes any of them: 11 `pd_*` tiles and 9 `profile*Sub` sublabels removed, 22 writes to 20 ids that exist in no `.src.html` and in no built page. Three of the tiles published MAP, pulse pressure and the Baevsky AP over `UP.sbp`/`UP.dbp`/`UP.age` with NO origin test, beside BMI/BSA/IBW/BMR tiles that refused a missing term — the §∅ defect #6157 fixed in HRVDex, except that here nothing painted, so no reader ever saw a population default reported as a measurement. The panel is NOT rebuilt: the elevation half of this row closed as #43 at the SpO₂ KPI, and OxyDex's own `#profileDerived` stays empty — wiring it would be a new surface, not a fix. The dead-field-hints gate now resolves `pd_*` and `*Sub` as well as `lbl_*` (22 dead on main, 0 after, measured over all 8 nodes), so the class cannot return silently. The body formulas keep their §∅ refusals and their tests, with no caller left in the file. Original filing | OxyDex profile elevation copy says "sea level" while thresholds have already moved; the corrective `pd_elev` disclosure is **dead code targeting a non-existent DOM id** | mis-stated |
| 13.4 | `_clampAge` admits `n >= 6` (ages 6–17) | **R** |

---

# PRIORITIZED PUNCH-LIST

Correctness first. **One gated change at a time** (`CLAUDE.md` §👥.3). Each item is sized by
*re-bundles · fixture movement · gates*.

> ⚠️ Every "fixtures hold" below is a **prediction to compute**, never a claim — this audit was
> read-only and ran no build or regen tool. Per `CLAUDE.md` §🔏, export-inertness is a **computed
> value** (`computeHash`), not an assertion.

## Tier 0 — mis-states a number a user reads today, on the real corpus

| # | Item | § | Size |
|---|---|---|---|
| 1 | ✅ **DONE 2026-07-19 (PR #229)** — **OxyDex `computeDesSev` saturates on 37/37 nights** — reconcile all three classifiers + the reference doc | 2.2 | 1 bundle · **fixtures MOVE (all 3, every night)** · regen + verify-fixtures + both browser gates |
| 2 | ✅ **DONE 2026-07-19 (PR #229)** — **OxyDex SBII counts artifact desats** — up to 6.5×; do **not** touch `durationHr` | 2.1 | 1 bundle · **fixtures MOVE (2)** |
| 3 | ✅ **DONE 2026-07-19 (PR #227)** — **ECGDex QT/QTc pinned to the window edge**; `unstable` flag inverted | 4.1 | 2 files, 1 bundle · fixtures hold · **must ship with a NEW assertion — no GATE-C leg covers delineation** · MINOR |
| 4 | **HRVDex absent-column family** — 11 sites, one edit. **Replace the two hollow gates** (`:11381`, `:11386`) | 1.1–1.9 | 1 bundle (+2 orchestrators) · outputs should hold — **prove it** |
| 5 | ✅ **DONE 2026-07-21** — **ECGDex `parseECG` single-delta fs** → fs now the MEAN non-gap interval (stamp-span cross-check) across all THREE mirrored sites (`parseECGText` · WORKER_SRC · inline). Corpus-validated: 3-h recording gives 130.00; single-delta locked 125/128/133 per part. Fixture byte-identical (clean float ms). | 4.3 | 1 bundle · landed with #6 |
| 6 | ✅ **DONE 2026-07-21** — **ECGDex discards parsed sample gaps** → `analyze()` folds each raw gap's excess dead-time into later beats, so gap-aware coverage sees it (folded 30 s gap: coverage 100→98.3 %, rMSSD unchanged). Inert on clean recordings. Both-direction gate added. | 4.2 | rode #5's bundle |
| 7 | ✅ **DONE 2026-07-19 (PR #238)** — **Integrator drops multi-record events** — also surface `validateNodeExport` warnings | 8.1 | 1 bundle · `historical:true` fixtures don't move |
| 8 | ✅ **DONE 2026-07-19 (PR #232)** — **GlucoDex "Largest drift" 18× in mmol/L** — two characters | 5.3 | 1 bundle |
| 9 | **Integrator counts gap interpolation as measured glucose** — add the `f === 4` arm at `integrator-dsp.js:1627` and exclude interpolated cells from `coverage`. **Land the Integrator edit alone first**; the `cellsNote` doc fix is separate and more expensive. Gate with the **committed** Lingo-gap twin | 8.3 | 1 bundle · fixtures hold |
| 10 | ✅ **DONE 2026-07-21** — **`oxydex-fusion` coverage trilogy**: one coverage-aware fix in `oxyComputeFusion` closes all three. §11.1 `confPct` = confirmed ÷ ECG-covered desats (not ÷ whole-night). §11.2 a non-overlapping ECG (`coveredDesats` 0) renders "no coverage", never a green 0/N. §11.3 the hypoxic dose/event scopes the whole-night burden to the covered desat fraction (`hbCov`), removing the ~3.7× inflation. First-ever **execution** gate on the function (`tests/dex-tests.js`, 7/7; `oxydex-fusion.js` now executed in the co-load realm). Render-only, `computeHash` moved but the synthetic golden has no paired ECG so the export reproduces byte-identical | 11.1–11.3 | 1 bundle · **first-ever gate on this function** |

## Tier 1 — mis-states a number under an input the corpus can produce

| # | Item | § | Size |
|---|---|---|---|
| 11 | ✅ **DONE 2026-07-19 (`52a9aec` → PR #260)** — full-support Parseval denominator in ppgdex/pulsedex/ecgdex; `audits/DEX-DSP-AUDIT-FREQ-HRV.md:54` carries the retraction; fixtures moved as predicted (real overnight RR ~2 %, events HF 382→1). **Lomb–Scargle Parseval calibration** — **the single largest blast radius in this report**; correct `audits/DEX-DSP-AUDIT-FREQ-HRV.md` too | 3.1 | **3 bundles, one unit** · **ALL fixtures for 3 nodes MOVE** · commit an adversarial twin · loud CHANGELOG |
| 12 | ✅ **DONE 2026-07-19 — §9.1 (PR #239) · §9.2 (`55680a1`, PR #243) · §9.3 (`cba0752`, PR #262)** — **Cross-night estimator trilogy** — all five clones together; two are documented spec breaches | 9.1–9.3 | **5 bundles** · **mandatory new non-uniform-weight gate — the feature is untested** |
| 13 | ✅ **DONE** (`006a8ac` — an index slope is never a per-day slope; `slopeBasis` surfaced, gated across all 5 cross clones both directions, `tests/dex-tests.js:4093`) — **`slopePerDay` becomes slope-per-recording** when any item is undated | 9.4 | rides #12 |
| 14 | **MotionDex timing + coverage cluster** — **7.1 and 7.2 must be fixed together** (either alone leaves the apnea-typing fabrication in place). Mirror `3e9792f`'s actigraphy `seen`/`covered` fix onto `bodyPosition` for 7.4 | 7.1–7.6 | 1 bundle · **7.6 moves export bytes; write `tools/regen-motiondex-goldens.mjs` FIRST (none exists)** · land `MOTIONDEX-BUILD-FOLLOWUPS §4`'s differentiated twin in the SAME change or nothing gates the fix |
| 15 | ✅ **DONE 2026-07-21** — **CPAPDex `pressureChangePoints`**: (1) the **before/after self-contradiction** was fixed in PR #317 — before/after are the two adjacent segment medians (`cp[i].after == cp[i+1].before`, correct `delta`), gated by a 3-regime known-answer test. (2) The **append-invariance + PEN_K half** is now fixed: the root cause was NOT `PEN_K`'s value but the SCALE ESTIMATOR — the penalty used the GLOBAL MAD, inflated by the very steps it detects, so a clean 12→6→9 (12 nights/regime) found 0 CPs and appending a regime ERASED an earlier CP. Replaced with the MAD of successive differences (`med(\|Δ\|)/√2`, level-shift-immune; `/√2` ⇒ equals the old global MAD on white noise, so the zero-FP behaviour on noise-dominated `pressureEnvIqr` is preserved BY CONSTRUCTION, `PEN_K` unchanged at 4.0). Verified on the real module: clean → 2 CPs, append-invariant (`[10]→[10,20]`), 0/300+ FP on noise. New both-direction gate. ✅ **CORPUS-VALIDATED 2026-07-21** on the full **180-night** SD card (`Ecg nightly/CPAP`, driven through the real CPAPDex via `tools/cpap-corpus.mjs`): epap95 → exactly **1 change point at 2026-06-12, 10.74→6.52** (the pinned step), pressureEnvIqr → **0** change points (the pinned empty). NEW == OLD on this corpus (one step over a long baseline barely contaminates the global MAD, so pre-fix coincidentally worked here) ⇒ **zero regression** on real data; the fix additionally repairs the multi-step / short-regime cases (12→6→9, append) the single-step corpus never exercises. | 6.1 | 1 bundle · 3-regime + step-immune/append-invariance gates + 180-night corpus |
| 16 | **CPAPDex ODI over therapy span** — commit a probe-off SA2 twin | 6.2 | 1 bundle · MINOR (additive `spanHours`) |
| 17 | **`CpapCoimport` all-pairs + no start anchor** — land together | 6.3, 6.4 | 1 bundle · **first behavioural gate on `CpapCoimport`** |
| 18 | ✅ **DONE 2026-07-21** — **Companion pairing, three parts.** §10.5 (fnameStampMs Polar-anchor) landed earlier (ENGINE-VERIFICATION §1.1). §10.2 + §10.3 now: BOTH `DexIngest.pickNearestByStamp` (the app-side ECG/PPG pick) and the orchestrator `pairCompanions` stop scoring a null/unparseable stamp as epoch 0 (`es == null ⇒ skip`, not `|| 0`) and reject a candidate >1 day from the primary (`MAX_COMPANION_GAP_MS`/`PICK_MAX_GAP_MS = 24 h`), so a 5-day-old ACC can't pair. The locked "single-candidate/epoch-0" test is updated to the corrected contract; a §10.2/§10.3 known-answer gate covers both loci. Fixture-inert (committed clips are single-file, no companions → export byte-identical). ✅ **CORPUS-VALIDATED 2026-07-21** on the real H10 set (`Ecg nightly/`, 250 companion files / 33 nights, device serial `02849638`): the OLD unanchored `fnameStampMs` collapsed the WHOLE corpus to **2** stamps (`0292-01-07`, the serial parsed as a date) — the nearest-stamp tiebreak was totally inoperative — while the shipped anchored parser resolves **155** distinct per-session stamps; and the real `pairCompanions('ecg', …)` paired a true same-session ACC (Δ 4 s) and REJECTED a cross-night ACC (Δ 12 days) by the 24 h guard. | 10.2, 10.3, 10.5 | **2 bundles** (ECGDex + PpgDex) + `signal-orchestrate.js` |
| 19 | **ECGDex multi-night `DEVICE_*` globals** | 10.4 | app-only leg provably export-inert; other legs move `computeHash` |
| 20 | **PulseDex triangular index vs 24-h Holter norms** — three call sites incl. a hero KPI | 3.4 | 3 bundles |
| 21 | **PulseDex `artifactClean` median contamination** — one line; **fixtures proven unmoved** | 3.3 | 1 bundle · no regeneration owed |
| 22 | ✅ **DONE** (PR #287 — cadence sub-harmonic refractory; gated `tests/dex-tests.js:3704`) — **PpgDex ACF sub-harmonic — HR halved** | 3.2 | 1 bundle |
| 23 | **GlucoDex 200 000-cell truncation + `Math.max(...)` overflow** — land together | 5.1, 5.2 | 1 bundle · **commit an over-cap CSV twin (CI has no `uploads/`)** |
| 24 | **GlucoDex blanket `clampFloor`** — gate `:7156` is hollow **and reds on the correct fix** | 5.4 | 1 bundle · **fixture MOVES** |
| 25 | **`analysis-stats roc()` tie handling** — gate with the `roc ≡ mannWhitneyAUC` identity | 12.4 | **No app bundle** · `tools/build-analysis.mjs` only · **cheapest correctness fix here** |
| 26 | ✅ **DONE 2026-07-21** — **Profile layer** (`dex-profile.js`, shared spine, all 8 apps re-bundled). **§13.4** `_clampAge` floor 6→**18** (its NHANES/ACSM/Tanaka norms are all adult; children fell back to the population default). **§13.2** `vo2Norm` plateaus at the age-65 table row → the panel now discloses "norm held at 65+" past that (`vo2AgedOut`). **§13.1** `vo2Category`/`vo2Percentile` are the suite's own ratio-to-50th-pct heuristics, NOT the ACSM/FRIEND percentile distribution — relabelled `heuristic` / "vs 50th-pct norm", never `validated`/"ACSM" (LITERATURE-USE-POLICY: no fabricated authority). Render-only, `computeHash` stable; goldens carry `Unknown` headless so all reproduce byte-identical. No locked test needed updating (the computation is unchanged; only the tier/citation). **Follow-up (structural, not a fabrication):** the deeper "single-source onto OxyDex's ACSM table" — reconcile this heuristic with `oxydex-profile.js upVO2category` (which DOES use the real ACSM thresholds) so one page shows ONE VO₂ category — remains; it is a two-file refactor, not a false claim | 13.1, 13.2, 13.4 | **shared spine — all 8 bundles, SERIALIZE** · `computeHash` is **blind here** → verify-fixtures by hand |
| 27 | ✅ **DONE 2026-07-19 (PR #229)** — **OxyDex `gapPct` seconds ÷ sample count** | 2.3 | 1 bundle · cheapest riding #1 or #2 |

## Tier 2 — silent failure / fabricated absence, no wrong number on screen

| # | Item | § | Size |
|---|---|---|---|
| 28 | **OverDex / Data Unifier cannot compute ECG, PPG, CGM** — **close the hollow gate `:12578` first** | 10.1 | 2 orchestrator bundles (out of GATE A) · `--check` |
| 29 | ✅ **DONE** (`ab4b40d` — the stream fallback resets every accumulator before re-reading; gated `tests/dex-tests.js:4065`, both directions — reset-before-reread AND streaming-path-must-not-reset. NB the gate is a *structural* source-pin, not an execution of `WORKER_SRC`'s body; an async execution gate remains a nice-to-have) — **ECGDex worker duplicates the parsed prefix** | 4.4 | `-app.js` only → provably export-inert |
| 30 | ✅ **DONE** (PR #281 — `persistHRVRows` storage-failure warning no longer overwritten; gated `tests/dex-tests.js:3929`) — **HRVDex storage-failure warning is dead code** | 1.11 | 1 bundle |
| 31 | **Integrator longitudinal footer renders count with a `d` suffix** | 8.4 | render-only, 1 bundle |
| 31b | **`ledAgreementPct` fabricated on the one-photodiode O2Ring pleth** — a `measured`-tier claim about hardware the device lacks, on five surfaces. Prefer **option (b)**: mark the file at the capture layer so `consensusBeats` takes its honest `nCh < 2` return (option (a), writing one channel, needs PpgDex's single-channel path from `PPGDEX-O2RING-FINGER-SITE` first, or `parsePPG`'s ≥6-field requirement rejects the file). Owned by `ENGINE-VERIFICATION-FINDINGS §1.3` — listed here for punch-list completeness, **do not execute twice** | 10b.1 | `capture-host/` (out-of-suite) + optionally 1 bundle · **needs a gate — none of the five surfaces is covered** |

## Tier 3 — provenance / contract / robustness

| # | Item | § | Size |
|---|---|---|---|
| 32 | **`gateBEvaluate` grades a missing `outputHash` as reproducible** — mirror in `tests/reconcile-provenance.mjs`; verify `computeHashFromText` is live | 12.2 | **No re-bundle, no fixtures** · trivial |
| 33 | **`computeHash` closure excludes `*dex-profile.js`** — fail closed or add a containment guard. **Best landed WITH #26** | 12.1 | No re-bundle · `computeHash` moves for 5 bundles → corpus re-verification in the same unit |
| 34 | ✅ **DONE** (PR #285 — DMY preference threaded through HRVDex/PulseDex/Integrator without flipping `preferDMY`; gated `tests/dex-tests.js:3882`) — **DMY file-lock never threaded** | 1.10 | 1–3 bundles · outputs hold (corpus inputs are ISO) |
| 35 | **MotionDex badge helper fails OPEN + zero gate coverage** — goes live the moment 7.7's label is added | 7.7, 7.8 | 1 bundle (**`-registry.js` IS compute-closure — `computeHash` moves**) |
| 36 | ✅ **DONE 2026-07-21** — **PulseDex export mixes analysis scales in `hrv.time`**: added a `windowNote` (+ `units`) disclosing that `rmssd/sdnn/pnn50/hr/meanRR` are whole-record while `lnRMSSD` is the representative 5-min epoch median (`cRm = longRec ? dispRm : rm`), mirroring the ECGDex precedent. Additive/MINOR; synthetic golden regenerated (2 fields moved, no numeric drift) so the `env.equiv.pulsedex` leg now pins the note; real corpus fixtures gain it at release | 3.5 | 1 bundle · **fixtures MOVE** · MINOR |
| 37 | ✅ **DONE 2026-07-21** — **`clock.js` out-of-range component rolling**: `Date.UTC` silently rolled `2026-13-45 25:99` onto a plausible WRONG instant. New `_ckMk` builds tMs only if the date round-trips (real month + calendar day, rejects Feb 30 / Apr 31) and the time is 0–23:0–59:0–59.0–999 — else honest null (Clock §2.6); the ONE legitimate overflow, ISO end-of-day `24:00:00`, normalizes to next-day 00:00 (NO bare `h>23` guard, as the finding warned). All 7 `parseTimestamp` paths routed through it. **Contract AMENDED** in `CLAUDE.md` §🔒 (new step 7) + a §12.3 known-answer gate (12 assertions). Shared spine → all bundles re-stamped; valid stamps parse identically so every fixture reproduces byte-identical (verify-manifest 0 drift) | 12.3 | **shared spine — all 10 bundles, SERIALIZE** |
| 38 | ✅ **DONE 2026-07-21** — **Cross-night bootstrap LCG overflows 2^53**: `Math.imul(seed, 1103515245)` replaces the bare `*` (which reached ~2.3e18 ≫ 2^53, rounding away the low bits the `& 0x7fffffff` keeps) in all five `*-cross.js` `bootstrapDeltaCI` clones (PR #319) **and now `event-coupling.js:447`** — the deferred locus. Its `selfTest` broke on the corrected sequence because `Aall` could draw into the final-window zone (span-end overrun → `excluded=1`); hardened sequence-agnostic by drawing within `[0, SPAN − window]` so coverage is the sole exclusion under test (selfTest 35/0). §9.5 source-scan now PINS all six sources incl. event-coupling.js (13/13). LCG is `selfTest`-only → production `coupling()` byte-identical; Integrator/OverDex re-bundled (they inline it), Integrator fixture `verifiedUnder` re-verified vs corpus. The five cross clones' real n≥7 crossNight fixtures were re-verified vs the corpus in PR #322. | 9.5 | 6 sources · selfTest-only, no export moved |
| 39 | ✅ **DONE 2026-07-21** — **`hrvStability` short trailing group**: each `hrvStability.series` point now carries its epoch count `n`, so a 3-of-6-epoch trailing window is visible instead of silently equal-weighted (slope fit unchanged — real-corpus effect immaterial). `ECGDSP.hrvStability` exposed + a `[6,6,6,3]` known-answer gate. Both committed ECGDex fixtures are short (`hrvStab=null`) so they reproduce byte-identical; real nocturnal nights gain `n` (owner corpus re-verify at release) | 4.5 | ride another ECGDex re-bundle |
| 40 | **`parseNutrition`: no DMY lock; date-only exports drop EVERY row** | 5.5 | 1 bundle |
| 41 | **MotionDex `toG` fail-open unit handling** | 7.9 | ride #14 |
| 42 | ✅ **DONE 2026-07-21** — **`reconstructEventTMs` single-day roll**: documented that `prevTMs` is pinned to `t0Ms` *on purpose* — an order-independent anchor, exact for the ≤24 h node-export domain — so it is never "fixed" into a stateful roll, and flagged the latent >24 h t-only day-unknown limit (modern emitters carry absolute `tMs`, returned before any roll, so it does not bite). No behavior change; Integrator + OverDex re-bundled, `integrator_tch_golden` reproduces | 8.2 | doc + optional 1 bundle |
| 43 | ✅ **DONE 2026-07-20** — **OxyDex profile elevation copy + dead `pd_elev` disclosure**: `upSpo2Adj()` silently lowered every SpO₂ verdict threshold while the only disclosure wrote to a non-existent DOM id. Surfaced the norm-shift at the Oxygen KPI via new `spo2ElevNote()` (shown only when the adjustment is non-zero); removed the dead `pd_elev` write. Render-only, `computeHash` stable (export-inert — no fixture movement), OxyDex re-bundled `471bd50fe5bb → 1fa2cb5dd5eb`. The remaining dead `pd_*` panel writes are §13's profile-panel findings, untouched here. **Regression hotfix 2026-07-21:** the `pd_elev` removal also dropped the shared `_elv`/`_adj` locals still used by the `profileElevSub` sub 3 sections down → `profileDerivedUpdate` threw a ReferenceError (swallowed as an optional-module load warning, so CI stayed green); locals re-declared at the surviving use site | 13.3 | render-only |

## Cheapest-first, if you want early wins

**#25** (no app bundle at all) → **#32** (no bundle, no fixtures) → **#8** (two characters) →
**#21** (one line, fixtures proven unmoved) → **#27** (rides another re-bundle).

## Sequencing constraints worth honouring

- **#5 + #6** share the ECGDex parse/timing seam — one re-bundle instead of two.
- **#14's 7.1 + 7.2** are **not** independent: fixing either alone leaves the apnea-typing fabrication in place.
- **#23**'s two halves must land together, or a silent truncation becomes a crash.
- **#33** is cheapest landed **with #26**; **#37** is cheapest landed **before #34**.
- **#38 LAST** within §9 — the only cross-night item that moves committed bytes.
- **#11** and **#37** are the two "announce before you start" items (multi-node / spine serialization).
- **The six hollow gates come before the code they guard** (see the structural finding above).

---

# What this audit did NOT cover

Stated plainly so the green areas are not mistaken for verified ones.

**Not exercised at all**
- **The browser lane.** `Dex-Test-Suite.html?full`, `verify-provenance.html` and every render-coverage
  rig were never opened; all 64 findings were established headlessly in `node:vm`. Any defect living
  **only** in DOM painting, event wiring, iframe boot or CSS is outside this audit — including whether
  the render-layer fixes proposed here actually paint correctly.
- **`capture-host/` (Python).** Untouched. The mutation audit (PR #163, 44 %) and its open gaps
  (`clockcfg` 8 %, `writers` 49 %) remain the live record there.
- **EEGDex** (no implementation yet) and the `licensing/`, `docs/COMPLIANCE/`, `papers/` layers.
- **`tools/release.mjs`, `tools/build.mjs`, `tools/build-core.js` and the changeset machinery** as
  *systems* — no build or regen tool was run (read-only mandate), and **the gate-cost predictions in
  this brief were not verified**.
- **Concurrency / storage lifecycle** beyond §1.11 — IndexedDB, `dex-forget.js`, `entrance-guard.js`,
  multi-tab behaviour.
- **Security, privacy, the no-network invariant** — `no-network.html` was not re-run.
- **Adversarial/malformed binary inputs** — EDF header fuzzing beyond one synthetic probe-off case.

**Covered thinly**
- **OverDex / Data Unifier** — only the emit seam (§10.1).
- **The Integrator's core fusion arithmetic** — the noisy-OR posterior, `effConf`, the Poisson null
  models and the event-coupling surrogate machinery were read but not driven adversarially.
  §§8.1–8.4 are all *ingest and presentation* defects; **the fusion math itself is essentially unaudited.**
- **Cross-night beyond the five statistics in §9** — `mannKendall`, `ols`, `quantile` and the
  envelope's `headline` ranking were not independently verified.
- **GlucoDex's AGP/MODD/CONGA/GRADE estimators** — the grid, sessions and event stamping were audited,
  not the estimators.
- **`docs/` and `briefs/` as a corpus** — only the specific stale statements the findings landed on
  were corrected.

---

# Done when

- Each punch-list item is either **executed** (its own gated change, one at a time, with the gates
  named in its Size column re-run green) or carries an **explicit park reason** in this brief.
- The **six hollow gates** are replaced with both-direction-verified assertions **before** the code
  they guard is modified.
- Each executed item lands with the gate that would have caught it — per `TEST-AUDIT-FINDINGS`, a fix
  without a both-direction-verified gate is half a fix.
- A follow-up brief captures the residue (house `-FOLLOWUPS` pattern), including the **"does the DONE
  stamp match the code?"** pass this audit recommends and the coverage gaps listed above.
