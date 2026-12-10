<!--
  WRIST-STAGER-AGREEMENT-2026-11-29-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-11-29 · **Created:** 2026-11-29

**Closing note, 2026-12-10:** `tools/wrist-stage-agreement.mjs` left the repository in unit KL-4c-2 of
`KLIMBAT-STAGERS-2026-12-05-BRIEF.md`. The tool ran the rule stager `ECGDSP.stageSleep` only, and that
stager left ECGDex on the same day. §7 and §8 hold the result of the study. The tool is in the
history of the repository.

**Supersedes:** nothing. Discharges the one remainder of
`MULTI-SENSOR-DERIVATIONS-FOLLOWUPS-2026-07-18-BRIEF.md` §6 — the wrist leg of §2.1.

**Rule 0:** `PpgDex wrist sleep staging stageSleep motion scale threshold argument` →
`MULTI-SENSOR-DERIVATIONS-FOLLOWUPS-2026-07-18-BRIEF.md` §6 ·
`tests/dex-tests.js` `ecgdex-dsp · staging · motion-scale-contract` ·
`MULTI-SENSOR-DERIVATIONS-2026-07-16-BRIEF.md` §refs.

## 1 · The question

`ECGDSP.stageSleep(epochs, motionByTMin)` is the shipped cardiorespiratory stager. It consumes
`tMin`, `hr`, `rmssd`, `lfhf` and a motion map. **A PpgDex epoch already carries all four.** PpgDex
publishes no stages (`sleep` is absent from its export).

So "run the shipped stager on the wrist node" is the obvious next step. §6 measured, on a synthetic,
that the obvious way to wire it **fabricates REM**: the stager's motion veto is the absolute test
`m >= 60`, and PpgDex declares `units: { motionIndex: '0..1' }`, so the veto can never fire.

**This brief measures, on the real corpus, which motion treatment the wrist leg needs — and whether
the wrist leg is worth publishing at all.**

## 2 · What the two motion fields actually are

Read from the code, not from the names. They are **not one quantity on two scales**:

| node | definition | scale |
|---|---|---|
| ECGDex `motionIndex` | `epochMotion`: chest-ACC activity, **night-normalised, median → 0, p95 → 100**, clamped | a position in the night's own motion distribution |
| PpgDex `motionIndex` | mean of `motion.motionAtSec` over the epoch's covered samples | an **absolute** 0..1 activity level |

So the stager's `60` and `35` are **percentile positions, not physical motion**. That is why a
units conversion cannot transfer them: `×100` puts the measured wrist p90 (0.07) at 7, below both
gates, and the veto still never fires.

This makes §6's "option one" (scale the wrist motion to the stager's convention) the structurally
honest reading, and "option two" (an absolute threshold argument on `stageSleep`) the one that needs
a number before it earns a signature change. **Which option ships is the outcome of §4, not an
assumption of it.**

## 3 · The instrument, and what it cannot say

There is no PSG in this corpus, so κ against truth is **not computable**. Chest-vs-wrist agreement is
the only validation instrument available, and §6 names it as such.

🔴 **The chest hypnogram is the COMPARATOR, never ground truth.** It is itself unvalidated against
PSG. Every number below is therefore **concordance between two unvalidated stagers**, and no number
here measures wrist accuracy. A high κ says the two nodes agree; it does not say either one is
right. A low κ does not locate the error on the wrist.

**Corpus:** the trio node-exports already on disk (`uploads/trio/<night>/`), every night carrying
both an `ECGDex_*.node-export.json` and a `PpgDex_*.node-export.json`. The tool reads the exports;
it re-runs no DSP, so it moves no bundle and no `manifestHash`.

**Alignment:** each node's `tMin` is relative to its own `recording.startEpochMs`, so epochs pair on
**absolute floating wall-clock ms** (`startEpochMs + tMin·60000`), nearest match within **±150 s**
(half of the 5-min grid). The tool excludes an unpaired epoch on either side, and counts it.

**Absence (CLAUDE.md §∅).** A wrist epoch whose `motionIndex` is `null` hands the stager `undefined`,
which takes its `m == null` branch — *absence of an observation is not evidence of stillness*. It is
never coerced to `0`. A chest epoch the stager refused (`stage: null`) leaves the agreement
denominator, and the tool counts it separately.

## 4 · THE THREE ARMS — pre-stated, before any run

One arm per motion treatment, each staging the **same** wrist epochs with the **same shipped**
`stageSleep`:

| arm | motion handed to the stager |
|---|---|
| **A · `none`** | `null` — HRV-only. The floor: what the wrist gives with no veto at all. |
| **B · `raw`** | PpgDex `motionIndex` verbatim (0..1). The naive path §6 warns about. |
| **C · `normalised`** | the wrist index put on the stager's own convention — median → 0, p95 → 100, clamped to 0..100, over that night's own measured epochs. |

