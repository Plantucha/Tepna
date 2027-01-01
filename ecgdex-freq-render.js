/*
 * ecgdex-freq-render.js: the picture "Heart rate variability by frequency" on the HR Variability page
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. The windows of this picture feed the picture and nothing else: no number, export or text
 * of the app takes a value from them. The window engine of the analysis makes them, with its own rules for
 * a refused window. It runs five times, each time one minute later, so there is one window for each minute.
 */
(() => {
  'use strict';
  const doc = document,
    $ = (id) => doc.getElementById(id),
    fin = Number.isFinite;
  const WIN = 300, // seconds of one window, as in the epochs of the analysis
    STEP = 60, // seconds between two windows
    SQI_FLOOR = 0.3, // `EC_SQI_FLOOR` of ecgdex-dsp.js; `same` below refuses the picture when the two differ
    F_MAX = 0.4, // Hz, the end of the high band
    DECADES = 5; // the color scale: 1 to 100,000 ms²/Hz
  const WHY = {
    'clock-seam': 'a step of the clock',
    'blanking-run': 'the sensor sent no real signal',
    'non-finite-samples': 'the signal holds samples that are not numbers',
    'no-beats': 'no beat found',
    'too-few-beats': 'too few beats',
    'low-sqi': 'low signal quality'
  };

  /** A window that the analysis refused for its samples. The engine reads beats, so it cannot see this. */
  const signalRefused = (e) => e.reason === 'blanking-run' || e.reason === 'non-finite-samples';

  /** The signal quality of each beat of `tt`, by its time in the list of all beats. */
  function qualityOf(r) {
    const t = r.times || [],
      q = r.sqi || [];
    let k = 0;
    return r.tt.map((x) => {
      while (k + 1 < t.length && Math.abs(t[k + 1] - x) <= Math.abs(t[k] - x)) k++;
      return Math.abs(t[k] - x) < 0.05 && fin(q[k]) ? q[k] : null;
    });
  }

  /** The windows that open at `shift` seconds after the grid of the analysis. */
  function pass(r, engine, q, shift) {
    const g = r.epochGrid || {},
      refused = [],
      psd = [],
      open = fin(g.startSec) ? g.startSec : 0, // with no grid of its own, the analysis opens at second 0
      seams = r.tt.filter((_, i) => r.nnSpansSeam && r.nnSpansSeam[i]);
    const rows = engine(r.nn, r.tt, WIN, q, r.nnSpansGap, seams, refused, [], SQI_FLOOR, { startSec: open + shift, endSec: g.endSec }, psd);
    return { rows, psd, refused };
  }

  /** The first pass must give the windows of the analysis. If not, the picture would show other windows. */
  function same(r, p) {
    const blank = new Set((r.epochsRefused || []).filter(signalRefused).map((e) => e.tMin));
    const key = (list, f) =>
      list
        .filter((e) => !blank.has(e.tMin))
        .map(f)
        .join();
    return (
      p.rows.length === p.psd.length &&
      key(p.rows, (e) => e.tMin + ':' + e.n) === key(r.epochs || [], (e) => e.tMin + ':' + e.n) &&
      key(p.refused, (e) => e.tMin + e.reason) === key(r.epochsRefused || [], (e) => e.tMin + e.reason)
    );
  }

  /** One entry for each minute: `{ sec, psd }` or `{ sec, reason }`, where `sec` is the start of the window.
      `{ reason }` alone, when the recording has no picture. */
  function columns(r, engine) {
    if (!r || !r.nn || !r.tt || r.tt.length < 2 || typeof engine !== 'function') return { reason: 'the recording has no beat intervals' };
    if (!(r.epochs || []).length) return { reason: 'no five-minute window of this recording has enough good beats' };
    const q = qualityOf(r),
      end = r.tt[r.tt.length - 1],
      out = [];
    const blank = (r.epochsRefused || []).filter(signalRefused).map((e) => ({ sec: e.tMin * 60, reason: e.reason }));
    for (let shift = 0; shift < WIN; shift += STEP) {
      const p = pass(r, engine, q, shift);
      if (p.rows.length !== p.psd.length || (shift === 0 && !same(r, p))) return { reason: 'the windows of the picture do not agree with the windows of the analysis' };
      p.rows.forEach((e, i) => out.push({ sec: e.tMin * 60, psd: p.psd[i] }));
      for (const e of p.refused) out.push({ sec: e.tMin * 60, reason: e.reason });
    }
    const list = out
      .filter((c) => c.sec + WIN <= end) // the last window of a pass can be shorter than five minutes
      .sort((a, b) => a.sec - b.sec)
      /* The analysis tells which of its windows hold a blanked stretch, but not where in the window. Each
         window that shares time with such a window is left out. */
      .map((c) => {
        const hit = blank.find((b) => b.sec < c.sec + WIN - 0.5 && c.sec < b.sec + WIN - 0.5);
        return hit ? { sec: c.sec, reason: hit.reason } : c;
      });
    if (!list.some((c) => c.psd)) return { reason: 'no full five-minute window of this recording has enough good beats' };
    return { list };
  }

  /** The place of a power on the color scale, from 0 to 1. Null above the limit that the beats set. */
  function shade(psd, f) {
    if (!psd || f > psd.nyquistHz) return null;
    const p = psd.p[Math.round((f - psd.fLoHz) / psd.stepHz)];
    return fin(p) ? Math.max(0, Math.min(1, Math.log10(p) / DECADES)) : null;
  }

  /** The refused minutes as stretches `{ a, b, reason }`, in seconds. A minute stands in the middle of its window. */
  function holes(list) {
    const out = [];
    for (const c of list) {
      if (!c.reason) continue;
      const a = c.sec + (WIN - STEP) / 2,
        last = out[out.length - 1];
      if (last && last.reason === c.reason && Math.abs(last.b - a) < 1) last.b = a + STEP;
      else out.push({ a, b: a + STEP, reason: c.reason });
    }
    return out;
  }

  const DARK = [
      [10, 14, 19],
      [12, 46, 66],
      [18, 92, 112],
      [40, 158, 160],
      [122, 220, 204],
      [232, 252, 240]
    ],
    LIGHT = [
      [247, 250, 252],
      [204, 228, 232],
      [134, 190, 200],
      [58, 140, 158],
      [20, 88, 116],
      [8, 42, 70]
    ];
  function mix(ramp, v) {
    const x = v * (ramp.length - 1),
      i = Math.min(ramp.length - 2, Math.floor(x));
    return ramp[i].map((a, k) => Math.round(a + (ramp[i + 1][k] - a) * (x - i)));
  }

  const ROWS = 160;
  /** Each picture is painted in both colors, and the style sheet shows the one of the page or of the paper. */
  function paint(host, list, from) {
    const cols = Math.round((list[list.length - 1].sec - from) / STEP) + 1;
    for (const [cls, ramp] of [
      ['fq-dark', DARK],
      ['fq-light', LIGHT]
    ]) {
      const cv = host.querySelector('.fq-map.' + cls),
        key = host.querySelector('.fq-ramp.' + cls);
      cv.width = cols;
      cv.height = ROWS;
      const c = cv.getContext('2d'),
        m = c.createImageData(cols, ROWS);
      for (const w of list) {
        const x = Math.round((w.sec - from) / STEP);
        for (let k = 0; k < ROWS; k++) {
          const v = shade(w.psd, ((k + 0.5) / ROWS) * F_MAX);
          if (v != null) m.data.set([...mix(ramp, v), 255], 4 * ((ROWS - 1 - k) * cols + x));
        }
      }
      c.putImageData(m, 0, 0);
      key.width = 256;
      key.height = 1;
      const kc = key.getContext('2d'),
        km = kc.createImageData(256, 1);
      for (let i = 0; i < 256; i++) km.data.set([...mix(ramp, i / 255), 255], 4 * i);
      kc.putImageData(km, 0, 0);
    }
  }

  const badge = (label) => (window.evBadge ? window.evBadge(label) : '');
  const sy = (f) => (100 * (1 - f / F_MAX)).toFixed(2);

  function html(r, got) {
    const { list } = got,
      from = list[0].sec + (WIN - STEP) / 2,
      to = list[list.length - 1].sec + (WIN + STEP) / 2,
      sx = (s) => ((100 * (s - from)) / (to - from)).toFixed(2);
    const gaps = holes(list),
      reasons = [...new Set(gaps.map((g) => WHY[g.reason] || 'the analysis refused the window'))],
      clock = window.ECGHrv ? window.ECGHrv.clockTicks(r.t0Ms, from, to, 1, 7) : null,
      ticks = clock || (window.ECGHrv && window.ECGHrv.clockTicks(0, from, to, 1, 7)) || [];
    const fast = list.some((c) => c.psd && c.psd.nyquistHz < F_MAX);
    const shown = list.filter((c) => c.psd).length;
    return (
      `<p class="hv-p">How strong each speed of change in the beat interval is. One column for each minute, from the five minutes around it.</p>` +
      `<div class="fq"><div class="fq-y">${[0.04, 0.15, 0.4].map((f) => `<span style="top:${sy(f)}%">${f.toFixed(2)}</span>`).join('')}</div>` +
      `<div class="fq-box" role="img" aria-label="Power by frequency from 0 to 0.4 Hz over the recording, ${shown} of ${list.length} minutes drawn">` +
      `<canvas data-plain class="fq-map fq-dark"></canvas><canvas data-plain class="fq-map fq-light"></canvas>` +
      gaps.map((g) => `<i class="fq-gap" style="left:${sx(g.a)}%;width:${(sx(g.b) - sx(g.a)).toFixed(2)}%"></i>`).join('') +
      [0.04, 0.15].map((f) => `<i class="fq-line" style="top:${sy(f)}%"></i>`).join('') +
      `</div><div class="fq-b">` +
      [
        ['HF power', 'High band', 0.275],
        ['LF power', 'Low band', 0.095],
        ['VLF power', 'Very low band', 0.02]
      ]
        .map(([label, name, f]) => `<span style="top:${sy(f)}%">${name} ${badge(label)}</span>`)
        .join('') +
      `</div><div class="fq-x">${ticks.map((t) => `<span style="left:${sx(t.x)}%">${t.label}</span>`).join('')}</div></div>` +
      `<div class="hv-key"><span>Across: ${clock ? 'time of day' : 'hours and minutes from the first sample'}. Up: frequency in Hz.</span>` +
      `<span class="fq-k">1 or less <canvas data-plain class="fq-ramp fq-dark"></canvas><canvas data-plain class="fq-ramp fq-light"></canvas> 100,000 or more, in ms² per Hz, log scale</span>` +
      (gaps.length ? `<span><i class="h"></i>left out: ${reasons.join(', ')}</span>` : '') +
      `</div><p class="hv-p">${shown} of ${list.length} minutes have a column.${fast ? ' The empty part at the top is above half the heart rate, and the beats show nothing there.' : ''} A column beside a gap can hold less than five minutes of beats. No number of the app comes from this picture. The evidence word beside a band is the grade of its power number.</p>`
    );
  }

  let R = null,
    done = null;
  /** Called when the card is near the screen, and before a print. One recording is drawn one time. */
  function draw() {
    const host = $('hvFreqBody');
    if (!host || !R || done === R) return;
    done = R;
    const got = columns(R, window.ECGDSP && window.ECGDSP.epochEngine);
    if (!got.list) {
      host.innerHTML = `<p class="hv-p">There is no picture: ${got.reason}.</p>`;
      return;
    }
    host.innerHTML = html(R, got);
    paint(host, got.list, got.list[0].sec);
  }
  const near = typeof IntersectionObserver === 'function' ? new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && setTimeout(draw, 30), { rootMargin: '300px' }) : null;

  /** Called by `renderOverview` for each recording that the page shows. */
  function render(scope) {
    const host = $('hvFreqBody');
    if (!host) return;
    if (R === scope.data && done === R) return;
    R = scope.data;
    done = null;
    host.innerHTML = '<p class="hv-p">The app draws this picture when you open this part of the page.</p>';
    if (!near) return draw();
    near.disconnect();
    near.observe(host);
  }
  if (window.addEventListener)
    window.addEventListener('beforeprint', () => {
      if (document.body.dataset.mode === 'research') draw();
    });

  window.ECGFreq = { WIN, STEP, SQI_FLOOR, F_MAX, WHY, qualityOf, pass, same, columns, shade, holes, mix, html, draw, render };
})();
