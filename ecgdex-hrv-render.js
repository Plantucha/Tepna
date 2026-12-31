/*
 * ecgdex-hrv-render.js: the number groups and the extra charts of the HR Variability page
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no metric and holds no range and no grade. Each number is copied from
 * the finished row of the full metrics table, so the two pages cannot disagree. A row with no value keeps
 * its dash and the reason that the table gives.
 */
(() => {
  'use strict';
  const doc = document,
    $ = (id) => doc.getElementById(id),
    fin = Number.isFinite;

  /* The groups of the page. Each name is the first cell of a row in the full metrics table. */
  const GROUPS = {
    hvTime: ['SDNN', 'rMSSD', 'ln(rMSSD)', 'pNN50', 'NN50', 'SDANN', 'SDNN index', 'CV', 'Mean HR', 'Mean RR', 'Median RR', 'Min RR', 'Max RR', 'Longest interval', 'Tri index', 'TINN'],
    hvPoincare: ['SD1', 'SD2', 'SD1/SD2', 'Ellipse area', 'Guzik index', 'Porta index'],
    hvFreq: ['Total power', 'VLF power', 'LF power', 'HF power', 'LF/HF', 'LF nu', 'HF nu'],
    hvNonlin: ['DFA α1', 'DFA α2', 'SampEn', 'MSE CI', 'SymDyn 0V', 'SymDyn 1V', 'SymDyn 2LV', 'SymDyn 2UV', 'Decel cap', 'Accel cap', 'PIP']
  };
  /* Rows of the same table group that stand on Sleep & Surges and not here. */
  const ELSEWHERE = ['Resp rate', 'CVHR index', 'CVHR events', 'Total sleep', 'NREM', 'REM'];
  const BANDS = { 'VLF power': 'vlf', 'LF power': 'lf', 'HF power': 'hf' };

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  /** One row of the full table as `{ name, badge, value, unit, range, cls, status, note, cite }`. */
  function readRow(tr) {
    const c = [...tr.cells].map((x) => x.textContent.trim());
    if (c.length < 6) return null;
    const badge = tr.cells[0].querySelector('.ev');
    /* The first cell holds the badge and then the name, so the name is the text of the cell after the badge. */
    const name = [...tr.cells[0].childNodes]
      .filter((n) => n !== badge)
      .map((n) => n.textContent)
      .join('')
      .trim();
    return { name, badge, value: c[1], unit: c[2], range: c[3], cls: tr.cells[1].className, status: c[4], note: c[5], cite: badge ? (badge.title || '').replace(/^[^—]*— /, '') : '' };
  }

  function table(rows, bands) {
    const t = el('table', 'hv-t'),
      head = t.createTHead().insertRow(),
      body = t.createTBody();
    for (const h of ['Metric', 'Value', 'Range', 'Status']) {
      const th = el('th', '', h);
      th.scope = 'col';
      head.append(th);
    }
    for (const q of rows) {
      const tr = body.insertRow(),
        name = el('th', 'hv-n');
      name.scope = 'row';
      name.append(el('span', 'hv-l', q.name));
      if (q.badge) name.append(' ', q.badge.cloneNode(true));
      if (q.note) name.append(el('small', '', q.note));
      const share = bands && bands[q.name];
      if (fin(share)) {
        const bar = el('i', 'hv-bar');
        bar.style.setProperty('--w', (share * 100).toFixed(1) + '%');
        name.append(bar);
      }
      tr.append(name);
      const v = tr.insertCell();
      v.className = 'hv-v ' + q.cls;
      v.append(el('b', '', q.value));
      if (q.unit && q.unit !== '—' && q.value !== '—') v.append(el('small', '', q.unit));
      tr.insertCell().textContent = q.range;
      const s = tr.insertCell();
      s.className = q.cls;
      s.textContent = q.status;
    }
    return t;
  }

  /** The three bands of a spectrum as shares of the largest one. An absent band has no bar. */
  function bandShares(r) {
    const vals = Object.values(BANDS).map((k) => r[k]);
    const top = Math.max(...vals.filter(fin));
    const out = {};
    if (top > 0) for (const name in BANDS) if (fin(r[BANDS[name]])) out[name] = r[BANDS[name]] / top;
    return out;
  }

  /** The basis of a row that does not come from the whole recording, or '' for a row that does. The analysis
      takes one representative 5-minute window for these rows, and `poincareRepTMin` holds the start of that
      window. With no such window the rows come from the whole recording, also in a long one. */
  const REP = 'one representative 5-min window',
    REP_NONLIN = ['DFA α1', 'DFA α2', 'SampEn', 'SymDyn 0V', 'SymDyn 1V', 'SymDyn 2LV', 'SymDyn 2UV'],
    REP_POINCARE = ['SD1', 'SD2', 'SD1/SD2', 'Ellipse area'],
    WHOLE = ['Guzik index', 'Porta index'];
  function basisOf(name, r) {
    if (r.poincareRepTMin == null) return '';
    if (REP_NONLIN.includes(name)) return REP;
    if (!r.poincareRep) return '';
    return REP_POINCARE.includes(name) ? REP : WHOLE.includes(name) ? 'whole recording' : '';
  }

  let R = null;
  /** Fills the groups from the finished table. It runs again each time the app draws the table. */
  function fill() {
    const src = $('tblBody');
    if (!R || !src) return;
    const rows = new Map();
    for (const tr of src.rows) {
      const q = readRow(tr);
      if (!q || rows.has(q.name)) continue;
      /* The status beside this row is about the number, so the note names the method only. */
      q.note = q.note.replace(' (mortality marker)', '');
      const basis = q.value === '—' ? '' : basisOf(q.name, R);
      if (basis) q.note = (q.note ? q.note + ' · ' : '') + basis;
      rows.set(q.name, q);
    }
    if (!rows.size) return;
    const cites = [];
    for (const id in GROUPS) {
      const host = $(id);
      if (!host) continue;
      const mine = GROUPS[id].filter((n) => rows.has(n)).map((n) => rows.get(n));
      host.replaceChildren(...(mine.length ? [table(mine, id === 'hvFreq' ? bandShares(R) : null)] : []));
      host.closest('.card').hidden = !mine.length;
      for (const q of mine) if (q.cite) cites.push(q);
    }
    /* The line under the plot names the four numbers that the table beside it now holds. What the table
       cannot say stays: which window the plot shows, and why there is no plot. */
    const line = $('poincareStats');
    if (line && rows.has('SD1')) line.replaceChildren(...[...line.children].filter((n) => n.classList.contains('pc-basis') || /no Poincaré/.test(n.textContent)));
    const list = $('hvCites');
    if (list)
      list.replaceChildren(
        ...cites.map((q) => {
          const li = el('li');
          li.append(el('b', '', q.name), ' ' + q.cite);
          return li;
        })
      );
  }

  /** Counts of the measured intervals in equal bins of 1/128 s, the bin of the Task Force. The app leaves the
      intervals across a gap and the filled ones out of `nnMeasured`: they are no beat interval. */
  const BIN = 1000 / 128;
  function bins(nn) {
    const at = new Map();
    let lo = Infinity,
      hi = -Infinity;
    for (const v of nn || []) {
      if (!fin(v)) continue;
      const k = Math.floor(v / BIN);
      at.set(k, (at.get(k) || 0) + 1); // absence-ok: a counter starts at 0
      if (k < lo) lo = k;
      if (k > hi) hi = k;
    }
    return at.size ? { lo, hi, at } : null;
  }
  function histogram(nn) {
    const h = bins(nn);
    if (!h || h.hi - h.lo > 2000) return '';
    const W = 340,
      H = 350,
      L = 14,
      B = 30,
      T = 12,
      n = h.hi - h.lo + 1;
    let top = 0;
    for (const c of h.at.values()) if (c > top) top = c;
    const w = (W - 2 * L) / n;
    let d = '';
    for (const [k, c] of h.at) {
      const x = L + (k - h.lo) * w,
        y = H - B - (c / top) * (H - B - T);
      d += `M${x.toFixed(1)} ${H - B}V${y.toFixed(1)}h${Math.max(0.6, w - (w > 3 ? 1 : 0)).toFixed(1)}V${H - B}Z`;
    }
    let ticks = '';
    const a = h.lo * BIN,
      b = (h.hi + 1) * BIN,
      step = [50, 100, 200, 500, 1000].find((s) => (b - a) / s <= 5) || 2000;
    for (let v = Math.ceil(a / step) * step; v <= b; v += step) {
      const x = L + ((v - a) / (b - a)) * (W - 2 * L);
      if (x > 24 && x < W - 24) ticks += `<text x="${x.toFixed(1)}" y="${H - 9}" text-anchor="middle">${v}</text>`;
    }
    return `<svg class="hv-hist" viewBox="0 0 ${W} ${H}" role="img" aria-label="Distribution of the beat intervals in milliseconds"><path class="b" d="${d}"/><path class="x" d="M${L} ${H - B}H${W - L}"/>${ticks}</svg>`;
  }

  const badge = (l) => (window.evBadge ? window.evBadge(l) : '');

  /* ── THE SPECTRUM ── the curve that the bands come from. The band edges are the ones of the table. */
  const EDGES = [
      ['VLF', 0.003, 0.04],
      ['LF', 0.04, 0.15],
      ['HF', 0.15, 0.4]
    ],
    F_END = 0.4;
  /** The highest bin of a band as an index, or null. A highest bin at an end of the band belongs to a slope
      that goes on in the next band, so it is no peak. `top` is the highest frequency that the beats carry. */
  function bandPeak(s, lo, hi, top) {
    let k = null,
      first = null,
      last = null;
    for (let i = 0; i < s.psd.length; i++) {
      const f = s.fLoHz + i * s.stepHz;
      if (f < lo || f >= hi || f > top || !fin(s.psd[i])) continue;
      if (first == null) first = i;
      last = i;
      if (k == null || s.psd[i] > s.psd[k]) k = i;
    }
    return k == null || k === first || k === last || !(s.psd[k] > 0) ? null : k;
  }
  /** One drawing of the curve in the given size, or null when the curve holds no power. */
  function specSvg(s, kind, W, H) {
    const L = 62,
      RT = W - 10,
      T = 26,
      B = H - 34;
    const top = fin(s.nyquistHz) && s.nyquistHz < F_END ? s.nyquistHz : F_END,
      spread = s.q1 && s.q3;
    let hi = 0;
    for (const v of spread ? s.q3 : s.psd) if (v > hi) hi = v;
    if (!(hi > 0)) return null;
    const step = [1, 2, 2.5, 5, 10].map((m) => m * 10 ** Math.floor(Math.log10(hi / 4))).find((q) => hi / q <= 4.5);
    hi = Math.ceil(hi / step) * step;
    const x = (f) => (L + (f / F_END) * (RT - L)).toFixed(1),
      y = (v) => (B - (v / hi) * (B - T)).toFixed(1),
      at = (i) => s.fLoHz + i * s.stepHz;
    const path = (a) => a.map((v, i) => `${i ? 'L' : 'M'}${x(at(i))} ${y(v)}`).join('');
    const band = spread
      ? `<path class="q" d="${path(s.q3)}${s.q1
          .map((v, i) => `L${x(at(i))} ${y(v)}`)
          .reverse()
          .join('')}Z"/>`
      : '';
    let grid = '';
    for (let v = 0; v <= hi + step / 2; v += step)
      grid += `<path class="${v ? 'g' : 'x'}" d="M${L} ${y(v)}H${RT}"/><text x="${L - 8}" y="${y(v)}" dy=".35em" text-anchor="end">${(+v.toPrecision(6)).toLocaleString('en-US')}</text>`;
    for (const f of [0, 0.1, 0.2, 0.3, 0.4]) grid += `<text x="${x(f)}" y="${B + 20}" text-anchor="${f === F_END ? 'end' : 'middle'}">${f}</text>`;
    const parts = EDGES.map(
      ([name, a, b], i) => `${i ? `<path class="e" d="M${x(a)} ${T}V${B}"/>` : ''}<text class="n" x="${((+x(a) + +x(b)) / 2).toFixed(1)}" y="15" text-anchor="middle">${name}</text>`
    ).join('');
    const dots = EDGES.slice(1)
      .map(([, a, b]) => bandPeak(s, a, b, top))
      .filter((k) => k != null)
      .map((k) => {
        const cx = +x(at(k)),
          left = cx > RT - 70; // the label of a point near the right end stands on its left
        return `<circle cx="${cx}" cy="${y(s.psd[k])}" r="5"/><text class="p" x="${cx + (left ? -9 : 9)}" y="${Math.max(T + 10, +y(s.psd[k]) - 4)}"${left ? ' text-anchor="end"' : ''}>${at(k).toFixed(2)} Hz</text>`;
      })
      .join('');
    const cut = top < F_END ? `<rect class="h" fill="url(#hvSpecCut-${kind})" x="${x(top)}" y="${T}" width="${(RT - +x(top)).toFixed(1)}" height="${B - T}"/>` : '';
    return {
      dots: !!dots,
      cut: !!cut,
      svg:
        `<svg class="hv-spec ${kind}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Power density by frequency, from 0 to 0.4 Hz">` +
        `<defs><pattern id="hvSpecCut-${kind}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V8"/></pattern></defs>` +
        `${grid}${parts}${band}<path class="l" d="${path(s.psd)}"/>${cut}${dots}</svg>`
    };
  }
  function spectrum(r) {
    const s = r.spectrum;
    if (!s || !s.psd || s.psd.length < 3) return `<p class="hv-p">There is no spectrum: ${window.ECGNight ? window.ECGNight.why(r.bandsAbsentReason || 'the analysis stated no reason') : ''}.</p>`;
    /* A phone gets a drawing of its own width, so that its labels keep their size and their place. */
    const wide = specSvg(s, 'wide', 1000, 300),
      phone = specSvg(s, 'phone', 340, 230);
    if (!wide) return '<p class="hv-p">There is no spectrum: the curve holds no power.</p>';
    const one = s.basis === 'epoch-median' ? 'The curve comes from one five-minute window.' : 'The curve comes from the whole recording.';
    const says = s.curves > 1 ? `The curve is the median of ${s.curves} five-minute windows, and the shaded area around it holds the middle half of them.` : one;
    return (
      `<div class="mini-h">${badge('Total power')}Power density by frequency</div>` +
      wide.svg +
      phone.svg +
      `<div class="hv-key"><span>Across: frequency in Hz. Up: power density in ms² per Hz.</span>${wide.dots ? '<span><i class="d"></i>the highest point of this curve in LF and in HF</span>' : ''}${wide.cut ? '<span><i class="h"></i>Too few beats per second to show this part</span>' : ''}</div>` +
      `<p class="hv-p">${says} It shows where the power is.${s.curves > 1 ? ' The area under it is usually smaller than the numbers below, so do not compare the two.' : ''}</p>`
    );
  }
  /* A value of each 5-minute window. The series of the app holds a refused window as a null point. */
  function trend(r, key, label, title, unit, digits, color) {
    const pts = window.ECGUI.epochSeries(r.epochs, r.epochsRefused)[key];
    if (pts.filter((p) => fin(p.y)).length < 3) return '';
    const h = (x) => (x / 60).toFixed(1) + 'h';
    return `<div><div class="mini-h">${badge(label)}${title}</div>${window.ECGUI.lineChart(pts, color, { W: 680, H: 140, label: title, offScale: key === 'lfhf', xfmt: h, yfmt: (y) => y.toFixed(digits) + unit })}</div>`;
  }

  /* ── THE TIME AXIS AND THE LABEL SIZE ── the charts come with elapsed time ("1.2h", "73m") and scale
     with their card. This part writes the clock time on them and gives all labels one size on the screen.
     The number is the seconds in one unit of the x axis of that chart. */
  const CLOCKED = { tachoBody: 60, trendBody: 60, hvTrendBody: 60, stabilityBody: 3600, morphIntervals: 60, sqDriftCard: 60 },
    SIZED = [...Object.keys(CLOCKED), 'hvDistBody', 'hvSpecBody', 'poincareBody', 'btDots', 'btMatch'],
    STEPS = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600, 43200, 86400],
    LABEL_PX = () => (typeof innerWidth === 'number' && innerWidth > 720 ? 11 : 12), // `--chart-fs` of dex-ui.css
    CHAR = 0.6; // the width of one character of the label font, in parts of its size
  /** The full clock steps between two x values. Null with no start time, or when fewer than two fit. */
  function clockTicks(t0Ms, x0, x1, unit, most) {
    if (!fin(t0Ms)) return null;
    const day = ((t0Ms / 1000) % 86400) + (t0Ms < 0 ? 86400 : 0),
      a = x0 * unit + day,
      b = x1 * unit + day,
      step = STEPS.find((s) => (b - a) / s <= most);
    if (!step) return null;
    const out = [];
    for (let t = Math.ceil(a / step) * step; t <= b; t += step) out.push({ x: (t - day) / unit, label: new Date(t * 1000).toISOString().slice(11, 16) });
    return out.length < 2 ? null : out;
  }
  /** One size in screen pixels: the full size, or the largest one that fits the left margin of each chart. */
  function labelPx(charts) {
    let px = LABEL_PX();
    for (const c of charts) if (c.left > 0 && c.chars > 0) px = Math.min(px, ((c.left - 8) / (c.chars * CHAR)) * c.scale);
    return px;
  }
  function axes() {
    if (!R) return;
    const seen = [];
    for (const id of SIZED) {
      const host = $(id);
      if (!host) continue;
      for (const svg of host.querySelectorAll('svg[viewBox]')) {
        const ctm = svg.getScreenCTM && svg.getScreenCTM(); // the box also holds a border and a padding
        const scale = ctm ? ctm.d : svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
        if (!(scale > 0)) continue; // the page is closed; it comes here again when it opens
        const night = CLOCKED[id] && svg.dataset.nightX ? svg.dataset.nightX.split(' ').map(Number) : null;
        const chars = night ? Math.max(0, ...[...svg.querySelectorAll('text[text-anchor="end"]:not([class])')].filter((t) => +t.getAttribute('x') < night[2]).map((t) => t.textContent.length)) : 0;
        seen.push({ svg, id, scale, night, chars, left: night ? night[2] : 0 });
      }
    }
    const px = labelPx(seen);
    for (const { svg, id, scale, night } of seen) {
      const size = px / scale;
      svg.classList.add('hv-one');
      svg.style.setProperty('--hv-fs', size.toFixed(2) + 'px');
      if (!night) continue;
      for (const old of svg.querySelectorAll('.lc-clock')) old.remove();
      const [x0, x1, l, rt] = night,
        own = svg.querySelector('.lc-x'),
        ticks = own && clockTicks(R.t0Ms, x0, x1, CLOCKED[id], Math.max(2, Math.floor((rt - l) / (size * CHAR * 5 * 1.6))));
      svg.classList.toggle('hv-clock', !!ticks);
      const head = svg.previousElementSibling,
        basis = head && head.querySelector('.lc-basis'); // the line above a drift chart names its time axis
      if (basis) basis.textContent = ticks ? 'time of day' : 'hours from the first sample';
      for (const t of ticks || []) {
        const n = own.cloneNode(false);
        n.setAttribute('class', 'lc-clock');
        n.setAttribute('x', (l + ((t.x - x0) / (x1 - x0)) * (rt - l)).toFixed(1));
        n.textContent = t.label;
        svg.appendChild(n);
      }
    }
  }

  /** Called by `renderOverview` for each recording that the page shows. The table comes after it. */
  function render(scope) {
    const r = scope.data;
    if (!r || !window.ECGUI) return;
    R = r;
    const C = window.ECGUI.COLORS,
      more = $('hvTrendBody'),
      dist = $('hvDistBody');
    if (more) {
      const html = trend(r, 'sdnn', 'SDNN', 'SDNN per 5-min epoch', ' ms', 0, C.teal) + trend(r, 'lfhf', 'LF/HF', 'LF/HF per 5-min epoch', '', 1, C.purple || C.blue);
      more.innerHTML = html;
      more.closest('.card').hidden = !html;
    }
    if (dist) {
      const svg = histogram(r.nnMeasured),
        html = svg && `<div class="mini-h">${badge('Mean RR')}Beats per bin of 1/128 s</div>${svg}`;
      dist.innerHTML = html;
      dist.closest('.card').hidden = !html;
    }
    if ($('hvSpecBody')) $('hvSpecBody').innerHTML = spectrum(r);
    axes();
  }

  const src = $('tblBody');
  if (src && typeof MutationObserver === 'function') new MutationObserver(fill).observe(src, { childList: true });
  /* The charts are drawn again at their own times, a closed page has no width, and a card changes its width. */
  if (doc.body && typeof MutationObserver === 'function') {
    const again = new MutationObserver(axes);
    for (const id of SIZED) if ($(id)) again.observe($(id), { childList: true });
    again.observe(doc.body, { attributes: true, attributeFilter: ['data-dx'] });
    window.addEventListener('resize', axes);
  }

  window.ECGHrv = { render, fill, readRow, bins, histogram, bandShares, bandPeak, spectrum, basisOf, clockTicks, labelPx, axes, GROUPS, ELSEWHERE };
})();