Arm C's transform **mirrors `epochMotion`'s documented normalisation**; the tool cannot call it,
because `epochMotion` takes raw ACC and the index already holds a computed value. A
known-answer selftest leg.

## 5 · THE DECISION RULE — frozen here, before the data

**H1 — the §6 trap reproduces on real nights.** Arm B reports **more** REM minutes than arm C on
**≥ 2/3** of the paired nights.

**H2 — the normalisation helps.** Pooled Cohen's κ, arm C > arm B.

**H3 — the ship criterion for a PpgDex `sleep` block.** BOTH, on arm C:
- pooled Cohen's κ **≥ 0.40** (Landis–Koch "fair to moderate"), **and**
- the wrist REM share within **[0.5×, 2×]** the chest REM share over the same paired epochs.

**The consequence is pre-committed:**
- **H3 met** → PpgDex publishes stages under arm C, as its own work unit (it moves all six PpgDex
  fixtures). `stageSleep` needs **no signature change**: the normalisation is the caller's.
- **H3 not met** → **PpgDex does not publish stages.** This brief records the number, §6's remainder
  closes as MEASURED-AND-DECLINED, and an unvalidated wrist hypnogram never reaches the bus. A
  node publishing a metric its only available instrument cannot support is the failure this rule
  exists to prevent.
- **H1 met and H3 not met** → the `motion-scale-contract` test keeps its job, and the absolute
  threshold argument on `stageSleep` is **not** built, because nothing would consume it.

**Power floor.** Fewer than **10** paired nights, or fewer than **500** paired epochs, is
`UNDERPOWERED` — not a null result.

## 6 · Instrument

`tools/wrist-stage-agreement.mjs` — reads the trio export tree, emits one `tepna.verdict/1`.

```sh
node tools/wrist-stage-agreement.mjs --selftest           # pure legs, no corpus
node tools/wrist-stage-agreement.mjs --trio <dir>          # the report
node tools/wrist-stage-agreement.mjs --trio <dir> --json    # the verdict object
```

## 7 · Result — 127 nights, 9,998 paired epochs

Run over `uploads/trio`: **127 nights paired, 58 skipped** (43 exported neither node, 10 no ECGDex,
5 no PpgDex), **9,998 paired epochs**. Above the §5 floor of 10 nights / 500 epochs.

| arm | pooled κ | observed agreement | wrist REM | chest REM | wrist REM share | chest REM share |
|---|---|---|---|---|---|---|
| A · `none` | **0.5825** | 75.1 % | 5,160 min | 4,255 min | 10.3 % | 8.3 % |
| B · `raw` | **0.5825** | 75.1 % | 5,160 min | 4,255 min | 10.3 % | 8.3 % |
| C · `normalised` | **0.5589** | 73.2 % | 4,935 min | 4,255 min | 9.9 % | 8.3 % |

### 7.1 · THE VETO CENSUS — the §6 mechanism, measured

Arm B is **bit-identical to arm A**. Two arms reporting the same minutes is also consistent with a
veto that fires and changes nothing, so the tool counts the epochs that reach each gate instead of
deducing it:

| arm | epochs with a motion value | null | reach `m >= 60` (Wake) | reach `m >= 35` (REM veto) |
|---|---|---|---|---|
| A · `none` | 0 | 10,220 | 0 | 0 |
| B · `raw` | **10,084** | 136 | **0** | **0** |
| C · `normalised` | 10,084 | 136 | **1,233** | **2,027** |

🔴 **On the real corpus, 0 of 10,084 wrist epochs carrying a motion value reach either gate.** The
0..1 map is not a weakened veto — it is an **inert** one. Handing PpgDex motion to the shipped stager
verbatim produces an HRV-only hypnogram, whatever the field name promises. §6 measured this on a
synthetic; it is now measured on 127 nights.

### 7.2 · The hypotheses, against the frozen thresholds

| | call | number |
|---|---|---|
| **H1** raw stages more REM than normalised on ≥ 2/3 of nights | **NOT_CONFIRMED** | 28 of 127 nights (0.221 vs floor 0.667) |
| **H2** pooled κ, arm C > arm B | **NOT_CONFIRMED** | 0.5589 vs 0.5825 |
| **H3** ship criterion on arm C | **MET** | κ 0.5589 ≥ 0.40 · REM share ratio 1.185 in [0.5, 2] |

⚠️ **H1's pre-stated measure was the wrong instrument, and this brief records that rather than repairing it.**
It compared REM *minutes*, and the census shows the live veto reassigns mostly **Light** and **Deep**
epochs, not REM. So H1 stands NOT_CONFIRMED as written. The mechanism it was reaching for is
confirmed outright by §7.1 — not by re-reading H1 after the fact.

