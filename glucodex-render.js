/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   GlucoDex · RENDER  (glucodex-render.js)
   ────────────────────────────────────────────────────────────────────────
   · GlucoScope — canvas glucose-trace explorer: TIR background bands, greyed
     gap/warm-up spans, pan/zoom + minimap. Decimation is render-only: a wide view draws the lowest
     and the highest cell of each bucket (the ECGDex envelope idea, applied to one CGM channel).
   · hand-rolled inline-SVG charts: AGP percentile envelope · TIR stacked bar ·
     daily overlay · glucose distribution · the autonomic⟷glycemic fusion plot.
   Exposes window.GLUUI.
   ════════════════════════════════════════════════════════════════════════ */

// ── evidence badge hook (System-Cohesion) — resolves a badge from a rendered
// label via GlucoRegistry (glucodex-registry.js). Zero-touch; safe no-op if the
// registry is unloaded. Global so app.js can call it directly.
function evBadge(label, fallback) {
  try {
    return (window.GlucoRegistry && window.GlucoRegistry.badgeForLabel(label, fallback !== false)) || '';
  } catch {
    return '';
  }
}

// ESM-MIGRATION Phase 1: render is an ES module (import-wired by glucodex-app.js). evBadge stays a
// window global so the co-loaded classic profile + the app's remaining bare `evBadge` refs resolve.
window.evBadge = evBadge;

