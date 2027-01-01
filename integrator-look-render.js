// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Tepna · Integrator — the look: number cards, graphs, time line and summary of each page. Display only.
//
// THIS FILE CALCULATES NO METRIC. A card or a graph reads a field that `integrator-dsp.js` or
// `integrator-longitudinal.js` already made. The older cards and tables stay in the page, in lists that open.
(function (global) {
  const doc = global.document;
  const P = global.DexParts,
    R = global.IntegratorRender;
  if (!doc || !P || !R) return;

  const $ = (id) => doc.getElementById(id);
  /* The one writer of markup. A text that can come from a file passes `esc` before it gets here. */
  const html = (el, h) => {
    if (typeof el === 'string') el = $(el);
    if (el) el.innerHTML = h;
  };
  const text = (id, s) => {
    if ($(id)) $(id).textContent = s;
  };
  const fin = Number.isFinite;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const minus = (s) => String(s).replace(/-(?=[\d.])/g, '−');
  const nf = (v, d) => (fin(v) ? minus(d == null ? v : v.toFixed(d)) : '—');
  const signed = (v, d) => (fin(v) && +v.toFixed(d) > 0 ? '+' : '') + nf(v, d);
  const few = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const DAY = 86400000,
    HOUR = 3600000;

  /* ── Evidence marks ──────────────────────────────────────────────────────────────────────────
     A key is a plain tier, a finding of the renderer, or `hr:` / `resp:` / `cls:` / `bi:` with its source. */
  const TIERS = ['measured', 'validated', 'emerging', 'experimental', 'heuristic'];
  const MAPS = { hr: R.HR_EV, resp: R.RESP_EV, cls: R.CLS_EV, bi: R.BI_EV };
  function gradeOf(key) {
    if (!key) return null;
    if (TIERS.includes(key)) return { evidence: key };
    const [map, id] = String(key).split(/:(.*)/);
    return (MAPS[map] && MAPS[map][id]) || R.FINDING_EVIDENCE[key] || null;
  }
  const mark = (key) => {
    const g = gradeOf(key);
    return g ? global.MetricRegistry.badge(g.evidence, g.cite) : '';
  };
  global.evBadge = mark;
  /* A value that several sources give together is as sure as the weakest of them. */
  const weakest = (keys) => {
    const tiers = keys.map((k) => (gradeOf(k) || {}).evidence).filter(Boolean);
    return tiers.sort((a, b) => TIERS.indexOf(b) - TIERS.indexOf(a))[0] || '';
  };

  /* ── Names and colours of the sources ───────────────────────────────────────────────────────── */
  const NAME = { ECGDex: 'Chest ECG', PpgDex: 'Optical', OxyDex: 'Ring', MotionDex: 'Movement', EEGDex: 'EEG', GlucoDex: 'Glucose', CPAPDex: 'PAP device' };
  const COLOR = { ECGDex: 'var(--teal)', PpgDex: 'var(--blue)', OxyDex: 'var(--purple)', MotionDex: 'var(--text2)', HRVDex: 'var(--blue)', PulseDex: 'var(--purple)', CPAPDex: 'var(--text2)' };
  // Each app has its own dashes: two apps can share a colour, and a gray print shows none.
  const DASH = { PpgDex: '7 4', HRVDex: '7 3 2 3 2 3', OxyDex: '14 3', PulseDex: '12 3 2 3', MotionDex: '2 3', CPAPDex: '2 6' };
  const nameOf = (n) => NAME[n] || n || 'unknown';
  const colorOf = (n) => COLOR[n] || 'var(--teal)';
  const CLS = { 'ecg-network': 'ECG', 'eeg-network': 'EEG', ring: 'Ring', 'chest-motion': 'Chest movement', 'ecg-posture': 'ECGDex', 'motion-posture': 'MotionDex' };
  const clsName = (id) => CLS[id] || id;

  /* ── Sizes, clock and scale ─────────────────────────────────────────────────────────────────── */
  const onPaper = () => doc.body.classList.contains('dx-paper');
  const phone = () => !onPaper() && global.innerWidth <= 720;
  const width = (n) => (phone() ? 430 : n === 1 ? (onPaper() ? 700 : 1330) : n === 2 ? (onPaper() ? 460 : 660) : 430);
  const svg = (w, h, b, label) => `<svg class="bars" viewBox="0 0 ${w} ${h}"${label ? ` role="img" aria-label="${esc(label)}"` : ''}>${b}</svg>`;
  const tx = (x, y, t, a = 'middle', cls = '', st = '') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${a}"${cls ? ` class="${cls}"` : ''}${st ? ` style="${st}"` : ''}>${t}</text>`;
  const none = (why) => `<p class="ix-none">${esc(why)}</p>`;
  const iso = (t) => new Date(t).toISOString();
  const clock = (t, s) => iso(t).slice(11, s ? 19 : 16);
  const day = (t) => iso(t).slice(0, 10);
  function hourTicks(a, b, room) {
    const max = Math.max(2, Math.floor(room / 110));
    const step = [1, 2, 3, 4, 6, 12, 24, 48, 96, 168, 336, 720, 1440, 4320].find((h) => (b - a) / (h * HOUR) <= max) || 8760;
    const out = [];
    for (let t = Math.ceil(a / (step * HOUR)) * step * HOUR; t <= b; t += step * HOUR) out.push(t);
    return out;
  }
  const tickText = (a, b, t) => (b - a > 36 * HOUR ? iso(t).slice(5, 10) + (b - a < 96 * HOUR ? ' ' + clock(t) : '') : clock(t));
  function stops(lo, hi, n = 4) {
    if (hi - lo < 1e-9) hi = lo + (Math.abs(lo) || 1) * 0.1;
    const r = (hi - lo) / n,
      p = 10 ** Math.floor(Math.log10(r)),
      d = [1, 2, 5, 10].map((m) => m * p).find((q) => q >= r - 1e-9),
      out = [];
    for (let v = Math.floor(lo / d + 1e-9) * d; v < hi + d - 1e-9; v += d) out.push(+v.toFixed(6));
    return out;
  }
  const lowOf = (l) => P.arrMinL(l),
    highOf = (l) => P.arrMaxL(l);

  /* ── The charts ─────────────────────────────────────────────────────────────────────────────── */
  let serial = 0;
  /* The stretches in which one of the sources has no value. A stretch shorter than half a cell is only the
     difference between two grids, so it gets no mark. */
  function holes(sers, a, b, cell) {
    const cuts = new Set([a, b]);
    const has = sers.map((q) => {
      const runs = [];
      for (const c of q.pts) {
        if (!fin(c.v)) continue;
        const last = runs[runs.length - 1];
        if (last && c.t - last[1] < cell / 2) last[1] = c.t + cell;
        else runs.push([c.t, c.t + cell]);
      }
      for (const [u, v] of runs) for (const x of [u, v]) if (x > a && x < b) cuts.add(x);
      return runs;
    });
    const at = [...cuts].sort((x, y) => x - y),
      out = [];
    for (let i = 0; i + 1 < at.length; i++) {
      const m = (at[i] + at[i + 1]) / 2;
      if (at[i + 1] - at[i] < cell / 2) continue;
      const who = sers.filter((_, j) => !has[j].some(([u, v]) => m >= u && m < v)).map((q) => q.name);
      if (!who.length) continue;
      const last = out[out.length - 1];
      if (last && last.b === at[i] && last.who.join() === who.join()) last.b = at[i + 1];
      else out.push({ a: at[i], b: at[i + 1], who });
    }
    return out;
  }
  /* A chart over the night: series of { t, v }, one value for each cell. A null is a break and a hatched stretch. */
  function over(w, h, sers, o) {
    const L = 40,
      { a, b, cell, marks } = o,
      lo = marks[0],
      hi = marks[marks.length - 1];
    const X = (t) => L + ((t - a) / (b - a)) * (w - L - 8),
      T = o.unit ? 26 : 10,
      Y = (v) => T + ((hi - v) / (hi - lo)) * (h - 28 - T);
    let g = o.unit ? tx(2, 12, o.unit, 'start') : '';
    g += marks.map((m) => `<path class="grid" d="M${L} ${Y(m).toFixed(1)}H${w - 8}"/>` + tx(L - 6, Y(m) + 4, (o.sign && m > 0 ? '+' : '') + minus(m), 'end')).join('');
    g += hourTicks(a, b, phone() ? w : w * 0.9)
      .map((t) => tx(Math.min(w - 20, X(t)), h - 8, tickText(a, b, t)))
      .join('');
    const gone = sers.length ? holes(sers, a, b, cell) : [];
    if (gone.length) {
      const id = 'ix' + serial++;
      g += `<defs>${P.hatchDef(id)}</defs>` + gone.map((q) => P.hatchRect(id, X(q.a), X(q.b), T, h - 28, 'no value: ' + esc(q.who.join(', ')))).join('');
    }
    for (const q of sers) {
      let d = '',
        prev = null;
      q.pts.forEach((c, i) => {
        if (!fin(c.v)) {
          prev = null;
          return;
        }
        const join = prev != null && c.t - prev < cell * 1.5;
        d += (join ? 'L' : 'M') + X(c.t + cell / 2).toFixed(1) + ' ' + Y(c.v).toFixed(1);
        // a value with no neighbour has no line, so it gets a short stroke
        const next = q.pts[i + 1];
        if (!join && !(next && fin(next.v) && next.t - c.t < cell * 1.5)) d += 'h2';
        prev = c.t;
      });
      g += `<path class="ln" style="stroke:${q.col}${q.dash ? ';stroke-dasharray:' + q.dash : ''}" d="${d}"/>`;
    }
    return svg(w, h, g + (o.more ? o.more(X, Y) : ''), o.label);
  }
  function bars(items, w, h, o = {}) {
    const vals = items.map((x) => x.v).filter(fin);
    if (!vals.length) return none(o.none || 'no value');
    const ys = stops(0, Math.max(highOf(vals), o.min || 0) || 1), // absence-ok: the axis of the bars starts at 0, no value is drawn from it
      m = ys[ys.length - 1],
      step = (w - 50) / items.length,
      Y = (v) => h - 24 - (v / m) * (h - 46),
      skip = Math.ceil(items.length / (w / 46));
    let g = `<path class="axis" d="M40 ${h - 24}H${w}"/>` + ys.map((v) => (v ? `<path class="grid" d="M40 ${Y(v).toFixed(1)}H${w}"/>` : '') + tx(34, Y(v) + 4, v, 'end')).join('');
    items.forEach((x, i) => {
      const cx = 44 + i * step + step / 2,
        bw = Math.min(step - 3, 90);
      if (!fin(x.v)) g += tx(cx, h / 2, '—');
      else {
        g += `<rect class="bar" x="${(cx - bw / 2).toFixed(1)}" y="${Y(x.v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(h - 24 - Y(x.v)).toFixed(1)}"${x.faint ? ' style="opacity:.5"' : ''}/>`;
        if (skip === 1) g += tx(cx, Y(x.v) - 5, nf(x.v), 'middle', 'v');
      }
      if (i % skip === 0) g += tx(cx, h - 8, esc(x.k));
    });
    return svg(w, h, g, o.label);
  }
  /* One row for each source, all on one scale. The dashed line is the middle value. */
  function dots(items, w, o) {
    const vals = items.map((x) => x.v).filter(fin);
    if (!vals.length) return none(o.none || 'no value');
    const lo = lowOf(vals),
      hi = highOf(vals),
      pad = Math.max((hi - lo) * 0.15, hi * 0.02, 0.5),
      xs = stops(lo - pad, hi + pad),
      a = xs[0],
      b = xs[xs.length - 1],
      L = 120,
      E = w - 92,
      rh = 36,
      h = items.length * rh + 30;
    const X = (v) => L + ((v - a) / (b - a)) * (E - L);
    let g = xs.map((v) => `<path class="grid" d="M${X(v).toFixed(1)} 4V${h - 26}"/>` + tx(X(v), h - 10, minus(v))).join('');
    items.forEach((x, i) => {
      const y = i * rh + 22;
      g +=
        `<path class="grid" d="M${L} ${y}H${E}"/>` +
        tx(L - 10, y + 4, esc(x.k), 'end') +
        (fin(x.v) ? `<circle r="6" style="fill:${x.col || 'var(--teal)'}" cx="${X(x.v).toFixed(1)}" cy="${y}"/>` : '');
      g += tx(w - 4, y + 4, fin(x.v) ? nf(x.v, 1) + ' ' + o.unit : '—', 'end', 'v');
    });
    if (fin(o.mid)) g += `<path class="mid" d="M${X(o.mid).toFixed(1)} 4V${h - 26}"/>`;
    return svg(w, h, g, o.label);
  }
  const hbars = (items) =>
    items
      .map(
        ([name, v, ev, why]) =>
          `<div class="row hbar"><span>${esc(name)} ${ev ? mark(ev) : ''}</span>${fin(v) ? `<i><u style="width:${Math.max(0, Math.min(100, v)).toFixed(1)}%"></u></i><b>${nf(+v.toFixed(1))} %</b>` : `<b>— ${esc(why || 'no value')}</b>`}</div>`
      )
      .join('');
  const share = (n, of) => (fin(n) && of > 0 ? (100 * n) / of : null);

  /* ── The number cards ───────────────────────────────────────────────────────────────────────── */
  const card = (icon, name, ev, v, unit, sub) => P.tile(icon, name, ev, v == null || v === '' ? '—' : v, unit || null, sub);
  const val = (v, d) => (fin(v) ? nf(v, d) : '—');

  /* ── What the pages read ────────────────────────────────────────────────────────────────────── */
  let RECS = [],
    F = null,
    N = null; // the night: its axis, its events and its lanes

  /* A file that does not say when it ends has no length to share. The fusion counts it as 0, so a total of 0
     beside such a file is not known. With each end known, a 0 is a 0. */
  const noDate = () => F.nodes.filter((q) => q.dateUnknown).map((q) => q.node),
    datedApps = () => new Set(F.nodes.filter((q) => !q.dateUnknown).map((q) => q.node)).size;
  const noEnd = () => ((F.window && F.window.nodesEndUnknown) || []).map((q) => q.node),
    sharedMin = () => (F.window && !(F.window.overlapMin === 0 && noEnd().length) ? F.window.overlapMin : null),
    noEndWhy = () => (noEnd().length === 1 ? noEnd()[0] + ' does not say when it ends' : noEnd().length + ' files do not say when they end'),
    noDateWhy = () => (noDate().length === 1 ? noDate()[0] + ' has no date' : noDate().length + ' files have no date'),
    // Why there is no shared time. Empty when the files give no reason.
    noShareWhy = () => (datedApps() < 2 ? (noDate().length ? noDateWhy() : 'the files come from one app') : noEnd().length ? noEndWhy() : '');

  /* Why the page has no confirmed events to show. "They share no time" is a measurement, so a file that does not
     say when it ends cannot give it. `card` is the reason on a card, `row` is the sentence of the summary. */
  const OXI = (r) => r.node === 'OxyDex' || (r.events || []).some((e) => DIP.includes(e.impulse)),
    HEART = (r) => r.node === 'ECGDex' || r.node === 'PpgDex',
    endOf = (r) => (fin(r.endMs) ? r.endMs : r.events && r.events.length ? r.events[r.events.length - 1].tMs : null);
  const NO_PAIR = 'no oximeter and heart pair';
  function noPair() {
    const labels = (test) => RECS.filter(test).map((r) => r.label || r.node),
      ox = labels(OXI),
      ht = labels(HEART),
      met = (F.pairs || []).filter((p) => p.overlap && ((ox.includes(p.a) && ht.includes(p.b)) || (ox.includes(p.b) && ht.includes(p.a))));
    // A pair that does share time answers first. A third file with no end does not hide it.
    if (met.length && !eventTimes(DIP).length) return { card: 'the oximeter file holds no oxygen dip', row: 'The oximeter file holds no oxygen dip, so no event can have a second witness.' };
    if (met.some((p) => p.overlap.overlapMin == null))
      return { card: 'the length of the shared time is not known', row: 'The oximeter and the heart recording share time, but the length of that time is not known.' };
    const open = new Set(),
      undated = new Set();
    for (const o of RECS.filter(OXI))
      for (const h of RECS.filter(HEART)) {
        const eo = endOf(o),
          eh = endOf(h),
          bare = [o, h].filter((r) => !fin(r.t0Ms));
        for (const r of bare) undated.add(r.node);
        if (bare.length || (fin(eo) && fin(eh))) continue;
        // One file that starts after the known end of the other shares no time with it, and that is known.
        if ((fin(eo) && h.t0Ms >= eo) || (fin(eh) && o.t0Ms >= eh)) continue;
        if (!fin(eo)) open.add(o.node);
        if (!fin(eh)) open.add(h.node);
      }
    const say = (set, one, more) => (set.size ? [[...set].join(' and ') + (set.size === 1 ? one : more)] : []),
      why = [...say(undated, ' has no date', ' have no date'), ...say(open, ' does not say when it ends', ' do not say when they end')].join(', and ');
    if (why) return { card: 'not known, ' + why, row: 'It is not known if an oximeter and a heart recording share time: ' + why + '.' };
    return { card: NO_PAIR, row: 'No oximeter and heart recording share time, so no event has a second witness.' };
  }
  /* The confirmed events, or null when no pair was measured. The fusion says `no-overlap` also for a pair of unknown
     length, and its zeros are then no counts. */
  const apnea = () => (F.apnea && !(['no-overlap', 'overlap-length-unknown'].includes(F.apnea.confirmedAHIReason) && noPair().card !== NO_PAIR) ? F.apnea : null);

  const cellsOf = (list, key, a, b) =>
    (list || [])
      .filter((c) => fin(c.tMs) && c.tMs < b && c.tMs >= a - HOUR)
      .map((c) => ({ t: c.tMs, v: fin(c[key]) ? c[key] : null }))
      .sort((x, y) => x.t - y.t);
  function spanOf(sers, cell) {
    const ts = sers.flatMap((q) => q.pts.map((c) => c.t));
    return ts.length ? [lowOf(ts), highOf(ts) + cell] : null;
  }
  const rangeMarks = (sers, least) => {
    const vals = sers.flatMap((q) => q.pts.map((c) => c.v)).filter(fin);
    if (!vals.length) return null;
    let lo = lowOf(vals),
      hi = highOf(vals);
    if (hi - lo < least) {
      const m = (hi + lo) / 2;
      lo = m - least / 2;
      hi = m + least / 2;
    }
    return stops(lo, hi);
  };
  const sourcesOf = (block, key) => {
    const at = {};
    return ((block && block.series) || [])
      .filter((q) => q.cells && q.cells.length)
      .map((q) => {
        at[q.node] = (at[q.node] || 0) + 1; // absence-ok: a count of the files of each app
        return {
          node: q.node,
          name: nameOf(q.node) + (at[q.node] > 1 ? ' ' + at[q.node] : ''),
          col: colorOf(q.node),
          dash: DASH[q.node],
          n: q.n,
          of: q.of,
          pts: cellsOf(q.cells, key, -Infinity, Infinity)
        };
      });
  };
  const DIP = ['desat_event', 'spo2_desaturation'],
    SURGE = ['autonomic_surge', 'autonomic_arousal'];
  function eventTimes(kinds, from) {
    const out = [];
    for (const r of RECS) if (!from || from.includes(r.node)) for (const e of r.events || []) if (kinds.includes(e.impulse) && fin(e.tMs)) out.push(e.tMs);
    return [...new Set(out)].sort((a, b) => a - b);
  }
  const POS = { supine: 'back', left: 'side', right: 'side', lateral: 'side', prone: 'front', upright: 'upright' };
  const posOf = (f) => POS[f.meta && f.meta.position] || 'not known';

  /* The shared time of the files. When they share more than a day and a half, the time line shows one night:
     the noon-to-noon day with the most confirmed events, or the last one. */
  function readNight() {
    const w = F && F.window;
    if (!w || !fin(w.startMs) || !fin(w.endMs) || !(w.endMs > w.startMs)) return null;
    const all = ((F.apnea && F.apnea.findings) || []).filter((f) => f.type === 'confirmed_apnea_event' && fin(f.tMs)).sort((x, y) => x.tMs - y.tMs);
    let a = w.startMs,
      b = w.endMs,
      cut = false;
    if (b - a > 36 * HOUR) {
      cut = true;
      const noon = (t) => Math.floor((t - DAY / 2) / DAY) * DAY + DAY / 2,
        count = new Map();
      for (const f of all) count.set(noon(f.tMs), (count.get(noon(f.tMs)) || 0) + 1); // absence-ok: a count of the entries of each night
      let best = noon(b - 1),
        n = 0;
      for (const [d, c] of count)
        if (c >= n) {
          best = d;
          n = c;
        }
      a = Math.max(a, best);
      b = Math.min(b, best + DAY);
      // No file reaches past its own end, so the axis stops with the last file of that night.
      const on = RECS.filter((r) => fin(r.t0Ms) && fin(r.endMs) && r.t0Ms < b && r.endMs > a);
      if (on.length) {
        a = Math.max(a, Math.min(...on.map((r) => r.t0Ms)));
        b = Math.min(b, Math.max(...on.map((r) => r.endMs)));
      }
    }
    return { a, b, cut, all, ev: all.filter((f) => f.tMs >= a && f.tMs < b) };
  }

  /* ── Whole Night ────────────────────────────────────────────────────────────────────────────── */
  const hrv = () => ((F && F.hrv && F.hrv.blocks) || [])[0] || null;
  function apneaCard() {
    const a = apnea();
    if (!a) {
      const why = noPair().card;
      return card('bars', 'Confirmed breathing events', '', '—', '', why === NO_PAIR ? 'needs an oximeter and a heart recording that share time' : esc(why));
    }
    const t = R.ahiText(a);
    const left = a.desatsLeftOut ? '<br>' + esc(R.leftOutText(a.desatsLeftOut)) : '';
    return card(
      'bars',
      'Confirmed breathing events',
      'confirmed_apnea',
      t.why ? '—' : nf(t.value, 1),
      '/h',
      (t.why ? esc(t.why) : few(a.findings.length, 'event', 'events') + ' in ' + a.overlapHours + ' h, not a clinical AHI') + left
    );
  }
  function dipCard() {
    const a = apnea(),
      m = a && a.matched ? a.matched.desat : null,
      t = a && a.total ? a.total.desat : null;
    return card(
      'check',
      'Oxygen dips with a heart answer',
      fin(m) && t ? 'measured' : '',
      fin(m) && t ? Math.round((100 * m) / t) : '—',
      '%',
      !a ? esc(noPair().card) : !fin(m) || !fin(t) ? 'the counts are absent' : m + ' of ' + few(t, 'dip', 'dips')
    );
  }
  const rate = (g) => (g && fin(g.perHour) ? String(g.perHour) : '—');
  const posGroups = () => F.positional && (F.positional.byBodyPosition || null);
  /* The old files exchanged two axes: back and front are right, and side and upright are not known. */
  const OLD_AXIS = 'the file has the old axis rule, which can exchange side and upright',
    oldAxis = () => !!F.positional && F.positional.positionalReasonCode === 'old-axis-rule';
  const posWhy = () => {
    const p = F.positional;
    if (!p) return apnea() || noPair().card === NO_PAIR ? 'no confirmed events to place' : noPair().card;
    /* First, because a file with the old axis rule never names its mount: both came with one change of ECGDex. */
    if (oldAxis()) return OLD_AXIS;
    if (p.bySensorDirection && !p.byBodyPosition) return 'the sensor is not on the chest, so it gives no body position';
    return p.available ? 'no time in a named position' : p.note || 'no body position in these files';
  };
  /* The time that SDNN and rMSSD cover. The report can show the middle of the 5-minute windows for the same night. */
  const HRV_WINDOW = { wholeRecord: 'whole record', measurementMedian: 'middle of the spot readings' },
    hrvWindow = (kind) => {
      const h = hrv() || {},
        from = ((h[kind] || {}).values || []).map((v) => v.node),
        old = RECS.some((r) => from.includes(r.node) && ((r.summary || {}).hrvWindowNotStated || []).includes(kind));
      return (!old && HRV_WINDOW[h.hrvWindow]) || 'window not stated';
    };
  function hrvCard(kind, name) {
    const h = hrv(),
      k = h && h[kind],
      n = k && k.values ? k.values.length : 0;
    if (!k || !fin(k.median)) return card(kind === 'rmssd' ? 'pulse' : 'wave', name, '', '—', '', 'no source gives this value for the night');
    return card(
      kind === 'rmssd' ? 'pulse' : 'wave',
      n > 1 ? `${name}, middle of ${n} sources` : name,
      n > 1 ? 'emerging' : 'validated',
      nf(k.median, 1),
      'ms',
      (n > 1 ? 'heart rhythm' : 'one source: ' + esc(nameOf(k.values[0].node))) + ', ' + hrvWindow(kind)
    );
  }
  function drawNight() {
    const h = F.heartRate,
      s = F.respiration,
      g = posGroups(),
      pb = ((F.periodicBreathing && F.periodicBreathing.blocks) || [])[0],
      ag = F.autoGly,
      hr = h && h.sources && h.sources[0];
    html(
      'ixCards-night',
      [
        apneaCard(),
        hr ? card('heart', 'Heart rate', 'hr:' + hr.node, nf(hr.bpm, 1), 'bpm', 'from: ' + esc(nameOf(hr.node))) : card('heart', 'Heart rate', '', '—', '', 'no file has a heart rate over the night'),
        s && fin(s.consensusBrpm)
          ? card('wave', 'Breathing rate', weakest((s.sources || []).map((q) => 'resp:' + q.node)) || 'emerging', nf(s.consensusBrpm), 'br/min', s.n > 1 ? `middle of ${s.n} sources` : 'one source')
          : card('wave', 'Breathing rate', '', '—', '', 'no source states a breathing rate'),
        hrvCard('rmssd', 'rMSSD'),
        fin(sharedMin()) && F.nodes.length > 1
          ? card('clock', 'Shared time, two sources or more', 'measured', Math.round(sharedMin()), 'min', 'the time that at least two files share')
          : card('clock', 'Shared time, two sources or more', '', '—', '', F.nodes.length > 1 ? esc(noShareWhy() || 'not known') : 'one file cannot share time'),
        dipCard(),
        g && (g.supine || g.other) && (rate(g.supine) !== '—' || rate(g.other) !== '—')
          ? card(
              'bed',
              'On the back / other',
              'positional_apnea',
              rate(g.supine) + ' / ' + rate(g.other),
              '/h',
              oldAxis() ? OLD_AXIS : F.positional.positional == null ? 'the events do not decide it' : 'see Breathing Events'
            )
          : card('bed', 'On the back / other', '', '—', '', esc(posWhy())),
        pb
          ? card(
              'wave',
              'Periodic breathing',
              'periodic_breathing',
              pb.nObservers,
              pb.nObservers === 1 ? 'signal' : 'signals',
              (pb.nObservers === 1 ? 'only ' : 'from ') + esc((pb.observerNodes || []).map(nameOf).join(' and '))
            )
          : card('wave', 'Periodic breathing', '', '—', '', 'no signal reports it'),
        ag && fin(ag.r)
          ? card('link', 'Heart rhythm and glucose', 'auto_glycemic', signed(ag.r, 2), 'r', `correlation over ${ag.nNights} nights, from −1 to +1`)
          : card('link', 'Heart rhythm and glucose', '', '—', '', ag ? agWhy(ag) : 'needs an ECG and a glucose recording'),
        hrvCard('sdnn', 'SDNN')
      ].join('')
    );
    const amber = $('hero') && $('hero').querySelector('.hero-amber .hero-h1');
    html(
      'ixHero',
      amber
        ? `<div class="card ix-warn"><p class="ix-note"><b>${F.nodes && F.nodes.length === 1 ? 'One file alone has no second source.' : 'No two sources have a known shared time, so no event has a second witness.'}</b> The full note is on <a href="#s-time">Time &amp; Clocks</a>.</p></div>`
        : ''
    );
    drawLanes();
    drawPerHour();
    const h0 = h && h.sources && h.sources.length ? h.sources : [];
    html(
      'hr0',
      dots(
        h0.map((q) => ({ k: nameOf(q.node), v: q.bpm, col: colorOf(q.node) })),
        width(2),
        { unit: 'bpm', none: 'no file has a heart rate over the night', label: 'Mean heart rate of each source' }
      )
    );
    const stats = [...new Set(h0.map((q) => q.stat))];
    text(
      'hr0Note',
      stats.length > 1
        ? 'Not all sources take the mean in the same way: ' + h0.map((q) => nameOf(q.node) + ', ' + (R.HR_STAT[q.stat] || q.stat || 'not stated')).join('; ') + '.'
        : h0.length
          ? 'One dot for each source, on one scale.'
          : ''
    );
    drawHrv('rmssd', 'rm', 'rMSSD');
    drawHrv('sdnn', 'sd', 'SDNN');
    drawSummary();
  }
  /* The words of PpgDex (`RMSSD_PULSE_NOTE` in ppgdex-profile.js). A test holds the two together. */
  const PULSE_NOTE = 'A pulse sensor can read rMSSD too high, most of all when the true value is low. For a reliable value, use a chest strap.';
  function drawHrv(kind, id, name) {
    const h = hrv(),
      k = h && h[kind],
      list = (k && k.values) || [],
      many = list.length > 1,
      head = $(id + 'Card') && $(id + 'Card').querySelector('[data-ev]');
    if (head) html(head, list.length ? mark(many ? 'emerging' : 'validated') : '');
    html(
      id,
      dots(
        list.map((q, i) => ({
          k: nameOf(q.node) + (list.filter((z) => z.node === q.node).length > 1 ? ' ' + (list.slice(0, i).filter((z) => z.node === q.node).length + 1) : ''),
          v: q.v,
          col: colorOf(q.node)
        })),
        width(2),
        { unit: 'ms', mid: many ? k.median : null, none: 'no source gives this value for the night', label: name + ' of each source' }
      )
    );
    text(
      id + 'Note',
      (!list.length ? '' : many ? `The dashed line is the middle value, ${nf(k.median, 1)} ms. The value of one source on its own is validated.` : 'Only one source has this value.') +
        (list.length ? ` Window: ${hrvWindow(kind)}.` : '') +
        (kind === 'rmssd' && list.some((q) => q.node === 'PpgDex' && fin(q.v)) ? ' ' + PULSE_NOTE : '')
    );
  }
  function drawPerHour() {
    text('perhNote', '');
    if (!apnea() || !N.ev.length) return html('perh', none(apnea() ? R.ahiText(F.apnea).why || 'no confirmed event' : noPair().card));
    const out = [];
    for (let t = Math.floor(N.a / HOUR) * HOUR; t < N.b; t += HOUR) out.push({ k: clock(t), v: N.ev.filter((e) => e.tMs >= t && e.tMs < t + HOUR).length, faint: t < N.a || t + HOUR > N.b });
    html('perh', bars(out, width(2), 210, { label: 'Confirmed events in each hour' }));
    text('perhNote', out.some((q) => q.faint) ? 'Fainter: an hour that the shared time does not fill.' : '');
  }

  /* ── The time line of one night ─────────────────────────────────────────────────────────────── */
  let TL = null,
    lanes = {},
    openKey = '';
  const LANES = [
    { id: 'c', name: 'Confirmed events', unit: '', ev: 'confirmed_apnea', to: 's-events', h: 40 },
    { id: 'o', name: 'Oxygen dips', unit: '', ev: 'measured', to: 's-events', h: 34, col: 'purple' },
    { id: 'u', name: 'Heart surges', unit: '', ev: 'measured', to: 's-events', h: 34, col: 'blue' },
    { id: 'h', name: 'Heart rate', unit: 'bpm', ev: 'measured', to: 's-agree', h: 76, col: 'blue' },
    { id: 'r', name: 'Breathing rate', unit: 'br/min', ev: 'emerging', to: 's-agree', h: 64, col: 'teal' },
    { id: 's', name: 'Sleep', unit: '', ev: 'experimental', to: 's-agree', h: 36 },
    { id: 'p', name: 'Position', unit: '', ev: 'experimental', to: 's-agree', h: 36 }
  ];
  const secOf = (t) => (t - N.a) / 1000;
  function stepLane(ser, cell) {
    const tot = secOf(N.b);
    const blocks = ser.pts.map((c) => ({ a: Math.max(0, secOf(c.t)), b: Math.min(tot, secOf(c.t + cell)), y: c.v })).filter((x) => x.b > x.a);
    const at = (s) => blocks.find((x) => s >= x.a && s < x.b);
    return {
      kind: 'step',
      blocks,
      absent: blocks.filter((x) => x.y == null).map((x) => ({ a: x.a, b: x.b, reason: 'none' })),
      value: (s) => {
        const x = at(s);
        return x && fin(x.y) ? x.y.toFixed(1) : null;
      }
    };
  }
  function tickLane(times, len, yes) {
    const list = times.filter((t) => t >= N.a && t < N.b).map(secOf);
    return { kind: 'tick', events: list.map((sec) => ({ sec })), absent: [], none: 'none', value: (s) => (list.some((e) => s >= e && s < e + len) ? yes : 'none') };
  }
  function wordLane(pts, stepMs, words) {
    const blocks = [],
      absent = [],
      tot = secOf(N.b);
    for (const p of pts) {
      const a = Math.max(0, secOf(p.tMs)),
        b = Math.min(tot, secOf(p.tMs + stepMs)),
        w = words[p.cls],
        last = blocks[blocks.length - 1];
      if (b <= a) continue;
      if (!w) {
        const gap = absent[absent.length - 1],
          why = p.reason === 'old-axis-rule' ? 'oldAxis' : 'none';
        if (gap && gap.reason === why && a - gap.b <= 1) gap.b = b;
        else absent.push({ a, b, reason: why });
        continue;
      }
      if (last && last.s === w && a - last.b <= 1) last.b = b;
      else blocks.push({ a, b, s: w });
    }
    return {
      kind: 'text',
      blocks,
      absent,
      none: 'no value',
      value: (s) => {
        const x = blocks.find((q) => s >= q.a && s < q.b);
        return x ? x.s : null;
      }
    };
  }
  const SLEEP = { wake: 'awake', rem: 'REM', nrem: 'non‑REM', light: 'light', deep: 'deep', sleep: 'asleep' };
  const stepOf = (pts) => {
    const d = pts
      .slice(1)
      .map((p, i) => p.tMs - pts[i].tMs)
      .filter((x) => x > 0)
      .sort((x, y) => x - y);
    return d.length ? d[d.length >> 1] : 30000;
  };
  /* One source for the position lane and for the strip: the first that knows each position, before an old file. */
  function posSource() {
    const has = ((F.posture && F.posture.sources) || []).filter((q) => q.cells && q.cells.some((c) => POS[c.cls]));
    return has.find((q) => !R.clsOldAxis(q)) || has[0];
  }
  function buildLanes() {
    const out = {},
      name = {},
      ev = {},
      cut = (l) => l.filter((q) => q.pts.some((c) => fin(c.v) && c.t < N.b && c.t > N.a - HOUR));
    if (apnea())
      out.c = tickLane(
        N.ev.map((f) => f.tMs),
        60,
        'an event'
      );
    const dips = eventTimes(DIP),
      surges = eventTimes(SURGE);
    if (dips.length) out.o = tickLane(dips, 30, 'a dip');
    if (surges.length) out.u = tickLane(surges, 30, 'a surge');
    const hr = cut(sourcesOf(F.heartRate, 'bpm'))[0],
      rs = cut(sourcesOf(F.respiration && F.respiration.night, 'brpm'))[0];
    if (hr) {
      out.h = stepLane(hr, F.heartRate.cellSec * 1000);
      name.h = 'Heart rate, ' + hr.name;
      ev.h = 'hr:' + hr.node;
    }
    if (rs) {
      out.r = stepLane(rs, F.respiration.night.cellSec * 1000);
      name.r = 'Breathing rate, ' + rs.name;
      ev.r = 'resp:' + rs.node;
    }
    const staged = RECS.filter((r) => r.series && r.series.stage && r.series.stage.pts && r.series.stage.pts.some((p) => p.tMs >= N.a && p.tMs < N.b)),
      net = staged.find((r) => r.node === 'EEGDex') || staged[0];
    if (net) {
      const pts = net.series.stage.pts.filter((p) => p.tMs < N.b && p.tMs > N.a - HOUR);
      out.s = wordLane(pts, stepOf(pts), SLEEP);
      name.s = 'Sleep, from the ' + (net.node === 'ECGDex' ? 'ECG' : nameOf(net.node));
      ev.s = net.node === 'EEGDex' ? 'cls:eeg-network' : net.node === 'ECGDex' ? 'cls:ecg-network' : net.node === 'OxyDex' ? 'cls:ring' : 'experimental';
    }
    const po = posSource();
    if (po) {
      out.p = wordLane(po.cells, stepOf(po.cells), POS);
      ev.p = 'cls:' + po.id;
    }
    return { out, defs: LANES.filter((d) => out[d.id]).map((d) => ({ ...d, name: name[d.id] || d.name, ev: ev[d.id] || d.ev })) };
  }
  function drawLanes() {
    const built = buildLanes(),
      box = $('tl');
    lanes = built.out;
    if (!built.defs.length) {
      TL = null;
      openKey = '';
      html(box, none('These files hold no event and no series over the night.'));
      text('tlNote', '');
      return near(null);
    }
    const words = [built.out.s && 'Sleep', built.out.p && (built.out.s ? 'position' : 'Position')].filter(Boolean);
    box.classList.toggle('ix-whole', !Object.values(built.out).some((l) => l.absent && l.absent.length));
    const key = JSON.stringify([N.a, N.b, built.defs.map((d) => [d.id, d.name]), N.ev.length, serialOf(built)]);
    if (!TL || key !== openKey || !box.firstChild) {
      openKey = key;
      box.replaceChildren();
      TL = global.DexTimeline.create({
        el: 'tl',
        id: 'in',
        lanes: built.defs,
        lane: (d) => lanes[d.id],
        words: { none: 'this source has no value here', oldAxis: 'position not known: ' + OLD_AXIS },
        absentText: 'no value',
        how: 'Left: the value at the blue line. Drag to move the line.',
        key: words.length ? `<span>${words.join(' and ')}: a line marks each change</span>` : '',
        spans: [
          [null, 'Night'],
          [3600, '1 h'],
          [600, '10 min']
        ],
        events: () => N.ev.map((e) => secOf(e.tMs)),
        onTime: (s) => near(s)
      });
      const s0 = N.ev.length ? secOf(N.ev[Math.floor(N.ev.length * 0.4)].tMs) + 12 : secOf(N.b) / 2;
      TL.open({ key, total: Math.floor(secOf(N.b)), t0Ms: N.a, sec: s0 });
      near(s0);
    } else near(nearSec);
    text('tlNote', N.cut ? 'These files share more than one day. The time line shows ' + day(N.a) + ' from ' + clock(N.a) + ', the day with the most confirmed events.' : '');
  }
  const serialOf = (b) => Object.values(b.out).map((l) => (l.blocks || l.events || []).length);
  let nearSec = null;
  const has = (nodes) => RECS.some((r) => nodes.includes(r.node));
  function near(sec) {
    nearSec = sec;
    const one = N && N.ev.length && fin(sec) ? N.ev.reduce((x, y) => (Math.abs(secOf(y.tMs) - sec) < Math.abs(secOf(x.tMs) - sec) ? y : x)) : null,
      m = (one && one.meta) || {};
    text('eT', one ? clock(one.tMs, 1) : '— no confirmed event');
    text('eL', one && fin(one.durSec) ? one.durSec + '\u00a0s' : '—');
    text('eD', fin(m.desatDepth) ? m.desatDepth + '\u00a0%' : '—');
    text('eA', fin(m.latencySec) ? minus(m.latencySec) + '\u00a0s' : '—');
    text('eP', one ? posOf(one) : '—');
    text('eC', one && fin(one.conf) ? one.conf.toFixed(2) : '—');
    if (!fin(sec)) {
      text('nearNote', '');
      return html('near', none('no event in the shared time'));
    }
    const w = phone() ? 430 : onPaper() ? 700 : 980,
      h = 210,
      L = 104,
      t = N.a + sec * 1000,
      span = 1200000,
      a = Math.max(N.a, Math.min(N.b - span, t - span / 2)),
      X = (x) => L + ((x - a) / span) * (w - L - 10),
      mw = F.matchWindow || {},
      rows = [
        ['Oxygen dips', eventTimes(DIP), 'var(--purple)', has(['OxyDex']) ? 'no oxygen dip in this file' : 'no oximeter file'],
        ['Heart surges', eventTimes(SURGE), 'var(--blue)', has(['ECGDex', 'PpgDex']) ? 'no heart surge in these files' : 'no heart file'],
        ['Confirmed', N.all.map((q) => q.tMs), 'var(--teal)', apnea() ? 'no confirmed event' : noPair().card]
      ];
    let g = '';
    if (fin(mw.leadMaxSec) && fin(mw.trailMaxSec))
      for (const q of N.all) {
        const l = Math.max(L, X(q.tMs - mw.leadMaxSec * 1000)),
          r = Math.min(w - 10, X(q.tMs + mw.trailMaxSec * 1000));
        if (r > l) g += `<rect class="band" x="${l.toFixed(1)}" width="${(r - l).toFixed(1)}" y="8" height="${h - 44}"/>`;
      }
    // An empty lane says why it is empty. Without that it looks like a night with no event.
    rows.forEach(([n, list, col, why], j) => {
      const y = 14 + j * 54;
      g += tx(L - 10, y + 24, n, 'end') + `<path class="grid" d="M${L} ${y + 46}H${w - 10}"/>` + (list.length ? '' : tx(L + 8, y + 24, why, 'start'));
      for (const s of list) if (s >= a && s <= a + span) g += `<rect x="${(X(s) - 2).toFixed(1)}" y="${y}" width="4" height="40" style="fill:${col}"/>`;
    });
    for (let s = Math.ceil(a / 300000) * 300000; s <= a + span; s += 300000) g += tx(Math.min(w - 18, X(s)), h - 10, clock(s));
    html('near', svg(w, h, g + `<path class="now" d="M${X(t).toFixed(1)} 4V${h - 32}"/>`, 'Events of each source around the chosen time'));
    text('nearNote', g.includes('class="band"') ? `Shaded: the time in which a heart surge can answer an oxygen dip, ${mw.leadMaxSec} s before to ${mw.trailMaxSec} s after.` : '');
  }

  /* Why heart rhythm and glucose have no correlation. */
  const agWhy = (ag) =>
    !ag.nNights ? 'no night has both values' : ag.nNights < 3 ? few(ag.nNights, 'night has', 'nights have') + ' both values, and a correlation needs 3' : 'the values do not change between the nights';

  /* ── The summary in words ───────────────────────────────────────────────────────────────────── */
  function drawSummary() {
    const w = F.window,
      a = apnea(),
      g = posGroups(),
      h = hrv(),
      pair = hrPairs()[0],
      ag = F.autoGly,
      rows = [];
    rows.push([
      'Recording',
      `${few(F.nodes.length, 'recording', 'recordings')}. ` +
        (F.nodes.length < 2
          ? 'The app needs two or more. '
          : fin(sharedMin())
            ? `Two or more of them share ${few(sharedMin(), 'minute', 'minutes')} ${mark('measured')}. `
            : `The length of the time that they share is not known${noShareWhy() ? ': ' + esc(noShareWhy()) : ''}. `) +
        (fin(w.intersectionMin) ? `All of them together share ${few(w.intersectionMin, 'minute', 'minutes')} ${mark('measured')}.` : ''),
      'Measured'
    ]);
    if (!a) rows.push(['Breathing', esc(noPair().row), 'Not enough data']);
    else {
      const t = R.ahiText(a),
        c = a.nullModel && a.nullModel.expectedConfirmed;
      rows.push([
        'Breathing',
        t.why
          ? `No rate of confirmed events: ${esc(t.why)}.`
          : `${few(a.findings.length, 'oxygen dip has', 'oxygen dips have')} an answer of the heart: ${nf(t.value, 1)} each hour ${mark('confirmed_apnea')}.` +
            (fin(c) ? ` Chance alone gives ${few(nf(c, 1), 'event', 'events')} ${mark('emerging')} in the night.` : ''),
        t.why ? 'No answer' : 'Estimated'
      ]);
    }
    const pv = F.positional && F.positional.positional;
    rows.push([
      'Position',
      g && rate(g.supine) !== '—' && rate(g.other) !== '—'
        ? `The rate is ${rate(g.supine)} each hour on the back and ${rate(g.other)} in other positions ${mark('positional_apnea')}. ` +
          (oldAxis()
            ? 'There is no answer: ' + OLD_AXIS + '.'
            : pv == null
              ? 'The events do not decide if position matters.'
              : pv
                ? 'The events point to a position effect.'
                : 'The events show no position effect.')
        : 'No rate for two positions: ' + esc(posWhy().replace(/\.+$/, '')) + '.',
      pv == null ? 'No answer' : 'Estimated'
    ]);
    const parts = [];
    if (pair) parts.push(`Over the ${sharedWindows(pair)}, the mean heart rates of ${esc(pair.an)} and ${esc(pair.bn)} differ by ${nf(Math.abs(pair.biasBpm), 1)} bpm ${mark('measured')}.`);
    if (h && h.rmssd && h.rmssd.values && h.rmssd.values.length > 1 && fin(h.rmssd.divergencePct))
      parts.push(`The highest and the lowest rMSSD differ by ${nf(h.rmssd.divergencePct)} % ${mark('emerging')} of the middle value.`);
    rows.push([
      'Agreement',
      parts.length ? parts.join(' ') + ' Sources that agree can still be wrong together.' : 'No two sources give the same value over the same time.',
      parts.length ? 'Measured' : 'Not enough data'
    ]);
    if (ag)
      rows.push([
        'Heart rhythm and glucose',
        fin(ag.r) ? `Over ${ag.nNights} nights the correlation is ${signed(ag.r, 2)}. A relation is not a cause ${mark('auto_glycemic')}.` : `This cannot show a relation: ${agWhy(ag)}.`,
        fin(ag.r) ? 'Rule of thumb' : 'Not enough data'
      ]);
    rows.push(['Important limitations', 'The app joins files of other apps. It gives no diagnosis and no advice on treatment.', 'Limits']);
    html('ixSum', rows.map(([k, t, tag]) => `<div class="ix-sum"><b>${k}</b><p>${t}</p><span class="ix-tag">${tag}</span></div>`).join(''));
  }

  /* ── Breathing Events ───────────────────────────────────────────────────────────────────────── */
  function drawEvents() {
    const a = apnea(),
      p = F.positional,
      g = posGroups(),
      n = (a && a.nullModel) || {},
      pb = ((F.periodicBreathing && F.periodicBreathing.blocks) || [])[0],
      out = [],
      aa = F.apnea && F.apnea.apneaAuthority;
    const posCard = (k, name) =>
      g && g[k] && fin(g[k].hours)
        ? card('bed', name, 'positional_apnea', rate(g[k]), '/h', few(g[k].events, 'event', 'events') + ' in ' + g[k].hours + ' h')
        : /* The old axis rule has the back right, so the unknown place of the sensor is what stops this rate. */
          card('bed', name, '', '—', '', esc(k === 'supine' && oldAxis() && !p.byBodyPosition ? 'the file does not name the place of the sensor' : posWhy()));
    out.push(apneaCard());
    if (aa) {
      const why = R.deviceAhiWhy(aa),
        nights = R.deviceAhiNights(aa),
        stop = R.deviceAhiStop(aa);
      out.push(
        card(
          'bars',
          'Device-scored AHI',
          'device_ahi',
          nf(aa.ahi),
          '/h',
          [
            why ||
              (nights ? aa.nights.length + ' PAP nights share time: ' + nights : aa.confirmedIndex != null ? 'confirmed ' + aa.confirmedIndex + '/h' + R.apneaGapText(aa).kpi : aa.node + ' firmware'),
            aa.ahi != null ? 'limits for adults' : '',
            stop
          ]
            .filter(Boolean)
            .map(esc)
            .join('<br>')
        )
      );
    }
    out.push(posCard('supine', 'Rate on the back'), posCard('other', 'Rate in other positions'));
    out.push(
      p && fin(p.rateRatioLo)
        ? card(
            'link',
            'Back against other',
            'positional_apnea',
            fin(p.rateRatio) ? nf(p.rateRatio) : '—',
            '×',
            '95 % range ' + (fin(p.rateRatioHi) ? p.rateRatioLo + ' to ' + p.rateRatioHi : 'from ' + p.rateRatioLo + ', no upper limit')
          )
        : card('link', 'Back against other', '', '—', '', p ? 'ratio not measured' : esc(posWhy()))
    );
    const cnt = (k, name, what) =>
      a && a.matched && fin(a.matched[k]) && a.total && fin(a.total[k])
        ? card('check', name, 'measured', a.matched[k], null, 'of ' + a.total[k] + ' ' + what)
        : card('check', name, '', '—', '', a ? 'the counts are absent' : esc(noPair().card));
    out.push(cnt('desat', 'Dips with an answer', 'oxygen dips'), cnt('surge', 'Heart surges with a dip', 'surges'));
    out.push(
      fin(n.expectedConfirmed)
        ? card('bars', 'Expected by chance', 'emerging', nf(n.expectedConfirmed, 1), null, 'events in the night, ' + a.findings.length + ' found')
        : card('bars', 'Expected by chance', '', '—', '', a ? esc(R.ahiText(a).why || 'the test did not run') : esc(noPair().card))
    );
    out.push(
      a && fin(a.overlapHours)
        ? card('clock', 'Shared time, oximeter and heart', 'measured', a.overlapHours, 'h', 'the time that has both')
        : card('clock', 'Shared time, oximeter and heart', '', '—', '', a ? 'the end of one recording is not known' : esc(noPair().card))
    );
    out.push(
      p && fin(p.eventsNoPosition)
        ? card('bell', 'No position', 'measured', p.eventsNoPosition, null, 'events at a time with no position in the file')
        : card('bell', 'No position', '', '—', '', esc(posWhy()))
    );
    for (const s of (pb && pb.sources) || [])
      if (fin(s.cvhrIndex)) out.push(card('pulse', 'Heart rate waves (CVHR)', s.tier || 'periodic_breathing', nf(s.cvhrIndex), '/h', 'can go with periodic breathing, ' + esc(nameOf(s.node))));
      else if (fin(s.episodes))
        out.push(
          card(
            'wave',
            s.node === 'OxyDex' ? 'Oxygen waves' : 'Waves, ' + esc(nameOf(s.node)),
            s.tier || 'periodic_breathing',
            s.episodes,
            s.episodes === 1 ? 'episode' : 'episodes',
            'periodic breathing, ' + esc(nameOf(s.node))
          )
        );
    if (!pb) out.push(card('wave', 'Periodic breathing', '', '—', '', 'no signal reports it'));
    html('ixCards-events', out.join(''));

    const why = !a ? noPair().card : R.ahiText(a).why || 'no confirmed event',
      ev = N.all,
      far = ev.length > 1 && ev[ev.length - 1].tMs - ev[0].tMs > 36 * HOUR,
      A = far ? F.window.startMs : N.a,
      B = far ? F.window.endMs : N.b,
      // An event with no known position gets a colour of its own, so it never looks like a measured one.
      placed = (f) => (posOf(f) === 'not known' ? 'var(--text3)' : posOf(f) === 'back' ? 'var(--teal)' : 'var(--blue)'),
      // On paper the form tells the position too: full, pale with an edge, or an open ring of dashes.
      form = (c) => (c === 'var(--teal)' ? 'p-back' : c === 'var(--blue)' ? 'p-other' : 'p-none'),
      placeKey = (list) =>
        [
          ['var(--teal)', 'on the back'],
          ['var(--blue)', 'other position'],
          ['var(--text3)', 'position not known']
        ]
          .filter(([c]) => list.some((e) => placed(e) === c))
          .map(([c, n]) => `<span><i class="sw box ${form(c)}" style="background:${c}"></i>${n}</span>`)
          .join(''),
      spots = (f, r) => (X, Y) =>
        ev
          .filter((e) => fin(f(e)))
          .map((e) => `<circle class="${form(placed(e))}" r="${r}" style="fill:${placed(e)}" cx="${X(e.tMs).toFixed(1)}" cy="${Y(f(e)).toFixed(1)}"><title>${clock(e.tMs, 1)}</title></circle>`)
          .join('');
    const depth = ev.map((e) => (e.meta || {}).desatDepth).filter(fin);
    html('depthKey', placeKey(ev.filter((e) => fin((e.meta || {}).desatDepth))));
    if (depth.length) {
      const po = posSource(),
        w = width(1),
        X = (t) => 40 + ((t - A) / (B - A)) * (w - 48),
        cell = po ? stepOf(po.cells) : 0,
        hid = 'ix' + serial++;
      const strip = po
        ? svg(
            w,
            18,
            `<defs>${P.hatchDef(hid)}</defs>` +
              po.cells
                .filter((c) => c.tMs >= A && c.tMs < B)
                .map((c) =>
                  !POS[c.cls]
                    ? P.hatchRect(hid, X(c.tMs), X(Math.min(B, c.tMs + cell)), 3, 13, 'position not known')
                    : `<rect class="${POS[c.cls] === 'back' ? 'p-back' : 'p-other'}" x="${X(c.tMs).toFixed(1)}" width="${(X(Math.min(B, c.tMs + cell)) - X(c.tMs) + 0.3).toFixed(1)}" y="3" height="10" style="fill:${POS[c.cls] === 'back' ? 'var(--teal)' : 'var(--blue)'};opacity:.75"><title>${clock(c.tMs)} ${POS[c.cls]}</title></rect>`
                )
                .join('')
          )
        : '';
      html(
        'depth',
        over(w, 230, [], { a: A, b: B, cell: 1, marks: stops(0, highOf(depth)), more: spots((e) => (e.meta || {}).desatDepth, 4), unit: '%', label: 'Oxygen fall of each confirmed event' }) + strip
      );
      /* The dots use the source of the rates. It can be an old file when the strip uses a new one. */
      const dotsFrom = { 'chest-acc': 'ECGDex', 'motion-acc': 'MotionDex', 'limb-acc': 'PpgDex' }[(F.positional || {}).postureSource];
      text(
        'depthNote',
        'One dot for each event, in percent of oxygen.' +
          (!po
            ? ''
            : dotsFrom && dotsFrom !== po.node
              ? ` The dots take the position from ${dotsFrom}. The strip below takes it from ${po.node}, in the forms of the key.`
              : ' The strip below shows the position in the forms of the key.') +
          (strip.includes('lc-hatch') ? ' Hatched: position not known.' : '')
      );
    } else {
      html('depth', none(why));
      text('depthNote', '');
    }
    const B3 = [
      ['Back', 'supine'],
      ['Other', 'other'],
      ['Upright', 'upright']
    ];
    html(
      'rate',
      g
        ? bars(
            B3.map(([k, i]) => ({ k, v: (g[i] || {}).perHour })),
            width(3),
            210,
            { none: posWhy(), label: 'Rate by position' }
          )
        : none(posWhy())
    );
    text('rateNote', 'Events for each hour of the position.' + (g && g.upright && !fin(g.upright.perHour) ? ' Upright: no time in this position, so no rate.' : ''));
    html(
      'hours',
      g
        ? bars(
            B3.map(([k, i]) => ({ k, v: (g[i] || {}).hours })),
            width(3),
            210,
            { none: posWhy(), label: 'Hours in each position' }
          )
        : none(posWhy())
    );
    if (depth.length) {
      const fl = depth.map(Math.floor),
        o = [];
      for (let d = lowOf(fl); d <= highOf(fl); d++) o.push({ k: d + ' %', v: fl.filter((x) => x === d).length });
      html('dd', bars(o, width(3), 210, { label: 'Number of events for each percent of fall' }));
    } else html('dd', none(why));
    const cf = ev.map((e) => e.conf).filter(fin);
    html('confKey', placeKey(ev.filter((e) => fin(e.conf))));
    html(
      'conf',
      cf.length ? over(width(2), 210, [], { a: A, b: B, cell: 1, marks: stops(lowOf(cf), 1).filter((v) => v <= 1), more: spots((e) => e.conf, 3.4), label: 'Confidence of each event' }) : none(why)
    );
    drawRatio(p);
  }
  function drawRatio(p) {
    if (!p || !fin(p.rateRatioLo)) {
      text('ratioNote', '');
      return html('ratio', none(p ? 'ratio not measured' : posWhy()));
    }
    const w = width(2),
      h = 210,
      lg = Math.log,
      top = fin(p.rateRatioHi) ? p.rateRatioHi : null,
      a = Math.min(0.1, p.rateRatioLo > 0 ? p.rateRatioLo : 0.1),
      b = top == null ? 10 : Math.max(10, top),
      X = (v) => 40 + ((lg(Math.max(v, a)) - lg(a)) / (lg(b) - lg(a))) * (w - 70),
      y = 84;
    let g = [0.1, 0.5, 1, 2, 5, 10].map((v) => `<path class="${v === 1 ? 'mid' : 'grid'}" d="M${X(v).toFixed(1)} 40V${h - 40}"/>` + tx(X(v), h - 20, '×' + v)).join('');
    g += tx(X(1) - 14, 26, '← fewer on the back', 'end') + tx(X(1) + 14, 26, 'more on the back →', 'start');
    g += `<path style="stroke:var(--teal);stroke-width:3" d="M${X(p.rateRatioLo).toFixed(1)} ${y}H${(top ? X(top) : w - 14).toFixed(1)}"/>`;
    if (fin(p.rateRatio) && p.rateRatio > 0) g += `<circle r="7" style="fill:var(--teal)" cx="${X(p.rateRatio).toFixed(1)}" cy="${y}"/>` + tx(X(p.rateRatio), y - 16, '×' + p.rateRatio, 'middle', 'v');
    html('ratio', svg(w, h, g, 'Rate on the back divided by the rate in other positions'));
    text(
      'ratioNote',
      'The line is the 95 % range of the rate on the back divided by the other rate.' +
        (top == null ? ' It has no upper limit.' : '') +
        (p.rateRatioLo < 1 && (top == null || top > 1) ? ' It holds 1, so the events do not decide it.' : '')
    );
  }
  /* The table keeps all its rows. Eight of them show until the reader asks for more. */
  let allRows = false;
  function foldTable() {
    const rows = [...doc.querySelectorAll('#findTable tbody tr')],
      cut = rows.length > 8;
    rows.forEach((r, i) => {
      r.hidden = cut && i >= 8 && (onPaper() || !allRows);
    });
    const btn = $('findAll');
    if (btn) {
      btn.hidden = !cut;
      btn.textContent = allRows ? 'First 8 rows' : 'All rows';
      btn.setAttribute('aria-expanded', String(allRows));
    }
    text('findCount', !rows.length ? '' : (cut && (onPaper() || !allRows) ? '8 of ' : '') + few(rows.length, 'finding', 'findings') + (cut && onPaper() ? '. The export holds all of them.' : '.'));
  }

  /* ── Do the Sources Agree? ──────────────────────────────────────────────────────────────────── */
  function hrPairs() {
    const seen = new Set();
    return ((F.heartRate && F.heartRate.pairs) || [])
      .filter((p) => fin(p.biasBpm))
      .map((p) => ({ ...p, an: nameOf(p.a), bn: nameOf(p.b) }))
      .filter((p) => p.a !== p.b && !seen.has(p.a + p.b) && seen.add(p.a + p.b));
  }
  /* The method of the difference. It is not the difference of the two night means on Whole Night. */
  const sharedWindows = (p) => `${fin(p.n) ? p.n + ' ' : ''}shared ${fin(F.heartRate.cellSec) ? F.heartRate.cellSec / 60 + '-minute ' : ''}windows`;
  const pairWords = (p) => `Mean over the ${sharedWindows(p)}`;
  const range = (lo, hi, d) => (fin(lo) && fin(hi) ? `95 % of windows: ${signed(lo, d)} to ${signed(hi, d)}` : 'no range for 95 % of windows');
  function clsCards(block, pairsKey, icon, name, kappaName) {
    const pairs = ((block && block[pairsKey]) || []).filter((p) => fin(p.agreePct)),
      p = pairs.find((x) => x.a === 'ecg-network' && x.b === 'eeg-network') || pairs[0];
    if (!p) {
      const all = ((block && block[pairsKey]) || [])[0],
        gone = ((block && block.absentSources) || [])[0];
      return [card(icon, name, '', '—', '', all && all.reason ? esc(R.why.cls(all.reason)) : gone ? esc(clsName(gone.id) + ': ' + R.why.cls(gone.reason)) : 'needs two sources')];
    }
    const ev = weakest(['cls:' + p.a, 'cls:' + p.b]) || 'experimental',
      who = clsName(p.a) + ' and ' + clsName(p.b);
    const same = fin(p.n) ? Math.round((p.agreePct * p.n) / 100) : null;
    return [
      card(icon, name, ev, nf(p.agreePct), '%', esc(who) + (fin(same) ? `<br>same answer in ${same} of ${p.n} windows` : '')),
      card(icon, kappaName, ev, val(p.kappa, 2), null, fin(p.kappa) ? esc(who) + (p.kappaFew ? ', few windows' : ', 0 is chance') : esc(R.why.cls(p.kappaReason || 'too-few-windows')))
    ];
  }
  function drawAgree() {
    const s = F.respiration,
      h = hrv(),
      bi = ((F.beatIntervals && F.beatIntervals.records) || [])[0],
      night = (bi && bi.night) || {},
      out = [];
    const pairs = hrPairs();
    for (const p of pairs.slice(0, 3))
      out.push(card('heart', esc(p.an + ' − ' + p.bn), 'measured', signed(p.biasBpm, 1), 'bpm', pairWords(p).toLowerCase() + '<br>' + range(p.loaLowBpm, p.loaHighBpm, 1)));
    if (!pairs.length) out.push(card('heart', 'Heart rate, difference', '', '—', '', 'needs two sources with a heart rate over the night'));
    out.push(
      s && fin(s.spreadBrpm) && s.n > 1
        ? card('wave', 'Breathing, spread', 'experimental', nf(s.spreadBrpm), 'br/min', 'limit for the same answer: ' + s.agreeThresholdBrpm)
        : card('wave', 'Breathing, spread', '', '—', '', 'needs two sources with a breathing rate')
    );
    out.push(...clsCards(F.sleepSources, 'stagePairs', 'moon', 'Awake, REM, non-REM', 'Sleep, beyond chance (κ)'));
    out.push(clsCards(F.sleepSources, 'pairs', 'moon', 'Awake or asleep', '')[0]);
    out.push(...clsCards(F.posture, 'pairs', 'bed', 'Position', 'Position, beyond chance (κ)'));
    const biWhy = bi ? R.why.bi(bi.reason || 'no-reason') : 'needs an ECG with the interval file of the strap';
    out.push(
      bi && fin(bi.medianAbsMs) ? card('pulse', 'Beat interval', 'bi:ECGDex', nf(bi.medianAbsMs, 1), 'ms', 'usual difference, ECG and strap') : card('pulse', 'Beat interval', '', '—', '', esc(biWhy))
    );
    if (bi && fin(bi.worstAbsMs)) out.push(card('pulse', 'Worst 5 minutes', 'bi:ECGDex', nf(bi.worstAbsMs, 1), 'ms', 'beat interval, ECG and strap'));
    if (fin(night.dRmssdPct)) out.push(card('pulse', 'rMSSD, ECG and strap', 'bi:night', signed(night.dRmssdPct, 1), '%', 'whole night'));
    if (fin(night.dSdnnPct)) out.push(card('pulse', 'SDNN, ECG and strap', 'bi:night', signed(night.dSdnnPct, 1), '%', 'whole night'));
    for (const [k, name] of [
      ['rmssd', 'rMSSD, spread'],
      ['sdnn', 'SDNN, spread']
    ]) {
      const q = h && h[k],
        n = q && q.values ? q.values.length : 0;
      out.push(
        n > 1 && fin(q.divergencePct)
          ? card('wave', name, 'emerging', nf(q.divergencePct), '%', `highest minus lowest, divided by the middle one of ${n} sources`)
          : card('wave', name, '', '—', '', n > 1 ? 'the spread is not measured' : 'needs two sources')
      );
    }
    html('ixCards-agree', out.join(''));

    const hr = sourcesOf(F.heartRate, 'bpm'),
      cellH = F.heartRate && fin(F.heartRate.cellSec) ? F.heartRate.cellSec * 1000 : 300000;
    night3('hr3', hr, cellH, width(1), 230, 8, 'hr:', 'no file has a heart rate over the night', 'Heart rate of each source', 'bpm');
    text('hr3Note', hr.length ? 'One value for each ' + cellH / 60000 + ' minutes. Hatched: at least one source has no value there.' : '');
    drawDiff(hr, cellH);
    const rsn = F.respiration && F.respiration.night,
      cellR = rsn && fin(rsn.cellSec) ? rsn.cellSec * 1000 : 300000,
      rs = sourcesOf(rsn, 'brpm');
    night3('rs3', rs, cellR, width(2), 220, 4, 'resp:', 'no source has a breathing rate over the night', 'Breathing rate of each source', 'br/min');
    text('rs3Note', !rs.length ? '' : F.respiration.reference ? 'The reference is the PAP rate.' : 'No PAP rate is on this night, so no source is the reference.');
    states('slp', F.sleepSources, [
      ['wake', 'awake'],
      ['sleep', 'asleep']
    ]);
    text('slpNote', goneText(F.sleepSources));
    states('pos', F.posture, [
      ['upright', 'upright'],
      ['lateral', 'side'],
      ['prone', 'front'],
      ['supine', 'back']
    ]);
    const po = (F.posture && F.posture.sources) || [];
    text(
      'posNote',
      po.length > 1 ? 'The strap and the app of the movement sensor can read the same sensor. Then this compares two methods, not two sensors. ' + goneText(F.posture) : goneText(F.posture)
    );
    if (bi && bi.cells && bi.cells.some((c) => fin(c.absMs))) {
      const ser = [{ name: 'Chest ECG or strap', col: 'var(--teal)', pts: cellsOf(bi.cells, 'absMs', -Infinity, Infinity) }],
        cell = stepOf(bi.cells),
        [a, b] = spanOf(ser, cell),
        m = rangeMarks(ser, 1);
      html('bi', over(width(2), 230, ser, { a, b, cell, marks: stops(0, m[m.length - 1]), unit: 'ms', label: 'Beat interval, usual difference' }));
    } else html('bi', none(biWhy));
    const rows = [];
    for (const q of (F.sleepSources && F.sleepSources.sources) || []) rows.push(['Awake, ' + clsName(q.id), share(q.counts && q.counts.wake, q.scored), 'cls:' + q.id]);
    for (const q of po) rows.push(['On the back, ' + clsName(q.id), share(q.counts && q.counts.supine, q.scored + R.clsOldAxis(q)), 'cls:' + q.id]);
    html('same', rows.length ? hbars(rows) : none('no source has an answer over the night'));
  }
  const goneText = (b) => ((b && b.absentSources) || []).map((q) => clsName(q.id) + ': ' + R.why.cls(q.reason) + (/[.]$/.test(R.why.cls(q.reason)) ? '' : '.')).join(' ');
  const lineKey = (list, pre) =>
    list
      .map(
        (q) =>
          `<span><svg class="swl" width="40" height="8" aria-hidden="true"><path class="ln" style="stroke:${q.col}${q.dash ? ';stroke-dasharray:' + q.dash : ''}" d="M0 4H40"/></svg>${esc(q.name)} ${pre ? mark(q.ev || pre + q.node) : mark(q.ev)}</span>`
      )
      .join('');
  function night3(id, sers, cell, w, h, least, pre, why, label, unit) {
    const m = rangeMarks(sers, least),
      span = spanOf(sers, cell);
    html(id + 'Key', m ? lineKey(sers, pre) : '');
    html(id, m && span ? over(w, h, sers, { a: span[0], b: span[1], cell, marks: m, label, unit }) : none(why));
  }
  function drawDiff(hr, cell) {
    const ref = hr.find((q) => q.node === 'ECGDex') || hr[0],
      span = spanOf(hr, cell);
    const sers = hr
      .filter((q) => q !== ref)
      .map((q) => ({
        ...q,
        name: ref.name + ' − ' + q.name,
        ev: 'measured',
        pts: ref.pts.map((c) => {
          const m = q.pts.find((z) => Math.abs(z.t - c.t) < cell / 2);
          return { t: c.t, v: m && fin(m.v) && fin(c.v) ? c.v - m.v : null };
        })
      }));
    const vals = sers.flatMap((q) => q.pts.map((c) => c.v)).filter(fin);
    if (!vals.length) {
      html('hrdKey', '');
      return html('hrd', none(hr.length > 1 ? 'the sources share no window' : 'needs two sources with a heart rate over the night'));
    }
    const top = stops(0, Math.max(2, highOf(vals.map(Math.abs))), 2).filter((v) => v > 0);
    html('hrdKey', lineKey(sers, ''));
    html(
      'hrd',
      over(width(2), 220, sers, { a: span[0], b: span[1], cell, marks: [...top.map((v) => -v).reverse(), 0, ...top], sign: 1, unit: 'bpm', label: 'Heart rate difference between the sources' })
    );
  }
  function states(id, block, rows) {
    const list = ((block && block.sources) || []).filter((q) => q.cells && q.cells.length);
    if (!list.length) return html(id, none('no source has an answer over the night'));
    const w = width(2),
      rh = phone() ? 20 : 14,
      cell = stepOf(list[0].cells),
      ts = list.flatMap((q) => q.cells.map((c) => c.tMs)),
      a = lowOf(ts),
      b = highOf(ts) + cell,
      X = (t) => 74 + ((t - a) / (b - a)) * (w - 82),
      H = rows.length * rh + 6;
    html(
      id,
      list
        .map((q) => {
          const hid = 'ix' + serial++;
          let g = `<defs>${P.hatchDef(hid)}</defs>` + rows.map(([, n], i) => `<path class="grid" d="M74 ${i * rh + rh + 2}H${w - 8}"/>` + tx(68, i * rh + rh - 2, n, 'end')).join('');
          for (const c of q.cells) {
            const i = rows.findIndex((r) => r[0] === c.cls),
              x0 = X(c.tMs),
              x1 = X(c.tMs + cell);
            g +=
              i < 0
                ? P.hatchRect(hid, x0, x1, 2, H - 4, 'no value: ' + esc(c.reason ? R.why.cls(c.reason) : 'no answer in this window'))
                : `<rect class="bar" x="${x0.toFixed(1)}" width="${(x1 - x0 + 0.3).toFixed(1)}" y="${i * rh + 3}" height="${rh - 3}"/>`;
          }
          return `<div class="keys" style="margin:6px 0 0"><span>${esc(clsName(q.id))} ${mark('cls:' + q.id)}</span></div>` + svg(w, H, g, clsName(q.id));
        })
        .join('') +
        svg(
          w,
          18,
          hourTicks(a, b, w - 80)
            .map((t) => tx(Math.min(w - 20, X(t)), 13, tickText(a, b, t)))
            .join('')
        )
    );
  }

  /* ── Across Nights ──────────────────────────────────────────────────────────────────────────── */
  const Long = () => global.IntegratorLong;
  const withMade = () => {
    const b = $('longSynthToggle');
    return !(b && /show/i.test(b.textContent));
  };
  /* Each series of the store that has this metric, best known source first. */
  function seriesOf(mid, incl) {
    const L = Long(),
      order = ['ECGDex', 'OxyDex', 'GlucoDex', 'PpgDex', 'HRVDex', 'PulseDex'];
    return L.state(incl)
      .metricKeys.map((k) => k.split(/\|(.*)/))
      .filter((k) => k[1] === mid)
      .map(([node]) => {
        const pts = L.seriesFor(node, mid, incl).filter((p) => fin(p.v) && fin(p.t0Ms)),
          def = (L._defOf && L._defOf(node, mid)) || {};
        return { node, mid, name: nameOf(node), ev: def.evidence, unit: def.unit || '', col: colorOf(node), dash: DASH[node], pts };
      })
      .filter((q) => q.pts.length)
      .sort((x, y) => ((order.indexOf(x.node) + 9) % 9) - ((order.indexOf(y.node) + 9) % 9));
  }
  /* A chart that holds made-up days says so, with their number. */
  function madeText(sers) {
    const all = new Map();
    for (const q of sers) for (const p of (q && q.pts) || []) all.set(q.node + p.date, !!p.synthetic || !!all.get(q.node + p.date));
    const n = [...all.values()].filter(Boolean).length;
    return !n ? '' : n === all.size ? ' All values here come from made-up days.' : ` ${n} of ${all.size} day summaries here are made up.`;
  }
  /* Two dates of one source that stand more than a day and a half apart, so a date between them has no value. */
  const breaks = (sers) =>
    sers
      .slice(0, 3)
      .flatMap((q) => q.pts.slice(1).map((p, i) => [q.pts[i].t0Ms, p.t0Ms, q.name]))
      .filter(([u, v]) => v - u >= 1.6 * DAY);
  function trend(id, sers, w, h, why) {
    sers = sers.slice(0, 3);
    html(id + 'Key', lineKey(sers, ''));
    const ts = sers.flatMap((q) => q.pts.map((p) => p.t0Ms));
    if (!ts.length) return html(id, none(why));
    const vals = sers.flatMap((q) => q.pts.map((p) => p.v)),
      ys = stops(lowOf(vals), highOf(vals)),
      lo = ys[0],
      hi = ys[ys.length - 1],
      a = lowOf(ts),
      b = Math.max(highOf(ts), a + DAY),
      X = (t) => 44 + ((t - a) / (b - a)) * (w - 60),
      Y = (v) => 10 + ((hi - v) / (hi - lo)) * (h - 38);
    let g = ys.map((v) => `<path class="grid" d="M44 ${Y(v).toFixed(1)}H${w - 8}"/>` + tx(38, Y(v) + 4, minus(v), 'end')).join('');
    const n = phone() ? 3 : 5;
    for (let i = 0; i < n; i++) g += tx(X(a + ((b - a) * i) / (n - 1)), h - 8, iso(a + ((b - a) * i) / (n - 1)).slice(5, 10), i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle');
    const off = breaks(sers);
    if (off.length) {
      const hid = 'ix' + serial++;
      g += `<defs>${P.hatchDef(hid)}</defs>` + off.map(([u, v, n]) => P.hatchRect(hid, X(u) + 3, X(v) - 3, 10, h - 28, 'no value: ' + esc(n))).join('');
    }
    for (const q of sers) {
      let d = '',
        prev = null;
      q.pts.forEach((p, i) => {
        const next = q.pts[i + 1],
          join = prev != null && p.t0Ms - prev < 1.6 * DAY;
        d += (join ? 'L' : 'M') + X(p.t0Ms).toFixed(1) + ' ' + Y(p.v).toFixed(1);
        if (!join && !(next && next.t0Ms - p.t0Ms < 1.6 * DAY)) d += 'h2';
        prev = p.t0Ms;
      });
      g += `<path class="ln" style="stroke:${q.col}${q.dash ? ';stroke-dasharray:' + q.dash : ''}" d="${d}"/>`;
    }
    html(id, svg(w, h, g, 'Trend across the nights'));
  }
  const WANT = [
    ['odi4', 'dips'],
    ['minSpo2', 'lowest O₂'],
    ['glucoseCV', 'glucose'],
    ['rmssd', 'rMSSD'],
    ['sdnn', 'SDNN']
  ];
  function drawNights() {
    const L = Long();
    const body = doc.querySelector('#s-nights .ix-body'),
      store = $('ixStore');
    if (!L || !L.state || !body) return false;
    const incl = withMade(),
      st = L.state(incl),
      any = st.nRows > 0;
    body.hidden = !any;
    if (store) store.hidden = !$('longStoreBar').childNodes.length;
    if (!any) return store ? !store.hidden : false;
    const S = Object.fromEntries(WANT.map(([m]) => [m, seriesOf(m, incl)])),
      last = (m) => S[m][0] && S[m][0].pts[S[m][0].pts.length - 1];
    const one = (icon, name, m, d) => {
      const p = last(m),
        q = S[m][0];
      return p ? card(icon, name, q.ev || '', nf(p.v, d), esc(q.unit || ''), esc(nameOf(q.node)) + ', ' + esc(p.date)) : card(icon, name, '', '—', '', 'no stored day has this value');
    };
    const cc = L.crossCorrelations(4, incl).filter((c) => fin(c.r)),
      tried = cc.filter((c) => c.aNode !== c.bNode && c.aMid !== c.bMid).sort((x, y) => Math.abs(y.r) - Math.abs(x.r)),
      strong = tried[0],
      made = L.countSynthetic ? L.countSynthetic() : 0;
    html(
      'ixCards-nights',
      [
        one('bars', 'Oxygen dips of 4 %', 'odi4', 1),
        one('wave', 'Lowest oxygen', 'minSpo2', null),
        one('pulse', 'rMSSD', 'rmssd', 1),
        one('pulse', 'SDNN', 'sdnn', 1),
        one('wave', 'Glucose variation (CV)', 'glucoseCV', 1),
        card('cal', 'Dates', 'measured', st.dates.length, null, esc(st.dates[0]) + ' to ' + esc(st.dates[st.dates.length - 1])),
        card(
          'list',
          'Day summaries',
          'measured',
          st.nRows,
          null,
          !incl ? 'made-up days are hidden' : made ? (made >= st.nRows ? 'all of them are made up' : made + ' of them are made up') : 'one for each source and date'
        ),
        card('grid', 'Sources', 'measured', st.nodes.length, null, 'with a stored summary'),
        cc.length ? card('link', 'Pairs compared', 'measured', cc.length, null, 'a pair is not a cause') : card('link', 'Pairs compared', '', '—', '', 'two sources need 4 shared dates'),
        strong
          ? card(
              'link',
              'Strongest pair',
              '',
              signed(strong.r, 2),
              'r',
              `${esc(strong.aLabel)} ${mark(strong.aEvidence)}<br>${esc(strong.bLabel)} ${mark(strong.bEvidence)}<br>${strong.n} shared dates` +
                (tried.length > 1 ? `<br>the strongest of ${tried.length} pairs, so chance can lift it` : '') +
                (L._noStrengthWord && L._noStrengthWord(strong) ? '<br>' + esc(L._noStrengthWord(strong)) : '')
            )
          : card('link', 'Strongest pair', '', '—', '', 'two sources need 4 shared dates')
      ].join('')
    );
    const unit = (m) => (S[m][0] && S[m][0].unit ? 'In ' + S[m][0].unit + '.' : '') + (breaks(S[m]).length ? ' Hatched: no value on these dates.' : '') + madeText(S[m]);
    const gone = 'no stored day has this value';
    trend('t1', S.odi4, width(2), 200, gone);
    text('t1Note', S.odi4.length ? 'Dips of 4 %. ' + unit('odi4') : '');
    trend('t2', S.glucoseCV, width(2), 200, gone);
    text('t2Note', unit('glucoseCV'));
    trend('t3', S.rmssd, width(2), 200, gone);
    text('t3Note', S.rmssd.length ? unit('rmssd') + ' One source on its own is validated. The middle of several sources, on Whole Night, is emerging.' : '');
    trend('t4', S.sdnn, width(2), 200, gone);
    text('t4Note', unit('sdnn'));
    text('sc1Note', 'One dot for each day.' + madeText([S.odi4[0], S.glucoseCV[0]]));
    text('sc2Note', 'One dot for each day.' + madeText([S.odi4[0], S.rmssd[0]]));
    trend('t5', S.minSpo2, width(2), 220, gone);
    text('t5Note', unit('minSpo2'));
    drawHeat(S, cc);
    scatter('sc1', S.odi4[0], S.glucoseCV[0]);
    scatter('sc2', S.odi4[0], S.rmssd[0]);
    drawDates(st, incl, made);
    return true;
  }
  function drawHeat(S, cc) {
    const K = WANT.filter(([m]) => S[m].length).map(([m, n]) => ({ n, node: S[m][0].node, mid: m, ev: S[m][0].ev }));
    html('heatKey', K.map((k) => `<span>${k.n} ${mark(k.ev)}</span>`).join(''));
    if (K.length < 2 || !cc.length) {
      text('heatNote', '');
      return html('heat', none('two sources need 4 shared dates'));
    }
    const c = 340 / K.length,
      L = 74,
      ns = [];
    let g = '';
    K.forEach((a, i) => {
      g += tx(L - 6, 34 + i * 40, a.n, 'end') + tx(L + i * c + c / 2, K.length * 40 + 26, a.n);
      K.forEach((b, j) => {
        const m = cc.find(
          (q) => (q.aNode === a.node && q.aMid === a.mid && q.bNode === b.node && q.bMid === b.mid) || (q.aNode === b.node && q.aMid === b.mid && q.bNode === a.node && q.bMid === a.mid)
        );
        if (m) ns.push(m.n);
        g +=
          `<rect x="${(L + j * c + 1).toFixed(1)}" y="${10 + i * 40}" width="${(c - 2).toFixed(1)}" height="38" style="fill:${m ? (m.r > 0 ? 'var(--blue)' : 'var(--amber)') : 'none'};opacity:${m ? (0.12 + 0.6 * Math.abs(m.r)).toFixed(2) : 1};stroke:${m ? 'none' : 'var(--border)'}"/>` +
          tx(L + j * c + c / 2, 34 + i * 40, m ? signed(m.r, 2) : i === j ? '' : '—', 'middle', m ? 'v' : '');
      });
    });
    html('heat', svg(430, K.length * 40 + 32, g, 'Correlation of each pair'));
    const lo = lowOf(ns),
      hi = highOf(ns);
    text(
      'heatNote',
      'Blue: they rise together. Amber: one rises, the other falls. —: one app gives both, or too few dates. ' +
        (ns.length ? (lo === hi ? lo : lo + ' to ' + hi) + ' shared dates. ' : '') +
        'A pair is not a cause.' +
        madeText(Object.values(S).flat())
    );
  }
  function scatter(id, a, b) {
    const by = new Map((b ? b.pts : []).map((p) => [p.date, p.v])),
      p = (a ? a.pts : []).filter((q) => by.has(q.date)).map((q) => [q.v, by.get(q.date)]);
    html(id + 'Key', a && b ? `<span>across: ${esc(labelOf(a))} ${mark(a.ev)}</span><span>up: ${esc(labelOf(b))} ${mark(b.ev)}</span>` : '');
    if (p.length < 2) return html(id, none('the two values share fewer than 2 dates'));
    const xs = stops(lowOf(p.map((q) => q[0])), highOf(p.map((q) => q[0]))),
      ys = stops(lowOf(p.map((q) => q[1])), highOf(p.map((q) => q[1]))),
      X = (v) => 48 + ((v - xs[0]) / (xs[xs.length - 1] - xs[0])) * 366,
      Y = (v) => 14 + ((ys[ys.length - 1] - v) / (ys[ys.length - 1] - ys[0])) * 170;
    html(
      id,
      svg(
        430,
        232,
        '<path class="axis" d="M40 192H424M40 10V192"/>' +
          ys.map((v) => `<path class="grid" d="M40 ${Y(v).toFixed(1)}H424"/>` + tx(34, Y(v) + 4, minus(v), 'end')).join('') +
          xs.map((v) => tx(X(v), 212, minus(v))).join('') +
          p.map((q) => `<circle r="3" style="fill:var(--teal);opacity:.75" cx="${X(q[0]).toFixed(1)}" cy="${Y(q[1]).toFixed(1)}"/>`).join(''),
        labelOf(a) + ' against ' + labelOf(b)
      )
    );
  }
  const labelOf = (q) => ({ odi4: 'dips of 4 % each hour', glucoseCV: 'glucose CV, %', rmssd: 'rMSSD, ms' })[q.mid] || q.mid;
  function drawDates(st, incl, made) {
    const L = Long(),
      days = new Map();
    for (const k of st.metricKeys) {
      const [node, mid] = k.split(/\|(.*)/);
      if (!days.has(node)) days.set(node, new Set());
      for (const p of L.seriesFor(node, mid, incl)) if (fin(p.v) && fin(p.t0Ms)) days.get(node).add(Math.floor(p.t0Ms / DAY));
    }
    const all = [...days.values()].flatMap((s) => [...s]);
    if (!all.length) return html('cov', none('no stored date'));
    const a = lowOf(all),
      n = highOf(all) - a + 1,
      w = width(2),
      s = Math.min(24, (w - 90) / n),
      rh = 34,
      rows = [...days].sort((x, y) => (x[0] < y[0] ? -1 : 1));
    const g = rows
      .map(
        ([node, set], j) =>
          tx(76, 24 + j * rh, esc(nameOf(node)), 'end') +
          [...set].map((d) => `<rect class="bar" x="${(82 + (d - a) * s).toFixed(1)}" y="${8 + j * rh}" width="${Math.max(0.8, s * 0.86).toFixed(1)}" height="24"/>`).join('')
      )
      .join('');
    const at = n > 2 ? [0, (n - 1) >> 1, n - 1] : [0];
    html(
      'cov',
      svg(
        w,
        rows.length * rh + 26,
        g + at.map((i) => tx(82 + i * s, rows.length * rh + 18, iso((a + i) * DAY).slice(5, 10), i && i === n - 1 && n * s > 200 ? 'end' : i ? 'middle' : 'start')).join(''),
        'Which source has which date'
      )
    );
    text('covNote', 'One mark for each date with a summary. ' + few(st.dates.length, 'date', 'dates') + '.' + (incl && made ? ` ${made} of ${st.nRows} day summaries here are made up.` : ''));
  }
  function drawGlucose() {
    const ag = F && F.autoGly,
      night = (q) => Math.floor((q.startMs - DAY / 2) / DAY), // noon to noon, as in the join
      list = ((ag && ag.pairs) || []).slice().sort((a, b) => night(a) - night(b) || b.overlapMin - a.overlapMin || a.startMs - b.startMs),
      p = list[0],
      more = list.some((q) => night(q) !== night(p));
    $('ixGlu').hidden = !ag;
    if (!ag) return;
    html(
      'glu',
      `<div class="row"><span>Slope of the heart rhythm${more ? ', first night' : ''}</span><b>${p && fin(p.slope) ? minus(p.slope) : '— no slope'}</b></div>` +
        `<div class="row"><span>Nights with both values</span><b>${ag.nNights}</b></div>` +
        `<div class="row"><span>Correlation (r)</span><b>${fin(ag.r) ? signed(ag.r, 2) : '— ' + agWhy(ag)}</b></div>`
    );
    text('gluNote', 'A correlation goes from −1 to +1. At 0 the two values have no relation. The app needs 3 nights with both values.');
  }

  /* ── Time & Clocks ──────────────────────────────────────────────────────────────────────────── */
  function nodeNames() {
    const n = {};
    for (const q of F.nodes) n[q.node] = (n[q.node] || 0) + 1; // absence-ok: a count of the files of each app
    return F.nodes.map((q) => nameOf(q.node) + (n[q.node] > 1 ? ' ' + (fin(q.window && q.window.startMs) ? iso(q.window.startMs).slice(5, 10) : '?') : ''));
  }
  function drawTime() {
    const w = F.window || {},
      cov = apnea() && F.apnea.overlapCoverage,
      cs = F.clockSkew || {},
      tested = cs.pairs || [],
      moved = (cs.applied || []).length,
      bad = ((F.kernelAudit && F.kernelAudit.mismatches) || []).length,
      n = F.nodes.length,
      gaps = RECS.filter((r) => r.coverage && r.coverage.segments).length,
      // A pair can share time of a length that nobody knows. It is a pair with shared time all the same.
      noLength = (F.pairs || []).filter((p) => p.overlap && p.overlap.overlapMin == null).length,
      shared = (F.pairs || []).filter((p) => p.overlap && p.overlap.overlapMin > 0).length + noLength,
      // A pair with a file that has no end was not measured. It has no window in the list of pairs.
      // A pair with a file that has no date was not measured either. It is not in the list of pairs.
      nPairs = (n * (n - 1)) / 2,
      nDated = n - noDate().length,
      noAnswer = (F.pairs || []).filter((p) => !p.overlap && (p.aWin === null || p.bWin === null)).length + nPairs - (nDated * (nDated - 1)) / 2,
      // The second test shifts one heart rate against the other. A pair with a reason was not tested.
      byRate = ((cs.rateSearch && cs.rateSearch.pairs) || []).filter((p) => !p.reason),
      wrong = ((cs.rateSearch && cs.rateSearch.findings) || []).length,
      tests = `${few(tested.length, 'pair', 'pairs')} tested with events, ${byRate.length} with heart rates`;
    html(
      'ixCards-time',
      [
        cov && fin(cov.recordedFrac)
          ? card('clock', 'Shared part of the time', 'measured', Math.round(100 * cov.recordedFrac), '%', 'oximeter and a heart source')
          : card('clock', 'Shared part of the time', '', '—', '', apnea() ? 'the files do not name their gaps' : esc(noPair().card)),
        fin(w.intersectionMin) && n > 1
          ? card(
              'clock',
              'Shared time, all sources together',
              'measured',
              Math.round(w.intersectionMin),
              'min',
              w.intersectionMin > 0 && fin(w.intersectionSegments) ? 'in ' + few(w.intersectionSegments, 'stretch', 'stretches') : ''
            )
          : card('clock', 'Shared time, all sources together', '', '—', '', n > 1 ? esc(noShareWhy() || 'not all recordings overlap') : 'one file cannot share time'),
        card('list', 'Recordings', 'measured', n, null, (w.nodesEndUnknown || []).length ? few(w.nodesEndUnknown.length, 'does', 'do') + ' not say when it ends' : 'files that are open'),
        n > 1 && (shared || !noAnswer)
          ? card(
              'link',
              'Pairs with shared time',
              'measured',
              shared,
              null,
              'of ' + few(nPairs, 'pair', 'pairs') + (noLength ? `, ${noLength} of unknown length` : '') + (noAnswer ? `, ${noAnswer} not known` : '')
            )
          : card('link', 'Pairs with shared time', '', '—', '', n > 1 ? esc(noDate().length ? noDateWhy() : noEndWhy()) : 'one file has no pair'),
        // The count runs over the whole span of the files. It is not the count inside the time that they share.
        fin(w.nEventsInWindow)
          ? card('bell', 'Events, first start to last end', 'measured', w.nEventsInWindow, null, n > 1 ? 'from all sources, also outside the shared time' : 'from this file')
          : card('bell', 'Events, first start to last end', '', '—', '', 'the start or the end is not known'),
        n > 1 ? card('clock', 'Clocks moved', 'measured', moved, null, (moved ? 'see the notes on Files<br>' : '') + tests) : card('clock', 'Clocks moved', '', '—', '', 'one file has no pair'),
        n > 1
          ? card(
              'clock',
              'Clock pairs tested with events',
              'measured',
              tested.length,
              null,
              tested.length ? esc(tested.map((p) => nameOf(p.a) + ' and ' + nameOf(p.b)).join(', ')) : 'too few events in common'
            )
          : card('clock', 'Clock pairs tested with events', '', '—', '', 'one file has no pair'),
        F.matchWindow && fin(F.matchWindow.unionPrefilterSec) ? card('check', 'Smallest clock step that counts', '', F.matchWindow.unionPrefilterSec, 's', 'Setting, you can change it in Files') : '',
        card('shield', 'Files with another or no version mark', 'measured', bad, null, 'of ' + n + (bad ? ', so limits can differ' : '')),
        card('shield', 'Files that name their gaps', 'measured', gaps, null, 'of ' + n + (gaps < n ? ', the others say nothing' : ''))
      ].join('')
    );
    drawWindows();
    drawMatrix();
    const part = (block, pre) => sourcesOf(block, 'v').map((q) => [q.name, share(q.n, q.of), pre + q.node]);
    const c1 = part(F.heartRate, 'hr:'),
      c2 = part(F.respiration && F.respiration.night, 'resp:');
    html('chr', c1.length ? hbars(c1.map((x) => x.slice(0, 2))) : none('no file has a heart rate over the night'));
    html('crs', c2.length ? hbars(c2.map((x) => x.slice(0, 2))) : none('no source has a breathing rate over the night'));
    html(
      'clk',
      (tested.length
        ? tested
            .slice(0, 3)
            .map(
              (p) =>
                `<div class="row"><span>${esc(nameOf(p.a) + ' and ' + nameOf(p.b))}, best match</span><b>${minus(p.lagSec)} s</b></div><div class="row"><span>Events that match there</span><b>${p.hits} of ${p.nA}</b></div><div class="row"><span>A step of the clock</span><b>${p.skewed ? 'found' : 'not found'}</b></div>`
            )
            .join('')
        : byRate.length
          ? '<div class="row"><span>Test with the events</span><b>— too few events in common</b></div>'
          : none('no two clocks have enough events in common')) +
        (byRate.length
          ? `<div class="row"><span>Test with the heart rates, ${few(byRate.length, 'pair', 'pairs')}</span><b>${wrong ? 'a clock can be wrong, see the notes on Files' : 'no shift found'}</b></div>`
          : '<div class="row"><span>Test with the heart rates</span><b>— no pair to test</b></div>')
    );
    const silent = RECS.length - gaps;
    html(
      'cannot',
      `<div class="row"><span>Breaks inside a recording</span><b>${silent ? 'not stated by ' + few(silent, 'file', 'files') : 'stated by each file'}</b></div>` +
        `<div class="row"><span>Version of the limits</span><b>${bad ? 'other or not stated in ' + few(bad, 'file', 'files') : 'the same in each file'}</b></div>`
    );
  }
  function drawWindows() {
    const names = nodeNames(),
      rows = F.nodes.map((q, i) => ({ q, name: names[i] })),
      known = rows.filter((r) => r.q.window && fin(r.q.window.startMs));
    if (!known.length) return html('win', none(F.nodes.some((q) => q.windowReason === 'end-unknown') ? 'no file has a start and an end' : 'no file has a date'));
    const a = lowOf(known.map((r) => r.q.window.startMs)),
      b = Math.max(a + HOUR, highOf(known.map((r) => (fin(r.q.window.endMs) ? r.q.window.endMs : r.q.window.startMs)))),
      w = width(1),
      L = 120,
      rh = 26,
      X = (t) => L + ((Math.max(a, Math.min(b, t)) - a) / (b - a)) * (w - L - 8);
    const used = new Set();
    const g = rows
      .map(({ q, name }, j) => {
        const y = j * rh + 5,
          win = q.window || {},
          rec = RECS.find((r) => r.node === q.node && !used.has(r) && (r.label === q.label || RECS.length === F.nodes.length)) || null;
        if (rec) used.add(rec);
        if (!fin(win.startMs)) return tx(L - 8, y + 12, esc(name), 'end') + tx(L, y + 12, q.windowReason === 'end-unknown' ? 'has a start and no end' : 'no date', 'start');
        if (!fin(win.endMs))
          return (
            tx(L - 8, y + 12, esc(name), 'end') +
            `<rect class="bar" x="${X(win.startMs).toFixed(1)}" y="${y}" width="3" height="16"/>` +
            tx(Math.min(w - 130, X(win.startMs) + 8), y + 12, 'the end is not known', 'start')
          );
        const segs =
          rec && rec.coverage && rec.coverage.segments && rec.coverage.segments.length ? rec.coverage.segments.map((z) => [z.startMs, z.startMs + z.durSec * 1000]) : [[win.startMs, win.endMs]];
        const ticks = ((rec && rec.events) || []).filter((e) => fin(e.tMs) && e.tMs >= a && e.tMs <= b);
        return (
          tx(L - 8, y + 12, esc(name), 'end') +
          segs.map(([u, v]) => `<rect class="bar" x="${X(u).toFixed(1)}" y="${y}" width="${Math.max(1.5, X(v) - X(u)).toFixed(1)}" height="16" style="opacity:.28"/>`).join('') +
          (ticks.length ? `<path style="stroke:var(--teal);stroke-width:1.4" d="${ticks.map((e) => `M${X(e.tMs).toFixed(1)} ${y}v16`).join('')}"/>` : '')
        );
      })
      .join('');
    html(
      'win',
      svg(
        w,
        rows.length * rh + 24,
        g +
          hourTicks(a, b, w - L)
            .map((t) => tx(Math.min(w - 20, X(t)), rows.length * rh + 16, tickText(a, b, t)))
            .join(''),
        'When each source recorded'
      )
    );
    const cut = RECS.filter((r) => r.coverage && r.coverage.segments && r.coverage.segments.length > 1).map((r) => nameOf(r.node));
    text(
      'winNote',
      'A bar goes from the first to the last sample. It has a break only when the file names its gap' + (cut.length ? ', here: ' + [...new Set(cut)].join(', ') : '') + '. Marks: the events.'
    );
  }
  function drawMatrix() {
    text('matNote', '');
    const names = nodeNames(),
      n = names.length,
      pairs = F.pairs || [];
    if (n < 2 || pairs.length !== (n * (n - 1)) / 2) return html('mat', none(n < 2 ? 'needs two recordings' : 'the pairs are in the list below'));
    if (n > 12) return html('mat', none(n + ' recordings are too many for this picture. The list below has each pair.'));
    const c = 340 / n,
      L = 92,
      top = highOf(pairs.map((p) => (p.overlap ? p.overlap.overlapMin : 0))) || 1,
      at = (i, j) => {
        if (i > j) [i, j] = [j, i];
        return pairs[(i * (2 * n - i - 1)) / 2 + (j - i - 1)];
      };
    let g = '';
    for (let i = 0; i < n; i++) {
      g += tx(L - 6, 20 + i * 25, esc(names[i]), 'end') + `<g transform="translate(${(L + i * c + c / 2).toFixed(1)} ${n * 25 + 14}) rotate(-28)">${tx(0, 0, esc(names[i]), 'end')}</g>`;
      for (let j = 0; j < n; j++) {
        const p = i === j ? null : at(i, j),
          m = p && p.overlap ? p.overlap.overlapMin : null;
        g += `<rect class="bar" x="${(L + j * c).toFixed(1)}" y="${4 + i * 25}" width="${(c - 2).toFixed(1)}" height="23" style="opacity:${m ? (0.15 + (0.45 * m) / top).toFixed(2) : 0.05}"/>`;
        if (p) g += tx(L + j * c + c / 2, 20 + i * 25, m ? Math.round(m) : '—', 'middle', 'v');
      }
    }
    html('mat', svg(438, n * 25 + 66, g, 'Shared minutes of each pair'));
    text('matNote', 'Fainter: less shared time. The app takes a gap off only when the file names it.');
  }

  /* ── The whole page ─────────────────────────────────────────────────────────────────────────── */
  /* Three of the older note cards belong to another page than the events. */
  function moveNotes() {
    const to = [
      [/^(HRV consensus|Per-sensor error)/i, 'movedAgree'],
      [/^Autonomic/i, 'movedNights']
    ];
    for (const [, id] of to) html(id, '');
    for (const c of doc.querySelectorAll('#findings .finding-card')) {
      const title = c.querySelector('h4'),
        hit = title && to.find(([re]) => re.test(title.textContent.trim()));
      if (hit) $(hit[1]).append(c);
    }
  }
  const show = (page, on) => {
    const b = doc.querySelector(`#s-${page} .ix-body`);
    if (b) b.hidden = !on;
  };
  function paint() {
    N = F ? readNight() : null;
    const loaded = RECS.length > 0 && !!F && !!F.nodes;
    show('night', loaded && !!N);
    show('events', loaded && !!N);
    show('agree', loaded);
    show('time', loaded);
    if (loaded) {
      if (N) {
        drawNight();
        drawEvents();
        foldTable();
      }
      drawAgree();
      drawTime();
    }
    drawGlucose();
    const nights = drawNights();
    const when = $('ixWhen');
    if (when)
      when.textContent = N
        ? day(F.window.startMs) +
          '  ' +
          clock(F.window.startMs) +
          ' – ' +
          (day(F.window.endMs) === day(F.window.startMs) || !(F.window.endMs - F.window.startMs > DAY) ? '' : day(F.window.endMs) + '  ') +
          clock(F.window.endMs)
        : loaded
          ? 'no shared time'
          : nights
            ? 'stored days only'
            : '';
    drawNotes();
    text('ixCover', loaded ? few(RECS.length, 'recording', 'recordings') : '');
    doc.body.classList.toggle('has-data', loaded || nights);
    markMadeUp();
  }
  /* The paper names made-up data. One made-up file or one stored made-up day is enough. */
  function markMadeUp() {
    const L = Long(),
      made = RECS.some((r) => /(^|_)synthetic_/.test(r._src || '')) || !!(L && L.countSynthetic && L.countSynthetic());
    doc.body.dataset.source = made ? 'synthetic' : '';
  }
  /* The notes of the load stay whole on Files. Each other page says how many there are. With no recording
     open, each page has them, so a refused file gives its reason where the reader stands. */
  function drawNotes() {
    const n = doc.querySelectorAll('#warnBox .warn-row').length,
      a = $('ixNotesLink');
    if (!a) return;
    a.hidden = !n;
    a.textContent = few(n, 'note', 'notes') + ' on Files';
    const part = $('warnBox').closest('[data-view]');
    if (part) part.setAttribute('data-view', RECS.length ? 'files' : 'night events agree nights time files');
  }
  function draw(recs, fusion) {
    RECS = recs || [];
    F = fusion || null;
    moveNotes();
    paint();
  }

  /* The store view writes itself again after each load, and after each of its own buttons. */
  function init() {
    for (const el of doc.querySelectorAll('[data-ev]')) if (el.dataset.ev) html(el, mark(el.dataset.ev));
    for (const id of ['longBody', 'longStoreBar']) if ($(id)) new MutationObserver(() => paintNights()).observe($(id), { childList: true });
    if ($('findAll'))
      $('findAll').addEventListener('click', () => {
        allRows = !allRows;
        foldTable();
      });
    let size = width(1) + '/' + width(2);
    global.addEventListener('resize', () => {
      const now = width(1) + '/' + width(2);
      if (now === size) return;
      size = now;
      paint();
    });
  }
  let queued = false;
  function paintNights() {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      const on = drawNights();
      doc.body.classList.toggle('has-data', on || (RECS.length > 0 && !!F));
      markMadeUp();
    }, 0);
  }
  init();
  function nightOf(f) {
    F = f;
    return readNight();
  }
  global.IntegratorLook = { draw, holes, stops, hourTicks, dots, bars, readNight: nightOf };
})(window);
