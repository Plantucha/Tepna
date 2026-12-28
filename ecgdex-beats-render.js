/*
 * ecgdex-beats-render.js: the tiles, the map of the night and the beat charts of the Beats & Rhythm page
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. The class of each beat, the counts and the screens come from the analysis. This file counts
 * nothing again: it draws the beats at their time and reads the finished figures.
 */
(() => {
  'use strict';
  const doc = document,
    $ = (id) => doc.getElementById(id),
    fin = Number.isFinite;
  const badge = (l) => (window.evBadge ? window.evBadge(l) : '');
  const count = (v) => v.toLocaleString('en-US');

  const NO_CLASS = 'unmeasured · no beat could be assessed';
  const LANES = [
    { t: 'V', name: 'PVC', cls: 'v' },
    { t: 'S', name: 'PAC', cls: 's' },
    { t: 'U', name: 'Not assessed', cls: 'u' }
  ];
  /* A figure of zero says how much was searched, and that a search is no proof. */
  const PROOF = '0 found does not prove that none occurred',
    ZERO = '<br>' + PROOF;

  function tiles(r) {
    const U = window.ECGUI,
      m = r.morph || {},
      any = m.beatsAssessed > 0,
      of = any ? `of ${count(m.beatsAssessed)} assessed beats` : NO_CLASS;
    const found = (name, label, v) => U.ovTile('pulse', name, label, any && fin(v) ? count(v) : '—', '', of + (any && v === 0 ? ZERO : ''), '');
    const total = fin(m.beatsAssessed) && fin(m.beatsUnassessed) ? m.beatsAssessed + m.beatsUnassessed : null;
    const long = r.nLongRR;
    return (
      U.ovTile(
        'heart',
        'Beats found',
        'Ectopy',
        total == null ? '—' : count(total),
        '',
        total == null ? 'unmeasured · no beat class was computed' : `${count(m.beatsAssessed)} assessed<br>${count(m.beatsUnassessed)} not assessed`,
        ''
      ) +
      found('PVC', 'PVCs (V)', m.nPVC) +
      found('PAC', 'PACs (S)', m.nPAC) +
      U.ovTile(
        'clock',
        'Intervals over 2 s',
        'Longest interval',
        fin(long) ? count(long) : '—',
        '',
        !fin(long) ? 'unmeasured' : long ? `longest ${count(r.longestRR)} ms<br>a pause, a missed beat or lost contact` : 'between two clear beats' + ZERO,
        ''
      ) +
      U.rhythmTile(r)
    );
  }

  /** The interval before each beat in ms, or null where a dropout or a flat signal lies in it. */
  function intervals(scope) {
    const out = [];
    for (let k = 0; k < scope.peakSamp.length; k++) out.push(window.ECGUI.beatInterval(scope, k).ms);
    return out;
  }
  const secOf = (scope, k) => (fin(scope.times[k]) ? scope.times[k] : scope.peakSamp[k] / scope.fs);

  /* The interval band ends at this length. One long interval then does not flatten the rest of the night. */
  const TOP_MS = 2500;
  /* The analysis counts a long interval from this length. */
  const LONG_MS = 2000;
  const COLS = 1000;

  /** The shortest and the longest interval of each column of the map. A column with no interval is absent. */
  function envelope(scope, rr, total) {
    const lo = [],
      hi = [];
    for (let k = 0; k < rr.length; k++) {
      if (!fin(rr[k])) continue;
      const c = Math.min(COLS - 1, Math.max(0, Math.floor((secOf(scope, k) / total) * COLS))),
        v = Math.min(TOP_MS, rr[k]);
      if (lo[c] === undefined || v < lo[c]) lo[c] = v;
      if (hi[c] === undefined || v > hi[c]) hi[c] = v;
    }
    return { lo, hi };
  }

  function bandPath(env, H) {
    const vals = env.hi.concat(env.lo).filter(fin);
    if (!vals.length) return null;
    let a = Infinity,
      b = -Infinity;
    for (const v of vals) {
      if (v < a) a = v;
      if (v > b) b = v;
    }
    const y = (v) => H - 3 - ((v - a) / (b - a || 1)) * (H - 6);
    let d = '';
    env.hi.forEach((v, c) => {
      const top = y(v);
      d += `M${c + 0.5} ${(top - 0.6).toFixed(1)}V${Math.max(y(env.lo[c]), top + 0.6).toFixed(1)}`;
    });
    return { d };
  }

  function axis(scope, total) {
    const t0 = scope.data.t0Ms,
      step = [60, 300, 600, 1800, 3600, 7200, 14400].find((s) => total / s <= 7) || 28800;
    let out = '';
    /* With a start time the marks stand on full clock steps. */
    const first = fin(t0) ? (step - ((t0 / 1000) % step)) % step : 0;
    for (let s = first; s <= total; s += step) {
      const x = (s / total) * 100;
      if (x < 2 || x > 97) continue;
      const at = fin(t0) ? new Date(t0 + s * 1000).toISOString().slice(11, 16) : step < 3600 ? s / 60 + ' min' : s / 3600 + ' h';
      out += `<span style="left:${x.toFixed(2)}%">${at}</span>`;
    }
    return out;
  }

  /** What a lane with no beat says. A search is named only where a search was done. */
  function emptyLane(t, types, m) {
    if (!types.length) return 'no beat class was computed';
    if (t === 'U') return 'no beat without a class';
    return m && m.beatsAssessed > 0 ? 'none found among the assessed beats' : NO_CLASS;
  }

  /** The tile counts fewer long intervals than the map draws, and the map says why. */
  function longNote(rr, counted) {
    const n = rr.filter((v) => v > LONG_MS).length;
    if (!fin(counted) || n <= counted) return '';
    return ` The map draws ${count(n)} interval${n === 1 ? '' : 's'} over 2 s, and the tile counts ${count(counted)}. The tile leaves out an interval beside a beat of low signal quality, and a slow steady rhythm.`;
  }

  function night(scope, rr) {
    const total = window.ECGUI.recordedSec(scope),
      types = scope.types || [];
    if (!(total > 0) || !rr.length) return '';
    const H = 84,
      band = bandPath(envelope(scope, rr, total), H),
      over = rr.filter((v) => v > TOP_MS).length;
    const all = rr.filter(fin),
      ends = all.reduce((e, v) => [Math.min(e[0], v), Math.max(e[1], v)], [Infinity, -Infinity]);
    let rows = '';
    if (band)
      rows +=
        `<div class="bt-n">Interval before each beat${badge('Mean RR')}<small>${count(ends[0])}–${count(ends[1])} ms, all beats, also beats with a bad signal</small></div>` +
        `<div class="bt-p" data-lane="rr" style="height:${H}px"><svg viewBox="0 0 ${COLS} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="rr" d="${band.d}"/></svg></div>`;
    for (const l of LANES) {
      let d = '',
        n = 0;
      for (let k = 0; k < types.length; k++)
        if (types[k] === l.t) {
          n++;
          d += `M${((secOf(scope, k) / total) * COLS).toFixed(1)} 3V21`;
        }
      rows +=
        `<div class="bt-n">${l.name}${badge('Ectopy')}<span class="bt-go"><button type="button" class="sb-btn" data-find="${l.t}" data-dir="-1" aria-label="Previous beat: ${l.name}"${n ? '' : ' disabled'}>‹</button><button type="button" class="sb-btn" data-find="${l.t}" data-dir="1" aria-label="Next beat: ${l.name}"${n ? '' : ' disabled'}>›</button></span></div>` +
        `<div class="bt-p" data-lane="${l.t}" style="height:24px">${n ? `<svg viewBox="0 0 ${COLS} 24" preserveAspectRatio="none" aria-hidden="true"><path class="${l.cls}" d="${d}"/></svg>` : `<em>${emptyLane(l.t, types, scope.data.morph)}</em>`}</div>`;
    }
    return (
      `<div class="bt-map">${rows}<div class="bt-n"></div><div class="bt-x">${axis(scope, total)}</div></div>` +
      `<div class="ov-note">Click the map or use the arrows. The signal and the selected beat above go to that beat.${over ? ` ${count(over)} interval${over === 1 ? ' is' : 's are'} over 2.5 s and stand${over === 1 ? 's' : ''} at the top edge.` : ''}${longNote(rr, scope.data.nLongRR)}</div>`
    );
  }

  /** The next beat of a class from beat `from` in the direction `dir`. After the last one comes the first one. */
  function findBeat(types, t, from, dir) {
    const n = types.length;
    for (let i = 1; i <= n; i++) {
      const k = (((from + dir * i) % n) + n) % n;
      if (types[k] === t) return k;
    }
    return null;
  }
  /** The beat nearest to a time. A lane of one class gives only beats of that class. */
  function nearestAt(scope, sec, t) {
    let best = null,
      d = Infinity;
    for (let k = 0; k < scope.peakSamp.length; k++) {
      if (t && scope.types[k] !== t) continue;
      const e = Math.abs(secOf(scope, k) - sec);
      if (e < d) {
        d = e;
        best = k;
      }
    }
    return best;
  }

  /** Each beat with both intervals as one dot, in whole points of the drawing. Equal dots are drawn one time. */
  const S = 340,
    PAD = 34;
  function dots(rr, types) {
    const at = { N: new Set(), U: new Set(), S: new Set(), V: new Set() };
    let lo = Infinity,
      hi = -Infinity,
      n = 0;
    const pairs = [];
    for (let k = 1; k < rr.length - 1; k++) {
      const a = rr[k],
        b = rr[k + 1];
      if (!fin(a) || !fin(b) || !at[types[k]]) continue;
      n++;
      const p = [types[k], Math.min(TOP_MS, a), Math.min(TOP_MS, b)];
      pairs.push(p);
      lo = Math.min(lo, p[1], p[2]);
      hi = Math.max(hi, p[1], p[2]);
    }
    if (!n) return null;
    lo = Math.floor(lo / 100) * 100;
    hi = Math.max(lo + 200, Math.ceil(hi / 100) * 100);
    const q = (v) => Math.round(((v - lo) / (hi - lo)) * (S - PAD - 10));
    for (const [t, a, b] of pairs) at[t].add(PAD + q(a) + ' ' + (S - PAD - q(b)));
    return { at, lo, hi, n };
  }
  function scatter(rr, types) {
    const p = dots(rr, types);
    if (!p) return '';
    const e = S - PAD,
      top = 10;
    let g = `<path class="x" d="M${PAD} ${top}V${e}H${S - 10}"/><path class="g" d="M${PAD} ${e}L${S - 10} ${top}"/>`;
    for (const t of ['N', 'U', 'S', 'V']) if (p.at[t].size) g += `<path class="${t.toLowerCase()}" d="${[...p.at[t]].map((c) => 'M' + c + 'h0').join('')}"/>`;
    const mid = (S - 10 + PAD) / 2;
    return (
      `<svg class="bt-dots" viewBox="0 0 ${S} ${S}" role="img" aria-label="Interval before each beat against the interval after it">${g}` +
      `<text x="${PAD}" y="${e + 14}">${p.lo}</text><text x="${S - 10}" y="${e + 14}" text-anchor="end">${p.hi} ms</text><text x="${mid}" y="${S - 5}" text-anchor="middle">interval before the beat</text>` +
      `<text x="12" y="${(e + top) / 2}" text-anchor="middle" transform="rotate(-90 12 ${(e + top) / 2})">interval after the beat</text></svg>` +
      `<div class="ov-note">${count(p.n)} beats with an interval on both sides. An early beat stands left of the line, above it.</div>`
    );
  }

  /** Counts of the match to the typical beat in 20 bins from 0 to 1. A match below 0 stands in the first bin. */
  function matchBins(corr) {
    const c = new Array(20).fill(0); // absence-ok: a counter starts at 0
    let n = 0,
      below = 0;
    for (const v of corr || []) {
      if (!fin(v)) continue;
      n++;
      if (v < 0) below++;
      c[Math.min(19, Math.max(0, Math.floor(v * 20)))]++;
    }
    return n ? { c, n, below } : null;
  }
  function match(corr) {
    const h = matchBins(corr);
    if (!h) return '';
    const W = 340,
      H = 340,
      B = 34,
      T = 24,
      L = 50,
      R = 12,
      w = (W - L - R) / 20,
      most = Math.max(...h.c),
      top = Math.log10(most + 1),
      yOf = (v) => H - B - (Math.log10(v + 1) / top) * (H - B - T);
    let marks = '';
    for (let v = 1; v <= most; v *= 10) marks += `<path class="g" d="M${L} ${yOf(v).toFixed(1)}H${W - R}"/><text x="${L - 6}" y="${(yOf(v) + 4).toFixed(1)}" text-anchor="end">${count(v)}</text>`;
    let d = '',
      n = '';
    h.c.forEach((v, i) => {
      if (!v) return;
      const x = L + i * w,
        y = yOf(v);
      d += `M${(x + 1).toFixed(1)} ${H - B}V${y.toFixed(1)}h${(w - 2).toFixed(1)}V${H - B}Z`;
      if (i === 19) n = `<text x="${W - R}" y="${(y - 7).toFixed(1)}" text-anchor="end">${count(v)} beats</text>`;
    });
    return (
      `<svg class="bt-match" viewBox="0 0 ${W} ${H}" role="img" aria-label="Beats by their match to the typical beat">${marks}<path class="b" d="${d}"/><path class="x" d="M${L} ${T}V${H - B}H${W - R}"/>${n}` +
      `<text x="${L}" y="${H - B + 14}">0</text><text x="${(L + W - R) / 2}" y="${H - B + 14}" text-anchor="middle">0.5</text><text x="${W - R}" y="${H - B + 14}" text-anchor="end">1</text><text x="${(L + W - R) / 2}" y="${H - 5}" text-anchor="middle">match to the typical beat</text><text x="10" y="${(H - B + T) / 2}" text-anchor="middle" transform="rotate(-90 10 ${(H - B + T) / 2})">beats, log scale</text></svg>` +
      `<div class="ov-note">${count(h.n)} beats. A match of 1 is the shape of the typical beat.${h.below ? ' The first bar also holds a match below 0.' : ''}</div>`
    );
  }

  let map = null;
  /** Puts the line of the selected beat on the map. The app calls it for each new selection. */
  function mark(scope) {
    if (!map) return;
    const total = window.ECGUI.recordedSec(scope),
      on = scope.sel != null && total > 0;
    for (const p of map.querySelectorAll('.bt-p')) {
      p.classList.toggle('on', on);
      if (on) p.style.setProperty('--x', ((secOf(scope, scope.sel) / total) * 100).toFixed(3) + '%');
    }
  }

  /* The app writes these three texts. The words below stand beside its figures and change none of them. */
  let shown = null;
  function words() {
    const side = $('sidebarDataInfo'),
      read = $('scopeReadout'),
      ect = $('ectopyBody');
    /* This count holds the beats that the HRV figures use. The tile counts each beat that was found. */
    for (const t of side ? side.childNodes : []) if (t.nodeType === 3 && / beats · /.test(t.data)) t.data = t.data.replace(' beats · ', ' beats used for HRV · ');
    const b = read && read.querySelector('span > b');
    if (b && shown && shown.fsSource !== 'assumed' && !b.dataset.clock) {
      const v = shown.view,
        short = v.span / shown.fs < 8,
        at = [v.start, v.start + v.span].map((s) => window.ECGUI.scopeClock(shown, s, short));
      if (at[0] && at[1]) {
        /* Signal time: after a dropout it is less than the time since the start. */
        const span = b.textContent;
        b.dataset.clock = '1';
        b.textContent = at.join(' – ');
        b.after(' · ' + span + ' of signal');
      }
    }
    for (const q of ect ? ect.querySelectorAll('.q-stat') : []) {
      const sub = q.querySelector('.q-sub'),
        val = q.querySelector('.q-val');
      if (sub && val && val.textContent.trim() === '0' && !sub.dataset.zero) {
        sub.dataset.zero = '1';
        sub.append(doc.createElement('br'), PROOF);
      }
    }
  }
  if (typeof MutationObserver === 'function') {
    const again = new MutationObserver(words);
    for (const id of ['sidebarDataInfo', 'scopeReadout', 'ectopyBody']) if ($(id)) again.observe($(id), { childList: true });
  }

  function render(scope) {
    shown = scope;
    const r = scope.data,
      top = $('btTiles'),
      host = $('btNight');
    if (!r || !top || !host) return;
    const row = tiles(r);
    top.innerHTML = row;
    const rr = intervals(scope),
      types = scope.types || [];
    const body = `<div class="card-h">${window.ECGUI.ovIcon('pulse')}Beats across the recording</div>` + (night(scope, rr) || '<div class="ov-none">No beat was detected in this recording.</div>');
    host.innerHTML = body;
    map = host;
    for (const b of host.querySelectorAll('[data-find]'))
      b.addEventListener('click', () => {
        const k = findBeat(types, b.dataset.find, scope.sel == null ? 0 : scope.sel, Number(b.dataset.dir));
        if (k != null) scope.selectBeat(k);
      });
    for (const p of host.querySelectorAll('.bt-p'))
      p.addEventListener('click', (ev) => {
        const box = p.getBoundingClientRect(),
          lane = p.dataset.lane;
        const k = nearestAt(scope, ((ev.clientX - box.left) / box.width) * window.ECGUI.recordedSec(scope), lane === 'rr' ? null : lane);
        if (k != null) scope.selectBeat(k);
      });
    const dot = $('btDots'),
      shape = $('btMatch');
    if (dot) {
      const html = scatter(rr, types);
      dot.innerHTML = html;
      dot.closest('.card').hidden = !html;
    }
    if (shape) {
      const html = match(r.morph && r.morph.corr);
      shape.innerHTML = html;
      shape.closest('.card').hidden = !html;
    }
    mark(scope);
  }

  window.ECGBeats = { render, mark, tiles, night, intervals, envelope, findBeat, nearestAt, axis, words, dots, scatter, matchBins, match };
})();