(function (global) {
  'use strict';

  /* The canonical escaper (dex-escape.js), reached through the one alias this module uses. It
     THROWS when the escaper is absent rather than passing a string through unescaped: a silent
     pass-through is the sink this gate exists to stop. */
  const _esc = (v) => global.escapeHTML(String(v));

  const C = { teal: '#3DE0D0', blue: '#58A6FF', green: '#39D98A', amber: '#FFB84D', red: '#FF6B7A', purple: '#a78bfa', grid: 'rgba(255,255,255,.07)', axis: 'rgba(255,255,255,.14)', dim: '#6F8096' };
  // TIR band fills (consensus AGP colours, mapped into the ANS palette)
  const BAND = { vlow: '#B0454E', low: '#FF6B7A', tir: '#39D98A', high: '#FFB84D', vhigh: '#E08A3C' };
  /* The trace explorer on a white page: the same zones in darker ink, so the line and its axis can be read.
     Screen colors only, and a fill keeps the consensus color. */
  const INK = { ...C, teal: '#0B6B60', dim: '#4A5B70', grid: 'rgba(20,40,60,.10)' };
  /* The paper takes darker inks than the light screen. The app sets `paper` for the time of a print. */
  const PAPER = { ...INK, teal: '#06443f', blue: '#123a7a', dim: '#000000', grid: 'rgba(0,0,0,.22)' };
  const INK_BAND = { ...BAND, vlow: '#8E1F2B', low: '#C22F3E', high: '#965A00', vhigh: '#7A3E00' };
  const CUT = { vlow: 54, low: 70, high: 180, vhigh: 250 };

  // ── GluDisp — read-only DISPLAY-unit layer (DEEP-AUDIT-FIXES §3 · executes DEEP-AUDIT-FINDINGS
  //    Finding 3). Compute + storage STAY mg/dL (the CGM consensus + LBGI/HBGI/GMI/J-index constants
  //    are all authored in mg/dL); this converts ONLY at the render boundary. mg/dL is the default
  //    (it is itself a metric unit); mmol/L is the SI molar alternate. Band-edge labels use the
  //    internationally STANDARDIZED consensus mmol/L cutoffs (3.0/3.9/10.0/13.9 …), not a naive
  //    ÷18.018 of the mg/dL number, so bands read as clinicians expect. Persisted in localStorage. ──
  const _GLU_MMOL = 18.018;
  const _GLU_MMOL_LABEL = { 54: '3.0', 69: '3.8', 70: '3.9', 100: '5.6', 140: '7.8', 180: '10.0', 181: '10.1', 200: '11.1', 250: '13.9', 300: '16.7' };
  let _gluDispUnit = 'mgdl';
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('glucodex_dispUnit') === 'mmol') _gluDispUnit = 'mmol';
  } catch {}
  const GluDisp = {
    get unit() {
      return _gluDispUnit;
    },
    isMmol() {
      return _gluDispUnit === 'mmol';
    },
    set(u) {
      _gluDispUnit = u === 'mmol' ? 'mmol' : 'mgdl';
      try {
        localStorage.setItem('glucodex_dispUnit', _gluDispUnit);
      } catch {}
      return _gluDispUnit;
    },
    label() {
      return _gluDispUnit === 'mmol' ? 'mmol/L' : 'mg/dL';
    },
    // concentration value (stored mg/dL) -> display number (mg/dL integer · mmol/L 1 dp)
    val(mgdl) {
      if (mgdl == null || !isFinite(+mgdl)) return mgdl;
      return _gluDispUnit === 'mmol' ? +(+mgdl / _GLU_MMOL).toFixed(1) : +mgdl;
    },
    // dispersion value (SD / MAGE / CONGA / MODD — same linear scale)
    spread(mgdl) {
      return GluDisp.val(mgdl);
    },
    // signed delta (dawn rise, sensor bias) — sign preserved
    delta(mgdl) {
      if (mgdl == null || !isFinite(+mgdl)) return mgdl;
      const sg = +mgdl < 0 ? -1 : 1;
      return sg * GluDisp.val(Math.abs(+mgdl));
    },
    // canonical band-edge / axis-tick label (standardized mmol cutoffs)
    tick(mgdl) {
      return _gluDispUnit === 'mmol' ? _GLU_MMOL_LABEL[mgdl] || (+mgdl / _GLU_MMOL).toFixed(1) : String(mgdl);
    },
    /* R3 · an axis label of a chart whose points stay in mg/dL: a whole number in mg/dL, one decimal
       in mmol/L. The sign stays, so a signed difference uses it too. An absent value prints a dash. */
    axis(mgdl) {
      if (mgdl == null || !isFinite(+mgdl)) return '\u2014';
      return _gluDispUnit === 'mmol' ? (+mgdl / _GLU_MMOL).toFixed(1) : (+mgdl).toFixed(0);
    },
    range(lo, hi) {
      return GluDisp.tick(lo) + '–' + GluDisp.tick(hi);
    },
    cmp(op, mgdl) {
      return op + GluDisp.tick(mgdl);
    },
    // Sensor drift per day (stored mg/dL/day) → { display, sev }.
    //
    // DEEP-AUDIT-II §5.3: the "Largest drift" KPI printed the RAW mg/dL number under a sub-label
    // naming the DISPLAY unit, so in mmol/L mode it read 18.018× the "Drift /day" column of the
    // table directly beneath it — a KPI contradicting its own table. The two were formatted at
    // separate call sites and only one routed through the converter, so they were free to diverge.
    //
    // The asymmetry here is deliberate and is the point of single-sourcing it: the VALUE is
    // converted for display, the SEVERITY is graded on the RAW mg/dL scale. Both the KPI and the
    // per-session rows grade on raw, so converting the threshold on one side alone would fix the
    // number and break the colour. Change `display` and `sev` together, or neither.
    drift(mgdlPerDay) {
      const raw = mgdlPerDay == null || !isFinite(+mgdlPerDay) ? null : Math.abs(+mgdlPerDay);
      return {
        display: raw == null ? null : GluDisp.spread(mgdlPerDay),
        sev: raw == null ? 'neutral' : raw < 3 ? 'ok' : raw < 7 ? 'warn' : 'bad'
      };
    }
  };

  // ════════════════════════════════════════════════════════════════════════
  //  GlucoScope — interactive canvas glucose trace
  // ════════════════════════════════════════════════════════════════════════
  /* ── §∅ · THE CADENCE REFUSAL, NAMED WHEREVER A SURFACE READS IT ─────────────────────────────
     `glucodex-dsp.js:455` publishes `cadence: null` beside `cadenceReason` when NO inter-sample
     delta lands in (0, 240) min — a daily or a spot export. #3399 landed that half, and `:1557`
     carries the token out of `analyze` so a consumer can tell an unmeasurable rate from a field
     this version does not populate. No surface read it: measured 2026-11-07 on `bf0477c1e`, the
     readers of `cadenceReason` over app, render, cross and registry numbered ZERO, and the same
     refusal nulls `activeMin` and `durDays`, which the app read unguarded — `durDays.toFixed(1)`
     THREW inside `renderContext`, `Math.round(activeMin / 60) + 'h'` printed a fabricated `0h`,
     and `${cadence}-min` printed the string `null-min`.
     These five helpers are the ONE place that decides what a refused rate looks like, so a new card
     inherits the wording instead of re-deriving it. Three states, the house shape:
       · MEASURED — the number, and nothing extra. A refusal note on a measured record is noise.
       · REFUSED  — the node's OWN token, never a word invented here.
       · UNKNOWN  — a null with no reason riding along (an export written before #3399). It says
                    UNKNOWN, because "we do not know why" is not the same claim as "unmeasurable".
     A measured zero is impossible here: `cadence` is a median of deltas strictly above 0. */
  const CAD_UNKNOWN = 'UNKNOWN';
  function cadToken(r) {
    const why = r && r.cadenceReason;
    if (typeof why !== 'string') return null;
    const tok = why.split(':')[0].trim();
    return tok || null;
  }
  function cadState(r) {
    if (r && r.cadence != null) return 'measured';
    return cadToken(r) ? 'refused' : 'unknown';
  }
  function cadText(r) {
    if (cadState(r) === 'measured') return r.cadence + '-min cadence';
    // The token is printed bare: it already reads as a phrase about the cadence, and a label in
    // front of it ('cadence cadence-unmeasurable') stutters on every surface that uses it.
    return cadToken(r) || 'cadence ' + CAD_UNKNOWN;
  }
  /* What the grid did that no count on the banner shows: two passes in one hour, and a slower step. */
  function gridText(r) {
    const rep = r && r.repeatedHour,
      slow = r && r.slowStepMin;
    return (
      (rep
        ? ` \u00b7 the clock repeats an hour: ${rep.readings} of its readings count in the mean and the time in range, and not in the day curve or the variability${rep.leftOut ? ` \u00b7 ${rep.leftOut} more are left out with a warm-up or a sensor artefact` : ''}`
        : '') + (slow > 0 ? ` \u00b7 the sensor used a slower step for a part of the record: ${(slow / 60).toFixed(1)} h between its readings are filled` : '')
    );
  }
  function durText(r) {
    if (r && r.durDays != null) return r.durDays.toFixed(1) + ' days active';
    return 'active days withheld \u2014 ' + (cadToken(r) || CAD_UNKNOWN);
  }
  function activeText(r) {
    const m = r && r.activeMin;
    /* R5 · under one hour the text gives minutes. A record of 25 min printed `0h`, which reads as no
       active time. */
    if (m != null) return m >= 1440 ? (m / 1440).toFixed(1) + 'd' : m < 60 ? Math.round(m) + ' min' : Math.round(m / 60) + 'h';
    return cadState(r) === 'refused' ? 'no rate' : CAD_UNKNOWN;
  }
  /* A3 · a change of glucose with its own sign, in the display unit. The pages printed a fixed `+`
     before the value, so a fall of 10 printed `+-10`. An absent value gives the dash. */
  function signedText(mgdl) {
    if (mgdl == null || !isFinite(+mgdl)) return '\u2014';
    const v = GluDisp.delta(mgdl);
    return (v > 0 ? '+' : '') + v;
  }
  /* A rate of change with its unit. The rate is stored in mg/dL per minute; the excursion row printed
     that number bare beside values in mmol/L. Two decimals in mmol/L, because one decimal turns
     1.5 mg/dL per minute into 0.1. */
  function rateText(mgPerMin) {
    if (mgPerMin == null || !isFinite(+mgPerMin)) return '\u2014';
    return GluDisp.isMmol() ? (+mgPerMin / _GLU_MMOL).toFixed(2) + ' mmol/L/min' : +mgPerMin + ' mg/dL/min';
  }
  /* The grade class of a percentage where a high value is good. An absent value has no grade: the
     comparison `null >= 70` is false, so an absent value took the worst class. */
  function sevHigh(v, okAt, warnAt) {
    if (v == null || !isFinite(+v)) return '';
    return v >= okAt ? 'ok' : v >= warnAt ? 'warn' : 'bad';
  }
  /* A2 · the sentence under a measured overlap of the ECG span and the CGM record. It gives the shared
     minutes, and it says which side is the ECG night and which side is the full CGM record. The page
     said `falls inside the CGM window` and `the same night` for an overlap of one minute, and the
     glucose terms of the score (CV, MAGE, dawn rise) describe every day of the record. */
  function alignedText(overlapMs, ecgSpanMs) {
    const min = (ms) => Math.round(ms / 60000);
    const whole = ecgSpanMs != null && overlapMs >= ecgSpanMs;
    const share = whole
      ? 'The CGM record covers the whole ECG recording (' + min(ecgSpanMs) + ' min).'
      : 'The CGM record covers ' + min(overlapMs) + ' min' + (ecgSpanMs != null ? ' of the ' + min(ecgSpanMs) + ' min' : '') + ' of the ECG recording.';
    return (
      '\u2713 <b>Shared time.</b> ' +
      share +
      ' The autonomic values and the night CV are from this ECG night. The other glucose values (CV, MAGE, dawn rise) are from the full CGM record, not from this night only.'
    );
  }
  /* An episode list is null when the rate was refused: the detectors time a run, so nothing was looked
     for. The pill prints the token; a 0 here would say that the nights were searched. */
  function hypoCountHtml(r) {
    const l = r && r.nocturnalHypo;
    /* GH-1 S3 · a record with no night reading answers with its reason, never a green 0 or the cadence token. */
    if (!l && r && r.nocturnalHypoReason === 'no-night-covered') return 'nocturnal hypos withheld \u2014 <b>no night covered</b> (0 nights read)';
    if (!l) return 'nocturnal hypos withheld \u2014 <b>' + (cadToken(r) || CAD_UNKNOWN) + '</b>';
    const nn = r.nocturnalNightsCovered;
    return '<b>' + l.length + '</b> nocturnal hypo' + (l.length === 1 ? '' : 's') + (typeof nn === 'number' ? ' over ' + nn + ' covered night' + (nn === 1 ? '' : 's') : '');
  }
  function excursionCountHtml(r) {
    const l = r && r.excursions;
    if (!l) return 'excursions withheld \u2014 <b>' + (cadToken(r) || CAD_UNKNOWN) + '</b>';
    const nAnn = l.filter((e) => e.annotated).length;
    const word = 'excursion' + (l.length === 1 ? '' : 's');
    return '<b>' + l.length + '</b> ' + (nAnn ? word + ' \u00b7 <b style="color:var(--green)">' + nAnn + ' meal-annotated</b>' : 'unannotated ' + word);
  }
  /* ∅ — THE PAGE NAMES THE DAYS THE DAY TABLE LEFT OUT (row
     `2026-12-05-glucodex-page-prints-no-refused-day`). `perDay` writes every refused day into
     `dailyRefused` with its own reason, and the summary and the export carried it while the page
     showed the kept days alone. A table of 4 rows over a 6-day record reads as a 4-day record, and
     the reader has no count and no reason.

     EACH REASON GETS ITS OWN SENTENCE. A refusal vocabulary with one shared sentence is the defect
     the PulseDex PU-1 unit measured: the token is right everywhere and the EXPLANATION states the
     wrong fault. A clock seam is not one continuous stretch of civil time; a day under the reading
     floor is one continuous stretch with too little in it; a day with no time-in-range share holds
     its readings and still cannot divide them into bands.

     §∅ — an UNKNOWN key prints the KEY, never the nearest sentence, and an ABSENT record says it is
     absent instead of reading as 0 refused. */
  const REFUSED_WHY = {
    'clock-seam': 'the civil clock repeated or skipped an hour inside this day, so the day is not one continuous stretch',
    'under-6-readings': 'the day holds fewer measured readings than the 6 a day row needs',
    'no-tir': 'the day holds readings, and no time-in-range share could be taken over them',
    'no-positive-readings': 'every value of the day is zero or below, and no such value is a glucose reading'
  };
  function refusedWhy(reason) {
    if (reason == null || reason === '') return 'the node refused the day and gave no reason';
    return REFUSED_WHY[reason] || 'the node refused the day and named the reason ' + _esc(String(reason));
  }
  /* 'YYYY-M-D' as `perDay` writes it (`dayKey`) → the same display the kept rows use. A key this
     cannot read prints verbatim, because a fabricated date is worse than an unformatted one. */
  /** One date form for each page: "Mon 18 May". */
  const _WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    _MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dayText(ms) {
    const d = new Date(ms);
    return Number.isFinite(+d) ? _WD[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + _MON[d.getUTCMonth()] : '—';
  }
  /** The alignment note of the fusion file, with its date in the form of the page. The file writes the date of the browser. */
  function alignText(f) {
    const n = String((f && f.alignNote) || ''),
      ms = f && f.ecgStartMs;
    return ms ? n.replace(new Date(ms).toLocaleDateString(undefined, { timeZone: 'UTC' }), dayText(ms)) : n;
  }
  function refusedDayLabel(key) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(key || ''));
    if (!m) return _esc(String(key == null ? '(no day key)' : key));
    const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    // `Date.UTC` rolls month 13 or day 45 onto a different real date, so the parts are read back
    if (dt.getUTCMonth() !== +m[2] - 1 || dt.getUTCDate() !== +m[3]) return _esc(String(key));
    return _esc(dayText(+dt));
  }
  function refusedDays(refused, nKept) {
    const kept = typeof nKept === 'number' ? nKept : null;
    if (refused == null) return '<div class="q-note">This record carries no refused-day record, so the page cannot state how many days the table below leaves out.</div>';
    // THE LIST IS THE COUNT. The page names each day, so a stored count that differs is said, not used.
    const list = refused.days || [];
    const n = list.length;
    const differs =
      typeof refused.count === 'number' && refused.count !== n
        ? '<div class="q-note">The record states <b>' +
          refused.count +
          '</b> refused day' +
          (refused.count === 1 ? '' : 's') +
          ', and its list names <b>' +
          n +
          '</b>. This page counts the list.</div>'
        : '';
    if (!n && differs) return differs;
    if (!n) return '<div class="q-note">Every day of this record took a row' + (kept == null ? '' : ': <b>' + kept + '</b> of <b>' + kept + '</b>') + ' \u00b7 0 refused.</div>';
    const rows = list
      .map(
        (d) =>
          '<tr><td style="font-family:Inter,sans-serif;color:var(--text2);font-weight:600">' +
          refusedDayLabel(d && d.day) +
          '</td><td class="mono">' +
          (d && typeof d.n === 'number' ? d.n : '\u2014') +
          '</td><td><code>' +
          _esc(String((d && d.reason) || 'unnamed')) +
          '</code> \u2014 ' +
          refusedWhy(d && d.reason) +
          '</td></tr>'
      )
      .join('');
    return (
      '<div class="q-note">The day table holds ' +
      (kept == null ? 'the days that took a row' : '<b>' + kept + '</b> of <b>' + (kept + n) + '</b> days') +
      '. <b>' +
      n +
      '</b> day' +
      (n === 1 ? '' : 's') +
      ' took no row, named below with the reason. Every figure on this page that reads over days reads over the ' +
      (kept == null ? 'kept' : String(kept) + ' kept') +
      ' days alone.</div>' +
      '<div class="tbl-wrap show" style="margin-top:8px"><table><thead><tr><th>Day refused</th><th>Readings</th><th>Reason</th></tr></thead><tbody>' +
      rows +
      '</tbody></table></div>' +
      differs
    );
  }
  /* The card-leading note. It names the token AND the step the grid actually used, because that
     step is what every cell position, every AGP bin and the scope viewport are built on — a reader
     who is told only that the rate is absent cannot tell what the picture below is spaced by. */
  function cadNote(r) {
    const st = cadState(r);
    if (st === 'measured') return '';
    const step = r && r.cadenceAssumed != null ? r.cadenceAssumed + '-min' : 'an unnamed';
    if (st === 'refused')
      return (
        '<div class="ctx-note" style="color:var(--amber)">⚠ <b>Cadence not measurable</b> — <code>' +
        cadToken(r) +
        '</code>. No inter-sample delta of this export falls in (0, 240) min, so every minute total derived from a rate is withheld: active time, active days and any coverage figure built on them. The grid below is spaced by ' +
        step +
        ' cells, named as an ASSUMPTION so it is not read back as a measurement — the glucose values, the span and the day clock are unaffected.</div>'
      );
    return (
      '<div class="ctx-note" style="color:var(--amber)">⚠ <b>Cadence ' +
      CAD_UNKNOWN +
      '</b> — this record carries no measured rate and no reason for its absence, so it was written before the node named one. Minute totals derived from a rate are withheld.</div>'
    );
  }

  class GlucoScope {
    constructor(canvas, mini) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.mini = mini;
      this.mctx = mini ? mini.getContext('2d') : null;
      this.data = null;
      this.light = false;
      this.view = { start: 0, span: 0 }; // cell-domain viewport
      this._bind();
    }
    setData(r) {
      const s = r.series;
      this.s = s;
      this.N = s.N;
      /* 🔴 §∅ — `this.cad` IS THE GRID STEP, NOT THE MEASURED CADENCE. Every use below converts
         CELLS to minutes, and the cells sit `stepMs` apart (`glucodex-dsp.js:466`), where `step`
         falls back to 5 min precisely when the cadence was never measurable. So `series.cadence` is
         `null` on exactly the records the scope must still draw, and reading it here made
         `Math.round(1440 / null)` = `Infinity`: the default 24 h view silently became the whole
         record, and the readout's `N × cad` span read `NaN`. The spacing of `gT` IS that step, so
         the scope measures it off the grid it was handed instead of off a field the node may null.
         The DSP guarantees two cells (`wantN = Math.max(2, …)`); the guard below refuses to invent a
         step if one ever arrives with fewer. */
      const stepMin = s.N >= 2 && s.gT && Number.isFinite(s.gT[1] - s.gT[0]) ? (s.gT[1] - s.gT[0]) / 60000 : null;
      this.cad = stepMin;
      this.stepKnown = stepMin != null && stepMin > 0;
      this.gT = s.gT;
      this.gV = s.gV;
      this.gF = s.gF;
      this.FLAG = s.FLAG;
      this.yLo = 40;
      this.yHi = Math.max(260, r.max + 20);
      // default view: last 24h (or all if shorter). With no derivable step the whole record IS the
      // view — `this.N` is the cell count itself, not a figure computed from a rate we do not have.
      const dayCells = this.stepKnown ? Math.min(this.N, Math.round(1440 / this.cad)) : this.N;
      this.view = { start: Math.max(0, this.N - dayCells), span: dayCells };
      this.resize();
      this.draw();
      this.drawMini();
    }
    resize() {
      const dpr = window.devicePixelRatio || 1;
      for (const cv of [this.canvas, this.mini]) {
        if (!cv) continue;
        const r = cv.getBoundingClientRect();
        cv.width = Math.max(2, Math.round(r.width * dpr));
        cv.height = Math.max(2, Math.round(r.height * dpr));
      }
    }
    draw() {
      if (!this.data && !this.gV) return;
      const ink = this.paper ? PAPER : this.light ? INK : C,
        line = this.light ? INK_BAND : BAND;
      const ctx = this.ctx,
        W = this.canvas.width,
        H = this.canvas.height,
        dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, W, H);
      const padL = 44 * dpr,
        padR = 10 * dpr,
        padT = 8 * dpr,
        padB = 20 * dpr;
      const plotW = W - padL - padR,
        plotH = H - padT - padB;
      const { start, span } = this.view;
      const sy = (v) => padT + ((this.yHi - v) / (this.yHi - this.yLo)) * plotH;
      const sxCell = (c) => padL + ((c - start) / span) * plotW;

      // ── TIR background bands ──
      const bands = [
        [this.yLo, CUT.vlow, BAND.vlow],
        [CUT.vlow, CUT.low, BAND.low],
        [CUT.low, CUT.high, BAND.tir],
        [CUT.high, CUT.vhigh, BAND.high],
        [CUT.vhigh, this.yHi, BAND.vhigh]
      ];
      for (const [lo, hi, col] of bands) {
        const y0 = sy(Math.min(hi, this.yHi)),
          y1 = sy(Math.max(lo, this.yLo));
        ctx.fillStyle = col;
        ctx.globalAlpha = this.light ? 0.1 : 0.07;
        ctx.fillRect(padL, y0, plotW, y1 - y0);
        ctx.globalAlpha = 1;
      }
      // target lines 70 / 180
      ctx.strokeStyle = 'rgba(57,217,138,.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      for (const t of [CUT.low, CUT.high]) {
        const y = sy(t);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // y labels
      ctx.fillStyle = ink.dim;
      ctx.font = 10 * dpr + 'px IBM Plex Mono, monospace';
      ctx.textAlign = 'right';
      for (const v of [54, 70, 180, 250]) {
        if (v < this.yLo || v > this.yHi) continue;
        ctx.fillText(GluDisp.tick(v), padL - 5 * dpr, sy(v) + 3 * dpr);
      }

      // x time grid (hour ticks)
      ctx.textAlign = 'center';
      const secStart = this.gT[Math.max(0, Math.floor(start))],
        spanMin = span * this.cad;
      let tickMin = spanMin > 2880 ? 360 : spanMin > 1440 ? 180 : spanMin > 360 ? 60 : 30;
      // tick grid anchored to civil midnight of the FLOATING clock (getUTC* — Clock Contract;
      // local setMinutes() mis-placed ticks in half-hour zones and never aligned 3h/6h grids to 00:00)
      const _sd = new Date(secStart),
        _step = tickMin * 60000;
      const _mid = Date.UTC(_sd.getUTCFullYear(), _sd.getUTCMonth(), _sd.getUTCDate());
      let labelEnd = 0;
      for (let tm = _mid + Math.ceil((secStart - _mid) / _step) * _step; ; tm += _step) {
        const cell = (tm - this.gT[0]) / (this.cad * 60000);
        if (cell > start + span) break;
        if (cell < start) continue;
        const x = sxCell(cell);
        ctx.strokeStyle = ink.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
        const d = new Date(tm);
        const lbl =
          spanMin > 1440
            ? dayText(+d) + (tickMin >= 360 ? ' ' + String(d.getUTCHours()).padStart(2, '0') + 'h' : '')
            : String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
        ctx.fillStyle = ink.dim;
        // a label that would touch its neighbour stays away; its grid line stays
        const half = ctx.measureText(lbl).width / 2;
        if (x - half < labelEnd || x + half > W) continue;
        labelEnd = x + half + 6 * dpr;
        ctx.fillText(lbl, x, H - 6 * dpr);
      }

      // ── greyed excluded spans (gap / warm-up / compression) ──
      const i0 = Math.max(0, Math.floor(start)),
        i1 = Math.min(this.N - 1, Math.ceil(start + span));
      // GAP_LONG is shaded like a gap (a long dropout the sensor never saw) — DEEP-AUDIT §5.
      const exCol = {
        [this.FLAG.GAP]: 'rgba(150,160,175,.16)',
        [this.FLAG.GAP_LONG]: 'rgba(150,160,175,.16)',
        [this.FLAG.WARMUP]: 'rgba(255,184,77,.13)',
        [this.FLAG.COMPRESSION]: 'rgba(167,139,250,.16)',
        // Low / High — outside the sensor range, so there is no value to draw a line through
        [this.FLAG.BELOW]: 'rgba(255,107,122,.22)',
        [this.FLAG.ABOVE]: 'rgba(255,107,122,.22)'
      };
      let runS = null,
        runFlag = null;
      for (let i = i0; i <= i1; i++) {
        const f = this.gF[i];
        const ex = exCol[f] !== undefined;
        if (ex && runS === null) {
          runS = i;
          runFlag = f;
        }
        if ((!ex || f !== runFlag || i === i1) && runS !== null) {
          const x0 = sxCell(runS),
            x1 = sxCell(i);
          ctx.fillStyle = exCol[runFlag] || 'rgba(150,160,175,.14)';
          /* R2 · a run in the view shades one device pixel or more. A censored run in a wide view was
             narrower than a pixel, and the page showed no mark for it. */
          const xa = Math.max(padL, x0),
            xb = Math.min(padL + plotW, x1);
          const sw = Math.max(dpr, xb - xa);
          ctx.fillRect(Math.min(xa, padL + plotW - sw), padT, sw, plotH);
          runS = ex ? i : null;
          runFlag = ex ? f : null;
        }
      }

      // ── glucose trace (colour by zone) ──
      ctx.lineWidth = 1.8 * dpr;
      ctx.lineJoin = 'round';
      let pen = false,
        prevCol = null;
      const colOf = (v) => (v < CUT.vlow ? line.vlow : v < CUT.low ? line.low : v <= CUT.high ? ink.teal : v <= CUT.vhigh ? line.high : line.vhigh);
      /* R1 · a wide view draws the LOWEST and the HIGHEST cell of each bucket, never each k-th cell. A
         stride dropped the cells between two drawn cells, so a short low was absent from the trace at a
         part of the pan positions. A bucket sits on the absolute cell index, so a pan does not change the
         cells that a bucket holds.
         R2 · a bucket splits at each change of class, and a cell with no value lifts the pen. A censored
         run shorter than a bucket thus breaks the line. With one cell for each bucket this draws each
         cell, as before. */
      const stepDraw = Math.max(1, Math.floor(((span / plotW) * dpr) / 1.2));
      const clsOf = (i) => {
        const f = this.gF[i];
        if (f === this.FLAG.WARMUP || f === this.FLAG.GAP || f === this.FLAG.GAP_LONG || !isFinite(this.gV[i])) return 'none';
        /* A2 · a bridged cell was never measured. The pen lifts, and the grey span marks the gap (2026-12-29). */
        return 'meas';
      };
      const point = (i, cls) => {
        const x = sxCell(i),
          y = sy(this.gV[i]);
        const col = colOf(this.gV[i]);
        const key = col + '|' + cls;
        const style = () => {
          ctx.strokeStyle = col;
          ctx.globalAlpha = 1;
          ctx.lineWidth = 1.8 * dpr;
          ctx.setLineDash([]);
        };
        if (!pen) {
          ctx.beginPath();
          style();
          ctx.moveTo(x, y);
          pen = true;
          prevCol = key;
        } else if (key !== prevCol) {
          ctx.lineTo(x, y);
          ctx.stroke();
          ctx.beginPath();
          style();
          ctx.moveTo(x, y);
          prevCol = key;
        } else ctx.lineTo(x, y);
      };
      let lo = -1,
        hi = -1,
        runCls = null;
      const flush = () => {
        if (lo < 0) return;
        point(Math.min(lo, hi), runCls);
        if (lo !== hi) point(Math.max(lo, hi), runCls);
        lo = hi = -1;
      };
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) {
        const cls = clsOf(i);
        if (cls !== runCls || i % stepDraw === 0) flush();
        runCls = cls;
        if (cls === 'none') {
          if (pen) {
            ctx.stroke();
            pen = false;
          }
          continue;
        }
        if (lo < 0 || this.gV[i] < this.gV[lo]) lo = i;
        if (hi < 0 || this.gV[i] > this.gV[hi]) hi = i;
      }
      flush();
      if (pen) ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);
    }
    drawMini() {
      if (!this.mctx) return;
      const ctx = this.mctx,
        W = this.mini.width,
        H = this.mini.height;
      ctx.clearRect(0, 0, W, H);
      const sy = (v) => 2 + ((this.yHi - v) / (this.yHi - this.yLo)) * (H - 4);
      // tir band
      ctx.fillStyle = 'rgba(57,217,138,.10)';
      ctx.fillRect(0, sy(CUT.high), W, sy(CUT.low) - sy(CUT.high));
      ctx.strokeStyle = this.paper ? PAPER.teal : 'rgba(61,224,208,.5)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      let pen = false;
      /* R1 · each pixel column draws from its highest cell to its lowest cell. One cell for each column
         dropped a short low. R2 · a column that holds a cell with no value lifts the pen after it. */
      const colCells = (px) => {
        const a = Math.floor((px / W) * this.N);
        return [a, Math.max(a, Math.min(this.N, Math.floor(((px + 1) / W) * this.N)) - 1)];
      };
      for (let px = 0; px < W; px++) {
        const [a, b] = colCells(px);
        let lo = Infinity,
          hi = -Infinity,
          hole = false;
        for (let i = a; i <= b; i++) {
          if (this.gF[i] === this.FLAG.WARMUP || this.gF[i] === this.FLAG.GAP || this.gF[i] === this.FLAG.GAP_LONG || !isFinite(this.gV[i])) {
            hole = true;
            continue;
          }
          if (this.gV[i] < lo) lo = this.gV[i];
          if (this.gV[i] > hi) hi = this.gV[i];
        }
        if (hi === -Infinity) {
          pen = false;
          continue;
        }
        if (!pen) {
          ctx.moveTo(px, sy(hi));
          pen = true;
        } else ctx.lineTo(px, sy(hi));
        if (lo !== hi) ctx.lineTo(px, sy(lo));
        if (hole) pen = false;
      }
      ctx.stroke();
      // A2 · the minimap marks each GAP_LONG run. The line stops there.
      ctx.fillStyle = 'rgba(150,160,175,.3)';
      let gapS = null;
      for (let px = 0; px <= W; px++) {
        let longGap = false;
        if (px < W) {
          const [a, b] = colCells(px);
          for (let i = a; i <= b && !longGap; i++) longGap = this.gF[i] === this.FLAG.GAP_LONG;
        }
        if (longGap && gapS === null) gapS = px;
        if (!longGap && gapS !== null) {
          ctx.fillRect(gapS, 0, Math.max(1, px - gapS), H);
          gapS = null;
        }
      }
      const x0 = (this.view.start / this.N) * W,
        x1 = ((this.view.start + this.view.span) / this.N) * W;
      ctx.fillStyle = 'rgba(88,166,255,.18)';
      ctx.fillRect(x0, 0, Math.max(2, x1 - x0), H);
      ctx.strokeStyle = this.paper ? PAPER.blue : C.blue;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0, 0.5, Math.max(2, x1 - x0), H - 1);
    }
    zoom(factor, frac) {
      const c = this.view.start + this.view.span * (frac == null ? 0.5 : frac);
      /* R9 · the span is never larger than the record. The 120 min floor was larger than a record of a
         few cells, and the view then showed cells that do not exist. */
      let span = Math.min(this.N, Math.max(Math.round(120 / this.cad), Math.min(this.N, this.view.span * factor)));
      let start = Math.max(0, Math.min(this.N - span, c - span * (frac == null ? 0.5 : frac)));
      this.view = { start, span };
      this.draw();
      this.drawMini();
      this._emit();
    }
    fitAll() {
      this.view = { start: 0, span: this.N };
      this.draw();
      this.drawMini();
      this._emit();
    }
    setSpanMin(min) {
      const c = this.view.start + this.view.span / 2;
      let span = Math.max(2, Math.min(this.N, Math.round(min / this.cad)));
      let start = Math.max(0, Math.min(this.N - span, c - span / 2));
      this.view = { start, span };
      this.draw();
      this.drawMini();
      this._emit();
    }
    _emit() {
      if (this.onView) this.onView(this.view, this.cad, this.N, this.gT);
    }
    _bind() {
      const cv = this.canvas;
      cv.addEventListener(
        'wheel',
        (e) => {
          if (!this.gV) return;
          e.preventDefault();
          const r = cv.getBoundingClientRect();
          const frac = (e.clientX - r.left) / r.width;
          this.zoom(e.deltaY > 0 ? 1.25 : 0.8, frac);
        },
        { passive: false }
      );
      let drag = null;
      cv.addEventListener('pointerdown', (e) => {
        drag = { x: e.clientX, start: this.view.start };
        cv.setPointerCapture(e.pointerId);
        cv.style.cursor = 'grabbing';
      });
      cv.addEventListener('pointermove', (e) => {
        if (!drag || !this.gV) return;
        const r = cv.getBoundingClientRect();
        const dSamp = (-(e.clientX - drag.x) / r.width) * this.view.span;
        this.view.start = Math.max(0, Math.min(this.N - this.view.span, drag.start + dSamp));
        this.draw();
        this.drawMini();
        this._emit();
      });
      const end = () => {
        drag = null;
        cv.style.cursor = 'grab';
      };
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', end);
      if (this.mini) {
        const jump = (e) => {
          const r = this.mini.getBoundingClientRect();
          const frac = (e.clientX - r.left) / r.width;
          this.view.start = Math.max(0, Math.min(this.N - this.view.span, frac * this.N - this.view.span / 2));
          this.draw();
          this.drawMini();
          this._emit();
        };
        let md = false;
        this.mini.addEventListener('pointerdown', (e) => {
          md = true;
          jump(e);
        });
        this.mini.addEventListener('pointermove', (e) => {
          if (md) jump(e);
        });
        window.addEventListener('pointerup', () => (md = false));
      }
      window.addEventListener('resize', () => {
        if (this.gV) {
          this.resize();
          this.draw();
          this.drawMini();
        }
      });
      /* The data can come while the page of the chart is hidden. A hidden canvas has no size, so nothing
         is drawn then. The chart must measure and draw again when its page opens. */
      if (typeof ResizeObserver === 'function') {
        let w0 = 0;
        new ResizeObserver(() => {
          const w = Math.round(this.canvas.getBoundingClientRect().width);
          /* Forget the width of a hidden chart, so that the same width draws again. */
          if (!w) w0 = 0;
          if (!this.gV || !w || w === w0) return;
          w0 = w;
          this.resize();
          this.draw();
          this.drawMini();
        }).observe(this.canvas);
      }
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SVG CHARTS
  // ════════════════════════════════════════════════════════════════════════
  const xfmtHour = (h) => (h % 24 === 0 ? '12a' : h < 12 ? h + 'a' : h === 12 ? '12p' : h - 12 + 'p');

  /* RG-1 F1 · a half-hour column draws only over this many readings. The engine publishes a median from 2,
     which the band then drew as if it stood on a night of data. A column under the floor is absent here. */
  const AGP_MIN_COLUMN_N = 10;
  const agpColumnDrawn = (b) => b.p50 != null && b.n != null && b.n >= AGP_MIN_COLUMN_N;

  // AGP percentile envelope — median line, IQR band, 10–90 band across the 24h clock
  function agpChart(hourly, opts) {
    opts = opts || {};
    const W = opts.W || 720,
      H = opts.H || 230,
      P = { l: 42, r: 14, t: 14, b: 24 };
    const pts = hourly.filter(agpColumnDrawn);
    if (pts.length < 4) return '<div style="padding:30px;text-align:center;color:var(--text3);font-size:12px">Not enough coverage across the 24-h clock to build an AGP envelope yet.</div>';
    const ymn = 40,
      // the highest edge that the chart draws; a column with no p90 gives its p75 or its median
      ymx = Math.max(260, Math.ceil((pts.reduce((m, b) => Math.max(m, b.p90 ?? b.p75 ?? b.p50), 0) + 20) / 20) * 20);
    const sx = (h) => P.l + (h / 24) * (W - P.l - P.r);
    const sy = (v) => H - P.b - ((Math.min(ymx, Math.max(ymn, v)) - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    /* R7 · a column holds the readings of its full width, so its percentiles draw at its MIDDLE. They
       drew at its left edge, 15 min early for a half-hour column, and the band stopped at 23:30. */
    const mx = (b) => sx(b.h + 12 / hourly.length);
    /* A1 · a column with no median is a HOLE in the 24-h clock, and a path never crosses it: the band and
       the median break at each absent column, so no line is drawn through hours nobody measured. */
    const runsOf = (drawn) => {
      const out = [];
      let cur = [];
      for (const b of hourly) {
        if (drawn(b)) cur.push(b);
        else if (cur.length) {
          out.push(cur);
          cur = [];
        }
      }
      if (cur.length) out.push(cur);
      return out;
    };
    const runs = runsOf(agpColumnDrawn);
    /* D11 · Low or High cells at an end of a column refuse its outer percentile. `sy(null)` is the floor of the
       axis, so the band fell to 40 mg/dL there. A band breaks at each column that lacks one of its two edges. */
    const band = (key0, key1) =>
      runsOf((b) => agpColumnDrawn(b) && b[key0] != null && b[key1] != null)
        .map((run) => {
          const up = run.map((b) => mx(b).toFixed(1) + ' ' + sy(b[key1]).toFixed(1));
          const dn = run
            .slice()
            .reverse()
            .map((b) => mx(b).toFixed(1) + ' ' + sy(b[key0]).toFixed(1));
          return 'M' + up.join(' L') + ' L' + dn.join(' L') + ' Z';
        })
        .join(' ');
    const line = (key) => runs.map((run) => run.map((b, k) => (k ? 'L' : 'M') + mx(b).toFixed(1) + ' ' + sy(b[key]).toFixed(1)).join(' ')).join(' ');
    // A single measured column between two holes has no neighbour to join, so it gets a dot.
    const dots = runs
      .filter((run) => run.length === 1)
      .map((run) => `<circle cx="${mx(run[0]).toFixed(1)}" cy="${sy(run[0].p50).toFixed(1)}" r="2.4" fill="${C.teal}"/>`)
      .join('');
    const noEdge = (b) => ['p10', 'p25', 'p75', 'p90'].filter((k) => b[k] == null);
    const nCut = pts.filter((b) => noEdge(b).length).length;
    const cutLine = nCut
      ? `<div class="ctx-note">The band stops at ${nCut} of ${pts.length} half-hours. Low or High readings with no number fall there, so an edge of the band is not known.</div>`
      : '';
    // Each column states its own n; an absent column is shaded and says so.
    const colW = (W - P.l - P.r) / hourly.length;
    const clock = (h) => String(Math.floor(h)).padStart(2, '0') + ':' + (h % 1 ? '30' : '00');
    const cols = hourly
      .map((b) => {
        const absent = !agpColumnDrawn(b);
        const tip =
          clock(b.h) +
          ' · ' +
          (absent
            ? (b.p50 == null ? 'no median' : 'under the ' + AGP_MIN_COLUMN_N + '-reading floor') + ' (n=' + (b.n == null ? 0 : b.n) + ')'
            : 'median ' + GluDisp.val(b.p50) + ' ' + GluDisp.label() + ' · n=' + b.n + (noEdge(b).length ? ' · no ' + noEdge(b).join(', ') : ''));
        return `<rect x="${sx(b.h).toFixed(1)}" y="${P.t}" width="${colW.toFixed(1)}" height="${H - P.t - P.b}" fill="${absent ? C.axis : 'transparent'}" opacity="${absent ? '.14' : '1'}"><title>${tip}</title></rect>`;
      })
      .join('');
    // target band shading 70-180
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:auto">
    ${cols}
    <rect x="${P.l}" y="${sy(180).toFixed(1)}" width="${W - P.l - P.r}" height="${(sy(70) - sy(180)).toFixed(1)}" fill="${C.green}" opacity=".06"/>
    <line x1="${P.l}" y1="${sy(180).toFixed(1)}" x2="${W - P.r}" y2="${sy(180).toFixed(1)}" stroke="${C.green}" stroke-dasharray="4 4" opacity=".45"/>
    <line x1="${P.l}" y1="${sy(70).toFixed(1)}" x2="${W - P.r}" y2="${sy(70).toFixed(1)}" stroke="${C.green}" stroke-dasharray="4 4" opacity=".45"/>
    <path d="${band('p10', 'p90')}" fill="${C.blue}" opacity=".12"/>
    <path d="${band('p25', 'p75')}" fill="${C.blue}" opacity=".22"/>
    <path d="${line('p50')}" fill="none" stroke="${C.teal}" stroke-width="2.4" stroke-linejoin="round"/>
    ${dots}
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${C.axis}"/>
    ${[54, 70, 180, 250]
      .filter((v) => v >= ymn && v <= ymx)
      .map((v) => `<text x="${P.l - 6}" y="${(sy(v) + 3).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${GluDisp.tick(v)}</text>`)
      .join('')}
    ${[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => `<text x="${sx(h).toFixed(1)}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${xfmtHour(h)}</text>`).join('')}
  </svg>${cutLine}`;
  }

  /* A refusal states that nothing was drawn, and why. It is never an empty chart. */
  function refusalBlock(msg) {
    return '<div class="ctx-note" style="color:var(--amber)">\u26a0 ' + msg + '</div>';
  }
  /* A6 · a value that was not measured prints a dash and grades neutral. `null < 6` is true in JS, so an absent
     number graded ok and printed `null%`. */
  function pctText(v) {
    return v == null || !Number.isFinite(v) ? '\u2014' : v + '%';
  }
  function gradeOf(v, fn) {
    return v == null || !Number.isFinite(v) ? 'neutral' : fn(v);
  }

  // TIR stacked horizontal bar (HTML — crisp text, easy legend)
  /* GQ-1 (report 251 N1) · `nTir` is the denominator of the five shares: the analysed cells plus the
     censored Low and High rows. The caller passed the raw reading count, which the shares do not
     divide by. `nBridged` is the part of that denominator the cleaner interpolated across a short gap. */
  function tirBar(tir, nTir, nBridged) {
    const segs = [
      { k: 'tar2', reg: 'TAR >250', v: tir.tar2, col: BAND.vhigh, lbl: 'Very High', sub: GluDisp.cmp('>', 250) },
      { k: 'tar1', reg: 'TAR 181–250', v: tir.tar1, col: BAND.high, lbl: 'High', sub: GluDisp.range(181, 250) },
      { k: 'tir', reg: 'Time in Range', v: tir.tir, col: BAND.tir, lbl: 'In Range', sub: GluDisp.range(70, 180) },
      { k: 'tbr1', reg: 'TBR 54–69', v: tir.tbr1, col: BAND.low, lbl: 'Low', sub: GluDisp.range(54, 69) },
      { k: 'tbr2', reg: 'TBR <54', v: tir.tbr2, col: BAND.vlow, lbl: 'Very Low', sub: GluDisp.cmp('<', 54) }
    ];
    const bar = segs.map((s) => `<div class="tir-seg" style="flex:${Math.max(0.0001, s.v)};background:${s.col}" title="${s.lbl} ${s.v}%">${s.v >= 7 ? `<span>${s.v}%</span>` : ''}</div>`).join('');
    const legend = segs
      .map(
        (s) =>
          `<div class="tir-leg">${evBadge(s.reg)}<span class="tir-dot" style="background:${s.col}"></span><span class="tir-leg-l">${s.lbl}</span><span class="tir-leg-s">${s.sub} ${GluDisp.label()}</span><b>${s.v}%</b></div>`
      )
      .join('');
    /* A5 · the share is only as good as the count behind it: print the readings it was taken over. */
    const n = nTir == null || !Number.isFinite(nTir) ? '\u2014' : nTir.toLocaleString();
    const bridged = nBridged != null && Number.isFinite(nBridged) && nBridged > 0 ? `, <b>${nBridged.toLocaleString()}</b> of them bridged across short gaps` : '';
    return `<div class="tir-bar">${bar}</div><div class="q-note tir-n">over <b>${n}</b> readings${bridged}</div><div class="tir-legend">${legend}</div>`;
  }

  // generic line chart (for daily trend / fusion overlays)
  function lineChart(pts, color, opts) {
    opts = opts || {};
    const W = opts.W || 680,
      H = opts.H || 150,
      P = { l: 46, r: 14, t: 14, b: 24 },
      n = pts.length;
    if (!n) return '';
    /* R3 · the points stay in the stored unit, and `opts.yfmt` writes the two axis labels. A glucose
       chart passes `GluDisp.axis`, so its labels follow the display unit of its header. */
    const yfmt = opts.yfmt || ((v) => v.toFixed(0));
    /* RG-1 A1 · a point with no y is a HOLE. It never reaches toFixed, never draws at 0 mg/dL, and the
       path breaks there, so no stroke joins the two measured neighbours across it. */
    const runs = [];
    let curRun = [];
    for (const p of pts) {
      if (p.y != null && isFinite(p.y)) curRun.push(p);
      else if (curRun.length) {
        runs.push(curRun);
        curRun = [];
      }
    }
    if (curRun.length) runs.push(curRun);
    if (!runs.length) return '';
    let ymn = opts.ymn != null ? opts.ymn : Infinity,
      ymx = opts.ymx != null ? opts.ymx : -Infinity,
      xmn = Infinity,
      xmx = -Infinity;
    for (const p of pts) {
      if (p.y == null || !isFinite(p.y)) continue;
      if (opts.ymn == null && p.y < ymn) ymn = p.y;
      if (opts.ymx == null && p.y > ymx) ymx = p.y;
      if (p.x < xmn) xmn = p.x;
      if (p.x > xmx) xmx = p.x;
    }
    if (ymx === ymn) ymx = ymn + 1;
    if (xmx === xmn) xmx = xmn + 1;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn)) * (W - P.l - P.r),
      sy = (y) => H - P.b - ((y - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    const line = runs.map((run) => run.map((p, k) => (k ? 'L' : 'M') + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1)).join(' ')).join(' ');
    const area = runs
      .map(
        (run) => `M${sx(run[0].x).toFixed(1)} ${H - P.b} ` + run.map((p) => 'L' + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1)).join(' ') + ` L${sx(run[run.length - 1].x).toFixed(1)} ${H - P.b} Z`
      )
      .join(' ');
    const xt = [];
    for (let i = 0; i <= 5; i++) xt.push(xmn + (i * (xmx - xmn)) / 5);
    const gid = 'g' + Math.random().toString(36).slice(2, 7);
    const bands = opts.tirBands
      ? `<rect x="${P.l}" y="${sy(Math.min(ymx, 180)).toFixed(1)}" width="${W - P.l - P.r}" height="${Math.max(0, sy(Math.max(ymn, 70)) - sy(Math.min(ymx, 180))).toFixed(1)}" fill="${C.green}" opacity=".07"/>`
      : '';
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:auto">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".22"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    ${bands}
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${C.axis}"/>
    ${opts.med != null ? `<line x1="${P.l}" y1="${sy(opts.med).toFixed(1)}" x2="${W - P.r}" y2="${sy(opts.med).toFixed(1)}" stroke="${color}" stroke-dasharray="4 4" opacity=".5"/>` : ''}
    <text x="${P.l - 6}" y="${(sy(ymx) + 4).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${yfmt(ymx)}</text>
    <text x="${P.l - 6}" y="${(sy(ymn) + 4).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${yfmt(ymn)}</text>
    ${xt.map((x) => `<text x="${sx(x).toFixed(1)}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${opts.xfmt ? opts.xfmt(x) : x.toFixed(0)}</text>`).join('')}
    <path d="${area}" fill="url(#${gid})"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round"/>
  </svg>`;
  }

  const dayOverlayMeasured = (d) => d.pts.filter((p) => !p.gap).length;
  const dayOverlayDrawn = (daysCells) => daysCells.filter((d) => dayOverlayMeasured(d) >= 3).length;

  // daily small-multiple overlay — every day's 24h trace, faint, with median day bold
  function dayOverlay(daysCells, opts) {
    opts = opts || {};
    const W = opts.W || 720,
      H = opts.H || 200,
      P = { l: 42, r: 14, t: 12, b: 22 };
    const ymn = 40,
      ymx = opts.ymx || 300;
    const sx = (h) => P.l + (h / 24) * (W - P.l - P.r),
      sy = (v) => H - P.b - ((Math.min(ymx, Math.max(ymn, v)) - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    /* A3 · a gap marker (`gap: true`, no value) lifts the pen: the path breaks there and never joins the
       cells on either side. A day with fewer than 3 measured points draws nothing, and dayOverlayDrawn
       counts the days that did draw. */
    const traces = daysCells
      .map((d) => {
        if (dayOverlayMeasured(d) < 3) return '';
        const segs = [];
        let seg = [];
        for (const p of d.pts) {
          if (p.gap) {
            if (seg.length) segs.push(seg);
            seg = [];
          } else seg.push(p);
        }
        if (seg.length) segs.push(seg);
        const dpath = segs.map((sg) => sg.map((p, k) => (k ? 'L' : 'M') + sx(p.h).toFixed(1) + ' ' + sy(p.v).toFixed(1)).join(' ')).join(' ');
        return `<path d="${dpath}" fill="none" stroke="${C.teal}" stroke-width="1" opacity=".18"/>`;
      })
      .join('');
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:auto">
    <rect x="${P.l}" y="${sy(180).toFixed(1)}" width="${W - P.l - P.r}" height="${(sy(70) - sy(180)).toFixed(1)}" fill="${C.green}" opacity=".06"/>
    ${[70, 180].map((v) => `<line x1="${P.l}" y1="${sy(v).toFixed(1)}" x2="${W - P.r}" y2="${sy(v).toFixed(1)}" stroke="${C.green}" stroke-dasharray="4 4" opacity=".4"/>`).join('')}
    ${traces}
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    ${[54, 70, 180, 250].map((v) => `<text x="${P.l - 6}" y="${(sy(v) + 3).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${GluDisp.tick(v)}</text>`).join('')}
    ${[0, 6, 12, 18, 24].map((h) => `<text x="${sx(h).toFixed(1)}" y="${H - 6}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${xfmtHour(h)}</text>`).join('')}
  </svg>`;
  }

  // glucose distribution histogram with TIR zones
  function distribution(vals, opts) {
    opts = opts || {};
    /* A7 · no readings is no histogram. An empty list drew 28 empty bars, which read as a measured flat zero. */
    if (!vals || !vals.length) return refusalBlock('No glucose readings to draw — the distribution needs at least one measured value.');
    const W = opts.W || 340,
      H = opts.H || 200,
      P = { l: 34, r: 10, t: 10, b: 24 };
    const lo = 40,
      hi = Math.max(260, Math.ceil(Math.max(...vals.slice(0, 1), ...[opts.max || 280]) / 20) * 20);
    const nb = 28,
      bins = new Array(nb).fill(0);
    for (const v of vals) {
      /* RG-1 A2 · an absent reading is in no bin. `null - lo` is a number, and it landed in the lowest one. */
      if (v == null || !Number.isFinite(v)) continue;
      const b = Math.min(nb - 1, Math.max(0, Math.floor(((v - lo) / (hi - lo)) * nb)));
      bins[b]++;
    }
    const mx = Math.max(...bins) || 1;
    const bw = (W - P.l - P.r) / nb;
    const colOf = (v) => (v < CUT.vlow ? BAND.vlow : v < CUT.low ? BAND.low : v <= CUT.high ? BAND.tir : v <= CUT.vhigh ? BAND.high : BAND.vhigh);
    const bars = bins
      .map((c, i) => {
        const v = lo + ((i + 0.5) / nb) * (hi - lo);
        const h = (c / mx) * (H - P.t - P.b);
        const x = P.l + i * bw;
        const y = H - P.b - h;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${h.toFixed(1)}" fill="${colOf(v)}" opacity=".85"/>`;
      })
      .join('');
    const sx = (v) => P.l + ((v - lo) / (hi - lo)) * (W - P.l - P.r);
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto">
    ${bars}
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    ${[70, 180].map((v) => `<line x1="${sx(v).toFixed(1)}" y1="${P.t}" x2="${sx(v).toFixed(1)}" y2="${H - P.b}" stroke="${C.green}" stroke-dasharray="3 3" opacity=".5"/>`).join('')}
    ${[54, 100, 180, 250]
      .filter((v) => v <= hi)
      .map((v) => `<text x="${sx(v).toFixed(1)}" y="${H - 7}" fill="${C.dim}" font-size="8.5" text-anchor="middle" font-family="IBM Plex Mono,monospace">${GluDisp.tick(v)}</text>`)
      .join('')}
  </svg>`;
  }

  /* GB-1 · THE DISC SITS ON THE SERIES, NOT ON THE TITLE. A chart title carried the `Mean glucose` disc
     over a median, two percentile bands, raw day traces and a histogram, and none of them is the mean.
     Each legend below names every series its chart draws and puts one disc before each name. A series
     that is itself a registry metric resolves through `evBadge`. A raw reading, or an order statistic
     of the readings, has no registry entry, so it takes the `measured` disc with its own cite — the
     registry header grades raw glucose statistics `measured`. A chart that drew nothing gets no legend. */
  const rawDisc = (cite) => (global.MetricRegistry ? global.MetricRegistry.badge('measured', cite) : '');
  function seriesLegend(items) {
    if (!items.length) return '';
    return (
      '<div class="scope-legend">' +
      items.map((i) => `<span>${i.ev}${i.col ? `<span class="lg-sw" style="background:${i.col}${i.op ? ';opacity:' + i.op : ''}"></span>` : ''}${i.label}</span>`).join('') +
      '</div>'
    );
  }
  function agpLegend(hourly) {
    if (!Array.isArray(hourly) || hourly.filter(agpColumnDrawn).length < 4) return '';
    return seriesLegend([
      { ev: rawDisc('AGP median — the 50th percentile of the readings in each half-hour column; a direct order statistic'), col: C.teal, label: 'median' },
      { ev: rawDisc('AGP inner band — the 25th to 75th percentile of the readings in each half-hour column; direct order statistics'), col: C.blue, op: '.5', label: 'IQR 25–75' },
      { ev: rawDisc('AGP outer band — the 10th to 90th percentile of the readings in each half-hour column; direct order statistics'), col: C.blue, op: '.25', label: '10–90 band' }
    ]);
  }
  function dayOverlayLegend(daysCells) {
    if (!Array.isArray(daysCells) || !dayOverlayDrawn(daysCells)) return '';
    return seriesLegend([{ ev: rawDisc('One day of sensor glucose readings on the 24-h clock — direct readings'), col: C.teal, op: '.5', label: 'one day of readings' }]);
  }
  /* R8 · the list holds grid cells, and a part of them can be cells that the cleaner filled across a
     short gap. The legend said "a direct count" of readings. It now names the cells and gives the count
     of the filled ones, as the TIR card does. An absent count says that it is absent. */
  function distributionLegend(vals, nBridged) {
    if (!Array.isArray(vals) || !vals.some((v) => v != null && Number.isFinite(v))) return '';
    const known = nBridged != null && Number.isFinite(nBridged);
    const tail = !known
      ? ' \u00b7 the count of cells filled across short gaps is not known'
      : nBridged > 0
        ? ' \u00b7 ' + nBridged.toLocaleString() + ' of them filled across short gaps'
        : ' \u00b7 none filled across a gap';
    return seriesLegend([
      { ev: rawDisc('Count of grid cells with a glucose value in each glucose bin. A cell filled across a short gap is in the count'), col: BAND.tir, label: 'cells per bin' + tail }
    ]);
  }
  function fusionLegend(items) {
    if (!(items || []).some((i) => Number.isFinite(i.x) && Number.isFinite(i.y))) return '';
    return seriesLegend([
      { ev: evBadge('Autonomic risk'), label: 'x · autonomic risk' },
      { ev: evBadge('Glycemic variability'), label: 'y · glycemic variability' }
    ]);
  }

  // ── FUSION scatter: autonomic-risk vector (x) vs glycemic variability (y) ──
  function fusionScatter(items, opts) {
    opts = opts || {};
    const W = opts.W || 340,
      H = opts.H || 300,
      P = 38;
    // items: {x,y,label,col}
    /* A4 · a point with an absent coordinate is not drawn. A null y mapped to the axis floor and an app-written
       0.5 stood in for a missing x; both read as measurements. */
    items = (items || []).filter((i) => Number.isFinite(i.x) && Number.isFinite(i.y));
    if (!items.length) return refusalBlock(opts.absentMsg || 'No point to draw — an axis value was not measured for this night.');
    const xs = items.map((i) => i.x),
      ys = items.map((i) => i.y);
    const xmn = Math.min(...xs, opts.xmn ?? 0),
      xmx = Math.max(...xs, opts.xmx ?? 1);
    const ymn = Math.min(...ys, opts.ymn ?? 0),
      ymx = Math.max(...ys, opts.ymx ?? 50);
    const sx = (v) => P + ((v - xmn) / (xmx - xmn || 1)) * (W - 2 * P),
      sy = (v) => H - P - ((v - ymn) / (ymx - ymn || 1)) * (H - 2 * P);
    const dots = items
      .map(
        (i) =>
          `<g><circle cx="${sx(i.x).toFixed(1)}" cy="${sy(i.y).toFixed(1)}" r="6" fill="${i.col || C.teal}" opacity=".9"/>${i.label ? `<text x="${sx(i.x).toFixed(1)}" y="${(sy(i.y) - 10).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${i.label}</text>` : ''}</g>`
      )
      .join('');
    // The first and the last number of each axis, and the middle one.
    const tick = (v) => +v.toFixed(2),
      tx = (x, y, a, v) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="${a}" font-family="IBM Plex Mono,monospace">${tick(v)}</text>`,
      marks = [0, 0.5, 1].map((q) => tx(sx(xmn + q * (xmx - xmn)), H - P + 12, 'middle', xmn + q * (xmx - xmn)) + tx(P - 4, sy(ymn + q * (ymx - ymn)) + 3, 'end', ymn + q * (ymx - ymn))).join('');
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-width:360px;margin:0 auto;display:block">
    <line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" stroke="${opts.axisCol || C.axis}"/>
    <line x1="${P}" y1="${P}" x2="${P}" y2="${H - P}" stroke="${opts.axisCol || C.axis}"/>
    ${marks}${dots}
    <text x="${W / 2}" y="${H - 8}" fill="${C.dim}" font-size="10" text-anchor="middle" font-family="IBM Plex Mono,monospace">${opts.xlab || 'autonomic risk →'}</text>
    <text x="12" y="${H / 2}" fill="${C.dim}" font-size="10" text-anchor="middle" font-family="IBM Plex Mono,monospace" transform="rotate(-90 12 ${H / 2})">${opts.ylab || 'glycemic variability →'}</text>
  </svg>`;
  }

  global.GLUUI = {
    dayText,
    alignText,
    GlucoScope,
    agpChart,
    agpColumnDrawn,
    AGP_MIN_COLUMN_N,
    tirBar,
    lineChart,
    dayOverlay,
    dayOverlayDrawn,
    distribution,
    fusionScatter,
    agpLegend,
    dayOverlayLegend,
    distributionLegend,
    fusionLegend,
    cadToken,
    hypoCountHtml,
    refusalBlock,
    pctText,
    gradeOf,
    excursionCountHtml,
    refusedDays,
    refusedWhy,
    REFUSED_WHY,
    cadState,
    cadText,
    gridText,
    durText,
    activeText,
    signedText,
    rateText,
    sevHigh,
    alignedText,
    cadNote,
    CAD_UNKNOWN,
    COLORS: C,
    BAND,
    CUT,
    disp: GluDisp
  };
  global.GluDisp = GluDisp;
})(window);

// ESM-MIGRATION Phase 1: the node's UI surface, consumed by glucodex-app.js via `import { GLUUI }`.
// (GluDisp/evBadge stay window globals — read there by the still-classic profile + app's other refs.)
export const GLUUI = window.GLUUI;
