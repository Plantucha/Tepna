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

  const C = { teal: '#3DE0D0', blue: '#58A6FF', green: '#39D98A', amber: '#FFB84D', red: '#FF6B7A', purple: '#a78bfa', grid: 'rgba(255,255,255,.07)', axis: 'rgba(255,255,255,.14)', dim: '#6F8096' };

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

  // ════════════════════════════════════════════════════════════════════════
  //  ECGScope — interactive canvas
  // ════════════════════════════════════════════════════════════════════════
  class ECGScope {
    constructor(canvas, mini) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.mini = mini;
      this.mctx = mini ? mini.getContext('2d') : null;
      this.data = null;
      this.view = { start: 0, span: 0 }; // sample-domain viewport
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
      // default view: first ~10 s (or whole if short)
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
      const padL = 4 * dpr,
        padR = 4 * dpr,
        padT = 6 * dpr,
        padB = 18 * dpr;
      const plotW = W - padL - padR,
        plotH = H - padT - padB;
      const { start, span } = this.view;
      const samplesPerPx = (span / plotW) * dpr;
      const f = this._pickLevel(samplesPerPx);
      const vs = this._viewScale(start, span, f);
      const sy = (v) => padT + ((vs.hi - v) / (vs.hi - vs.lo)) * plotH;

      // baseline grid (major every 0.2 s on the time axis at this zoom)
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      const secStart = start / this.fs,
        secSpan = span / this.fs;
      const tick = scopeAxisTick(secSpan);
      ctx.fillStyle = C.dim;
      ctx.font = 10 * dpr + 'px IBM Plex Mono, monospace';
      ctx.textAlign = 'center';
      for (let t = Math.ceil(secStart / tick) * tick; t < secStart + secSpan; t += tick) {
        const x = padL + ((t - secStart) / secSpan) * plotW;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
        ctx.fillText(scopeAxisLabel(t, secSpan), x, H - 5 * dpr);
      }
      /* …and the axis names an assumed rate once, at its right edge. One marker, not one per tick:
         the statement is about the whole axis. */
      if (this.fsSource === 'assumed') {
        ctx.textAlign = 'right';
        ctx.fillStyle = C.amber;
        ctx.fillText('⚠ seconds from an assumed ' + this.fs + ' Hz', padL + plotW, H - 5 * dpr);
        ctx.textAlign = 'center';
        ctx.fillStyle = C.dim;
      }

      // ── greyed SQI-excluded spans ──
      if (this.sqi.length && this.times.length) {
        ctx.fillStyle = 'rgba(255,107,122,.10)';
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
          ctx.fillStyle = 'rgba(148,163,184,.22)';
          ctx.fillRect(x0, padT, x1 - x0, plotH);
          /* The label is the point of the span, not decoration: the shading alone reads as a
             quality tint, and this strip's other tint means low beat quality — a different
             sentence. Drawn only where the span is wide enough to hold the words. */
          if (x1 - x0 > 96 * dpr) {
            ctx.save();
            ctx.fillStyle = C.dim;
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
      ctx.strokeStyle = C.teal;
      ctx.lineWidth = 1 * dpr;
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
          const x = padL + ((ps - start) / span) * plotW;
          const good = !this.sqi.length || this.sqi[k] >= 0.3;
          const typ = this.types ? this.types[k] : 'N';
          let col = good ? C.amber : C.red;
          if (typ === 'V')
            col = C.purple; // PVC
          else if (typ === 'S') col = C.blue; // PAC
          const yTop = sy(this.data.int16[Math.round(ps)] || 0) - 6 * dpr;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(x, yTop, (typ === 'N' ? 2.4 : 3.2) * dpr, 0, 2 * Math.PI);
          ctx.fill();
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
            ctx.font = 9 * dpr + 'px IBM Plex Mono, monospace';
            ctx.textAlign = 'center';
            ctx.fillText(_mark, x, yTop - 5 * dpr);
          }
        }
      }
      ctx.restore();
    }

    drawMini() {
      if (!this.mctx) return;
      const ctx = this.mctx,
        W = this.mini.width,
        H = this.mini.height;
      ctx.clearRect(0, 0, W, H);
      const env = this.pyr[4096] || this.pyr[512];
      if (!env) return;
      const sy = (v) => 2 + ((this.yHi - v) / (this.yHi - this.yLo)) * (H - 4);
      ctx.strokeStyle = 'rgba(61,224,208,.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const nB = env.mins.length;
      for (let px = 0; px < W; px++) {
        const b = Math.floor((px / W) * nB);
        ctx.moveTo(px, sy(env.maxs[b]));
        ctx.lineTo(px, sy(env.mins[b]));
      }
      ctx.stroke();
      // viewport rect
      const x0 = (this.view.start / this.N) * W,
        x1 = ((this.view.start + this.view.span) / this.N) * W;
      ctx.fillStyle = 'rgba(88,166,255,.18)';
      ctx.fillRect(x0, 0, Math.max(2, x1 - x0), H);
      ctx.strokeStyle = C.blue;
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
    }

    _bindEvents() {
      const cv = this.canvas;
      cv.addEventListener(
        'wheel',
        (e) => {
          if (!this.data) return;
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
        if (!drag || !this.data) return;
        const r = cv.getBoundingClientRect();
        const dPx = e.clientX - drag.x;
        const dSamp = (-dPx / r.width) * this.view.span;
        let start = Math.max(0, Math.min(this.N - this.view.span, drag.start + dSamp));
        this.view.start = start;
        this.draw();
        this.drawMini();
        this._emit();
      });
      const end = (e) => {
        drag = null;
        cv.style.cursor = 'grab';
      };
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

  /* The confidence filter compares each minute with the record itself. When much of the record is noise, it
     has too little clean signal to compare with. The sentence says what can stay, not that the rate is wrong. */
  function lowQualityNote(low) {
    if (low !== true) return '';
    return 'The beat quality is low in one third of this recording or more. The filter that removes wrong seconds compares each part with the rest of the recording, so wrong seconds can stay in the line. ';
  }

  /* THE HOURS UNDER THE CVHR INDEX, OR WHY THERE IS NO INDEX (Tern #22819). Less coverage annotates
     (owner, 2026-09-17), so each place that prints the index prints this text beside it. A cause
     that has no sentence here goes out as it is, never as silence. */
  function cvhrHoursText(cvhr) {
    if (!cvhr) return 'no index: the screen has no answer';
    const h = (sec) => (sec / 3600).toFixed(1) + ' h';
    const known = Number.isFinite(cvhr.denomSec) && Number.isFinite(cvhr.baseSec);
    if (Number.isFinite(cvhr.index)) return known ? `over ${h(cvhr.denomSec)} of the ${h(cvhr.baseSec)} with beats` : 'hours not recorded';
    const why = String(cvhr.reason || '');
    if (why === 'cvhr-exclusion-covers-most-of-span')
      return known && cvhr.baseSec > 0 ? `no index: only ${h(cvhr.denomSec)} of the ${h(cvhr.baseSec)} with beats can be used` : 'no index: no time with beats';
    if (why === 'implausible-span') return 'no index: the time span of the recording is not plausible';
    if (/^\d+ beats < 60$/.test(why)) return `no index: ${why.split(' ')[0]} beats, and 60 are necessary`;
    return why ? 'no index: ' + why.replace(/&/g, '&amp;').replace(/</g, '&lt;') : 'no index: no cause is recorded';
  }

  /* Ibis F2 (Tern #22613) — THE CVHR LINE IS THINNED TO ONE POINT IN `step` SECONDS. It read one
     second and none of the others, so a removed part shorter than `step` could fall between two
     points and the line ran across it. A point is now a gap when any second of its window is absent.
     The drawn value stays the first second of the window. */
  function thinSeries(series, maxPts) {
    const step = Math.max(1, Math.floor(series.length / maxPts));
    const pts = [];
    for (let i = 0; i < series.length; i += step) {
      let y = series[i];
      for (let k = i; k < Math.min(series.length, i + step); k++) if (!Number.isFinite(series[k])) y = null;
      pts.push({ x: i / 60, y });
    }
    return pts;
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
      .map((e) => ({ x: e.tMin, rm: e.rmssd, hr: e.hr }))
      .concat(ref.map((e) => ({ x: e.tMin, rm: null, hr: null })))
      .sort((a, b) => a.x - b.x);
    const byReason = {};
    for (const e of ref) byReason[e.reason] = (byReason[e.reason] || 0) + 1; // absence-ok: a tally starts at zero occurrences, and no reason key exists until one is counted
    return {
      rm: merged.map((p) => ({ x: p.x, y: p.rm })),
      hr: merged.map((p) => ({ x: p.x, y: p.hr })),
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
     `winMin` is the trend's own window length; the half-minute slack covers the one-decimal stamp. */
  function qtcTrendPoints(trend, winMin) {
    const w = winMin > 0 ? winMin : 15;
    return breakPoints(
      (trend || []).map((p) => ({ x: p.tMin, y: p.qtc })),
      w + 0.5
    );
  }

  /* ── ∅ A TREND LINE BREAKS WHERE ITS LIST LEFT A WINDOW OUT ──
     A list that holds only the measured windows has no row for the others, so a line through the
     list runs across them. This puts one null between two neighbours whose step on `x` is more than
     `maxStep`, in the unit of `x`. The caller states the step of its own windows. */
  function breakPoints(pts, maxStep) {
    const out = [];
    for (let i = 0; i < (pts ? pts.length : 0); i++) {
      if (i > 0 && pts[i].x - pts[i - 1].x > maxStep) out.push({ x: (pts[i].x + pts[i - 1].x) / 2, y: null });
      out.push(pts[i]);
    }
    return out;
  }

  /* The motion trace leaves out a bin with no sample and does not publish its bin length. Each stamp
     is on the grid of the bins, so the smallest step between two neighbours is that length. */
  function motionPoints(series) {
    const s = series || [];
    let step = Infinity;
    for (let i = 1; i < s.length; i++) step = Math.min(step, s[i].x - s[i - 1].x);
    return breakPoints(s, step * 1.5);
  }

  /* ── ∅ THE TACHOGRAM BREAKS WHERE NO BEAT WAS FOUND ──
     The card shows each n-th beat, so a hole must be found on the full series: between two shown
     beats of a long record the clock always steps by many seconds. A step of more than `maxGapSec`
     between two neighbours is a hole (`GAP_S` in ecgdex-dsp.js, where `buildNN` counts a dropout by
     the same rule). The count of beats starts again after a hole, so a short stretch between two holes
     still shows. `noInterval[i]` is 1 where the value at `i` is not the interval between two beats;
     that value is not drawn, and the next beat takes its place. `x` is in minutes. */
  function tachogramPoints(tt, nn, noInterval, maxShown, maxGapSec) {
    const n = nn ? nn.length : 0,
      step = Math.max(1, Math.floor(n / maxShown)),
      pts = [];
    let next = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0 && tt[i] - tt[i - 1] > maxGapSec) {
        if (pts.length && pts[pts.length - 1].y != null) pts.push({ x: (tt[i] + tt[i - 1]) / 120, y: null });
        next = i;
      }
      if (i < next || (noInterval && noInterval[i])) continue;
      pts.push({ x: tt[i] / 60, y: nn[i] });
      next = i + step;
    }
    return pts;
  }

  function lineChart(pts, color, opts) {
    opts = opts || {};
    const W = opts.W || 680,
      H = opts.H || 150,
      P = { l: opts.yfmt ? 62 : 46, r: 14, t: 14, b: 24 },
      n = pts.length;
    if (!n) return '';
    let ymn = opts.ymn != null ? opts.ymn : Infinity,
      ymx = opts.ymx != null ? opts.ymx : -Infinity,
      xmn = Infinity,
      xmx = -Infinity;
    /* §∅ — A NULL IS A GAP, NOT A ZERO. Absent samples now reach this helper (the CVHR series marks
       the seconds inside a beat dropout), and every arm below had to learn it at once: `null < ymn`
       coerces to `0 < ymn` and would drag the domain to zero, and `sy(null)` renders the literal
       `LNaN NaN` into the path, which silently voids the whole SVG. Non-finite points are excluded
       from the domain and BREAK the path, so a dropout draws as a gap rather than as a straight line
       ruled across it — a line between two real samples an hour apart is a claim about the hour. */
    let anyY = false;
    for (const p of pts) {
      if (Number.isFinite(p.y)) {
        anyY = true;
        if (opts.ymn == null && p.y < ymn) ymn = p.y;
        if (opts.ymx == null && p.y > ymx) ymx = p.y;
      }
      if (p.x < xmn) xmn = p.x;
      if (p.x > xmx) xmx = p.x;
    }
    if (!anyY) return '';
    if (ymx === ymn) ymx = ymn + 1;
    if (xmx === xmn) xmx = xmn + 1;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn)) * (W - P.l - P.r);
    const sy = (y) => H - P.b - ((y - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    /* One subpath per CONTIGUOUS run of finite samples — the line lifts across a gap and the area
       fill closes at the gap's edges instead of spanning it. */
    const runs = [];
    let cur = [];
    for (const p of pts) {
      if (Number.isFinite(p.y)) cur.push(p);
      else if (cur.length) {
        runs.push(cur);
        cur = [];
      }
    }
    if (cur.length) runs.push(cur);
    const line = runs.map((r) => r.map((p, k) => (k ? 'L' : 'M') + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1)).join(' ')).join(' ');
    /* ∅ — A LONE MEASURED POINT BETWEEN TWO GAPS IS STILL A MEASUREMENT. A one-point run gives the
       path a bare `M x y`, which draws nothing, so the point disappeared with the gaps beside it.
       Each one-point run is drawn as a dot. */
    const dots = runs
      .filter((r) => r.length === 1)
      .map((r) => `<circle class="lc-dot" cx="${sx(r[0].x).toFixed(1)}" cy="${sy(r[0].y).toFixed(1)}" r="1.8" fill="${color}"/>`)
      .join('');
    const area = runs
      .map((r) => `M${sx(r[0].x).toFixed(1)} ${H - P.b} ` + r.map((p) => 'L' + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1)).join(' ') + ` L${sx(r[r.length - 1].x).toFixed(1)} ${H - P.b} Z`)
      .join(' ');
    const xt = [];
    const xstep = (xmx - xmn) / 5;
    for (let i = 0; i <= 5; i++) xt.push(xmn + i * xstep);
    const med = opts.med;
    const marks = (opts.marks || []).map((m) => `<line x1="${sx(m).toFixed(1)}" y1="${P.t}" x2="${sx(m).toFixed(1)}" y2="${H - P.b}" stroke="${C.red}" stroke-width="1" opacity=".5"/>`).join('');
    const gid = 'g' + Math.random().toString(36).slice(2, 7);
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" style="width:100%;height:auto">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${color}" stop-opacity=".22"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${C.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${C.axis}"/>
    ${med != null ? `<line x1="${P.l}" y1="${sy(med).toFixed(1)}" x2="${W - P.r}" y2="${sy(med).toFixed(1)}" stroke="${color}" stroke-dasharray="4 4" opacity=".5"/>` : ''}
    <text x="${P.l - 6}" y="${(sy(ymx) + 4).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${opts.yfmt ? opts.yfmt(ymx) : ymx.toFixed(0)}</text>
    <text x="${P.l - 6}" y="${(sy(ymn) + 4).toFixed(1)}" fill="${C.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${opts.yfmt ? opts.yfmt(ymn) : ymn.toFixed(0)}</text>
    ${xt.map((x) => `<text x="${sx(x).toFixed(1)}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${opts.xfmt ? opts.xfmt(x) : x.toFixed(0)}</text>`).join('')}
    ${marks}
    <path d="${area}" fill="url(#${gid})"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>
    ${dots}
  </svg>`;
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
  function hypnogram(stages, epochMin) {
    const W = 680,
      H = 160,
      P = { l: 54, r: 14, t: 14, b: 24 };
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
      segs = '';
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
    return `<svg viewBox="0 0 ${W} ${H}" role="img" style="width:100%;height:auto">
    ${lvls.map((l, i) => `<text x="${P.l - 8}" y="${(sy(i) + 3).toFixed(1)}" fill="${C.dim}" font-size="9.5" text-anchor="end" font-family="IBM Plex Mono,monospace">${l}</text><line x1="${P.l}" y1="${sy(i).toFixed(1)}" x2="${W - P.r}" y2="${sy(i).toFixed(1)}" stroke="${C.grid}"/>`).join('')}
    <path d="${path}" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="1"/>
    ${segs}
    ${[0, 0.25, 0.5, 0.75, 1]
      .map((f) => {
        const x = xmn + f * (xmx - xmn);
        return `<text x="${sx(x).toFixed(1)}" y="${H - 7}" fill="${C.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${(x / 60).toFixed(1)}h</text>`;
      })
      .join('')}
  </svg>`;
  }

  // small array helpers (avoid spread on huge arrays)
  function arrMinL(a) {
    let m = Infinity;
    for (let i = 0; i < a.length; i++) if (a[i] < m) m = a[i];
    return m;
  }
  function arrMaxL(a) {
    let m = -Infinity;
    for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
    return m;
  }
  function meanL(a) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }

  // median-beat with delineation markers (P-QRS-T intervals)
  function medianBeatChart(mb, del) {
    const W = 680,
      H = 260,
      P = { l: 48, r: 16, t: 18, b: 30 };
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
    const dot = (i, col) => `<circle cx="${sx(i).toFixed(1)}" cy="${sy(beat[Math.round(i)] || B).toFixed(1)}" r="2.6" fill="${col}"/>`;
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
    ${dot(m.R, C.teal)}${dot(m.Tpk, C.amber)}
    <path d="${path}" fill="none" stroke="${C.teal}" stroke-width="1.8" stroke-linejoin="round"/>
    ${del.pr != null ? span(m.Pon, m.Qon, C.purple, 'PR ' + del.pr + 'ms', 14) : ''}
    ${span(m.Qon, m.Joff, C.blue, 'QRS ' + del.qrsDur + 'ms' + (del.qrsSaturated ? ' (saturated)' : ''), 26)}
    ${del.qt != null ? span(m.Qon, m.Tend, C.amber, 'QT ' + del.qt + 'ms', 38) : ''}
  </svg><div class="mb-key" style="display:flex;flex-wrap:wrap;gap:12px;font-size:11px;color:var(--text2);margin-top:4px">${del.pr != null ? `<span>${evBadge('PR interval')}PR interval</span>` : ''}<span>${evBadge('QRS duration')}QRS duration</span>${del.qt != null ? `<span>${evBadge('QT')}QT</span>` : ''}</div>`;
  }

  // §RN render-harness: the two ECGScope axis helpers are exposed so the node lane can pin the
  // surfaced tick spacing and label text without a canvas shim (see the note above their definitions).
  /* THE SIGNAL-QUALITY TABLE LIVES IN `sq-table.js` (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4). This
     node piloted it and held every generic part inside these two files; the second adopter moves
     those parts to the spine, so two nodes read one declaration. The three hooks below are the
     node facts the table cannot know: the badge resolver, the chart and the palette. The names
     stay on `ECGUI`, because the suite legs and the app read them there. */
  var _SQ_UI = SQTable.makeTable({ badge: evBadge, lineChart: lineChart, colors: C });
  var sqTable = _SQ_UI.sqTable,
    sqDriftPanels = _SQ_UI.sqDriftPanels;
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

  global.ECGUI = {
    ECGScope,
    qtcSev,
    qtcShortNote,
    correctionCause,
    beatMarkLabel,
    epochSeries,
    thinSeries,
    lowQualityNote,
    cvhrHoursText,
    lineChart,
    qtcTrendPoints,
    breakPoints,
    motionPoints,
    tachogramPoints,
    poincare,
    hypnogram,
    medianBeatChart,
    buildEnvelope,
    scopeAxisTick,
    scopeAxisLabel,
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
