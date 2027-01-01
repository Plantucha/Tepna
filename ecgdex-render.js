/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   ECGDex · RENDER  (ecgdex-render.js)
   ────────────────────────────────────────────────────────────────────────
   · ECGScope — canvas waveform explorer with a multi-resolution min/max
     envelope pyramid (NEVER subsample — that aliases away R-peaks), pan/zoom,
     R-peak markers, and greyed SQI-excluded spans.
   · hand-rolled inline-SVG charts (tachogram · Poincaré · hypnogram ·
     CVHR HR-cycling · rMSSD trend) — the PulseDex template-string pattern.
   Exposes window.ECGUI
   ════════════════════════════════════════════════════════════════════════ */

// ── evidence badge hook (System-Cohesion) — resolves a badge from a rendered
// label via EcgRegistry (ecgdex-registry.js). Zero-touch: any emit site that
// passes a known metric label gets a badge automatically. Safe no-op if the
// registry is unloaded. Global so app.js can call it directly.
function evBadge(label, fallback) {
  try {
    return (window.EcgRegistry && window.EcgRegistry.badgeForLabel(label, fallback !== false)) || '';
  } catch {
    return '';
  }
}
// ESM-MIGRATION: this module scopes evBadge away from the global — publish it so the classic profile
// and the ESM app's bare `evBadge(...)` calls still resolve (mirrors glucodex-render).
window.evBadge = evBadge;

