/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   ECGDex · PERSONALIZATION  (ecgdex-profile.js)
   ────────────────────────────────────────────────────────────────────────
   The same user-profile + hero system as PulseDex, tuned for ECGDex:
     · rMSSD hero (rMSSD headline + subscores + age-relative note)
     · Validated HRV bench (RMSSD/SDNN/SD1/SD2/pNN50), with the experimental QTc, in the secondary hero slot
     · CVHR index (events/h) as a hero subscore, with no risk category (overnight)
     · VO₂max (Uth–Sørensen, HRV-adjusted, altitude-corrected) + body-comp
   Why a profile? HRV / resting-HR / VO₂ norms are age- & sex-dependent —
   the same rMSSD means different things at 25 vs 65. NO BP/vascular fields:
   ECG alone has no pulse wave (brief §6), so we don't pretend to estimate them.
   Exposes window.ECGProfile.  Depends on window.ECGDSP (median/mean/std).
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const KEYS = ['ecgAge', 'ecgSex', 'ecgWeight', 'ecgHeight', 'ecgHRmax', 'ecgRHR', 'ecgVO2', 'ecgElev', 'ecgCPAP'];
  let reRenderFn = null;
  let _dexPanel = null; // handle to the shared DexProfile.renderPanel() instance

  // ─── stats ────────────────────────────────────────────────────────────────────
  const median = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y),
      n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  };

  /* PFN-1 (Shrike 345 A3) · THE WITHIN-NIGHT TREND, AND THE TWO COUNTS BEHIND IT.
     The chip mapped `x.rmssd` straight into `median` with no finite filter. The engine writes NULL
     for an epoch whose rMSSD it refused (`ecgdex-dsp.js:2194`), the `(x, y) => x - y` comparator
     sorts a null as 0, and the even-length branch AVERAGES two middle values — so one refused epoch
     could halve the late median and publish `↘ HRV declining` in the `bad` colour out of an epoch
     that measured nothing. The counts never reached the surface either.
     §∅ · REDUCED COVERAGE ANNOTATES, A DISCONTINUITY REFUSES (owner ruling 2026-09-17). Refused
     epochs are coverage, so the ratio stands and the chip names both n. Below two measured epochs in
     either third there is no median to compare, and the answer is null with a named reason. */
  const EC_TREND_MIN_EPOCHS = 2;
  function hrvTrend(epochs) {
    const w = epochs || [];
    const fin = (xs) => xs.map((x) => (x ? x.rmssd : null)).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (w.length < 6) return { ratio: null, reason: 'too-few-epochs', nEarly: 0, nLate: 0 };
    const t = Math.floor(w.length / 3);
    const early = fin(w.slice(0, t)),
      late = fin(w.slice(-t));
    if (early.length < EC_TREND_MIN_EPOCHS || late.length < EC_TREND_MIN_EPOCHS) return { ratio: null, reason: 'too-few-measured-epochs', nEarly: early.length, nLate: late.length };
    const eMed = median(early),
      lMed = median(late);
    if (!(eMed > 0)) return { ratio: null, reason: 'early-median-not-positive', nEarly: early.length, nLate: late.length };
    return { ratio: lMed / eMed, reason: null, nEarly: early.length, nLate: late.length };
  }

  // ─── profile read / persistence — thin wrapper over the shared DexProfile engine ──
  // Storage, identity and the shared formulas live in dex-profile.js (window.DexProfile,
  // key `tepna_profile`). ECGDex keeps its own DOM panel + node-specific rendering, but
  // the persisted source of truth is the ONE shared record. The DOM `0 = auto` override
  // fields (HRmax / RHR / VO₂) map to the record's manual layer; everything else resolves
  // through the cascade. A DOM-only fallback is retained for defence-in-depth.
  const DP = () => global.DexProfile;
  /* REVIEW EDIT (Heron): one predicate, two readers. The patch wrote the same test in
     `personalize` and in `renderDerived`, so the two surfaces could drift apart under a later
     edit. `ageEntered` means the cascade origin is `you` or `detected`; `pop`, `none` and a
     legacy `_origins: null` all read not entered. It mirrors the export's own `_ent`. */
  const ageEnteredIn = (p) => !!(p._origins && (p._origins.age === 'you' || p._origins.age === 'detected'));
  function getProfile() {
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    if (DP()) {
      const p = DP().get(),
        man = DP().getRecord().manual || {};
      const num = (v) => {
        const n = parseFloat(v);
        return isFinite(n) ? n : 0;
      };
      /* THE ENTRY AND THE DETECTED RATE ARE TWO FIELDS (Tern #25706). One field held both, so the
         rate of the recording before stood in for an entry. It then came before the rate of the open
         recording, and the export called it entered. `rhr` and `vo2gt` hold the manual entry only.
         `rhrDetected` holds a rate from another recording, and `personalize` reads it last.
         Only origin 'detected' counts, so the population default never gets in. */
      const manOr0 = (field) => (num(man[field]) > 0 ? num(man[field]) : 0);
      const _rd = DP().resolve('hrRest');
      // DEEP-AUDIT §19 — carry the CASCADE ORIGIN of every field COMPUTE uses. The values below are
      // still the population priors compute needs (age 42 / 80 kg / 178 cm are what the math runs on),
      // but the export must never present a prior as something the user told us. hrRest/vo2 already
      // honored this via detOr0; age/sex/weight/height/elevation never did. `_origins` is additive —
      // every existing reader of this object is unaffected.
      const org = (f) => {
        try {
          return DP().resolve(f).origin;
        } catch {
          return 'pop';
        }
      };
      return {
        age: clamp(num(p.age) || 42, 12, 95),
        sex: p.sex === 'F' ? 'F' : 'M',
        weight: clamp(num(p.weight) || 80, 30, 250),
        height: clamp(num(p.height) || 178, 120, 230),
        hrmax: num(man.hrMax) > 0 ? num(man.hrMax) : 0,
        rhr: manOr0('hrRest'),
        rhrDetected: _rd.origin === 'detected' && _rd.v > 0 ? _rd.v : 0,
        vo2gt: manOr0('vo2'),
        elev: p.elevation != null && isFinite(num(p.elevation)) ? clamp(num(p.elevation), 0, 6000) : null, // §∅ — absent ≠ sea level
        cpap: p.cpap === 'yes',
        _origins: { age: org('age'), sex: org('sex'), weight: org('weight'), height: org('height'), elevation: org('elevation'), cpap: org('cpap') }
      };
    }
    // legacy DOM fallback (DexProfile not loaded) — and the HEADLESS path, where there is no panel and
    // no record: nothing here was ever "entered", so claim no provenance at all (_origins null ⇒ the
    // export treats every field as not-entered rather than asserting one).
    const v = (id, d) => {
      const e = $(id);
      const n = e ? parseFloat(e.value) : NaN;
      return isFinite(n) ? n : d;
    };
    const sx = $('ecgSex');
    const cp = $('ecgCPAP');
    const _ev = v('ecgElev', null); // §∅ — an empty elevation box is not a measured 0 m
    return {
      age: clamp(v('ecgAge', 42), 12, 95),
      sex: sx ? sx.value : 'M',
      weight: clamp(v('ecgWeight', 80), 30, 250),
      height: clamp(v('ecgHeight', 178), 120, 230),
      hrmax: v('ecgHRmax', 0),
      rhr: v('ecgRHR', 0),
      rhrDetected: 0,
      vo2gt: v('ecgVO2', 0),
      elev: _ev == null ? null : clamp(_ev, 0, 6000),
      cpap: cp ? cp.value === 'yes' : false,
      _origins: null
    };
  }
  function loadProfile() {
    if (DP()) {
      try {
        DP().migrate();
      } catch {}
      const p = DP().get(),
        man = DP().getRecord().manual || {};
      const set = (id, val) => {
        const el = $(id);
        if (el != null && val != null && val !== '') el.value = val;
      };
      set('ecgAge', p.age);
      const sx = $('ecgSex');
      if (sx) sx.value = p.sex === 'F' ? 'F' : 'M';
      set('ecgWeight', p.weight);
      set('ecgHeight', p.height);
      set('ecgHRmax', man.hrMax != null ? man.hrMax : '');
      set('ecgRHR', man.hrRest != null ? man.hrRest : '');
      set('ecgVO2', man.vo2 != null ? man.vo2 : '');
      set('ecgElev', p.elevation != null ? p.elevation : 0);
      const cp = $('ecgCPAP');
      if (cp) cp.value = p.cpap === 'yes' ? 'yes' : 'no';
      return;
    }
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem('ecgdex_profile') || 'null');
    } catch {}
    if (saved)
      KEYS.forEach((k) => {
        const el = $(k);
        if (!el) return;
        if (el.type === 'checkbox') {
          if (saved[k] != null) el.checked = saved[k] === true || saved[k] === 'true';
        } else if (saved[k] != null && saved[k] !== '') el.value = saved[k];
      });
  }
  function saveProfile() {
    if (DP()) {
      const g = (id) => {
        const e = $(id);
        return e ? e.value : '';
      };
      const num = (v) => {
        const n = parseFloat(v);
        return isFinite(n) ? n : null;
      };
      DP().setManual('age', num(g('ecgAge')));
      DP().setManual('sex', g('ecgSex'));
      DP().setManual('weight', num(g('ecgWeight')));
      DP().setManual('height', num(g('ecgHeight')));
      DP().setManual('hrMax', num(g('ecgHRmax')) > 0 ? num(g('ecgHRmax')) : null);
      DP().setManual('hrRest', num(g('ecgRHR')) > 0 ? num(g('ecgRHR')) : null);
      DP().setManual('vo2', num(g('ecgVO2')) > 0 ? num(g('ecgVO2')) : null);
      DP().setManual('elevation', num(g('ecgElev')));
      DP().setManual('cpap', g('ecgCPAP'));
      return;
    }
    const o = {};
    KEYS.forEach((k) => {
      const el = $(k);
      if (!el) return;
      o[k] = el.type === 'checkbox' ? el.checked : el.value;
    });
    try {
      localStorage.setItem('ecgdex_profile', JSON.stringify(o));
    } catch {}
  }

  /* §∅ — AN UNKNOWN ELEVATION IS NOT SEA LEVEL. `null <= 1500` coerces the null to 0 and answers
     1, the very factor a MEASURED coastal night earns. So the record published `altitudeFactor: 1`
     over an elevation nobody entered, and the full-metrics row appended nothing, because it
     annotates only below 1. `dex-profile.js` already resolves an absent elevation to null, and its
     own caption already reads "not set"; this file turned that null back into a number.
     The CORRECTION stays neutral. A factor of 1 is what the math must apply when it holds no
     elevation, because reduced coverage annotates and only a discontinuity refuses (owner ruling
     2026-09-17). What changes is the PUBLISHED factor, now null, so every reader can tell an
     unmeasured elevation from a measured sea-level one.
     The test bank rejected a pin on this input on 2026-08-25 with the words "something there needs
     investigating, not pinning". This is that investigation. */
  function altVO2Factor(elev) {
    if (elev == null || !Number.isFinite(elev)) return null;
    return elev <= 1500 ? 1 : +(1 - (0.0033 * (elev - 1500)) / 100).toFixed(3);
  }
  function vo2Base(rhr, hrmax) {
    return (15.3 * hrmax) / rhr;
  } // Uth–Sørensen 2004
  function vo2Adj(base, lnrm) {
    const d = lnrm - 3.4;
    return base * (1 + Math.max(-0.08, Math.min(0.08, d * 0.1)));
  }

  // ANS age REMOVED 2026-06-23 (BADGE-COVERAGE-AUDIT-FOLLOWUPS R9, external-review WP-A):
  // a population age-regression dressed as a personal autonomic age — removed suite-wide (OxyDex
  // 2026-06-21, PulseDex R1) and already nulled in the node-export. The ansAge() composite + all
  // three ECGDex surfaces (KPI tile, full-metrics row, profile lbl_ecgAge annotation) are deleted.
  // Do not reinstate.
  /* HRV Score REMOVED 2026-12-22 (owner, #19924): a fitted line on rMSSD with no source. Do not bring
     it back. The hero shows rMSSD.
     The limit below GRADES nothing above it: sinus rhythm gives no rMSSD over 250 ms, so past it the
     input is artifact or an arrhythmia. The value stays on the page with no colour (10,608.5 ms read
     as the best grade on 2026-09-21). */
  const RMSSD_GRADE_MAX_MS = 250;
  /* Above this share of corrected beats the rMSSD reads replaced intervals, so a colour has no support.
     PpgDex uses the same limit (#20243). */
  const RMSSD_GRADE_MAX_CORR_PCT = 20;
  /* The one grade of an rMSSD on this page: a class, or the named reason for no class. The hero, the
     tile, the two table rows (rMSSD and ln rMSSD) and the bench card all call it. Pure, so a test can
     call it. No entered age means no reference, and no reference means no colour (§∅). */
  function rmssdGrade(rm, r) {
    if (!Number.isFinite(rm)) return { value: null, cls: 'neutral', tier: 'No value for rMSSD' };
    const none = (why) => ({ value: rm, cls: 'neutral', tier: 'Not graded · ' + why });
    if (r.hrvLowConfidence) return { value: rm, cls: 'neutral', tier: 'Low confidence · ' + r.hrvLowConfidenceReason };
    if (r.tier === 'ultra-short' || r.tier === 'insufficient') return none('needs ≥5 min');
    if (!Number.isFinite(r.correctionRate)) return none('correction rate not known');
    if (r.correctionRate > RMSSD_GRADE_MAX_CORR_PCT) return none('correction rate ' + r.correctionRate + ' %, above ' + RMSSD_GRADE_MAX_CORR_PCT + ' %');
    if (rm > RMSSD_GRADE_MAX_MS) return none('rMSSD above ' + RMSSD_GRADE_MAX_MS + ' ms');
    /* NO COLOUR FROM THE AGE VALUE (Tern #25157 section 3). `expRmssd` is a line that the app fitted,
       with no source. The class is neutral on each arm; the last arm names the estimate, and
       `estimate` tells the hero that the value passed each hold above. */
    if (!r.ageEntered || !(r.expRmssd > 0)) return none('no age entered');
    return { value: rm, cls: 'neutral', tier: 'App estimate ~' + r.expRmssd + ' ms · not graded', estimate: r.expRmssd };
  }
  /* The one grade of an SDNN on this page: from 50 ms ok, from 30 ms warn. The hero, the bench card, the
     tile and the table row call it. The limits are display conventions with no source. An absent SDNN or a
     record under 5 min, or with no known length, has no grade (§∅). */
  function sdnnGrade(sd, r) {
    if (!Number.isFinite(sd) || r.tier === 'ultra-short' || r.tier === 'insufficient' || r.hrvLowConfidence) return 'neutral';
    return sd >= 50 ? 'ok' : sd >= 30 ? 'warn' : 'bad';
  }
  // age-expected rMSSD (ms) — declines ~with age (Umetani 1998 / Nunan 2010 trend)
  function expectedRmssd(age) {
    return Math.max(12, Math.round(58 * Math.exp(-0.018 * (age - 20))));
  }
  /* A MEAN RATE IS NOT A RESTING RATE (Tern #19431 PPG-2, #25706). The rule of `restingHold` in
     ppgdex-profile.js: a record gives a resting rate only with 5 minutes or more, no low-confidence
     flag, and a rate from 40 to 100 bpm. A walk gives none either: the 8 bpm is the step from sleep to
     awake, and a walk has no sleep floor (#25755). `ambulatory: null` means that no motion stream
     reported, and it does not hold the record. The answer is the reason of the refusal, or null. */
  function restingHold(r, rate) {
    if (!(r.durSec >= 300)) return 'record under 5 min';
    if (r.hrvLowConfidence) return 'low-confidence record';
    if (r.ambulatory === true) return 'record of a walk';
    if (!(rate >= 40 && rate <= 100)) return 'rate outside 40 to 100 bpm';
    return null;
  }
  function expectedRHR(age) {
    return Math.round(60 + Math.max(0, age - 30) * 0.12);
  }

  /* RETIRED 2026-07-31 — `apneaRisk` and `estAHI` both mapped the CVHR index onto AHI clinical
     severity (ECGDEX-CARDIOPULMONARY-COUPLING §7/§9.5, executed §10).

     Both rested on one unmeasured assumption: that `cvhrIndex` tracks apnea burden closely enough
     to carry AHI's cut-points (5/15/30) and AHI's words. §9 measured it against device-scored
     residual AHI over 39 paired nights and it does not — **r = −0.151, p = 0.36**, no correlation
     at all. `estAHI` was the starker of the two: `value` was literally `Math.round(cvhrIndex)`,
     re-labelled "/h", wrapped in an invented ±30 % range and a severity band. That is not an
     estimate of AHI; it is one number wearing another number's name and units.

     What replaced them: NOTHING, deliberately. The one thing that DID validate on this corpus is
     `cpc.hfcPct` (r = −0.408, p = 0.009 — §9.2), and a single validated correlate is still not an
     AHI estimate, so promoting it into this slot would repeat the error with better inputs. The
     honest surface is the measured quantity under its own name: `cvhrIndex` (events/h of
     cyclic variation) and `cpcHfc`, each badged for what it is. A device-scored `residualAHI` from
     CPAPDex remains the only real AHI in the bus, and the Integrator already prefers it.

     Do NOT reintroduce either without a model VALIDATED against a scored label — per CLAUDE.md §📚,
     a literature correlation is not a licence to badge, and it was never the missing ingredient
     here: this suite's own corpus refutes the link. Gate: `ECGDex retires the AHI-labelled proxies`
     in tests/dex-tests.js. */

  // ════════════════════════════════════════════════════════════════════════
  //  PERSONALIZE — derive person-specific values and attach to result r
  // ════════════════════════════════════════════════════════════════════════
  function personalize(r) {
    const p = getProfile();
    const tanaka = Math.round(208 - 0.7 * p.age);
    // resting HR: overnight = nocturnal floor (p5 of epoch HR) + 8 (awake est); short = measured
    /* PFN-1 (Shrike 345 B2) · THE FLOOR NAMES THE EPOCHS IT STANDS ON.
       Two things sat here. The p5 mapped `e.hr` with no finite filter, and an epoch whose HR the
       engine refused sorts as 0 under `(a, b) => a - b` — at a 5 % index one refused epoch IS the
       answer, so the floor could read 0 and the awake estimate 8. And the count never reached a
       surface: the floor feeds the shared DETECTED tier and the Rest HR tile, and both published it
       with no population. The `>= 3` floor now applies to the MEASURED epochs, not to the list. */
    let hrFloor = null,
      hrFloorN = 0,
      autoRHR = Number.isFinite(r.hr) ? Math.round(r.hr) : null;
    if (r.longRec && r.epochs) {
      const hrs = r.epochs
        .map((e) => (e ? e.hr : null))
        .filter((v) => typeof v === 'number' && Number.isFinite(v))
        .sort((a, b) => a - b);
      hrFloorN = hrs.length;
      if (hrs.length >= 3) {
        hrFloor = Math.round(hrs[Math.floor(hrs.length * 0.05)]);
        autoRHR = hrFloor + 8;
      }
    }
    /* THE ORDER OF THE RATE: the entry, then this recording, then a detected rate, then the held
       rate of this recording. A held rate is the floor plus 8 ('floor-held') or the mean of the record
       ('session-mean'). Neither one is a resting rate, and `rhrBasis` says so to each surface. */
    const rhrHold = autoRHR == null ? null : restingHold(r, autoRHR);
    const rhrBasis = p.rhr > 0 ? 'profile' : autoRHR != null && !rhrHold ? 'record' : p.rhrDetected > 0 ? 'detected' : hrFloor != null ? 'floor-held' : autoRHR != null ? 'session-mean' : null;
    const rhrEff = rhrBasis === 'profile' ? p.rhr : rhrBasis === 'detected' ? p.rhrDetected : autoRHR;
    /* PFN-1 (Shrike 345 B1) · THE MARGIN TEST CANNOT RUN WITHOUT A RESTING HR, AND IT SAYS SO.
       The guard read `p.hrmax > rhrEff + 45`, and `null + 45` is 45 — so with no resting HR at all
       the margin leg tested an entry against a number nobody measured, and it waved through
       anything over 45. The entry still stands on the `>= 140` floor, which is the only leg a
       missing resting HR leaves testable; what changes is that the margin no longer runs against a
       fabricated 45, and `hrmaxMarginChecked` states whether it ran. The sibling
       `hrvdex-profile.js:83` carries the same `!= null` leg. */
    const hrmaxMarginChecked = rhrEff != null;
    const hrmaxValid = p.hrmax > 0 && p.hrmax >= 140 && (!hrmaxMarginChecked || p.hrmax > rhrEff + 45);
    const hrmaxEff = hrmaxValid ? Math.round(p.hrmax) : tanaka;
    const altF = altVO2Factor(p.elev);
    // The math applies a neutral 1 when nobody entered an elevation. `altFactor` below publishes
    // the null, so a reader never takes an unmeasured elevation for a measured sea-level one.
    const altApplied = altF == null ? 1 : altF;
    /* ∅ AN ABSENT rMSSD CANNOT CARRY AN HRV MODULATION, AND THE FLOOR HID THAT.
       `Math.max(1, null)` is 1, so `lnrm` read exactly 0 and `vo2Adj` applied its whole minus
       8 per cent arm to a night that measured no rMSSD: against a 50.0 base the card published
       46.0 under a badge. `Math.max(1, undefined)` is NaN instead, and NaN passes every
       `!= null` test downstream. The floor itself is sound for every FINITE input, because
       `vo2Adj` clamps `d * 0.1` at minus 0.08 and ln of any value at or below 1 clamps there
       anyway. So absence is the only input it mishandles, and absence is the only thing guarded
       here. The same statement also read an absent HR as a resting HR of 0 through
       `Math.round(null)`, which `rhrEff` then divided into, so `vo2Base` answered Infinity.
       Two roads already carry these refusals: `pulsedex-app.js` (pinned in the suite) and
       `ppgdex-profile.js`. This was the third road, and the only unguarded one. */
    const rmOk = Number.isFinite(r.dispRm);
    const lnrm = rmOk ? Math.log(Math.max(1, r.dispRm)) : null;
    const vo2b = rhrEff > 0 ? +(vo2Base(rhrEff, hrmaxEff) * altApplied).toFixed(1) : null;
    const vo2a = lnrm == null || vo2b == null ? null : +vo2Adj(vo2b, lnrm).toFixed(1);
    // ANS age removed (WP-A) — no longer computed; export keeps ansAge:null for back-compat.
    // apneaRisk + estAHI RETIRED 2026-07-31 (see the note above apneaRisk). The AMBULATORY veto
    // they carried is not lost — it lives where the underlying index is computed, and `cvhrIndex`
    // is still withheld under exercise by the same `reportable:false` path in ecgdex-dsp.js.

    Object.assign(r, {
      profile: p,
      tanaka,
      hrFloor,
      /* PFN-1 · the measured epoch HRs the p5 floor was taken over, 0 when none were. */
      hrFloorEpochs: hrFloorN,
      /* Card 25 (Tern #25122) · true when the resting HR is the night floor plus 8. The 8 is an
         assumption of the app, so the surfaces print the measured floor and not the sum. */
      rhrFromFloor: hrFloor != null && (rhrBasis === 'record' || rhrBasis === 'floor-held'),
      /* A walk is no night, so its floor has the shorter name (Tern #25706, point 6). */
      hrFloorName: r.ambulatory === true ? 'HR floor' : 'Night HR floor',
      rhrBasis,
      rhrHoldReason: rhrBasis === 'profile' ? null : rhrHold,
      autoRHR,
      rhrEff,
      hrmaxEff,
      hrmaxRejected: p.hrmax > 0 && !hrmaxValid,
      /* PFN-1 · false means no resting HR existed, so the 45 bpm margin leg never ran. */
      hrmaxMarginChecked,
      altFactor: altF,
      vo2base: vo2b,
      vo2adj: vo2a,
      /* ∅ The estimate is HRmax / resting HR. With no entered HRmax and no entered age, its HRmax is
         the one of the population prior (age 42), so the figure describes nobody in particular. The
         number stays in the export beside `assumedDefaults`; a card draws it only when this is true. */
      vo2Personal: hrmaxValid || ageEnteredIn(p),
      vo2gt: p.vo2gt > 0 ? p.vo2gt : null,
      /* ∅ — A PRIOR IS NOT AN ENTERED AGE (residue 2026-11-16-the-profile-card-grades-against-a-
         prior-only-the-export-discloses). `getProfile` clamps an absent age to 42, so `expectedRmssd`
         and `expectedRHR` always answer a number, and every card below graded the reader against age
         42 while the export already filed it under `assumedDefaults`. The predicate is the export's
         own (`_ent` in ecgdex-app.js): entered means origin `you` or `detected`; `pop`, `none` and the
         legacy `_origins: null` all read not entered. The priors themselves stay in the export. */
      ageEntered: ageEnteredIn(p),
      expRmssd: expectedRmssd(p.age),
      expRHR: expectedRHR(p.age)
    });
    // Cross-node handoff: publish this recording's DETECTED physiology to the shared
    // detected tier (NOT the manual identity). Lights up the cascade's middle tier in
    // the unified panel and lets other Dexes see ECG's resting-HR/VO₂ — without an
    // estimate ever masquerading as a user-entered value.
    if (DP()) {
      try {
        var _det = {
          /* An estimate over an assumed age is not a detection of this person. */
          /* A held recording hands on neither value. `prefillFrom` skips a null, so the older rate stays. */
          vo2: r.vo2Personal && !rhrHold && rhrBasis !== 'detected' ? vo2a : null,
          hrRest: rhrHold ? null : autoRHR,
          /* PFN-1 (Shrike 345 B2) · the note names the population of the p5. */
          _note: rhrHold
            ? 'ECGDex · no resting HR from this record: ' + rhrHold
            : hrFloor != null
              ? 'ECGDex long record · resting HR from the HR floor (p5 of ' + hrFloorN + ' measured epoch HRs, + 8 awake)'
              : 'ECGDex · resting HR is the mean HR of the record'
        };
        if (hrFloor != null && !rhrHold) _det._floor = hrFloor;
        DP().setDetected(_det);
        DP().prefillFrom(_det);
        if (_dexPanel) _dexPanel.refresh();
      } catch {}
    }
    return r;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  HERO — rMSSD + subscores + age-relative note
  // ════════════════════════════════════════════════════════════════════════
  function renderHero(r) {
    const wrap = $('heroWrap');
    if (!wrap) return;
    const p = r.profile;
    const hero = rmssdGrade(r.dispRm, r);
    const css = hero.cls === 'ok' ? 'var(--status-ok)' : hero.cls === 'warn' ? 'var(--status-caution)' : hero.cls === 'bad' ? 'var(--status-concern)' : 'var(--text3)';
    const shown = hero.value == null ? '—' : hero.value.toFixed(0) + ' ms';

    // age-relative HRV note — the personalization payoff, and ONLY over an age the user entered (§∅).
    // An absent age is the population 42 (getProfile clamps it), so the sentence called that 42 "your
    // age" over a person who typed nothing — the very substitution the export calls assumedDefaults.
    /* REVIEW EDIT (Heron): a blank note is not a disclosure. Over an unentered age the hero says
       so, in the words the detail rows below already use. */
    let ageNote = 'No age entered, so this card shows no age-relative HRV comparison.';
    if (r.ageEntered) {
      /* The measured value and the app estimate only: the note places the value neither above nor
         below the estimate. A hold of `rmssdGrade` prints its reason. */
      if (hero.estimate == null) ageNote = hero.tier + '.';
      else ageNote = `rMSSD ${r.dispRm} ms. The app estimate for age ${p.age} is ~${hero.estimate} ms.`;
    }
    /* The apnea clauses that stood here ("flags moderate sleep-apnea risk", "therapy isn't fully
       controlling events") were all gated on `apneaRisk.sev`, i.e. on CVHR crossing AHI's
       cut-points — the mapping §9 refuted. They are removed rather than reworded: every branch made
       a clinical claim the index does not support, and there is no threshold on `cvhrIndex` this
       corpus licenses. `cvhrIndex` still renders as itself in the subscore below. */

    if (r.hrvLowConfidence) ageNote = 'The beats under this value are in doubt, so this card compares it with no norm.';

    /* The badge reads the name alone: the name with the count of epochs is no registry label. */
    const floorName = r.hrFloorName || 'Night HR floor';
    const subs = [
      { v: r.dispSd, fmt: (v) => v.toFixed(0), label: 'SDNN', cls: (v) => sdnnGrade(v, r) },
      /* PFN-1 (Shrike 345 B2) · when the resting HR came from the nocturnal floor, the label names
         the epochs behind it; an entered or awake-measured value needs no such count. */
      /* Card 25 (Tern #25122) · the floor is a measured value and has its own name. It gets no
         colour: the age norm is a norm of the resting HR when awake, and the floor is not that. */
      r.rhrFromFloor
        ? { v: r.hrFloor, fmt: (v) => v.toFixed(0), badge: floorName, label: floorName + ' · p5 of ' + r.hrFloorEpochs, cls: () => 'neutral' }
        : {
            v: r.rhrEff,
            fmt: (v) => v.toFixed(0),
            badge: 'Rest HR',
            // A rate that this recording did not give names its source (Tern #25706).
            label: r.rhrBasis === 'detected' ? 'Rest HR · earlier recording' : r.rhrBasis === 'session-mean' ? 'Session mean HR' : 'Rest HR',
            // No colour from the age estimate of the app: it has no source (Tern #25230 section 2).
            cls: () => 'neutral'
          },
      /* Label was 'Apnea/h' with a severity colour from `apneaRisk` — both asserted these events ARE
         apneas at AHI's thresholds. Now 'CVHR/h', the quantity actually computed, and `neutral`:
         colouring it would need a validated cut-point, which is exactly what §9 could not find. */
      r.longRec && !r.ambulatory
        ? { v: r.cvhr.index, fmt: (v) => v.toFixed(0), label: 'CVHR/h', cls: () => 'neutral' }
        : { v: r.dfa1, fmt: (v) => (v == null ? '—' : v.toFixed(2)), label: 'DFA α1', cls: (v) => (v == null ? 'neutral' : v >= 0.9 && v <= 1.2 ? 'ok' : 'warn') }
    ];
    if (r.hrvLowConfidence) for (const s of subs) s.cls = () => 'neutral';
    let subsHtml = '';
    subs.forEach((s) => {
      if (s.v == null || (typeof s.v === 'number' && isNaN(s.v))) return;
      subsHtml += `<div class="readiness-subscore">${typeof evBadge === 'function' ? evBadge(/** @type {any} */ (s).badge || s.label) : ''}<div class="rs-val ${s.cls(s.v)}">${s.fmt(s.v)}</div><div class="rs-label">${s.label}</div></div>`;
    });

    // trend chip from epoch rMSSD (within-night)
    let chips = '';
    {
      /* PFN-1 (Shrike 345 A3) · the chip states the two populations it compared. */
      const tr = hrvTrend(r.epochs);
      if (tr.ratio != null && !r.hrvLowConfidence) {
        const mom = tr.ratio;
        /* The limits 1.05 and 0.9 have no source, so the chip states a direction and gives no grade. */
        const a = mom > 1.05 ? '↗' : mom > 0.9 ? '→' : '↘';
        chips += `<div class="readiness-zone-chip neutral">${typeof evBadge === 'function' ? evBadge('rMSSD') : ''}${a} HRV ${mom > 1.05 ? 'recovering' : mom > 0.9 ? 'steady' : 'declining'} ${r.ambulatory === true ? 'across the record' : 'overnight'} <span class="rs-label">(n ${tr.nEarly}→${tr.nLate} epochs)</span></div>`;
      }
    }
    /* The "Apnea risk · <category>" chip was the most directive surface of all — it put a severity
       colour and an OSA category on the hero. Removed with `apneaRisk` (§10); the CVHR/h subscore
       carries the measured quantity instead. */
    // Signal quality describes the DATA, not the HRV, so it stands in the hero's top-right corner
    // and not between the chips.
    const qOk = Number.isFinite(r.analyzablePct);
    const qCls = !qOk ? 'neutral' : r.analyzablePct >= 90 ? 'ok' : r.analyzablePct >= 75 ? 'warn' : 'bad';
    const qualBadge = `<div class="readiness-quality-badge ${qCls}" title="Signal quality — % of the record above the per-beat SQI threshold">${typeof evBadge === 'function' ? evBadge('% Analyzable') : ''}📡 ${qOk ? r.analyzablePct + '% analyzable' : 'analyzable share not measured'}</div>`;

    wrap.classList.add('show');
    wrap.innerHTML =
      `<div class="readiness-hero" style="--readiness-color:${css}">` +
      qualBadge +
      `<div class="readiness-hero-label">${typeof evBadge === 'function' ? evBadge('rMSSD') : ''}rMSSD</div>` +
      `<div class="readiness-date-badge">${r.source === 'synthetic' ? 'synthetic' : 'recorded'} · ${r.durMin >= 90 ? (r.durSec / 3600).toFixed(1) + (r.ambulatory === true ? ' h ambulatory' : ' h overnight') : r.durMin + ' min'}</div>` +
      `<div class="readiness-score" style="color:${css}">${shown}</div>` +
      `<div class="readiness-tier">${hero.tier}</div>` +
      (subsHtml ? `<div class="readiness-scores-grid">${subsHtml}</div>` : '') +
      `<div class="readiness-note">${ageNote}</div>` +
      (chips ? `<div class="readiness-zones">${chips}</div>` : '') +
      `</div>`;

    // sidebar mirror
    const srbScore = $('srbScore'),
      srbNote = $('srbNote'),
      srb = $('sidebarReadinessBadge');
    if (srbScore) {
      srbScore.textContent = shown;
      srbScore.style.setProperty('--srb-color', css);
    }
    if (srbNote) srbNote.textContent = hero.tier.split(' · ')[0];
    const srbLabel = $('srbLabel');
    if (srbLabel) srbLabel.innerHTML = (typeof evBadge === 'function' ? evBadge('rMSSD') : '') + 'rMSSD';
    if (srb) srb.style.display = 'flex';
  }

  // ── Projected ANS Age card REMOVED 2026-06-21 (external-review WP-A): a population
  //    age regression. VO₂ (research depth) + apnea-risk screen remain in the dashboard.

  // ── SECONDARY HERO: VALIDATED HRV BENCH (time-domain + Poincaré) ─────────────────
  //    Fills the #heroTop secondary slot (vacated by the removed ANS-age card) with
  //    the node's validated HRV bench — RMSSD/SDNN/SD1/SD2/pNN50/QTc. Reuses the
  //    .proj-card heroTop styling; no new CSS needed beyond the shared vocabulary.
  function renderHrvBench(r) {
    const top = $('heroTop');
    if (!top || !r) return;
    let host = $('heroBenchEcg');
    if (!host) {
      host = document.createElement('div');
      host.id = 'heroBenchEcg';
      host.className = 'proj-grid';
      top.appendChild(host);
    }
    const rm = r.dispRm,
      sd = r.dispSd,
      sd1 = r.sd1,
      sd2 = r.sd2,
      pn = r.longRec ? r.dispPn : r.pnn50;
    const qtc = r.morph && r.morph.delin && r.morph.delin.valid ? r.morph.delin.qtcBazett : null;
    /* The card takes its class from the one grading function, so it cannot disagree with the hero,
       the tile or the table row. With no class the card keeps its own border and the value keeps the
       body colour, and the unit line names the reason (an absent rMSSD is not a bad one, §∅). */
    const grade = rmssdGrade(rm, r);
    const word = { ok: 'good', warn: 'warn', bad: 'bad' }[grade.cls];
    const sev = word ? 'proj-' + word : '';
    const vc = word ? 'proj-val-' + word : '';
    const eb = (l) => (typeof evBadge === 'function' ? evBadge(l) : '');
    const f = (lbl, sub, val, unit, cls) =>
      `<div class="proj-factor"><span>${eb(lbl)}${lbl} <span style="opacity:.55">${sub}</span></span><span class="pf-val cv-${cls}">${val != null && !isNaN(val) ? val + ' ' + unit : '—'}</span></div>`;
    const st = (lbl, val, unit, cls) =>
      `<div class="proj-stat ps-${cls}"><span class="ps-label">${eb(lbl)}${lbl}</span><span class="ps-val">${val != null && !isNaN(val) ? val : '—'}<span class="ps-unit">${unit}</span></span></div>`;
    host.innerHTML =
      `<div class="proj-card ${sev}">` +
      `<div class="proj-header"><span class="proj-icon">💓</span><span class="proj-title">HRV Bench · Time-Domain</span>` +
      `<span class="proj-badge proj-good">validated</span></div>` +
      `<div class="proj-main"><div class="proj-value ${vc}">${rm != null && !isNaN(rm) ? rm : '—'}</div><div class="proj-unit">ms · ${eb('rMSSD')}rMSSD (vagal tone) · ${grade.tier}</div></div>` +
      /* SD1, SD2 and pNN50 take no colour (Tern #25706, points 4 and 5). Their limits had no source, the
         table used other limits, and an absent value fell to `bad`. */
      `<div class="proj-waterfall">` +
      f('SDNN', 'norm 50–100 ms', sd, 'ms', sdnnGrade(sd, r).replace('ok', 'good')) +
      f('SD1', 'Poincaré short-axis', sd1 != null ? sd1.toFixed(1) : null, 'ms', 'neutral') +
      f('SD2', 'Poincaré long-axis', sd2 != null ? sd2.toFixed(1) : null, 'ms', 'neutral') +
      `</div>` +
      `<div class="proj-extra">` +
      st('pNN50', pn, '%', 'neutral') +
      st('QTc', qtc, 'ms', global.ECGUI.qtcSev(qtc, 450, 470).replace('ok', 'good')) +
      `</div>` +
      `<div class="proj-subline" style="margin-top:auto;opacity:.8">Validated HRV bench — RMSSD · SDNN · Poincaré SD1/SD2 · pNN50 (Task Force 1996). QTc (Bazett) stands beside it as an experimental value: no test holds its QT against expert marks yet.</div>` +
      `</div>`;
  }

  // ── body-composition derivations ─────────────────────────────────────────────────
  function renderProfileDerived() {
    const d = $('profileDerived');
    if (!d) return;
    const p = getProfile();
    // Same predicate as `personalize` (and the export's `_ent`): a prior is disclosed, not presented
    // as a median for an age nobody entered.
    const ageEntered = ageEnteredIn(p);
    // Body-composition formulas delegate to the shared engine (DuBois BSA, Mifflin/
    // Katch RMR, ACSM VO₂ cat) so every node computes them identically; the BSA label
    // shifts Mosteller→DuBois (panel-display only, not exported — brief §3). The
    // node-specific age-relative HRV norms stay local.
    let bmi, bsa, ibw, rmr, rmrF, bmiCat, hrmax;
    if (DP()) {
      const dv = DP().derive(DP().get());
      bmi = dv.bmi;
      bsa = dv.bsa;
      ibw = dv.ibw;
      rmr = dv.rmr;
      rmrF = dv.rmrFormula;
      bmiCat = dv.bmiCat;
      hrmax = dv.hrMax;
    } else {
      bmi = +(p.weight / (p.height / 100) ** 2).toFixed(1);
      bsa = +Math.sqrt((p.height * p.weight) / 3600).toFixed(2);
      ibw = +((p.sex === 'M' ? 50 : 45.5) + 2.3 * (p.height / 2.54 - 60)).toFixed(1);
      rmr = p.sex === 'M' ? Math.round(10 * p.weight + 6.25 * p.height - 5 * p.age + 5) : Math.round(10 * p.weight + 6.25 * p.height - 5 * p.age - 161);
      rmrF = 'Mifflin-St Jeor';
      bmiCat = bmi < 18.5 ? 'Underweight' : bmi < 25 ? 'Normal' : bmi < 30 ? 'Overweight' : 'Obese';
      hrmax = p.hrmax > 0 ? Math.round(p.hrmax) : Math.round(208 - 0.7 * p.age);
    }
    const inch = (p.height / 2.54).toFixed(0);
    const di = (l, v, f) => `<div class="prof-derived-item"><b>${l}</b> ${v}${f ? `<span class="pdi-formula">${f}</span>` : ''}</div>`;
    const grp = (l, items) => `<div class="pd-group"><span class="pd-group-label">${l}</span><div class="pd-group-grid">${items}</div></div>`;
    d.innerHTML =
      grp(
        'Body composition',
        // §∅ — the shared engine refuses a non-positive weight/height (null), so every tile prints an
        // absent value and names the term it needs. `null.toFixed` would otherwise throw mid-render.
        di('BMI', bmi == null ? '— needs weight & height' : bmi.toFixed(1) + ' (' + bmiCat + ')', 'kg ÷ m² = ' + p.weight + ' ÷ ' + (p.height / 100).toFixed(2) + '²') +
          di('IBW', ibw == null ? '— needs height' : ibw.toFixed(1) + ' kg', 'Devine: ' + (p.sex === 'M' ? '50' : '45.5') + ' + 2.3·(' + inch + 'in−60)') +
          di('BSA', bsa == null ? '— needs weight & height' : bsa.toFixed(2) + ' m²', 'DuBois: 0.007184·W^0.425·H^0.725') +
          di('BMR', rmr == null ? '— needs weight & height' : rmr + ' kcal', rmrF)
      ) +
      grp(
        'Age-relative norms',
        di('HRmax', hrmax + ' bpm', p.hrmax > 0 ? 'your entry' : 'Tanaka: 208−0.7·' + p.age) +
          di('Expected rMSSD', expectedRmssd(p.age) + ' ms', ageEntered ? 'age ' + p.age + ' · app estimate' : 'population default, age not entered') +
          di('Expected rest HR', expectedRHR(p.age) + ' bpm', ageEntered ? 'app estimate for the age' : 'population default, age not entered')
      );
  }

  // ── predictive sublabels ─────────────────────────────────────────────────────────
  /* `computeHints()` REMOVED 2026-08-19 (DEAD-FIELD-HINTS-FLEET). It wrote 11 field hints to `lbl_ecg*`
     ids, and `ECGDex.src.html` defines NONE of them — nor any `lbl_` id at all. It was also unreachable
     for a second, stronger reason: it read `$('ecgHeight').value`, and `ecgHeight` does not exist
     either, so the body would have thrown a TypeError had it ever run. Its `if (DP()) return;` guard was
     therefore load-bearing against a CRASH, not merely an early exit for a superseded panel — which is
     why deleting the body is safer than leaving it guarded. The unified panel (`DexProfile`) owns these
     hints now. */

  // ── orchestration entry ──────────────────────────────────────────────────────────
  function render(r) {
    $('heroTop').style.display = 'grid';
    $('sec-profile').style.display = 'block';
    $('profilePanel').style.display = 'block';
    personalize(r);
    renderHero(r);
    renderHrvBench(r);
    if (_dexPanel) _dexPanel.refresh();
    else renderProfileDerived(r);
  }
  function hide() {
    $('heroTop').style.display = 'none';
    $('sec-profile').style.display = 'none';
    $('profilePanel').style.display = 'none';
    const srb = $('sidebarReadinessBadge');
    if (srb) srb.style.display = 'none';
  }

  // ── handlers ─────────────────────────────────────────────────────────────────────
  function onInput(lblId) {
    saveProfile();
    if (lblId) {
      const l = $(lblId);
      if (l) {
        l.textContent = '✓ your value';
        l.classList.remove('est');
      }
    }
    if (reRenderFn) reRenderFn();
  }
  function toggle() {
    const b = $('profileBody'),
      btn = $('profileToggleBtn');
    const open = b.style.display !== 'none';
    b.style.display = open ? 'none' : 'block';
    if (btn) btn.textContent = open ? '▼ expand' : '▲ collapse';
  }
  function init(reRender) {
    reRenderFn = reRender;
    loadProfile();
    if (DP() && DP().renderPanel) {
      _dexPanel = DP().renderPanel({
        node: 'ecgdex',
        mount: 'dexProfilePanel',
        onChange: function () {
          if (reRenderFn) reRenderFn();
        }
      });
    } else {
      renderProfileDerived();
    }
  }

  global.ECGProfile = { init, render, hide, getProfile, personalize, renderHero, renderHrvBench, onInput, toggle, rmssdGrade, sdnnGrade, hrvTrend };
  Object.assign(global, { ecgProfileInput: onInput, ecgProfileToggle: toggle });
})(window);
