/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   PpgDex · RENDER  (ppgdex-render.js)
   ────────────────────────────────────────────────────────────────────────
   · PPGScope — canvas waveform explorer (min/max envelope pyramid, pan/zoom),
     systolic-peak + foot markers, greyed motion/SQI-excluded spans. Cloned
     from ECGDex's scope; fed the band-passed PPG quantised to Int16.
   · hand-rolled inline-SVG charts (PPI tachogram · Poincaré · motion ribbon ·
     median-pulse morphology overlay · epoch trends) — PulseDex pattern.
   Exposes window.PPGUI
   ════════════════════════════════════════════════════════════════════════ */

// ── evidence badge hook (System-Cohesion) — resolves a badge from a rendered
// label via PpgRegistry (ppgdex-registry.js). Zero-touch; safe no-op if the
// registry is unloaded. Global so app.js can call it directly.
function evBadge(label, fallback) {
  try {
    return (window.PpgRegistry && window.PpgRegistry.badgeForLabel(label, fallback !== false)) || '';
  } catch {
    return '';
  }
}
// ESM-MIGRATION: this module scopes evBadge away from the global — publish it so the classic profile
// and the ESM app's bare `evBadge(...)` calls still resolve (mirrors glucodex-render / ecgdex-render).
window.evBadge = evBadge;

