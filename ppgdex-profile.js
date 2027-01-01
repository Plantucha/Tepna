/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   PpgDex · PERSONALIZATION  (ppgdex-profile.js)
   ────────────────────────────────────────────────────────────────────────
   The rMSSD headline and its age comparison, from PPI-derived HRV. The HRV
   Score and the ANS age left this node (board #19924). The perfusion index
   is one of the values beside the headline.
   No BP/PTT fields — single-site wrist PPG cannot estimate them; that fusion
   lives in the Integrator (wrist⟷fingertip PTT). Exposes window.PPGProfile.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  /* The site word this module's hero badge prints (#9465). It delegates to `PPGDSP.deviceIdentity`,
     the ONE place the PpgDex surfaces may ask who recorded a session, and it re-derives nothing.
     The DSP is looked up through `global` at CALL time and guarded: this module is co-loaded into
     realms that do not carry ppgdex-dsp.js, where an unguarded alias would throw at module
     evaluation (CLAUDE.md §3). The fallback reads the record's own `site`, and an absent site says
     so — a badge never prints a default limb. */
  function _siteBadge(r) {
    const dsp = global.PPGDSP;
    const id = dsp && typeof dsp.deviceIdentity === 'function' ? dsp.deviceIdentity(r) : null;
    const site = id ? id.site : r && r.site;
    return site ? String(site).replace(/-/g, ' ') + ' PPG' : 'PPG, site unknown';
  }
  ('use strict');
  const $ = (id) => document.getElementById(id);
  const KEYS = ['ppgAge', 'ppgSex', 'ppgWeight', 'ppgHeight', 'ppgHRmax', 'ppgRHR', 'ppgVO2', 'ppgElev', 'ppgCPAP'];
  /* AN ABSENT PERCENTAGE IS A DASH, NOT A FAILING GRADE. `null >= 90` is false, so a record whose
     beat population was never measured fell to the `bad` arm and then printed `null%`. These two
     one-liners are the vocabulary `ppgdex-app.js` carries as `pctAbsent`/`pctTxt`/`pctCls`; this
     bundle is its own script scope, so it repeats them instead of reaching across the boundary. */
  const pctAbsent = (v) => v == null || !isFinite(v);
  const pctTxt = (v) => (pctAbsent(v) ? '\u2014' : v + '%');
  const pctCls = (v, ok, warn) => (pctAbsent(v) ? 'neutral' : v >= ok ? 'ok' : v >= warn ? 'warn' : 'bad');
  /* §∅ — THE MOTION GATE IS LOWER-IS-BETTER, SO `pctCls` ABOVE CANNOT GRADE IT: that helper
     reads `v >= ok`. A raw `v < 10 ? 'ok' : …` is worse than wrong on an absence, because
     `null < 10` is TRUE and every reader painted an unexamined gate the best possible green. */
  const pctClsDown = (v, ok, warn) => (pctAbsent(v) ? 'neutral' : v < ok ? 'ok' : v < warn ? 'warn' : 'bad');
  let reRenderFn = null;
  let _dexPanel = null; // handle to the shared DexProfile.renderPanel() instance
  const median = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y),
      n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  };
  const bdg = (label, fb) => (global.PpgRegistry && global.PpgRegistry.badgeForLabel(label, fb !== false)) || '';

  // Thin wrapper over the shared DexProfile engine (key `tepna_profile`); see
  // ecgdex-profile.js / PROFILE-UNIFY-BRIEF §3. PpgDex keeps its own DOM panel +
  // node rendering, but storage/identity/shared formulas live in dex-profile.js.
  const DP = () => global.DexProfile;
  function getProfile() {
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    if (DP()) {
      const p = DP().get(),
        man = DP().getRecord().manual || {};
      const num = (v) => {
        const n = parseFloat(v);
        return isFinite(n) ? n : 0;
      };
      /* THE ENTRY AND THE DETECTED RATE ARE TWO FIELDS (Tern #25755 section 2, as ecgdex-profile.js).
         One field held both, so the rate of the record before stood in for an entry. It then came
         before the rate of the open record, and the export called it entered. `rhr` and `vo2gt` hold
         the manual entry only. `rhrDetected` holds a rate from another record, and `personalize`
         reads it last. Only origin 'detected' counts, so the population default never gets in. */
      const manOr0 = (field) => (num(man[field]) > 0 ? num(man[field]) : 0);
      const _rd = DP().resolve('hrRest');
      // DEEP-AUDIT §19 — carry the cascade ORIGIN of every field (see ecgdex-profile.js). Additive.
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
        cpap: man.cpap === 'yes' ? true : man.cpap === 'no' ? false : null,
        _origins: { age: org('age'), sex: org('sex'), weight: org('weight'), height: org('height'), elevation: org('elevation'), cpap: org('cpap') }
      };
    }
    const v = (id, d) => {
      const e = $(id);
      const n = e ? parseFloat(e.value) : NaN;
      return isFinite(n) ? n : d;
    };
    /* §∅ — 0 m IS A LEGAL ELEVATION, so the or-zero idiom made an unset box read as the sea. Row
       `2026-09-15-profile-elevation-defaults-to-sea-level` closed against the SHARED record path
       above, and this legacy branch kept the coercion: the fix reached one of the two roads. The
       sibling fields here carry population defaults and declare them through `_origins: null`, and
       elevation has no population norm to declare — sea level is a guess, never a norm. */
    const elevOrNull = () => {
      const e = $('ppgElev');
      const n = e ? parseFloat(e.value) : Number.NaN;
      return isFinite(n) ? clamp(n, 0, 6000) : null;
    };
    const sx = $('ppgSex');
    const cpapEl = $('ppgCPAP');
    const cpapVal = cpapEl ? cpapEl.value : '';
    // No shared record (legacy DOM / headless): nothing here was "entered" — claim no provenance.
    return {
      age: clamp(v('ppgAge', 42), 12, 95),
      sex: sx ? sx.value : 'M',
      weight: clamp(v('ppgWeight', 80), 30, 250),
      height: clamp(v('ppgHeight', 178), 120, 230),
      hrmax: v('ppgHRmax', 0),
      rhr: v('ppgRHR', 0),
      rhrDetected: 0,
      vo2gt: v('ppgVO2', 0),
      elev: elevOrNull(), // §∅ — absent ≠ sea level, the same rule the shared path above holds
      cpap: cpapVal === 'yes' ? true : cpapVal === 'no' ? false : null,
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
      set('ppgAge', p.age);
      const sx = $('ppgSex');
      if (sx) sx.value = p.sex === 'F' ? 'F' : 'M';
      set('ppgWeight', p.weight);
      set('ppgHeight', p.height);
      set('ppgHRmax', man.hrMax != null ? man.hrMax : '');
      set('ppgRHR', man.hrRest != null ? man.hrRest : '');
      set('ppgVO2', man.vo2 != null ? man.vo2 : '');
      set('ppgElev', p.elevation != null ? p.elevation : 0);
      const cp = $('ppgCPAP');
      if (cp && man.cpap != null) cp.value = man.cpap;
      return;
    }
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem('ppgdex_profile') || 'null');
    } catch {}
    if (saved)
      KEYS.forEach((k) => {
        const el = $(k);
        if (!el) return;
        if (saved[k] != null && saved[k] !== '') el.value = saved[k];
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
      DP().setManual('age', num(g('ppgAge')));
      DP().setManual('sex', g('ppgSex'));
      DP().setManual('weight', num(g('ppgWeight')));
      DP().setManual('height', num(g('ppgHeight')));
      DP().setManual('hrMax', num(g('ppgHRmax')) > 0 ? num(g('ppgHRmax')) : null);
      DP().setManual('hrRest', num(g('ppgRHR')) > 0 ? num(g('ppgRHR')) : null);
      DP().setManual('vo2', num(g('ppgVO2')) > 0 ? num(g('ppgVO2')) : null);
      DP().setManual('elevation', num(g('ppgElev')));
      DP().setManual('cpap', g('ppgCPAP'));
      return;
    }
    const o = {};
    KEYS.forEach((k) => {
      const el = $(k);
      if (el) o[k] = el.value;
    });
    try {
      localStorage.setItem('ppgdex_profile', JSON.stringify(o));
    } catch {}
  }

  function altVO2Factor(elev) {
    return elev <= 1500 ? 1 : +(1 - (0.0033 * (elev - 1500)) / 100).toFixed(3);
  }
  function vo2Base(rhr, hrmax) {
    return (15.3 * hrmax) / rhr;
  }
  function vo2Adj(base, lnrm) {
    const d = lnrm - 3.4;
    return base * (1 + Math.max(-0.08, Math.min(0.08, d * 0.1)));
  }
  /* NO COLOUR ABOVE 250 ms (board #19982, #20153). The removed score held this limit: an rMSSD that
     only artifact gives took the best grade. The value stays on the page and takes no colour, also
     with an entered age. */
  const RMSSD_GRADE_MAX_MS = 250;
  /* ONE PLACE FOR THE WORDS (board #31670 point 4). The tiles, the table row, the 5 min chart and the
     short-record note read this text. A record with no rMSSD gets none: there is no value to doubt. */
  const RMSSD_PULSE_NOTE = 'A pulse sensor can read rMSSD too high, most of all when the true value is low. For a reliable value, use a chest strap.';
  function rmssdPulseNote(rm) {
    return Number.isFinite(rm) ? RMSSD_PULSE_NOTE : '';
  }
  function expectedRmssd(age) {
    return Math.max(12, Math.round(58 * Math.exp(-0.018 * (age - 20))));
  }
  function expectedRHR(age) {
    return Math.round(60 + Math.max(0, age - 30) * 0.12);
  }
  /* §∅ — is the age a MEASUREMENT, or the population prior that compute needs? ONE predicate, so the
     hero note, the two graded subscores, the bench card, the derived-norms list and the app's KPI tiles
     cannot drift apart under a later edit. The cascade answers `you` only for a value the user entered
     and `detected` for one another node measured; `pop`/`none` — and `_origins: null` on the legacy or
     headless path — mean the 42 below is a prior, not a fact about this person. The priors themselves
     stay: compute still runs on them. */
  function ageEntered(p) {
    return !!(p && p._origins && (p._origins.age === 'you' || p._origins.age === 'detected'));
  }
  /* The covered span of the perfusion index, for the tile. The index leaves out each lost run and
     the filter edge beside it. Where a second or more left the sums, the tile says how much of the
     record the index read. A record with no loss gets no text. */
  function perfCoverText(r) {
    const c = r ? r.perfusionIndexCoveredSec : null;
    const sp = r ? r.perfusionIndexSpanSec : null;
    if (!Number.isFinite(c) || !Number.isFinite(sp) || sp - c < 1) return '';
    return ' · ' + Math.round(c) + ' of ' + Math.round(sp) + ' s';
  }
  /* Why the index is absent, in the words of the page. One text for the card, the tile and the row. */
  function perfAbsentText(value, reason) {
    if (Number.isFinite(value)) return '';
    return reason === 'too-few-pulses' ? 'Fewer than 4 clean pulses in the part that was read' : 'No light signal to read';
  }
  /* ONE band table for the hero chip, the KPI tile and the morphology row: the one that
     `PpgDex Reference.html` publishes for this metric (2 strong, 0.5-2 weak, under 0.5 very weak).
     The chip read 4 / 1 / 0.4 here, which no source gives, so one index graded two ways on one page.
     The words are the guide's too. A low index alone does not say "poor contact": a worn wrist record
     with real beats often reads under 0.5. Absent contact is the DSP's verdict (`hrvRefusal`), which has
     its own limit and its own site rule, and the hero chip names it from there.
     THE BANDS ARE FOR A FINGER RECORD ONLY. A reflectance record of another site reads on another
     scale, and no published band exists for this index there: Charlton 2025 and Ricci 2026 report
     wrist values and give no contact limit. Such a record keeps its value, takes no grade, and `why`
     names the reason. No band is fitted to our own nights. An unknown site takes no grade either. */
  function perfusionBand(pi, site) {
    if (pi == null) return { sev: 'neutral', txt: '—', why: null };
    if (site !== 'finger') {
      const why = site ? 'no published ' + String(site).replace(/-/g, ' ') + ' band' : 'site unknown, no band';
      return { sev: 'neutral', txt: pi + '% · not graded, ' + why, why: why };
    }
    if (pi >= 2) return { sev: 'ok', txt: 'strong', why: null };
    if (pi >= 0.5) return { sev: 'warn', txt: 'weak', why: null };
    return { sev: 'bad', txt: 'very weak', why: null };
  }

  /* ONE LIMIT PAIR for "this pulse rate is out of the range of a resting adult". `hrStat` in
     `ppgdex-app.js` grades with it, and `restingHold` below reads it, so the two cannot drift. */
  function rateBad(v) {
    return Number.isFinite(v) && (v < 40 || v > 100);
  }
  /* A SESSION MEAN IS NOT A RESTING RATE. `autoRHR` is the mean pulse rate of the whole record. It
     went to the shared detected tier, and into the saved profile, from every record: a 3 s file, a
     record at 180 bpm, a record with the low-confidence flag. The other apps then read it as the
     resting rate. A record may stand in for a resting rate only when it has 5 minutes or more, no
     low-confidence flag, and a rate that `rateBad` does not refuse. In each other case this answers
     the reason, the record publishes nothing, and the surfaces say "session mean".
     A record with no pulse rate also names its reason (Tern #26005): it gave no rate at all.
     A LONG RECORD NEEDS THREE WINDOWS WITH A RATE (Tern #33254), as the night floor of ECGDex does. Its
     rate is the median of the 5-minute windows, so one window of a whole night was enough. With no
     window at all, the rate is the mean of the whole record. */
  const REST_MIN_WINDOWS = 3;
  function restingHold(r) {
    if (!Number.isFinite(r.dispHr)) return 'no pulse rate';
    if (r.longRec && (r.epochs || []).filter((e) => e && Number.isFinite(e.hr)).length < REST_MIN_WINDOWS) return `fewer than ${REST_MIN_WINDOWS} windows with a rate`;
    if (!(r.durSec >= 300)) return 'record under 5 min';
    if (r.hrvLowConfidence) return 'low-confidence record';
    if (rateBad(r.dispHr)) return 'rate outside 40 to 100 bpm';
    return null;
  }
  /* ONE RULE for the grade of a short record, read by the hero, its subscores, the sidebar badge, the
     bench card, the KPI tiles and the table. A record under 5 min keeps each value and takes no grade:
     a 3 s file has two intervals, so its rMSSD is one difference, and the score line turned that into
     "Moderate · recovery favoured".
     THE PULSE RATE KEEPS ITS GRADE on a short record: a rate needs no 5 minutes. `restingHold` has
     its own rule for the rate as a resting rate. */
  function gradeHold(r) {
    return r && r.tier === 'ultra-short' ? 'needs ≥5 min' : null;
  }
  /* THE LABEL OF THE RATE NAMES ITS SOURCE (Tern #26204 P1). `rhrEff` is the entry of the user when
     one exists, and the hero printed that entry as "Pulse HR", also on a record with no pulse
     contact. A rate that this record gave keeps "Pulse HR". */
  function rateLabel(r) {
    return r.rhrBasis === 'profile' ? 'Rest HR · your entry' : r.rhrBasis === 'detected' ? 'Rest HR · earlier recording' : 'Pulse HR';
  }
  /* SDNN AND pNN50 HAVE NO COLOR (Kestrel #32975 and #33000). No published limit fits them. The 50 ms of the
     literature is for SDNN over 24 hours in cardiac patients (Shaffer 2017, doi:10.3389/fpubh.2017.00258), and
     30 ms has no source. In 5 min, the mean SDNN of healthy persons of 65 to 74 years is below 30 ms (Voss 2015,
     doi:10.1371/journal.pone.0118308). That paper gives means of pNN50 by age and proposes no limit. */
  /* ∅ THE HRV TREND COMPARES MEASURED EPOCHS ONLY (Ibis #29073, the twin of ECGDex `hrvTrend`, #7294).
     A null rMSSD sorted as 0, so a flat record with lost epochs in the last third read "declining".
     Lost epochs are coverage: the ratio stands and the chip names both counts. With fewer than two
     measured epochs in a third there is no comparison, and the refusal names its cause. */
  const TREND_MIN_EPOCHS = 2;
  function hrvTrend(epochs) {
    const w = epochs || [];
    if (w.length < 6) return { ratio: null, reason: 'too-few-epochs', nEarly: 0, nLate: 0 };
    const t = Math.floor(w.length / 3);
    const measured = (xs) => xs.map((x) => (x ? x.rmssd : null)).filter((v) => Number.isFinite(v));
    const early = measured(w.slice(0, t)),
      late = measured(w.slice(-t));
    const n = { nEarly: early.length, nLate: late.length };
    if (n.nEarly < TREND_MIN_EPOCHS || n.nLate < TREND_MIN_EPOCHS) return { ratio: null, reason: 'too-few-measured-epochs', ...n };
    const eMed = median(early);
    if (!(eMed > 0)) return { ratio: null, reason: 'early-median-not-positive', ...n };
    return { ratio: median(late) / eMed, reason: null, ...n };
  }
  /* The chip of the hero, or no text when the trend refuses. A record with a refused or a
     low-confidence HRV gets none, as in ECGDex: the page trusts no rMSSD of it, so it names no trend
     (Ibis #29090). */
  function trendChip(r) {
    if (r.hrvRefusal || r.hrvLowConfidence) return '';
    const tr = hrvTrend(r.epochs);
    if (tr.ratio == null) return '';
    const mom = tr.ratio;
    const c = mom > 1.05 ? 'ok' : mom > 0.9 ? 'neutral' : 'bad';
    const a = mom > 1.05 ? '↗' : mom > 0.9 ? '→' : '↘';
    return `<div class="readiness-zone-chip ${c}">${a} HRV ${mom > 1.05 ? 'recovering' : mom > 0.9 ? 'steady' : 'declining'} <span class="rs-label">(n ${tr.nEarly}→${tr.nLate} epochs)</span></div>`;
  }
  /* THE SUB-LINE OF THE PULSE-RATE TILE (Tern #26204 A1). A record with no rate printed a dash above
     "mean". The line now names the cause: the one the DSP gives, then the refusal, then the bare
     fact. A record WITH a rate keeps its line, also under low confidence: its rate keeps its grade. */
  function rateSub(r) {
    if (!Number.isFinite(r.dispHr)) return r.nBeatsReason || (r.hrvRefusal === 'no-pulse-contact' ? 'refused · no pulse contact' : 'no pulse rate');
    /* A long record shows the median of its epochs. When some of them have no rate, the line names the
       share that the median rests on (metric audit D6). */
    const share = r.dispHrEpochs != null && r.epochs && r.dispHrEpochs < r.epochs.length ? r.dispHrEpochs + ' of ' + r.epochs.length + ' epochs' : '';
    return r.ageEntered && r.expRHR ? 'app estimate ~' + r.expRHR + ' bpm' + (share && ' · ' + share) : share ? 'median of ' + share : r.dispHrEpochs != null ? 'median of the 5 min windows' : 'mean';
  }
  /* THE SUB-LINE OF THE VO₂max TILE (Tern #26204 A2). With no estimate the line names the input
     that is absent. "Enter your age or HRmax" stays only where that entry gives an estimate: a
     record with no rate, or with no rMSSD, gets none from it. */
  function vo2Sub(r) {
    if (!(r.rhrEff > 0)) return 'no pulse rate in this record';
    if (r.vo2adj == null) return 'no rMSSD in this record';
    /* A refused HRmax is an entry, so the page says that it does not use it (#33105). */
    const refused = r.hrmaxRejectReason ? 'your HRmax is not used: ' + r.hrmaxRejectReason : '';
    if (!r.vo2Personal) return refused ? refused + ' · enter your age' : 'enter your age or HRmax';
    const tail = refused ? ' · ' + refused : '';
    /* The rate of a long record is the median of its 5-minute windows, so the line names that (Tern
       #33323). The basis word `session-mean` of the export means "not a resting rate" in both cases. */
    if (r.rhrBasis === 'session-mean') return (r.dispHrWindow === 'epochMedian5min' ? 'from the median of the 5 min windows · ' : 'from the session mean · ') + r.rhrHoldReason + tail;
    if (r.rhrBasis === 'detected') return 'from the rate of an earlier recording · this one: ' + r.rhrHoldReason + tail;
    return 'ml/kg/min · HR-ratio' + tail;
  }
  /* ONE RULE for the grade of the rMSSD, read by the hero, its age note, the sidebar badge, the bench
     card and the KPI tile (review of Jay, board #20193). It gives NO grade: the only one was the value
     against the age estimate of the app, and that estimate has no source (Tern #25157 section 3). Each
     arm names why: no value, a short record, low confidence, a value of 0 or less, a value above
     `RMSSD_GRADE_MAX_MS`, no reference. `grade` is null on each arm, and `text` is the sub-line. */
  function rmssdGrade(r, rm) {
    const none = (reason, text) => ({ grade: null, reason, text });
    if (!r || !Number.isFinite(rm)) return none('no-rmssd', 'no rMSSD');
    const hold = gradeHold(r);
    if (hold) return none('short-record', hold);
    if (r.hrvLowConfidence) return none('low-confidence', 'low confidence');
    /* A value of 0 or less is a record of equal intervals, or a fault. It is not a measured low
       value, so it takes no grade (Grebe #21053 item 3, Tern #21065). */
    if (rm <= 0) return none('not-positive', 'not above 0 ms');
    if (rm > RMSSD_GRADE_MAX_MS) return none('above-limit', 'above ' + RMSSD_GRADE_MAX_MS + ' ms');
    /* NO GRADE FROM THE AGE VALUE (Tern #25157 section 3). `expRmssd` is a line that the app fitted,
       with no source, so the last arm names the estimate and grades nothing. */
    return none('no-reference', r.ageEntered && Number.isFinite(r.expRmssd) ? 'app estimate ~' + r.expRmssd + ' ms' : 'no reference with a source');
  }
  /* THE SDNN GRADE READS THE BASIS THE DSP PUBLISHES. `sdnnRobustBasis` is 'ungated-fallback' when
     fewer than 3 epochs pass the motion and LED gates, and then the median runs over every epoch.
     When rMSSD is refused on the same beats, or the record carries the low-confidence flag, the SDNN
     took a grade from beats the page refused elsewhere: pure noise read "125.2 ms OK". The value
     stays and the grade goes. `basis` is the caption word; it never says "robust" for ungated epochs. */
  function sdnnGrade(r) {
    const ungated = r.sdnnRobustBasis === 'ungated-fallback';
    const basis = r.sdnnRobust == null ? null : ungated ? 'per-5-min median · epochs not quality-gated' : 'robust · per-5-min median';
    const hold = gradeHold(r) || (ungated && !Number.isFinite(r.rmssd) ? 'not graded · no rMSSD on these beats' : r.hrvLowConfidence ? 'not graded · low confidence' : null);
    return { hold: hold, basis: basis };
  }
  /* ONE SDNN FOR THE PAGE: the hero, the bench card, the KPI tile and the table row print this
     value. It is the median of the 5-minute values when the record has one, and the SDNN of the whole
     record when it has none. The hero read the whole-record value, which runs high on an optical
     record, so one page could show two values in two colours. */
  function sdnnShown(r) {
    if (r.sdnnRobust != null) return r.sdnnRobust;
    return r.dispSd != null ? r.dispSd : r.sdnn;
  }
  /* THE DURATION ON SCREEN IS THE ANALYSED SPAN. The edge-settle floor cuts the two ends of a long
     record before analysis, so a 30 min file read "21.2 min" on each surface and no surface named the
     cut. Reduced coverage annotates: the analysed span stays, with the recorded span beside it. */
  function settleCut(r) {
    const st = r && r.settle;
    if (!st || !st.applied || !(st.recordedDurSec > 0) || !Number.isFinite(r.durSec)) return null;
    return { recordedSec: st.recordedDurSec, startSec: Number.isFinite(st.startSec) ? st.startSec : null };
  }
  /* THE PRINTED LENGTH NEVER REACHES A TIER LIMIT THAT THE RECORD DID NOT REACH (residue row
     2026-12-23-ppgdex-prints-90-min-for-a-record-graded-as-short). `durMin` is rounded to 0.1 min, so a
     record of 5397 s to 5399.9 s printed "90 min" and "1.5 h" beside the tier `short`. The tier reads the
     exact length. At such an edge the page rounds the length down, as the CVHR reason does. */
  const TIER_EDGE_MIN = [5, 90];
  /** Minutes as the page prints them: `rounded` (0.1 min), or the length rounded down at a tier edge. */
  function minOf(sec, rounded) {
    return TIER_EDGE_MIN.some((b) => sec / 60 < b && rounded >= b) ? Math.floor(sec / 6) / 10 : rounded;
  }
  function durMinText(r) {
    const m = r && r.durMin,
      s = r && r.durSec;
    return Number.isFinite(m) && Number.isFinite(s) ? minOf(s, m) : m;
  }
  /** Hours to 0.1 h. A length under 90 min never reads "1.5 h". */
  function hoursText(sec) {
    const h = (sec / 3600).toFixed(1);
    return (sec < 5400 && +h >= 1.5 ? (Math.floor(sec / 360) / 10).toFixed(1) : h) + ' h';
  }
  function durText(r) {
    const span = (sec) => (sec >= 5400 ? hoursText(sec) : +(sec / 60).toFixed(1) + ' min');
    const cut = settleCut(r);
    // A record with `durMin` and no `durSec` is one length in minutes, not an absent length.
    const lenSec = Number.isFinite(r.durSec) ? r.durSec : r.durMin * 60;
    if (!cut) return lenSec >= 5400 ? hoursText(lenSec) : durMinText(r) + ' min';
    const both = cut.recordedSec >= 5400;
    return both ? hoursText(r.durSec).slice(0, -2) + ' of ' + span(cut.recordedSec) + ' analysed' : durMinText(r) + ' of ' + span(cut.recordedSec) + ' analysed';
  }

  function personalize(r) {
    const p = getProfile();
    const tanaka = Math.round(208 - 0.7 * p.age);
    // §∅: a session too short to yield a pulse rate or an rMSSD (a few-pulse fragment) leaves dispHr /
    // dispRm absent. Math.round(undefined) and Math.log(Math.max(1, undefined)) are NaN, and NaN passes
    // every `!= null` test downstream, so the hero, the KPI cards and the shared detected tier all
    // printed "NaN". An absent input now yields null outputs and publishes nothing.
    const hrOk = Number.isFinite(r.dispHr),
      rmOk = Number.isFinite(r.dispRm);
    let autoRHR = hrOk ? Math.round(r.dispHr) : null;
    const rhrHold = restingHold(r);
    /* THE ORDER OF THE RATE: the entry, then this record, then a detected rate, then the mean of this
       record. The last one is a session mean, and `rhrBasis` says so to each surface. */
    const rhrBasis = p.rhr > 0 ? 'profile' : autoRHR != null && !rhrHold ? 'record' : p.rhrDetected > 0 ? 'detected' : autoRHR != null ? 'session-mean' : null;
    const rhrEff = rhrBasis === 'profile' ? p.rhr : rhrBasis === 'detected' ? p.rhrDetected : autoRHR;
    /* THE MARGIN IS A MARGIN OVER A RESTING RATE (#33105). The mean of a held record is not one: on a
       walk with a mean of 150 bpm the margin refused an entry of 180. The sibling is ecgdex-profile.js. */
    const hrmaxMarginChecked = rhrEff != null && rhrBasis !== 'session-mean';
    const hrmaxValid = p.hrmax > 0 && p.hrmax >= 140 && (!hrmaxMarginChecked || p.hrmax > rhrEff + 45);
    /* The entry that the page does not use has a reason, and the VO₂max tile prints it. */
    const hrmaxRejectReason = !(p.hrmax > 0) || hrmaxValid ? null : p.hrmax < 140 ? 'under 140 bpm' : 'not more than 45 bpm above the resting HR';
    const hrmaxEff = hrmaxValid ? Math.round(p.hrmax) : tanaka;
    const altF = altVO2Factor(p.elev);
    const lnrm = rmOk ? Math.log(Math.max(1, r.dispRm)) : null;
    const vo2b = rhrEff > 0 ? +(vo2Base(rhrEff, hrmaxEff) * altF).toFixed(1) : null;
    const vo2a = vo2b != null && lnrm != null ? +vo2Adj(vo2b, lnrm).toFixed(1) : null;
    Object.assign(r, {
      profile: p,
      tanaka,
      autoRHR,
      // 'profile' = the user's entry; 'record' = this record stands in for a resting rate; 'detected' =
      // the rate of an earlier record, because this one gave none; 'session-mean' = this record may not
      // stand in (`rhrHoldReason` says why), so no surface calls the number a resting rate.
      rhrBasis,
      rhrHoldReason: rhrBasis === 'profile' ? null : rhrHold,
      rhrEff,
      hrmaxEff,
      hrmaxRejected: p.hrmax > 0 && !hrmaxValid,
      hrmaxMarginChecked,
      hrmaxRejectReason,
      altFactor: altF,
      vo2base: vo2b,
      vo2adj: vo2a,
      /* ∅ The estimate is HRmax / resting HR. With no entered HRmax and no entered age, its HRmax is
         the one of the population prior (age 42), so the figure describes nobody in particular. The
         number stays in the export beside `assumedDefaults`; a card draws it only when this is true. */
      vo2Personal: hrmaxValid || ageEntered(p),
      vo2gt: p.vo2gt > 0 ? p.vo2gt : null,
      cpapInUse: p.cpap,
      expRmssd: expectedRmssd(p.age),
      expRHR: expectedRHR(p.age),
      // The ONE field every age-relative surface reads (task 07). Published beside the two priors it
      // qualifies, so a card can grade against them only after it says whether the age was entered.
      ageEntered: ageEntered(p)
    });
    // Publish DETECTED physiology to the shared detected tier (NOT manual identity) —
    // cross-node handoff + lights up the cascade's middle tier in the unified panel.
    if (DP() && vo2a != null && autoRHR != null && !rhrHold) {
      try {
        // An estimate over an assumed age is not a detection of this person.
        var _det = { vo2: r.vo2Personal ? vo2a : null, hrRest: autoRHR, _note: 'PpgDex wrist · pulse HR (optical PPI)' };
        DP().setDetected(_det);
        DP().prefillFrom(_det);
        if (_dexPanel) _dexPanel.refresh();
      } catch {}
    }
    return r;
  }

  function renderHero(r) {
    const wrap = $('heroWrap');
    if (!wrap) return;
    /* THE HRV SCORE IS REMOVED (owner ruling 2026-12-23, board #19919). It was a linear map of rMSSD
       onto 0 to 100 with four tier words, and no external source held the map or the cut points. The
       hero now shows the measured rMSSD in ms. It prints no tier word and takes no colour: no limit
       of the rMSSD has a source (Tern #25157 section 3). */
    const p = r.profile;
    const rm = Number.isFinite(r.dispRm) ? r.dispRm : null;
    const hold = gradeHold(r);
    const rg = rmssdGrade(r, rm);
    let tier;
    if (rm == null) {
      // #18394 — the refusal names its own cause; "too few clean pulses" was wrong for noise beats.
      tier = r.hrvRefusal === 'no-pulse-contact' ? 'No rMSSD · no pulse contact on the sensor' : 'No rMSSD · too few clean pulses';
    } else if (hold) tier = 'Not graded · this record ' + hold;
    else if (r.hrvLowConfidence) tier = 'Low confidence · the whole-record HRV is not reliable';
    else if (rg.reason === 'not-positive') tier = 'Not graded · rMSSD is not above 0 ms';
    else if (rg.reason === 'above-limit') tier = 'Not graded · rMSSD is above ' + RMSSD_GRADE_MAX_MS + ' ms';
    else tier = 'ms · not graded · ' + rg.text;
    const css = 'var(--text2)';
    const ratio = Number.isFinite(r.dispRm) ? r.dispRm / r.expRmssd : null;
    let ageNote;
    if (!r.ageEntered) {
      /* §∅ — the clamp in `getProfile` makes an absent age 42, so `ratio` always has a norm to divide by.
         Before this arm, a reader who never entered an age was told their rMSSD was "about typical for
         age 42" — a comparison against a population prior, stated as a personal fact. The note names
         the absence and never renders blank. */
      ageNote =
        `This session is not compared with an age norm: no age is entered, so the analysis ran on the population prior of ${p.age} years.` +
        /* REVIEW (Heron): the remedy only holds where a measurement waits for it. A first-run
           session with no usable PPI reaches this arm with `ratio == null`, and there "enter your
           age to unlock the comparison" promised a comparison that has no input. */
        (ratio == null ? '' : ' Enter your age in the profile to see the app estimate for it.');
    } else if (ratio == null) ageNote = `This session has no rMSSD. The app estimate for age ${p.age} is ~${r.expRmssd} ms.`;
    /* THE MEASURED VALUE AND THE APP ESTIMATE ONLY (Tern #25157 section 3). The estimate is a line
       that the app fitted, with no source, so the note places the value neither above nor below it
       and gives no advice. */ else if (rg.reason !== 'no-reference')
      /* The note names why the value takes no grade of its own (Jay, #20193 item 3). */
      ageNote = `rMSSD ${r.dispRm} ms takes no grade: ${rg.reason === 'short-record' ? 'this record ' + rg.text : rg.reason === 'low-confidence' ? 'the whole-record HRV has low confidence' : 'the value is ' + rg.text}. The app estimate for age ${p.age} is ~${r.expRmssd} ms.`;
    else ageNote = `rMSSD ${r.dispRm} ms. The app estimate for age ${p.age} is ~${r.expRmssd} ms.`;
    ageNote += ` <span style="opacity:.75">Derived from wrist <b>PPI</b> (optical pulse intervals), not ECG RR. The app compares them only with the intervals of the same device.</span>`;
    const pb = perfusionBand(r.perfusionIndex, r.site);
    const subs = [
      /* SDNN prints its one decimal (the DSP rounds it through `r1n`), and the tile and the
         bench card show the same decimal. */
      { v: sdnnShown(r), fmt: (v) => v.toFixed(1), label: 'SDNN', cls: () => 'neutral' },
      {
        v: r.rhrEff,
        fmt: (v) => v.toFixed(0),
        badge: 'Pulse HR',
        // A rate that this record did not give names its source (Tern #25755 section 2, #26204 P1).
        label: rateLabel(r),
        /* NO COLOUR FROM THE AGE ESTIMATE (Tern #25230 section 2). `expectedRHR` is a line of the app
           with no source, so it grades nothing. The value stays on the result as `expRHR`. The node export has no field for it. */
        cls: () => 'neutral'
      },
      { v: r.perfusionIndex, fmt: (v) => (v == null ? '—' : v.toFixed(1)), label: 'Perfusion %', cls: () => pb.sev }
    ];
    let subsHtml = '';
    subs.forEach((s) => {
      if (s.v == null || (typeof s.v === 'number' && isNaN(s.v))) return;
      subsHtml += `<div class="readiness-subscore">${typeof evBadge === 'function' ? evBadge(s.badge || s.label) : ''}<div class="rs-val ${s.cls(s.v)}">${s.fmt(s.v)}</div><div class="rs-label">${s.label}</div></div>`;
    });
    let chips = trendChip(r);
    chips += `<div class="readiness-zone-chip ${pb.sev}">Perfusion · ${r.hrvRefusal === 'no-pulse-contact' ? 'no pulse contact' : pb.txt}</div>`;
    chips += `<div class="readiness-zone-chip ${pctClsDown(r.motionRejectedPct, 10, 30)}">${pctTxt(r.motionRejectedPct)} strong movement</div>`;
    chips += r.hrvRefusal
      ? `<div class="readiness-zone-chip bad">not analyzable · no pulse contact</div>`
      : `<div class="readiness-zone-chip ${pctCls(r.analyzablePct, 90, 75)}">${pctTxt(r.analyzablePct)} analyzable</div>`;
    if (r.cpapInUse === true) chips += `<div class="readiness-zone-chip neutral">⊕ on CPAP therapy</div>`;
    else if (r.cpapInUse === false) chips += `<div class="readiness-zone-chip neutral">no CPAP</div>`;
    wrap.classList.add('show');
    wrap.innerHTML =
      `<div class="readiness-hero" style="--readiness-color:${css}">` +
      `<div class="readiness-hero-label">${typeof evBadge === 'function' ? evBadge('rMSSD') : ''}rMSSD · vagal HRV</div>` +
      /* #9465 defect 2, same class as the sidebar line: this printed `wrist` for every non-Muse
         recording, so a finger ring and a declared ankle both read as a wrist on the hero badge.
         It reads the one device helper now. The site WORD alone is enough on a badge this small;
         the device line above the hero carries the evidence and the reason. */
      `<div class="readiness-date-badge">${_siteBadge(r)} · ${durText(r)}</div>` +
      `<div class="readiness-score" style="color:${css}">${rm == null ? '—' : rm.toFixed(0)}</div>` +
      `<div class="readiness-tier">${tier}</div>` +
      (subsHtml ? `<div class="readiness-scores-grid">${subsHtml}</div>` : '') +
      `<div class="readiness-note">${ageNote}</div>` +
      (rmssdPulseNote(rm) ? `<div class="readiness-note">${rmssdPulseNote(rm)}</div>` : '') +
      (chips ? `<div class="readiness-zones">${chips}</div>` : '') +
      `</div>`;
    const srbScore = $('srbScore'),
      srbNote = $('srbNote'),
      srb = $('sidebarReadinessBadge');
    if (srbScore) {
      srbScore.textContent = rm == null ? '—' : rm.toFixed(0);
      srbScore.style.setProperty('--srb-color', css);
    }
    if ($('srbLabel')) $('srbLabel').innerHTML = (rm == null || typeof evBadge !== 'function' ? '' : evBadge('rMSSD')) + 'rMSSD';
    if (srbNote) srbNote.textContent = tier.split(' · ')[0];
    if (srb) srb.style.display = 'flex';
  }

  // ── SECONDARY HERO: VALIDATED HRV BENCH (PPI time-domain + Poincaré) ─────────────
  //    Fills the #heroTop secondary slot (vacated by the removed ANS-age card) with
  //    the node's validated bench — RMSSD/SDNN/SD1/SD2/pNN50 derived from optical
  //    pulse-pulse intervals. Reuses the .proj-card heroTop styling.
  function renderHrvBench(r) {
    const top = $('heroTop');
    if (!top || !r) return;
    let host = $('heroBenchPpg');
    if (!host) {
      host = document.createElement('div');
      host.id = 'heroBenchPpg';
      host.className = 'proj-grid';
      top.appendChild(host);
    }
    const rm = r.dispRm,
      sd = sdnnShown(r),
      sd1 = r.sd1,
      sd2 = r.sd2,
      pn = r.dispPn,
      pi = r.perfusionIndex;
    /* NO COLOUR FROM THE AGE VALUE (Tern #25157 section 3). The card and its value took a class from
       `expRmssd`, or from a flat 30 ms with no age entered. Neither limit has a source, so the card
       keeps its own border and the value keeps the body colour. */
    /* ∅ AN UNMEASURED rMSSD IS NOT A BAD ONE — the ecgdex-profile.js twin of this card carries
       the long form. `dispRm` is `null` when no successive PPI pair was measured, `null >= exp` and
       `NaN >= exp` are both false, and the card was graded `proj-bad` in red while its own value
       arm printed `—`. `ppgdex-app.js:626` already guards the KPI twin with
       `!Number.isFinite(r.rmssd) ? 'neutral'`; this is the same test on the card. */
    /* `gradeHold` and the low-confidence flag take the colour here as on the hero: the value stays. */
    const benchHold = gradeHold(r);
    /* SD1 IS rMSSD DIVIDED BY √2 (Heron and Lark, board #20138, #20140). The two Poincaré axes take
       no colour where the rMSSD takes none, and the rMSSD takes none on any arm now (Tern #25157
       section 3). So the limits 20 and 10 of SD1, and 40 and 25 of SD2, left the card. */
    const sdG = sdnnGrade(r);
    const sdSub = [sdG.basis, sdG.hold || 'no limit with a source'].filter(Boolean).join(' · ');
    const sevShown = '';
    const vcShown = '';
    const eb = (l) => (typeof bdg === 'function' ? bdg(l) : '');
    const f = (lbl, sub, val, unit, cls) =>
      `<div class="proj-factor"><span>${eb(lbl)}${lbl} <span style="opacity:.55">${sub}</span></span><span class="pf-val cv-${cls}">${val != null && !isNaN(val) ? val + ' ' + unit : '—'}</span></div>`;
    const st = (lbl, val, unit, cls, note) =>
      `<div class="proj-stat ps-${cls}"><span class="ps-label">${lbl}${eb(lbl)}${note ? ` <span style="opacity:.55">${note}</span>` : ''}</span><span class="ps-val">${val != null && !isNaN(val) ? val : '—'}<span class="ps-unit">${unit}</span></span></div>`;
    const piBand = perfusionBand(pi, r.site);
    /* ∅ AN ABSENT INDEX TAKES NO COLOUR (Tern #26204 P3). It read amber here and on the hero chip. */
    const piSev = piBand.sev === 'ok' ? 'good' : piBand.sev;
    host.innerHTML =
      `<div class="proj-card ${sevShown}">` +
      `<div class="proj-header"><span class="proj-icon">🩸</span><span class="proj-title">HRV Bench · PPI Time-Domain</span>` +
      /* #18394 — the card badge reads the DSP verdict: `validated` claimed an rMSSD measured over noise. */
      (r.hrvRefusal
        ? `<span class="proj-badge">refused · no pulse contact</span></div>`
        : r.hrvLowConfidence
          ? `<span class="proj-badge proj-warn">low confidence</span></div>`
          : benchHold
            ? `<span class="proj-badge">not graded · ${benchHold}</span></div>`
            : `<span class="proj-badge proj-good">validated</span></div>`) +
      `<div class="proj-main"><div class="proj-value ${vcShown}">${rm != null && !isNaN(rm) ? rm : '—'}</div><div class="proj-unit">ms · ${eb('rMSSD')}rMSSD (vagal tone)</div></div>` +
      `<div class="proj-waterfall">` +
      f('SDNN', sdSub, sd, 'ms', 'neutral') +
      f('SD1', 'Poincaré short-axis', sd1 != null ? sd1.toFixed(1) : null, 'ms', 'neutral') +
      f('SD2', 'Poincaré long-axis' + (sdG.basis ? ' · whole record' : ''), sd2 != null ? sd2.toFixed(1) : null, 'ms', 'neutral') +
      `</div>` +
      `<div class="proj-extra">` +
      st('pNN50', pn, '%', 'neutral') +
      st('Perfusion', pi != null ? pi.toFixed(1) : null, '%', piSev, piBand.why) +
      `</div>` +
      `<div class="proj-subline" style="margin-top:auto;opacity:.8">HRV numbers from the light pulse, not from an ECG (Task Force 1996; Schäfer 2013).</div>` +
      `</div>`;
  }

  function renderProfileDerived() {
    const d = $('profileDerived');
    if (!d) return;
    const p = getProfile();
    // Body-comp formulas delegate to the shared engine (DuBois BSA, Mifflin/Katch
    // RMR) so every node matches; BSA label shifts Mosteller→DuBois (display-only,
    // not exported — brief §3). Node-specific age-relative norms stay local.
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
      rmrF = 'Mifflin';
      bmiCat = bmi < 18.5 ? 'Underweight' : bmi < 25 ? 'Normal' : bmi < 30 ? 'Overweight' : 'Obese';
      hrmax = p.hrmax > 0 ? Math.round(p.hrmax) : Math.round(208 - 0.7 * p.age);
    }
    const di = (l, v, f) => `<div class="prof-derived-item"><b>${l}</b> ${v}${f ? `<span class="pdi-formula">${f}</span>` : ''}</div>`;
    const grp = (l, items) => `<div class="pd-group"><span class="pd-group-label">${l}</span><div class="pd-group-grid">${items}</div></div>`;
    d.innerHTML =
      grp(
        'Body composition',
        // §∅ — the shared engine refuses a non-positive weight/height (null): print an absent value
        // rather than calling toFixed on null (which would throw) or publishing a 0.
        di('BMI', bmi == null ? '— needs weight & height' : bmi.toFixed(1) + ' (' + bmiCat + ')', 'kg ÷ m²') +
          di('IBW', ibw == null ? '— needs height' : ibw.toFixed(1) + ' kg', 'Devine') +
          di('BSA', bsa == null ? '— needs weight & height' : bsa.toFixed(2) + ' m²', 'DuBois') +
          di('BMR', rmr == null ? '— needs weight & height' : rmr + ' kcal', rmrF)
      ) +
      grp(
        'Age-relative norms',
        di('HRmax', hrmax + ' bpm', p.hrmax > 0 ? 'your entry' : 'Tanaka 208−0.7·' + p.age) +
          di('Expected rMSSD', expectedRmssd(p.age) + ' ms', ageEntered(p) ? 'age ' + p.age + ' · app estimate' : 'population prior · age not entered') +
          di('Expected pulse HR', expectedRHR(p.age) + ' bpm', ageEntered(p) ? 'app estimate for the age' : 'population prior · age not entered')
      );
  }

  /* `computeHints()` REMOVED 2026-08-19 (DEAD-FIELD-HINTS-FLEET). It wrote 9 field hints to `lbl_ppg*`
     ids, and `PpgDex.src.html` defines NONE of them — nor any `lbl_` id at all. It was also unreachable
     for a second, stronger reason: it read `$('ppgHeight').value`, and `ppgHeight` does not exist
     either, so the body would have thrown a TypeError had it ever run. Its `if (DP()) return;` guard was
     therefore load-bearing against a CRASH, not merely an early exit for a superseded panel — which is
     why deleting the body is safer than leaving it guarded. The unified panel (`DexProfile`) owns these
     hints now. */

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
        node: 'ppgdex',
        mount: 'dexProfilePanel',
        onChange: function () {
          if (reRenderFn) reRenderFn();
        }
      });
    } else {
      renderProfileDerived();
    }
  }

  /* ∅ A SHARE OVER FEW BEATS CARRIES ITS COUNT (Tern #24953, D15). When the inertial file covers only
     part of the record, the motion gate examines only the beats it covers and only those get a
     score. The analyzable share, the clean-beat share, the mean SQI and the motion-rejected share
     then describe those beats, and "100 %" with nothing beside it reads as the whole record. Reduced
     coverage annotates and does not refuse (owner ruling 2026-09-17): the value stays, and its count
     goes beside it. The DSP publishes the counts as `nBeatsScored`, `nBeatsMotionUncovered` and
     `nBeatsMotionExamined`; the export names them `beatsScored`, `beatsMotionUncovered` and
     `beatsMotionExamined`. This helper reads the two forms. It answers '' when each beat has a
     score, so a fully covered record draws as before. */
  function beatCountNote(r, which) {
    if (!r) return '';
    const pick = (a, b) => (r[a] != null ? r[a] : r[b]);
    const unc = pick('nBeatsMotionUncovered', 'beatsMotionUncovered'),
      scored = pick('nBeatsScored', 'beatsScored');
    if (!Number.isFinite(unc) || unc <= 0 || !Number.isFinite(scored)) return '';
    const total = scored + unc;
    if (which === 'examined') {
      const ex = pick('nBeatsMotionExamined', 'beatsMotionExamined');
      return Number.isFinite(ex) ? ex.toLocaleString('en-US') + ' of ' + total.toLocaleString('en-US') + ' pulses examined' : '';
    }
    return scored.toLocaleString('en-US') + ' of ' + total.toLocaleString('en-US') + ' pulses have a score';
  }
  // The one join for all the places that draw the four values: the text, then the count.
  function withBeatCount(text, r, which) {
    const note = beatCountNote(r, which);
    return note ? (text ? text + ' \u00b7 ' + note : note) : text;
  }

  // The count is of peak groups, not of beats: a group that one light sensor alone saw is no pulse.
  function droppedPeaksText(r) {
    const n = r ? r.nDroppedBeats : null;
    const count = n == null ? 'the count is absent from this export' : n.toLocaleString('en-US') + (n === 1 ? ' such peak' : ' such peaks') + ' in this session';
    return 'Peaks that only one light sensor saw are left out, and the app does not fill them in (' + count + ').';
  }

  /* ── The words of the Cross-Night card ── */
  // The engine rounds the spread to one digit, so a small one arrives as 0 beside a CV above 0.
  function spreadText(st) {
    if (st.sd == null) return '±—';
    return st.sd === 0 && st.cv > 0 ? '±less than 0.05' : '±' + st.sd;
  }
  // The newest stamp of a list of sessions, or null when no session has one.
  function newestStamp(list) {
    let ms = null;
    (list || []).forEach((s) => {
      if (Number.isFinite(s.t0Ms) && (ms == null || s.t0Ms > ms)) ms = s.t0Ms;
    });
    return ms;
  }
  // `k` = the metrics whose z belongs to the newest session and is inside the limit.
  // `based` = the metrics with three values or more, on any session.
  function baselineText(k, limit, based) {
    if (!k && based) return 'There is a baseline, but the app cannot compare the newest recording with it. That recording has no usable value or no date.';
    if (!k) return 'No baseline yet. A metric needs three recordings with a value.';
    return 'In ' + (k < based ? k + ' of the ' + based + ' metrics' : 'the ' + (k === 1 ? '1 metric' : k + ' metrics')) + ' with a baseline, the newest recording is within ±' + limit + 'σ.';
  }

  global.PPGProfile = {
    init,
    render,
    hide,
    getProfile,
    personalize,
    renderHero,
    renderHrvBench,
    perfusionBand,
    perfCoverText,
    perfAbsentText,
    rateLabel,
    rateSub,
    hrvTrend,
    trendChip,
    vo2Sub,
    rateBad,
    restingHold,
    gradeHold,
    rmssdGrade,
    rmssdPulseNote,
    sdnnGrade,
    sdnnShown,
    settleCut,
    durText,
    durMinText,
    hoursText,
    minOf,
    beatCountNote,
    withBeatCount,
    droppedPeaksText,
    spreadText,
    newestStamp,
    baselineText
  };
  Object.assign(global, { ppgProfileInput: onInput, ppgProfileToggle: toggle });
})(window);
