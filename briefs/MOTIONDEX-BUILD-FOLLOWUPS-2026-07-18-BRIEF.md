<!--
  MOTIONDEX-BUILD-FOLLOWUPS-2026-07-18-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-08-01 · **Created:** 2026-07-18 · **Follows:** `MOTIONDEX-BUILD-2026-07-17-BRIEF.md` (DONE) · **Closed:** on its own bar — §4 executed, §1/§2/§3 each carry an explicit park reason, §5 is an agenda (now corrected: apnea typing was withdrawn)

# MotionDex — build follow-ups (what shipping the node surfaced)

Spawned per `CLAUDE.md` §📌 after `MOTIONDEX-BUILD-2026-07-17` executed (MotionDex ships, both gate lanes
green). These are the open items its execution surfaced — none block the shipped node; each is its own
scoped work.

## 1 · Render-coverage rig for `MotionDex.html`
The browser lane boots each app bundle in an iframe (render-coverage group) — MotionDex was wired for the
**equiv/DSP** coverage but has **no render-coverage rig** yet, so `motiondex-render.js`'s DOM path
(`renderSummary` → badged KPI grid + position bar) is covered only by the Node-side render smoke, not by a
real booted `MotionDex.html`. Add a MotionDex rig to the Dex-Test-Suite render-coverage set (drive the demo,
assert the KPI grid + `.ev` badges paint, `__rcState` reaches done). Low risk, mirrors the existing rigs.

**⏸ PARKED 2026-08-01, with a reason about the WORK rather than about who is holding it.**

An iframe rig asserts *"the rig booted and something painted"*. `DEEP-SCOUT-HOLLOW-GATES` §RN is the
verdict on that class: it planted 7 render defects — including a ~325× mmol glucose error, a hypoxic 88 %
SpO₂ painted green, and "well controlled" on AHI 40 — and **all 7 shipped green** past exactly this kind
of coverage, because booting is not a value assertion. Six of the seven were eventually closed in the NODE
lane, three of them by **extraction** (`tanakaHRmax` · `hrvRmssdClass` · `oxySpo2NightCV`) and the last one
(2026-08-01) by hoisting ECGScope's axis arithmetic out of a canvas draw. The lesson that wave ends on is
that a rig is worth building only for genuine canvas/SVG *drawing*; for surfaced VALUES, extraction is both
cheaper and stronger.

**MotionDex cannot take that route today**, and that is the substantive blocker: `motiondex-render.js`
exposes **nothing** — it is a page-scoped IIFE with no `window.*` surface, so `renderSummary` is reachable
only through `$('mxKpiGrid')` + `innerHTML`. Its current node-lane coverage is therefore source-text scans
(`env.sources['motiondex-render.js']`), not execution. Closing §1 *properly* means first hoisting the
KPI-classifier arithmetic to exposed pure functions — a `motiondex-render.js` change, hence a MotionDex
re-bundle and fixture re-verification — and only then deciding whether an iframe rig adds anything beyond it.

**So the ordering is: extract first, rig second (or never).** Building the rig now would spend the
browser lane's slowest asset on the weakest assertion available, and would look like coverage while
pinning no number. Re-open as an extraction item, not as a rig item.

*(Disclosure: this session runs headless, so a browser rig is also one I could not execute — but that is
not the reason above. The reason stands independent of who writes it.)*

## 2 · Body-position frame calibration (experimental → measured)
`bodyPosition` classifies supine/prone/lateral/upright from the gravity vector in the **raw device frame**,
so the posture LABEL is a convention, not device-validated — it is correctly tiered **experimental** in
`motiondex-registry.js`. Rocha et al. 2026 [Ro26] reaches per-class F1 0.92–0.95 only *after* a calibration
step (a known-orientation reference epoch or a sensor-mount convention). Add that step + a calibrated
known-answer fixture → lift the position tier to **measured**. Until then the honest tier stands.

