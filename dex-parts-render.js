/*
 * dex-parts-render.js: the display parts that each Dex app draws with (icon, number card, small trend, line chart)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no metric and reads no recording. It turns finished values into markup.
 * An absent value is "—" with its reason in the line below, and an absent stretch is a gap, never a line.
 * It is a plain script and loads BEFORE the render file of the app. The look of each part is in `dex-ui.css`.
 * Exposes window.DexParts
 *
 * WHAT THE PAGE GIVES: one `<symbol id="i-NAME">` for each icon, and `window.evBadge(label)`, which returns the
 * evidence mark of the registry of the app. `label` is a metric name that the registry knows.
 */
((global) => {
  'use strict';

  /* THE CHART COLOURS ARE THE PAGE'S TOKENS, so one drawing serves both themes: an SVG attribute takes
     `var()` as any style does, and the browser resolves it again when the theme changes. The literal
     after each comma is the dark value, for a document that does not carry the stylesheet. */
  const COLORS = {
    teal: 'var(--teal,#3DE0D0)',
    blue: 'var(--blue,#58A6FF)',
    green: 'var(--green,#39D98A)',
    amber: 'var(--amber,#FFB84D)',
    red: 'var(--red,#FF6B7A)',
    purple: 'var(--purple,#a78bfa)',
    grid: 'var(--chart-grid,rgba(255,255,255,.07))',
    axis: 'var(--chart-axis,rgba(255,255,255,.14))',
    dim: 'var(--dim,#6F8096)'
  };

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

  const num = (v, d) => (v == null || !Number.isFinite(v) ? '—' : d == null ? String(v) : v.toFixed(d));
  const icon = (n) => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const badge = (label) => (typeof window.evBadge === 'function' ? window.evBadge(label) : '');

  /* A chart is drawn at a fixed width and scaled to its card. A phone card is half as wide as a desktop
     card, so there the same chart is drawn on fewer units: it keeps its height and its label size. */
  function chartW(w) {
    return typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches ? 460 : w;
  }
  /* §∅ — A MISSING STRETCH IS A GAP. A series that leaves out its refused epochs, or a beat series
     across a dropout, holds no null at the hole, so a chart rules one straight line over it. This
     puts one empty point into each step wider than `maxStep`. With no `maxStep` the limit is 1.5 times
     the median step, so an epoch grid finds its own missing epochs. The input is not changed. */
  function breakAtGaps(pts, maxStep, centred) {
    const steps = [];
    for (let i = 1; i < pts.length; i++) steps.push(pts[i].x - pts[i - 1].x);
    if (!steps.length) return pts.slice();
    const lim = maxStep > 0 ? maxStep : 1.5 * steps.slice().sort((a, b) => a - b)[steps.length >> 1];
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (steps[i - 1] > lim) out.push({ x: (pts[i - 1].x + pts[i].x) / 2, y: null });
      out.push(pts[i]);
    }
    /* Points that carry a value are windows with the stamp of their start. The caller says so when the stamp
       is the middle, as in the motion trace: the hatch then reaches half a step past each neighbour. */
    if (pts[0].y !== undefined && !(maxStep > 0) && !centred) out.win = lim / 1.5;
    return out;
  }
  /* The smallest and the largest value of a list, by a loop. `Math.max.apply` and a spread put each value
     on the call stack, and a list of about 130,000 values ends in a RangeError. An empty list gives
     Infinity and -Infinity, as `Math.min()` and `Math.max()` do. */
  function extent(ys) {
    let lo = Infinity,
      hi = -Infinity;
    for (let i = 0; i < ys.length; i++) {
      lo = Math.min(lo, ys[i]);
      hi = Math.max(hi, ys[i]);
    }
    return [lo, hi];
  }
  /* The top of an axis when one or two values stand far above all others: the largest value inside
     P90 + 2 x (P90 - P10). Null when nothing stands out, or when more than a tenth of the values do. */
  function outlierTop(ys) {
    const v = ys.filter(Number.isFinite).sort((a, b) => a - b);
    if (v.length < 12) return null;
    const p10 = v[Math.floor(0.1 * (v.length - 1))],
      p90 = v[Math.floor(0.9 * (v.length - 1))];
    if (!(p90 > p10)) return null;
    const lim = p90 + 2 * (p90 - p10);
    const inside = v.filter((y) => y <= lim);
    return inside.length === v.length || v.length - inside.length > v.length / 10 ? null : inside[inside.length - 1];
  }
  /* ── A STRETCH THAT THE ANALYSIS LEFT OUT IS HATCHED ── a chart holds an empty point there, so the
     line already breaks. Each empty stretch reaches half a step past its neighbours: the points of a
     5-minute grid stand 5 minutes apart, and the empty window is 5 minutes wide, not 10. */
  function leftOut(pts) {
    const win = pts.win > 0 ? pts.win : 0; // the window of a point starts at the point, so nothing is halved
    const steps = [];
    for (let i = 1; i < pts.length; i++) if (Number.isFinite(pts[i].y) && Number.isFinite(pts[i - 1].y)) steps.push(pts[i].x - pts[i - 1].x);
    const half = steps.length ? steps.sort((a, b) => a - b)[steps.length >> 1] / 2 : 0;
    const out = [];
    let last = null;
    for (let i = 0; i < pts.length; i++) {
      if (Number.isFinite(pts[i].y)) {
        last = pts[i].x;
        continue;
      }
      let j = i;
      while (j + 1 < pts.length && !Number.isFinite(pts[j + 1].y)) j++;
      const next = j + 1 < pts.length ? pts[j + 1].x : null;
      if (win) out.push({ a: last == null ? pts[i].x : last + win, b: next == null ? pts[j].x + win : next });
      else out.push({ a: last == null ? pts[i].x - half : last + half, b: next == null ? pts[j].x + half : next - half });
      i = j;
    }
    return out.filter((o) => o.b > o.a);
  }
  /* The stripes lean to the left, as those of the time line (`.tl-hatch` in dex-ui.css) do. */
  const hatchDef = (id) =>
    `<pattern id="${id}h" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="1.6" height="6" fill="${COLORS.dim}" fill-opacity=".6"/></pattern>`;
  const LEFT_OUT = 'left out of the analysis',
    capital = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  /* `why` is the text of the app for the hatching, for the tip and the note. Escape file text. */
  const hatchRect = (id, x0, x1, y0, y1, why) =>
    `<rect class="lc-hatch" x="${x0.toFixed(1)}" y="${y0}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="${y1 - y0}" fill="url(#${id}h)"><title>${capital(why || LEFT_OUT)}</title></rect>`;
  const hatchNote = (x, why) => `<text class="lc-hatch-note" x="${x}" y="9" fill="${COLORS.dim}" font-size="9" text-anchor="end">hatched: ${why || LEFT_OUT}</text>`;
  /** The labels of a time axis: the full clock steps when the format has a clock, else even steps from edge to edge. */
  function axisStops(xmn, xmx, width, xfmt) {
    const full = xfmt && xfmt.full ? xfmt.full(xmn, xmx, Math.max(2, Math.floor(width / 56))) : null;
    if (full) return full;
    return [0, 1, 2, 3, 4, 5].map((i) => {
      const x = xmn + (i * (xmx - xmn)) / 5;
      return { x, label: xfmt ? xfmt(x) : x.toFixed(0) };
    });
  }
  function lineChart(pts, color, opts) {
    opts = opts || {};
    const W = chartW(opts.W || 680),
      H = opts.H || 150,
      P = { l: opts.yfmt ? (W < 600 ? 80 : 62) : 46, r: 14, t: 14, b: W < 600 ? 30 : 26 }, // a phone draws larger labels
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
    if (pts.win > 0) xmx += pts.win;
    /* `opts.offScale`: one epoch far above the rest flattens the line of the whole night. The axis then
       ends at the rest, and each value above it stays on the chart as a marker with its number. */
    const top = opts.offScale ? outlierTop(pts.map((p) => p.y)) : null;
    if (top != null) ymx = top;
    const holes = leftOut(pts);
    if (top != null && holes.length) P.t = 28; // the hatch note and the off-scale numbers each get a line
    if (ymx === ymn) ymx = ymn + 1;
    if (xmx === xmn) xmx = xmn + 1;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn)) * (W - P.l - P.r);
    const sy = (y) => H - P.b - ((Math.min(y, top != null ? top : y) - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    const over = top == null ? [] : pts.filter((p) => Number.isFinite(p.y) && p.y > top);
    /* Each value above the axis keeps its marker. Markers that stand close together share one number, the
       highest, and it stands beside the last of them, so no number covers a marker. */
    const say = (p) => (opts.yfmt ? opts.yfmt(p.y) : p.y.toFixed(0)) + ', off scale',
      wide = (t) => 13 + t.length * (W < 600 ? 10 : 8),
      groups = [];
    for (const p of over) {
      const g = groups[groups.length - 1];
      if (g && sx(p.x) - sx(g[g.length - 1].x) < wide('highest ' + say(p)) + 8) g.push(p);
      else groups.push([p]);
    }
    const overMarks = groups
      .map((g) => {
        const high = g.reduce((a, b) => (b.y > a.y ? b : a)),
          text = (g.length > 1 ? 'highest ' : '') + say(high),
          last = sx(g[g.length - 1].x),
          left = last + wide(text) > W && sx(g[0].x) - P.l > W - last, // the side with more room
          x = left ? sx(g[0].x) - 8 : last + 8;
        return (
          g.map((p) => `<path class="lc-over" d="M${sx(p.x).toFixed(1)} ${P.t - 9}l5 8h-10z" fill="${COLORS.amber}"><title>${say(p)}</title></path>`).join('') +
          `<text x="${x.toFixed(1)}" y="${P.t - 2}" fill="${COLORS.amber}" font-size="9" text-anchor="${left ? 'end' : 'start'}" font-family="IBM Plex Mono,monospace">${text}</text>`
        );
      })
      .join('');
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
    /* `opts.xt` names the ticks of an axis with natural stops (degrees); a stop past the data is left out. */
    const xt = opts.xt ? opts.xt.filter((x) => x >= xmn && x <= xmx).map((x) => ({ x, label: opts.xfmt ? opts.xfmt(x) : x.toFixed(0) })) : axisStops(xmn, xmx, W - P.l - P.r, opts.xfmt);
    const med = opts.med;
    const marks = (opts.marks || [])
      .map((m) => `<line x1="${sx(m).toFixed(1)}" y1="${P.t}" x2="${sx(m).toFixed(1)}" y2="${H - P.b}" stroke="var(--surge,${COLORS.purple})" stroke-width="1" opacity=".5"/>`)
      .join('');
    const gid = 'g' + Math.random().toString(36).slice(2, 7);
    const hatch = holes.map((o) => hatchRect(gid, sx(Math.max(xmn, o.a)), sx(Math.min(xmx, o.b)), P.t, H - P.b, opts.hatchWhy)).join('');
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${opts.label || 'Line chart'}"${opts.xt ? '' : ` data-night-x="${xmn} ${xmx} ${P.l} ${W - P.r} ${P.t} ${H - P.b}"`} style="width:100%;height:auto">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${color}" stop-opacity=".22"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </linearGradient>${hatch ? hatchDef(gid) : ''}</defs>
    ${hatch}${hatch ? hatchNote(W - P.r, opts.hatchWhy) : ''}
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="${COLORS.axis}"/>
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="${COLORS.axis}"/>
    ${med != null ? `<line x1="${P.l}" y1="${sy(med).toFixed(1)}" x2="${W - P.r}" y2="${sy(med).toFixed(1)}" stroke="${color}" stroke-dasharray="4 4" opacity=".5"/>` : ''}
    <text x="${P.l - 6}" y="${(sy(ymx) + 4).toFixed(1)}" fill="${COLORS.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${opts.yfmt ? opts.yfmt(ymx) : ymx.toFixed(0)}</text>
    <text x="${P.l - 6}" y="${sy(ymn).toFixed(1)}" fill="${COLORS.dim}" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${opts.yfmt ? opts.yfmt(ymn) : ymn.toFixed(0)}</text>
    ${xt.map((t) => `<text class="lc-x" x="${sx(t.x).toFixed(1)}" y="${H - 7}" fill="${COLORS.dim}" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${t.label}</text>`).join('')}
    ${marks}
    <path d="${area}" fill="url(#${gid})"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>
    ${dots}${overMarks}
  </svg>`;
  }

  /* A small trend with no axis. It breaks at a null, as `lineChart` does. */
  function sparkline(pts) {
    const fin = pts.filter((p) => Number.isFinite(p.y));
    if (fin.length < 2) return '';
    const xs = pts.map((p) => p.x),
      ys = fin.map((p) => p.y);
    const x0 = arrMinL(xs),
      x1 = arrMaxL(xs),
      y0 = arrMinL(ys),
      top = outlierTop(ys),
      y1 = top != null ? top : arrMaxL(ys);
    let d = '',
      up = true;
    for (const p of pts) {
      if (!Number.isFinite(p.y)) {
        up = true;
        continue;
      }
      d += (up ? 'M' : 'L') + (((p.x - x0) / (x1 - x0 || 1)) * 84 + 1).toFixed(1) + ' ' + (25 - ((Math.min(p.y, y1) - y0) / (y1 - y0 || 1)) * 22).toFixed(1);
      up = false;
    }
    return `<svg class="ov-spark" viewBox="0 0 86 28" aria-hidden="true"><path d="${d}"/></svg>`;
  }

  /* One number card: icon, name, evidence mark, value, unit, line below. "—" takes no unit. `extra` is markup
     after the text, for example a small trend. A part that the caller leaves out is empty text. The caller escapes each text that comes from a file. */
  const tile = (iconName, name, label, v, unit, sub, extra) =>
    `<div class="ov-tile"><div class="ov-ti">${icon(iconName)}</div><div class="ov-tb"><div class="ov-tl">${name}${badge(label)}</div><div class="ov-tv">${v}${v === '—' || unit == null ? '' : `<small>${unit}</small>`}</div><div class="ov-ts">${sub ?? ''}</div></div>${extra ?? ''}</div>`;

  /* The numbers of the side column get their evidence mark here, after the app has written them. `rules` pairs the
     text of a number with its label: [['[\\d.]+ bpm', 'Mean HR']]. A dash matches no rule, so it has no mark. Only text
     is read, never a tag, and one pass covers all rules, so no rule reads the mark of another one. */
  const sideMarks = (html, rules) => {
    const any = new RegExp(rules.map((r) => '(' + r[0] + ')').join('|'), 'g');
    return html
      .split(/(<[^>]*>)/)
      .map((s) => (s[0] === '<' ? s : s.replace(any, (t, ...hit) => `<span class="side-val">${badge(rules[hit.slice(0, rules.length).findIndex((h) => h != null)][1])}${t}</span>`)))
      .join('');
  };
  /* `parts` names the text boxes inside the host. The buttons around them stay, and so do their click handlers. */
  function markSide(id, parts, rules) {
    const host = document.getElementById(id);
    if (!host) return;
    const run = () => {
      for (const el of parts ? host.querySelectorAll(parts) : [host]) {
        const now = el.innerHTML,
          marked = el.querySelector('.side-val') ? now : sideMarks(now, rules);
        if (marked !== now) el.innerHTML = marked; // no write without a change: a write wakes this observer again
      }
    };
    run();
    new MutationObserver(run).observe(host, { childList: true });
  }

  global.DexParts = {
    sideMarks,
    markSide,
    COLORS,
    chartW,
    breakAtGaps,
    outlierTop,
    leftOut,
    hatchDef,
    hatchRect,
    hatchNote,
    extent,
    axisStops,
    lineChart,
    sparkline,
    num,
    icon,
    badge,
    tile,
    arrMinL,
    arrMaxL
  };
})(window);