(function (global) {
  'use strict';

  const C = { teal: '#3DE0D0', blue: '#58A6FF', green: '#39D98A', amber: '#FFB84D', red: '#FF6B7A', purple: '#a78bfa', grid: 'rgba(255,255,255,.07)', axis: 'rgba(255,255,255,.14)', dim: '#6F8096' };

  const { chartW, axisStops } = global.DexParts;

  /* The canvas cannot read a class, so it reads the colour of the present theme from the page. Without a
     page (the headless harness) each ink takes its dark value. */
  function inks() {
    const cs = typeof getComputedStyle === 'function' && typeof document !== 'undefined' && document.body ? getComputedStyle(document.body) : null;
    const v = (name, dark) => (cs && typeof cs.getPropertyValue === 'function' ? String(cs.getPropertyValue(name) || '').trim() : '') || dark;
    return {
      teal: v('--teal', C.teal),
      blue: v('--blue', C.blue),
      amber: v('--amber', C.amber),
      red: v('--red', C.red),
      dim: v('--text2', C.dim),
      grid: v('--scope-grid', C.grid),
      moved: v('--scope-moved', 'rgba(167,139,250,.10)'),
      mini: v('--scope-mini', 'rgba(61,224,208,.45)'),
      view: v('--scope-view', 'rgba(88,166,255,.18)')
    };
  }

  /* ── The time axis of the charts ─────────────────────────────────────────────────────────────────
     A chart that spans an hour or more reads the time of day at full hours, as the lanes do. A recording
     with no start time counts its hours from the start. A shorter recording counts minutes. `unitSec` is
     the seconds in one step of x. `axisStops` (dex-parts-render.js) reads `full` for the places. */
  const two = (n) => String(n).padStart(2, '0');
  function timeX(t0Ms, unitSec) {
    const dated = Number.isFinite(t0Ms);
    const base = dated ? t0Ms / 1000 : 0;
    const text = (abs) => {
      const m = Math.round(abs / 60);
      return dated ? two(Math.floor(m / 60) % 24) + ':' + two(m % 60) : Math.floor(m / 60) + ':' + two(m % 60) + ' h';
    };
    const f = (x) => text(base + x * unitSec);
    f.full = (a, b, most) => {
      const s0 = base + a * unitSec,
        s1 = base + b * unitSec;
      const step = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600].find((q) => (s1 - s0) / q <= most) || 43200;
      const out = [];
      for (let t = Math.ceil(s0 / step) * step; t <= s1 + 1e-6; t += step) out.push({ x: (t - base) / unitSec, label: text(t) });
      return out.length ? out : null;
    };
    return f;
  }

  /* `absent` is an optional mask: 1 marks a sample that was no finite number. Such a sample enters
     no block. A block with no sample at all keeps `mins > maxs`, and each reader draws nothing for it. */
  function buildEnvelope(int16, factor, absent) {
    const n = Math.ceil(int16.length / factor);
    const mins = new Int16Array(n),
      maxs = new Int16Array(n);
    for (let b = 0; b < n; b++) {
      let lo = 32767,
        hi = -32768;
      const s = b * factor,
        e = Math.min(s + factor, int16.length);
      for (let i = s; i < e; i++) {
        if (absent && absent[i]) continue;
        const v = int16[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      mins[b] = lo;
      maxs[b] = hi;
    }
    return { mins, maxs, factor };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PPGScope — interactive canvas
  // ════════════════════════════════════════════════════════════════════════
  const HOLE_FILL = 'rgba(139,148,158,.16)';
  const HOLE_TICK = 'rgba(248,81,73,.7)';
  /* ∅ THE LOST SPANS OF ONE RECORDING, ON THE SAMPLE AXIS (Tern batch 72 A2). Pure and exported.
     `coverage` is the DSP's `ppgCoverage` object: segment k starts at `t0Ms + (relSec[i] − relSec[0])·1000`
     for the first sample i after a jump. So each segment after the first names one hole, and a binary
     search finds its sample. `iAfter` is that first sample; `s0`/`s1` are the `relSec` values on either
     side. A contiguous recording has `coverage === null` and no hole. */
  function scopeHoles(relSec, coverage, t0Ms) {
    const out = [];
    if (!relSec || relSec.length < 2 || !coverage || !Array.isArray(coverage.segments) || coverage.segments.length < 2 || t0Ms == null || !isFinite(t0Ms)) return out;
    const n = relSec.length,
      base = relSec[0];
    for (let k = 1; k < coverage.segments.length; k++) {
      const sMs = coverage.segments[k] && coverage.segments[k].startMs;
      if (sMs == null || !isFinite(sMs)) continue;
      const target = base + (sMs - t0Ms) / 1000 - 1e-6;
      let lo = 1,
        hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (relSec[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      if (lo < n) out.push({ iAfter: lo, s0: relSec[lo - 1], s1: relSec[lo] });
    }
    return out;
  }
  class PPGScope {
    constructor(canvas, mini) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.mini = mini;
      this.mctx = mini ? mini.getContext('2d') : null;
      this.data = null;
      this.view = { start: 0, span: 0 };
      this._bindEvents();
    }
    setData(r) {
      this.fs = r.fs;
      this.t0Ms = r.t0Ms;
      this.curSec = null;
      this.N = r.disp.length;
      // quantise band-passed PPG to Int16 for the envelope pyramid
      let lo = Infinity,
        hi = -Infinity;
      for (let i = 0; i < this.N; i++) {
        const v = r.disp[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      /* ∅ A SAMPLE THAT IS NO NUMBER HAS NO PLACE ON THE SCOPE (row 2026-12-25, point 1). An Int16
         cell cannot hold NaN, so such a sample became 0, and 0 is the centre line. A signal of only
         NaN drew as a flat line. The mask keeps the absence: the trace breaks there, and no scale
         reads the cell. With no finite sample at all, the scope draws no trace. */
      if (!(hi >= lo)) lo = hi = 0;
      const rng = hi - lo || 1;
      const scale = 28000 / rng;
      const int16 = new Int16Array(this.N);
      let absent = null;
      for (let i = 0; i < this.N; i++) {
        const v = r.disp[i];
        if (!Number.isFinite(v)) {
          if (!absent) absent = new Uint8Array(this.N);
          absent[i] = 1;
          continue;
        }
        int16[i] = Math.max(-32768, Math.min(32767, Math.round((v - (lo + hi) / 2) * scale)));
      }
      this.int16 = int16;
      this.absent = absent;
      const factors = [1, 8, 64, 512, 4096];
      this.pyr = {};
      for (const f of factors) this.pyr[f] = f === 1 ? null : buildEnvelope(int16, f, absent);
      this.factors = factors;
      this.peakSamp = r.peakSamp || [];
      this.footSamp = r.footSamp || [];
      this.times = r.beatTimes || []; // systolic-peak times (sec)
      this.relSec = r.relSec;
      /* ∅ THE HOLES ARE THE DSP'S, READ FROM `r.coverage` (Tern batch 72 A2). `ppgCoverage` cuts the
         recording at every `relSec` jump past `TIME_GAP_STEPS` sample periods, and a hole is real time
         in which no signal arrived. The scope reads that decision instead of a second threshold. */
      this.holes = scopeHoles(r.relSec, r.coverage, r.t0Ms);
      /* A NEW SESSION OWNS NO CACHED SCALE (Tern batch 72 A7). `_viewScale` caches by
         `start|span|factor`, and a second session of the same length opens on the same key. Without
         this reset, its first view drew with the y window of the first session. */
      this._vsKey = null;
      this._vs = null;
      this.sqi = r.sqi || [];
      this.motion = r.motion && r.motion.hasData ? r.motion : null;
      let ylo = 32767,
        yhi = -32768,
        step = Math.max(1, Math.floor(this.N / 40000));
      for (let i = 0; i < this.N; i += step) {
        if (absent && absent[i]) continue;
        const v = int16[i];
        if (v < ylo) ylo = v;
        if (v > yhi) yhi = v;
      }
      if (yhi < ylo) ylo = yhi = 0; // no sampled cell held a number
      const pad = (yhi - ylo) * 0.1 || 100;
      this.yLo = ylo - pad;
      this.yHi = yhi + pad;
      const tenS = Math.min(this.N, 10 * this.fs);
      this.view = { start: 0, span: tenS };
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
    _secAt(samp) {
      const i = Math.max(0, Math.min(this.N - 1, Math.round(samp)));
      return this.relSec ? this.relSec[i] : i / this.fs;
    }
    _pickLevel(spp) {
      let best = 1;
      for (const f of this.factors) {
        if (f <= spp) best = f;
      }
      return best;
    }
    /* ── THE Y SCALE IS PER-WINDOW, NOT PER-RECORDING ──────────────────────────────────────────
       `setData` measures the whole recording's min/max, and that used to be the scale for every
       view. One motion or contact spike therefore set the scale for the whole night, so a normal
       pulse drew as a flat ripple while the systolic dots still sat on it (owner report
       2026-11-07, a Verity night beside an O2Ring night that drew correctly). ECGScope carried the
       same defect and got this fix on 2026-10-18; PPGScope was cloned from it before then.
       The scale comes from the window the view draws, read from the SAME source the trace reads:
       raw int16 at factor 1, the envelope's `mins`/`maxs` above it. Percentile-clipped at
       0.5/99.5 so a spike INSIDE the window cannot flatten the pulses beside it, and `draw` clips
       to the plot box. A degenerate window keeps the old ±100 pad. The MINI-MAP keeps the
       whole-recording scale: it is the overview that shows where the spike is.
       Cached by `start|span|factor`, so panning cannot jitter the baseline. */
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
          if (this.absent && this.absent[i]) continue;
          lows.push(this.int16[i]);
          highs.push(this.int16[i]);
        }
      } else {
        const env = this.pyr[f];
        const b0 = Math.max(0, Math.floor(start / f)),
          b1 = Math.min(env.mins.length - 1, Math.ceil((start + span) / f));
        const step = Math.max(1, Math.floor((b1 - b0 + 1) / CAP));
        for (let b = b0; b <= b1; b += step) {
          if (env.mins[b] > env.maxs[b]) continue; // a block with no sample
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
        const pad = (hi - lo) * 0.1 || 100;
        out = { lo: lo - pad, hi: hi + pad };
      }
      this._vsKey = key;
      this._vs = out;
      return out;
    }
    draw() {
      if (!this.int16) return;
      const ctx = this.ctx,
        W = this.canvas.width,
        H = this.canvas.height,
        dpr = window.devicePixelRatio || 1,
        ink = inks(),
        letter = (this.canvas.clientWidth && this.canvas.clientWidth < 560 ? 12 : 11) * dpr;
      ctx.clearRect(0, 0, W, H);
      const padL = 4 * dpr,
        padR = 4 * dpr,
        padT = 6 * dpr,
        padB = 18 * dpr,
        plotW = W - padL - padR,
        plotH = H - padT - padB;
      const { start, span } = this.view;
      const spp = (span / plotW) * dpr,
        f = this._pickLevel(spp);
      const vs = this._viewScale(start, span, f);
      const sy = (v) => padT + ((vs.hi - v) / (vs.hi - vs.lo)) * plotH;
      const secStart = this._secAt(start),
        secEnd = this._secAt(start + span),
        secSpan = secEnd - secStart || span / this.fs;
      /* ∅ X IS TIME, THE SAME AXIS THE TICKS READ (Tern batch 72 A2). The trace used to place a sample
         by its INDEX while the ticks and the motion overlay placed by `relSec`. Across a lost span
         the two disagreed, and the pen ran straight over the hole. Every mark now reads `relSec`. */
      const xAt = (samp) => padL + ((this._secAt(samp) - secStart) / secSpan) * plotW;
      const holes = this.holes || [];
      // gridlines
      ctx.strokeStyle = ink.grid;
      ctx.lineWidth = 1;
      /* Round steps, and no more labels than the width can hold. The grid stands on the clock. */
      const most = Math.max(2, Math.floor(plotW / (letter * 7)));
      const tick = [0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400].find((q) => secSpan / q <= most) || 28800;
      const base = this._clockBase();
      ctx.fillStyle = ink.dim;
      ctx.font = letter + 'px ui-monospace, monospace';
      ctx.textAlign = 'center';
      for (let t = Math.ceil((base + secStart) / tick) * tick - base; t < secStart + secSpan; t += tick) {
        const x = padL + ((t - secStart) / secSpan) * plotW;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
        const lbl = this._tickText(t, secSpan);
        const half = ctx.measureText ? ctx.measureText(lbl).width / 2 : 0;
        if (x - half >= 0 && x + half <= W) ctx.fillText(lbl, x, H - 5 * dpr);
      }
      // greyed motion / low-SQI spans (motion ribbon overlay)
      if (this.motion) {
        ctx.fillStyle = ink.moved;
        const dt = this.motion.dt,
          grid = this.motion.grid;
        for (let g = 0; g < grid.length; g++) {
          if (grid[g] > 0.5) {
            const t0 = g * dt,
              t1 = t0 + dt;
            const x0 = padL + ((t0 - secStart) / secSpan) * plotW,
              x1 = padL + ((t1 - secStart) / secSpan) * plotW;
            if (x1 > padL && x0 < padL + plotW) ctx.fillRect(Math.max(padL, x0), padT, Math.min(padL + plotW, x1) - Math.max(padL, x0), plotH);
          }
        }
      }
      /* ∅ A LOST SPAN IS SHADED AND NAMED, never drawn through. The label states the length of the
         hole when the hole is wide enough to carry it. */
      for (const h of holes) {
        if (h.s1 < secStart || h.s0 > secEnd) continue;
        const hx0 = Math.max(padL, padL + ((h.s0 - secStart) / secSpan) * plotW),
          hx1 = Math.min(padL + plotW, padL + ((h.s1 - secStart) / secSpan) * plotW);
        ctx.fillStyle = HOLE_FILL;
        ctx.fillRect(hx0, padT, Math.max(dpr, hx1 - hx0), plotH);
        if (hx1 - hx0 > 70 * dpr) {
          const gs = h.s1 - h.s0;
          ctx.fillStyle = ink.dim;
          ctx.fillText('no signal ' + (gs >= 120 ? (gs / 60).toFixed(1) + ' min' : gs.toFixed(1) + ' s'), (hx0 + hx1) / 2, padT + 12 * dpr);
        }
      }
      // waveform via envelope — CLIPPED to the plot box: the window scale can leave a percentile-
      // clipped spike outside it, and the path must stop at the axis, not paint over it
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();
      ctx.strokeStyle = ink.teal;
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath();
      if (f === 1) {
        const i0 = Math.max(0, Math.floor(start)),
          i1 = Math.min(this.N - 1, Math.ceil(start + span));
        let first = true;
        const breakAt = new Set(holes.map((h) => h.iAfter));
        for (let i = i0; i <= i1; i++) {
          if (this.absent && this.absent[i]) {
            first = true; // the trace stops here and starts again at the next sample
            continue;
          }
          const x = xAt(i),
            y = sy(this.int16[i]);
          if (first || breakAt.has(i)) {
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
          if (env.mins[b] > env.maxs[b]) continue;
          const x = xAt(b * f);
          ctx.moveTo(x, sy(env.maxs[b]));
          ctx.lineTo(x, sy(env.mins[b]));
        }
        ctx.stroke();
      }
      // systolic-peak + foot markers (when zoomed enough)
      if (span < 45 * this.fs && this.peakSamp.length) {
        for (let k = 0; k < this.peakSamp.length; k++) {
          const ps = this.peakSamp[k];
          if (ps < start || ps > start + span) continue;
          const x = xAt(ps);
          const good = !this.sqi.length || this.sqi[k] >= 0.4;
          ctx.fillStyle = good ? ink.amber : ink.red;
          const yTop = sy(this.int16[Math.round(ps)] || 0) - 6 * dpr;
          ctx.beginPath();
          ctx.arc(x, yTop, 2.6 * dpr, 0, 2 * Math.PI);
          ctx.fill();
          // foot tick
          const fsmp = this.footSamp[k];
          const foot = fsmp != null && fsmp >= start && fsmp <= start + span ? this.int16[Math.round(fsmp)] : null;
          // No sample, no mark: a foot past the end of the wave has no height.
          if (Number.isFinite(foot)) {
            const fx = xAt(fsmp),
              fy = sy(foot);
            ctx.strokeStyle = ink.blue;
            ctx.lineWidth = 1 * dpr;
            ctx.beginPath();
            ctx.moveTo(fx, fy);
            ctx.lineTo(fx, fy + 8 * dpr);
            ctx.stroke();
            ctx.fillStyle = ink.blue;
            ctx.beginPath();
            ctx.arc(fx, fy, 2.4 * dpr, 0, 2 * Math.PI);
            ctx.fill();
          }
        }
      }
      ctx.restore();
      // the selected time, the same line as in the lanes
      if (this.curSec != null && this.curSec >= secStart && this.curSec <= secEnd) {
        const x = padL + ((this.curSec - secStart) / secSpan) * plotW;
        ctx.strokeStyle = ink.blue;
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
      }
    }
    /** The seconds of the day at the start of the recording, or 0 when the file names no time. */
    _clockBase() {
      return Number.isFinite(this.t0Ms) ? (this.t0Ms / 1000) % 86400 : 0;
    }
    /** The text of one time: the time of day, or the time from the start when the file names none. */
    _tickText(sec, span) {
      if (!Number.isFinite(this.t0Ms)) return span > 120 ? +(sec / 60).toFixed(1) + ' min' : +sec.toFixed(1) + ' s';
      const s = Math.round((this._clockBase() + sec) * 10) / 10,
        day = Math.floor(s) % 86400;
      const text = two(Math.floor(day / 3600)) + ':' + two(Math.floor(day / 60) % 60);
      if (span > 480) return text;
      const part = Math.round((s % 1) * 10);
      return text + ':' + two(day % 60) + (part ? '.' + part : '');
    }
    /** Shows `sec` in the plot. The window keeps its length, and it moves only as far as it must. */
    goToSec(sec, still) {
      if (!this.int16 || !Number.isFinite(sec)) return;
      this.curSec = sec;
      if (!still) {
        const at = this._sampAt(sec);
        const start = Math.max(0, Math.min(this.N - this.view.span, at - this.view.span / 2));
        this.view = { start, span: this.view.span };
        this.drawMini();
        this._emit();
      }
      this.draw();
    }
    /** The first sample at or after a time. A time in a hole gives the sample after the hole. */
    _sampAt(sec) {
      if (!this.relSec) return Math.max(0, Math.min(this.N - 1, sec * this.fs));
      let lo = 0,
        hi = this.N - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.relSec[mid] < sec) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }
    drawMini() {
      if (!this.mctx) return;
      const ctx = this.mctx,
        W = this.mini.width,
        H = this.mini.height,
        ink = inks();
      ctx.clearRect(0, 0, W, H);
      const env = this.pyr[4096] || this.pyr[512];
      if (!env) return;
      const sy = (v) => 2 + ((this.yHi - v) / (this.yHi - this.yLo)) * (H - 4);
      ctx.strokeStyle = ink.mini;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const nB = env.mins.length;
      for (let px = 0; px < W; px++) {
        const b = Math.floor((px / W) * nB);
        if (env.mins[b] > env.maxs[b]) continue;
        ctx.moveTo(px, sy(env.maxs[b]));
        ctx.lineTo(px, sy(env.mins[b]));
      }
      ctx.stroke();
      /* The mini-map runs on the sample index, so a hole has no width there. A tick marks each one. */
      ctx.fillStyle = HOLE_TICK;
      for (const h of this.holes || []) ctx.fillRect(Math.round((h.iAfter / this.N) * W), 0, 1, H);
      const x0 = (this.view.start / this.N) * W,
        x1 = ((this.view.start + this.view.span) / this.N) * W;
      ctx.fillStyle = ink.view;
      ctx.fillRect(x0, 0, Math.max(2, x1 - x0), H);
      ctx.strokeStyle = ink.blue;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0, 0.5, Math.max(2, x1 - x0), H - 1);
    }
    zoom(factor, cf) {
      const c = this.view.start + this.view.span * (cf == null ? 0.5 : cf);
      let span = this.view.span * factor;
      span = Math.max(this.fs * 0.5, Math.min(this.N, span));
      let start = c - span * (cf == null ? 0.5 : cf);
      start = Math.max(0, Math.min(this.N - span, start));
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
      if (this.onView) this.onView(this.view, this.fs, this.N, this._secAt.bind(this));
    }
    _bindEvents() {
      const cv = this.canvas;
      cv.addEventListener(
        'wheel',
        (e) => {
          if (!this.int16) return;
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
        if (!drag || !this.int16) return;
        const r = cv.getBoundingClientRect();
        const dPx = e.clientX - drag.x;
        const dSamp = (-dPx / r.width) * this.view.span;
        let start = Math.max(0, Math.min(this.N - this.view.span, drag.start + dSamp));
        this.view.start = start;
        this.draw();
        this.drawMini();
        this._emit();
      });
      const end = () => {
        drag = null;
        cv.style.cursor = 'crosshair';
      };
      /* A click without a move sets the selected time. The page owns that time, so the page gets the call. */
      cv.addEventListener('pointerup', (e) => {
        const click = drag && Math.abs(e.clientX - drag.x) < 4;
        end();
        if (!click || !this.int16 || !this.onPick) return;
        const box = cv.getBoundingClientRect(),
          pad = 4;
        const a = this._secAt(this.view.start),
          b = this._secAt(this.view.start + this.view.span);
        const part = Math.max(0, Math.min(1, (e.clientX - box.left - pad) / (box.width - 2 * pad)));
        this.onPick(a + part * (b - a));
      });
      cv.addEventListener('pointercancel', end);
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
      const again = () => {
        if (!this.int16) return;
        this.resize();
        this.draw();
        this.drawMini();
      };
      window.addEventListener('resize', again);
      /* A hidden page has width 0, so the plot draws again when its page opens. */
      if (typeof ResizeObserver === 'function') {
        let w0 = 0;
        new ResizeObserver(() => {
          const w = Math.round(cv.getBoundingClientRect().width);
          if (w && w !== w0) again();
          w0 = w;
        }).observe(cv);
      }
      /* The inks belong to the theme, so a change of the theme draws the plot again. */
      if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
        let light = document.body.classList.contains('light');
        new MutationObserver(() => {
          const now = document.body.classList.contains('light');
          if (now !== light) again();
          light = now;
        }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
      }
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SVG CHARTS
  // ════════════════════════════════════════════════════════════════════════
  /* ∅ THE CHART POINTS BREAK AT A HOLE (Tern #23058, Lark #23053). `lineChart` breaks a line only at a
     non-finite point, and these two series held none at a hole, so each drew one line across it.
     `tachoPoints` draws every `stepT`-th interval, so it looks for a gap mark on EVERY interval after
     the last drawn point, up to and including the next one, and puts a null point there.
     `gapBeforeRuns` is the DSP's kept-frame mark, which keeps the mark of a DROPPED gap interval. A
     dropped artefact with no gap marks nothing and does not break the line. */
  function tachoPoints(nn, tt, gapBeforeRuns, maxPts) {
    const n = nn ? nn.length : 0;
    const stepT = Math.max(1, Math.floor(n / (maxPts || 1600)));
    const mark = new Uint8Array(n);
    for (const run of gapBeforeRuns || []) for (let i = Math.max(0, run[0]); i < Math.min(n, run[0] + run[1]); i++) mark[i] = 1;
    const out = [];
    let last = -1;
    for (let i = 0; i < n; i += stepT) {
      if (last >= 0) {
        for (let k = last + 1; k <= i; k++)
          if (mark[k]) {
            out.push({ x: tt[i] / 60, y: null });
            break;
          }
      }
      out.push({ x: tt[i] / 60, y: nn[i] });
      last = i;
    }
    return out;
  }
  /* The epoch trend breaks where two rows lie more than one epoch apart: the DSP gives no row for an
     epoch in a hole. `epochSec` is the DSP's own epoch length; without it the series draws as before. */
  function epochPoints(epochs, key, epochSec) {
    const out = [];
    let prev = null;
    for (const e of epochs || []) {
      if (prev && Number.isFinite(epochSec) && (e.tMin - prev.tMin) * 60 > epochSec + 1e-6) out.push({ x: e.tMin, y: null });
      out.push({ x: e.tMin, y: e[key] });
      prev = e;
    }
    return out;
  }

  function lineChart(pts, color, opts) {
    opts = opts || {};
    /* ∅ — A POINT NOBODY MEASURED IS NOT A POINT AT ZERO, AND IT MUST NOT TAKE THE CHART DOWN WITH IT.
       `renderCharts` maps EVERY epoch (`r.epochs.map((e) => ({ x: e.tMin, y: e.hr }))`), and
       `ppgdex-dsp.js` publishes `hr`/`rmssd` as `null` for an epoch whose clean population fell under
       two intervals — a documented refusal, not a gap. `null < Infinity` is true, so the min/max scan
       below landed on `null` instead of a number; `(ymx === ymn)` then set ymx = 1 while ymn stayed
       null, and the axis label's `ymn.toFixed(0)` threw a TypeError. One unmeasured epoch aborted
       `renderSession` HALF-WAY: the charts rendered, and morphology / motion / validation / table /
       switcher / cross-night never did. The filter lives HERE rather than in each caller because this
       module also feeds the epoch trends, the cross-night sparkline, the motion ribbon and the drift
       lines, and `ecgdex-render.js` takes the same shape. */
    /* `Number.isFinite`, NOT the global `isFinite`: `isFinite(null)` is TRUE (null coerces to 0), so
       the coercing form would keep the very point this filter exists to drop — measured, it kept the
       null and the axis label threw exactly as before. */
    /* ∅ DROPPING THE ABSENT POINT KEPT THE CRASH OUT AND LEFT THE CLAIM IN. The filter above
       removed the unmeasured epoch from the series, and the single path then ran STRAIGHT from the
       epoch before it to the epoch after it. A reader saw one continuous trend across a stretch this
       node refused to measure. `eegdex-render.js` states the house rule for every figure it draws:
       a non-finite value leaves the domain AND BREAKS THE PATH, because a line ruled across absent
       signal is a claim about that signal. So the series is cut into runs of adjacent measured
       points, and each run draws its own subpath. The gap draws nothing.
       A run holding ONE point draws a DOT: a lone measured epoch between two absences must stay
       visible, and a one-point subpath paints no pixel. GlucoDex bridges a one-reading hole instead,
       and that belongs where it sits — in the DSP, which knows the cadence and flags the cell it
       filled. This renderer knows neither, so it never invents a segment it cannot flag. */
    const segs = [];
    let run = null;
    for (const p of pts || []) {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        if (!run) {
          run = [];
          segs.push(run);
        }
        run.push(p);
      } else run = null;
    }
    const W = opts.fixed ? opts.W || 680 : chartW(opts.W || 680),
      H = opts.H || 150,
      P = { l: opts.yfmt ? (W < 600 ? 80 : 62) : 46, r: 14, t: 14, b: W < 600 ? 30 : 26 }; // a phone draws larger labels
    if (!segs.length) return '';
    let ymn = opts.ymn != null ? opts.ymn : Infinity,
      ymx = opts.ymx != null ? opts.ymx : -Infinity,
      xmn = Infinity,
      xmx = -Infinity;
    for (const s of segs) {
      for (const p of s) {
        if (opts.ymn == null && p.y < ymn) ymn = p.y;
        if (opts.ymx == null && p.y > ymx) ymx = p.y;
        if (p.x < xmn) xmn = p.x;
        if (p.x > xmx) xmx = p.x;
      }
    }
    if (ymx === ymn) ymx = ymn + 1;
    if (xmx === xmn) xmx = xmn + 1;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn)) * (W - P.l - P.r);
    const sy = (y) => H - P.b - ((y - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    const line = segs.map((s) => s.map((p, k) => (k ? 'L' : 'M') + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1)).join(' ')).join(' ');
    /* A one-point run has no area to fill, and its `M x base L x y L x base Z` would be a sliver. */
    const area = segs
      .filter((s) => s.length > 1)
      .map((s) => `M${sx(s[0].x).toFixed(1)} ${H - P.b} ` + s.map((p) => 'L' + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1)).join(' ') + ` L${sx(s[s.length - 1].x).toFixed(1)} ${H - P.b} Z`)
      .join(' ');
    const dots = segs
      .filter((s) => s.length === 1)
      .map((s) => `<circle cx="${sx(s[0].x).toFixed(1)}" cy="${sy(s[0].y).toFixed(1)}" r="1.6" fill="${color}"/>`)
      .join('');
    const xt = opts.noX ? [] : axisStops(xmn, xmx, W - P.l - P.r, opts.xfmt);
    const yText = (v) => (opts.yfmt ? opts.yfmt(v) : v.toFixed(0));
    /* A filled area says "from zero", so it stands only on an axis that starts at zero. */
    const filled = ymn === 0;
    /* The dashed median line is drawn only when a MEDIAN was measured: a NaN would print "NaN" into
       the axis instead of being omitted (the two arms below already test `med != null`). */
    const med = Number.isFinite(opts.med) ? opts.med : null;
    /* ∅ A mark that is no finite number draws no line (row 2026-12-25, point 3). A NaN mark printed
       `x1="NaN"`, and a null mark sat at x = 0. */
    const marks = (opts.marks || [])
      .filter((m) => Number.isFinite(m))
      .map((m) => `<line x1="${sx(m).toFixed(1)}" y1="${P.t}" x2="${sx(m).toFixed(1)}" y2="${H - P.b}" stroke="${C.red}" stroke-width="1" opacity=".5"/>`)
      .join('');
    const gid = 'g' + Math.random().toString(36).slice(2, 7);
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${opts.label || 'Line chart'}"${opts.night ? ` data-night-x="${xmn} ${xmx} ${P.l} ${W - P.r} ${P.t} ${H - P.b}"` : ''} style="width:100%;height:auto">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".22"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${C.axis}"/>
    ${med != null ? `<line x1="${P.l}" y1="${sy(med).toFixed(1)}" x2="${W - P.r}" y2="${sy(med).toFixed(1)}" stroke="${color}" stroke-dasharray="4 4" opacity=".5"/>` : ''}
    <text x="${P.l - 6}" y="${(sy(ymx) + 4).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="ui-monospace,monospace">${yText(ymx)}</text>
    <text x="${P.l - 6}" y="${(sy(ymn) + 4).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="ui-monospace,monospace">${yText(ymn)}</text>
    ${xt.map((t) => `<text class="lc-x" x="${sx(t.x).toFixed(1)}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="ui-monospace,monospace">${t.label}</text>`).join('')}
    ${marks}
    ${filled ? `<path d="${area}" fill="url(#${gid})"/>` : ''}
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>${dots}
  </svg>`;
  }

  function poincare(nn, sd1v, sd2v) {
    const W = 320,
      H = 300,
      P = 34;
    const n = nn.length;
    if (n < 3) return '';
    const xs = [],
      ys = [];
    for (let i = 1; i < n; i++) {
      if (!Number.isFinite(nn[i - 1]) || !Number.isFinite(nn[i])) continue; // a declined interval has no pair, and a NaN is no interval
      xs.push(nn[i - 1]);
      ys.push(nn[i]);
    }
    // One pair is no cloud: the DSP refuses SD1 and SD2 under 2 pairs, and the draw agrees (Lark S4).
    if (xs.length < 2) return '';
    let mn = Math.min(arrMin(xs), arrMin(ys)),
      mx = Math.max(arrMax(xs), arrMax(ys));
    const pad = (mx - mn) * 0.06 || 30;
    mn -= pad;
    mx += pad;
    const sc = (v) => P + ((v - mn) / (mx - mn)) * (W - 2 * P),
      scY = (v) => H - P - ((v - mn) / (mx - mn)) * (H - 2 * P);
    const m = meanA(nn.filter((v) => Number.isFinite(v)));
    const stepP = Math.max(1, Math.floor(xs.length / 2600));
    let dots = '';
    for (let i = 0; i < xs.length; i += stepP) {
      dots += `<circle cx="${sc(xs[i]).toFixed(1)}" cy="${scY(ys[i]).toFixed(1)}" r="1.3" fill="${C.teal}" opacity=".5"/>`;
    }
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
    <text x="${W / 2}" y="${H - 8}" fill="${C.dim}" font-size="10" text-anchor="middle" font-family="ui-monospace,monospace">this interval, ms</text>
    <text x="12" y="${H / 2}" fill="${C.dim}" font-size="10" text-anchor="middle" font-family="ui-monospace,monospace" transform="rotate(-90 12 ${H / 2})">next interval, ms</text>
  </svg>`;
  }

  // median-pulse with morphology fiducials (foot · systolic · notch · diastolic)
  function medianPulseChart(mb, del) {
    const W = 430,
      H = 260,
      P = { l: 16, r: 16, t: 26, b: 48 };
    const beat = del.beat || mb.beat,
      L = beat.length;
    let ymn = Infinity,
      ymx = -Infinity;
    for (const v of beat) {
      if (v < ymn) ymn = v;
      if (v > ymx) ymx = v;
    }
    const pad = (ymx - ymn) * 0.12 || 0.1;
    ymn -= pad;
    ymx += pad;
    const sx = (i) => P.l + (i / (L - 1)) * (W - P.l - P.r);
    const sy = (v) => H - P.b - ((v - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    const path = beat.map((v, i) => (i ? 'L' : 'M') + sx(i).toFixed(1) + ' ' + sy(v).toFixed(1)).join(' ');
    const m = del.marks || {};
    /* ∅ A MARK THAT IS ABSENT DRAWS NOTHING. `null >= 0` is true, so a null mark got its dot and its
       label at index 0. Each mark is now a finite index or it is no mark. */
    const has = (i) => Number.isFinite(i) && i >= 0;
    const dot = (i, col, lbl, low) =>
      has(i)
        ? `<circle cx="${sx(i).toFixed(1)}" cy="${sy(beat[Math.round(i)]).toFixed(1)}" r="3.4" fill="${col}"/><text x="${(sx(i) - (low ? 8 : 0)).toFixed(1)}" y="${(sy(beat[Math.round(i)]) + (low ? -5 : -9)).toFixed(1)}" fill="${col}" font-size="12" text-anchor="${low ? 'end' : 'middle'}" font-family="ui-monospace,monospace">${lbl}</text>`
        : '';
    const vline = (i, col) =>
      has(i) ? `<line x1="${sx(i).toFixed(1)}" y1="${P.t}" x2="${sx(i).toFixed(1)}" y2="${H - P.b}" stroke="${col}" stroke-width="1" stroke-dasharray="3 3" opacity=".45"/>` : '';
    // rise-time span bar foot→systolic
    let riseBar = '';
    if (has(m.footI) && has(m.sysI)) {
      const y = H - P.b + 10;
      riseBar = `<line x1="${sx(m.footI).toFixed(1)}" y1="${y}" x2="${sx(m.sysI).toFixed(1)}" y2="${y}" stroke="${C.blue}" stroke-width="2"/><line x1="${sx(m.footI).toFixed(1)}" y1="${y - 3}" x2="${sx(m.footI).toFixed(1)}" y2="${y + 3}" stroke="${C.blue}"/><line x1="${sx(m.sysI).toFixed(1)}" y1="${y - 3}" x2="${sx(m.sysI).toFixed(1)}" y2="${y + 3}" stroke="${C.blue}"/><text x="${((sx(m.footI) + sx(m.sysI)) / 2).toFixed(1)}" y="${y + 20}" fill="${C.blue}" font-size="12" text-anchor="middle" font-family="ui-monospace,monospace">rise time ${del.riseTimeMs == null ? '—' : del.riseTimeMs + ' ms'}</text>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" role="img" style="width:100%;height:auto">
    ${vline(m.notchI, C.amber)}
    <path d="${path}" fill="none" stroke="${C.teal}" stroke-width="2" stroke-linejoin="round"/>
    ${dot(m.footI, C.blue, 'start', true)}
    ${dot(m.sysI, C.teal, 'top')}
    ${dot(m.notchI, C.amber, 'notch')}
    ${dot(m.diaI, C.purple, 'second wave')}
    ${riseBar}
  </svg>`;
  }

  function arrMin(a) {
    let m = Infinity;
    for (let i = 0; i < a.length; i++) if (a[i] < m) m = a[i];
    return m;
  }
  function arrMax(a) {
    let m = -Infinity;
    for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
    return m;
  }
  function meanA(a) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  3-LED AGREEMENT RIBBON (PPGDEX-BEAT-DETECTION-PERF §5)
  //  Per-5-min-epoch stacked fraction of 3/3 (green · all LEDs agree) · 2/3 (amber ·
  //  kept, one LED dissents) · 1/3 (red · single-LED, DROPPED as a gap) beats. Hand-
  //  rolled inline SVG, the existing chart idiom; sits beside the motion ribbon so a
  //  user sees at a glance where the optical signal was trustworthy vs where only one
  //  LED carried it — the low-agreement spans line up with high correction / low-
  //  analyzable windows. Hidden when there is no per-channel data (single-channel
  //  legacy export → series null/empty → '' → app hides the card).
  //  Each bar covers its own 5 min on a true time axis. `opts.gaps` ([{ a, b }], in minutes) are the
  //  stretches with no pulse: each one has a hatch at its own time. `opts.end` is the end of the
  //  recording in minutes, where the last bar stops.
  // ════════════════════════════════════════════════════════════════════════
  function ledRibbon(series, opts) {
    opts = opts || {};
    if (!series || !series.length) return '';
    const W = chartW(opts.W || 680),
      H = opts.H || 120,
      P = { l: 44, r: 14, t: 12, b: 24 };
    const plotW = W - P.l - P.r,
      plotH = H - P.t - P.b;
    let xmn = Infinity,
      xmx = -Infinity;
    for (const s of series) {
      if (s.tMin < xmn) xmn = s.tMin;
      if (s.tMin > xmx) xmx = s.tMin;
    }
    xmx = opts.end > xmx && opts.end < xmx + 5 ? opts.end : xmx + 5; // the last bar covers its own 5 min
    const span = xmx - xmn;
    const sx = (x) => P.l + ((Math.min(xmx, Math.max(xmn, x)) - xmn) / span) * plotW;
    const bars = series
      .map((s) => {
        const wide = sx(s.tMin + 5) - sx(s.tMin),
          bw = Math.max(0.5, wide * 0.86),
          x0 = sx(s.tMin) + (wide - bw) / 2;
        let y = P.t + plotH;
        const out = [];
        const seg = (frac, col) => {
          const hh = (frac || 0) * plotH;
          if (hh <= 0.2) return;
          y -= hh;
          out.push(`<rect x="${x0.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" fill="${col}"/>`);
        };
        seg(s.f3, C.green);
        seg(s.f2, C.amber);
        seg(s.f1, C.red); // stack bottom→top: 3/3, 2/3, 1/3
        return out.join('');
      })
      .join('');
    const gaps = (opts.gaps || [])
      .filter((g) => g.b > xmn && g.a < xmx)
      .map((g) => {
        const box = `x="${sx(g.a).toFixed(1)}" y="${P.t}" width="${Math.max(1.5, sx(g.b) - sx(g.a)).toFixed(1)}" height="${plotH}"`;
        return `<rect ${box} style="fill:var(--surface)"/><rect class="led-gap" ${box} fill="url(#ledGap)"><title>No pulse here: a gap in the recording</title></rect>`;
      })
      .join('');
    const xt = axisStops(xmn, xmx, plotW, opts.xfmt || ((x) => (span > 120 ? (x / 60).toFixed(1) + ' h' : x.toFixed(0) + ' min')));
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" style="width:100%;height:auto">
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${C.axis}"/>
    <text x="${P.l - 6}" y="${P.t + 8}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="ui-monospace,monospace">100%</text>
    <text x="${P.l - 6}" y="${H - P.b}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="ui-monospace,monospace">0</text>
    ${bars}
    ${gaps ? `<defs><pattern id="ledGap" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="${C.dim}" stroke-width="2.4"/></pattern></defs>${gaps}` : ''}
    ${xt.map((t) => `<text class="lc-x" x="${sx(t.x).toFixed(1)}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="ui-monospace,monospace">${t.label}</text>`).join('')}
  </svg>`;
  }

  /* THE SHARED SIGNAL-QUALITY TABLE (§7.4). The slab lives in `sq-table.js`, which this page loads
     before this module. This node hands it the three drawing helpers and ONE id override: its
     registry already names the mean per-beat score `meanSqi`, so the table badges that id rather
     than standing a second id over one number. */
  var _SQ_UI = SQTable.makeTable({ badge: evBadge, lineChart: lineChart, colors: C, ids: { nodeSqi: 'meanSqi' } });
  var sqTable = _SQ_UI.sqTable,
    sqDriftPanels = _SQ_UI.sqDriftPanels;

  /* ∅ THE SHARES OF THE LIMB POSITION ADD UP TO THE WHOLE NIGHT. Each share divides by all epochs, so
     the epochs with no position (`unknown`, or no value) need a share with a name: "not determined".
     It is last, and it is not a position.
     THE LABELS SAY HOW THE SENSOR LIES, AND NOT HOW THE BODY LIES. An arm turns on its own, so its
     gravity vector shows no body position. The export keeps the class names, because the Integrator
     reads them. The three `lateral` classes are one row here: the heading that splits them has no
     known side of the body. */
  const SENSOR_LIES = new Map([
    ['supine', 'sensor flat, face up'],
    ['prone', 'sensor flat, face down'],
    ['upright', 'sensor on end'],
    ['lateral', 'sensor on its side'],
    ['lateral_L', 'sensor on its side'],
    ['lateral_R', 'sensor on its side']
  ]);
  function limbShares(epochs) {
    const list = epochs || [];
    const count = new Map();
    let none = 0;
    for (const e of list) {
      const label = SENSOR_LIES.get(e.position);
      if (!label) none++;
      else count.set(label, count.has(label) ? count.get(label) + 1 : 1);
    }
    const share = (n) => Math.round((n / list.length) * 100);
    const out = [...count].sort((a, b) => b[1] - a[1]).map(([label, n]) => ({ label, pct: share(n), determined: true }));
    if (none) out.push({ label: 'not determined', pct: share(none), determined: false });
    return out;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  THE LOAD PANEL — page outline, ring, time left
  // ════════════════════════════════════════════════════════════════════════
  /* The ring counts the real steps of the worker. The steps do not take the same time, so it names no share.
     THE TIME LEFT is an estimate from this load itself: the seconds gone, and the part of the work behind it
     (`loadShare`). A finished load leaves its own pace, and the next load of the same kind reads that
     instead. The pace lives as long as the page: nothing about a load is stored. */
  const LOAD_STEPS = [0, 20, 42, 62, 68, 74, 80, 92]; // the `progress` figure at which each step starts
  const LOAD_BEHIND = [0, 0, 0.38, 0.54, 0.56, 0.62, 0.86, 0.95]; // the part of one analysis behind each step, on made-up nights
  const LOAD_READ = { file: 0.2, mixed: 0.5, headband: 0.6 }; // the part of a load that reads the files
  /* Step 1 reads the files of the drop; each recording then has seven steps. */
  function loadStep(pct, i, n) {
    const k = Math.max(
      0,
      LOAD_STEPS.findLastIndex((from) => pct >= from)
    );
    const each = LOAD_STEPS.length - 1;
    return { k, at: k === 0 ? 1 : 1 + i * each + k, of: 1 + n * each };
  }
  /* The part of the whole load that is behind: the read, then each recording by the size of its text. */
  function loadShare(kind, read, k, i, sizes) {
    const reading = LOAD_READ[kind];
    if (!sizes.length) return reading * Math.min(1, read);
    const all = sizes.reduce((a, b) => a + b, 0);
    const before = sizes.slice(0, i).reduce((a, b) => a + b, 0);
    return reading + (1 - reading) * ((before + sizes[i] * LOAD_BEHIND[k]) / all);
  }
  /* Whole seconds left, or null: too little is behind to say, or the load is past its estimate. */
  function loadLeft(pace, mb, share, shareSec, goneSec) {
    const whole = Number.isFinite(pace) && pace > 0 ? pace * mb : share >= 0.08 ? shareSec / share : null;
    return whole !== null && whole > goneSec ? Math.ceil(whole - goneSec) : null;
  }
  const load = (() => {
    let seq = null, // the drop that the panel shows
      job = null,
      tick = 0;
    const el = (id) => document.getElementById(id);
    const put = (id, text) => {
      const n = el(id);
      if (n && n.textContent !== text) n.textContent = text;
    };
    const pace = {}; // seconds for each MB, by kind of load
    const now = () => performance.now() / 1000;
    const paint = () => {
      if (!job) return;
      const left = loadLeft(job.pace, job.mb, job.share, job.shareSec, now() - job.t0);
      put('ldLeft', left === null ? '' : 'About ' + left + ' s left');
      const st = loadStep(job.pct, job.i, Math.max(1, job.sizes.length));
      const ring = el('ldRing');
      if (ring) ring.style.setProperty('--ld-p', String((100 * (st.k === 0 ? job.read : st.at)) / st.of));
      put('ldAt', st.at + ' / ' + st.of);
      put('ldStep', job.msg + (st.k === 0 && job.read > 0 ? ' ' + Math.floor(100 * Math.min(1, job.read)) + ' %' : ''));
      put('ldWhich', job.sizes.length > 1 ? 'Recording ' + (job.i + 1) + ' of ' + job.sizes.length : '');
    };
    const mark = () => {
      const share = loadShare(job.kind, job.read, loadStep(job.pct, 0, 1).k, job.i, job.sizes);
      if (share > job.share) {
        job.share = share;
        job.shareSec = now() - job.t0;
      }
      paint();
    };
    const mine = (id) => job !== null && id === seq;
    return {
      begin(id, what) {
        const box = el('ovLoad');
        if (!box) return;
        seq = id;
        job = { ...what, pace: pace[what.kind], t0: now(), pct: 0, msg: '', read: 0, i: 0, sizes: [], share: 0, shareSec: 0 };
        const wait = '<div class="ld-wait"></div>';
        const loadHtml =
          `<div class="ov-tiles ld-sk">${'<div class="ov-tile ld-tile"><u></u><u></u><u></u></div>'.repeat(5)}</div>` +
          `<div class="ov-main"><div class="scope-card ld-main"><div class="ld-ring" id="ldRing" aria-hidden="true"><div class="ld-spin"></div><b id="ldAt"></b></div><div class="ld-t">Reading the recording, then its pulses, intervals and HRV</div><div class="ld-s" id="ldWhich"></div><div class="ld-s" id="ldStep"></div><div class="ld-s" id="ldLeft"></div><div class="ld-s">All of it runs on this device.</div></div><div class="card ld-sk ld-c">${wait}</div></div>` +
          `<div class="ov-panels ld-sk">${`<div class="card ld-c">${wait}</div>`.repeat(3)}</div>`;
        box.innerHTML = loadHtml;
        box.hidden = false;
        document.body.classList.add('is-loading');
        if (!document.body.classList.contains('has-data')) scrollTo(0, 0);
        clearInterval(tick);
        tick = setInterval(paint, 500);
        paint();
      },
      read(id, share) {
        if (!mine(id)) return;
        job.read = share;
        mark();
      },
      part(id, i, sizes) {
        if (!mine(id)) return;
        job.i = i;
        job.sizes = sizes;
      },
      step(pct, msg) {
        if (!job || !msg) return;
        job.pct = pct;
        job.msg = msg;
        mark();
      },
      /* `id` null ends every load: the page was cleared. Only a good load says something about the pace. */
      end(id, good) {
        if (!job || (id !== null && id !== seq)) return;
        const sec = now() - job.t0;
        if (good && sec > 1 && job.mb > 0) pace[job.kind] = sec / job.mb;
        clearInterval(tick);
        job = null;
        const box = el('ovLoad');
        box.hidden = true;
        box.textContent = '';
        document.body.classList.remove('is-loading');
      }
    };
  })();

  global.PPGUI = {
    load,
    loadStep,
    loadShare,
    loadLeft,
    PPGScope,
    limbShares,
    timeX,
    scopeHoles,
    lineChart,
    tachoPoints,
    epochPoints,
    poincare,
    medianPulseChart,
    ledRibbon,
    buildEnvelope,
    COLORS: C,
    sqTable,
    sqDriftPanels,
    SQ_ROWS: SQTable.SQ_ROWS,
    SQ_DRIFT_SERIES: SQTable.SQ_DRIFT_SERIES,
    SQ_LEDGER_ID: SQTable.SQ_LEDGER_ID
  };
})(window);

// ESM-MIGRATION: dual-mode re-export so ppgdex-app.js can `import { PPGUI }`; the IIFE still attaches
// window.PPGUI for classic consumers (classicify sheds this line for the vm/harness).
export const PPGUI = window.PPGUI;
