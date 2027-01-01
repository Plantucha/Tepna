/*
 * glucodex-pages-render.js: the pages of GlucoDex (number cards, charts, tables and the time line of one day)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file draws finished values of the result and calculates no metric. It counts readings that the
 * result holds (at each level, on each day) and it places them on a clock. An absent value is "—" with its reason,
 * and a stretch with no reading is a hatch, never a line and never 0.
 * It is a plain script. It loads after dex-parts-render.js and dex-timeline-render.js and before the app.
 * Exposes window.GluPages = { render(result, { meals }), clear(), model(result), select(day) }
 *
 * All times are floating wall-clock milliseconds, read with getUTC* only (the Clock Contract).
 */
((global) => {
  'use strict';

  const DAY = 864e5,
    LOW = 70,
    HIGH = 180,
    ROWS = 14;
  const fin = Number.isFinite;
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const $ = (id) => document.getElementById(id);
  const esc = (s) => global.escapeHTML(s);
  /** The one place where this file writes HTML. Each text from a file goes through esc() first. */
  function put(host, html) {
    if (host) host.innerHTML = html;
  }
  const ev = (label) => (label && global.evBadge ? `<span class="gl-mk">${global.evBadge(label)}</span>` : '');
  /** "1 day", "12.76 days". */
  const nDays = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
  const G = () => global.GluDisp;
  const p2 = (v) => String(v).padStart(2, '0');

  /* ── words for numbers ── */
  const nf = (v) => (fin(v) ? v.toLocaleString('en-US') : '—');
  /** A clock time from seconds of a day; 86400 reads 24:00. */
  const hm = (sec) => p2(Math.floor(Math.round(sec / 60) / 60)) + ':' + p2(Math.round(sec / 60) % 60);
  const clockOf = (ms) => hm((((ms % DAY) + DAY) % DAY) / 1000);
  const dayName = (ms) => WD[new Date(ms).getUTCDay()] + ' ' + new Date(ms).getUTCDate() + ' ' + MON[new Date(ms).getUTCMonth()];
  /** Minutes as "7 h 39 min". An absent time is a dash. */
  function dur(min) {
    if (!fin(min)) return '—';
    const m = Math.round(min),
      d = Math.floor(m / 1440),
      h = Math.floor((m % 1440) / 60);
    if (d) return d + ' d ' + h + ' h';
    return h ? h + ' h ' + (m % 60) + ' min' : m + ' min';
  }
  /** A glucose value in the unit of the page; null stays null. */
  const g = (v) => (fin(v) ? G().val(v) : null);
  const signed = (v) => (v == null ? null : (v > 0 ? '+' : '') + v);
  const sum2 = (a, b) => (fin(a) && fin(b) ? +(a + b).toFixed(1) : null);
  const band = () => G().range(LOW, HIGH);

  // ── the model: the readings of the result on calendar days ─────────────────
  const WORDS = {
    none: 'the sensor gave no reading',
    before: 'before the record starts',
    after: 'after the record ends',
    warm: 'warm-up of the sensor, left out',
    press: 'possible pressure low, left out',
    low: 'the sensor said Low, with no number',
    high: 'the sensor said High, with no number',
    few: 'fewer than 10 readings in this half hour',
    hidLow: 'Low values of the sensor hide the middle value of this half hour',
    hidHigh: 'High values of the sensor hide the middle value of this half hour'
  };
  const EDGE = { before: 1, after: 1 };

  /** Puts each reading and each absent stretch on its calendar day. Seconds count from 00:00 of that day. */
  function model(r) {
    const s = r.series,
      F = s.FLAG,
      N = s.N,
      why = { [F.GAP]: 'none', [F.GAP_LONG]: 'none', [F.WARMUP]: 'warm', [F.COMPRESSION]: 'press', [F.BELOW]: 'low', [F.ABOVE]: 'high' };
    const step = N > 1 ? Math.round((s.gT[1] - s.gT[0]) / 1000) : 300;
    const first = s.gT[0],
      end = s.gT[N - 1] + step * 1000,
      d0 = Math.floor(first / DAY) * DAY,
      nd = Math.max(1, Math.ceil((end - d0) / DAY)),
      days = Array.from({ length: nd }, (_, k) => ({ k, t: d0 + k * DAY, pts: [], cens: [], holes: [], edge: false }));
    const hole = (day, a, b, reason) => {
      const last = day.holes[day.holes.length - 1];
      if (last && last.reason === reason && a - last.b <= 1) last.b = b;
      else if (b > a) day.holes.push({ a, b, reason });
    };
    const vals = [];
    if (first > d0) hole(days[0], 0, (first - d0) / 1000, 'before');
    for (let i = 0; i < N; i++) {
      const k = Math.floor((s.gT[i] - d0) / DAY),
        a = (s.gT[i] - days[k].t) / 1000;
      const reason = why[s.gF[i]] || (fin(s.gV[i]) ? null : 'none');
      if (reason) {
        if (reason === 'low' || reason === 'high') days[k].cens.push({ s: a, reason });
        hole(days[k], a, Math.min(86400, a + step), reason);
        if (a + step > 86400 && days[k + 1]) hole(days[k + 1], 0, a + step - 86400, reason);
      } else {
        days[k].pts.push({ s: a, v: s.gV[i] });
        vals.push(s.gV[i]);
      }
    }
    const tail = (end - days[nd - 1].t) / 1000;
    if (tail < 86400) hole(days[nd - 1], tail, 86400, 'after');
    for (const d of days) {
      d.edge = d.holes.some((h) => EDGE[h.reason]);
      d.res = (r.daily || []).find((x) => x.startMs >= d.t && x.startMs < d.t + DAY) || null;
    }
    let min = Infinity,
      max = -Infinity;
    for (const v of vals) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return { step, first, end, d0, nd, days, vals, lo: Math.min(60, Math.floor(min / 10) * 10), hi: Math.max(200, Math.ceil(max / 10) * 10) };
  }
  const inDay = (list, d) => (list || []).filter((x) => x.startMs >= d.t && x.startMs < d.t + DAY);
  /** The reading at one second of a day, or null. */
  function valueAt(d, sec, step) {
    const p = d.pts.find((q) => sec >= q.s && sec < q.s + step);
    return p ? p.v : null;
  }
  const runsOf = (list, step) => {
    const out = [];
    for (const p of list) {
      const q = out[out.length - 1];
      if (q && p.s - q[q.length - 1].s <= step + 1) q.push(p);
      else out.push([p]);
    }
    return out;
  };
  /** One line for each run of readings. With many readings on one pixel, the lowest and the highest of them stay. */
  function trace(list, X, Y, step) {
    return runsOf(list, step)
      .map((run) => {
        const pts = [];
        let col = null;
        const flush = () => {
          if (!col) return;
          if (col.n < 3) pts.push(...col.all);
          else pts.push(...(col.lo.s < col.hi.s ? [col.lo, col.hi] : [col.hi, col.lo]));
          col = null;
        };
        for (const p of run) {
          const x = Math.round(X(p.s));
          if (!col || col.x !== x) {
            flush();
            col = { x, n: 0, all: [], lo: p, hi: p };
          }
          col.n++;
          if (col.n < 3) col.all.push(p);
          if (p.v < col.lo.v) col.lo = p;
          if (p.v > col.hi.v) col.hi = p;
        }
        flush();
        if (pts.length === 1) return `M${X(pts[0].s).toFixed(1)} ${Y(pts[0].v).toFixed(1)}h1.5`;
        return pts.map((p, i) => (i ? 'L' : 'M') + X(p.s).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join('');
      })
      .join('');
  }

  // ── parts of a page ────────────────────────────────────────────────────────
  const tile = (icon, name, label, v, unit, sub) => global.DexParts.tile(icon, name, label, v == null ? '—' : v, v == null || unit === '' ? null : unit, sub);
  const tiles = (list) => `<div class="ov-tiles">${list.map((c) => tile(...c)).join('')}</div>`;
  const card = (h, label, body, foot, more) => `<div class="card gl-card"><div class="card-h">${h} ${ev(label)}</div>${body}${foot ? `<p class="tl-foot">${foot}</p>` : ''}${more || ''}</div>`;
  /** All the days of a two-week record fit one view; a longer record moves by two weeks. */
  const dayRows = () => (M.nd <= 16 ? 16 : ROWS);
  const row = (name, label, v) => `<div class="gl-row"><span>${name} ${ev(label)}</span><b>${v}</b></div>`;
  const about = (list) =>
    `<div class="card gl-card"><div class="card-h">About these numbers</div><div class="gl-about">${list.map(([h, v, t, l]) => `<div><div class="gl-row"><span>${h} ${ev(l)}</span><b>${v}</b></div><p>${t}</p></div>`).join('')}</div></div>`;
  const nothing = (t) => `<p class="gl-none">${t}</p>`;
  /** A table that fits a phone when it is small, and says that it moves to the side when it is wide. */
  function table(head, rows, wide) {
    const t = `<table class="gl-table${wide ? ' wide' : ''}"><thead><tr>${head.map(([h, l]) => `<th>${h} ${ev(l)}</th>`).join('')}</tr></thead><tbody>${rows.map((c) => `<tr>${c.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    return wide ? `<p class="tl-foot gl-hint">Move the table to the side to see all columns ▸</p><div class="gl-side">${t}</div>` : t;
  }
  const svg = (W, H, body, label) => `<svg class="gl-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${label || 'Chart'}">${body}</svg>`;

  /** Bars, with a dashed place for an absent value. A value below 0 goes down from the 0 line. */
  function bars(list, W, H, o) {
    const opt = o || {},
      vs = list.map((x) => x.v).filter(fin);
    if (!vs.length) return nothing(opt.none || 'No value to draw.');
    const lo = Math.min(0, ...vs),
      hi = opt.top || Math.max(...vs, 0) || 1,
      top = 20,
      bottom = H - (lo < 0 ? 38 : 24),
      w = (W - 50) / list.length,
      Y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
    let out = `<path class="axis" d="M40 ${Y(0).toFixed(1)}H${W}"/><text x="34" y="${Y(hi) + 4}" text-anchor="end">${hi}</text><text x="34" y="${(Y(0) + 4).toFixed(1)}" text-anchor="end">0</text>`;
    if (lo < 0) out += `<text x="34" y="${Y(lo) + 4}" text-anchor="end">${lo}</text>`;
    list.forEach((x, i) => {
      const cx = 44 + i * w + w / 2,
        bw = Math.min(w > 8 ? w - 3 : w * 0.8, 90),
        X = (cx - bw / 2).toFixed(1);
      if (!fin(x.v)) out += `<rect class="none" x="${X}" y="${top}" width="${bw.toFixed(1)}" height="${bottom - top}"/>`;
      else {
        const y0 = Math.min(Y(0), Y(x.v));
        out += `<rect class="${x.c || ''}" x="${X}" y="${y0.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.abs(Y(x.v) - Y(0)).toFixed(1)}"/>`;
        if (opt.num) out += `<text style="font-size:${opt.fs || 10}px" x="${cx.toFixed(1)}" y="${(x.v < 0 ? Y(x.v) + 14 : Y(x.v) - 4).toFixed(1)}" text-anchor="middle">${x.t || x.v}</text>`;
      }
      if (i % (opt.every || 1) === 0) out += `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(x.k)}</text>`;
    });
    return svg(W, H, out, opt.label);
  }
  /** One bar in parts, and one line for each part. A striped part is the outer one of two. */
  function share(id, parts, W, label) {
    if (parts.some((p) => !fin(p[1]))) return nothing('No result in this record.');
    let x = 0,
      s = '',
      key = '';
    parts.forEach(([name, v, col, striped, evl], i) => {
      const w = (v / 100) * W;
      if (v) {
        if (striped)
          s += `<defs><pattern id="${id}${i}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="6" style="fill:${col}"/></pattern></defs>`;
        s += `<rect x="${x.toFixed(1)}" y="4" height="34" width="${Math.max(w, 2).toFixed(1)}" style="fill:${striped ? `url(#${id}${i})` : col}"/>`;
      }
      x += w;
      const bg = striped ? `repeating-linear-gradient(45deg,${col} 0 3px,var(--surface) 3px 5px);outline:1px solid ${col}` : col;
      key += `<div class="gl-row"><span><i class="gl-sw" style="background:${bg}"></i>${name} ${ev(evl)}</span><b>${v} %</b></div>`;
    });
    return svg(W, 42, s, label) + key;
  }
  /** A chart on one clock of 24 hours. `marks` are the values that the axis names, in mg/dL. */
  function clock24(W, H, scale, body, label) {
    const { lo, hi, marks, zone, text } = scale;
    const X = (h) => 40 + (h / 24) * (W - 50),
      Y = (v) => 10 + ((hi - v) / (hi - lo)) * (H - 36);
    let s = zone ? `<rect class="rng" x="40" width="${W - 50}" y="${Y(HIGH).toFixed(1)}" height="${(Y(LOW) - Y(HIGH)).toFixed(1)}"/>` : '';
    for (const v of marks) s += `<text x="34" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${text(v)}</text>${zone ? '' : `<path class="grid" d="M40 ${Y(v).toFixed(1)}H${W - 10}"/>`}`;
    s += `<path class="axis" d="M40 ${H - 26}H${W - 10}"/>`;
    for (const h of [0, 6, 12, 18, 24]) s += `<text x="${X(h)}" y="${H - 8}" text-anchor="${h === 24 ? 'end' : 'middle'}">${p2(h)}:00</text>`;
    return svg(W, H, s + body(X, Y), label);
  }

  // ── state ──────────────────────────────────────────────────────────────────
  let R = null,
    M = null,
    MEALS = [],
    REV = null, // the "recording" block of an export in review
    SEL = 0,
    SEC = 43200,
    TOP = 0,
    TL = null,
    T0 = null;
  let paper = false,
    phone = false,
    room = 62,
    W1 = 980,
    W2 = 660;
  const W3 = 430;

  /** The day that opens first: the newest day with a result that the record fills from 00:00 to 24:00. */
  function firstDay() {
    for (let k = M.nd - 1; k >= 0; k--) if (M.days[k].res && !M.days[k].edge) return k;
    for (let k = M.nd - 1; k >= 0; k--) if (M.days[k].res) return k;
    for (let k = M.nd - 1; k >= 0; k--) if (M.days[k].pts.length) return k;
    return 0;
  }
  /** The time that opens first on a day: 20 min into the first low at night, else noon, else a reading. */
  function firstTime(d) {
    const low = inDay(R.nocturnalHypo, d)[0];
    if (low) return (low.startMs - d.t) / 1000 + 1200;
    if (valueAt(d, 43200, M.step) != null || !d.pts.length) return 43200;
    return d.pts[Math.floor(d.pts.length / 2)].s;
  }

  // ── charts of the record ───────────────────────────────────────────────────
  const everyDay = () => (M.nd > 31 ? Math.ceil(M.nd / 8) : M.nd > 16 || phone ? Math.ceil(M.nd / (phone ? 8 : 12)) : 1);
  const dayKey = (d) => String(new Date(d.t).getUTCDate()) + (M.nd > 31 ? ' ' + MON[new Date(d.t).getUTCMonth()] : '');
  /** One bar for each calendar day. A part day is pale, a day with no result has a dashed place. */
  const perDay = (f, cls) =>
    M.days.map((d) => {
      const v = f(d);
      return { k: dayKey(d), v: v == null ? null : v, c: (cls ? cls(v) : d.k === SEL ? 'sel' : '') + (d.edge ? ' part' : '') };
    });
  const half = () => (M.nd > 9 ? Math.max(2, everyDay()) : 1);
  const DAYFOOT = 'Pale: a part day, the record starts or ends on it. Dashed: no result. Blue: the selected day.';

  function levels(vs) {
    const lo = Math.min(50, Math.floor(M.lo / 10) * 10),
      hi = Math.max(210, M.hi + 10),
      n = Math.ceil((hi - lo) / 10),
      out = Array.from({ length: n }, (_, i) => {
        const at = lo + i * 10;
        return { k: G().axis(at), v: 0, c: at < LOW ? 'low' : at >= HIGH ? 'hi' : '' };
      });
    // a reading of exactly 180 is in range, so it stands with the last bar below the limit
    for (const v of vs) out[Math.max(0, Math.min(n - 1, Math.floor(((v === HIGH ? HIGH - 1 : v) - lo) / 10)))].v++;
    return out;
  }
  const levelFoot = () => `Number of readings for each ${G().isMmol() ? 'step of ' + G().axis(10) : '10'} ${G().label()}. Amber: above ${G().tick(HIGH)}. Red: below ${G().tick(LOW)}.`;

  /** The word of the sensor that hides the number `k` of a half hour: Low, High, or null. A half hour with fewer than
      10 readings has no number of its own. If its Low and High values complete the 10, they are the cause. */
  function hiddenBy(h, k) {
    const low = h.nBelow || 0, // absence-ok: a half hour with no Low value has no such key, so the count is 0
      high = h.nAbove || 0, // absence-ok: a half hour with no High value has no such key, so the count is 0
      r = h.pctRefused;
    if (!(h.n >= 10)) return h.n + low + high >= 10 ? (low >= high ? 'Low' : 'High') : null;
    return r && r.below.includes(k) ? 'Low' : r && r.above.includes(k) ? 'High' : null;
  }
  /** The bands of a usual day. A half hour with fewer than 10 readings has no part in them. A band, or the line, breaks
      where one of its numbers is absent. */
  function usual(withMid) {
    const H = R.hourly || [];
    const runs = (...keys) => {
      const parts = [];
      for (const h of H) {
        if (!(h.n >= 10) || !keys.every((k) => fin(h[k]))) continue;
        const q = parts[parts.length - 1];
        if (q && h.h - q[q.length - 1].h <= 0.5) q.push(h);
        else parts.push([h]);
      }
      return parts;
    };
    // one half hour between two breaks has the width of that half hour
    const at = (l, k, X, Y) => (l.length > 1 ? l.map((h) => [h.h + 0.25, h[k]]) : [0, 0.5].map((d) => [l[0].h + d, l[0][k]])).map((q) => X(q[0]).toFixed(1) + ' ' + Y(q[1]).toFixed(1));
    const area = (X, Y, a, b, cls) =>
      runs(a, b)
        .map(
          (l) =>
            `<path class="${cls}" d="M${at(l, b, X, Y)
              .concat(at(l, a, X, Y).reverse())
              .join('L')}Z"/>`
        )
        .join('');
    const mid = (X, Y) =>
      runs('p50')
        .map((l) => `<path class="ln" d="M${at(l, 'p50', X, Y).join('L')}"/>`)
        .join('');
    const keys = withMid ? ['p10', 'p25', 'p50', 'p75', 'p90'] : ['p10', 'p25', 'p75', 'p90'],
      word = ['Low', 'High'].filter((w) => H.some((h) => keys.some((k) => hiddenBy(h, k) === w))).join(' or ');
    return {
      ok: (withMid ? runs('p50') : runs('p25', 'p75')).length > 0,
      draw: (X, Y) => area(X, Y, 'p10', 'p90', 'band') + area(X, Y, 'p25', 'p75', 'band2') + (withMid ? mid(X, Y) : ''),
      note: word && ` A band${withMid ? ' or the line' : ''} breaks where a ${word} value of the sensor hides its number.`,
      none: word
        ? `No bands. In each half hour, a ${word} value of the sensor hides the numbers, or there are fewer than 10 readings.`
        : 'No bands. Each half hour of the day has fewer than 10 readings.'
    };
  }
  const glScale = () => ({ lo: M.lo, hi: M.hi, marks: [LOW, HIGH], zone: true, text: (v) => G().tick(v) });

  // ── All Days ───────────────────────────────────────────────────────────────
  const gmiName = (days) => (days == null || days >= 14 ? 'GMI' : 'GMI (under 14 d)');
  const gapText = () => (fin(R.gapMin) ? dur(R.gapMin) : 'an unknown time');
  const activeCard = () => ['clock', 'Sensor active', '% Sensor active', R.pctActive, '%', R.nGaps ? `${R.nGaps} gap${R.nGaps === 1 ? '' : 's'}, ${gapText()}` : 'no gap'];

  function dayCards() {
    const t = R.tir,
      noTir = t.tir == null ? 'no result in this record' : null;
    const lowGoal = fin(R.hypoGoalInForce) ? `, goal: below ${R.hypoGoalInForce} %${R.hypoGoalBasis === 'unstated' ? ', therapy not set' : ''}` : '';
    return [
      ['check', 'Time in range', 'Time in Range', t.tir, '%', noTir || `${band()}, standard adult goal: above 70 %`],
      ['wave', 'Mean glucose', 'Mean glucose', g(R.mean), G().label(), R.mean == null ? 'no result in this record' : `middle value ${g(R.median)}`],
      ['bars', 'GMI', gmiName(R.gmiDays), R.gmi, '%', R.gmi == null ? 'no result in this record' : `estimate from the mean${R.gmiDays == null ? '' : ', ' + nDays(R.gmiDays)}, not a lab A1c`],
      ['arrow', 'Time below range', 'Time Below', sum2(t.tbr1, t.tbr2), '%', noTir || `below ${G().tick(LOW)}${lowGoal}`],
      ['arrow', 'Time above range', 'Time Above', sum2(t.tar1, t.tar2), '%', noTir || `above ${G().tick(HIGH)}, goal: below 25 %`],
      ['pulse', 'Variation', 'CV', R.cv, '%', R.cv == null ? 'no result in this record' : 'CV, limit for stable: below 36 %'],
      ['shield', 'Stability Score', 'Stability Score', R.stabilityScore, '/100', R.stabilityScore == null ? 'a part of the score has no value' : 'from time in range, CV and lows'],
      ['check', 'Tight range', 'Tight Range', R.titr, '%', R.titr == null ? 'no result in this record' : `${G().range(LOW, 140)} ${G().label()}, colour steps are ours`],
      ['bars', 'Est. HbA1c (ADAG)', 'Est. HbA1c', R.ea1c, '%', R.ea1c == null ? 'no result in this record' : 'from the same mean as GMI, another formula'],
      activeCard()
    ];
  }

  const rowGrid = () => '<div class="tl-grid" aria-hidden="true">' + [3, 6, 9, 12, 15, 18, 21].map((h) => `<i style="left:${(h / 24) * 100}%"></i>`).join('') + '</div>';
  function rowsHtml() {
    const Y = (v) => 100 - ((Math.max(M.lo, Math.min(M.hi, v)) - M.lo) / (M.hi - M.lo)) * 100,
      X = (s) => (s / 86400) * 1000,
      { step } = M;
    const fill = (d, lim, up) =>
      runsOf(d.pts, step)
        .map((run) => {
          let out = '',
            open = false;
          run.forEach((p, i) => {
            const off = up ? p.v > lim : p.v < lim;
            if (off && !open) {
              out += `M${X(p.s).toFixed(1)} ${Y(lim).toFixed(1)}`;
              open = true;
            }
            if (off) out += `L${X(p.s).toFixed(1)} ${Y(p.v).toFixed(1)}`;
            if (open && (!off || i === run.length - 1)) {
              out += `L${X(p.s).toFixed(1)} ${Y(lim).toFixed(1)}Z`;
              open = false;
            }
          });
          return out;
        })
        .join('');
    const show = M.days.slice(TOP, TOP + dayRows());
    const html = show
      .map((d, i) => {
        const v = valueAt(d, SEC, step),
          h = d.holes.find((x) => SEC >= x.a && SEC < x.b),
          short = !h || h.reason === 'none' ? 'no reading' : EDGE[h.reason] ? 'no record' : h.reason === 'low' ? 'Low' : h.reason === 'high' ? 'High' : 'left out';
        const inner = d.holes.filter((x) => !EDGE[x.reason]);
        return (
          `<div class="tl-row${d.k === SEL ? ' on' : ''}" data-gl-day="${d.k}" style="--h:${phone ? 36 : 42}px"><a class="tl-name" href="#gl-day"><span class="gl-date">${phone ? dayName(d.t).slice(0, -4) : dayName(d.t)}</span>` +
          `<span class="tl-v">${v == null ? `—<small>${phone ? '' : short}</small>` : `<b>${g(v)}</b><small>${G().label()}</small>`}</span></a>` +
          `<div class="tl-y" aria-hidden="true">${i ? '' : `<span class="t">${G().axis(M.hi)}</span><span class="b">${G().axis(M.lo)}</span>`}</div>` +
          `<div class="tl-plot c-teal" role="img" aria-label="Glucose on ${dayName(d.t)}"><svg viewBox="0 0 1000 100" preserveAspectRatio="none"><rect class="rg" x="0" width="1000" y="${Y(HIGH).toFixed(1)}" height="${(Y(LOW) - Y(HIGH)).toFixed(1)}"/><path class="hi" d="${fill(d, HIGH, true)}"/><path class="low" d="${fill(d, LOW, false)}"/><path class="l" d="${trace(d.pts, X, Y, step)}"/></svg>` +
          `${global.DexTimeline.hatches(inner, { a: 0, b: 86400 }, (c) => WORDS[c], 'No value')}</div></div>`
        );
      })
      .join('');
    const long = M.nd > dayRows(),
      last = M.days[M.nd - 1];
    return (
      `<div class="card gl-card"><div class="tl-head"><p class="tl-how">One row for each day. Left: the glucose of that day at the time of the blue line. A click on a day opens it at the time of the click.</p>` +
      (long
        ? `<div class="tl-tools"><span class="tl-g"><button type="button" class="tl-b" data-gl-rows="-1"${TOP ? '' : ' disabled'}>◂ ${dayRows()} days</button><button type="button" class="tl-b" data-gl-rows="1"${TOP + dayRows() < M.nd ? '' : ' disabled'}>${dayRows()} days ▸</button></span></div>`
        : '') +
      `</div><div class="gl-rows"><div class="gl-at">At ${hm(SEC)}</div><div class="tl-body" style="--f:${SEC / 86400}"><div class="tl-cur"><b>${hm(SEC)}</b></div>${rowGrid()}${html}` +
      `<div class="tl-row tl-rule"><span class="tl-name">Time</span><div class="tl-y"></div><div class="tl-plot">${[3, 6, 9, 12, 15, 18, 21].map((q) => `<span style="left:${(q / 24) * 100}%">${p2(q)}:00</span>`).join('')}</div></div></div></div>` +
      `<div class="tl-foot">${long ? `<span>Days ${TOP + 1} to ${Math.min(M.nd, TOP + dayRows())} of ${M.nd}</span>` : ''}<span><i class="tl-hatch key"></i>no value, the tip gives the reason</span><span>Empty: before the record starts (${dayName(M.first)}, ${clockOf(M.first)}) or after it ends (${dayName(last.t)}, ${hm((M.end - last.t) / 1000)})</span>` +
      `<span><i class="gl-sw" style="background:var(--amber)"></i>above ${G().tick(HIGH)}</span><span><i class="gl-sw" style="background:var(--red)"></i>below ${G().tick(LOW)}</span><span>Each row has the same scale, ${G().axis(M.lo)} to ${G().axis(M.hi)} ${G().label()}. The faint band is ${band()}.</span></div></div>`
    );
  }
  /* The width that one day name needs in the units of the chart. The text keeps its size when the chart gets
     smaller, so on paper and in a narrow window a name covers more units. */
  function roomNow(onPaper) {
    const w = global.innerWidth;
    return onPaper ? 136 : w < 380 ? 112 : w < 600 ? 84 : w < 720 ? 176 : w < 1050 ? 136 : 62;
  }
  function stripHtml() {
    const W = phone ? 430 : 1330,
      H = 120,
      L = 40,
      X = (t) => L + ((t - M.d0) / (M.nd * DAY)) * (W - L - 6),
      Y = (v) => 8 + ((M.hi - v) / (M.hi - M.lo)) * (H - 34),
      sel = M.days[SEL],
      half = { 62: 36, 84: 40, 112: 50, 136: 60, 176: 78 }[room],
      every = Math.ceil(Math.max(M.nd / (phone ? 4 : 14), room > 84 ? (room * M.nd) / (W - L - 6) : 0));
    let lastX = -1e9;
    let s = `<rect class="rng" x="${L}" width="${W - L - 6}" y="${Y(HIGH).toFixed(1)}" height="${(Y(LOW) - Y(HIGH)).toFixed(1)}"/><rect class="band2" x="${X(sel.t).toFixed(1)}" width="${(X(sel.t + DAY) - X(sel.t)).toFixed(1)}" y="8" height="${H - 34}"/>`,
      line = '';
    for (const d of M.days) {
      if (M.nd <= 60) s += `<path class="grid" d="M${X(d.t).toFixed(1)} 8V${H - 26}"/>`;
      if (d.k % every === (M.nd > every ? Math.floor(every / 2) : 0)) {
        const x = X(d.t + DAY / 2),
          last = x > W - half - (phone ? 10 : 6),
          at = last ? W - 6 - half : x;
        // a label that touches the one before it is left out
        if (at - lastX >= room) {
          s += `<text x="${(last ? W - 6 : x).toFixed(1)}" y="${H - 8}" text-anchor="${last ? 'end' : 'middle'}">${dayName(d.t)}</text>`;
          lastX = at;
        }
      }
      for (const o of d.holes)
        if (!EDGE[o.reason]) s += `<rect class="hat" x="${X(d.t + o.a * 1000).toFixed(1)}" y="8" width="${Math.max(1, X(o.b * 1000) - X(o.a * 1000)).toFixed(1)}" height="${H - 34}"/>`;
      line += trace(d.pts, (q) => X(d.t + q * 1000), Y, M.step);
    }
    if (M.nd > dayRows())
      s += `<rect class="frame" x="${X(M.days[TOP].t).toFixed(1)}" width="${(X(M.days[Math.min(M.nd, TOP + dayRows()) - 1].t + DAY) - X(M.days[TOP].t)).toFixed(1)}" y="5" height="${H - 28}"/>`;
    s += `<path class="ln thin" d="${line}"/>`;
    for (const v of [HIGH, LOW]) s += `<text x="${L - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${G().tick(v)}</text>`;
    return card(
      'The whole record',
      'Mean glucose',
      `<div class="gl-strip" data-gl-strip="${L} ${W - 6} ${W}">${svg(W, H, s, 'Glucose of the whole record')}</div>`,
      `Blue: the selected day.${M.nd > dayRows() ? ' The frame shows which days the rows above hold. A click here moves the rows.' : ''} Hatched: no value.`
    );
  }
  const SAID = { low: 'Low', high: 'High' };
  const saidIn = (list) =>
    Object.keys(SAID)
      .filter((k) => list.some((c) => c.reason === k))
      .map((k) => SAID[k]);
  /** What each hour of the clock of one day holds: the mean of its numbers, the words Low and High, or the causes of its
      dash. A filled-in gap is no reading, so it is not in `pts`. */
  function hourCells(d) {
    return HOURS.map((h) => {
      const a = h * 3600,
        b = a + 3600,
        inHour = (p) => p.s >= a && p.s < b,
        ps = d.pts.filter(inHour),
        words = saidIn(d.cens.filter(inHour));
      if (ps.length) return { sec: Math.min(3600, ps.length * M.step), v: shownMean(ps.reduce((t, p) => t + p.v, 0) / ps.length), words };
      const causes = [...new Set(d.holes.filter((x) => x.a < b && x.b > a).map((x) => WORDS[x.reason]))];
      return { sec: 0, words, causes, why: causes.join('; ') };
    });
  }
  /** A mean as the page prints it, so that the color and the printed value agree at each step. */
  const shownMean = (v) => (G().isMmol() ? G().val(v) : Math.round(v));
  const HOURS = Array.from({ length: 24 }, (_, h) => h);
  /** Why a day has no row of cells. A day of only Low or High is not a day with no reading. */
  function noRow(d) {
    const said = saidIn(d.cens).join(' and '),
      at = new Date(d.t),
      key = `${at.getUTCFullYear()}-${at.getUTCMonth() + 1}-${at.getUTCDate()}`,
      ref = ((R.dailyRefused && R.dailyRefused.days) || []).find((x) => x.day === key);
    if (!d.pts.length && said) return `The sensor said ${said} on this day, and it gave no number.`;
    if (!d.pts.length) {
      const causes = [...new Set(d.holes.filter((h) => !EDGE[h.reason]).map((h) => WORDS[h.reason]))];
      return `No value on this day: ${causes.join('; ')}.`;
    }
    return (ref ? `No result: ${global.GLUUI.refusedWhy(ref.reason)}.` : 'This day has no result.') + (said ? ` The sensor also said ${said}.` : '');
  }
  function hoursHtml() {
    const shell = (body, foot) => card('Mean glucose in each hour', 'Mean glucose', `<div id="glHours">${body}</div>`, foot);
    if (M.days.filter((d) => d.pts.length || d.cens.length).length < 2) return shell(nothing('Fewer than two days have a reading, so there is nothing to compare.'), '');
    const dash = new Set();
    let word = false;
    const rows = M.days.slice(TOP, TOP + dayRows()).map((d) => {
      const sec = d.pts.length * M.step,
        cells = d.res ? hourCells(d) : [],
        mean = d.res ? g(d.res.mean) : null;
      for (const c of cells) {
        if (c.words.length) word = true;
        else for (const w of c.causes || []) dash.add(w);
      }
      return {
        name: dayName(d.t),
        now: d.k === SEL,
        reason: d.res ? '' : noRow(d),
        cells,
        total: mean == null ? null : mean.toFixed(G().isMmol() ? 1 : 0),
        sub: d.res && sec < 23 * 3600 ? (sec < 3600 ? `${Math.floor(sec / 60)} min` : `${Math.floor(sec / 3600)} h`) : ''
      };
    });
    return shell(
      '<p class="da-say">Each row is one day. A column with a strong color on many days shows what repeats at the same time of day.</p>' +
        global.DexAround.grid({
          cols: HOURS,
          rows,
          steps: [90, 108, 126, 144].map(shownMean),
          digits: G().isMmol() ? 1 : 0,
          unit: G().label(),
          total: 'Day',
          dash: dash.size ? `no value in this hour: ${[...dash].join('; ')}` : 'no value in this hour',
          words: word ? 'Low or High: the sensor gave this word and no number. A mean beside it holds the numbers only, so it has no color.' : ''
        }),
      `Each cell is the mean of the readings in one hour of the clock. A dash is not a zero. The last column is the mean of the day from the result. It also counts the short gaps that the app fills in, and the cells do not. A day with under 23 hours of numbers shows its hours below its mean.${M.nd > dayRows() ? ' The table shows the same days as the rows above.' : ''} All days have the same color scale. The colors only show more or less, and they give no grade.`
    );
  }
  function pageDays() {
    const u = usual(true),
      refused = R.dailyRefused && R.dailyRefused.days ? R.dailyRefused.days.length : 0,
      t = R.tir;
    const why = refused ? ` ${refused} day${refused === 1 ? ' has' : 's have'} no result; One Day names the reason.` : '';
    put(
      $('glDays'),
      tiles(dayCards()) +
        `<div id="glRowsHost">${rowsHtml()}</div><div id="glStripHost">${stripHtml()}</div><div id="glHoursHost">${hoursHtml()}</div>` +
        `<div class="gl-g3">${card('A usual day', 'AGP median band', u.ok ? clock24(W3, 200, glScale(), u.draw, 'A usual day') : nothing(u.none), u.ok ? `Line: middle value at each half hour of ${M.days.filter((d) => d.pts.length).length} dates with a reading. Dark band: the middle half. Light band: 10 to 90 %.${u.note}` : '')}` +
        card(
          'Time in range, each day',
          'Time in Range',
          bars(
            perDay((d) => d.res && d.res.tir),
            W3,
            200,
            { top: 100, every: half(), label: 'Time in range, each day', none: 'No day has a result.' }
          ),
          'Percent. ' + DAYFOOT
        ) +
        card('Readings at each level', 'Mean glucose', bars(levels(M.vals), W3, 200, { every: Math.ceil((M.hi - 40) / 70), label: 'Readings at each level' }), levelFoot()) +
        `</div><div class="gl-g2">${card(
          'Time in the five ranges',
          null,
          share(
            'glR',
            [
              ['Very low, below ' + G().tick(54), t.tbr2, 'var(--red)', 1, 'TBR <54'],
              ['Low, ' + G().range(54, 69), t.tbr1, 'var(--red)', 0, 'TBR 54–69'],
              ['In range, ' + band(), t.tir, 'var(--teal)', 0, 'Time in Range'],
              ['High, ' + G().range(181, 250), t.tar1, 'var(--amber)', 0, 'TAR 181–250'],
              ['Very high, above ' + G().tick(250), t.tar2, 'var(--amber)', 1, 'TAR >250']
            ],
            W1,
            'Time in the five ranges'
          )
        )}` +
        card(
          'Days',
          null,
          row('Dates in the record', 'Active duration', M.nd) +
            row('Days with a result', 'Active duration', (R.daily || []).length) +
            row('Days of readings', 'Active duration', R.gmiDays == null ? '—' : R.gmiDays),
          `Days of readings: ${nf(R.nReadings)} readings, put end to end.${why}`
        ) +
        `</div>${summary()}`
    );
  }

  // ── the Measurement Summary, by fixed rules ────────────────────────────────
  function summary() {
    const t = R.tir,
      rows = [],
      no = 'Not measured',
      settings = (R.sessionCorr && (R.sessionCorr.leveled || R.sessionCorr.deDrifted)) || (R.calib && R.calib.applied);
    const add = (h, text, tag) => rows.push([h, text, tag]);
    add(
      'Recording',
      `The sensor was active for ${R.pctActive} % ${ev('% Sensor active')} of the time.` +
        (R.gmiDays == null ? '' : ` The record holds ${nDays(R.gmiDays)} ${ev('Active duration')} of readings and ${R.nGaps} gap${R.nGaps === 1 ? '' : 's'} ${ev('% Sensor active')}.`) +
        (R.gmiDays != null && R.gmiDays < 14 ? ' GMI and the bands of a usual day become firm at 14 days.' : '') +
        (settings ? ' Your settings changed the values.' : ''),
      'Measured'
    );
    if (t.tir == null) add('Time in range', 'No result in this record.', no);
    else
      add(
        'Time in range',
        `${t.tir} % ${ev('Time in Range')} of the readings are in the range ${band()} ${G().label()}, ${sum2(t.tbr1, t.tbr2) ?? '—'} % ${ev('Time Below')} are below and ${sum2(t.tar1, t.tar2) ?? '—'} % ${ev('Time Above')} are above.`,
        'Measured'
      );
    if (R.mean == null) add('Mean', 'No result in this record.', no);
    else
      add(
        'Mean',
        `The mean is ${g(R.mean)} ${G().label()} ${ev('Mean glucose')}. From it, GMI is ${R.gmi ?? '—'} % ${ev(gmiName(R.gmiDays))} and the ADAG formula gives ${R.ea1c ?? '—'} % ${ev('Est. HbA1c')}. Neither is a lab A1c.`,
        'Estimated'
      );
    if (R.cv == null) add('Variation', 'No result in this record.', no);
    else add('Variation', `CV is ${R.cv} % ${ev('CV')}. The limit for stable glucose is below 36 %.`, 'Measured');
    const lows = R.nocturnalHypo,
      dawn = R.dawn && R.dawn.medianDelta != null;
    if (!lows && !dawn) add('Night and morning', 'The record holds no night with readings.', no);
    else
      add(
        'Night and morning',
        (lows
          ? `The app found ${lows.length} low${lows.length === 1 ? '' : 's'} ${ev('Nocturnal hypo')} of 15 min or more${R.nocturnalNightsCovered == null ? '' : ` in ${R.nocturnalNightsCovered} night${R.nocturnalNightsCovered === 1 ? '' : 's'} with data`}. `
          : 'No night has data for lows. ') +
          (dawn
            ? `The middle morning rise is ${signed(G().delta(R.dawn.medianDelta))} ${G().label()} ${ev('Dawn rise')} on ${R.dawn.days.length} day${R.dawn.days.length === 1 ? '' : 's'}.`
            : 'No morning has data for a rise.'),
        'Estimated'
      );
    if (R.gmiCheck) add('Cross-validation', `Your lab A1c is ${R.gmiCheck.lab} %. GMI differs from it by ${signed(R.gmiCheck.delta)} % ${ev('GMI vs Lab')}.`, 'Estimated');
    else add('Cross-validation', 'There is no comparison. You entered no lab A1c.', no);
    add(
      'Important limitations',
      'The sensor measures glucose under the skin, so a value can differ from a blood test. This page gives no diagnosis and no advice on treatment.',
      'Insufficient evidence'
    );
    return `<div class="card gl-card" id="glSummary"><div class="card-h">Measurement Summary</div><p class="tl-foot">Made from this recording by fixed rules</p>${rows.map(([h, text, tag]) => `<div class="gl-s7"><b>${h}</b><p>${text}</p><span class="gl-tag">${tag}</span></div>`).join('')}</div>`;
  }

  // ── One Day ────────────────────────────────────────────────────────────────
  function near(sec) {
    const host = $('glNear');
    if (!host) return;
    const d = M.days[SEL],
      W = W1,
      H = 220,
      span = 10800,
      a = Math.max(0, Math.min(86400 - span, sec - span / 2)),
      b = a + span,
      pts = d.pts.filter((p) => p.s >= a && p.s <= b),
      vs = pts.map((p) => p.v).concat([LOW]),
      lo = Math.floor((Math.min(...vs) - 5) / 10) * 10,
      hi = Math.ceil((Math.max(...vs) + 5) / 10) * 10,
      X = (s) => 44 + ((s - a) / span) * (W - 60),
      Y = (v) => 12 + ((hi - v) / (hi - lo)) * (H - 44);
    let s = `<path class="none" d="M44 ${Y(LOW).toFixed(1)}H${W - 16}"/>`;
    const step = phone ? 3600 : 1800;
    for (let q = Math.ceil(a / step) * step; q <= b; q += step) s += `<text x="${X(q).toFixed(1)}" y="${H - 8}" text-anchor="middle">${hm(q)}</text>`;
    for (const v of new Set([hi, LOW, lo]))
      if (v === LOW || Math.abs(Y(v) - Y(LOW)) >= 16) s += `<text x="36" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${v === LOW ? G().tick(v) : G().axis(v)}</text>`;
    for (const o of d.holes)
      if (o.b > a && o.a < b && !EDGE[o.reason])
        s += `<rect class="hat" x="${X(Math.max(a, o.a)).toFixed(1)}" width="${(X(Math.min(b, o.b)) - X(Math.max(a, o.a))).toFixed(1)}" y="12" height="${H - 44}"/>`;
    s += `<path class="ln" d="${trace(pts, X, Y, M.step)}"/>`;
    if (pts.length <= 200) s += pts.map((p) => `<circle r="2.8" class="${p.v < LOW ? 'low' : p.v > HIGH ? 'hi' : ''}" cx="${X(p.s).toFixed(1)}" cy="${Y(p.v).toFixed(1)}"/>`).join('');
    s += `<path class="now" d="M${X(sec).toFixed(1)} 6V${H - 30}"/>`;
    put(host, svg(W, H, s, 'Glucose, three hours around the blue line'));
  }

  const LANES = [
    { id: 'g', name: 'Glucose', unit: '', ev: 'Mean glucose', to: 'gl-days', col: 'teal', h: 130 },
    { id: 'u', name: 'Usual day', unit: '', ev: 'AGP median band', note: 'the middle value of all days for each half hour', to: 'gl-days', col: 'blue', h: 70 },
    { id: 'o', name: 'Outside', unit: '', ev: 'Time in Range', note: '', to: 'gl-days', h: 34 },
    { id: 'e', name: 'Fast rises', unit: '', ev: 'Excursions', to: 'gl-meals', h: 34 },
    { id: 'm', name: 'Your meals', unit: '', ev: '', note: 'you entered one time for each meal; the app uses it on each day', to: 'gl-meals', h: 34 }
  ];
  /** The meals of one day. A meal of a food log has its own dates; a meal typed by hand has one time for each day. */
  const mealsOf = (d) =>
    MEALS.flatMap((m) =>
      Array.isArray(m.events) ? m.events.filter((t) => t >= d.t && t < d.t + DAY).map((t) => ({ sec: (t - d.t) / 1000, label: m.label })) : [{ sec: m.minOfDay * 60, label: m.label }]
    ).sort((a, b) => a.sec - b.sec);
  const logged = () => MEALS.some((m) => Array.isArray(m.events));
  /** The data of one lane of the selected day. */
  function lane(id) {
    const d = M.days[SEL],
      { step } = M,
      at = (list, s) => list.find((x) => s >= x.a && s < x.b),
      scale = { lo: +g(M.lo), hi: +g(M.hi) };
    if (id === 'g') {
      const series = new Array(86400).fill(null);
      for (const run of runsOf(d.pts, step))
        run.forEach((p, i) => {
          const n = run[i + 1];
          for (let s = Math.max(0, Math.round(p.s)); s < Math.min(86400, p.s + step); s++) series[s] = +(n ? p.v + ((n.v - p.v) * (s - p.s)) / step : p.v) * (G().isMmol() ? +g(1802) / 1802 : 1);
        });
      return {
        kind: 'line',
        series,
        scale,
        absent: d.holes,
        value: (s) => {
          const v = valueAt(d, s, step);
          return v == null ? null : String(g(v));
        }
      };
    }
    if (id === 'u') {
      const H = R.hourly || [];
      return {
        kind: 'step',
        scale,
        blocks: H.map((h) => ({ a: h.h * 3600, b: (h.h + 0.5) * 3600, y: h.n >= 10 && fin(h.p50) ? +g(h.p50) : null })),
        absent: H.filter((h) => !(h.n >= 10) || !fin(h.p50)).map((h) => ({ a: h.h * 3600, b: (h.h + 0.5) * 3600, reason: hiddenBy(h, 'p50') ? 'hid' + hiddenBy(h, 'p50') : 'few' })),
        value: (s) => {
          const h = H.find((q) => s >= q.h * 3600 && s < (q.h + 0.5) * 3600);
          return h && h.n >= 10 && fin(h.p50) ? String(g(h.p50)) : null;
        }
      };
    }
    if (id === 'o') {
      const out = [],
        put = (a, b, s) => {
          const q = out[out.length - 1];
          if (q && q.s === s && a - q.b <= 1) q.b = b;
          else out.push({ a, b, s });
        };
      const cells = d.pts.filter((p) => p.v < LOW || p.v > HIGH).map((p) => ({ a: p.s, b: Math.min(86400, p.s + step), s: p.v < LOW ? 'low' : 'high' }));
      // a row with the word Low or High has no number, and it is outside the range
      for (const h of d.holes) if (h.reason === 'low' || h.reason === 'high') cells.push({ a: h.a, b: h.b, s: h.reason });
      for (const c of cells.sort((x, y) => x.a - y.a)) put(c.a, c.b, c.s);
      const absent = d.holes.filter((h) => h.reason !== 'low' && h.reason !== 'high');
      return {
        kind: 'text',
        blocks: out,
        absent,
        none: 'in range',
        value: (s) => {
          if (at(absent, s)) return null;
          const x = at(out, s);
          return x ? x.s : 'in range';
        }
      };
    }
    if (id === 'e') {
      if (!R.excursions) return { kind: 'tick', events: [], absent: [{ a: 0, b: 86400, reason: 'none' }], value: () => null };
      const list = inDay(R.excursions, d).map((e) => ({ ...e, sec: (e.startMs - d.t) / 1000 }));
      return {
        kind: 'tick',
        events: list,
        absent: d.holes,
        none: 'none',
        value: (s) => {
          if (at(d.holes, s)) return null;
          const x = list.find((e) => s >= e.sec && s < e.sec + e.durMin * 60);
          return x ? '+' + g(x.rise) : 'none';
        }
      };
    }
    const eaten = mealsOf(d);
    return {
      kind: 'tick',
      events: eaten,
      absent: [],
      none: 'none',
      value: (s) => {
        const m = eaten.find((q) => s >= q.sec && s < q.sec + 7200);
        return m ? String(m.label) : 'none';
      }
    };
  }
  function openLine() {
    const d = M.days[SEL];
    for (const l of LANES) {
      if (l.id === 'g' || l.id === 'u') l.unit = G().label();
      if (l.id === 'o') {
        l.name = 'Outside ' + band();
        l.note = `red is below ${G().tick(LOW)}, amber is above ${G().tick(HIGH)}`;
      }
    }
    LANES[4].note = logged() ? 'the meals of your food log on this day' : 'you entered one time for each meal; the app uses it on each day';
    if (!TL)
      TL = global.DexTimeline.create({
        el: 'glDayTl',
        id: 'gltl',
        lanes: LANES,
        lane: (def) => lane(def.id),
        words: WORDS,
        absentText: 'no value',
        how: 'Left: the value at the blue line. Drag to move the line.',
        spans: [
          [null, 'Day'],
          [21600, '6 h'],
          [10800, '3 h']
        ],
        events: () => {
          const day = M.days[SEL];
          return inDay(R.excursions, day)
            .concat(inDay(R.nocturnalHypo, day))
            .map((e) => (e.startMs - day.t) / 1000)
            .sort((x, y) => x - y);
        },
        onTime: (sec) => {
          SEC = sec;
          near(sec);
          rowsLater();
        }
      });
    TL.open({ key: String(d.t), total: 86400, t0Ms: d.t, sec: SEC });
    near(SEC);
  }
  /** The rows of All Days take the time of the line when that page shows, not at each step of a drag. */
  let rowsOld = false;
  function rowsLater() {
    rowsOld = true;
    if (document.body.dataset.dx === 'days') rowsNow();
  }
  function rowsNow() {
    rowsOld = false;
    const a = $('glRowsHost'),
      b = $('glStripHost'),
      c = $('glHoursHost');
    if (a) put(a, rowsHtml());
    if (b) put(b, stripHtml());
    if (c) put(c, hoursHtml());
  }

  function pageDay() {
    const d = M.days[SEL],
      x = d.res,
      no = x ? null : d.pts.length ? 'this day has no result' : 'no reading on this day',
      cnt = (f) => d.pts.filter((p) => f(p.v)).length,
      dawn = ((R.dawn && R.dawn.days) || []).find((q) => q.atMs >= d.t && q.atMs < d.t + DAY),
      lows = inDay(R.nocturnalHypo, d),
      rises = inDay(R.excursions, d),
      /* the time below and above of a day counts the rows with the word Low or High too */
      share2 = (n, word) => no || `${n} of ${x.nMeasured} readings${word ? `, and ${word} with no number` : ''}`;
    put(
      $('glDayCards'),
      `<div class="gl-pick"><b>${dayName(d.t)} ${new Date(d.t).getUTCFullYear()}</b><span>the selected day</span><span class="tl-g"><button type="button" class="tl-b" data-gl-step="-1"${SEL ? '' : ' disabled'}>◂ Day</button><button type="button" class="tl-b" data-gl-step="1"${SEL < M.nd - 1 ? '' : ' disabled'}>Day ▸</button></span></div>` +
        tiles([
          ['check', 'Time in range', 'Time in Range', x && x.tir, '%', no || 'of the readings of this day'],
          ['wave', 'Mean glucose', 'Mean glucose', x && g(x.mean), G().label(), no || `all days ${g(R.mean) ?? '—'}`],
          ['pulse', 'Variation', 'CV', x && x.cv, '%', no || `CV, all days ${R.cv ?? '—'} %`],
          [
            'arrow',
            'Time below range',
            'Time Below',
            x && x.tbr,
            '%',
            share2(
              cnt((v) => v < LOW),
              x && x.nBelow
            )
          ],
          [
            'arrow',
            'Time above range',
            'Time Above',
            x && x.tar,
            '%',
            share2(
              cnt((v) => v > HIGH),
              x && x.nAbove
            )
          ],
          ['bars', 'GMI', 'GMI (under 14 d)', x && x.gmi, '%', no || 'from one day, not a lab A1c'],
          ['home', 'Morning rise', 'Dawn rise', dawn ? signed(G().delta(dawn.delta)) : null, G().label(), dawn ? 'lowest at 03–06 h to mean of 06–08 h' : 'too few readings from 03 to 08 h'],
          ['moon', 'Lows at night', 'Nocturnal hypo', R.nocturnalHypo ? lows.length : null, '', R.nocturnalHypo ? `15 min or more below ${G().tick(LOW)}` : 'no night with readings'],
          [
            'arrow',
            'Fast rises',
            'Excursions',
            R.excursions ? rises.length : null,
            '',
            R.excursions
              ? `${G().tick(45)} ${G().label()} or more, ${G().isMmol() ? (1 / global.GLUDSP.MGDL_PER_MMOL).toFixed(2) + ' or more in a minute' : '1 mg/dL a minute or faster'}, starts below ${G().tick(160)}`
              : 'no result in this record'
          ],
          ['clock', 'Day covered', 'Coverage', x && x.coveragePct, '%', no || (x.coveragePct == null ? 'the time between readings is not known' : `${x.nMeasured} of ${x.coverageOf} readings`)]
        ])
    );
    const l = lows[0];
    put(
      $('glDayNear'),
      `<div class="gl-g2"><div class="card gl-card dx-follow"><div class="card-h">Glucose, three hours around the blue line ${ev('Mean glucose')}</div><div id="glNear"></div><p class="tl-foot">One dot for each reading. Red: below ${G().tick(LOW)} ${G().label()}. Amber: above ${G().tick(HIGH)}.</p></div>` +
        card(
          'Selected low',
          null,
          row('Start', 'Nocturnal hypo', l ? clockOf(l.startMs) : '—') +
            row('Length', 'Nocturnal hypo', l ? l.durMin + ' min' : '—') +
            row('Lowest', 'Nocturnal hypo', l ? g(l.min) + ' ' + G().label() : '—'),
          (l ? (lows.length > 1 ? `The first of ${lows.length} lows of this day. Night &amp; Meals lists all. ` : '') : 'No low at night on this day. ') +
            `A low at night is 15 minutes or more below ${G().tick(LOW)} ${G().label()} between 00:00 and 06:00.`
        ) +
        '</div>'
    );
    const u = usual(false);
    put(
      $('glDayCharts'),
      `<div class="gl-g3">${card(
        'This day on a usual day',
        'AGP median band',
        clock24(W3, 200, glScale(), (X, Y) => u.draw(X, Y) + `<path class="ln bl" d="${trace(d.pts, (s) => X(s / 3600), Y, M.step)}"/>`, 'This day on a usual day'),
        u.ok ? 'Blue line: this day. Bands: the middle half and 10 to 90 % of all days.' + u.note : 'Blue line: this day. ' + u.none
      )}${card('Readings at each level, this day', 'Mean glucose', bars(levels(d.pts.map((p) => p.v)), W3, 200, { every: Math.ceil((M.hi - 40) / 70), num: 1, label: 'Readings at each level, this day' }), levelFoot())}${card(
        'Mean of each day',
        'Mean glucose',
        bars(
          perDay((q) => q.res && g(q.res.mean)),
          W3,
          200,
          { every: half(), label: 'Mean of each day', none: 'No day has a result.' }
        ),
        `${G().label()}. ${DAYFOOT}`
      )}</div>`
    );
    const rows = (R.daily || []).map((q) => [
      `<a href="#gl-day" data-gl-day="${Math.floor((q.startMs - M.d0) / DAY)}">${dayName(q.startMs)}</a>`,
      `${g(q.mean) ?? '—'} ${G().label()}`,
      pc(q.tir),
      pc(q.tbr),
      pc(q.tar),
      pc(q.cv),
      pc(q.gmi)
    ]);
    const ref = R.dailyRefused && R.dailyRefused.days && R.dailyRefused.days.length;
    put(
      $('glDayTables'),
      `<div class="card gl-card"><div class="card-h">Each day</div>${
        rows.length
          ? table(
              [
                ['Day', null],
                ['Mean', 'Mean glucose'],
                ['In range', 'Time in Range'],
                ['Below', 'Time Below'],
                ['Above', 'Time Above'],
                ['CV', 'CV'],
                ['GMI', 'GMI (under 14 d)']
              ],
              rows,
              true
            )
          : nothing('No day has a result.')
      }</div>` +
        (ref && global.GLUUI && global.GLUUI.refusedDays
          ? `<div class="card gl-card"><div class="card-h">Days with no result</div>${global.GLUUI.refusedDays(R.dailyRefused, (R.daily || []).length)}</div>`
          : '')
    );
  }
  /** The words of the module on a peak that the sensor could not measure in full. */
  const peakNote = (m) => (global.GLUDSP && global.GLUDSP.mealPeakNote ? esc(global.GLUDSP.mealPeakNote(m) || '') : '');
  const pc = (v) => (fin(v) ? v + ' %' : '—');

  // ── Swings ─────────────────────────────────────────────────────────────────
  function pageSwings() {
    const u = G().label(),
      no = 'no result in this record',
      s = (v, t) => (v == null ? no : t),
      gr = R.grade || {},
      dp = R.daypart || {},
      parts = [
        ['overnight', 'Night'],
        ['morning', 'Morning'],
        ['afternoon', 'Afternoon'],
        ['evening', 'Evening']
      ],
      stepMin = fin(R.pathCadenceMin) ? R.pathCadenceMin : null;
    const part = (f) => parts.map(([k, n]) => ({ k: n, v: dp[k] ? f(dp[k]) : null }));
    const refused = M.days.filter((d) => !d.res).length;
    put(
      $('glSwings'),
      tiles([
        ['wave', 'Size of the swings', 'MAGE', g(R.mage), u, R.mage == null ? 'no swing above 1 SD, or too few readings' : 'MAGE, swings above 1 SD'],
        ['wave', 'Standard deviation', 'SD', g(R.sd), u, s(R.sd, 'SD of all readings')],
        ['cal', 'Day to day', 'MODD', g(R.modd), u, R.modd == null ? 'needs the same time on two days' : `MODD, ${nf(R.moddPairs)} pairs`],
        ['pulse', 'Path length', 'GVP', R.gvp, '%', s(R.gvp, `GVP, ${nf(R.gvpPairs)} steps${stepMin == null ? '' : ' of ' + stepMin + ' min'}`)],
        ['arrow', 'Rate of change', 'MAG', g(R.magRate), u + '/h', s(R.magRate, 'MAG, mean of up and down')],
        ['clock', 'Spread of 1 h changes', 'CONGA', g(R.conga1), u, s(R.conga1, 'CONGA-1h')],
        ['clock', 'Spread of 2 h changes', 'CONGA', g(R.conga2), u, s(R.conga2, 'CONGA-2h')],
        ['clock', 'Spread of 4 h changes', 'CONGA', g(R.conga4), u, s(R.conga4, 'CONGA-4h')],
        ['bars', 'J-index', 'J-index', R.jIndex, '', s(R.jIndex, 'from mean and SD')],
        ['list', 'GRADE', 'GRADE', gr.score, '', s(gr.score, 'glycaemic risk score')],
        ['bell', 'Risk of lows', 'LBGI', R.lbgi, '', s(R.lbgi, 'LBGI, index of low values')],
        ['bell', 'Risk of highs', 'HBGI', R.hbgi, '', s(R.hbgi, 'HBGI, index of high values')],
        ['cal', 'Daily risk range', 'ADRR', R.adrr, '', s(R.adrr, `ADRR${R.adrrDays == null ? '' : `, ${R.adrrDays} of ${R.adrrDaysOf} days`}`)]
      ]) +
        `<div class="gl-g22">${card(
          'Every day on one clock',
          'Mean glucose',
          clock24(W2, 230, glScale(), (X, Y) => M.days.map((d) => `<path class="faint" d="${trace(d.pts, (q) => X(q / 3600), Y, M.step)}"/>`).join(''), 'Every day on one clock'),
          `One faint line for each day. The faint green band is ${band()} ${u}.`
        )}${card(
          'Variation (CV) of each day',
          'CV',
          bars(
            perDay((d) => d.res && d.res.cv),
            W2,
            230,
            { num: !phone && M.nd <= 16, every: everyDay(), label: 'CV of each day', none: 'No day has a result.' }
          ),
          'Percent. ' + DAYFOOT
        )}</div>` +
        `<div class="gl-g3">${card(
          'Variation (CV) by part of the day',
          'CV',
          bars(
            part((x) => x.cv),
            W3,
            200,
            { num: 1, fs: 12, label: 'CV by part of the day' }
          ),
          'Percent. Night is 00–06 h, morning 06–12, afternoon 12–18, evening 18–24.'
        )}${card(
          'Mean by part of the day',
          'Mean glucose',
          bars(
            part((x) => g(x.mean)),
            W3,
            200,
            { num: 1, fs: 12, label: 'Mean by part of the day' }
          ),
          `${u}, the same four parts.`
        )}${card(
          'GRADE: shares of the score, not of the time',
          'GRADE',
          share(
            'glG',
            [
              ['Low values', gr.hypoPct, 'var(--red)'],
              ['Values in range', gr.euPct, 'var(--teal)'],
              ['High values', gr.hyperPct, 'var(--amber)']
            ],
            W3,
            'Shares of the GRADE score'
          ),
          'How much of the score comes from low, in-range and high values.'
        )}</div>` +
        about([
          ['Total variation (CV)', pc(R.cv), 'The limit for stable glucose is below 36 %.', 'CV'],
          ['Step', stepMin == null ? '—' : stepMin + ' min', 'MAG and GVP change with the step, so compare only records with the same step.'],
          ['Days with no result', String(refused), refused ? 'They have no bar in the chart of each day.' : 'Each date has a result.', 'Active duration']
        ])
    );
  }

  // ── Night & Meals ──────────────────────────────────────────────────────────
  function mealTime(m) {
    const q = MEALS.find((x) => x.label === m.label);
    return q ? q.minOfDay : 1e6;
  }
  function pageMeals() {
    const u = G().label(),
      dawn = R.dawn || {},
      dd = dawn.days || [],
      lows = R.nocturnalHypo,
      exc = R.excursions,
      pp = (R.postprandial || []).slice().sort((a, b) => mealTime(a) - mealTime(b)),
      /* the cards hold three meals; the table below holds all */
      top = pp.slice(0, 3),
      minLow = lows && lows.length ? Math.min(...lows.map((x) => x.min)) : null,
      PK = 'Peak rise after meal',
      name = (m) => esc(String(m.label).toLowerCase());
    const cards = [
      [
        'home',
        'Morning rise',
        'Dawn rise',
        signed(dawn.medianDelta == null ? null : G().delta(dawn.medianDelta)),
        u,
        dawn.medianDelta == null ? 'too few readings from 03 to 08 h' : `middle value of ${dd.length} day${dd.length === 1 ? '' : 's'}`
      ],
      [
        'moon',
        'Lows at night',
        'Nocturnal hypo',
        lows ? lows.length : null,
        '',
        lows ? (R.nocturnalNightsCovered == null ? '15 min or more' : `in ${R.nocturnalNightsCovered} night${R.nocturnalNightsCovered === 1 ? '' : 's'} with data`) : 'no night with readings'
      ],
      [
        'arrow',
        'Fast rises',
        'Excursions',
        exc ? exc.length : null,
        '',
        exc ? (pp.length ? `${exc.filter((x) => x.annotated).length} of them near a meal you entered` : 'you entered no meal') : 'no result in this record'
      ],
      ['clock', 'Lowest at night', 'Nocturnal hypo', g(minLow), u, minLow == null ? 'no low at night' : 'in the lows at night']
    ];
    if (!top.length) cards.push(['bars', 'Peak after a meal', PK, null, u, 'you entered no meal'], ['clock', '2 h after a meal', '2 h delta after meal', null, u, 'you entered no meal']);
    for (const m of top) {
      const n = m.peakOf == null ? '' : `, ${m.peakOf} day${m.peakOf === 1 ? '' : 's'}`;
      cards.push([
        'bars',
        `Peak after ${name(m)}`,
        PK,
        signed(m.peakDelta == null ? null : G().delta(m.peakDelta)),
        u,
        m.peakDelta == null ? 'no peak with enough readings' : `after ${m.timeToPeakMin ?? '—'} min${n}${m.peakAbove ? '; the true peak is higher' : ''}`
      ]);
    }
    for (const m of top)
      cards.push([
        'clock',
        `2 h after ${name(m)}`,
        '2 h delta after meal',
        signed(m.delta2h == null ? null : G().delta(m.delta2h)),
        u,
        m.returnedPct == null ? 'no result for the way back' : `back in 3 h: ${m.returnedPct} % of ${nDays(m.returnedOf)}`
      ]);
    const COL = ['var(--teal)', 'var(--amber)', 'var(--blue)'];
    const after = () => {
      const ok = top.filter((m) => fin(m.peakDelta) && fin(m.timeToPeakMin));
      if (!ok.length) return nothing(pp.length ? 'No meal has a peak with enough readings.' : 'You entered no meal. Files holds the meal times.');
      const W = W2,
        H = 230,
        all = ok.flatMap((m) => [m.peakDelta, m.delta2h]).filter(fin),
        hi = Math.max(30, Math.ceil(Math.max(...all) / 30) * 30),
        lo = Math.min(0, Math.floor(Math.min(...all) / 30) * 30),
        end = Math.max(120, ...ok.map((m) => m.timeToPeakMin)),
        X = (m) => 44 + (m / end) * (W - (phone ? 120 : 150)),
        Y = (v) => 14 + ((hi - v) / (hi - lo)) * (H - 44),
        st = Math.max(30, Math.ceil((hi - lo) / 5 / 30) * 30);
      let s = `<path class="axis" d="M40 ${Y(0).toFixed(1)}H${W}"/>`;
      for (let v = lo; v <= hi; v += st) s += `<text x="34" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${v ? (v > 0 ? '+' : '') + G().axis(v) : 0}</text>`;
      for (let m = 0; m <= end; m += phone ? 60 : 30) s += `<text x="${X(m).toFixed(1)}" y="${H - 8}" text-anchor="middle">${m} min</text>`;
      let used = [];
      ok.forEach((m) => {
        const c = COL[top.indexOf(m)],
          pts = [[0, 0]];
        const held = [
          [m.timeToPeakMin, m.peakDelta],
          [120, m.delta2h]
        ]
          .filter((p) => fin(p[1]))
          .sort((a, b) => a[0] - b[0]);
        pts.push(...held);
        const last = pts[pts.length - 1];
        let y = Y(last[1]) + 4;
        while (used.some((q) => Math.abs(q - y) < 13)) y += 13;
        used = used.concat(y);
        s += `<path style="stroke:${c};stroke-width:1.8;fill:none;stroke-dasharray:5 4" d="M${pts.map(([a, b]) => X(a).toFixed(1) + ' ' + Y(b).toFixed(1)).join('L')}"/>${held.map(([a, b]) => `<circle r="4" style="fill:${c}" cx="${X(a).toFixed(1)}" cy="${Y(b).toFixed(1)}"/>`).join('')}<text style="fill:${c}" x="${(X(end) + 10).toFixed(1)}" y="${y.toFixed(1)}">${esc(String(m.label).slice(0, 14))}</text>`;
      });
      return svg(W, H, s, 'Change after each meal');
    };
    const riseTop = exc && exc.length ? Math.ceil(Math.max(...exc.map((e) => e.rise)) / 40) * 40 : 120;
    const riseMarks = [];
    for (let v = 0; v <= riseTop; v += Math.max(40, Math.ceil(riseTop / 4 / 40) * 40)) riseMarks.push(v);
    const excRows = (exc || []).map((e) => [
      dayName(e.startMs),
      clockOf(e.startMs),
      '+' + g(e.rise) + ' ' + u,
      `${g(e.rateMgMin) ?? '—'} ${u}/min`,
      `${g(e.peak) ?? '—'} ${u}`,
      e.annotated ? esc(e.meal || 'yes') : '—'
    ]);
    const excTable = table(
      [
        ['Day', null],
        ['Start', 'Excursions'],
        ['Rise', 'Excursions'],
        ['Rate', 'Excursions'],
        ['Peak', 'Excursions'],
        ['Your meal', null]
      ],
      excRows,
      true
    );
    const lowRows = (lows || []).map((x) => [dayName(x.startMs), clockOf(x.startMs), x.durMin + ' min', g(x.min) + ' ' + u]);
    const mealRows = pp.map((m) => [
      esc(m.label),
      mealTime(m) < 1e6 ? hm(mealTime(m) * 60) : '—',
      m.peakDelta == null ? '—' : signed(G().delta(m.peakDelta)) + ' ' + u,
      m.timeToPeakMin == null ? '—' : m.timeToPeakMin + ' min',
      m.delta2h == null ? '—' : signed(G().delta(m.delta2h)) + ' ' + u,
      pc(m.returnedPct),
      m.nDays ?? '—'
    ]);
    put(
      $('glMeals'),
      tiles(cards) +
        `<div class="gl-g22">${card(
          'Morning rise, each day',
          'Dawn rise',
          bars(
            M.days.map((d) => {
              const x = dd.find((q) => q.atMs >= d.t && q.atMs < d.t + DAY);
              return { k: dayKey(d), v: x ? G().delta(x.delta) : null, c: x && x.delta >= 20 ? 'hi' : '' };
            }),
            W2,
            230,
            { num: !phone && M.nd <= 16, every: everyDay(), label: 'Morning rise, each day', none: 'No morning has enough readings from 03 to 08 h.' }
          ),
          `${u} from the lowest value at 03–06 h to the mean of 06–08 h. Amber: app limit, ${G().axis(20)} ${u} or more. Dashed: no result. A low in the night makes the rise larger.`
        )}${card(
          'After each meal you entered',
          PK,
          after(),
          `${u}. Change from the mean of the 30 minutes before the meal: the peak, and the value after 2 hours. The app holds these points only, so the lines between them are straight.${pp.length > 3 ? ` The first 3 of ${pp.length} meals; the table holds all.` : ''}`
        )}</div>` +
        `<div class="gl-g3">${card(
          'Fast rises by time of day',
          'Excursions',
          exc && exc.length
            ? clock24(
                W3,
                200,
                { lo: 0, hi: riseTop, marks: riseMarks, zone: false, text: (v) => (v ? G().axis(v) : '0') },
                (X, Y) => exc.map((e) => `<circle r="3.4" class="${e.annotated ? '' : 'hi'}" cx="${X((((e.startMs % DAY) + DAY) % DAY) / 36e5).toFixed(1)}" cy="${Y(e.rise).toFixed(1)}"/>`).join(''),
                'Fast rises by time of day'
              )
            : nothing(exc ? 'No fast rise in this record.' : 'No result in this record.'),
          `One dot for each rise, in ${u}. Amber: no meal near it.`
        )}${card(
          'Fast rises, each day',
          'Excursions',
          bars(
            perDay((d) => (exc && d.res ? inDay(exc, d).length : null)),
            W3,
            200,
            { every: half(), num: M.nd <= 31, label: 'Fast rises, each day', none: 'No result in this record.' }
          ),
          'Pale: a part day. Dashed: a day with no result. Blue: the selected day.'
        )}${card(
          'Back near the start in 3 hours',
          'Returned to baseline',
          bars(
            pp.map((m) => ({ k: String(m.label).slice(0, 12), v: m.returnedPct })),
            W3,
            200,
            { top: 100, num: 1, fs: 12, label: 'Back near the start in 3 hours', none: pp.length ? 'No meal has enough readings.' : 'You entered no meal.' }
          ),
          `Percent of the days, for each meal. Back: ${G().axis(15)} ${u} or less above the start.`
        )}</div>` +
        `<div class="gl-g2"><div class="card gl-card"><div class="card-h">Lows at night</div>${
          lowRows.length
            ? table(
                [
                  ['Night', null],
                  ['Start', 'Nocturnal hypo'],
                  ['Length', 'Nocturnal hypo'],
                  ['Lowest', 'Nocturnal hypo']
                ],
                lowRows
              )
            : nothing(lows ? 'No low of 15 minutes or more at night.' : 'The record holds no night with readings.')
        }</div>${card('Your meals', null, MEALS.length ? MEALS.map((m) => `<div class="gl-row"><span>${esc(m.label)}</span><b>${hm(m.minOfDay * 60)}</b></div>`).join('') : nothing('You entered no meal.'), (logged() ? 'The usual time of each meal in your food log. The app uses the date and time of each entry.' : 'The app takes the same time on each day.') + ' <a href="#mealCard">Change</a>')}</div>` +
        (mealRows.length
          ? `<div class="card gl-card"><div class="card-h">Each meal</div>${table(
              [
                ['Meal', null],
                ['Time', null],
                ['Peak', PK],
                ['Time to peak', 'Time to peak after meal'],
                ['After 2 h', '2 h delta after meal'],
                ['Back in 3 h', 'Returned to baseline'],
                ['Days', null]
              ],
              mealRows,
              true
            )}${pp
              .filter((m) => m.peakAbove && peakNote(m))
              .map((m) => `<p class="tl-foot">${esc(m.label)}: ${peakNote(m)}.</p>`)
              .join('')}</div>`
          : '') +
        (excRows.length > 20
          ? `<details class="how gl-more acc-details"${paper ? ' open' : ''}><summary>Each fast rise (${excRows.length})</summary><div class="gl-block">${excTable}</div></details>`
          : excRows.length
            ? `<div class="card gl-card"><div class="card-h">Each fast rise</div>${excTable}</div>`
            : '')
    );
  }

  // ── Food & Heart ───────────────────────────────────────────────────────────
  const KINDS = [
    ['glucose_excursion', 'Fast rises', 'Excursions', 'var(--teal)', 'k-dot'],
    ['dawn_surge', 'Morning rises', 'Dawn rise', 'var(--blue)', 'k-open'],
    ['nocturnal_hypo', 'Lows at night', 'Nocturnal hypo', 'var(--red)', 'k-sq']
  ];
  /** The heart cards. A field of the file that was not a number has its own reason. */
  function heartCards(f) {
    const no = 'no ECGDex file loaded',
      bad = (k) => ((f && f.notNumbers) || []).includes(k),
      why = (k, t) => (!f ? no : bad(k) ? 'the file holds no number here' : t),
      F = global.GLUFUSION,
      m = f && f.morph;
    return [
      [
        'clock',
        'Slope of heart rate variability',
        'bσ(lnRMSSD) slope',
        f ? signed(f.slope) : null,
        '/h',
        f && f.slope != null ? 'trend of its spread in the night' : why('slope', (F && F.SLOPE_WHY && F.SLOPE_WHY[f && f.slopeReason]) || 'the file holds no slope')
      ],
      ['pulse', 'Heart-rate surge', 'Autonomic risk', f ? signed(f.surgeEsc) : null, '%', f && f.surgeEsc != null ? 'change of the surges in the night' : why('surge', 'the file holds no surge')],
      ['shield', 'Autonomic risk', 'Autonomic risk', f ? f.autoRisk : null, '', f && f.autoRisk != null ? '0 to 1, from the ECGDex file' : why('', 'the file holds no input for it')],
      [
        'wave',
        'Glucose swing score',
        'Glycemic variability',
        f ? f.glyVar : null,
        '',
        f ? (f.glyVar == null ? 'no result in this record' : '0 to 1, from the whole record') : 'made with an ECGDex file only'
      ],
      [
        'pulse',
        'QTc',
        'QTc (ECGDex)',
        m ? m.qtc : null,
        'ms',
        m && m.qtc != null ? (m.qtcMethod ? esc(m.qtcMethod) : 'from the ECGDex file') + (m.qtcProlonged ? ', long' : '') + qtcLimit() : why('qtc', 'the file holds no QTc')
      ]
    ];
  }
  /** The limit of the fusion file: 450 ms, and 460 ms for a woman. A sex that nobody entered takes the limit for men. */
  function qtcLimit() {
    const p = R.profile || {},
      o = p._origins && p._origins.sex;
    return p.sex === 'F' ? ', limit 460' : `, limit 450${o === 'you' || o === 'detected' ? '' : ' (sex not set, limit for men)'}`;
  }
  /** QTc by clock time. The line stops where the time between two parts is more than 1.5 times the usual step. */
  function qtcLine(pairs) {
    const W = W2,
      H = 200,
      ps = pairs.filter((q) => fin(q.ms) && fin(q.qtc)),
      gaps = ps
        .slice(1)
        .map((q, i) => q.ms - ps[i].ms)
        .sort((a, b) => a - b),
      step = gaps[gaps.length >> 1] || 1,
      ys = ps.map((q) => q.qtc),
      lo = Math.floor(Math.min(...ys) / 10) * 10,
      hi = Math.max(lo + 10, Math.ceil(Math.max(...ys) / 10) * 10),
      a = ps[0].ms,
      b = Math.max(a + 1, ps[ps.length - 1].ms),
      X = (t) => 44 + ((t - a) / (b - a)) * (W - 70),
      Y = (v) => 12 + ((hi - v) / (hi - lo)) * (H - 44);
    let s = '';
    for (const v of [lo, (lo + hi) / 2, hi]) s += `<path class="grid" d="M40 ${Y(v).toFixed(1)}H${W}"/><text x="34" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${v}</text>`;
    for (let i = 0; i < 4; i++) s += `<text x="${X(a + ((b - a) * i) / 3).toFixed(1)}" y="${H - 8}" text-anchor="${i === 3 ? 'end' : i ? 'middle' : 'start'}">${clockOf(a + ((b - a) * i) / 3)}</text>`;
    const d = ps.map((q, i) => `${i && q.ms - ps[i - 1].ms <= 1.5 * step ? 'L' : 'M'}${X(q.ms).toFixed(1)} ${Y(q.qtc).toFixed(1)}`).join('');
    return svg(W, H, `${s}<path class="ln" d="${d}"/>${ps.map((q) => `<circle r="2.8" cx="${X(q.ms).toFixed(1)}" cy="${Y(q.qtc).toFixed(1)}"/>`).join('')}`, 'QTc through the night');
  }
  function heartPanel(f) {
    if (!f)
      return `<div class="card gl-card"><div class="card-h">Heart and glucose, one night</div>${nothing('No result. Load an ECGDex file of a night in this record to compare the two. <a href="#ecgJsonLoad">Open files</a>')}</div>`;
    const m = f.morph,
      bad = (k) => (f.notNumbers || []).includes(k),
      val = (v, unit, k) => (v != null ? v + ' ' + unit : bad(k) ? '— (no number in the file)' : '— (not in the file)'),
      CONC = {
        'concordant-elevated': 'both raised',
        'concordant-low': 'both low',
        discordant: 'one is raised, the other is not',
        'autonomic-input-missing': 'no heart part in the file'
      },
      HQ = { elevated: 'raised', 'qtc-only': 'long QTc only', 'hypo-only': 'low glucose only', clear: 'clear', none: '—' };
    const rows =
      row('Heart and glucose together', 'Autonomic risk', CONC[f.concordance] || '—') +
      row('Night glucose risk', 'Glycemic variability', f.nocturnalGlucoseRisk == null ? '—' : f.nocturnalGlucoseRisk) +
      row('Glucose measured in the ECG night', 'Coverage', f.nightCVMeasuredMin == null ? '—' : f.nightCVMeasuredMin + (f.nightCVSpanMin == null ? '' : ' of ' + f.nightCVSpanMin) + ' min') +
      (m
        ? row('Low glucose with long QTc', 'Hypo⟷QTc risk', HQ[m.hypoQtcRisk == null ? 'none' : m.hypoQtcRisk] || '—') +
          row('PR', 'QTc (ECGDex)', val(m.pr, 'ms', 'pr')) +
          row('QRS', 'QTc (ECGDex)', val(m.qrsDur, 'ms', 'qrs')) +
          row('ST', 'QTc (ECGDex)', val(signed(m.stLevel), 'µV', 'st')) +
          row('TWA', 'QTc (ECGDex)', val(m.twa ? m.twa.uv : null, 'µV', 'twa'))
        : '');
    const U = global.GLUUI,
      tr = m && m.qtcTrend;
    const plane =
      U && U.fusionScatter
        ? U.fusionScatter([{ x: f.autoRisk, y: f.glyVar, label: 'this night', col: 'var(--blue)' }], {
            absentMsg: 'No point. The autonomic risk of this night was not measured.',
            axisCol: 'var(--text3)',
            xmn: 0,
            xmx: 1,
            ymn: 0,
            ymx: 1,
            xlab: 'autonomic risk →',
            ylab: 'glucose swing score →'
          })
        : '';
    const line = tr && tr.pairs && tr.pairs.some((q) => fin(q.ms) && fin(q.qtc)) ? qtcLine(tr.pairs) : nothing('The file holds no QTc for each part of the night.');
    return (
      `<div class="card gl-card"><div class="card-h">Heart and glucose, one night</div>${rows}<p class="tl-foot">${esc(U && U.alignText ? U.alignText(f) : f.alignNote || '')} The notes on this night are below, in the part with the earlier charts.</p></div>` +
      `<div class="gl-g22">${card('Heart and glucose on one plane', 'Autonomic risk', plane, 'Both scores go from 0 to 1. One dot for this night.')}${card('QTc through the night', 'QTc (ECGDex)', line, tr ? `ms. ${tr.n} parts of the night with glucose at the same time, r = ${tr.r == null ? '—' : tr.r}.` : '')}</div>`
    );
  }
  function pageFood() {
    const N = R.nutrition,
      f = R.fusion,
      u = G().label(),
      has = !!N && N.matchedDays > 0,
      ck = (N && N.carbsKey) || 'netCarbs',
      carb = ck === 'netCarbs' ? 'Net carbs' : 'Carbs',
      list = (N && N.matched) || [],
      n = N ? N.matchedDays : null;
    const rel = (k) => {
      if (!N) return 'no food log loaded';
      if (!has) return 'the two files share no day';
      const q = (N.corrStats && N.corrStats[k]) || {},
        c = q.n == null ? n : q.n,
        v = N.corr && N.corr[k];
      if (v == null) return c < 3 ? `needs 3 shared days, has ${c}` : 'the food log holds no such amount';
      return q.word ? `r, ${esc(q.word)}, ${c} days` : c < 7 ? `r, ${c} days, too few for a word` : `r, no clear relation at ${c} days`;
    };
    const fc = (name, k) => ['heart', name, 'Diet vs glucose r', signed((N && N.corr && N.corr[k]) ?? null), '', rel(k)];
    const none = !N ? 'No food log loaded. <a href="#nutLoad">Open files</a>' : 'The two files share no day.';
    const dots = (field, conv, label) => {
      const pts = list.map((q) => ({ x: q[ck], y: conv(q[field]) })).filter((p) => fin(p.x) && fin(p.y));
      if (!pts.length) return nothing(none);
      const W = W2,
        H = 230,
        xs = pts.map((p) => p.x),
        ys = pts.map((p) => p.y),
        spread = Math.max(...ys) - Math.min(...ys),
        st = spread > 8 ? 5 : spread > 1.6 ? 1 : 0.5,
        fix = (v) => (st < 1 ? v.toFixed(1) : String(Math.round(v))),
        x0 = Math.max(0, Math.floor(Math.min(...xs) / 10) * 10 - 10),
        x1 = Math.ceil(Math.max(...xs) / 10) * 10 + 10,
        y0 = Math.floor(Math.min(...ys) / st) * st - st,
        y1 = Math.ceil(Math.max(...ys) / st) * st + st,
        X = (v) => 44 + ((v - x0) / (x1 - x0)) * (W - 70),
        Y = (v) => 12 + ((y1 - v) / (y1 - y0)) * (H - 44),
        ym = st < 1 ? (y0 + y1) / 2 : Math.round((y0 + y1) / 2),
        xm = Math.round((x0 + x1) / 2);
      let s = `<path class="axis" d="M40 ${H - 32}H${W}"/>`;
      for (const v of [y0, ym, y1]) s += `<path class="grid" d="M40 ${Y(v).toFixed(1)}H${W}"/><text x="34" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${fix(v)}</text>`;
      [x0, xm, x1].forEach((v, i) => {
        s += `<text x="${X(v).toFixed(1)}" y="${H - 10}" text-anchor="middle">${v}${i === 2 ? ' g' : ''}</text>`;
      });
      return svg(W, H, s + pts.map((p) => `<circle r="4.5" cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}"/>`).join(''), label);
    };
    const fday = (field) =>
      M.days.map((d) => {
        const x = list.find((q) => q.ms >= d.t && q.ms < d.t + DAY);
        return { k: dayKey(d), v: x && fin(x[field]) ? x[field] : null, c: d.k === SEL ? 'sel' : '' };
      });
    /* the same day numbers stand below each of the three food charts */
    const fbar = (field, label) => bars(fday(field), W3, 200, { every: half(), label, none: has ? 'The food log holds no such amount.' : none });
    const evs = (R.events || []).filter((e) => fin(e.tMs)),
      count = (k) => (R.events || []).filter((e) => e.impulse === k).length,
      show = M.days.length > 31 ? M.days.slice(TOP, TOP + 31) : M.days,
      d1 = show[0].t,
      rh = 17,
      L = 74,
      X = (s) => L + (s / 86400) * (W1 - L - 10);
    let c = '';
    show.forEach((d, i) => {
      c += `<text x="${L - 8}" y="${16 + i * rh}" text-anchor="end">${dayName(d.t)}</text><path class="grid" d="M${L} ${12 + i * rh}H${W1 - 10}"/>`;
      for (const o of d.holes) if (!EDGE[o.reason]) c += `<rect class="hat" x="${X(o.a).toFixed(1)}" y="${7 + i * rh}" width="${(X(o.b) - X(o.a)).toFixed(1)}" height="10"/>`;
    });
    for (const e of evs) {
      const kind = KINDS.find((k) => k[0] === e.impulse),
        i = Math.floor((e.tMs - d1) / DAY);
      if (!kind || i < 0 || i >= show.length) continue;
      const ex = X((e.tMs - show[i].t) / 1000);
      // each kind has its own form: a dot, a dot that is open on paper, and a square
      c +=
        kind[4] === 'k-sq'
          ? `<rect style="fill:${kind[3]}" x="${(ex - 4).toFixed(1)}" y="${8 + i * rh}" width="8" height="8"/>`
          : `<circle class="${kind[4]}" r="4.5" style="fill:${kind[3]}" cx="${ex.toFixed(1)}" cy="${12 + i * rh}"/>`;
    }
    for (const q of [0, 6, 12, 18, 24]) c += `<text x="${X(q * 3600).toFixed(1)}" y="${show.length * rh + 20}" text-anchor="${q === 24 ? 'end' : q ? 'middle' : 'start'}">${p2(q)}:00</text>`;
    const key = KINDS.map(
      ([k, w, l, col, form]) => `<span class="gl-key"><i class="gl-sw ${form === 'k-sq' ? '' : 'round '}${form}" style="background:${col}"></i>${w} ${ev(l)} <b>${count(k)}</b></span>`
    ).join('');
    const other = (R.events || []).length - KINDS.reduce((a, k) => a + count(k[0]), 0);
    put(
      $('glFood'),
      tiles([
        fc('Carbs and mean', 'carbsVsMean'),
        fc('Carbs and range', 'carbsVsTIR'),
        fc('Carbs and CV', 'carbsVsCV'),
        fc('Sugars and mean', 'sugarsVsMean'),
        fc('Fiber and range', 'fiberVsTIR'),
        ...heartCards(f)
      ]) +
        `<div class="gl-g22">${card(`${carb} and mean glucose`, 'Diet vs glucose r', dots('mean', g, `${carb} and mean glucose`), `${n ? `One dot for each of ${n} matched days, which both files hold. ` : ''}Up: mean in ${u}. Across: ${carb.toLowerCase()} in g. A link is not a cause.`)}${card(
          `${carb} and variation (CV)`,
          'Diet vs glucose r',
          dots('cv', (v) => v, `${carb} and CV`),
          `${n ? `The same ${n} matched days. ` : ''}Up: CV in percent. Across: ${carb.toLowerCase()} in g. A link is not a cause.`
        )}</div>` +
        `<div class="gl-g3">${card(`${carb}, each day`, carb, fbar(ck, `${carb}, each day`), 'g, from your food log. Dashed: the two files do not share that day, or the log holds no amount.')}${card('Sugars, each day', 'Sugars', fbar('sugars', 'Sugars, each day'), 'g, from your food log.')}${card('Fiber, each day', 'Fiber', fbar('fiber', 'Fiber, each day'), 'g, from your food log.')}</div>` +
        `<div class="gl-g2"><div class="card gl-card"><div class="card-h">Events by day and clock time</div><div class="gl-keys">${key}</div>${svg(W1, show.length * rh + 26, c, 'Events by day and clock time')}<p class="tl-foot">One dot for each event of the export. Hatched: no value.${show.length < M.nd ? ` Days ${show[0].k + 1} to ${show[show.length - 1].k + 1} of ${M.nd}, as in All Days.` : ''}</p></div>` +
        card(
          'Events for the Integrator',
          null,
          KINDS.map(([k, w, l]) => row(w, l, count(k))).join('') +
            (other ? `<div class="gl-row"><span>With the ECGDex file ${ev('Excursions')}</span><b>${other}</b></div>` : '') +
            `<div class="gl-row"><span>All ${ev('Excursions')}</span><b>${(R.events || []).length}</b></div>`,
          `A morning rise is an event at ${G().axis(20)} ${u} or more.`
        ) +
        `</div>${heartPanel(f)}` +
        (list.length
          ? `<div class="card gl-card"><div class="card-h">Food and glucose, each day</div>${table(
              [
                ['Day', null],
                [carb, carb],
                ['Sugars', 'Sugars'],
                ['Fiber', 'Fiber'],
                ['Mean', 'Mean glucose'],
                ['In range', 'Time in Range'],
                ['CV', 'CV']
              ],
              list.map((q) => [dayName(q.ms), gram(q[ck]), gram(q.sugars), gram(q.fiber), `${g(q.mean) ?? '—'} ${u}`, pc(q.tir), pc(q.cv)]),
              true
            )}</div>`
          : '') +
        about([
          ['Shared days', n == null ? '—' : String(n), 'A day counts when the glucose file and the food log both hold it.', 'Active duration'],
          ['r', '−1 to +1', 'It shows if two numbers move together. It does not show a cause. The page tests five relations, so one can stand out by chance.'],
          ['No clear relation', '5 % limit', 'The app gives no word when chance alone can explain the relation.']
        ])
    );
  }
  const gram = (v) => (fin(v) ? v + ' g' : '—');

  // ── Signal Quality ─────────────────────────────────────────────────────────
  function pageQuality() {
    const u = G().label(),
      ses = R.sessions || [],
      meds = ses.map((x) => x.median).filter(fin),
      drifts = ses.map((x) => x.driftPerDay).filter(fin),
      out = R.outOfRange || {},
      nOut = fin(out.below) && fin(out.above) ? out.below + out.above : null,
      gaps = [];
    for (const d of M.days)
      for (const h of d.holes) {
        if (h.reason !== 'none') continue;
        const a = d.t + h.a * 1000,
          last = gaps[gaps.length - 1];
        // a gap over midnight is one gap
        if (last && Math.abs(last.b - a) < 1000) last.b = d.t + h.b * 1000;
        else gaps.push({ a, b: d.t + h.b * 1000 });
      }
    const big = gaps
      .slice()
      .sort((x, y) => y.b - y.a - (x.b - x.a))
      .slice(0, 12)
      .sort((x, y) => x.a - y.a);
    const cw = W1 * (phone ? 1 : 1.35),
      rh = M.nd > 45 ? 9 : 17,
      bh = M.nd > 45 ? 6 : 11,
      L = paper ? 104 : 74,
      lab = M.nd > 45 ? 7 : paper ? 2 : 1,
      x = (s) => L + (s / 86400) * (cw - L - 6);
    let c = '';
    for (const d of M.days) {
      const y = 6 + d.k * rh;
      if (d.k % lab === 0) c += `<text x="${L - 8}" y="${y + 10}" text-anchor="end">${dayName(d.t)}</text>`;
      for (const q of runsOf(d.pts, M.step)) c += `<rect x="${x(q[0].s).toFixed(1)}" y="${y}" width="${(x(Math.min(86400, q[q.length - 1].s + M.step)) - x(q[0].s)).toFixed(1)}" height="${bh}"/>`;
      for (const o of d.holes)
        if (!EDGE[o.reason]) c += `<rect class="hat" x="${x(o.a).toFixed(1)}" y="${y}" width="${(x(o.b) - x(o.a)).toFixed(1)}" height="${bh}"><title>${WORDS[o.reason]}</title></rect>`;
    }
    for (const q of [0, 6, 12, 18, 24]) c += `<text x="${x(q * 3600).toFixed(1)}" y="${M.nd * rh + 20}" text-anchor="${q === 24 ? 'end' : q ? 'middle' : 'start'}">${p2(q)}:00</text>`;
    const conf = R.dataQualityConf;
    put(
      $('glQuality'),
      tiles([
        ['clock', 'Sensor active', '% Sensor active', R.pctActive, '%', activeCard()[5]],
        ['list', 'Readings', 'Coverage', nf(R.nReadings), '', fin(R.cadence) ? `one for each ${R.cadence} min` : 'the time between readings is not known'],
        ['wave', 'Gaps', '% Sensor active', R.nGaps, '', R.nGaps ? `${gapText()} with no reading` : 'no gap'],
        ['shield', 'Data confidence', 'Data confidence', conf, '×', conf == null ? 'no result in this record' : 'read it beside the Stability Score'],
        ['bell', 'Warm-up', 'Warm-up suppressed', R.warmupMin, 'min', 'left out, first hours of a sensor'],
        ['moon', 'Pressure lows', 'Compression flagged', R.compMin, 'min', 'possible, left out, found by form'],
        ['arrow', 'Outside the limits', 'Coverage', nOut, '', 'rows with the word Low or High'],
        ['cal', 'Sensor sessions', 'Active duration', R.nSessions, '', 'split at gaps of 90 min or more, or at a warm-up'],
        [
          'bars',
          'Session difference',
          'Between-session spread',
          meds.length > 1 ? g(Math.max(...meds) - Math.min(...meds)) : null,
          u,
          meds.length > 1 ? 'highest minus lowest middle value' : 'needs two sessions'
        ],
        [
          'arrow',
          'Largest drift',
          'Largest drift',
          drifts.length ? G().drift(Math.max(...drifts.map(Math.abs))).display : null,
          u + '/day',
          drifts.length ? 'sign: see the graph' : 'no session is long enough'
        ]
      ]) +
        card(
          'When the sensor gave readings',
          'Coverage',
          svg(cw, M.nd * rh + 26, c, 'When the sensor gave readings'),
          'One row for each day. Hatched: no value. Empty: before the start or after the end of the record.'
        ) +
        `<div class="gl-g22">${card(
          'Day covered',
          'Coverage',
          bars(
            perDay(
              (d) => d.res && d.res.coveragePct,
              () => ''
            ),
            W2,
            200,
            { top: 100, every: everyDay(), label: 'Day covered', none: 'No day has a result.' }
          ),
          'Percent of the readings that a full day has. Pale: a part day. Dashed: a day with no result.'
        )}${card(
          'Length of each gap',
          '% Sensor active',
          bars(
            big.map((q) => ({
              k: big.length > (phone ? 3 : 6) ? String(new Date(q.a).getUTCDate()) + ' ' + MON[new Date(q.a).getUTCMonth()] : dayName(q.a).slice(4) + ' ' + clockOf(q.a),
              v: +((q.b - q.a) / 36e5).toFixed(1)
            })),
            W2,
            200,
            { num: 1, fs: 12, label: 'Length of each gap', none: 'No gap in this record.' }
          ),
          'Hours with no reading.' + (gaps.length > big.length ? ` The ${big.length} longest of ${gaps.length} gaps.` : '')
        )}</div>` +
        `<div class="gl-g22">${card(
          'Middle value of each session',
          'Between-session spread',
          bars(
            ses.map((s) => ({ k: (ses.length > 6 ? '' : 'Session ') + s.idx, v: g(s.median) })),
            W2,
            190,
            { num: ses.length <= 16, fs: 12, label: 'Middle value of each session', none: 'No session has a middle value.' }
          ),
          `${u}. The food and the days are different too, so a difference is not proof of a sensor error.`
        )}${card(
          'Drift of each session',
          'Largest drift',
          bars(
            ses.map((s) => ({
              k: (ses.length > 6 ? '' : 'Session ') + s.idx,
              v: fin(s.driftPerDay) ? +G().drift(s.driftPerDay).display : null,
              t: fin(s.driftPerDay) ? (s.driftPerDay > 0 ? '+' : '') + String(G().drift(s.driftPerDay).display).replace('-', '−') : ''
            })),
            W2,
            190,
            { num: ses.length <= 16, fs: 12, label: 'Drift of each session', none: 'No session is long enough for a drift.' }
          ),
          `${u} per day, up or down. Dashed: no result.`
        )}</div>`
    );
  }

  // ── All Numbers: the words of the table on the page ───────────────────────
  /* The rows also make the CSV file, so they keep their names. Only the page shows the names of the cards. */
  const SHOWN = {
    '→ nocturnal_glucose_risk': 'Night glucose risk',
    '→ glucose_autonomic_correlation': 'Glucose and heart correlation',
    Excursions: 'Fast rises',
    'Nocturnal hypos': 'Lows at night',
    'Compression flagged': 'Pressure lows',
    'Dawn phenomenon': 'Morning rise',
    'CONGA-1h': 'Spread of 1 h changes',
    'CONGA-2h': 'Spread of 2 h changes',
    'CONGA-4h': 'Spread of 4 h changes',
    'Glycemic variability': 'Glucose swing score'
  };
  const BAND_ID = { SD: 'sd', MAGE: 'mage', MODD: 'modd', GVP: 'gvp', MAG: 'mag' };
  /** The name and the note of one row as the page shows them. A state with no goal names the limit of the app. */
  function shown(name, state, note) {
    let n = note;
    if (name === 'GMI' || name === 'GMI (under 14 d)') n = String(n).replace(/lab-A1c PROXY, not A1c/i, 'estimate from the mean, not a lab A1c');
    if (name === 'Data confidence') n = String(n).replace('Scales stability-score interpretation', 'read it beside the Stability Score');
    const b = BAND_ID[name] && global.GlucoRegistry.BANDS[BAND_ID[name]];
    if (b && state !== 'neutral') n += ` · app limit: ${name === 'GVP' ? `${b.good} and ${b.warn} %` : `${g(b.good)} and ${g(b.warn)} ${G().label()}${name === 'MAG' ? '/h' : ''}`}`;
    if (/^PPGR · /.test(name) && state !== 'neutral') n += ` · app limit: ${g(40)} and ${g(70)} ${G().label()}`;
    if (/^— Fusion/.test(name) && R && R.fusion && global.GLUUI && global.GLUUI.alignText) n = global.GLUUI.alignText(R.fusion);
    const out = SHOWN[name] ? { name: SHOWN[name], note: name.replace(/^→ /, '') + (n ? ' · ' + n : '') } : { name, note: n };
    return name === '→ nocturnal_glucose_risk' ? Object.assign(out, { mark: 'Glycemic variability' }) : out;
  }

  // ── the header ─────────────────────────────────────────────────────────────
  function head() {
    const a = $('glWhen'),
      b = $('glCover');
    if (!a || !b) return;
    const y = (ms) => new Date(ms).getUTCFullYear(),
      span = (from, to) => (dayName(from) === dayName(to) && y(from) === y(to) ? '' : dayName(from) + (y(from) === y(to) ? '' : ' ' + y(from)) + ' – ') + dayName(to) + ' ' + y(to);
    if (!R) {
      const from = REV && fin(REV.startEpochMs) ? REV.startEpochMs : null,
        sec = REV && REV.coverage ? REV.coverage.spanSec : null, // first reading to last reading
        to = from == null ? null : REV.spanMin > 0 ? from + REV.spanMin * 60000 - 1 : fin(sec) && sec >= 0 ? from + sec * 1000 : null;
      a.textContent = from == null ? '' : to == null ? 'From ' + dayName(from) + ' ' + y(from) : span(from, to);
      b.textContent = !REV ? '' : from == null ? 'from an export with no date' : 'from an export';
      return;
    }
    if (document.body.dataset.dx === 'day') {
      const d = M.days[SEL],
        rec = (d.pts.length * M.step) / 60,
        gap = d.holes.filter((h) => !EDGE[h.reason]).reduce((s, h) => s + (h.b - h.a) / 60, 0);
      a.textContent = dayName(d.t) + ' ' + y(d.t);
      b.textContent = dur(rec) + ' recorded, ' + dur(gap) + ' with no value';
    } else {
      a.textContent = span(M.d0, M.days[M.nd - 1].t);
      b.textContent = (fin(R.activeMin) ? dur(R.activeMin) + ' recorded, ' : '') + gapText() + ' with no reading';
    }
  }

  function drawAll() {
    put($('glSideMark'), ev('Stability Score'));
    paper = document.body.classList.contains('dx-paper');
    phone = global.innerWidth < 600 && !paper;
    room = roomNow(paper);
    W1 = phone ? 430 : 980;
    W2 = phone ? 430 : 660;
    pageDays();
    pageDay();
    pageSwings();
    pageMeals();
    pageFood();
    pageQuality();
    openLine();
    rowsOld = false;
    head();
  }
  /** Selects a calendar day of the record, and a time of that day. */
  function select(k, sec) {
    if (!R || !(k >= 0 && k < M.nd)) return;
    SEL = k;
    SEC = fin(sec) ? Math.max(0, Math.min(86399, sec)) : firstTime(M.days[k]);
    if (SEL < TOP || SEL >= TOP + dayRows()) TOP = Math.max(0, Math.min(M.nd - dayRows(), SEL - (SEL % dayRows())));
    drawAll();
  }
  /** Draws each page. A new record opens at its first day; a changed unit or a changed meal keeps the day and the time. */
  function render(r, o) {
    if (!r || !r.series || !r.series.N) return clear();
    REV = null;
    put($('glNumNote'), '');
    put($('glProfNote'), '');
    R = r;
    MEALS = ((o && o.meals) || [])
      .filter((m) => fin(m.minOfDay))
      .slice()
      .sort((a, b) => a.minOfDay - b.minOfDay);
    M = model(r);
    // The key of the trace explorer follows the unit switch, as its axis does.
    for (const [id, t] of [
      ['glKeyIn', 'in range ' + band()],
      ['glKeyLow', 'low <' + G().tick(LOW)],
      ['glKeyHigh', 'high >' + G().tick(HIGH)]
    ])
      if ($(id)) $(id).textContent = t;
    const key = M.first + ' ' + M.end;
    if (key !== T0) {
      T0 = key;
      SEL = firstDay();
      TOP = Math.max(0, M.nd - dayRows());
      SEC = firstTime(M.days[SEL]);
    }
    drawAll();
  }
  /* An export holds the summary of a record, so these pages have nothing to draw. */
  const IN_REVIEW = ['glDayCards', 'glSwings', 'glMeals', 'glFood', 'glNumNote', 'glProfNote', 'glQuality'];
  /** The state of a review: no record, the dates of the export, and the reason on each page with no data. */
  function review(rec) {
    clear();
    REV = rec || {};
    for (const id of IN_REVIEW)
      put(
        $(id),
        '<div class="card gl-card"><p>This file is an export. It holds a summary of the record and not each reading. The summary is on All Days. To see this page, open the glucose file.</p></div>'
      );
    head();
  }
  function clear() {
    R = null;
    REV = null;
    M = null;
    T0 = null;
    for (const id of ['glDays', 'glDayCards', 'glDayNear', 'glDayCharts', 'glDayTables', 'glSwings', 'glMeals', 'glFood', 'glNumNote', 'glProfNote', 'glQuality']) put($(id), '');
    head();
  }

  // ── the reader's hand ──────────────────────────────────────────────────────
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('click', (e) => {
      if (!R || !e.target.closest) return;
      const rows = e.target.closest('[data-gl-rows]'),
        step = e.target.closest('[data-gl-step]'),
        day = e.target.closest('[data-gl-day]'),
        strip = e.target.closest('[data-gl-strip]');
      if (rows) {
        TOP = Math.max(0, Math.min(M.nd - dayRows(), TOP + dayRows() * +rows.dataset.glRows));
        rowsNow();
        pageFood();
      } else if (step) select(SEL + +step.dataset.glStep, SEC);
      else if (day) {
        const plot = e.target.closest('.tl-plot'),
          box = plot && plot.getBoundingClientRect();
        select(+day.dataset.glDay, box ? ((e.clientX - box.left) / box.width) * 86400 : SEC);
        if (!e.target.closest('a')) global.location.hash = '#gl-day';
      } else if (strip && M.nd > dayRows()) {
        const [l, rt, W] = strip.dataset.glStrip.split(' ').map(Number),
          box = strip.getBoundingClientRect(),
          k = Math.floor(((((e.clientX - box.left) / box.width) * W - l) / (rt - l)) * M.nd);
        TOP = Math.max(0, Math.min(M.nd - dayRows(), k - dayRows() / 2));
        rowsNow();
        pageFood();
      }
    });
    if (global.MutationObserver && document.body)
      new global.MutationObserver(() => {
        head();
        if (R && rowsOld && document.body.dataset.dx === 'days') rowsNow();
      }).observe(document.body, { attributes: true, attributeFilter: ['data-dx'] });
    global.addEventListener('resize', () => {
      const onPaper = document.body.classList.contains('dx-paper');
      if (R && (paper !== onPaper || room !== roomNow(onPaper))) drawAll();
    });
  }

  global.GluPages = { render, review, clear, model, select, shown };
})(typeof window !== 'undefined' ? window : globalThis);
