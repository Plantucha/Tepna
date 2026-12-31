/*
 * pulsedex-look-render.js: the pages of PulseDex
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file reads the finished result of the app and calculates no health number. An absent
 * value stays a gap with its reason. Exposes window.PulseLook, and each renderer of the app calls its part.
 */
(() => {
  'use strict';
  const doc = document,
    body = doc.body;
  const $ = (id) => doc.getElementById(id);

  /* THE STATE OF THE PAGE. The app shows its progress bar and its export buttons, and the shell reads two classes
     on <body>. This part copies the first into the second, so the app file stays as it is. */
  let N = null; // the finished result that the pages show
  let madeUp = false; // a recording of the example generator is open. Only Clear all removes a recording.
  /* A drop of many files shows one recording and holds the others, and no draw names those. So the mark also reads the
     names of the files that the reader gives. */
  const MADE = /^RR_synthetic_/;
  const given = (files) => {
    if ([...(files || [])].some((f) => MADE.test(f.name || ''))) madeUp = true;
    state();
  };
  doc.addEventListener('change', (e) => e.target && e.target.id === 'rawInput' && given(e.target.files), true);
  doc.addEventListener('drop', (e) => e.target && e.target.closest && e.target.closest('#rawZone') && given(e.dataTransfer && e.dataTransfer.files), true);
  const prog = $('prog'),
    bar = $('exportBar');
  function state() {
    const review = $('pulseReviewCard');
    const load = $('dxLoad'); // the ring of a load sets the same class, and it stays until the load ends
    body.classList.toggle('is-loading', (!!prog && prog.classList.contains('show')) || (!!load && !load.hidden));
    const open = !!(review && review.childNodes.length && review.style.display !== 'none');
    body.classList.toggle('has-data', (!!bar && bar.classList.contains('show')) || open);
    // An opened export with no recording behind it: the blocks of a recording are empty then, so they do not show.
    body.classList.toggle('px-review', open && !N);
    /* The menu and the paper name made-up data. One made-up file is enough, and the mark goes when the last one goes. */
    body.dataset.source = madeUp ? 'synthetic' : '';
  }
  const watch = new MutationObserver(state);
  for (const el of [prog, bar]) if (el) watch.observe(el, { attributes: true, attributeFilter: ['class'] });
  const main = doc.querySelector('main');
  if (main) watch.observe(main, { childList: true });
  state();

  // ── the parts that each chart uses ──────────────────────────────────────
  const { hatchDef, hatchRect } = window.DexParts,
    { create, clock, reasonText } = window.DexTimeline;
  const fin = Number.isFinite,
    WIN = 300;
  /* The app reads a recording in windows of 5 minutes. These are the reasons that a window has no value. */
  const WORDS = {
    'no-beats': 'no beats',
    'short-window': 'too few beats',
    'clock-seam': 'the clock jumps here',
    'ectopic-run': 'a long run of corrected beats',
    'irregular-rhythm': 'the rhythm is too irregular',
    'premature-beats': 'an early beat stands beside each pair',
    'no-spectrum': 'no frequency result',
    'no-window': 'no full window'
  };
  const why = (code) => reasonText(WORDS, code);
  const badge = (label) => (typeof window.evBadge === 'function' ? window.evBadge(label) : '');
  const phone = () => typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches;
  const wide = () => (phone() ? 360 : 640);
  const minus = (v) => String(v).replace('-', '−');
  const put = (id, html) => {
    const el = $(id);
    if (el) el.innerHTML = html;
  };
  const svg = (w, h, inner, name) => `<svg class="px-svg" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${name}">${inner}</svg>`;
  /** A card with a chart. `label` is the registry name that grades what the chart draws. */
  const card = (id, title, label, foot) =>
    `<div class="card"><div class="card-h">${title} ${label ? badge(label) : ''}</div><div id="${id}"></div>${foot ? `<p class="tl-foot">${foot}</p>` : ''}</div>`;
  const row = (name, label, text) => `<div class="px-row"><span>${name} ${label ? badge(label) : ''}</span><b>${text}</b></div>`;
  const NO_BEATS = '<p class="tl-foot">The beat intervals of this recording are not in memory.</p>';

  function extent(list) {
    let lo = Infinity,
      hi = -Infinity;
    for (const v of list) {
      if (!fin(v)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return hi >= lo ? [lo, hi] : null;
  }
  /** Round numbers between two values, five at the most. */
  function nice(lo, hi) {
    const step = [0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find((x) => (hi - lo) / x <= 4) || 50000;
    const out = [];
    for (let k = Math.ceil(lo / step); k * step <= hi; k++) out.push(+(k * step).toFixed(2));
    return out;
  }

  // ── the recording that the pages show ───────────────────────────────────
  function read(r) {
    const tr = window.PulseDex._bare.pdTrendSeries(r),
      rows = [],
      more = new Map((r.windows || []).map((w) => [w.tMin, w])),
      total = r.durMin * 60;
    for (const t of tr ? tr.rows : []) {
      const w = more.get(t.tMin) || {};
      rows.push({
        a: Math.round(t.tMin * 60),
        reason: t.reason,
        pairReason: w.diffReason || null,
        rmssd: t.rmssd,
        hr: t.hr,
        lf: t.lf,
        hf: t.hf,
        lfhf: t.lfhf,
        resp: t.respRate,
        sdnn: w.sdnn ?? null,
        pnn: w.pnn ?? null,
        rep: w.replacedPct ?? null,
        nRep: w.nReplaced ?? null,
        beats: w.beats ?? null
      });
    }
    const s = r._series,
      vals = s && Array.isArray(s.vals) ? s.vals : null;
    return { r, rows, total, t0: r.t0Ms ?? null, published: tr ? tr.published : null, vals, t: vals ? window.PulseDex._bare.beatTimes(vals, s.tsMs) : null };
  }
  const PAIR = ['rmssd', 'pnn'],
    SPEC = ['lf', 'hf', 'lfhf', 'resp'];
  /** The stretches where one value is absent, each with its reason. Neighbours with one reason are one stretch. */
  function absent(key) {
    const out = [];
    for (let a = 0; a < N.total; a += WIN) {
      const w = N.rows.find((x) => x.a === a);
      if (w && fin(w[key])) continue;
      const reason = !w ? 'no-window' : w.reason || (PAIR.includes(key) && w.pairReason) || (SPEC.includes(key) ? 'no-spectrum' : 'no-window');
      const last = out[out.length - 1],
        b = Math.min(N.total, a + WIN);
      if (last && last.b === a && last.reason === reason) last.b = b;
      else out.push({ a, b, reason });
    }
    return out;
  }
  const hm = (sec) => clock(N.t0, sec);
  /** The hour labels of a chart of the whole recording. */
  function hours(X, y, w) {
    const most = w < 500 ? 4 : 7,
      step = [300, 600, 1800, 3600, 7200, 14400, 28800].find((x) => N.total / x <= most) || 43200,
      off = N.t0 == null ? 0 : (N.t0 / 1000) % 86400;
    let h = '';
    for (let k = Math.ceil(off / step); k * step - off < N.total; k++) {
      const x = X(k * step - off);
      if (x > 56 && x < w - 24) h += `<text x="${x.toFixed(1)}" y="${y}" text-anchor="middle">${hm(k * step - off)}</text>`;
    }
    return h;
  }
  /** One hatch for each gap of a chart, with each reason in its tip. */
  function holes(id, key, X, y0, y1) {
    const runs = [];
    for (const g of absent(key)) {
      const last = runs[runs.length - 1];
      if (last && last.b === g.a) {
        last.b = g.b;
        last.why.add(why(g.reason));
      } else runs.push({ a: g.a, b: g.b, why: new Set([why(g.reason)]) });
    }
    return runs.length ? hatchDef(id) + runs.map((g) => hatchRect(id, X(g.a), X(g.b), y0, y1, 'no value: ' + [...g.why].join(', '))).join('') : '';
  }
  const gridY = (lo, hi, Y, w) =>
    nice(lo, hi)
      .map((y) => `<path d="M44 ${Y(y).toFixed(1)}H${w - 10}" opacity=".5"/><text x="38" y="${(Y(y) + 4).toFixed(1)}" text-anchor="end">${minus(y)}</text>`)
      .join('');

  /** One value for each window over the recording. `mid` is the value of the card, and it is the dashed line. */
  function series(id, key, name, opt) {
    const { mid = null, col = '', bars = false } = opt || {},
      W = wide(),
      H = 190,
      e = extent(N.rows.map((x) => x[key]).concat(fin(mid) ? [mid] : []));
    if (!e || !N.rows.some((x) => fin(x[key]))) return put(id, `<p class="tl-foot">No window of this recording has a value: ${[...new Set(absent(key).map((g) => why(g.reason)))].join(', ')}.</p>`);
    const span = Math.max(e[1] - e[0], Math.abs(e[1]) * 0.04, 0.01),
      mean = (e[0] + e[1]) / 2,
      lo = bars ? 0 : mean - span * 0.58,
      hi = bars ? Math.max(e[1] * 1.08, 0.5) : mean + span * 0.58,
      X = (s) => 44 + (s / N.total) * (W - 54),
      Y = (y) => 10 + ((hi - y) / (hi - lo)) * (H - 36);
    let d = '',
      prev = null,
      marks = '';
    for (const x of N.rows) {
      const y = x[key];
      if (!fin(y)) {
        prev = null;
        continue;
      }
      if (bars) {
        marks += `<rect class="${col}" x="${X(x.a).toFixed(1)}" y="${Y(y).toFixed(1)}" width="${Math.max(1, (WIN / N.total) * (W - 54) - 1.5).toFixed(1)}" height="${(Y(0) - Y(y)).toFixed(1)}"/>`;
        continue;
      }
      const joined = prev != null && x.a - prev === WIN;
      d += (joined ? 'L' : 'M') + X(x.a + WIN / 2).toFixed(1) + ' ' + Y(y).toFixed(1);
      const next = N.rows.find((q) => q.a === x.a + WIN);
      if (!joined && !(next && fin(next[key]))) marks += `<circle class="${col}" style="opacity:1" r="2" cx="${X(x.a + WIN / 2).toFixed(1)}" cy="${Y(y).toFixed(1)}"/>`;
      prev = x.a;
    }
    put(
      id,
      svg(
        W,
        H,
        gridY(lo, hi, Y, W) +
          holes(id, key, X, 10, H - 26) +
          (fin(mid) ? `<path class="mid" d="M44 ${Y(mid).toFixed(1)}H${W - 10}"/>` : '') +
          marks +
          (d ? `<path class="ln ${col}" d="${d}"/>` : '') +
          hours(X, H - 6, W),
        name + ' over the recording'
      )
    );
  }

  /** How many values stand in each step. Past 80 steps the chart holds the middle 99.8 %, and it says how many are outside. */
  function hist(id, list, step, name, share) {
    const ok = list.filter(fin).sort((a, b) => a - b),
      w = 430,
      H = 190;
    if (!ok.length) return put(id, NO_BEATS);
    const bin = (v) => Math.floor(v / step);
    let lo = bin(ok[0]),
      hi = bin(ok[ok.length - 1]);
    if (hi - lo > 80) {
      lo = bin(ok[Math.floor(ok.length * 0.001)]);
      hi = Math.min(lo + 80, bin(ok[Math.ceil(ok.length * 0.999) - 1]));
    }
    const n = hi - lo + 1,
      count = new Array(n).fill(0); // absence-ok: a count of the values in each step
    let out = 0;
    for (const v of ok) {
      const k = bin(v) - lo;
      if (k >= 0 && k < n) count[k]++;
      else out++;
    }
    const top = extent(count)[1],
      bw = (w - 54) / n,
      every = Math.max(1, Math.ceil(n / 8));
    let h = `<path d="M44 ${H - 26}H${w - 8}"/><text x="38" y="20" text-anchor="end">${share ? ((top / ok.length) * 100).toFixed(top / ok.length < 0.1 ? 1 : 0) + ' %' : top}</text><text x="38" y="${H - 26}" text-anchor="end">0</text>`;
    count.forEach((c, i) => {
      const y = (c / top) * (H - 42),
        x = 44 + i * bw;
      if (c) h += `<rect x="${x.toFixed(1)}" y="${(H - 26 - y).toFixed(1)}" width="${Math.max(1, bw - (bw > 6 ? 2 : 0.6)).toFixed(1)}" height="${y.toFixed(1)}"/>`;
      if (i % every === 0 && x < w - 48) h += `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle">${minus((lo + i) * step)}</text>`;
    });
    put(
      id,
      svg(w, H, h + `<text x="${w - 8}" y="${H - 8}" text-anchor="end">ms</text>`, name) +
        (out
          ? `<p class="tl-foot">${out.toLocaleString('en-US')} of ${ok.length.toLocaleString('en-US')} values are outside this chart: the range is ${minus(ok[0])} to ${minus(ok[ok.length - 1])} ms.</p>`
          : '')
    );
  }

  /** Dots on two equal axes with the line where both values are equal. */
  function cloud(id, pts, H, W, name, opt) {
    const { rad = 1.3, cls = '', extra = null } = opt || {},
      e = extent(pts.flat());
    if (!e) return put(id, NO_BEATS);
    const pad = Math.max(5, (e[1] - e[0]) * 0.04),
      lo = e[0] - pad,
      hi = e[1] + pad,
      S = H - 36,
      L = Math.max(44, (W - S) / 2),
      X = (v) => L + ((v - lo) / (hi - lo)) * S,
      Y = (v) => 10 + ((hi - v) / (hi - lo)) * S;
    let h = `<path d="M${L} 10V${10 + S}H${L + S}"/><path class="mid" d="M${X(lo).toFixed(1)} ${Y(lo).toFixed(1)}L${X(hi).toFixed(1)} ${Y(hi).toFixed(1)}"/>`;
    for (const y of nice(lo, hi)) h += `<text x="${L - 6}" y="${(Y(y) + 4).toFixed(1)}" text-anchor="end">${y}</text><text x="${X(y).toFixed(1)}" y="${H - 8}" text-anchor="middle">${y}</text>`;
    for (const [a, b] of pts) h += `<circle class="${cls}" r="${rad}" cx="${X(a).toFixed(1)}" cy="${Y(b).toFixed(1)}"/>`;
    put(id, svg(W, H, h + (extra ? extra(X, Y, S / (hi - lo)) : '') + `<text x="${L + S + 22}" y="${H - 8}">ms</text>`, name));
  }

  // ── Whole Night ─────────────────────────────────────────────────────────
  /** The beats from `a` to `b`, by their time in the recording. */
  function beats(a, b) {
    const out = [];
    if (N.vals) for (let i = 0; i < N.vals.length; i++) if (N.t[i] >= a && N.t[i] < b && fin(N.vals[i])) out.push([N.t[i], N.vals[i]]);
    return out;
  }
  let shown = null;
  function atTime(sec) {
    const a = Math.floor(Math.min(sec, N.total - 1) / WIN) * WIN;
    if (shown === a) return;
    shown = a;
    const b = Math.min(N.total, a + WIN),
      w = N.rows.find((x) => x.a === a),
      val = (v, unit) => (fin(v) ? v.toLocaleString('en-US') + (unit || '') : '—');
    let h = row('Time', '', hm(a) + ' – ' + hm(b));
    if (!w || w.reason) h += row('No value', '', why(w ? w.reason : 'no-window'));
    else
      h +=
        row('Beats', 'N (beats)', val(w.beats)) +
        row('Corrected', 'Artifacts', val(w.nRep)) +
        row('pNN50', 'pNN50', fin(w.pnn) ? val(w.pnn, ' %') : '— ' + why(w.pairReason)) +
        row('Breathing rate', 'Resp Rate', fin(w.resp) ? w.resp.toFixed(1) + ' /min' : '—');
    put('pxWin', h);
    const q = beats(a, b),
      e = extent(q.map((x) => x[1]));
    if (!e) return put('pxNear', `<p class="tl-foot">${N.vals ? 'No beats in this window.' : 'The beat intervals of this recording are not in memory.'}</p>`);
    const lo = e[0] - 10,
      hi = e[1] + 10,
      X = (s) => 44 + ((s - a) / WIN) * 376,
      Y = (v) => 14 + ((hi - v) / (hi - lo)) * 150;
    h = `<path d="M40 168H426"/><text x="36" y="22" text-anchor="end">${Math.round(e[1])}</text><text x="36" y="166" text-anchor="end">${Math.round(e[0])}</text>`;
    for (const [s, v] of q) h += `<circle style="opacity:.75" r="1.7" cx="${X(s).toFixed(1)}" cy="${Y(v).toFixed(1)}"/>`;
    for (const m of [0, 120, 240]) h += `<text x="${X(a + m)}" y="184" text-anchor="${m ? 'middle' : 'start'}">${hm(a + m)}</text>`;
    put('pxNear', svg(430, 190, h, 'Beat intervals in ms, five minutes'));
  }
  const LANES = [
    ['rmssd', 'rMSSD', 'rMSSD', 'ms', 'secHrv', 'teal', 70, 1],
    ['hr', 'Heart rate', 'Mean HR', 'bpm', 'secHrv', 'blue', 60, 1],
    ['sdnn', 'SDNN', 'SDNN', 'ms', 'secHrv', 'teal', 56, 1],
    ['lfhf', 'LF/HF', 'LF/HF', '', 'secFreq', 'blue', 56, 2],
    ['rep', 'Corrected beats', 'Artifacts', '%', 'secQuality', 'teal', 40, 1]
  ].map(([id, name, ev, unit, to, col, h, dg]) => ({ id, name, ev, unit, to, col, h, dg }));
  function lane(def) {
    const blocks = N.rows.filter((x) => fin(x[def.id])).map((x) => ({ a: x.a, b: Math.min(N.total, x.a + WIN), y: x[def.id] }));
    return {
      kind: 'step',
      blocks,
      absent: absent(def.id),
      value: (sec) => {
        const b = blocks.find((x) => sec >= x.a && sec < x.b);
        return b ? b.y.toFixed(def.dg) : null;
      }
    };
  }
  let TL = null;
  const enough = () => fin(N.published) && N.published >= 3;
  function nightPage() {
    shown = null;
    put(
      'pxNightCards',
      card('pxDist', 'Beat intervals', 'Mean RR', 'Share of the beats in each step of 25 ms.') +
        (enough()
          ? card('pxNear', 'Five minutes at the blue line', 'Mean RR', 'Beat intervals in ms. One dot for each beat.') + card('pxWin', 'Window at the blue line', '', 'Each window is 5 minutes long.')
          : '')
    );
    if (N.vals) hist('pxDist', N.vals, 25, 'Distribution of the beat intervals', true);
    else put('pxDist', NO_BEATS);
    if (!enough()) {
      const n = N.published;
      put('pxTime', `<p class="tl-foot">The time line needs three windows of 5 minutes with values. This recording has ${n ? n : 'none'}.</p>`);
      return;
    }
    put('pxTime', '<div id="pxTl"></div>');
    if (!TL)
      TL = create({
        el: 'pxTl',
        id: 'pxt',
        lanes: LANES,
        lane,
        words: WORDS,
        absentText: 'no value',
        how: 'Left: the value at the blue line. One value for each 5 minutes. Drag to move the line.',
        spans: [
          [null, 'Night'],
          [7200, '2 h'],
          [3600, '1 h']
        ],
        onTime: atTime
      });
    TL.open({ key: N.r._key || N.r.contentId || N.t0, total: N.total, t0Ms: N.t0, sec: N.total / 2 });
    atTime(TL.time());
  }

  // ── HR Variability and Frequency & Balance ──────────────────────────────
  const KEY = '<p class="tl-foot px-key"><span><i class="tl-hatch key"></i>no value</span><span>Dashed line: the middle value of the windows. One value for each 5 minutes.</span></p>';
  function hrvPage() {
    const r = N.r;
    if (enough()) {
      series('pxRm', 'rmssd', 'rMSSD', { mid: r.dispRm });
      series('pxHr', 'hr', 'Heart rate', { mid: r.dispHr, col: 'b' });
      series('pxSd', 'sdnn', 'SDNN', { mid: r.longRec ? r.dispSd : null });
      series('pxPn', 'pnn', 'pNN50', { mid: r.longRec ? r.dispPn : null });
    }
    if (!N.vals) return put('pxBeats', '');
    const pairs = [];
    for (let i = 1; i < N.vals.length; i++) {
      const dt = N.t[i] - N.t[i - 1];
      if (fin(N.vals[i]) && fin(N.vals[i - 1]) && dt >= 0 && dt < 3) pairs.push([N.vals[i - 1], N.vals[i]]);
    }
    const every = Math.max(1, Math.ceil(pairs.length / 4000)),
      oval = fin(r.sd1) && fin(r.sd2) && fin(r.meanRR);
    put(
      'pxBeats',
      card('pxRr', 'Beat intervals over the recording', 'Mean RR', 'In ms. Blue band: the middle 90 % of the beats in each minute. Line: the middle beat.') +
        card(
          'pxPair',
          'Each interval against the next one',
          'SD1',
          (oval ? `The oval has the half-widths SD1 ${r.sd1} ms and SD2 ${r.sd2} ms. ` : 'SD1 and SD2 have no value, so there is no oval. ') +
            (every > 1 ? `One of ${every} beat pairs has a dot.` : 'Each beat pair has a dot.')
        )
    );
    minutes('pxRr');
    cloud(
      'pxPair',
      pairs.filter((_, i) => i % every === 0),
      260,
      wide(),
      'Each beat interval against the next one',
      {
        extra: oval
          ? (X, Y, k) =>
              `<ellipse class="el" cx="${X(r.meanRR).toFixed(1)}" cy="${Y(r.meanRR).toFixed(1)}" rx="${(r.sd2 * k).toFixed(1)}" ry="${(r.sd1 * k).toFixed(1)}" transform="rotate(-45 ${X(r.meanRR).toFixed(1)} ${Y(r.meanRR).toFixed(1)})"/>`
          : null
      }
    );
  }
  /** The beats of each minute: the middle beat, and a band from the 5th to the 95th of 100. */
  function minutes(id) {
    const by = new Map();
    N.vals.forEach((v, i) => {
      if (!fin(v) || !fin(N.t[i])) return;
      const k = Math.floor(N.t[i] / 60);
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(v);
    });
    const q = [...by]
      .filter((x) => x[1].length > 20)
      .sort((a, b) => a[0] - b[0])
      .map(([k, a]) => {
        a.sort((x, y) => x - y);
        return { k, lo: a[Math.floor(a.length * 0.05)], m: a[a.length >> 1], hi: a[Math.floor(a.length * 0.95)] };
      });
    if (q.length < 2) return put(id, '<p class="tl-foot">This chart needs two minutes with more than 20 beats each.</p>');
    const W = wide(),
      H = 260,
      lo = extent(q.map((x) => x.lo))[0] - 10,
      hi = extent(q.map((x) => x.hi))[1] + 10,
      X = (s) => 44 + (s / N.total) * (W - 54),
      Y = (y) => 10 + ((hi - y) / (hi - lo)) * (H - 36);
    let d = '',
      band = '',
      gap = '',
      prev = null,
      end = 0;
    const hole = (a, b) => (b - a >= 60 ? hatchRect(id, X(a), X(b), 10, H - 26, 'no beats, or 20 or fewer in a minute') : '');
    for (const x of q) {
      if (x.k * 60 > end) gap += hole(end, x.k * 60);
      end = x.k * 60 + 60;
      band += `<rect class="band" x="${X(x.k * 60).toFixed(1)}" y="${Y(x.hi).toFixed(1)}" width="${((W - 54) / (N.total / 60) + 0.4).toFixed(2)}" height="${Math.max(0.5, Y(x.lo) - Y(x.hi)).toFixed(1)}"/>`;
      d += (prev === x.k - 1 ? 'L' : 'M') + X(x.k * 60 + 30).toFixed(1) + ' ' + Y(x.m).toFixed(1);
      prev = x.k;
    }
    gap += hole(end, N.total);
    put(id, svg(W, H, gridY(lo, hi, Y, W) + hatchDef(id) + gap + band + `<path class="ln b" d="${d}"/>` + hours(X, H - 6, W), 'Beat intervals over the recording'));
  }
  function freqPage() {
    const r = N.r,
      mid = (v) => (r.specBasis === 'window-median' ? v : null);
    if (!enough()) return put('freqCharts', '');
    put(
      'freqCharts',
      KEY +
        '<div class="px-g2">' +
        card('pxHf', 'HF power in ms², each 5 minutes', 'HF Power', '') +
        card('pxLf', 'LF power in ms², each 5 minutes', 'LF Power', '') +
        card('pxLfhf', 'LF/HF, each 5 minutes', 'LF/HF', '') +
        card('pxResp', 'Breathing rate per minute, each 5 minutes', 'Resp Rate', 'From the beat intervals. No sensor for the breath is in this recording.') +
        '</div>'
    );
    series('pxHf', 'hf', 'HF power', { mid: mid(r.hf) });
    series('pxLf', 'lf', 'LF power', { mid: mid(r.lf), col: 'b' });
    series('pxLfhf', 'lfhf', 'LF/HF', { mid: mid(r.lfhf), col: 'b' });
    series('pxResp', 'resp', 'Breathing rate', {});
  }

  // ── Quality & Compare ───────────────────────────────────────────────────
  function qualityPage() {
    if (!enough()) return put('qualCharts', '');
    put(
      'qualCharts',
      '<p class="tl-foot px-key"><span><i class="tl-hatch key"></i>no value</span><span>One value for each 5 minutes.</span></p><div class="px-g2">' +
        card('pxRep', 'Corrected beats, each 5 minutes', 'Artifacts', 'In % of the beats of the window.') +
        card('pxN', 'Beats, each 5 minutes', 'N (beats)', 'After the cleaning.') +
        '</div>'
    );
    series('pxRep', 'rep', 'Corrected beats', { bars: true });
    series('pxN', 'beats', 'Beats', { col: 'b' });
  }
  let last = null;
  /** The charts of a second signal. `res` is the finished comparison of the app, or null when there is none. */
  function compare(res) {
    last = res;
    const none = $('cmpNone');
    if (none) none.hidden = !!res;
    const p = res && Array.isArray(res.blandAltman) && res.blandAltman.length > 1 ? res.blandAltman : null;
    if (!p) return put('cmpCharts', '');
    const ag = res.agreement,
      span = extent(p.map((q) => q[1])),
      step = [1, 2, 5, 10].find((s) => (span[1] - span[0]) / s <= 40) || 20;
    put(
      'cmpCharts',
      '<div class="px-g3">' +
        card('pxBa', 'Difference of each beat pair', 'Bias', 'Dashed: the mean difference and the limits of agreement, in ms.') +
        card('pxAb', 'One signal against the other', 'Correlation', 'The first signal runs across, the second runs up. On the gray line, both signals agree.') +
        card('pxDd', 'Size of the differences', 'Bias', `Number of pairs in each step of ${step} ms.`) +
        `</div><p class="tl-foot">The charts show ${p.length.toLocaleString('en-US')} of ${res.matched.toLocaleString('en-US')} matched beat pairs. Each difference is the second signal minus the first.</p>`
    );
    const w = 430,
      H = 220,
      ex = extent(p.map((q) => q[0])),
      ey = extent(p.map((q) => q[1]).concat(ag.loaLoMs, ag.loaHiMs)),
      lo = ey[0] - 10,
      hi = ey[1] + 10,
      X = (v) => 46 + ((v - ex[0]) / (ex[1] - ex[0] || 1)) * 370,
      Y = (v) => 10 + ((hi - v) / (hi - lo)) * (H - 40);
    let prev = -Infinity;
    const guide = [ag.loaHiMs, ag.biasMs, ag.loaLoMs].map((v) => {
      const y = Math.max(Y(v), prev + 12); // three labels that stand close move apart
      prev = y;
      return `<path class="mid" d="M46 ${Y(v).toFixed(1)}H420"/><text x="42" y="${(y + 4).toFixed(1)}" text-anchor="end">${minus(Math.round(v))}</text>`;
    });
    put(
      'pxBa',
      svg(
        w,
        H,
        `<path d="M46 ${H - 30}H420"/>` +
          p.map((q) => `<circle class="b" r="2" cx="${X(q[0]).toFixed(1)}" cy="${Y(q[1]).toFixed(1)}"/>`).join('') +
          guide.join('') +
          `<text x="46" y="${H - 10}">${Math.round(ex[0])}</text><text x="420" y="${H - 10}" text-anchor="end">${Math.round(ex[1])} ms</text><text x="233" y="${H - 10}" text-anchor="middle">mean of the pair</text>`,
        'Difference of each beat pair'
      )
    );
    cloud(
      'pxAb',
      p.map(([m, d]) => [m - d / 2, m + d / 2]),
      H,
      w,
      'One signal against the other, in ms',
      { rad: 2, cls: 'b' }
    );
    hist(
      'pxDd',
      p.map((q) => q[1]),
      step,
      'Distribution of the differences',
      false
    );
  }

  // ── Across Days ─────────────────────────────────────────────────────────
  /** One chart for each metric of the finished day block. A recording with no value keeps its place. */
  function days(card0, names, when) {
    if ($('ovDays')) $('ovDays').textContent = when || '';
    const list = ((card0 && card0.metrics) || []).filter((m) => m.values.filter(fin).length > 1);
    if (!list.length) return put('daysCharts', '');
    put(
      'daysCharts',
      `<div class="px-g2">${list.map((m, i) => card('pxDay' + i, (window.pxName ? window.pxName(m.label) : m.label) + (m.unit ? ` <small>${m.unit}</small>` : ''), m.label, '')).join('')}</div>`
    );
    list.forEach((m, i) => {
      const W = wide(),
        H = 180,
        n = m.values.length,
        e = extent(m.values),
        pad = Math.max((e[1] - e[0]) * 0.12, Math.abs(e[1]) * 0.02, 0.01),
        lo = e[0] - pad,
        hi = e[1] + pad,
        X = (k) => 60 + (k / Math.max(1, n - 1)) * (W - 90),
        Y = (v) => 10 + ((hi - v) / (hi - lo)) * (H - 36);
      let d = '',
        dots = '',
        up = true;
      m.values.forEach((v, k) => {
        if (!fin(v)) {
          up = true;
          return;
        }
        d += (up ? 'M' : 'L') + X(k).toFixed(1) + ' ' + Y(v).toFixed(1);
        dots += `<circle style="opacity:1" r="3" cx="${X(k).toFixed(1)}" cy="${Y(v).toFixed(1)}"><title>${v}${m.unit ? ' ' + m.unit : ''}</title></circle>`;
        up = false;
      });
      const every = Math.max(1, Math.ceil(n / (phone() ? 4 : 7)));
      const labels = names.map((t, k) => (k % every === 0 ? `<text x="${X(k).toFixed(1)}" y="${H - 6}" text-anchor="middle">${t}</text>` : '')).join('');
      put('pxDay' + i, svg(W, H, gridY(lo, hi, Y, W) + `<path class="ln" d="${d}"/>` + dots + labels, 'One value for each recording'));
    });
  }

  function head() {
    const night = $('ovNight'),
      range = $('ovRange'),
      cover = $('ovCover'),
      len = (N.total / 3600).toFixed(1) + ' h';
    if (!night || !range) return;
    night.textContent = N.t0 == null ? 'No date in the file' : new Date(N.t0).toISOString().slice(0, 10);
    range.textContent = N.t0 == null ? len : hm(0) + ' – ' + hm(N.total) + ' (' + len + ')';
    if (cover) cover.textContent = fin(N.r.coverage) ? N.r.coverage + ' % of the time holds beats' : '';
  }
  function draw(r) {
    N = read(r);
    if (MADE.test((r && r.fname) || '')) madeUp = true;
    head();
    nightPage();
    hrvPage();
    freqPage();
    qualityPage();
    if (!$('cmpCard') || !$('cmpCard').childNodes.length) compare(null);
    state();
  }
  /* A phone chart has other units than a desktop chart, so a turned screen draws the charts again. */
  if (typeof matchMedia === 'function')
    matchMedia('(max-width: 720px)').addEventListener('change', () => {
      if (!N) return;
      const keep = last;
      draw(N.r);
      if (keep) compare(keep);
    });

  /* SEARCH IN ALL NUMBERS. A row stays when its name, its earlier name or its note holds the text. */
  const find = $('numFind');
  function filter() {
    const q = find.value.trim().toLowerCase();
    let n = 0;
    for (const tr of doc.querySelectorAll('#tblBody tr')) {
      const hit = !q || (tr.textContent + ' ' + (tr.dataset.old || '')).toLowerCase().includes(q);
      tr.hidden = !hit;
      if (hit) n++;
    }
    $('numNone').hidden = n > 0;
  }
  if (find) find.addEventListener('input', filter);

  /* CLEAR ALL. Each block that this part or the card file fills becomes empty, so no value of a cleared night can
     stand above the next file. */
  const FILLED =
    'pxTime pxNightCards pxSummary heroWrap ctxBanner freqTiles freqCharts qualTiles qualCharts cmpCharts hrvTiles pxBeats numTiles daysCharts crossNightHeadlinePx crossNightTablePx crossNightNotePx profileDerived';
  function clear() {
    N = null;
    madeUp = false;
    last = null;
    for (const id of FILLED.split(' ')) put(id, '');
    for (const id of ['ovNight', 'ovRange', 'ovCover', 'ovDays', 'sidebarDataInfo']) if ($(id)) $(id).textContent = '';
    if ($('cmpNone')) $('cmpNone').style.display = '';
    state();
  }

  /* The numbers that the app writes into the side column. */
  if (window.DexParts && window.DexParts.markSide) {
    window.DexParts.markSide('sidebarDataInfo', '', [['[\\d.]+ bpm', 'Pulse HR']]);
    window.DexParts.markSide('recSwitcherPx', '.ri-q-px', [['[\\d.]+%', 'Coverage']]);
    window.DexParts.markSide('recSwitcherPx', '.ri-sub-px', [
      ['[\\d.]+ bpm', 'Pulse HR'],
      ['rMSSD [\\d.]+', 'rMSSD']
    ]);
  }

  window.PulseLook = { draw, compare, days, clear, state, filter: () => find && filter(), KEY };
})();