(function (global) {
  'use strict';

  /* The number card, the icon, the small trend and the line chart are shared (`dex-parts-render.js`). */
  const {
    COLORS: C,
    num: ovNum,
    icon: ovIcon,
    badge: ovBadge,
    tile: ovTile,
    sparkline,
    chartW,
    breakAtGaps,
    outlierTop,
    extent,
    leftOut,
    hatchDef,
    hatchRect,
    hatchNote,
    axisStops,
    lineChart,
    arrMinL,
    arrMaxL
  } = global.DexParts;

  // ─── envelope pyramid ─────────────────────────────────────────────────────────
  function buildEnvelope(int16, factor) {
    const n = Math.ceil(int16.length / factor);
    const mins = new Int16Array(n),
      maxs = new Int16Array(n);
    for (let b = 0; b < n; b++) {
      let lo = 32767,
        hi = -32768;
      const s = b * factor,
        e = Math.min(s + factor, int16.length);
      for (let i = s; i < e; i++) {
        const v = int16[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      mins[b] = lo;
      maxs[b] = hi;
    }
    return { mins, maxs, factor };
  }

  /* ── ECGScope time-axis arithmetic, hoisted out of the canvas draw ──────────────────────────────
     DEEP-SCOUT-HOLLOW-GATES-FOLLOWUPS §RN's last open finding. Both of these lived INSIDE
     `ECGScope.draw()`, between a `getContext('2d')` and a `fillText`, so no assertion could reach them
     and a wrong divisor — `t/60 → t/30`, doubling every minute label — shipped green. They are pure
     functions of `secSpan`/`t`, so the fix is the EXTRACTION path §RN wave 2 already used three times
     (tanakaHRmax · hrvRmssdClass · oxySpo2NightCV) rather than a canvas shim for one LOW finding.
     Behaviour-identical: same expressions, same call sites, so this is compute-inert. */
  function scopeAxisTick(secSpan) {
    // Aim for ~8 gridlines. Past 120 s the axis switches to MINUTES, so the tick is rounded up to a
    // whole minute — otherwise the labels below would read the same integer twice in a row.
    if (secSpan > 120) return Math.ceil(secSpan / 8 / 60) * 60;
    return secSpan / 8 > 1 ? Math.ceil(secSpan / 8) : secSpan / 8 > 0.2 ? 0.5 : 0.2;
  }
  function scopeAxisLabel(t, secSpan) {
    // `t` is ALWAYS seconds; only the presentation changes. The /60 is the seconds→minutes conversion
    // that §RN planted a defect in — it is the whole reason this function exists.
    if (secSpan > 120) return (t / 60).toFixed(0) + 'm';
    return secSpan > 12 ? t.toFixed(0) + 's' : t.toFixed(1) + 's';
  }

  /** Clock time of a sample, on the beat axis, so a dropout does not move it. Null with no start time. */
  function scopeClock(scope, samp, tenths) {
    const t0 = scope.data && scope.data.t0Ms;
    if (!Number.isFinite(t0) || !global.ECGNight) return null;
    const sec = global.ECGNight.sampleToSec(samp, scope.times, scope.peakSamp, scope.fs);
    /* Rounded, as the elapsed time beside it is. */
    const unit = tenths ? 100 : 1000;
    return Number.isFinite(sec) ? new Date(Math.round((t0 + sec * 1000) / unit) * unit).toISOString().slice(11, tenths ? 21 : 19) : null;
  }
  /** The text of each mark: the clock time with the elapsed time beside it, or the clock time alone where the
      room is small. `every` leaves out marks that would touch. */
  function scopeTickTexts(marks, room, widthOf) {
    const both = marks.map((m) => (m.clock ? m.clock + ' · ' + m.elapsed : m.elapsed)),
      short = marks.map((m) => m.clock || m.elapsed);
    const most = (a) => a.reduce((w, s) => Math.max(w, widthOf(s)), 0);
    if (most(both) <= room) return { text: both, every: 1 };
    return { text: short, every: Math.max(1, Math.ceil(most(short) / room)) };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ECGScope — interactive canvas
  // ════════════════════════════════════════════════════════════════════════
  /* A canvas does not resolve `var()`, so its inks are read from the tokens at draw time. With no page
     (the headless harness) each ink takes its dark value. */
  /* On paper the place of a bar in its lane gives the class: [top, height] in parts of the lane. PVC fills it, PAC is
     the upper part, a beat that nobody could assess is the lower part, and a normal beat is a thin line. */
  const CLASS_FORM = { N: [0.46, 0.08], V: [0.12, 0.76], S: [0.12, 0.3], U: [0.58, 0.3] };
  function canvasInks() {
    const cs = typeof getComputedStyle === 'function' && typeof document !== 'undefined' && document.body ? getComputedStyle(document.body) : null;
    const v = (name, dark) => (cs && typeof cs.getPropertyValue === 'function' ? String(cs.getPropertyValue(name) || '').trim() : '') || dark;
    return {
      paper: !!cs && document.body.classList.contains('dx-paper'), // the forms tell the classes apart there, for a gray print
      teal: v('--teal', '#3DE0D0'),
      blue: v('--blue', '#58A6FF'),
      amber: v('--amber', '#FFB84D'),
      red: v('--red', '#FF6B7A'),
      purple: v('--purple', '#a78bfa'),
      text: v('--text2', '#a9bacb'),
      clsN: v('--cls-n', '#199e60'),
      clsV: v('--cls-v', '#d65db1'),
      clsS: v('--cls-s', '#4b93f0'),
      clsU: v('--cls-u', '#5d7186'),
      band: v('--scope-band', 'rgba(88,166,255,.16)'),
      dim: v('--dim', '#6F8096'),
      grid: v('--scope-grid', 'rgba(255,255,255,.05)'),
      gridMajor: v('--scope-grid-major', 'rgba(255,255,255,.12)'),
      low: v('--scope-low', 'rgba(255,107,122,.10)'),
      hole: v('--scope-hole', 'rgba(148,163,184,.22)'),
      mini: v('--scope-mini', 'rgba(61,224,208,.45)'),
      view: v('--scope-view', 'rgba(88,166,255,.18)')
    };
  }
  /* The finest pair of steps whose fine rule leaves 6 px or more. Time in seconds, voltage in µV. A
     null fine step means that only the heavy rule fits; two nulls mean that no rule fits. */
  function scopeGridSteps(pxPerSec, pxPerUv) {
    const pick = (steps, px) => {
      for (let i = 0; i < steps.length; i++) {
        if (steps[i] * px >= 6) return i + 1 < steps.length ? [steps[i], steps[i + 1]] : [null, steps[i]];
      }
      return [null, null];
    };
    const t = pick([0.04, 0.2, 1, 5, 30, 300, 1800], pxPerSec);
    const v = pick([100, 500, 2500, 10000], pxPerUv);
    return { tFine: t[0], tHeavy: t[1], vFine: v[0], vHeavy: v[1] };
  }
  function scopeGridNote(st) {
    const time = (s) => (s < 1 ? s * 1000 + ' ms' : s < 60 ? s + ' s' : s / 60 + ' min');
    const pair = (fine, heavy, fmt) => (heavy == null ? null : fine == null ? fmt(heavy) : fmt(fine) + ' / ' + fmt(heavy));
    return [pair(st.tFine, st.tHeavy, time), pair(st.vFine, st.vHeavy, (u) => u / 1000 + ' mV')].filter(Boolean).join(' · ');
  }

  class ECGScope {
    constructor(canvas, mini) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.mini = mini;
      this.mctx = mini ? mini.getContext('2d') : null;
      this.data = null;
      this.view = { start: 0, span: 0 }; // sample-domain viewport
      this.sel = null; // index of the selected beat
      /* The lanes share the plot's gutter and its view, so one instant has one x on both canvases. */
      const lanes = typeof document !== 'undefined' && document.getElementById ? document.getElementById('ecgLanes') : null;
      this.lanes = lanes && typeof lanes.getContext === 'function' ? lanes : null;
      this.lctx = this.lanes ? this.lanes.getContext('2d') : null;
      this._bindEvents();
    }

    setData(rec) {
      this.data = rec;
      this.fs = rec.fs;
      /* ── THE TIME AXIS RESTS ON THIS RATE, so the axis says where the rate came from (Tern batch
         121 A2, batch 131 F1) ──────────────────────────────────────────────────────────────────────
         `draw` converts samples to seconds at `start / this.fs` and the default window is
         `10 * this.fs` samples wide. When no counter in the file is usable, `ecgTimingResolve`
         falls back to 130 Hz and labels it `assumed`. Every tick on this axis then carries that
         guess and nothing on the canvas said so: a 100 Hz file drew its seconds 30 % short.
         ∅ `null` where the parser published no label — never a default of 'measured'. */
      this.fsSource = rec.fsSource != null ? rec.fsSource : null;
      this.N = rec.int16.length;
      // pyramid factors
      const factors = [1, 8, 64, 512, 4096];
      this.pyr = {};
      for (const f of factors) {
        this.pyr[f] = f === 1 ? null : buildEnvelope(rec.int16, f);
      }
      this.factors = factors;
      // peak times (sec) and sqi for overlays
      this.peakSamp = rec.refIdx ? Array.from(rec.refIdx) : rec.peaks || [];
      this.times = rec.times || [];
      this.sqi = rec.sqi || [];
      this.types = rec.morph ? rec.morph.types : null; // N/V/S ectopy classes
      /* ∅ F1 (Tern batch 148) — the spans in which the amplifier reported no movement, read from the
         DSP's whole-record scan (`ecgFlatSpans`). The greyed spans below are keyed to DETECTED BEATS,
         so a lead-off — which holds none — could never enter them, and the trace arm paints every
         sample it is given. These spans are on the sample axis this canvas draws, and they are the
         only statement on the strip that a stretch of it was never measured. */
      this.flatSpans = Array.isArray(rec.flatSpans) ? rec.flatSpans : [];
      // whole-recording amplitude range — the MINI-MAP's scale only (the main view scales per
      // window; see `_viewScale`)
      let lo = 32767,
        hi = -32768,
        step = Math.max(1, Math.floor(this.N / 40000));
      for (let i = 0; i < this.N; i += step) {
        const v = rec.int16[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const pad = (hi - lo) * 0.08 || 100;
      this.yLo = lo - pad;
      this.yHi = hi + pad;
      /* Default view: ~10 s from the first scored beat (or the whole record if short). The settling floor
         leaves the first minutes unscored, so a view from sample 0 showed a trace with no beat mark. */
      const tenS = Math.min(this.N, 10 * this.fs);
      const p0 = this.peakSamp.length ? this.peakSamp[0] - 0.6 * this.fs : 0;
      this.view = { start: Math.max(0, Math.min(this.N - tenS, p0)), span: tenS };
      this.sel = this.nearestBeat(this.view.start + tenS / 2);
      this.resize();
      this.draw();
      this.drawMini();
      renderOverview(this);
    }

    /* The left gutter holds the voltage labels and the lane names. Values in CSS px. */
    gutter(cssW) {
      return cssW < 560 ? 46 : 92;
    }
    /* The index of the beat nearest to a sample position, or null for a record with no beat. */
    nearestBeat(samp) {
      let best = null,
        d = Infinity;
      for (let k = 0; k < this.peakSamp.length; k++) {
        const e = Math.abs(this.peakSamp[k] - samp);
        if (e < d) {
          d = e;
          best = k;
        }
      }
      return best;
    }
    selectBeat(k) {
      if (!this.data || !(k >= 0 && k < this.peakSamp.length)) return;
      this.sel = k;
      const ps = this.peakSamp[k],
        { start, span } = this.view;
      if (ps < start + span * 0.04 || ps > start + span * 0.96) this.goToSec(ps / this.fs);
      else this.draw();
      renderBeatPanel(this);
    }
    /* The events with their place in the samples, in order. */
    eventSamples() {
      return ((this.data && this.data.events) || [])
        .filter((e) => Number.isFinite(e._sec))
        .map((e) => ({ e, samp: secToSample(e._sec, this.times, this.peakSamp, this.fs) }))
        .sort((a, b) => a.samp - b.samp);
    }
    /* Moves the window to the first event after its centre, and returns to the first one at the end. */
    nextEvent() {
      const ev = this.eventSamples();
      if (!ev.length) return;
      const c = this.view.start + this.view.span / 2;
      const { samp } = ev.find((x) => x.samp > c + 0.5 * this.fs) || ev[0];
      this.goToSec(samp / this.fs);
      this.selectBeat(this.nearestBeat(samp));
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      for (const cv of [this.canvas, this.lanes, this.mini]) {
        if (!cv) continue;
        const r = cv.getBoundingClientRect();
        cv.width = Math.max(2, Math.round(r.width * dpr));
        cv.height = Math.max(2, Math.round(r.height * dpr));
      }
    }

    _pickLevel(samplesPerPx) {
      // choose factor so factor ≈ samplesPerPx (one envelope cell per pixel)
      let best = 1;
      for (const f of this.factors) {
        if (f <= samplesPerPx) best = f;
      }
      return best;
    }

    /* ── THE Y SCALE IS PER-WINDOW, NOT PER-RECORDING ──────────────────────────────────────────
       `setData` measures the whole recording's min/max, and this used to be the scale for every
       view. One end-of-recording artifact spike therefore set the scale for the entire session, so
       a normal QRS drew as a small bump while the R-peak dots still sat in the right places —
       detection was never wrong, only the drawing (owner report 2026-10-18).
       The scale now comes from the window the view actually draws, read from the SAME source the
       trace reads: raw int16 at factor 1, the envelope's `mins`/`maxs` above it. What the scale
       covers is then what the path paints, at every zoom level.
       Percentile-clipped at 0.5/99.5 so an artifact INSIDE the window cannot flatten the beats
       beside it, and `draw` clips to the plot box so a clipped excursion stops at the axis. A
       degenerate window (every sample equal) keeps the old ±100 pad rather than dividing by zero.
       The MINI-MAP deliberately keeps the whole-recording scale: its job is the overview that shows
       where the spike is.
       Cached by `start|span|factor`, so re-drawing one view is identical every time and panning
       cannot jitter the baseline. */
    _viewScale(start, span, f) {
      const key = start + '|' + span + '|' + f;
      if (this._vsKey === key) return this._vs;
      const CAP = 20000;
      const lows = [],
        highs = [];
      if (f === 1) {
        const i0 = Math.max(0, Math.floor(start)),
          i1 = Math.min(this.N - 1, Math.ceil(start + span));
        const step = Math.max(1, Math.floor((i1 - i0 + 1) / CAP));
        for (let i = i0; i <= i1; i += step) {
          const v = this.data.int16[i];
          lows.push(v);
          highs.push(v);
        }
      } else {
        const env = this.pyr[f];
        const b0 = Math.max(0, Math.floor(start / f)),
          b1 = Math.min(env.mins.length - 1, Math.ceil((start + span) / f));
        const step = Math.max(1, Math.floor((b1 - b0 + 1) / CAP));
        for (let b = b0; b <= b1; b += step) {
          lows.push(env.mins[b]);
          highs.push(env.maxs[b]);
        }
      }
      let out;
      if (!lows.length) {
        out = { lo: this.yLo, hi: this.yHi };
      } else {
        lows.sort((a, b) => a - b);
        highs.sort((a, b) => a - b);
        const q = (arr, pr) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(pr * (arr.length - 1))))];
        let lo = q(lows, 0.005),
          hi = q(highs, 0.995);
        if (!(hi > lo)) {
          lo = lows[0];
          hi = highs[highs.length - 1];
        }
        const pad = (hi - lo) * 0.08 || 100;
        out = { lo: lo - pad, hi: hi + pad };
      }
      this._vsKey = key;
      this._vs = out;
      return out;
    }

    draw() {
      if (!this.data) return;
      const ctx = this.ctx,
        W = this.canvas.width,
        H = this.canvas.height;
      const dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, W, H);
      const K = canvasInks();
      const padL = this.gutter(W / dpr) * dpr,
        padR = 10 * dpr,
        padT = 12 * dpr,
        padB = 22 * dpr;
      const plotW = W - padL - padR,
        plotH = H - padT - padB;
      const { start, span } = this.view;
      const samplesPerPx = (span / plotW) * dpr;
      const f = this._pickLevel(samplesPerPx);
      const vs = this._viewScale(start, span, f);
      const sy = (v) => padT + ((vs.hi - v) / (vs.hi - vs.lo)) * plotH;

      const secStart = start / this.fs,
        secSpan = span / this.fs;
      const sx = (t) => padL + ((t - secStart) / secSpan) * plotW;

      /* ── THE GRID IS A SCALE ── the rules sit on whole multiples of a named time and a named
         voltage, so they move and stretch with the trace. The heavy rules are the ECG paper's own,
         200 ms and 0.5 mV, with 40 ms and 0.1 mV between them. A zoom that would put the rules closer
         than 6 px takes the next step up. The legend under the plot names the steps in use. */
      const step = scopeGridSteps(plotW / secSpan / dpr, plotH / (vs.hi - vs.lo) / dpr);
      const rules = (at, n0, n1, vertical, col) => {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let k = n0; k <= n1; k++) {
          const p = Math.round(at(k)) + 0.5;
          ctx.moveTo(vertical ? p : padL, vertical ? padT : p);
          ctx.lineTo(vertical ? p : padL + plotW, vertical ? padT + plotH : p);
        }
        ctx.stroke();
      };
      const ruleT = (st, col) => st && rules((k) => sx(k * st), Math.ceil(secStart / st - 1e-9), Math.floor((secStart + secSpan) / st + 1e-9), true, col);
      const ruleV = (st, col) => st && rules((k) => sy(k * st), Math.ceil(vs.lo / st), Math.floor(vs.hi / st), false, col);
      ruleT(step.tFine, K.grid);
      ruleV(step.vFine, K.grid);
      ruleT(step.tHeavy, K.gridMajor);
      ruleV(step.vHeavy, K.gridMajor);
      this.gridNote = scopeGridNote(step);
      const noteEl = typeof document !== 'undefined' && document.getElementById ? document.getElementById('scopeGridNote') : null;
      if (noteEl) noteEl.textContent = this.gridNote;

      // ── the selected beat's window ──
      const selP = this.sel != null ? this.peakSamp[this.sel] : null;
      if (selP != null) {
        const b0 = Math.max(padL, sx((selP - BEAT_PRE_S * this.fs) / this.fs)),
          b1 = Math.min(padL + plotW, sx((selP + BEAT_POST_S * this.fs) / this.fs));
        if (b1 > b0) {
          ctx.fillStyle = K.band;
          ctx.fillRect(b0, padT, Math.max(b1 - b0, 2 * dpr), plotH);
        }
      }

      // ── voltage axis, on the grid's own heavy rules ──
      ctx.fillStyle = K.text; // a canvas draws small letters thin, so they take the stronger ink
      ctx.font = 11 * dpr + 'px Inter, system-ui, sans-serif';
      ctx.textAlign = 'right';
      const vStep = step.vHeavy;
      if (vStep) {
        const every = Math.max(1, Math.ceil((22 * dpr) / ((vStep / (vs.hi - vs.lo)) * plotH)));
        for (let k = Math.ceil(vs.lo / vStep); k <= Math.floor(vs.hi / vStep); k++) {
          if (k % every) continue;
          const y = sy(k * vStep);
          if (y > padT + 4 * dpr && y < padT + plotH - 2 * dpr) ctx.fillText(((k * vStep) / 1000).toFixed(1) + (padL > 60 * dpr ? ' mV' : ''), padL - 8 * dpr, y + 4 * dpr);
        }
      }

      // time axis
      const tick = scopeAxisTick(secSpan);
      ctx.textAlign = 'center';
      /* An assumed rate gives no clock time: the marks stay seconds, as the marker at the right edge says. */
      const marks = [];
      for (let t = Math.ceil(secStart / tick) * tick; t < secStart + secSpan; t += tick)
        marks.push({ t, elapsed: scopeAxisLabel(t, secSpan), clock: this.fsSource === 'assumed' ? null : scopeClock(this, t * this.fs, tick < 1) });
      const wide = (s) => ctx.measureText(s).width,
        lab = scopeTickTexts(marks, (tick / secSpan) * plotW - 10 * dpr, wide);
      marks.forEach((m, i) => {
        const x = padL + ((m.t - secStart) / secSpan) * plotW;
        // a label at the edge would be cut
        if (i % lab.every === 0 && x < W - 24 * dpr && x + wide(lab.text[i]) / 2 < W) ctx.fillText(lab.text[i], x, H - 7 * dpr);
      });
      /* …and the axis names an assumed rate once, at its right edge. One marker, not one per tick:
         the statement is about the whole axis. */
      if (this.fsSource === 'assumed') {
        ctx.textAlign = 'right';
        ctx.fillStyle = K.amber;
        ctx.fillText('⚠ seconds from an assumed ' + this.fs + ' Hz', padL + plotW, H - 5 * dpr);
        ctx.textAlign = 'center';
        ctx.fillStyle = K.text;
      }

      // ── greyed SQI-excluded spans ──
      if (this.sqi.length && this.times.length) {
        ctx.fillStyle = K.low;
        let runS = null;
        for (let k = 0; k < this.sqi.length; k++) {
          const bad = this.sqi[k] < 0.3;
          const ts = this.times[k];
          if (bad && runS === null) runS = ts;
          if ((!bad || k === this.sqi.length - 1) && runS !== null) {
            const te = ts;
            const x0 = padL + ((runS - secStart) / secSpan) * plotW;
            const x1 = padL + ((te - secStart) / secSpan) * plotW;
            if (x1 > padL && x0 < padL + plotW) ctx.fillRect(Math.max(padL, x0), padT, Math.min(padL + plotW, x1) - Math.max(padL, x0), plotH);
            runS = null;
          }
        }
      }

      // ── flat spans: the amplifier reported no movement, so nothing here was measured (∅ F1) ──
      if (this.flatSpans.length) {
        for (let k = 0; k < this.flatSpans.length; k++) {
          const sp = this.flatSpans[k];
          if (!sp || !(sp.t1 > sp.t0)) continue;
          if (sp.t1 < secStart || sp.t0 > secStart + secSpan) continue;
          const x0 = Math.max(padL, padL + ((sp.t0 - secStart) / secSpan) * plotW);
          const x1 = Math.min(padL + plotW, padL + ((sp.t1 - secStart) / secSpan) * plotW);
          if (!(x1 > x0)) continue;
          ctx.fillStyle = K.hole;
          ctx.fillRect(x0, padT, x1 - x0, plotH);
          /* The label is the point of the span, not decoration: the shading alone reads as a
             quality tint, and this strip's other tint means low beat quality — a different
             sentence. Drawn only where the span is wide enough to hold the words. */
          if (x1 - x0 > 96 * dpr) {
            ctx.save();
            ctx.fillStyle = K.dim;
            ctx.textAlign = 'center';
            ctx.fillText('flat trace — not measured', (x0 + x1) / 2, padT + 12 * dpr);
            ctx.restore();
          }
        }
      }

      // ── waveform via envelope ──
      /* CLIPPED to the plot box. The window scale can leave a sample outside it — a percentile-clipped
         artifact, or an ectopy label at the top edge — and without the clip the path paints over the
         time axis instead of stopping at it. */
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();
      ctx.strokeStyle = K.teal;
      ctx.lineWidth = (f === 1 ? 1.6 : 1) * dpr;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      if (f === 1) {
        // direct polyline
        const i0 = Math.max(0, Math.floor(start)),
          i1 = Math.min(this.N - 1, Math.ceil(start + span));
        let first = true;
        for (let i = i0; i <= i1; i++) {
          const x = padL + ((i - start) / span) * plotW;
          const y = sy(this.data.int16[i]);
          if (first) {
            ctx.moveTo(x, y);
            first = false;
          } else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else {
        const env = this.pyr[f];
        const b0 = Math.max(0, Math.floor(start / f)),
          b1 = Math.min(env.mins.length - 1, Math.ceil((start + span) / f));
        for (let b = b0; b <= b1; b++) {
          const x = padL + ((b * f - start) / span) * plotW;
          ctx.moveTo(x, sy(env.maxs[b]));
          ctx.lineTo(x, sy(env.mins[b]));
        }
        ctx.stroke();
      }

      // ── R-peak markers (only when zoomed enough that they're distinguishable) ──
      if (span < 40 * this.fs && this.peakSamp.length) {
        for (let k = 0; k < this.peakSamp.length; k++) {
          const ps = this.peakSamp[k];
          if (ps < start || ps > start + span) continue;
          const tip = peakTip(this.data.int16, ps, this.fs);
          if (tip == null) continue; // ∅ no sample at this place, so there is no height to mark
          const x = padL + ((tip - start) / span) * plotW;
          const good = !this.sqi.length || this.sqi[k] >= 0.3;
          const typ = this.types ? this.types[k] : 'N';
          let col = good ? K.amber : K.red;
          if (typ === 'V')
            col = K.clsV; // PVC
          else if (typ === 'S') col = K.clsS; // PAC
          /* The window scale can put the top of a QRS past the plot box, and the clip then hid the
             marker with it. The marker stays inside the box. */
          const uv = this.data.int16[tip];
          const yTop = Math.max(padT + (typ === 'N' ? 5 : 17) * dpr, sy(uv) - 6 * dpr);
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(x, yTop, (typ === 'N' ? 3.4 : 4) * dpr, 0, 2 * Math.PI);
          if (K.paper && !good) {
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.5 * dpr;
            ctx.stroke(); // an open dot: a peak of low quality
          } else ctx.fill();
          /* ∅ S3 (Tern batch 156) — "NOT NORMAL" IS NOT A DIAGNOSIS. The classifier owns four
             labels, and 'U' is the one it writes for a beat it could not assess at all — low SQI, no
             plausible width, or a template it cannot match. The test here was `typ !== 'N'`, and the
             label was "not V means PAC", so every unassessed beat was drawn on the strip as an
             atrial ectopic. The marker now names only what the classifier named, and an unassessed
             beat carries '?' — the strip states that nobody read it, which the colour alone (the
             SQI gate) does not say. */
          const _mark = beatMarkLabel(typ);
          if (_mark) {
            ctx.fillStyle = col;
            ctx.font = 11 * dpr + 'px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(_mark, x, yTop - 5 * dpr);
          }
        }
      }
      this._timeLine(ctx, (n) => sx(n / this.fs), padT, plotH, K, dpr);
      ctx.restore();
      this.drawLanes(K);
    }

    /* ── THE LANES ── R peaks, beat class, signal quality and events, on the plot's view and gutter.
       A lane states only what the analysis holds: a beat the classifier could not read is grey, a flat
       span is hatched as not measured, and a window with no event says so in words. */
    drawLanes(K) {
      if (!this.lctx || !this.data) return;
      const ctx = this.lctx,
        W = this.lanes.width,
        H = this.lanes.height,
        dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, W, H);
      const padL = this.gutter(W / dpr) * dpr,
        plotW = W - padL - 10 * dpr,
        rowH = H / 4;
      const { start, span } = this.view;
      const x = (samp) => padL + ((samp - start) / span) * plotW;
      const end = start + span;
      const narrow = padL < 60 * dpr;
      const names = narrow ? ['R', 'Class', 'SQI', 'Event'] : ['R peaks', 'Beat class', 'Signal quality', 'Events'];
      ctx.font = 11 * dpr + 'px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left';
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = K.text;
        ctx.fillText(names[i], 2 * dpr, rowH * i + rowH / 2 + 4 * dpr);
        if (i) {
          ctx.fillStyle = K.grid;
          ctx.fillRect(0, Math.round(rowH * i), W, dpr);
        }
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, 0, plotW, H);
      ctx.clip();
      const P = this.peakSamp;
      if (this.sel != null) {
        const b0 = x(P[this.sel] - BEAT_PRE_S * this.fs),
          b1 = x(P[this.sel] + BEAT_POST_S * this.fs);
        ctx.fillStyle = K.band;
        ctx.fillRect(b0, 0, Math.max(b1 - b0, 2 * dpr), H);
      }
      /* A beat's segment runs to the middle of each neighbour interval. Past 0.8 s it stops, so a
         dropout stays open and does not take the class of the beat beside it. */
      const cap = 0.8 * this.fs;
      const vis = [];
      for (let k = 0; k < P.length; k++) if (P[k] > start - cap && P[k] < end + cap) vis.push(k);
      const seg = (k) => [x(P[k] - Math.min(cap, k > 0 ? (P[k] - P[k - 1]) / 2 : cap)), x(P[k] + Math.min(cap, k + 1 < P.length ? (P[k + 1] - P[k]) / 2 : cap))];
      const gap = vis.length && plotW / vis.length > 8 * dpr ? 1.5 * dpr : 0;
      const col = { N: K.clsN, V: K.clsV, S: K.clsS, U: K.clsU };
      const low = (k) => this.sqi.length && this.sqi[k] < 0.3;
      for (const k of vis) {
        ctx.fillStyle = low(k) ? K.red : K.amber;
        const tip = span < 40 * this.fs ? peakTip(this.data.int16, P[k], this.fs) : null;
        const half = K.paper && low(k); // a short mark: a peak of low quality
        ctx.fillRect(x(tip == null ? P[k] : tip) - dpr, rowH * (half ? 0.5 : 0.22), 2 * dpr, rowH * (half ? 0.28 : 0.56));
      }
      // rare classes last, and never under 2 px, so a wide window does not paint over them
      if (this.types)
        for (const cls of ['N', 'U', 'S', 'V'])
          for (const k of vis) {
            if (this.types[k] !== cls) continue;
            const [a, b] = seg(k);
            ctx.fillStyle = col[cls];
            const [top, tall] = K.paper ? CLASS_FORM[cls] : [0.24, 0.52];
            ctx.fillRect(a, rowH * (1 + top), Math.max(b - a - gap, (cls === 'N' ? 0.5 : 2) * dpr), rowH * tall);
          }
      if (this.sqi.length)
        for (const pass of [false, true])
          for (const k of vis) {
            if (!!low(k) !== pass || !Number.isFinite(this.sqi[k])) continue;
            const [a, b] = seg(k),
              h = Math.max(0.06, Math.min(1, this.sqi[k])) * rowH * 0.66;
            ctx.fillStyle = pass ? K.red : K.mini;
            ctx.fillRect(a, rowH * 2.85 - h, Math.max(b - a, dpr), h);
          }
      /* The settling floor: the trace is there and no beat of it was scored. */
      const st = this.data.settle;
      if (st && st.applied && Number.isFinite(st.a) && Number.isFinite(st.b))
        for (const [s0, s1] of [
          [0, st.a],
          [st.b, this.N]
        ]) {
          const a = Math.max(padL, x(s0)),
            b = Math.min(padL + plotW, x(s1));
          if (!(b > a)) continue;
          ctx.fillStyle = K.hole;
          ctx.fillRect(a, 0, b - a, rowH * 3);
          if (b - a > 190 * dpr) {
            ctx.fillStyle = K.text;
            ctx.fillText('settling time · not analysed', a + 8 * dpr, rowH * 1.5 + 4 * dpr);
          }
        }
      for (const sp of this.flatSpans) {
        if (!sp || !(sp.t1 > sp.t0)) continue;
        ctx.fillStyle = K.hole;
        ctx.fillRect(x(sp.t0 * this.fs), 0, x(sp.t1 * this.fs) - x(sp.t0 * this.fs), rowH * 3);
      }
      const ev = this.eventSamples().filter((o) => o.samp >= start && o.samp <= end);
      const yE = rowH * 3.5;
      let lastText = -Infinity;
      ctx.font = 11 * dpr + 'px Inter, system-ui, sans-serif';
      for (const { e, samp } of ev) {
        const ex = x(samp);
        ctx.fillStyle = K.purple;
        ctx.beginPath();
        ctx.moveTo(ex, yE - 5 * dpr);
        ctx.lineTo(ex + 5 * dpr, yE + 5 * dpr);
        ctx.lineTo(ex - 5 * dpr, yE + 5 * dpr);
        ctx.fill();
        const name = String(e.impulse).replace(/_/g, ' '),
          w = ctx.measureText(name).width;
        if (ev.length <= 6 && ex > lastText && ex + 10 * dpr + w < padL + plotW) {
          ctx.fillStyle = K.text;
          ctx.fillText(name, ex + 9 * dpr, yE + 4 * dpr);
          lastText = ex + 18 * dpr + w;
        }
      }
      if (!ev.length) {
        ctx.fillStyle = K.dim;
        ctx.fillText('no event in this window', padL + 4 * dpr, yE + 4 * dpr);
      }
      this._timeLine(ctx, x, 0, H, K, dpr);
      ctx.restore();
    }

    /* The time that the timeline of the night has selected (`ecgdex-night-render.js`), as a sample. */
    _timeLine(ctx, x, top, height, K, dpr) {
      if (this.cur == null || this.cur < this.view.start || this.cur > this.view.start + this.view.span) return;
      ctx.fillStyle = K.blue;
      ctx.fillRect(Math.round(x(this.cur)) - dpr, top, 2 * dpr, height);
    }

    drawMini() {
      if (!this.mctx) return;
      const ctx = this.mctx,
        W = this.mini.width,
        H = this.mini.height;
      ctx.clearRect(0, 0, W, H);
      const K = canvasInks();
      const env = this.pyr[4096] || this.pyr[512];
      if (!env) return;
      const sy = (v) => 2 + ((this.yHi - v) / (this.yHi - this.yLo)) * (H - 4);
      ctx.strokeStyle = K.mini;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const nB = env.mins.length;
      for (let px = 0; px < W; px++) {
        const b = Math.floor((px / W) * nB);
        ctx.moveTo(px, sy(env.maxs[b]));
        ctx.lineTo(px, sy(env.mins[b]));
      }
      ctx.stroke();
      /* The stretches that the analysis left out: settling time and flat trace. */
      ctx.save();
      ctx.beginPath();
      const st = this.data && this.data.settle;
      if (st && st.applied && Number.isFinite(st.a) && Number.isFinite(st.b)) {
        ctx.rect(0, 0, (st.a / this.N) * W, H);
        ctx.rect((st.b / this.N) * W, 0, W, H);
      }
      for (const sp of this.flatSpans || []) if (sp && sp.t1 > sp.t0) ctx.rect(((sp.t0 * this.fs) / this.N) * W, 0, Math.max(2, (((sp.t1 - sp.t0) * this.fs) / this.N) * W), H);
      ctx.clip();
      ctx.strokeStyle = K.dim;
      ctx.beginPath();
      for (let x = -H; x < W; x += 6) {
        ctx.moveTo(x, H);
        ctx.lineTo(x + H, 0);
      }
      ctx.stroke();
      ctx.restore();
      // viewport rect
      const x0 = (this.view.start / this.N) * W,
        x1 = ((this.view.start + this.view.span) / this.N) * W;
      ctx.fillStyle = K.view;
      ctx.fillRect(x0, 0, Math.max(2, x1 - x0), H);
      ctx.strokeStyle = K.blue;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0, 0.5, Math.max(2, x1 - x0), H - 1);
    }

    zoom(factor, centerFrac) {
      const c = this.view.start + this.view.span * (centerFrac == null ? 0.5 : centerFrac);
      let span = this.view.span * factor;
      span = Math.max(this.fs * 0.5, Math.min(this.N, span));
      let start = c - span * (centerFrac == null ? 0.5 : centerFrac);
      start = Math.max(0, Math.min(this.N - span, start));
      this.view = { start, span };
      this.draw();
      this.drawMini();
      this._emit();
    }
    pan(dSamples) {
      let start = this.view.start + dSamples;
      start = Math.max(0, Math.min(this.N - this.view.span, start));
      this.view.start = start;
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
    goToSec(sec) {
      let start = sec * this.fs - this.view.span / 2;
      start = Math.max(0, Math.min(this.N - this.view.span, start));
      this.view.start = start;
      this.draw();
      this.drawMini();
      this._emit();
    }
    setSpanSec(sec) {
      const c = this.view.start + this.view.span / 2;
      let span = Math.max(this.fs * 0.5, Math.min(this.N, sec * this.fs));
      let start = Math.max(0, Math.min(this.N - span, c - span / 2));
      this.view = { start, span };
      this.draw();
      this.drawMini();
      this._emit();
    }
    _emit() {
      if (this.onView) this.onView(this.view, this.fs, this.N);
      if (global.ECGNight) global.ECGNight.scopeMoved(this);
    }

    _bindEvents() {
      const cv = this.canvas;
      cv.addEventListener(
        'wheel',
        (e) => {
          if (!this.data) return;
          e.preventDefault();
          const r = cv.getBoundingClientRect();
          const g = this.gutter(r.width);
          const frac = Math.max(0, Math.min(1, (e.clientX - r.left - g) / (r.width - g - 10)));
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
        if (!drag || !this.data) return;
        const r = cv.getBoundingClientRect();
        const dPx = e.clientX - drag.x;
        const dSamp = (-dPx / (r.width - this.gutter(r.width) - 10)) * this.view.span;
        let start = Math.max(0, Math.min(this.N - this.view.span, drag.start + dSamp));
        this.view.start = start;
        this.draw();
        this.drawMini();
        this._emit();
      });
      const pick = (el, e) => {
        const r = el.getBoundingClientRect(),
          g = this.gutter(r.width);
        const k = this.nearestBeat(this.view.start + ((e.clientX - r.left - g) / (r.width - g - 10)) * this.view.span);
        if (k != null) this.selectBeat(k);
      };
      const end = (e) => {
        // a press that did not move is a click: it selects the nearest beat
        if (drag && this.data && e.type === 'pointerup' && Math.abs(e.clientX - drag.x) < 4) pick(cv, e);
        drag = null;
        cv.style.cursor = '';
      };
      if (this.lanes) this.lanes.addEventListener('click', (e) => this.data && pick(this.lanes, e));
      const nx = typeof document !== 'undefined' && document.getElementById ? document.getElementById('evNext') : null;
      if (nx && nx.addEventListener) nx.addEventListener('click', () => this.nextEvent());
      /* The page can change width with no window resize: the scroll bar appears with the results. */
      if (typeof ResizeObserver === 'function') {
        let w0 = 0;
        new ResizeObserver(() => {
          const w = Math.round(cv.getBoundingClientRect().width);
          /* A hidden page has width 0. Forget the width, so that the same width draws again. */
          if (!w) w0 = 0;
          if (!this.data || !w || w === w0) return;
          w0 = w;
          this.resize();
          this.draw();
          this.drawMini();
        }).observe(cv);
      }
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', end);
      // click on minimap to jump
      if (this.mini) {
        const jump = (e) => {
          const r = this.mini.getBoundingClientRect();
          const frac = (e.clientX - r.left) / r.width;
          let start = Math.max(0, Math.min(this.N - this.view.span, frac * this.N - this.view.span / 2));
          this.view.start = start;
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
        if (this.data) {
          this.resize();
          this.draw();
          this.drawMini();
        }
      });
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  //  THE FIRST SCREEN — tiles, selected beat, three panels
  // ════════════════════════════════════════════════════════════════════════
  /* Every figure here is read from the finished result. This block derives no metric: an absent value
     prints an em dash, and each figure carries its own registry badge. */
  const BEAT_PRE_S = 0.3,
    BEAT_POST_S = 0.5;
  const CLS_NAME = { N: 'Normal', V: 'PVC', S: 'PAC', U: 'Not assessed' };
  const CLS_VAR = { N: 'var(--cls-n)', V: 'var(--cls-v)', S: 'var(--cls-s)', U: 'var(--cls-u)' };
  const ovEl = (id) => (typeof document !== 'undefined' && document.getElementById ? document.getElementById(id) : null);

  /* `_sec` runs on the recorder's clock, and the plot runs on samples. After a dropout the two differ
     by its length, so an instant is placed from the beat nearest to it in time. An instant inside a
     dropout holds no sample: it goes to the edge, never past the next beat. */
  function secToSample(sec, times, peaks, fs) {
    const n = Math.min(times.length, peaks.length);
    let lo = 0,
      hi = n;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (times[m] <= sec) lo = m + 1;
      else hi = m;
    }
    const at = (k) => peaks[k] + (sec - times[k]) * fs;
    const a = lo - 1; // the last beat at or before the instant
    if (!n || !Number.isFinite(times[a < 0 ? 0 : a])) return sec * fs;
    if (a < 0) return at(0);
    if (lo >= n || !Number.isFinite(times[lo])) return at(a);
    return sec - times[a] <= times[lo] - sec ? Math.min(at(a), peaks[lo]) : Math.max(at(lo), peaks[a]);
  }

  /* The sample at the tip of the R wave, for the marker only. A beat time comes from the band-passed signal,
     and that filter has a delay of up to about 2 ms. The delay is almost the same for beats of one shape, so an
     interval hardly shows it. A marker at the beat time stood on the falling side of the wave (owner, 2026-12-29).
     This function moves no beat time. A beat that points down has its tip at the bottom. */
  const TIP_S = 0.015;
  function peakTip(raw, p, fs) {
    const c = Math.round(p);
    if (!raw || !Number.isFinite(raw[c])) return null;
    const near = Array.from(raw.slice(Math.max(0, c - Math.round(0.1 * fs)), c + Math.round(0.1 * fs) + 1)).sort((a, b) => a - b);
    const sign = raw[c] >= near[near.length >> 1] ? 1 : -1,
      w = Math.max(1, Math.round(TIP_S * fs));
    let tip = c;
    for (let i = Math.max(0, c - w); i <= c + w; i++) if (sign * raw[i] > sign * raw[tip]) tip = i;
    return tip;
  }

  /* The interval that ends at beat k, or the reason that nobody measured it. The recorder's clock and
     the sample count disagree across a dropout, and an amplifier at rest hides beats. */
  const BEAT_HOLE_S = 0.1;
  function beatInterval(scope, k) {
    if (!(k > 0)) return { ms: null, why: 'first beat of the recording' };
    const p = scope.peakSamp[k],
      q = scope.peakSamp[k - 1],
      fs = scope.fs,
      dSamp = (p - q) / fs,
      dClock = scope.times[k] - scope.times[k - 1];
    if (Number.isFinite(dClock) && Math.abs(dClock - dSamp) > BEAT_HOLE_S) return { ms: null, why: 'a dropout lies between the two beats' };
    if (scope.flatSpans.some((s) => s && s.t0 * fs < p && s.t1 * fs > q)) return { ms: null, why: 'a flat signal lies between the two beats' };
    return { ms: Math.round((Number.isFinite(dClock) ? dClock : dSamp) * 1000), why: null };
  }

  /* One reading of the AF screen for each place that prints it. Busit 0.3 is the screen. The earlier rule on
     the RR intervals prints beside it under its own name and decides nothing. A realm without the Busit file
     has the earlier rule as its answer, and `engine` says which one spoke. */
  const AF_VIEW = {
    'no-af': { tile: 'Clear', text: 'Clear', sev: 'neutral', sub: ' · does not exclude AF' },
    'short-episode': { tile: 'Watch', text: 'Watch: short irregular episode', sev: 'warn', sub: ' · look at the ECG strip' },
    'occasional-irregular': { tile: 'Watch', text: 'Watch: occasional irregularity', sev: 'warn', sub: ' · about 4 of 100 people without known AF also read Watch' },
    'possible-af': { tile: 'Flag', text: 'Flag: possible AF, confirm with a 12-lead ECG', sev: 'bad', sub: ' · noise or many early beats can cause it' },
    insufficient: { tile: '—', text: 'Insufficient', sev: 'neutral', sub: '' }
  };
  const AF_WHY = {
    'rate-under-100-hz': 'the signal has under 100 samples per second',
    'no-window-of-64-beats': 'no stretch held 64 beats',
    'windows-in-under-half-of-the-record': 'the windows of 64 beats cover under half of the recording'
  };
  function afView(af) {
    af = af || {};
    const v = AF_VIEW[af.verdict] || AF_VIEW.insufficient,
      busit = !!af.engine,
      pct = v === AF_VIEW.insufficient ? null : busit ? af.flaggedTimePct : af.suspiciousPct,
      why = busit
        ? AF_WHY[af.reason] || 'no window gave enough readable beats to screen'
        : af.windowsScored > 0
          ? 'no window gave a readable interval change'
          : 'no window gave enough readable beats to screen';
    const eps = busit && af.episodes ? af.episodes.length : 0,
      share = busit
        ? `${pct}% of the analysed time marked · ${ovNum(af.flaggedWindows)} of ${ovNum(af.windows)} windows of 64 beats${eps ? ` · ${eps} episode${eps === 1 ? '' : 's'}` : ''}${af.windowCoverPct != null && af.windowCoverPct < 50 ? ` · the windows cover ${af.windowCoverPct} % of the recording` : ''}`
        : `${pct}% of windows irregular${af.windowsTotal != null ? ` · ${ovNum(af.windowsScored)} of ${ovNum(af.windowsTotal)} windows scored` : ''}`;
    return { ...v, pct, why: pct == null ? why : null, share: pct == null ? 'not screened: ' + why : share, rr: (busit ? af.rrRule : af) || {} };
  }
  function rhythmTile(r) {
    /* A clear screen is no proof, so the tile says what it does not show and on how many windows it rests. */
    const af = (r.morph && r.morph.af) || {},
      v = afView(af);
    const afSub =
      v.pct == null
        ? 'unmeasured · ' + v.why
        : `${af.engine ? `${ovNum(af.flaggedWindows)} of ${ovNum(af.windows)} windows marked` : `${v.pct}% of ${ovNum(af.windowsScored)} windows irregular`}${af.verdict === 'no-af' ? '<br>does not rule out AF' : '<br>not a diagnosis'}`;
    return ovTile('shield', 'Rhythm screen', 'AF screen', v.tile, '', afSub, '');
  }
  function overviewTiles(r) {
    return nightTiles(r) + rhythmTile(r);
  }
  /* The four tiles that do not need the rhythm screen. */
  function nightTiles(r) {
    const tile = ovTile;
    const refused = r.epochsRefused || [];
    const ser = (key) =>
      (r.epochs || [])
        .map((e) => ({ x: e.tMin, y: e[key] }))
        .concat(refused.map((e) => ({ x: e.tMin, y: null })))
        .sort((a, b) => a.x - b.x);
    const basis = r.dispBasis === 'epoch-median' ? 'median of 5-min epochs' : 'whole recording';
    const absent = (reason) => 'unmeasured · ' + (reason || r.hrvAbsentReason || 'the analysis stated no reason');
    /* Without an epoch median the figure is the whole recording, and the label says so. */
    /* A night with no rate in any window stays absent: the mean of the whole recording holds the same noise. */
    const own = Number.isFinite(r.dispHr) || !!r.dispHrReason,
      hr = own ? r.dispHr : r.hr,
      hrBasis = (own ? basis : 'whole recording') + (r.dispBasis !== 'epoch-median' && window.ECGNight && window.ECGNight.cover(r.hrReadShare) ? ' · ' + window.ECGNight.cover(r.hrReadShare) : ''),
      hrWhy = r.dispHrReason && window.ECGNight ? window.ECGNight.why(r.dispHrReason) : r.dispHrReason;
    const an = r.analyzablePct;
    return (
      tile('heart', 'Heart rate', 'Mean HR', ovNum(hr), 'bpm', Number.isFinite(hr) ? hrBasis : absent(hrWhy), sparkline(ser('hr'))) +
      tile('pulse', 'rMSSD', 'rMSSD', ovNum(r.dispRm), 'ms', Number.isFinite(r.dispRm) ? basis : absent(), sparkline(ser('rmssd'))) +
      tile('pulse', 'SDNN', 'SDNN', ovNum(r.dispSd), 'ms', Number.isFinite(r.dispSd) ? basis : absent(), sparkline(ser('sdnn'))) +
      tile(
        'check',
        'Usable signal',
        '% Analyzable',
        ovNum(an),
        '%',
        Number.isFinite(an) ? 'of the recording is analyzable' : absent(r.analyzablePctReason),
        Number.isFinite(an) ? `<div class="ov-meter" aria-hidden="true"><i style="height:${Math.max(0, Math.min(100, an))}%"></i></div>` : ''
      )
    );
  }

  /* Three figures over the drift charts, read from the same two objects as the charts. No second clock,
     no tiles: the charts below then state the reason. */
  function clockTiles(dp, ax) {
    const st = ax && ax.ok !== false && ax.stability;
    const night = dp && dp.night;
    if (!st || !night) return '';
    const S = SQ_DRIFT_SERIES;
    const div = (dp.windows || []).map((w) => w.residFirstMs).filter(Number.isFinite);
    const rates = (dp.windows || []).map((w) => w.ppm).filter(Number.isFinite),
      all = (dp.windows || []).length;
    /* A rate that the engine measured and declined to use is no result (Clock Contract §7). */
    const refused = ax.applied === false ? ax.reason || 'the clock engine did not use this rate' : null;
    const curve = (refused ? [] : st.curve || []).filter((c) => c && c.tauSec > 0 && c.adevPpm > 0);
    const end = curve[curve.length - 1];
    const tile = (name, id, v, unit, sub) =>
      `<div class="ov-tile"><div class="ov-tb"><div class="ov-tl">${name}${ovBadge(id)}</div><div class="ov-tv">${v}${v === '—' ? '' : `<small>${unit}</small>`}</div><div class="ov-ts">${sub}</div></div></div>`;
    const span = Number.isFinite(night.spanMs) ? (night.spanMs / 3600000).toFixed(1) + ' h' : 'an unstated span';
    const unc = Number.isFinite(night.ppmUncertainty) ? '± ' + night.ppmUncertainty.toFixed(1) + ' ppm · ' : '';
    return (
      '<div class="ov-tiles clk-tiles">' +
      tile('Sensor clock rate', S.rate, refused ? '—' : ovNum(night.ppm, 1), 'ppm', refused ? 'refused · ' + refused : `${unc}${night.anchors} anchors over ${span}`) +
      tile('Divergence, low to high', S.divergence, div.length ? (arrMaxL(div) - arrMinL(div)).toFixed(0) : '—', 'ms', 'sensor clock against the recorder') +
      tile(
        'Allan deviation',
        S.allan,
        end ? (end.adevPpm >= 1 ? end.adevPpm.toFixed(1) : end.adevPpm.toPrecision(2)) : '—',
        'ppm',
        end ? `averaged over ${(end.tauSec / 60).toFixed(0)} min` : refused ? 'the clock rate was refused' : 'no curve for this recording'
      ) +
      tile(
        'Difference at the end',
        S.divergence,
        refused ? '—' : ovNum(ax.totalMs, 0),
        'ms',
        refused ? 'refused · ' + refused : Number.isFinite(ax.totalMs) ? 'the correction that the page applies' : 'the analysis stated no reason'
      ) +
      tile('Windows with a rate', S.rate, all ? String(rates.length) : '—', '', all ? `of ${all} five-minute windows` : 'no window was examined') +
      tile('Slowest window', S.rate, rates.length ? arrMinL(rates).toFixed(1) : '—', 'ppm', rates.length ? 'lowest rate of one window' : 'no window has a rate') +
      tile('Fastest window', S.rate, rates.length ? arrMaxL(rates).toFixed(1) : '—', 'ppm', rates.length ? 'highest rate of one window' : 'no window has a rate') +
      tile(
        'Largest step',
        S.divergence,
        refused || !Number.isFinite(ax.maxStepMs) ? '—' : ax.maxStepMs.toFixed(1),
        'ms',
        refused ? 'refused · ' + refused : Number.isFinite(ax.maxStepMs) ? 'between two points of the smoothed difference' : 'the analysis stated no reason'
      ) +
      tile(
        'Clock jumps',
        S.divergence,
        Array.isArray(dp.steps) && dp.stepsExamined > 0 ? String(dp.steps.length) : '—',
        '',
        Array.isArray(dp.steps) && dp.stepsExamined > 0 ? `of ${dp.stepsExamined.toLocaleString('en-US')} steps, limit ${dp.stepBoundMs / 1000} s` : dp.stepsReason || 'no step was examined'
      ) +
      tile('Noise at the shortest time', S.allan, curve[0] ? curve[0].adevPpm.toFixed(0) : '—', 'ppm', curve[0] ? `averaged over ${curve[0].tauSec.toFixed(1)} s` : 'no curve for this recording') +
      '</div>'
    );
  }

  /* THE DIRECTION OF THE MAIN WAVE, in words that a reader sees. `mainWave` of the result is the only input, so this
     decides nothing. It names no electrode as the cause, because an upright lead with a deep S wave reads the same.
     `full` gives the whole text. A card on the same page as a whole text takes the short one. A usual signal gets no
     notice, and a record with no beat to read has no PVC count, so it gets none too. `agree` is the text at the
     Klopytat card, when that caller compared the two directions. */
  const WAVE_CHECK = ' Check the electrodes or the strap.';
  function waveNotice(w, full, agree) {
    if (!w) return '';
    if (agree) {
      const first = w.turnedOver
        ? 'The main wave points down in this recording. The app turned the signal, and the direction is still not clear.'
        : w.reason === 'main-wave-direction-changes'
          ? 'The main wave points up in some parts of this recording and down in others.'
          : 'The direction of the main wave is not clear.';
      return `<div class="${w.reason === 'main-wave-direction-not-clear' ? 'ov-note' : 'ov-warn'}">${first} Klopytat gives an answer only where both directions agree, so it can miss PVCs.</div>`;
    }
    if (w.turnedOver) {
      const more = full ? ' The chart and the wave heights keep the recorded direction.' + WAVE_CHECK + ' A lead with a deep S wave looks the same, and then nothing is wrong.' : '';
      return `<div class="ov-warn">The main wave points down in this recording. The app turned the signal to find the beats.${more}</div>`;
    }
    if (w.reason === 'main-wave-direction-changes')
      return `<div class="ov-warn">The main wave points up in some parts of this recording and down in others. The app did not turn the signal. Beat times can shift by about 30 ms, and some PVC calls can be false.${full ? WAVE_CHECK : ''}</div>`;
    if (w.reason === 'main-wave-direction-not-clear')
      return `<div class="ov-note">The direction of the main wave is not clear, so the app did not turn the signal.${full ? ' Many normal leads look like this.' : ''}</div>`;
    return '';
  }

  function renderBeatPanel(scope) {
    const el = ovEl('ovBeat');
    if (!el || !scope.data) return;
    const r = scope.data,
      k = scope.sel,
      n = scope.peakSamp.length;
    const head = `<div class="card-h">${ovIcon('pulse')}Selected beat</div>`;
    if (k == null || !n) {
      el.innerHTML = head + '<div class="ov-none">No beat was detected in this recording.</div>';
      return;
    }
    const p = scope.peakSamp[k],
      fs = scope.fs;
    const i0 = Math.max(0, Math.ceil(p - BEAT_PRE_S * fs)),
      i1 = Math.min(scope.N - 1, Math.floor(p + BEAT_POST_S * fs));
    let lo = Infinity,
      hi = -Infinity;
    for (let i = i0; i <= i1; i++) {
      const v = r.int16[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const pad = (hi - lo) * 0.1 || 100;
    lo -= pad;
    hi += pad;
    const W = 220,
      H = 185;
    const X = (i) => ((i - p) / fs + BEAT_PRE_S) * (W / (BEAT_PRE_S + BEAT_POST_S)),
      Y = (v) => ((hi - v) / (hi - lo)) * H;
    let d = '',
      grid = '';
    for (let i = i0; i <= i1; i++) d += (i === i0 ? 'M' : 'L') + X(i).toFixed(1) + ' ' + Y(r.int16[i]).toFixed(1);
    for (let t = -0.2; t < BEAT_POST_S; t += 0.2) grid += `M${X(p + t * fs).toFixed(1)} 0V${H}`;
    for (let u = Math.ceil(lo / 500); u <= Math.floor(hi / 500); u++) grid += `M0 ${Y(u * 500).toFixed(1)}H${W}`;
    const typ = scope.types ? scope.types[k] : null;
    const m = r.morph || {};
    const sq = scope.sqi.length ? scope.sqi[k] : null;
    // `times` is the beat axis on the recorder's clock; a sample count alone would lose a dropout
    const sec = Number.isFinite(scope.times[k]) ? scope.times[k] : p / fs;
    const at = r.t0Ms != null ? new Date(r.t0Ms + sec * 1000).toISOString().slice(11, 19) : '+' + sec.toFixed(1) + ' s';
    const prev = beatInterval(scope, k);
    const factRow = (l, v) => `<div class="ov-row"><span>${l}</span><b>${v}</b></div>`;
    const tip = peakTip(r.int16, p, fs),
      peakV = tip == null ? null : r.int16[tip];
    const beatHtml =
      head +
      `<div class="ov-step"><button type="button" class="sb-btn" data-step="-1" aria-label="Previous beat"${k === 0 ? ' disabled' : ''}>‹</button><span>${(k + 1).toLocaleString('en-US')} / ${n.toLocaleString('en-US')}</span><button type="button" class="sb-btn" data-step="1" aria-label="Next beat"${k === n - 1 ? ' disabled' : ''}>›</button></div>` +
      `<svg class="ov-beat-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="ECG of the selected beat"><path class="g" d="${grid}"/><path class="w" d="${d}"/>${Number.isFinite(peakV) ? `<circle cx="${X(tip == null ? p : tip).toFixed(1)}" cy="${Y(peakV).toFixed(1)}" r="4"/>` : ''}</svg><div class="ov-cap">grid 200 ms · 0.5 mV</div>` +
      `<div class="ov-cls"><i style="background:${typ ? CLS_VAR[typ] : 'var(--cls-u)'}"></i>${typ ? CLS_NAME[typ] : 'No class computed'}${ovBadge('Ectopy')}</div>` +
      factRow('Time', at) +
      factRow('Signal quality' + ovBadge('Mean SQI'), ovNum(sq, 2)) +
      factRow('From previous R' + ovBadge('Mean RR'), prev.ms == null ? '—' : prev.ms + ' ms') +
      (prev.why ? `<div class="ov-note">No interval · ${prev.why}</div>` : '') +
      factRow('Match to typical beat' + ovBadge('Ectopy'), m.corr && Number.isFinite(m.corr[k]) ? m.corr[k].toFixed(2) : '—');
    el.innerHTML = beatHtml;
    if (el.querySelectorAll) for (const b of el.querySelectorAll('[data-step]')) b.addEventListener('click', () => scope.selectBeat(scope.sel + Number(b.dataset.step)));
    if (global.ECGBeats) global.ECGBeats.mark(scope);
  }

  /* The ring of the assessed beats. A share under 0.4 % still draws a visible arc. */
  function beatRing(parts, big, small) {
    const R = 52,
      C2 = 2 * Math.PI * R;
    let at = 0,
      arcs = '';
    for (const p of parts) {
      if (!(p.pct > 0)) continue;
      const len = (Math.max(0.4, p.pct) / 100) * C2;
      arcs += `<circle cx="70" cy="70" r="${R}" fill="none" stroke="${p.col}" stroke-width="17" stroke-dasharray="${Math.max(1, len - 2).toFixed(2)} ${C2.toFixed(2)}" stroke-dashoffset="${(-at).toFixed(2)}" transform="rotate(-90 70 70)"/>`;
      at += len;
    }
    return `<svg class="ov-ring" viewBox="0 0 140 140" role="img" aria-label="${big} ${small}">${arcs}<text x="70" y="72" class="b">${big}</text><text x="70" y="89" class="s">${small}</text></svg>`;
  }

  function overviewPanels(r) {
    const factRow = (l, v, label) => `<div class="ov-row"><span>${l}${label ? ovBadge(label) : ''}</span><b>${v}</b></div>`;
    const more = (id, t) => `<a class="ov-more" href="#${id}">${t}${ovIcon('arrow')}</a>`;
    const nn = r.poincareNN || r.nn || [];
    const cloud = nn.length > 2 ? poincare(nn, r.sd1, r.sd2, r.poincareSplice) : '';
    const ms = (v) => (Number.isFinite(v) ? v + ' ms' : '—');
    /* Each absent figure names its own reason, and figures that share one reason share one line. */
    const why = new Map();
    for (const [l, v, reason] of [
      ['SD1', r.sd1, r.hrvAbsentReason],
      ['SD2', r.sd2, r.hrvAbsentReason],
      ['SD1/SD2', r.sd1sd2, r.hrvAbsentReason],
      ['LF/HF', r.lfhf, r.bandsAbsentReason || r.hrvAbsentReason]
    ])
      if (!Number.isFinite(v)) {
        const t = reason || 'the analysis stated no reason';
        why.set(t, [...(why.get(t) || []), l]);
      }
    const gaps = [...why].map(([t, ls]) => `<div class="ov-note">${ls.join(', ')} unmeasured · ${t}</div>`).join('');
    const hrv =
      `<div class="card ov-panel" data-view="night"><div class="card-h">${ovIcon('bars')}HRV and Poincaré plot${more('chartsSection', 'Details')}</div><div class="ov-two"><div class="ov-poinc">${cloud || '<div class="ov-none">No interval pair to draw.</div>'}</div><div>` +
      factRow('SD1', ms(r.sd1), 'SD1') +
      factRow('SD2', ms(r.sd2), 'SD2') +
      factRow('SD1/SD2', ovNum(r.sd1sd2), 'SD1/SD2') +
      factRow('LF/HF', ovNum(r.lfhf), 'LF/HF') +
      gaps +
      (r.hrvLowConfidence ? '<div class="ov-note">Low confidence: the recording doubts its own beats.</div>' : '') +
      '</div></div></div>';

    const m = r.morph;
    const wave = waveNotice(r.mainWave, true);
    /* Beats that exist and carry no class are a different finding from no beats at all. */
    let beats = `<div class="ov-none">${m && m.beatsUnassessed > 0 ? 'None of the ' + m.beatsUnassessed.toLocaleString('en-US') + ' beats could be assessed.' : 'No beat class was computed for this recording.'}</div>`;
    if (m && m.beatsAssessed > 0) {
      const nN = m.beatsAssessed - m.nPVC - m.nPAC;
      const pc = (c) => (c / m.beatsAssessed) * 100;
      /* 99.97 % must not read "100.0 %" beside a PVC count that is not zero. */
      const fmt = (c) => (c > 0 && c < m.beatsAssessed ? Math.min(99.9, Math.max(0.1, pc(c))) : pc(c)).toFixed(1) + '%';
      const li = (t, c) => `<div class="ov-row"><span><i style="background:${CLS_VAR[t]}"></i>${CLS_NAME[t]}</span><em>${c.toLocaleString('en-US')}</em><b>${fmt(c)}</b></div>`;
      beats =
        `<div class="ov-two"><div>${beatRing(
          [
            { pct: pc(nN), col: CLS_VAR.N },
            { pct: pc(m.nPVC), col: CLS_VAR.V },
            { pct: pc(m.nPAC), col: CLS_VAR.S }
          ],
          fmt(nN),
          'Normal'
        )}</div><div>` +
        li('N', nN) +
        li('V', m.nPVC) +
        li('S', m.nPAC) +
        `<div class="ov-note">of ${m.beatsAssessed.toLocaleString('en-US')} assessed beats · ${m.beatsUnassessed.toLocaleString('en-US')} not assessed</div></div></div>` +
        '<div class="ov-warn">The classifier misses most PVCs against expert labels. The normal share can be too high.</div>' +
        wave;
    }
    const stats = `<div class="card ov-panel" data-view="night beats"><div class="card-h">${ovIcon('list')}Beat statistics${ovBadge('Ectopy')}${more('morphSection', 'Details')}</div>${beats}</div>`;

    const verEl = typeof document !== 'undefined' && document.querySelector ? document.querySelector('.version-badge') : null;
    const dur = analysedText(r) || 'duration unmeasured';
    const rate = Math.round(r.fs * 100) / 100 + ' Hz' + (r.fsSource === 'assumed' ? ' (assumed)' : '');
    const prov =
      `<div class="card ov-panel" data-view="night quality"><div class="card-h">${ovIcon('file')}Evidence and provenance${more('slTbl', 'Full metrics')}</div>` +
      factRow('Method', 'ECGDex ' + ((verEl && verEl.textContent) || '')) +
      factRow('Data', (r.source === 'synthetic' ? 'Synthetic ECG' : 'ECG file') + ', ' + rate) +
      factRow('Analysed', dur) +
      factRow('Beats used for HRV', r.nBeats != null ? r.nBeats.toLocaleString('en-US') : '—', 'Beats (NN)') +
      factRow('References', '<a href="ECGDex%20Reference.html">ECGDex Reference</a>') +
      `<div class="ov-local">${ovIcon('info')}<span>Computed on this device. No sample leaves it.</span></div></div>`;
    /* `ecgdex-beats-render.js` fills these two from the beats of the plot. */
    const plots =
      `<div class="card ov-panel" data-view="beats"><div class="card-h">${ovIcon('grid')}Interval before and after${ovBadge('Mean RR')}</div><div id="btDots"></div></div>` +
      `<div class="card ov-panel" data-view="beats"><div class="card-h">${ovIcon('bars')}Match to the typical beat${ovBadge('Ectopy')}</div><div id="btMatch"></div></div>`;
    return hrv + stats + plots + prov;
  }

  /* The recorded length in seconds, on the beat axis where there is one: a dropout lengthens a night
     and adds no sample. */
  function recordedSec(scope) {
    const n = scope.peakSamp.length;
    const tail = n && Number.isFinite(scope.times[n - 1]) ? scope.times[n - 1] + (scope.N - scope.peakSamp[n - 1]) / scope.fs : null;
    return tail != null ? tail : scope.N / scope.fs;
  }
  /** The analysed time as the page prints it, or '' when the engine measured none. */
  const analysedText = (r) => (Number.isFinite(r.durSec) ? (r.durSec >= 3600 ? (r.durSec / 3600).toFixed(1) + ' h' : Math.round(r.durSec / 60) + ' min') : '');
  /* The sentence for a doctor visit. The limits and the words stand in `dex-doctor-render.js`.
     The heart-rate line holds one value for each second, and null where no beat supports it, so an unread
     stretch ends a run. "At rest" needs a movement signal. The motion vote of this app only ranks the parts
     of one night, so a high rate gets no sentence here. */
  function doctorNote(r) {
    const hr = (r.cvhr && r.cvhr.hrSeries) || [];
    return global.DexDoctor.note(
      [
        { id: 'rhythm', value: r.morph && r.morph.af ? r.morph.af.verdict === 'possible-af' : null, label: 'AF screen' },
        {
          id: 'hrLow',
          value: global.DexDoctor.lowRunMin(
            hr.map((v, i) => ({ min: i / 60, v })),
            1 / 60
          ),
          label: 'Mean HR'
        }
      ],
      { sample: r.source === 'synthetic' }
    );
  }

  function renderOverview(scope) {
    const r = scope.data,
      tiles = ovEl('ovTiles'),
      panels = ovEl('ovPanels');
    if (!r || !tiles || !panels) return;
    /* The menu marks made-up data on each page. */
    if (document.body) document.body.dataset.source = r.source || '';
    tiles.innerHTML = overviewTiles(r);
    const doctor = ovEl('ovDoctor');
    if (doctor) doctor.innerHTML = global.DexDoctor ? global.DexDoctor.html(doctorNote(r)) : '';
    panels.innerHTML = overviewPanels(r);
    renderBeatPanel(scope);
    /* Before the timeline: the timeline puts its line on the charts that are drawn. */
    if (global.ECGBeats) global.ECGBeats.render(scope);
    if (global.ECGHrv) global.ECGHrv.render(scope);
    if (global.ECGFreq) global.ECGFreq.render(scope);
    if (global.ECGNight) global.ECGNight.render(scope);
    if (global.ECGNumbers) global.ECGNumbers.render(scope);
    if (global.ECGChecks) global.ECGChecks.render(scope);
    if (global.ECGNights) global.ECGNights.open(scope);
    const night = ovEl('ovNight'),
      range = ovEl('ovRange');
    const cover = ovEl('ovCover');
    if (cover) cover.textContent = analysedText(r) ? analysedText(r) + ' analysed' : '';
    if (!night || !range) return;
    if (r.t0Ms == null) {
      night.textContent = 'No date in the file';
      range.textContent = (recordedSec(scope) / 3600).toFixed(1) + ' h';
      return;
    }
    const hm = (t) => new Date(t).toISOString().slice(11, 16);
    night.textContent = new Date(r.t0Ms).toISOString().slice(0, 10);
    const len = recordedSec(scope);
    range.textContent = hm(r.t0Ms) + ' – ' + hm(r.t0Ms + len * 1000) + ' (' + (len / 3600).toFixed(1) + ' h)';
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SVG CHARTS  (template strings — PulseDex pattern)
  // ════════════════════════════════════════════════════════════════════════
  /* ∅ S3 (Tern batch 156) — ONE BODY FOR THE MARKER. The strip tested `typ !== 'N'` and labelled
     "not V means PAC", so a 'U' beat — the label the classifier writes for a beat it could not
     assess at all — was drawn as an atrial ectopic. The marker names only what the classifier
     named, and an unassessed beat carries '?'. `null` means no marker, which is the normal beat and
     any label this function does not know. */
  function beatMarkLabel(typ) {
    if (typ === 'V') return 'PVC';
    if (typ === 'S') return 'PAC';
    if (typ === 'U') return '?';
    return null;
  }

  /* ∅ S4 (Tern batch 156) — A REFUSED EPOCH IS A HOLE, NOT A MISSING ROW. The trend read
     `r.epochs` alone, and a refused window is not in that array: it is in `epochsRefused`. The line
     therefore ran straight across the refusal, which is a claim about a window the engine declined
     to score. The refusals enter the series as null points at their own `tMin`, and `lineChart`
     already lifts the path on a non-finite y, so the line breaks where the evidence does. The
     by-reason tally is what lets the caption name the break. */
  function epochSeries(epochs, refused) {
    const ep = Array.isArray(epochs) ? epochs : [];
    const ref = Array.isArray(refused) ? refused : [];
    const merged = ep
      .map((e) => ({ x: e.tMin, rm: e.rmssd, hr: e.hr, sdnn: e.sdnn ?? null, lfhf: e.lfhf ?? null }))
      .concat(ref.map((e) => ({ x: e.tMin, rm: null, hr: null, sdnn: null, lfhf: null })))
      .sort((a, b) => a.x - b.x);
    const byReason = {};
    for (const e of ref) byReason[e.reason] = (byReason[e.reason] || 0) + 1; // absence-ok: a tally starts at zero occurrences, and no reason key exists until one is counted
    /* `win`: each point stands at the START of its window of this many minutes. The chart then hatches from
       the point, and its axis ends after the last window. */
    const series = (k) =>
      Object.assign(
        merged.map((p) => ({ x: p.x, y: p[k] })),
        { win: 5 }
      );
    /* A kept window can have no rate, or a rate from a part of its seconds (`hrReadSec`, `hrReason` of the
       engine). Both are beside the refused windows: the other values of such a window stand. */
    const hrAbsent = {},
      hrPart = [];
    for (const e of ep) {
      if (e.hr == null && e.hrReason) hrAbsent[e.hrReason] = (hrAbsent[e.hrReason] || 0) + 1; // absence-ok: a tally starts at zero occurrences, as `byReason` above
      if (e.hr != null && e.hrReadSec != null) hrPart.push({ x: e.tMin, sec: e.hrReadSec });
    }
    return {
      hrAbsent,
      hrPart,
      rm: series('rm'),
      hr: series('hr'),
      sdnn: series('sdnn'),
      lfhf: series('lfhf'),
      published: ep.length,
      refused: ref.length,
      byReason
    };
  }

  /* ── ∅ 239 S4 (Tern batch 239, unit EZ-1) — THE QTc TREND LINE BREAKS OVER A WINDOW WITH NO BEAT ──
     `ECGMorph.qtcTrend` keeps only the windows whose median beat delineates, each stamped with the
     start minute of its window. The card mapped that list straight to one line, so the line ran
     across every window the list left out: a ruled segment over 15 minutes or more that no
     delineated beat stands behind. This builds the chart's points and puts a null between two
     kept windows that are more than one window apart. `lineChart` breaks its path at a null.
     `winMin` is the trend's own window length; the half-minute slack covers the one-decimal stamp.
     Each stamp is a minute of the recording, so a dropout opens a gap too. */
  function qtcTrendPoints(trend, winMin) {
    const w = winMin > 0 ? winMin : 15;
    const pts = Object.assign([], { win: w });
    let last = null;
    for (const p of trend || []) {
      const x = p.tMin;
      if (!Number.isFinite(x)) continue;
      if (last != null && x - last > w + 0.5) pts.push({ x: (x + last) / 2, y: null });
      pts.push({ x, y: p.qtc });
      last = x;
    }
    return pts;
  }

  /* The tachogram draws one beat in many. The hole is measured on EVERY beat, so a dropout between two
     drawn beats breaks the line and the plain spacing of the drawn beats does not. `x` is in minutes.
     ∅ The slot after a hole holds the length of the hole and no beat interval. It is not drawn: one hole
     of 20 s took the axis to 21 s. `spansGap` marks a hole that is shorter than the limit. */
  const TACHO_GAP_SEC = 5;
  function tachoPoints(nn, tt, maxPts, spansGap) {
    const step = Math.max(1, Math.floor(nn.length / maxPts));
    const out = [];
    let hole = null,
      next = 0;
    for (let i = 0; i < nn.length; i++) {
      const far = i > 0 && tt[i] - tt[i - 1] > TACHO_GAP_SEC;
      if (far) hole = { x: (tt[i] + tt[i - 1]) / 120, y: null };
      if (i < next || far || (spansGap && spansGap[i])) continue;
      next = i + step;
      if (hole) out.push(hole);
      hole = null;
      out.push({ x: tt[i] / 60, y: nn[i] });
    }
    return out;
  }
  /* The AF screen judges the rhythm and the HRV cards judge the same intervals. In an irregular rhythm a
     high rMSSD is the rhythm and not a rested heart. Only `possible-af` speaks: Watch is common in
     people with no known AF. */
  function rhythmNote(afVerdict) {
    return afVerdict === 'possible-af'
      ? 'The AF screen reads Flag, and that can be a false alarm. If the rhythm is irregular, the HRV values (rMSSD, SDNN, pNN50, LF, HF) show the rhythm and not recovery. Then a high value is not a good sign.'
      : '';
  }

  // Poincaré scatter with SD1/SD2 ellipse
  /* §∅ — `skip[i]` marks the pair (i-1, i) as an adjacency a gap filter fabricated (ecgdex-dsp.js
     publishes it as `poincareSplice`). A drawn point IS a pair, so a masked pair draws nothing: it
     would otherwise put a dot at a dropout length and stretch the axis range over a stretch the
     heart never beat, while the ellipse beside it described only the measured pairs. */
  function poincare(nn, sd1v, sd2v, skip) {
    const W = 320,
      H = 300,
      P = 34;
    const n = nn.length;
    if (n < 3) return '';
    const xs = [],
      ys = [];
    for (let i = 1; i < n; i++) {
      if (skip && skip[i]) continue;
      xs.push(nn[i - 1]);
      ys.push(nn[i]);
    }
    if (xs.length < 2) return ''; // every pair was spliced — there is no cloud to draw
    let mn = Math.min(arrMinL(xs), arrMinL(ys)),
      mx = Math.max(arrMaxL(xs), arrMaxL(ys));
    const pad = (mx - mn) * 0.06 || 30;
    mn -= pad;
    mx += pad;
    const sc = (v) => P + ((v - mn) / (mx - mn)) * (W - 2 * P);
    const scY = (v) => H - P - ((v - mn) / (mx - mn)) * (H - 2 * P);
    // An unmasked call keeps `meanL(nn)` byte-for-byte; a mask that dropped a pair centres the
    // ellipse on the cloud that remains, never on a mean the dropout lengths moved.
    const m = xs.length === n - 1 ? meanL(nn) : meanL(xs);
    // sample for performance
    const stepP = Math.max(1, Math.floor(xs.length / 2600));
    let dots = '';
    for (let i = 0; i < xs.length; i += stepP) {
      dots += `<circle cx="${sc(xs[i]).toFixed(1)}" cy="${scY(ys[i]).toFixed(1)}" r="1.1" fill="${C.teal}" opacity=".5"/>`;
    }
    // identity line + ellipse (rotated 45°)
    const cx = sc(m),
      cy = scY(m);
    /* ∅ — AN ABSENT AXIS DRAWS NO ELLIPSE. `null / (mx - mn)` is 0 in JS, so a refused SD1/SD2
       pair rendered rx=0 ry=0: a zero-area ellipse at the cloud's centre, which a reader takes for a
       measured collapse of variability rather than for "nobody measured it". The cloud is real data
       and stays drawn; the ellipse is the part that was not measured, so it is omitted and the stats
       line beside the chart names the absence. */
    const haveAxes = sd1v != null && sd2v != null && isFinite(sd1v) && isFinite(sd2v);
    const ex = (sd2v / (mx - mn)) * (W - 2 * P),
      ey = (sd1v / (mx - mn)) * (H - 2 * P);
    return `<svg viewBox="0 0 ${W} ${H}" role="img" style="width:100%;height:auto;max-width:340px;margin:0 auto;display:block">
    <line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${P}" stroke="${C.axis}" stroke-dasharray="3 3"/>
    <line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" stroke="${C.axis}"/>
    <line x1="${P}" y1="${P}" x2="${P}" y2="${H - P}" stroke="${C.axis}"/>
    ${dots}
    ${haveAxes ? `<g transform="rotate(-45 ${cx} ${cy})"><ellipse cx="${cx}" cy="${cy}" rx="${Math.abs(ex).toFixed(1)}" ry="${Math.abs(ey).toFixed(1)}" fill="rgba(88,166,255,.10)" stroke="${C.blue}" stroke-width="1.4"/></g>` : ''}
    <text x="${W / 2}" y="${H - 8}" fill="${C.dim}" font-size="10" text-anchor="middle" font-family="IBM Plex Mono,monospace">RRₙ (ms)</text>
    <text x="12" y="${H / 2}" fill="${C.dim}" font-size="10" text-anchor="middle" font-family="IBM Plex Mono,monospace" transform="rotate(-90 12 ${H / 2})">RRₙ₊₁ (ms)</text>
  </svg>`;
  }

  /* THE GRID THE EPOCH LIST ITSELF STATES, as the fallback when the caller names no width: the
     smallest positive step between two stated epochs. §∅ — `epochEngine` (ecgdex-dsp.js) refuses a
     window and `continue`s without pushing it, so the epoch list that reaches this renderer carries
     HOLES. A hole puts the NEXT epoch's `tMin` a long way off, and the band below is clamped to one
     epoch so a measured stage never paints across minutes nothing measured. The derived step is a
     fallback, not a measurement: with every pair holey it reads too wide, which is why the app
     passes the real width. */
  function _gridStepMin(stages) {
    let step = Infinity;
    for (let i = 1; i < stages.length; i++) {
      const d = stages[i].tMin - stages[i - 1].tMin;
      if (d > 0 && d < step) step = d;
    }
    return Number.isFinite(step) ? step : 5;
  }

  // hypnogram — stepped sleep stages. `epochMin` is the real epoch width in minutes; omit it to derive one.
  // `xfmt` (optional) writes the time axis; without it the axis counts hours from the start.
  function hypnogram(stages, epochMin, xfmt) {
    const W = chartW(680),
      H = 230,
      P = { l: 54, r: 14, t: 24, b: 32 }; // the top holds the line about the hatching, above the Wake row
    const n = stages.length;
    if (!n) return '';
    const lvls = ['Deep', 'Light', 'REM', 'Wake'];
    const yOf = { Deep: 0, Light: 1, REM: 2, Wake: 3 };
    const colOf = { Deep: C.blue, Light: C.teal, REM: C.purple, Wake: C.amber };
    const step = Number.isFinite(epochMin) && epochMin > 0 ? epochMin : _gridStepMin(stages);
    const xmx = stages[n - 1].tMin + step,
      xmn = 0;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn)) * (W - P.l - P.r);
    const sy = (l) => H - P.b - (l / 3) * (H - P.t - P.b);
    let path = '',
      segs = '',
      hatch = '';
    const gid = 'h' + Math.random().toString(36).slice(2, 7);
    const hole = (a, b) => {
      hatch += hatchRect(gid, sx(a), sx(b), P.t, H - P.b);
    };
    let from = null;
    for (let i = 0; i < n; i++) {
      const a = stages[i].tMin,
        prev = i ? stages[i - 1].tMin + step : 0;
      if (from == null && a - prev > step / 2) hole(prev, a);
      if (stages[i].stage == null && from == null) from = a;
      if (stages[i].stage != null && from != null) {
        hole(from, a);
        from = null;
      }
    }
    if (from != null) hole(from, xmx);
    // AN UNSTAGED EPOCH DRAWS NOTHING. `yOf[null]` is undefined, so this drew y="NaN" with
    // fill="undefined" — a rect the browser discards, which is the right picture reached the wrong
    // way and leaves the connecting path jumping across the gap as though a stage were there. The
    // band is left empty and the path BREAKS, and the unstaged minutes are stated on the card.
    let penDown = false;
    for (let i = 0; i < n; i++) {
      if (stages[i].stage == null) {
        penDown = false;
        continue;
      }
      const t0 = stages[i].tMin;
      const tNext = i < n - 1 ? stages[i + 1].tMin : t0 + step;
      const t1 = Math.min(tNext, t0 + step);
      const x0 = sx(t0),
        x1 = sx(t1),
        y = sy(yOf[stages[i].stage]);
      segs += `<rect x="${x0.toFixed(1)}" y="${(y - 3).toFixed(1)}" width="${Math.max(0.6, x1 - x0).toFixed(1)}" height="6" fill="${colOf[stages[i].stage]}" opacity=".85"/>`;
      path += (penDown ? 'L' : 'M') + x0.toFixed(1) + ' ' + y.toFixed(1) + ' L' + x1.toFixed(1) + ' ' + y.toFixed(1) + ' ';
      // The pen stays down only onto an ABUTTING epoch. Across a refused window it lifts, so the
      // line never spans minutes the staging code declined to stage.
      penDown = i < n - 1 && tNext - t0 <= step + 1e-9;
    }
    return `<svg viewBox="0 0 ${W} ${H}" role="img" data-night-x="${xmn} ${xmx} ${P.l} ${W - P.r} ${P.t} ${H - P.b}" style="width:100%;height:auto">
    ${hatch ? `<defs>${hatchDef(gid)}</defs>${hatch}${hatchNote(W - P.r)}` : ''}
    ${lvls.map((l, i) => `<text x="${P.l - 8}" y="${(sy(i) + 3).toFixed(1)}" fill="${C.dim}" font-size="9.5" text-anchor="end" font-family="IBM Plex Mono,monospace">${l}</text><line x1="${P.l}" y1="${sy(i).toFixed(1)}" x2="${W - P.r}" y2="${sy(i).toFixed(1)}" stroke="${C.grid}"/>`).join('')}
    <path d="${path}" fill="none" stroke="${C.dim}" stroke-opacity=".45" stroke-width="1"/>
    ${segs}
    ${axisStops(xmn, xmx, W - P.l - P.r, xfmt || ((x) => (x / 60).toFixed(1) + 'h'))
      .map((t) => `<text x="${sx(t.x).toFixed(1)}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${t.label}</text>`)
      .join('')}
  </svg>`;
  }

  // small array helpers (avoid spread on huge arrays)
  function meanL(a) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }

  // median-beat with delineation markers (P-QRS-T intervals)
  function medianBeatChart(mb, del) {
    const W = chartW(680),
      phone = W < 600, // a phone draws larger labels, so the three interval rows stand further apart
      H = 316,
      P = { l: 48, r: 16, t: 22, b: phone ? 88 : 72 };
    const beat = mb.beat,
      L = beat.length;
    let ymn = Infinity,
      ymx = -Infinity;
    for (const v of beat) {
      if (v < ymn) ymn = v;
      if (v > ymx) ymx = v;
    }
    const pad = (ymx - ymn) * 0.1 || 50;
    ymn -= pad;
    ymx += pad;
    const sx = (i) => P.l + (i / (L - 1)) * (W - P.l - P.r);
    const sy = (v) => H - P.b - ((v - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    const path = beat.map((v, i) => (i ? 'L' : 'M') + sx(i).toFixed(1) + ' ' + sy(v).toFixed(1)).join(' ');
    const m = del.marks,
      B = m.B;
    const vline = (i, col, lbl, dash) =>
      `<line x1="${sx(i).toFixed(1)}" y1="${P.t}" x2="${sx(i).toFixed(1)}" y2="${H - P.b}" stroke="${col}" stroke-width="1" ${dash ? 'stroke-dasharray="3 3"' : ''} opacity=".6"/><text x="${sx(i).toFixed(1)}" y="${P.t - 5}" fill="${col}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${lbl}</text>`;
    /* ∅ — A SAMPLE OF 0 IS A SAMPLE. The dot sits on the baseline only when the beat holds no sample
       at the mark. `|| B` read a peak of exactly 0 as absent and moved its dot to the baseline. */
    const at = (i) => {
      const v = beat[Math.round(i)];
      return v == null ? B : v;
    };
    const dot = (i, col) => `<circle cx="${sx(i).toFixed(1)}" cy="${sy(at(i)).toFixed(1)}" r="2.6" fill="${col}"/>`;
    // interval span bars under the trace
    const span = (i0, i1, col, lbl, yoff) => {
      const y = H - P.b + yoff;
      return `<line x1="${sx(i0).toFixed(1)}" y1="${y}" x2="${sx(i1).toFixed(1)}" y2="${y}" stroke="${col}" stroke-width="2"/><line x1="${sx(i0).toFixed(1)}" y1="${y - 3}" x2="${sx(i0).toFixed(1)}" y2="${y + 3}" stroke="${col}"/><line x1="${sx(i1).toFixed(1)}" y1="${y - 3}" x2="${sx(i1).toFixed(1)}" y2="${y + 3}" stroke="${col}"/><text x="${((sx(i0) + sx(i1)) / 2).toFixed(1)}" y="${y - 4}" fill="${col}" font-size="8.5" text-anchor="middle" font-family="IBM Plex Mono,monospace">${lbl}</text>`;
    };
    return `<svg viewBox="0 0 ${W} ${H}" role="img" style="width:100%;height:auto">
    <line x1="${P.l}" y1="${sy(B).toFixed(1)}" x2="${W - P.r}" y2="${sy(B).toFixed(1)}" stroke="${C.axis}" stroke-dasharray="2 4"/>
    <text x="${P.l - 6}" y="${(sy(B) + 3).toFixed(1)}" fill="${C.dim}" font-size="8.5" text-anchor="end" font-family="IBM Plex Mono,monospace">0µV</text>
    ${del.pr != null ? vline(m.Pon, C.purple, 'P', true) : ''}${del.pPresent ? dot(m.Ppk, C.purple) : ''}
    ${vline(m.Qon, C.blue, 'Q')}
    ${vline(m.Joff, C.blue, 'J')}
    ${del.qt != null ? vline(m.Tend, C.amber, 'Tend', true) : ''}
    ${dot(m.R, C.teal)}${del.tPresent ? dot(m.Tpk, C.amber) : ''}
    <path d="${path}" fill="none" stroke="${C.teal}" stroke-width="1.8" stroke-linejoin="round"/>
    ${del.pr != null ? span(m.Pon, m.Qon, C.purple, 'PR ' + del.pr + ' ms', phone ? 22 : 20) : ''}
    ${span(m.Qon, m.Joff, C.blue, 'QRS ' + del.qrsDur + ' ms' + (del.qrsSaturated ? ' (saturated)' : ''), phone ? 49 : 41)}
    ${del.qt != null ? span(m.Qon, m.Tend, C.amber, 'QT ' + del.qt + ' ms', phone ? 76 : 62) : ''}
  </svg><div class="mb-key" style="display:flex;flex-wrap:wrap;gap:12px;font-size:11px;color:var(--text2);margin-top:4px">${del.pr != null ? `<span>${evBadge('PR interval')}PR interval</span>` : ''}<span>${evBadge('QRS duration')}QRS duration</span>${del.qt != null ? `<span>${evBadge('QT')}QT</span>` : ''}</div>`;
  }

  // §RN render-harness: the two ECGScope axis helpers are exposed so the node lane can pin the
  // surfaced tick spacing and label text without a canvas shim (see the note above their definitions).
  /* THE SIGNAL-QUALITY TABLE LIVES IN `sq-table.js` (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4). This
     node piloted it and held every generic part inside these two files; the second adopter moves
     those parts to the spine, so two nodes read one declaration. The three hooks below are the
     node facts the table cannot know: the badge resolver, the chart and the palette. The names
     stay on `ECGUI`, because the suite legs and the app read them there. */
  /* The chart text prints the night rate too, so a refused rate leaves that line with its reason. */
  const refusedNight = (dp, ax) => (dp && ax && ax.applied === false ? { ...dp, night: null, nightReason: ax.reason || 'the clock engine did not use this rate' } : dp);
  /* A step of the recorder clock is most of the divergence, so an Allan curve over it shows the step and not
     the sensor clock. The panel then states the step and draws no curve. The bound is the bound of the drift
     profile, and a refusal for a short span keeps its curve. */
  const allanAfterStep = (dp, ax) => {
    const step = dp && ax && ax.applied === false ? Math.abs(ax.maxStepMs) : NaN;
    if (!(step > dp?.stepBoundMs)) return ax;
    return { ...ax, stability: { curve: [], note: `The recorder clock stepped by ${(step / 1000).toFixed(1)} s in this recording. A curve would show that step, and not the sensor clock.` } };
  };
  /* Two of the three drift charts have the minutes of the night on their x axis, and write them as hours. The
     Allan chart has a length of time there, so it gives up the mark of a night axis. */
  const driftChart = (pts, color, opts) => (opts.xfmt(60) === '1.0h' ? lineChart(pts, color, opts) : lineChart(pts, color, opts).replace(/ data-night-x="[^"]*"/, ''));
  /* HR Variability writes the clock time on these charts, and then this part of the line above changes too. */
  const driftBasis = (html) => html.replace(/hours from the first sample(?= on the x axis)/g, '<span class="lc-basis">$&</span>');
  /* Amber means a warning on these pages, and the one amber line of the table module (Allan) is no warning. */
  var _SQ_UI = SQTable.makeTable({ badge: evBadge, lineChart: driftChart, colors: Object.assign({}, C, { amber: C.blue }) });
  var sqTable = _SQ_UI.sqTable,
    sqDriftPanels = (dp, ax) => clockTiles(dp, ax) + driftBasis(_SQ_UI.sqDriftPanels(refusedNight(dp, ax), allanAfterStep(dp, ax)));
  var SQ_ROWS = SQTable.SQ_ROWS,
    SQ_DRIFT_SERIES = SQTable.SQ_DRIFT_SERIES,
    SQ_LEDGER_ID = SQTable.SQ_LEDGER_ID;

  /* THE QTc GRADE HAS A LOWER LIMIT. Every surface tested the upper limits only, so a QTc of 300 ms
     read `ok`. The 2022 ESC guideline (Zeppenfeld K et al., Eur Heart J 2022;43:3997-4126,
     doi:10.1093/eurheartj/ehac262) diagnoses short QT syndrome at a QTc of 360 ms or less WITH a
     mutation, a family history or a survived arrhythmia, and considers it at 320 ms or less without
     one. One lead cannot see those findings, so the short side stops at `warn`. An absent value has no
     grade. One function serves the KPI, both tables and the profile card. */
  const QTC_SHORT_MS = 360;
  function qtcSev(v, warnOver, badOver) {
    if (typeof v !== 'number' || !isFinite(v)) return 'neutral';
    if (badOver != null && v > badOver) return 'bad';
    return v > warnOver || v <= QTC_SHORT_MS ? 'warn' : 'ok';
  }
  /* THE PR RANGE IS 120-200 ms ON EACH SURFACE. One table printed that range and warned only above 220.
     A PR above 200 ms is the conventional limit for first-degree atrioventricular block (Cheng S et al.,
     JAMA 2009;301(24):2571, doi:10.1001/jama.2009.888), measured from the start of the P wave to the
     QRS in one lead, as here. 200 itself is in the range. An absent value has no grade. */
  function prSev(v) {
    if (typeof v !== 'number' || !isFinite(v)) return 'neutral';
    return v > 200 || v < 120 ? 'warn' : 'ok';
  }
  /* ONE PAIR OF QTc LIMITS PER SEX, FOR BOTH FORMULAS. The page printed 450 for men and 460 for women
     and graded every person at 450 and 470. The Fridericia value warned only above 460 and was never
     `bad`. These are the pairs that GlucoDex reads (`glucodex-app.js`, qtcBorderline and qtcLong). A
     sex that nobody entered takes the lower pair, and the text says so. */
  const QTC_LIMITS = { M: { warn: 450, bad: 470 }, F: { warn: 460, bad: 480 } };
  function qtcLimits(profile) {
    const sex = profile && profile.sex === 'F' ? 'F' : 'M';
    const from = profile && profile._origins ? profile._origins.sex : null;
    const entered = from === 'you' || from === 'detected';
    const l = QTC_LIMITS[sex];
    return {
      warn: l.warn,
      bad: l.bad,
      range: '>' + QTC_SHORT_MS + ', ≤' + l.warn,
      note: ' · ' + (entered ? 'limits for ' + (sex === 'F' ? 'women' : 'men') : 'sex not entered, so the limits for men') + ': long above ' + l.warn + ' ms, red above ' + l.bad + ' ms'
    };
  }
  function qtcShortNote(v, bazett) {
    if (typeof v !== 'number' || !isFinite(v) || v > QTC_SHORT_MS) return '';
    return ' · short: at or below ' + QTC_SHORT_MS + ' ms (ESC 2022), not a diagnosis' + (bazett ? '; Bazett reads low at a slow heart rate, so compare Fridericia' : '');
  }
  /* The cause of a correction rate that is not graded `ok` (3 % or more). The first two counts come
     from the interval filter. The rest failed the signal-quality floor or the 300-2000 ms range, and
     the engine does not separate those two. Any absent count gives no line, never a 0. */
  function correctionCause(r) {
    if (!r || typeof r.correctionRate !== 'number' || !(r.correctionRate >= 3)) return '';
    const all = r.nCorrected,
      jump = r.nEctopyCorrected,
      pair = r.nLongShortCorrected;
    if (![all, jump, pair].every((x) => typeof x === 'number' && isFinite(x))) return '';
    const rest = all - jump - pair;
    if (rest < 0) return '';
    return 'Cause: ' + jump + ' sudden jumps · ' + pair + ' long-short pairs · ' + rest + ' weak signal or outside 300–2000 ms';
  }

  /* A NOTE LONGER THAN 180 CHARACTERS SHOWS ITS FIRST CLAUSE, and the rest opens on a click. The notes
     of the signal-quality panels come from the shared `sq-table.js` and from the DSP, whose words are
     also export strings, so they are folded here and no word of them changes. */
  const FOLD_AT = 180;
  function foldLong(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const p of Array.from(root.querySelectorAll('.sq-scope-p, .sq-why, .sq-ba-r, .q-note'))) {
      const text = p.textContent;
      if (text.length < FOLD_AT || p.querySelector('details')) continue;
      const m = /^.{15,150}?( — |[.:;] )/.exec(text);
      const d = document.createElement('details');
      d.className = 'how';
      const s = document.createElement('summary');
      s.textContent = 'Details';
      if (m) {
        let left = m[0].length - m[1].length;
        const walk = document.createTreeWalker(p, 4);
        let node = walk.nextNode();
        while (node && node.data.length < left) {
          left -= node.data.length;
          node = walk.nextNode();
        }
        const r = document.createRange();
        r.setStart(node, left);
        r.setEnd(p, p.childNodes.length);
        const rest = r.extractContents();
        const first = document.createTreeWalker(rest, 4).nextNode();
        first.data = first.data.replace(/^\s*[—.:;]\s*/, '');
        d.append(s, rest);
        p.append('. ', d);
      } else {
        d.append(s, ...Array.from(p.childNodes));
        p.append(d);
      }
    }
  }
  /* THE PAGE NAMES NO LEFT AND NO RIGHT (ruling #25187, F3), because no record gives the sign of the
     side axis. The analysis says "Side" since 2026-12-27. The two older names still map to it. */

  function postureName(label) {
    return label === 'Left side' || label === 'Right side' ? 'Side' : label;
  }
  /* the headline of the position card: one position by name, several by the largest share */
  function postureHeadline(label, shares) {
    if (!shares || !shares.length) return postureName(label);
    if (shares.length === 1) return shares[0].label;
    /* "Mostly" is a claim of more than half. Below that, the largest share is only the most frequent one. */
    return shares[0].pct > 50 ? 'Mostly ' + shares[0].label.toLowerCase() : shares[0].label + ' most often';
  }
  function postureShares(breakdown) {
    const out = [];
    for (const p of breakdown || []) {
      const label = postureName(p.label);
      const had = out.find((o) => o.label === label);
      if (had) had.pct = +(had.pct + p.pct).toFixed(1);
      else out.push({ label, pct: p.pct });
    }
    return out.sort((a, b) => b.pct - a.pct);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  THE LOAD PANEL — page outline, ring, time left
  // ════════════════════════════════════════════════════════════════════════
  /* The analysis runs in a worker, so the ring follows its real steps. A TIME STANDS HERE ONLY WHEN THIS
     PAGE MEASURED ONE: a finished run gives seconds for each unit of input, and the next run of the same
     kind reads that pace. It lives as long as the page: nothing about a load is stored. The first run measures how fast it reads its own file
     and estimates the rest from that (`loadMark`, `loadGuess`).
     The steps do not take the same time, so the ring counts them and names no share of the work. */
  const LOAD_STEPS = [
    'Band-passing 5–15 Hz…',
    'Pan-Tompkins R-peak detection…',
    'Sub-sample peak refinement…',
    'Per-beat signal-quality scoring…',
    'Gating + NN interpolation…',
    'HRV suite…',
    '5-min epoch engine…',
    'Spectral (Lomb–Scargle)…',
    'Non-linear (DFA · SampEn · fragmentation)…',
    'Heart rate swings (CVHR)…',
    'Sleep stages (estimate from heart rate)…',
    'Morphology · ectopy · rhythm…',
    'Ganglior events…',
    'Signal-quality table…'
  ];
  /* Step 1 reads or makes the recording, and its text holds a size. */
  const loadStep = (msg) => ({ at: Math.max(1, LOAD_STEPS.indexOf(msg) + 2), of: LOAD_STEPS.length + 1 });
  function loadSize(msg, accMB) {
    const mb = /([\d.]+) MB/.exec(msg),
      h = /([\d.]+) h of/.exec(msg);
    // a motion file changes the work for each MB, so the two cases keep a pace each
    if (mb) return accMB > 0 ? { kind: 'file+motion', n: Number(mb[1]) + accMB } : { kind: 'file', n: Number(mb[1]) };
    return h ? { kind: 'synthetic', n: Number(h[1]) } : { kind: 'other', n: 0 };
  }
  /* Seconds left, or null: no measured pace, or a run that is slower than the pace says. */
  function loadLeft(pace, size, goneSec) {
    const p = pace[size.kind];
    if (!Number.isFinite(p) || !(size.n > 0)) return null;
    const left = p * size.n - goneSec;
    return left > 0 ? Math.ceil(left) : null;
  }
  /* The part of a whole load that is behind at three marks: the end of the read, the start of the analysis,
     the start of the sleep stages. Measured on made-up nights of 6 h, on one computer. They serve the first
     run of a page only: its own pace replaces them. */
  const LOAD_DONE = { file: [0.26, 0.29, 0.45], 'file+motion': [0.18, 0.5, 0.58] };
  /* The mark for a step, as the share of the load behind it, or null for a step with no mark. */
  function loadMark(kind, step, readShare) {
    const m = LOAD_DONE[kind];
    if (!m) return null;
    if (step === 1) return readShare >= 0.1 ? m[0] * Math.min(1, readShare) : null;
    return step === 2 ? m[1] : step === LOAD_STEPS.indexOf('Sleep stages (estimate from heart rate)…') + 2 ? m[2] : null;
  }
  /* Seconds left in a first run, or null: no mark yet, or the run is past the estimate. */
  function loadGuess(mark, goneSec) {
    if (!mark || !(mark.done > 0) || !(mark.sec > 0)) return null;
    const left = mark.sec / mark.done - goneSec;
    return left > 0 ? Math.ceil(left) : null;
  }
  let _partRead = (_at) => {};
  const loadPart = (/** @type {number} */ at) => _partRead(at);
  /* The app ends the work, and it calls `onLoadStop` once to say how. */
  let _stopWork = () => {};
  const onLoadStop = (/** @type {() => void} */ f) => {
    _stopWork = f;
  };
  /* The question before a very large load, in the words of the other apps. It stands above the ring of a load
     that runs, and nothing of its files is read before the answer. */
  let _asked = null;
  function endAsk() {
    const box = ovEl('ovAsk'),
      was = _asked;
    _asked = null;
    if (box) {
      box.hidden = true;
      box.innerHTML = '';
    }
    return was;
  }
  function askLoad(/** @type {{ mb: number, sec: number, go: () => void, stop: (other?: boolean) => void }} */ o) {
    const box = ovEl('ovAsk');
    if (!box) return o.go(); // a page with no box cannot ask
    const was = endAsk();
    _asked = o;
    const askHtml =
      '<div class="card ld-main"><div class="ld-t" id="ldAskT">These files are very large</div>' +
      `<div class="ld-s ld-ask" id="ldAskS">They hold ${Math.round(o.mb)} MB. The work can need more than ${Math.round(o.sec)} seconds and much memory. You can stop it at any time.</div>` +
      '<div class="ld-two"><button class="dx-btn" type="button" id="ldYes">Read the files</button><button class="dx-btn" type="button" id="ldNo">Do not read them</button></div></div>';
    box.innerHTML = askHtml;
    box.hidden = false;
    const press = (id, then) =>
      ovEl(id).addEventListener('click', () => {
        endAsk();
        then();
      });
    press('ldYes', o.go);
    press('ldNo', () => o.stop(false));
    ovEl('ldYes').focus();
    if (was) was.stop(true); // the second question takes the place of the first, and the first files are named
  }
  function loadPanel() {
    const el = ovEl('ovLoad'),
      prog = ovEl('prog'),
      proc = ovEl('proc'),
      err = ovEl('aErr'),
      errMsg = ovEl('aErrmsg'),
      acc = ovEl('accStatus');
    if (!el || !prog || !proc || !err || !errMsg || !acc || typeof MutationObserver === 'undefined') return;
    let mode = null,
      t0 = 0,
      size = { kind: 'other', n: 0 },
      accMB = 0,
      was = '',
      timer = 0,
      tick = 0;
    const pace = {}; // seconds for each unit of input, by kind of run
    let mark = null;
    const reach = (step, readShare) => {
      const done = mode === 'file' ? loadMark(size.kind, step, readShare) : null;
      if (done && !(mark && mark.step === step && step > 1)) mark = { step, done, sec: (performance.now() - t0) / 1000 };
    };
    _partRead = (at) => reach(1, at);
    const errNow = () => (err.classList.contains('show') ? errMsg.textContent : '');
    const part = (id, text) => {
      const n = ovEl(id);
      if (n && n.textContent !== text) n.textContent = text;
    };
    const paint = () => {
      if (!mode) return;
      if (mode === 'file' && proc.textContent) reach(loadStep(proc.textContent).at, 0);
      const gone = (performance.now() - t0) / 1000;
      const left = pace[size.kind] ? loadLeft(pace, size, gone) : loadGuess(mark, gone);
      part('ldLeft', left == null ? '' : 'About ' + left + ' s left');
      if (mode !== 'file' || !proc.textContent) return;
      const step = loadStep(proc.textContent);
      const ring = ovEl('ldRing');
      if (ring) ring.style.setProperty('--ld-p', String((100 * step.at) / step.of));
      part('ldAt', step.at + ' / ' + step.of);
      part('ldStep', 'Step ' + step.at + ' of ' + step.of + ': ' + proc.textContent);
    };
    const start = (kind, sz, title) => {
      mode = kind;
      size = sz;
      mark = null;
      t0 = performance.now();
      was = kind === 'acc' ? acc.textContent : errNow();
      const wait = '<div class="ld-wait"></div>';
      const loadHtml =
        `<div class="ov-tiles ld-sk" id="ldTiles">${'<div class="ov-tile ld-tile"><u></u><u></u><u></u></div>'.repeat(5)}</div>` +
        `<div class="ov-main"><div class="scope-card ld-main"><div class="ld-ring" id="ldRing" aria-hidden="true"><div class="ld-spin"></div><b id="ldAt"></b></div><div class="ld-t">${title}</div><div class="ld-s" id="ldStep"></div><div class="ld-s" id="ldLeft"></div><div class="ld-s">All of it runs on this device.</div><button class="dx-btn" type="button" id="ldStop">Stop</button></div><div class="card ld-sk ld-c">${wait}</div></div>` +
        `<div class="ov-panels ld-sk">${`<div class="card ld-c">${wait}</div>`.repeat(3)}</div>`;
      el.innerHTML = loadHtml;
      el.hidden = false;
      document.body.classList.add('is-loading');
      if (!document.body.classList.contains('has-data')) scrollTo(0, 0);
      clearInterval(tick);
      tick = setInterval(paint, 500);
      paint();
    };
    const stop = (done) => {
      clearTimeout(timer);
      timer = 0;
      clearInterval(tick);
      // a failed run says nothing about the pace, and a short one is mostly page overhead
      const sec = (performance.now() - t0) / 1000;
      if (done && sec > 1 && size.n > 0) pace[size.kind] = sec / size.n;
      mode = null;
      el.hidden = true;
      el.innerHTML = '';
      document.body.classList.remove('is-loading');
    };
    el.addEventListener('click', (e) => {
      if (!e.target.closest('#ldStop')) return;
      stop(false); // the panel goes first, so the app finds a page with no load
      _stopWork();
    });
    const sync = () => {
      const msg = proc.textContent,
        on = prog.classList.contains('show') && msg !== '' && msg !== 'Done';
      if (mode === 'acc' && !on) {
        if (acc.textContent !== was) stop(true);
        else if (errNow()) stop(false);
      } else if (on && mode !== 'file') {
        start('file', loadSize(msg, accMB), /^Synth/.test(msg) ? 'Making a synthetic recording, then its analysis' : 'Reading the recording, then its beats, HRV and sleep stages');
        accMB = 0;
      } else if (mode === 'file') {
        if (msg === 'Done') stop(true);
        else if (errNow() && errNow() !== was) stop(false);
        else if (on) {
          clearTimeout(timer);
          timer = 0;
          paint();
        } else if (!timer) timer = setTimeout(() => stop(false), 1500); // the bar of a finished file closes while the next one loads
      }
    };
    const seen = new MutationObserver(sync);
    for (const n of [prog, err]) seen.observe(n, { attributes: true, attributeFilter: ['class'] });
    for (const n of [proc, acc]) seen.observe(n, { childList: true, characterData: true, subtree: true });
    const files = (list) => {
      const f = Array.from(list || []);
      const mb = f.filter((x) => /_ACC(_part\d+of\d+)?\./i.test(x.name)).reduce((a, x) => a + x.size / 1e6, 0);
      const ecg = f.some((x) => /_ECG[_.]/i.test(x.name));
      accMB = mb;
      if (mb > 5 && !ecg && !mode) start('acc', { kind: 'acc', n: mb }, 'Reading the movement sensor file');
    };
    document.addEventListener('change', (e) => (e.target.id === 'ecgInput' || e.target.id === 'accInput') && files(e.target.files), true);
    document.addEventListener('drop', (e) => e.dataTransfer && files(e.dataTransfer.files), true);
  }
  /* The figures that are final before the analysis ends take their places in the outline of the page. */
  function loadNumbers(early) {
    const box = ovEl('ldTiles');
    if (!box) return;
    const firstTiles = nightTiles(early) + '<div class="ov-tile ld-tile"><u></u><u></u><u></u></div>';
    box.innerHTML = firstTiles;
  }
  /* One line icon per detail card, by the id of the card body. The page source keeps each heading as its name alone. */
  const CARD_ICON = {
    tachoBody: 'wave',
    poincareBody: 'grid',
    trendBody: 'moon',
    medianBeatBody: 'pulse',
    ectopyBody: 'heart',
    klopytatBody: 'pulse',
    morphIntervals: 'bars',
    cvhrBody: 'wave',
    crcBody: 'link',
    hypnoBody: 'bed',
    stabilityBody: 'bars',
    valBody: 'check',
    hrBody: 'heart',
    accBody: 'person'
  };
  function cardIcons() {
    for (const id in CARD_ICON) {
      const body = ovEl(id);
      const head = body && body.closest && body.closest('.card') && body.closest('.card').querySelector('.card-h');
      if (head && !head.querySelector('.ic')) head.insertAdjacentHTML('beforeend', ovIcon(CARD_ICON[id]));
    }
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    cardIcons();
    loadPanel();
  }

  global.ECGUI = {
    ECGScope,
    clockTiles,
    secToSample,
    recordedSec,
    leftOut,
    beatInterval,
    loadSize,
    loadStep,
    LOAD_STEPS,
    loadLeft,
    loadGuess,
    loadMark,
    loadPart,
    loadNumbers,
    onLoadStop,
    askLoad,
    endAsk,
    scopeGridSteps,
    scopeGridNote,
    overviewTiles,
    ovTile,
    waveNotice,
    sparkline,
    ovIcon,
    rhythmTile,
    overviewPanels,
    foldLong,
    chartW,
    axisStops,
    postureName,
    postureHeadline,
    doctorNote,
    postureShares,
    qtcSev,
    prSev,
    afView,
    qtcLimits,
    qtcShortNote,
    correctionCause,
    beatMarkLabel,
    peakTip,
    epochSeries,
    breakAtGaps,
    tachoPoints,
    outlierTop,
    extent,
    rhythmNote,
    lineChart,
    qtcTrendPoints,
    poincare,
    hypnogram,
    medianBeatChart,
    buildEnvelope,
    scopeAxisTick,
    scopeAxisLabel,
    scopeClock,
    scopeTickTexts,
    sqTable,
    sqDriftPanels,
    SQ_ROWS,
    SQ_DRIFT_SERIES,
    SQ_LEDGER_ID,
    COLORS: C
  };
})(window);

// ESM-MIGRATION: dual-mode re-export so ecgdex-app.js can `import { ECGUI }`; the IIFE still attaches
// window.ECGUI for classic consumers (classicify sheds this line for the vm/harness).
export const ECGUI = window.ECGUI;