### 7.3 · Where arm C's κ goes — per-stage, pooled (rows chest, columns wrist)

| chest ↓ | Wake | REM | Light | Deep | recall A → C |
|---|---|---|---|---|---|
| **Wake** (2,014) | 1,028 → **1,184** | 159 → 141 | 652 → 553 | 174 → 136 | **51.1 % → 58.8 %** |
| **REM** (839) | 60 → 83 | 579 → 557 | 192 → 192 | 8 → 7 | 69.0 % → 66.4 % |
| **Light** (5,567) | 134 → **399** | 282 → 277 | 4,855 → 4,630 | 296 → 261 | 87.2 % → 83.2 % |
| **Deep** (1,578) | 4 → **96** | 12 → 12 | 516 → 518 | 1,046 → 952 | **66.3 % → 60.3 %** |

Wrist stage minutes, pooled: Wake **6,130 → 8,810**, REM 5,160 → 4,935, Light 31,075 → 29,465,
Deep 7,620 → 6,780. The chest calls 2,014 Wake epochs — **10,070 min** — so arm C's Wake total moves
*toward* the comparator, not away.

The live veto therefore improves the one stage it exists for (Wake recall 51.1 % → 58.8 %) and pays
for it in **Deep** (66.3 % → 60.3 %, 96 chest-Deep epochs vetoed to Wake) and Light. Pooled κ falls
because **Light is 56 % of the paired epochs**, so the majority class governs a four-class κ
and is a poor single discriminator between these arms.

## 8 · DECISION — ship arm C (owner may overrule; CLAUDE.md §7)

H3 is met, so §5's pre-committed consequence fires: **PpgDex publishes a sleep block**, staged under
**arm C**. Grounds, as measurement and not preference:

1. **Mechanism disqualifies arm B, independent of κ:** 0 of 10,084 epochs reach either gate.
   Publishing it would ship a field whose contract promises an actigraphic veto it provably never
   applies — the §6 trap, shipped.
2. **Arm C is the only arm whose veto is live** (1,233 Wake, 2,027 REM-veto epochs) and it improves
   both things the veto exists for: Wake recall 51.1 % → 58.8 %, and a Wake total that moves toward
   the comparator's 10,070 min.
3. **H2's κ loss is 0.024, and the Light majority carries it.** §7.3 names its real cost:
   wrist movement during deep sleep vetoed to Wake. That is a documented limitation of wrist
   actigraphy, and a measurement to record — not a reason to ship an inert veto.
4. **H2 stands NOT_CONFIRMED.** The arm choice rests on §7.1 and §7.3, not on pooled κ.

🔴 **And no number here is wrist accuracy.** κ 0.5589 is concordance with an unvalidated comparator.
A PpgDex `sleep` block therefore cannot carry a tier above the chest stager's own.

## 9 · What this unit does NOT deliver, and why

**The publication itself is a separate work unit.** This section sizes it; nothing starts it:

- `stageSleep` lives in `ecgdex-dsp.js` and **PpgDex does not carry it**. ECGDex and PpgDex share no
  stager module, so publication needs the function in a module both bundles inline — a **2-bundle
  spine change** (CLAUDE.md §👥.3) that moves `manifestHash` **and** `computeHash` on both nodes and
  owes re-verification of every corpus-backed fixture on each.
- The PpgDex export gains a `sleep` block and `timeseries.sleepStages[]`, which **moves all six
  PpgDex fixtures**.
- `stageSleep` needs **no signature change**. Arm C's normalisation is the **caller's**, so §6's
  "additive threshold argument" is **not owed** — nothing would consume it. §6's option one wins.
- The duplicated normaliser in this tool becomes the shared one at that point; until then the tool's
  copy holds its own known-answer leg as the pin.

Those two serialising constraints, plus the one-open-PR cap, are why this unit ends at the
measurement that gates the publication rather than carrying both.

## Done-when

- [x] The tool lands with its selftest green and its verdict row registered.
- [x] The three arms run over the paired trio nights; §7 carries the numbers with populations.
- [x] H1, H2 and H3 each answered against the frozen thresholds.
- [x] `MULTI-SENSOR-DERIVATIONS-FOLLOWUPS-2026-07-18-BRIEF.md` §6 restamped with the outcome.

## Done-when

- [ ] The tool lands with its selftest green and its verdict row registered.
- [ ] The three arms run over the paired trio nights; §7 carries the numbers with populations.
- [ ] H1, H2 and H3 each answered against the frozen thresholds.
- [ ] `MULTI-SENSOR-DERIVATIONS-FOLLOWUPS-2026-07-18-BRIEF.md` §6 restamped with the outcome.