## 3 · GYRO / MAGN are parsed but barely consumed
`parseSensorXYZ` + `streamKind*` handle all three IMU channels, but `compute()` uses only the accelerometer
(position/actigraphy/effort); GYRO/MAGN are exposed as stream counts only. A future metric (e.g. rotation-
rate arousal bursts, §Tier-3 of `MULTI-SENSOR-DERIVATIONS`) would consume them — not needed until a
derivation calls for it (do not add a metric with no consumer).

## 4 · The equiv fixture reuses ONE input for both ACC slots
`env.equiv.motiondex` drives `compute({acc, chestAcc: same})` from a single committed synthetic ACC, so the
wrist-vs-chest split (position/actigraphy prefer the chest sensor; effort is chest-only) is exercised but
not *differentiated*. A second committed synthetic with a DISTINCT chest stream (e.g. a lateral-position
wrist + supine chest) would pin the source-selection logic. Adversarial-twin style, input-only.

**✅ §4 EXECUTED 2026-07-21** — realized as a BEHAVIOR gate rather than a committed two-input equiv golden
(the equiv harness feeds one input to both slots via `pairCommitted`; a distinct-stream golden needs
two-input harness plumbing + a new fixture/provenance record — disproportionate for what is a
source-selection assertion). The gate `motiondex-dsp · compute · source-selection` drives a SUPINE+STILL
chest and a LATERAL+MOVING wrist through the real `compute()` and asserts the split directly: `position`
is supine (⇒ read the chest, not the lateral wrist) AND `immobileFrac≈0` (⇒ actigraphy read the moving
wrist, not the still chest) — a single-source impl cannot satisfy both, and a control that swaps the slots
flips both. Node-lane gated (no browser dependency), test-only.

## 5 · The five Integrator-fusion derivation briefs are now UNBLOCKED
MotionDex's export is the prerequisite `MULTI-SENSOR-DERIVATIONS-2026-07-16` §0 named. Its five IMU-dependent
Tier-1/2 items (apnea typing · body-position OSA · sleep staging · RR fusion · motion-gated HRV) can now be
spawned as Integrator-fusion executable briefs that consume `node:"MotionDex"` events + the motion series.
Each is its own gated brief (literature-use policy); this is the agenda, not a commitment.

**⚠ AGENDA CORRECTION 2026-08-01 — one of the five has been WITHDRAWN, not merely deferred.**
**Apnea typing** was executed (`APNEA-TYPING-FUSION-2026-07-18`) and then **retired**
(`INTEGRATOR-APNEA-TYPING-REVIEW-2026-07-22`, DONE 2026-07-31): 26 nights / 172 h of H10 chest ACC against
device-scored AASM events put effort during **central** apnea at **0.99× that night's own baseline** — not
absent, *normal* — so the absolute `EFFORT_FLOOR_G` gate typed 83.5–95.4 % of centrals as OBSTRUCTIVE, and
best achievable discrimination is AUC 0.691 even re-based as a relative measure. `typeApneaByEffort` now
reports chest-ACC **coverage** and asserts no type; `obstructive`/`central` are `null`.

**Corrected 2026-12-19:** the 0.99× describes the seconds after each apnea. In the apnea itself, effort falls to 0.37× in central and 0.46× in obstructive events. The type stays withdrawn, because the two classes separate weakly (`INTEGRATOR-APNEA-TYPING-REVIEW-2026-07-22-BRIEF.md` §8).

This matters to the agenda specifically: MotionDex's effort series is **not** discredited — it is a real
signal and Phase 1 stands untouched — but **an amplitude-derived apnea TYPE is off the table**, and
re-opening it needs a second effort sensor (thorax + abdomen) or a second modality (PAT), not a better
constant. A reader working this list top-down would otherwise rebuild a foundation that has been removed.
The other four items are unaffected.

## Done-when
Each item above is either executed (its own gated change) or carries an explicit park reason. No item blocks
the shipped MotionDex node; this brief only records the agenda.
