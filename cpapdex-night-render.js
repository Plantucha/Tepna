/*
 * cpapdex-night-render.js: the pages of one CPAP night, with cards, time lanes, small charts and tables
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no metric. It reads the night that the analysis made, and it draws the
 * values, the limits and the reasons that the analysis gave. The limit of a card comes from the registry.
 * A stretch with the mask off, or between two sessions, is hatched and never drawn as a value.
 * All lane times are seconds from the start of the first session.
 */
(() => {
  'use strict';
  const fin = Number.isFinite;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const REG = () => window.CpapRegistry;
  const badge = (id) => (REG() && REG().evBadge ? REG().evBadge(id) : '');
  const W = () => window.CpapRender.words;
  const { clock, gaps, create, reasonText } = window.DexTimeline;
  if (!window.evBadge) window.evBadge = badge; // the shared parts ask the page for the evidence mark of an id
  const { tile: rawTile, icon } = window.DexParts;

  const num = (v, d) => (fin(v) ? v.toFixed(d).replace('-', '−') : '—');
  const many = (n, one, more) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
  /* The older cards print a reason with its key. The page prints the words only. */
  const plain = (text) => esc(W().plain(text));
  const reason = (token) => (token ? esc(W().reason(token)) : '');
  const dayText = (t, long) =>
    fin(t) ? new Date(t).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: long ? 'long' : 'short', ...(long ? { year: 'numeric' } : {}) }) : 'no date';
  const spanText = (sec) => (sec < 60 ? many(Math.round(sec), 'second', 'seconds') : sec < 5400 ? `${+(sec / 60).toFixed(1)} min` : `${(sec / 3600).toFixed(1)} h`);

  /** The large-leak limit of the analysis, L/min. The lane draws it and does not count with it. */
  const LEAK_LIMIT = 24;
  /* The keys are the types of the analysis, `eveClassToType` in `cpapdex-dsp.js`. It names a RERA `RE`. */
  const EVENTS = {
    CA: ['Central apnea', 'central apneas', '--purple'],
    OA: ['Obstructive apnea', 'obstructive apneas', '--red'],
    H: ['Hypopnea', 'hypopneas', '--amber'],
    UA: ['Apnea of no type', 'apneas of no type', '--text2'],
    RE: ['RERA', 'RERAs', '--blue']
  };
  const SHORT = { CA: 'Central', OA: 'Obstructive', H: 'Hypopnea', UA: 'No type', RE: 'RERA' };
  const TYPES = Object.keys(EVENTS);
  /* The engine gives a short code. The page shows words. */
  const AGREE = { 'both-low': 'both are low', 'too-few-events': 'too few events', concordant: 'they agree', 'ahi-led': 'AHI is higher', 'odi-led': 'ODI is higher' };
  const WORDS = {
    'mask-off': 'the mask was off',
    'no-session': 'no session at this time',
    'mask-unknown': 'the file does not tell when the mask was on',
    'no-event-file': 'this session has no event file',
    'no-samples': 'no samples',
    'cells-not-placed': 'some samples have no number, so the line has no place in time',
    'no-oximeter': 'no oxygen values in this session',
    'oximeter-silent': 'the oximeter gave no pulse in this time',
    'no-leak-lane': 'this session has no leak values',
    'leak-cadence-unstated': 'the file does not tell the rate of its leak values',
    'leak-cadence-unpaired': 'the leak values do not fit the mask times',
    'no-csl-lane': 'this session has no marks for Cheyne-Stokes breathing'
  };

  // ── the night as lists in seconds ────────────────────────────────────────
  let waits = 0; // the nights that still load, while the page holds one night of them
  let now = null;
  const joined = (list) => {
    const out = [];
    for (const s of list.filter((x) => x.b > x.a).sort((x, y) => x.a - y.a)) {
      const last = out[out.length - 1];
      if (last && s.a - last.b <= 1) last.b = Math.max(last.b, s.b);
      else out.push({ a: s.a, b: s.b });
    }
    return out;
  };
  /** The minutes of one lane: the mean of the samples of each minute, broken where the mask was off. */
  function minutes(s, key, t0) {
    const v = (s._pool || s)[key],
      cell = s.maskOnCellMs,
      spans = s.maskOnSpans;
    if (!Array.isArray(v) && !ArrayBuffer.isView(v)) return { list: [], why: 'no-samples' };
    if (!v.length) return { list: [], why: 'no-samples' };
    if (!Array.isArray(spans) || !(cell > 0)) return { list: [], why: 'mask-unknown' };
    let n = 0;
    for (const m of spans) n += Math.round((m.b - m.a) / cell) + 1;
    if (n !== v.length) return { list: [], why: 'cells-not-placed' };
    const out = [];
    let i = 0;
    const per = Math.max(1, Math.round(60000 / cell));
    for (const m of spans) {
      const end = i + Math.round((m.b - m.a) / cell) + 1;
      for (let k = 0; i < end; k++) {
        const stop = Math.min(end, i + per);
        let sum = 0,
          c = 0;
        const a = m.a + k * per * cell,
          cells = stop - i;
        for (; i < stop; i++)
          if (fin(v[i])) {
            sum += v[i];
            c++;
          }
        out.push({ a: (a - t0) / 1000, b: (a + cells * cell - t0) / 1000, y: c ? sum / c : null });
      }
    }
    return { list: out, why: null };
  }
  function nightOf(night) {
    const all = (night.sessions || []).filter((s) => fin(s.t0Ms) && fin(s.endMs) && s.endMs > s.t0Ms);
    const n = { night, m: night.metrics || {}, sessions: night.sessions || [], placed: all, t0: null, total: 0 };
    n.cross = window.CpapFusion ? window.CpapFusion.cpapCrossMetrics(night) : null;
    n.events = [];
    n.dips = [];
    n.on = [];
    n.ses = [];
    n.leaks = [];
    n.pb = [];
    if (!all.length) return n;
    n.t0 = Math.min(...all.map((s) => s.t0Ms));
    n.total = (Math.max(...all.map((s) => s.endMs)) - n.t0) / 1000;
    const S = (t) => (t - n.t0) / 1000;
    for (const s of all) {
      const span = { a: S(s.t0Ms), b: S(s.endMs), s };
      n.ses.push(span);
      if (Array.isArray(s.maskOnSpans)) for (const m of s.maskOnSpans) n.on.push({ a: S(m.a), b: Math.min(span.b, S(m.b + (s.maskOnCellMs > 0 ? s.maskOnCellMs : 0))) });
      for (const e of s.events || []) if (EVENTS[e.type] && fin(e.tMs)) n.events.push({ a: S(e.tMs), len: fin(e.durSec) ? e.durSec : null, type: e.type });
      const o = s.oximetry;
      if (o && o.available) {
        const o0 = fin(o.t0Ms) ? S(o.t0Ms) : null;
        if (o0 != null)
          for (const e of o.events || [])
            if (!e.artifact && fin(e.startSec))
              n.dips.push({
                a: o0 + e.startSec,
                len: fin(e.duration) ? e.duration : null,
                depth: fin(e.depth) ? e.depth : null,
                low: fin(e.nadirSec) ? Math.round(o0) + Math.round(e.nadirSec) : null,
                end: fin(e.endSec) ? o0 + e.endSec : null
              });
      }
      for (const r of s.leakRuns || []) if (fin(r.onsetSec) && r.durSec > 0) n.leaks.push({ a: span.a + r.onsetSec, b: span.a + r.onsetSec + r.durSec });
      for (const r of s.pbSpans || []) if (fin(r.onsetSec) && r.durSec > 0) n.pb.push({ a: span.a + r.onsetSec, b: span.a + r.onsetSec + r.durSec });
    }
    n.overlap = n.ses.some((x, i) => n.ses.some((y, j) => j > i && y.a < x.b && x.a < y.b));
    n.events.sort((x, y) => x.a - y.a);
    n.dips.sort((x, y) => x.a - y.a);
    n.leaks = joined(n.leaks);
    n.pb = joined(n.pb);
    n.runs = joined(n.on);
    n.wall = joined(n.ses);
    n.maskKnown = all.every((s) => Array.isArray(s.maskOnSpans));
    n.between = gaps(n.wall, n.total, () => 'no-session');
    n.offs = n.maskKnown ? gaps(n.runs, n.total, (t) => (n.wall.some((w) => t >= w.a && t < w.b) ? 'mask-off' : 'no-session')) : n.between;
    n.lane = {};
    return n;
  }
  /** One lane over all sessions. Two sessions that share a time draw the first one. */
  function lane(n, key) {
    if (n.lane[key]) return n.lane[key];
    const list = [],
      absent = [];
    let end = 0;
    for (const x of n.ses) {
      const r = minutes(x.s, key, n.t0);
      if (r.why) absent.push({ a: x.a, b: x.b, reason: r.why });
      for (const c of r.list)
        if (c.a >= end - 1 || !list.length) {
          list.push(c);
          end = c.b;
        }
    }
    return (n.lane[key] = { list, absent });
  }
  /** The series that the analysis keeps for each minute. */
  function series(n, key, field) {
    const id = key + field;
    if (n.lane[id]) return n.lane[id];
    const list = [],
      absent = [];
    let end = 0;
    for (const x of n.ses) {
      const v = x.s[key] || [];
      if (!v.some((q) => fin(q[field]))) absent.push({ a: x.a, b: x.b, reason: key === 'pulseSeries' && !(x.s.oximetry && x.s.oximetry.available) ? 'no-oximeter' : 'no-samples' });
      v.forEach((q, i) => {
        const a = (q.tMs - n.t0) / 1000,
          b = Math.min(x.b, i + 1 < v.length ? Math.min(a + 60, (v[i + 1].tMs - n.t0) / 1000) : a + 60);
        if (a >= end - 1 && b > a) {
          list.push({ a, b, y: fin(q[field]) ? q[field] : null });
          end = b;
        }
      });
    }
    return (n.lane[id] = { list, absent });
  }

  // ── lanes ────────────────────────────────────────────────────────────────
  const up = (v, step) => Math.ceil(v / step - 1e-9) * step;
  const extent = (list) => list.reduce((r, c) => (fin(c.y) ? [Math.min(r[0], c.y), Math.max(r[1], c.y)] : r), [Infinity, -Infinity]);
  /** `lo` and `hi` are the usual ends. A value outside them moves the end, so no minute is cut. */
  const scale = (list, lo, hi, step) => {
    const [a, b] = extent(list);
    return a > b ? null : { lo: Math.max(0, Math.min(lo, Math.floor(a / step + 1e-9) * step)), hi: Math.max(hi, up(b, step)) };
  };
  const stepLane = (get, d, lo, hi, step) => (n) => {
    const { list, absent } = get(n);
    const own = list.filter((c) => c.y == null).map((c) => ({ a: c.a, b: c.b, reason: 'no-samples' }));
    return {
      kind: 'step',
      blocks: list.filter((c) => fin(c.y)),
      absent: absent.concat(n.offs, own),
      scale: scale(list, lo, hi, step),
      value: (sec) => {
        const c = list.find((q) => sec >= q.a && sec < q.b);
        return c && fin(c.y) ? num(c.y, d) : null;
      }
    };
  };
  /* "none" is a finding. A time that nobody scored is no finding, so there the lane gives its reason. */
  const NONE = 'none';
  const inside = (spans, sec) => spans.some((g) => sec >= g.a && sec < g.b);
  /** Marks with a size. The word carries the size, and `sized` gives the mark its height after each drawing. */
  const markLane = (get, word, absent, text) => (n) => {
    const list = get(n),
      off = absent(n);
    return {
      kind: 'text',
      blocks: list.map((e) => ({ a: e.a, b: e.a + (fin(e.len) ? Math.max(0.5, e.len) : 0.5), s: word(e) })),
      absent: off,
      value: (sec) => {
        const e = list.filter((q) => q.a <= sec).at(-1);
        return e ? text(e, n) : inside(off, sec) ? null : NONE;
      },
      none: NONE
    };
  };
  /** `unread` gives the sessions that have no such recording. A night of only these has no value, and never "none". */
  const runLane = (get, word, unread) => (n) => {
    const list = get(n),
      gone = unread(n),
      sum = list.reduce((s, r) => s + r.b - r.a, 0);
    return {
      kind: 'text',
      blocks: list.map((r) => ({ a: r.a, b: r.b, s: `${word}, ${spanText(r.b - r.a)}` })),
      absent: gone.concat(n.offs),
      value: (sec) => (list.length ? `${many(list.length, 'time', 'times')}, ${spanText(sum)}` : inside(gone, sec) || gone.length === n.ses.length ? null : NONE),
      none: NONE
    };
  };
  const noPb = (n) => n.ses.filter((x) => !(x.s.metrics && x.s.metrics.pbObserved)).map((x) => ({ a: x.a, b: x.b, reason: 'no-csl-lane' }));
  const noLeak = (n) => n.ses.filter((x) => x.s.leakRuns == null).map((x) => ({ a: x.a, b: x.b, reason: x.s.leakRunsReason || 'no-leak-lane' }));
  /* An event can come while the mask is off, so only a time with no session, or no event file, is without marks. */
  const noEvents = (n) => n.between.concat(n.ses.filter((x) => x.s.nEvents == null).map((x) => ({ a: x.a, b: x.b, reason: 'no-event-file' })));
  /** The times with no pulse from the oximeter. The pulse that the analysis keeps for each minute
      is the sign of when it read. A session with no pulse at all cannot tell, and it gives no such time. */
  function silent(n) {
    if (n.silent) return n.silent;
    const out = [];
    for (const x of n.ses) {
      const on = (x.s.pulseSeries || []).filter((q) => fin(q.bpm)).map((q) => ({ a: (q.tMs - n.t0) / 1000, b: (q.tMs - n.t0) / 1000 + 60 }));
      if (!on.length || !(x.s.oximetry && x.s.oximetry.available)) continue;
      let at = x.a;
      for (const r of joined(on).concat({ a: x.b, b: x.b })) {
        if (r.a - at >= 60) out.push({ a: at, b: r.a, reason: 'oximeter-silent' });
        at = Math.max(at, r.b);
      }
    }
    return (n.silent = out);
  }
  const noDips = (n) =>
    silent(n).concat(
      n.between,
      n.ses.filter((x) => !(x.s.oximetry && x.s.oximetry.available)).map((x) => ({ a: x.a, b: x.b, reason: 'no-oximeter' }))
    );
  const at = (n, t) => 'at ' + clock(n.t0, t);
  const oneType = (type) =>
    markLane(
      (n) => n.events.filter((e) => e.type === type),
      (e) => (e.len == null ? EVENTS[type][0] : `${EVENTS[type][0]}, ${e.len} s`),
      noEvents,
      (e, n) => (e.len == null ? at(n, e.a) : `${e.len} s ${at(n, e.a)}`)
    );
  const LANES = {
    ev: {
      name: 'Events',
      ev: 'deviceEvents',
      h: 62,
      to: 'evTl',
      note: 'last before the line',
      make: markLane(
        (n) => n.events,
        (e) => EVENTS[e.type][0],
        noEvents,
        (e, n) => `${SHORT[e.type]} ${at(n, e.a)}`
      )
    },
    CA: { name: 'Central apnea', ev: 'centralIndex', h: 44, note: 'last before the line', make: oneType('CA') },
    OA: { name: 'Obstructive apnea', ev: 'obstructiveIndex', h: 44, note: 'last before the line', make: oneType('OA') },
    H: { name: 'Hypopnea', ev: 'hypopneaIndex', h: 44, note: 'last before the line', make: oneType('H') },
    pb: { name: 'Periodic breathing', ev: 'periodicBreathingPct', h: 30, note: 'in the night', make: runLane((n) => n.pb, 'Periodic breathing', noPb) },
    press: { name: 'Pressure', unit: 'cmH₂O', ev: 'medianPressure', col: 'blue', h: 62, to: 'prTl', note: 'mean of each minute', make: stepLane((n) => lane(n, 'pressureMaskOn'), 1, 4, 14, 2) },
    epap: { name: 'Pressure, breathing out', unit: 'cmH₂O', ev: 'epap95', col: 'purple', h: 56, note: 'mean of each minute', make: stepLane((n) => lane(n, 'epapMaskOn'), 1, 4, 14, 2) },
    leak: { name: 'Leak', unit: 'L/min', ev: 'medianLeak', h: 62, to: 'prTl', note: 'mean of each minute', make: stepLane((n) => lane(n, 'leakMaskOn'), 1, 0, 48, 12) },
    large: { name: 'Large leak', ev: 'largeLeakPct', h: 30, to: 'prTl', note: 'in the night', make: runLane((n) => n.leaks, 'Large leak', noLeak) },
    rr: {
      name: 'Breathing rate',
      unit: '/min',
      ev: 'respRateMedian',
      col: 'purple',
      h: 56,
      to: 'brTl',
      note: 'from the machine',
      make: stepLane((n) => series(n, 'respRateSeries', 'brpm'), 1, 10, 20, 5)
    },
    tv: { name: 'Tidal volume', unit: 'L', ev: 'tidVolMedian', col: 'blue', h: 56, note: 'mean of each minute', make: stepLane((n) => lane(n, 'tvMaskOn'), 2, 0.2, 0.6, 0.2) },
    mv: { name: 'Minute ventilation', unit: 'L/min', ev: 'minVentMedian', h: 56, note: 'mean of each minute', make: stepLane((n) => lane(n, 'mvMaskOn'), 1, 3, 9, 3) },
    fl: { name: 'Flow limitation', ev: 'flowLimMean', col: 'blue', h: 46, note: 'machine scale, 0 to 1', make: stepLane((n) => lane(n, 'flMaskOn'), 2, 0, 0.4, 0.1) },
    sn: { name: 'Snore', ev: 'snorePct', col: 'purple', h: 46, note: 'machine scale, 0 to 5', make: stepLane((n) => lane(n, 'snMaskOn'), 2, 0, 0.6, 0.2) },
    dip: {
      name: 'Oxygen dips',
      ev: 'odi',
      h: 50,
      to: 'oxTl',
      note: 'last before the line',
      make: markLane(
        (n) => n.dips,
        (e) => (e.depth == null ? 'Oxygen dip' : `Oxygen dip, ${e.depth.toFixed(1)} %`),
        noDips,
        (e, n) => (e.depth == null ? at(n, e.a) : `−${e.depth.toFixed(1)} % ${at(n, e.a)}`)
      )
    },
    dlen: {
      name: 'Length of each dip',
      ev: 'odi',
      h: 44,
      note: 'last before the line',
      make: markLane(
        (n) => n.dips,
        (e) => (e.len == null ? 'Oxygen dip' : `Oxygen dip, ${e.len} s`),
        noDips,
        (e, n) => (e.len == null ? at(n, e.a) : `${e.len} s ${at(n, e.a)}`)
      )
    },
    pulse: {
      name: 'Pulse',
      unit: 'bpm',
      ev: 'pulseMedian',
      col: 'purple',
      h: 62,
      to: 'oxTl',
      note: 'mean of each minute',
      make: (n) => ({ ...stepLane((x) => series(x, 'pulseSeries', 'bpm'), 0, 45, 75, 5)(n), absent: silent(n).concat(n.between, series(n, 'pulseSeries', 'bpm').absent) })
    },
    mask: {
      name: 'Mask',
      ev: 'usageHours',
      h: 30,
      to: 'sqTl',
      make: (n) => ({
        kind: 'text',
        blocks: n.maskKnown ? n.runs.map((r) => ({ a: r.a, b: r.b, s: `Mask on, ${spanText(r.b - r.a)}` })) : [],
        absent: n.maskKnown ? n.offs : n.between.concat(n.wall.map((w) => ({ a: w.a, b: w.b, reason: 'mask-unknown' }))),
        value: (sec) => (n.maskKnown && n.runs.some((r) => sec >= r.a && sec < r.b) ? 'on' : null)
      })
    }
  };
  for (const id in LANES) LANES[id].id = id;

  /** The top of a lane of marks, so that the tallest mark stays inside. */
  const topOf = (list, field, base, step) =>
    Math.max(
      base,
      up(
        list.reduce((m, e) => (fin(e[field]) ? Math.max(m, e[field]) : m), 0),
        step
      )
    );
  const tops = (n) => ({
    CA: topOf(n.events, 'len', 30, 10),
    OA: topOf(n.events, 'len', 30, 10),
    H: topOf(n.events, 'len', 30, 10),
    dip: topOf(n.dips, 'depth', 10, 5),
    dlen: topOf(n.dips, 'len', 40, 20)
  });
  const UNIT = { CA: ' s', OA: ' s', H: ' s', dip: ' %', dlen: ' s' };
  const leakTop = (n) => {
    const s = scale(lane(n, 'leakMaskOn').list, 0, 48, 12);
    return s && s.hi;
  };
  /** After each drawing: the height of each mark, the ends of its axis, and the leak limit at its place on the scale. */
  function finish(host) {
    if (!now) return;
    const T = tops(now);
    for (const id in T)
      for (const row of host.querySelectorAll(`[data-lane="${id}"]`)) {
        for (const w of row.querySelectorAll('.tl-word')) {
          const m = /, ([\d.]+) [s%]$/.exec(w.title);
          w.style.height = m ? Math.min(100, (100 * +m[1]) / T[id]) + '%' : '8%';
        }
        const y = row.querySelector('.tl-y');
        if (y && !y.childElementCount && row.querySelector('.tl-word'))
          for (const [c, t] of [
            ['t', T[id] + UNIT[id]],
            ['b', '0']
          ]) {
            const s = document.createElement('span');
            s.className = c;
            s.textContent = t;
            y.append(s);
          }
      }
    const top = leakTop(now);
    host.classList.toggle('cx-limit', top != null);
    if (top != null) host.style.setProperty('--cx-limit', (100 * LEAK_LIMIT) / top + '%');
    host.classList.toggle(
      'cx-four',
      now.events.some((e) => e.type === 'UA' || e.type === 'RE')
    );
  }

  // ── the time lines: one selected time on all pages ───────────────────────
  const SPANS = [
    [null, 'Night'],
    [3600, '1 h'],
    [600, '10 min']
  ];
  const HOW = 'Left: the value at the blue line. <span class="cx-screen">Drag to move the line.</span>';
  let syncing = false;
  function keyOf(n, ids) {
    const out = [];
    const has = (k) => ids.includes(k);
    if (has('ev'))
      for (const t of TYPES) if (n.events.some((e) => e.type === t)) out.push(`<i class="cx-key" style="background:var(${EVENTS[t][2]})"></i>${t === 'RE' ? 'RERA' : EVENTS[t][0].toLowerCase()}`);
    if (has('leak') && leakTop(n) != null) out.push(`<i class="cx-dash"></i>large leak limit, ${LEAK_LIMIT} L/min`);
    if (has('CA') || has('dlen')) out.push('Height of a mark: its length in seconds');
    if (has('dip')) out.push('Height of an oxygen dip: its depth in %');
    return out.map((t) => `<span>${t}</span>`).join('');
  }
  function line(el, id, ids, event, events, how) {
    const opts = {
      el,
      id,
      lanes: ids.map((k) => LANES[k]),
      lane: (def) => def.make(now),
      words: WORDS,
      absentText: 'no value here: the mask was off, no session ran, or the files have no such recording',
      how: how || HOW,
      spans: SPANS,
      events: () => events(now),
      onTime: (sec, quiet) => {
        if (syncing) return;
        syncing = true;
        for (const t of TLS) if (t.id !== id) t.tl.setTime(sec, quiet);
        syncing = false;
      }
    };
    Object.defineProperty(opts, 'key', { get: () => (now ? keyOf(now, ids) : '') });
    const host = $(el);
    const drawn = () => {
      for (const [k, t] of [
        ['Prev', '◂ ' + event],
        ['Next', event + ' ▸']
      ]) {
        const b = $(id + k);
        if (b && b.textContent !== t) b.textContent = t;
      }
      finish(host);
    };
    if (host && typeof MutationObserver === 'function') new MutationObserver(drawn).observe(host, { childList: true });
    return { el, id, tl: create(opts) };
  }
  const starts = (list) => list.map((x) => x.a);
  const TLS = [
    line('nightTl', 'tl', ['ev', 'press', 'leak', 'rr', 'dip', 'mask'], 'Event', (n) => starts(n.events), HOW + ' <span class="cx-screen">Click a lane to open its page at that time.</span>'),
    line('evTl', 'et', ['CA', 'OA', 'H', 'pb', 'dip', 'mask'], 'Event', (n) => starts(n.events.filter((e) => e.type !== 'RE'))),
    line('prTl', 'pt', ['press', 'epap', 'leak', 'large', 'ev', 'mask'], 'Large leak', (n) => starts(n.leaks)),
    line('brTl', 'bt', ['rr', 'tv', 'mv', 'fl', 'sn', 'mask'], 'Mask off', (n) => starts(n.offs)),
    line('oxTl', 'ot', ['dip', 'dlen', 'pulse', 'ev', 'mask'], 'Dip', (n) => starts(n.dips)),
    line('sqTl', 'qt', ['mask', 'leak', 'large', 'rr', 'pulse', 'ev'], 'Mask off', (n) => starts(n.offs))
  ];

  // ── cards ────────────────────────────────────────────────────────────────
  const STATE = { ok: ['ok', 'in range'], warn: ['mid', 'watch'], bad: ['low', 'out of range'] };
  const tier = (id) => {
    const R = REG(),
      M = window.MetricRegistry,
      e = R && R.REGISTRY[id];
    const t = e && M && M.depthToTier ? M.depthToTier(e.depth) : null;
    return t ? ` data-tier="${t}"` : '';
  };
  /** One number card. `v` is a finite number, or null with its reason in `why`. The state and the limit come from the registry. */
  function tile(id, ic, name, v, d, unit, sub, why) {
    const R = REG(),
      has = fin(v),
      st = has ? STATE[R.bandOf(id, v)] : null,
      lim = has && st ? R.normalOf(id) : null;
    const text = [st ? `<b class="cx-st ${st[0]}">${st[1]}</b>${lim ? ` limit ${esc(lim)}` : ''}` : '', has ? sub || '' : why ? why : 'no value in this night'].filter(Boolean).join(' · ');
    return rawTile(ic, name, id, has ? R.fmtBand(id, v, d).replace('-', '−') : '—', unit, text).replace('<div class="ov-tile"', `<div class="ov-tile"${tier(id)}`);
  }
  const textTile = (id, ic, name, v, unit, sub) => rawTile(ic, name, id, v, unit, sub).replace('<div class="ov-tile"', `<div class="ov-tile"${tier(id)}`);
  const tiles = (...list) => `<div class="ov-tiles n${list.filter(Boolean).length}">${list.filter(Boolean).join('')}</div>`;
  const leakSub = (n) => esc(W().leakPopulation(n.night) || '');
  const leakWhy = (n) => (n.m.leakReason ? plain(W().leakReason(n.m)) : 'no leak value in this night');
  const T = {
    ahi: (n) => tile('residualAHI', 'wave', 'Residual AHI', n.m.residualAHI, 2, '/hr', plain(W().ahiSub(n.m, n.night)), reason(n.m.residualAHIReason)),
    use: (n) => {
      const rec = fin(n.night.therapyHours) ? `${badge('recordedHours')}${num(n.night.therapyHours, 2)} h recorded` : '';
      return tile(
        'usageHours',
        'clock',
        'Usage Hours',
        n.m.usageReason ? null : n.m.usageHours,
        2,
        'hr',
        [many(n.night.nSessions, 'session', 'sessions'), rec].filter(Boolean).join(', '),
        [reason(n.m.usageReason), rec].filter(Boolean).join(' · ')
      );
    },
    med: (n, sub) => tile('medianPressure', 'bars', 'Median Pressure', n.m.medianPressure, 1, 'cmH₂O', sub || 'with the mask on', reason(W().pressureReason(n.m))),
    large: (n) => tile('largeLeakPct', 'bell', 'Large Leak', n.m.largeLeakPct, 1, '%', `time above ${LEAK_LIMIT} L/min · ${leakSub(n)}`, leakWhy(n)),
    odi: (n) => {
      const c = n.cross;
      return tile('odi', 'heart', 'ODI (3%)', c && c.oximetryAvailable ? c.odi : null, 2, '/hr', 'dips of 3 % or more, from the oximeter of the machine', plain(W().odiSub(n.night)));
    }
  };
  const entry = (v, text, id, to) => `<li><a href="#${to}"><b>${v}</b> ${text} ${badge(id)}</a></li>`;
  const noteList = (title, list) => (list.filter(Boolean).length ? `<h3>${title}</h3><ul>${list.filter(Boolean).join('')}</ul>` : '');
  const typeCount = (n, t, id, always) => {
    const c = n.events.filter((e) => e.type === t).length;
    return (always || c) && entry(c, c === 1 ? EVENTS[t][0].toLowerCase() : EVENTS[t][1], id, 'evTl');
  };

  // ── small charts: the bars are boxes of the page, so the words keep their size on a phone and on paper ──
  const pc = (f) => (f * 100).toFixed(2) + '%';
  const cardH = (ic, title, note, id) => `<div class="card-h">${ic ? icon(ic) : ''}${title} ${id ? badge(id) : ''}${note ? ` <span class="st-note">${note}</span>` : ''}</div>`;
  const card = (ic, title, note, id, body) => `<div class="card cx-card">${cardH(ic, title, note, id)}${body}</div>`;
  const noCard = (ic, title, id, why) => card(ic, title, '', id, `<p class="cx-none">— <small>${why}</small></p>`);
  /** The first step of 1, 2, 5, 10 … that cuts `max` into 4 parts or fewer. */
  function stepOf(max) {
    let s = 10 ** Math.floor(Math.log10(max || 1));
    if (s * 4 < max) for (const k of [2, 2.5, 2]) if (s * 4 < max) s *= k;
    return s;
  }
  const roof = (max) => {
    const s = stepOf(max);
    return Math.max(s, up(max, s));
  };
  function yTicks(max) {
    const s = stepOf(max),
      out = [];
    for (let v = 0; v <= max * 1.0001; v += s) out.push([v / max, String(+v.toFixed(6))]);
    return out;
  }
  function frame(o) {
    const yl = o.y.map(([f, t]) => `<span style="bottom:${pc(f)}">${t}</span>`).join(''),
      gl = o.y.map(([f]) => `<i style="bottom:${pc(f)}"></i>`).join(''),
      xl = o.x.map(([f, t], i) => `<span${i % 2 ? ' class="odd"' : ''} style="left:${pc(f)}">${t}</span>`).join('');
    return `<div class="cx-fr" role="img" aria-label="${esc(o.label)}"><div class="cx-fy">${yl}</div><div class="cx-fp">${gl}${o.body}</div><div class="cx-fx">${xl}</div></div>${[]
      .concat(o.foot)
      .filter(Boolean)
      .map((t) => `<p class="cx-fn">${t}</p>`)
      .join('')}`;
  }
  /** One bar for each item: { l, v, t, col, tip }. An absent value shows a dash and no bar. */
  function barChart(o) {
    const max = roof(Math.max(0, ...[o.limit, o.least, ...o.items.map((q) => q.v)].filter(fin))),
      w = 1 / o.items.length,
      dense = o.items.length > 14,
      every = Math.max(1, Math.ceil(o.items.length / 9));
    const body = o.items
      .map((q, i) => {
        const box = `left:${pc(i * w)};width:${pc(w)}`;
        if (!fin(q.v)) return `<b class="cx-no" style="${box}" title="${esc(q.l)}: no value"><u>—</u></b>`;
        return `<b class="${q.col || ''}" style="${box};height:${pc(q.v / max)}" title="${esc(q.l)}: ${q.t}">${dense ? '' : `<u>${q.t}</u>`}</b>`;
      })
      .join('');
    const lim = fin(o.limit) ? `<i class="cx-lim" style="bottom:${pc(o.limit / max)}"></i>` : '';
    return frame({ label: o.label, y: yTicks(max), x: o.items.map((q, i) => [(i + 0.5) * w, q.l]).filter((_q, i) => i % every === 0), body: body + lim, foot: o.foot });
  }
  function bins(values, width, lo, limit) {
    const out = [];
    for (const v of values) {
      const i = Math.max(0, Math.min(limit - 1, Math.floor((v - lo) / width + 1e-9)));
      while (out.length <= i) out.push(0);
      out[i]++;
    }
    return out;
  }
  function histogram(o) {
    if (!o.values.length) return '';
    const start = o.lo != null ? o.lo : Math.floor(o.values.reduce((m, v) => Math.min(m, v), Infinity) / o.width + 1e-9) * o.width,
      list = bins(o.values, o.width, start, o.limit),
      max = roof(Math.max(...list)),
      w = 1 / list.length,
      d = fin(o.d) ? o.d : 0,
      open = o.values.some((v) => v >= start + o.limit * o.width),
      every = Math.max(1, Math.ceil(list.length / 10)),
      x = [];
    const name = (i) => (open && i === o.limit - 1 ? `${(start + i * o.width).toFixed(d)} or more` : `${(start + i * o.width).toFixed(d)} to ${(start + (i + 1) * o.width).toFixed(d)}`);
    for (let i = 0; i <= list.length; i += every) x.push([i * w, open && i === list.length ? 'more' : (start + i * o.width).toFixed(d)]);
    return frame({
      label: o.title,
      y: yTicks(max),
      x,
      body: list
        .map((n, i) => (n ? `<b class="${o.col || ''}" style="left:${pc(i * w)};width:${pc(w)};height:${pc(n / max)}" title="${name(i)} ${o.unit}: ${many(n, o.one, o.more)}"></b>` : ''))
        .join(''),
      foot: o.foot
    });
  }
  const minuteChart = (ic, title, id, list, o) => {
    const values = list.filter((c) => fin(c.y)).map((c) => c.y);
    return values.length
      ? card(ic, title, `minutes with the mask on · ${o.unit}`, id, histogram({ title, values, one: 'minute', more: 'minutes', limit: 40, ...o }))
      : noCard(ic, title, id, o.why || 'no minute with a value and a place in time');
  };
  const BAND = { ok: 'c-green', warn: 'c-amber', bad: 'c-red' };
  /* A night below the limit of its mask-on time has the color of its card. A night inside the limit keeps the color of the series. */
  const BELOW = { warn: BAND.warn, bad: BAND.bad };
  const reras = (night) => night.sessions.reduce((c, s) => c + (s.events || []).filter((e) => e.type === 'RE').length, 0);
  /** What the count of an hour leaves out or adds. `B` holds the counts of one night, or of many. */
  const hourNotes = (B) => [
    B.reras ? `${badge('reraIndex')} ${many(B.reras, 'RERA is', 'RERAs are')} not in the AHI, so no ${B.cell || 'bar'} shows ${B.reras === 1 ? 'it' : 'them'}.` : '',
    B.offMask ? `${badge('offMaskEvents')} ${many(B.offMask, 'event', 'events')} came with the mask off. The index does not count ${B.offMask === 1 ? 'it' : 'them'}.` : '',
    B.outside ? `${many(B.outside, 'event', 'events')} came outside the hours of this chart.` : '',
    B.untimed ? `${many(B.untimed, 'event has', 'events have')} no time, so no ${B.cell || 'bar'} shows ${B.untimed === 1 ? 'it' : 'them'}.` : ''
  ];
  /** The hours come from the function that draws the older chart, so both count the same events. */
  function eventsByHour(n) {
    const B = window.CpapRender.ahiByHourBuckets(n.night);
    if (n.sessions.length && n.sessions.every((s) => s.nEvents == null)) return noCard('bars', 'Events in Each Hour', 'deviceEvents', reason('no-eve-lane'));
    const full = window.CpapRender.FULL_HOUR_MIN;
    const items = B.buckets.map((v, i) => {
      const off = B.coveredMin && B.coveredMin[i] === 0,
        unscored = !off && B.scoredMin && B.scoredMin[i] === 0;
      const known = B.scoredMin && B.scoredMin[i] >= full;
      return { l: fin(n.t0) ? clock(n.t0, i * 3600) : 'h' + (i + 1), v: off || unscored ? null : v, t: String(v), col: (known && BAND[REG().bandOf('residualAHI', v)]) || 'c-gray' };
    });
    return card(
      'bars',
      'Events in Each Hour',
      'from the start of the night',
      'deviceEvents',
      barChart({
        label: 'Events in each hour of the night',
        items,
        least: 4,
        foot: [
          'Green below 5, amber 5 to 15, red 15 or more, limits for adults. <span class="dx-screen">Gray</span><span class="dx-on-paper">Outline</span>: no full hour of mask-on time.',
          ...hourNotes({ ...B, reras: reras(n.night) })
        ]
      })
    );
  }
  function dipsByHour(n) {
    if (!(n.cross && n.cross.oximetryAvailable)) return noCard('bars', 'Dips in Each Hour', 'odi', plain(W().odiSub(n.night)));
    if (!(n.total > 0)) return noCard('bars', 'Dips in Each Hour', 'odi', 'the file has no start time');
    const items = [];
    const oxi = joined(n.ses.filter((x) => x.s.oximetry && x.s.oximetry.available)),
      off = joined(silent(n));
    const share = (list, a, b) => list.reduce((s, x) => s + Math.max(0, Math.min(b, x.b) - Math.max(a, x.a)), 0);
    for (let a = 0; a < n.total; a += 3600) {
      const b = Math.min(n.total, a + 3600);
      const found = n.dips.filter((e) => e.a >= a && e.a < a + 3600).length,
        read = share(oxi, a, b) - share(off, a, b);
      const part = b - a - read >= 60;
      items.push({ l: clock(n.t0, a), v: found || read >= Math.min(60, b - a) ? found : null, col: part ? 'c-gray' : 'c-blue', part });
    }
    for (const q of items) q.t = String(q.v);
    return card(
      'bars',
      'Dips in Each Hour',
      'from the start of the night',
      'odi',
      barChart({
        label: 'Oxygen dips in each hour',
        items,
        least: 4,
        foot: [
          'The last hour can hold less time.',
          items.some((q) => q.part && q.v != null) ? 'Gray: no pulse from the oximeter in a part of this hour, so the count can be too low.' : '',
          items.some((q) => q.v == null) ? '— no pulse from the oximeter in this hour' : ''
        ]
      })
    );
  }

  // ── the signals around each dip ──────────────────────────────────────────
  /** One signal of the oximeters by second of the night. A value outside the limits of the analysis is absent. */
  function bySecond(n, key, lo, hi) {
    const out = new Array(Math.ceil(n.total)).fill(null);
    for (const x of n.ses) {
      const o = x.s.oximetry,
        raw = x.s._sa2Raw,
        v = raw && raw[key];
      if (!v || !(o && o.available) || !fin(o.t0Ms)) continue;
      const from = Math.round((o.t0Ms - n.t0) / 1000);
      for (let s = 0; s < raw.sec; s++) {
        const q = v[Math.floor((s * v.length) / raw.sec + 1e-6)];
        if (from + s >= 0 && from + s < out.length && q >= lo && q <= hi) out[from + s] = q;
      }
    }
    return out;
  }
  function aroundDips(n) {
    const title = 'Around Each Oxygen Dip',
      no = (why) => noCard('heart', title, 'odi', why),
      read = n.sessions.filter((s) => s.oximetry && s.oximetry.available),
      D = window.CpapDsp;
    if (!read.length) return no(plain(W().odiSub(n.night)));
    if (!(n.total > 0)) return no('the file has no start time');
    if (n.overlap) return no('two sessions share a time, so one second can have two values');
    if (!read.some((s) => s._sa2Raw)) return no('the page does not hold the value of each second for this night');
    if (!read.some((s) => fin(s.oximetry.t0Ms))) return no('the oximeter file has no start time, so no dip has a place here');
    if (!n.dips.length) return no('no dip of 3 % or more in this night');
    const dips = n.dips.filter((e) => fin(e.low)).sort((a, b) => a.low - b.low);
    if (!dips.length) return no('the result does not hold the time of the lowest oxygen');
    const G = D.SELFGATE,
      r = window.DexAround.around({
        at: dips.map((e) => e.low),
        ends: dips.map((e) => e.end),
        ox: bySecond(n, 'spo2', D.OXI.SPO2_MIN, D.OXI.SPO2_MAX),
        hr: bySecond(n, 'pulse', G.PULSE_MIN, G.PULSE_MAX),
        from: 0,
        to: Math.ceil(n.total),
        seams: []
      });
    return card(
      'heart',
      title,
      'dips of 3 % or more, from the oximeter of the machine',
      'odi',
      window.DexAround.drawAround(r, { measured: badge('spo2Mean'), weak: window.MetricRegistry ? window.MetricRegistry.badge('experimental') : '' })
    );
  }

  // ── all nights ───────────────────────────────────────────────────────────
  const odiOf = (x) => {
    const c = window.CpapFusion ? window.CpapFusion.cpapCrossMetrics(x) : null;
    return c && c.oximetryAvailable && fin(c.odi) ? c.odi : null;
  };
  const TREND = [
    ['residualAHI', 'Residual AHI', 'wave', (x) => x.metrics.residualAHI, 1, '/hr', ''],
    ['usageHours', 'Usage Hours', 'clock', (x) => (x.metrics.usageReason ? null : x.metrics.usageHours), 1, 'h', ''],
    ['largeLeakPct', 'Large Leak', 'bell', (x) => x.metrics.largeLeakPct, 1, '%', 'c-red'],
    ['centralIndex', 'Central Apnea Index', 'pulse', (x) => x.metrics.centralIndex, 1, '/hr', 'c-purple'],
    ['odi', 'ODI (3%)', 'heart', odiOf, 1, '/hr', 'c-blue'],
    ['periodicBreathingPct', 'Periodic Breathing', 'wave', (x) => x.metrics.periodicBreathingPct, 2, '%', 'c-amber']
  ];
  /** The reason of a night that has no value for one of these charts. */
  const TREND_WHY = {
    usageHours: (x) => reason(x.metrics.usageReason),
    largeLeakPct: (x) => leakWhy({ m: x.metrics }),
    odi: (x) => plain(W().odiSub(x)),
    periodicBreathingPct: (x) => reason(x.metrics.periodicBreathingPctReason)
  };
  const whyNot = (id, x) => (TREND_WHY[id] || ((q) => reason(q.metrics[id + 'Reason'] || q.metrics.residualAHIReason)))(x) || 'no value in this night';
  /** One line for each reason, with its nights. A chart has room for a dash and not for the reason. */
  function absentNotes(id, list) {
    const by = new Map();
    for (const x of list) by.set(whyNot(id, x), (by.get(whyNot(id, x)) || []).concat(eveningText(x)));
    return [...by].map(([w, days]) => `— ${days.length > 3 ? `${days.length} nights` : days.join(', ')}: ${w}`);
  }
  const byDate = (nights) =>
    nights
      .filter((x) => x && x.metrics && fin(x.t0Ms))
      .slice()
      .sort((a, b) => a.t0Ms - b.t0Ms);
  /* A late night and the next night can start on one date, so a chart of nights names each by its evening. */
  const eveningText = (x) => dayText(evening(x) * DAY);
  const late = (x) => dayText(x.t0Ms) !== eveningText(x);
  function trendCard(nights, id, last, word) {
    const [, name, ic, get, d, unit, col] = TREND.find((q) => q[0] === id);
    const list = byDate(nights).slice(last ? -14 : 0);
    if (list.length < 2) return noCard(ic, name + (last ? ' of the Last Nights' : ''), id, waits ? 'the other nights still load' : 'needs two nights');
    if (!list.some((x) => fin(get(x)))) return noCard(ic, name + (last ? ' of the Last Nights' : ''), id, 'no night has a value');
    const b = REG().BANDS[id],
      limit = b && fin(b.good) ? b.good : null;
    const items = list.map((x) => ({
      l: eveningText(x),
      v: fin(get(x)) ? get(x) : null,
      t: fin(get(x)) ? REG().fmtBand(id, get(x), d) : '—',
      col: (id === 'usageHours' && BELOW[REG().bandOf(id, get(x))]) || col
    }));
    return card(
      ic,
      name + (last ? ' of the Last Nights' : ''),
      `${unit === '/hr' ? 'in each hour' : unit === 'h' ? 'hours' : 'percent of the time'}${word ? ' · ' + esc(word) : ''}`,
      id,
      barChart({
        label: name + ' of each night',
        items,
        limit,
        foot: [
          limit != null ? `<i class="cx-dash"></i>limit ${esc(REG().normalOf(id))}` : '',
          ...absentNotes(
            id,
            list.filter((x) => !fin(get(x)))
          ),
          list.some(late) ? 'A night that starts between midnight and noon has the date of the day before.' : ''
        ]
      })
    );
  }
  const table = (ic, title, note, head, rows) =>
    `<div class="card cx-card">${cardH(ic, title, note)}<div class="cx-scroll"><table class="cx-t"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows
      .map((r) => `<tr>${r.map((c, i) => (i ? `<td><span class="cx-h">${head[i]}</span>${c}</td>` : `<th scope="row">${c}</th>`)).join('')}</tr>`)
      .join('')}</tbody></table></div></div>`;

  // ── nights as rows ───────────────────────────────────────────────────────
  const DAY = 864e5;
  /** The day of the evening, as the analysis groups its sessions. */
  const evening = (x) => window.CpapDsp.nightKey(x.t0Ms);
  const dayName = (key) => new Date(key * DAY).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  /** One row: the events of each hour from the start of the recording, or the reason that it has none. */
  function hourRow(x, shown) {
    const row = { name: dayName(evening(x)), now: x === shown, total: null, reason: '', cells: [], B: null },
      ahi = x.metrics.residualAHI;
    if (!fin(ahi)) row.reason = `No AHI: ${W().plain(W().reason(x.metrics.residualAHIReason) || 'no value in this night')}.`;
    else row.total = REG().fmtBand('residualAHI', ahi, 1);
    if (row.reason) return row;
    const B = window.CpapRender.ahiByHourBuckets(x);
    if (!B.scoredMin) row.reason = 'The files do not tell when the sessions ran.';
    else if (B.hours > 24) row.reason = 'The recording has more than 24 hours.';
    if (row.reason) return row;
    row.B = { ...B, reras: reras(x) };
    row.cells = B.buckets.map((v, i) => {
      const a = x.t0Ms + i * 36e5,
        ran = x.sessions.some((s) => fin(s.t0Ms) && s.endMs > a && s.t0Ms < a + 36e5);
      return { v, sec: B.scoredMin[i] * 60, why: !ran ? 'no session ran' : B.coveredMin[i] === 0 ? 'the mask was off' : 'the session has no event file' };
    });
    return row;
  }
  /** The events of each hour, 14 days with the shown night. A day with no recording keeps its place. */
  function hoursTable(n, nights) {
    const title = 'Events in Each Hour of the Last Nights',
      list = byDate(nights),
      keys = list.map(evening),
      shown = evening(n.night);
    if (shown == null) return noCard('list', title, 'deviceEvents', 'the night has no date, so it has no place in the table');
    const last = Math.min(Math.max(...keys), Math.max(shown, Math.min(...keys) + 13)),
      rows = [];
    for (let k = last - 13; k <= last; k++) {
      const own = list.filter((_x, i) => keys[i] === k);
      if (own.length) for (const x of own) rows.push(hourRow(x, n.night));
      else if (rows.length) rows.push({ name: dayName(k), total: null, reason: 'Not recorded.', cells: [], B: null });
    }
    const drawn = rows.filter((r) => r.B),
      most = drawn.reduce((m, r) => Math.max(m, r.cells.length), 0);
    if (rows.filter((r) => r.reason !== 'Not recorded.').length < 2) return noCard('list', title, 'deviceEvents', 'no other night in these 14 days, so there is nothing to compare');
    if (!drawn.length) return noCard('list', title, 'deviceEvents', 'no night in these 14 days has events with a time');
    for (const r of drawn) while (r.cells.length < most) r.cells.push({ v: 0, sec: 0, why: 'the recording had ended' });
    const sum = (k) => drawn.reduce((s, r) => s + r.B[k], 0),
      blind = list.filter((x) => keys[list.indexOf(x)] > last - 14 && keys[list.indexOf(x)] <= last && x.sessions.some((s) => !Array.isArray(s.maskOnSpans))).length;
    const foot = [
      'Hour 1 starts with the recording of its night, so it is no hour of the clock. A night has the date of its evening. A night that starts between midnight and noon has the date of the day before. The top of the page and the table of nights give the date of its start.',
      `A dash is not a zero. The last column is the Residual AHI ${badge('residualAHI')}, in events per hour of mask-on time.`,
      blind ? `${many(blind, 'night has', 'nights have')} a session that does not tell when the mask was on. All minutes of that session count there.` : '',
      ...hourNotes({ reras: sum('reras'), offMask: sum('offMask'), outside: sum('outside'), untimed: sum('untimed'), cell: 'cell' })
    ];
    return card(
      'list',
      title,
      'from the start of the recording',
      'deviceEvents',
      window.DexAround.grid({
        cols: Array.from({ length: most }, (_, i) => i + 1),
        rows,
        steps: [3, 6, 9, 12],
        digits: 0,
        unit: 'events',
        one: 'event',
        total: 'AHI',
        head: (h) => `hour ${h}`,
        time: 'with the mask on',
        dash: 'the mask was off, no session ran, or the session has no event file'
      }) +
        foot
          .filter(Boolean)
          .map((t) => `<p class="cx-fn">${t}</p>`)
          .join('')
    );
  }

  // ── the summary: fixed rules, one row for each part ──────────────────────
  const CHIP = { Measured: 't', Estimated: 'b', 'Insufficient evidence': 'a', 'No value': 'a' };
  const chip = (w) => `<span class="cx-w ${CHIP[w]}">${w}</span>`;
  function summary(n) {
    const m = n.m,
      R = REG(),
      f = (id, v, d) => R.fmtBand(id, v, d);
    const off = n.offs.reduce((s, g) => s + g.b - g.a, 0);
    const list = [];
    list.push([
      'Mask time',
      fin(m.usageHours) && !m.usageReason
        ? `The mask was on for ${badge('usageHours')} ${f('usageHours', m.usageHours, 2)} hours${n.maskKnown && n.total && off >= 1 ? `. For ${badge('maskOffMin')} ${spanText(off)} the mask was off, or no session ran` : ''}.`
        : `No mask-on time: ${reason(m.usageReason) || 'no value in this night'}.`,
      fin(m.usageHours) && !m.usageReason ? 'Measured' : 'No value'
    ]);
    list.push([
      'Breathing events',
      fin(m.residualAHI)
        ? `The machine counted ${badge('residualAHI')} ${f('residualAHI', m.residualAHI, 2)} events in each hour. It counts by its own rules.`
        : `No event index: ${reason(m.residualAHIReason) || 'no value in this night'}.`,
      fin(m.residualAHI) ? 'Measured' : 'No value'
    ]);
    list.push([
      'Pressure',
      fin(m.medianPressure)
        ? `Half of the mask-on time is at ${badge('medianPressure')} ${num(m.medianPressure, 1)} cmH₂O or below.`
        : `No pressure: ${reason(W().pressureReason(m)) || 'no value in this night'}.`,
      fin(m.medianPressure) ? 'Measured' : 'No value'
    ]);
    list.push([
      'Leak',
      fin(m.largeLeakPct)
        ? `The leak was above ${LEAK_LIMIT} L/min for ${badge('largeLeakPct')} ${f('largeLeakPct', m.largeLeakPct, 1)} % of the time with a leak value. The machine can miss events in that time.`
        : `No leak value: ${leakWhy(n)}.`,
      fin(m.largeLeakPct) ? 'Measured' : 'No value'
    ]);
    const c = n.cross && n.cross.oximetryAvailable && fin(n.cross.odi);
    list.push([
      'Oxygen',
      c ? `The oxygen value fell ${badge('odi')} ${f('odi', n.cross.odi, 2)} times in each hour by 3 % or more.` : `No oxygen index: ${plain(W().odiSub(n.night))}.`,
      c ? 'Measured' : 'No value'
    ]);
    list.push(['Important limitations', 'The machine scores its own events. It records no brain signal, so this app cannot show sleep, and it gives no diagnosis.', 'Insufficient evidence']);
    return table(
      'list',
      'Measurement Summary',
      'Made from this night by fixed rules',
      ['Part', 'Result', 'State'],
      list.map(([a, b, w]) => [a, b, chip(w)])
    );
  }

  // ── the pages ────────────────────────────────────────────────────────────
  function sessionTable(n) {
    const rows = n.sessions.map((s, i) => [
      'S' + (i + 1) + W().cut(s),
      fin(s.t0Ms) && fin(s.endMs) ? `${clock(s.t0Ms, 0)} – ${clock(s.endMs, 0)}` : 'no time in the file',
      fin(s.usageHours) ? `${badge('usageHours')}${REG().fmtBand('usageHours', s.usageHours, 2)} h` : '— mask-on time not measured',
      esc(s.mode || '—'),
      s.nEvents == null ? 'no event file' : badge('deviceEvents') + s.nEvents,
      fin(s.maskOffMin) ? `${badge('maskOffMin')}${num(s.maskOffMin, 1)} min` : '—'
    ]);
    const notes = (n.night.offMaskGaps || []).map((g) => {
      const pair = `S${g.afterIdx + 1} and S${g.afterIdx + 2}`;
      return g.overlapMin != null
        ? `${pair} overlap by ${badge('sessionOverlapMin')} ${num(g.overlapMin, 1)} min: ${esc(W().overlap(n.night, g))}`
        : g.gapMin != null
          ? `Gap between ${pair}: ${badge('offMaskGapMin')} ${num(g.gapMin, 1)} min.`
          : '';
    });
    return table('clock', 'Sessions', `${n.night.nSessions} in this night`, ['Session', 'Time', 'Mask on', 'Mode', 'Events', 'Mask off inside'], rows).replace(
      /<\/div>$/,
      `${notes
        .filter(Boolean)
        .map((t) => `<p class="cx-fn">${t}</p>`)
        .join('')}</div>`
    );
  }
  const gapMin = (n) => (n.night.offMaskGaps || []).reduce((s, g) => (fin(g.gapMin) ? s + g.gapMin : s), 0);
  const dipCount = (n) => n.cross && n.cross.oximetryAvailable && entry(n.dips.length, n.dips.length === 1 ? 'oxygen dip' : 'oxygen dips', 'odi', 'oxTl');
  const scored = (n) => n.sessions.some((s) => s.nEvents != null);
  /** The link goes to the lane of all events, because the events page has no lane for a RERA. */
  const reraCount = (n) => {
    const c = n.events.filter((e) => e.type === 'RE').length;
    return c > 0 && entry(c, `${c === 1 ? 'RERA' : 'RERAs'}, not in the AHI`, 'reraIndex', 'nightTl');
  };
  function homePage(n, nights) {
    return {
      homeTiles: tiles(T.ahi(n), T.use(n), T.med(n, fin(n.m.p95Pressure) ? `${badge('p95Pressure')}95th percentile ${num(n.m.p95Pressure, 1)}` : ''), T.large(n), T.odi(n)),
      homeCounts: noteList('Counts of this night', [
        scored(n) && typeCount(n, 'CA', 'centralIndex', true),
        scored(n) && typeCount(n, 'OA', 'obstructiveIndex', true),
        scored(n) && typeCount(n, 'H', 'hypopneaIndex', true),
        typeCount(n, 'UA', 'deviceEvents'),
        reraCount(n),
        dipCount(n),
        gapMin(n) > 0 && entry(num(gapMin(n), 0) + ' min', 'between the sessions', 'offMaskGapMin', 'sqTl')
      ]),
      homeCards: eventsByHour(n) + trendCard(nights, 'residualAHI', true),
      homeSes: sessionTable(n),
      homeSum: summary(n)
    };
  }
  function eventsPage(n) {
    const m = n.m,
      min = n.pb.reduce((s, r) => s + r.b - r.a, 0),
      lens = n.events.filter((e) => fin(e.len)).map((e) => e.len),
      c = n.cross,
      rate = (id, ic, name, v, sub, why) => tile(id, ic, name, v, 2, '/hr', sub, reason(why || m.residualAHIReason));
    const agree = [];
    if (c && c.oximetryAvailable && c.concordance)
      agree.push(
        `<b>AHI and ODI${/^both\b/.test(c.concordanceNote || '') ? '' : ': ' + esc(AGREE[c.concordance] || c.concordance)}.</b> Residual AHI ${badge('residualAHI')} ${REG().fmtBand('residualAHI', c.ahi, 2)} /hr and ODI ${badge('odi')} ${REG().fmtBand('odi', c.odi, 2)} /hr. ${esc(c.concordanceNote || '')}`
      );
    else if (c) agree.push(`<b>AHI and ODI.</b> ${esc(W().pairNote(c))}`);
    if (fin(m.largeLeakPct))
      agree.push(
        `<b>Leak and AHI.</b> Large leak in ${badge('largeLeakPct')} ${REG().fmtBand('largeLeakPct', m.largeLeakPct, 2)} % of the time with a leak value. The machine can miss events in that time.`
      );
    return {
      evTiles: tiles(
        T.ahi(n),
        rate('obstructiveIndex', 'pulse', 'Obstructive Index', m.obstructiveIndex, 'airway closed, by the machine'),
        rate('centralIndex', 'pulse', 'Central Apnea Index', m.centralIndex, 'airway open, by the machine'),
        rate('hypopneaIndex', 'pulse', 'Hypopnea Index', m.hypopneaIndex, 'shallow breaths'),
        rate('reraIndex', 'info', 'RERA Index', m.reraIndex, 'effort that ends in an arousal', m.reraIndexReason),
        tile(
          'periodicBreathingPct',
          'wave',
          'Periodic Breathing',
          m.periodicBreathingPct,
          2,
          '%',
          n.pb.length ? `${many(n.pb.length, 'stretch', 'stretches')}, ${spanText(min)}` : noPb(n).length ? 'no stretch in the sessions with these marks' : 'no stretch in this night',
          reason(m.periodicBreathingPctReason)
        )
      ),
      evCounts: noteList('Counts of this night', [
        scored(n) && entry(n.events.length, n.events.length === 1 ? 'scored event' : 'scored events', 'deviceEvents', 'evTl'),
        reraCount(n),
        fin(m.nEventsOffMaskOn) && entry(m.nEventsOffMaskOn, m.nEventsOffMaskOn === 1 ? 'event with the mask off' : 'events with the mask off', 'offMaskEvents', 'evTl'),
        fin(m.nAnnotationsUnknown) && entry(m.nAnnotationsUnknown, m.nAnnotationsUnknown === 1 ? 'unknown mark of the machine' : 'unknown marks of the machine', 'unknownMarks', 'evTl')
      ]),
      evCards:
        eventsByHour(n) +
        (lens.length
          ? card(
              'clock',
              'Events by Length',
              'number of events · seconds',
              'deviceEvents',
              histogram({
                title: 'Events by length',
                values: lens,
                width: 5,
                lo: 10,
                limit: 16,
                unit: 's',
                one: 'event',
                more: 'events',
                col: 'c-purple',
                foot: `The first bar also holds events under 10 s.${n.events.some((e) => e.type === 'RE' && fin(e.len)) ? ' The chart also holds the RERAs, and the AHI does not.' : ''}`
              })
            )
          : noCard('clock', 'Events by Length', 'deviceEvents', 'no event with a length')),
      evMore: card('link', 'Do the Numbers Agree?', '', '', agree.map((t) => `<p class="cx-rd">${t}</p>`).join('') || '<p class="cx-none">— <small>no two numbers to compare</small></p>')
    };
  }
  function strip(n) {
    const m = n.m;
    if (!fin(m.medianPressure) || !fin(m.p95Pressure)) return noCard('bars', 'Pressure on the Range of the Machine', 'medianPressure', reason(W().pressureReason(m)) || 'no pressure in this night');
    const x = (v) => pc(Math.max(0, Math.min(1, (v - 4) / 16)));
    return card(
      'bars',
      'Pressure on the Range of the Machine',
      '4 to 20 cmH₂O',
      'medianPressure',
      `<div class="cx-strip"><b style="left:${x(m.medianPressure)}"><span>P50 ${num(m.medianPressure, 1)}</span></b><b class="below" style="left:${x(m.p95Pressure)}"><span>P95 ${num(m.p95Pressure, 1)}</span></b></div><div class="cx-sx"><span>4 cmH₂O</span><span>20 cmH₂O</span></div><p class="cx-fn">Half of the mask-on time is at P50 or below, and 95 % is at P95 or below.</p>`
    );
  }
  function pressurePage(n) {
    const m = n.m,
      pw = reason(W().pressureReason(m)),
      t = (id, name, v, sub) => tile(id, 'bars', name, v, 1, 'cmH₂O', sub, pw);
    return {
      prTiles:
        tiles(
          T.med(n),
          t('p95Pressure', '95th-%ile Pressure', m.p95Pressure, 'with the mask on'),
          t('pressureRange', 'Pressure Range', m.pressureRange, 'middle half of all pressure, with the change of each breath'),
          t('eprDelta', 'EPR Delta', m.eprDelta, 'lower pressure when you breathe out'),
          t('epap95', '95th-%ile EPAP', m.epap95, 'pressure when you breathe out'),
          t('pressureEnvIqr', 'Pressure Envelope', m.pressureEnvIqr, 'middle half of the 5-minute high values, without the change of each breath')
        ) +
        tiles(
          tile('medianLeak', 'bell', 'Median Leak', m.medianLeak, 1, 'L/min', leakSub(n), leakWhy(n)),
          tile('p95Leak', 'bell', '95th-%ile Leak', m.p95Leak, 1, 'L/min', leakSub(n), leakWhy(n)),
          T.large(n),
          tile('leakCV', 'bell', 'Leak CV', m.leakCV, 1, '%', 'how much the leak varies', leakWhy(n))
        ),
      prCards:
        minuteChart('bars', 'Time at Each Pressure', 'medianPressure', lane(n, 'pressureMaskOn').list, { unit: 'cmH₂O', width: 1, col: 'c-blue', why: fin(m.medianPressure) ? '' : pw }) +
        minuteChart('bell', 'Time at Each Leak', 'medianLeak', lane(n, 'leakMaskOn').list, { unit: 'L/min', width: 6, lo: 0, limit: 12, why: fin(m.medianLeak) ? '' : leakWhy(n) }),
      prMore: strip(n)
    };
  }
  function breathTiles(n) {
    const m = n.m,
      w = W();
    const br = m.breathRate == null ? reason(m.breathRateReason || w.sessionReasons(n.night, 'breathRateReason')) : [w.breathSpan(m), w.flowSignNote(m, false)].filter(Boolean).map(esc).join(' · ');
    return [
      tile('respRateMedian', 'pulse', 'Resp Rate', m.respRateMedian, 1, '/min', 'from the machine', reason(m.respRateReason)),
      tile('breathRate', 'pulse', 'Breath Rate, Flow', m.breathRate, 1, '/min', br || 'counted in the 25 Hz flow', br),
      tile('ieRatio', 'wave', 'I:E Ratio', m.ieRatio, 2, '', esc(w.flowSignNote(m, true) || 'time in against time out'), esc(w.flowSignNote(m, true) || '')),
      tile('tidVolMedian', 'wave', 'Tidal Volume', m.tidVolMedian, 2, 'L', 'one breath', reason(m.tidVolReason)),
      tile('minVentMedian', 'wave', 'Minute Ventilation', m.minVentMedian, 1, 'L/min', 'all breaths of one minute', reason(m.minVentReason)),
      tile('flowLimitedPct', 'info', 'Flow-Limited', m.flowLimitedPct, 1, '%', 'mask-on time above 0.3', reason(m.flowLimReason || w.sessionReasons(n.night, 'flowLimReason'))),
      tile('snorePct', 'bell', 'Snore', m.snorePct, 1, '%', 'mask-on time above 0.2', reason(m.snoreReason || w.sessionReasons(n.night, 'snoreReason')))
    ];
  }
  function breathPage(n) {
    return {
      brTiles: tiles(...breathTiles(n)),
      brCards:
        minuteChart('pulse', 'Time at Each Breathing Rate', 'respRateMedian', series(n, 'respRateSeries', 'brpm').list, { unit: 'breaths in a minute', width: 1, col: 'c-purple' }) +
        minuteChart('wave', 'Time at Each Tidal Volume', 'tidVolMedian', lane(n, 'tvMaskOn').list, { unit: 'liters', width: 0.05, d: 2, col: 'c-blue' })
    };
  }
  const oxiOf = (n) => n.sessions.map((s) => s.oximetry).filter((o) => o && o.available);
  function oxiTiles(n) {
    const lanes = oxiOf(n),
      why = plain(W().odiSub(n.night));
    if (!lanes.length)
      return [
        ['odi', 'ODI (3%)', '/hr'],
        ['t90Pct', 'T90', '%'],
        ['spo2Nadir', 'SpO₂ Nadir', '%'],
        ['spo2Mean', 'Mean SpO₂', '%'],
        ['pulseMedian', 'Pulse', 'bpm']
      ].map(([id, name, u]) => tile(id, id === 'pulseMedian' ? 'pulse' : 'heart', name, null, 0, u, '', why));
    const F = window.CpapFusion,
      many2 = lanes.length > 1,
      pool = many2 && F ? F.poolSpo2(n.night.sessions) : null;
    const one = (id, name, key, d, u, night, sub) => {
      if (!many2 || fin(night)) return tile(id, 'heart', name, many2 ? night : lanes[0][key], d, u, sub, 'no value from the oximeter');
      const t = W().oxiNightVal(lanes, key, d, null);
      return textTile(id, 'heart', name, t.val, u, t.sub || 'no value from the oximeter');
    };
    return [
      T.odi(n),
      one('t90Pct', 'T90', 't90Pct', 2, '%', n.cross && n.cross.t90, 'time below 90 %'),
      one('spo2Nadir', 'SpO₂ Nadir', 'spo2Nadir', 0, '%', pool && pool.nadir.v, 'the lowest value'),
      one('spo2Mean', 'Mean SpO₂', 'spo2Mean', 1, '%', pool && pool.mean.v, many2 ? `over ${lanes.length} sessions` : 'over the session'),
      many2
        ? tile('pulseMedian', 'pulse', 'Pulse', null, 0, 'bpm', '', `no night median from ${lanes.length} session medians`)
        : tile('pulseMedian', 'pulse', 'Pulse', lanes[0].pulseMedian, 0, 'bpm', 'median of the session', 'no measured pulse')
    ];
  }
  function oxygenPage(n, nights) {
    const lanes = oxiOf(n),
      sum = (k) => (lanes.length && lanes.every((o) => fin(o[k])) ? lanes.reduce((s, o) => s + o[k], 0) : null),
      art = sum('artifactCount'),
      lev = sum('levelChangeCount'),
      low = sum('below90Samples'),
      cov = lanes.map((o) => (fin(o.coverage) ? Math.round(o.coverage * 100) + ' %' : '—')).join(' / ');
    return {
      oxTiles: tiles(...oxiTiles(n)),
      oxCounts: noteList('Counts of this night', [
        dipCount(n),
        art != null && entry(art, 'left out as artifact', 'artifactDips', 'oxTl'),
        lev != null && entry(lev, 'left out as a change of level', 'levelChangeDips', 'oxTl'),
        lanes.length && lanes.some((o) => fin(o.coverage)) && entry(cov, `of the time has a value${lanes.length > 1 ? ', by session' : ''}`, 'oxiCoverage', 'oxTl'),
        low != null && entry(low.toLocaleString('en-US'), 'samples below 90 %', 't90Pct', 'oxTl')
      ]),
      oxCards: dipsByHour(n) + trendCard(nights, 'odi', true) + trendCard(nights, 'residualAHI', true),
      oxMore:
        aroundDips(n) +
        '<p class="cx-fn">The time lines show each dip, and the mean pulse of each minute. An export holds no value of each second, so the chart around the dips needs the files of the machine.</p>'
    };
  }
  function nightsPage(n, nights, nowMs) {
    const D = window.CpapDsp,
      list = byDate(nights);
    if (nights.length < 2 || !D.buildLongitudinal)
      return {
        nyTiles: '',
        nyCards: '',
        nyMore: `<div class="card"><p class="cx-none">— <small>${waits ? `Trends need all nights of the load. ${waits} other night${waits === 1 ? ' still loads' : 's still load'}.` : 'Trends need two nights. One night is open. Add nights to see this page.'}</small></p></div>`
      };
    const L = D.buildLongitudinal(nights, nowMs),
      a = L.ahiTrend30d,
      word = (id) => {
        const M = L.crossNight && L.crossNight.metrics && L.crossNight.metrics[id];
        return M && M.n >= 2 && M.trend ? String(M.trend.label).toLowerCase() : '';
      };
    const w = W();
    return {
      nyTiles: tiles(
        textTile(
          'nights',
          'cal',
          'Nights',
          String(nights.length),
          '',
          list.length < nights.length ? `${nights.length - list.length} with no date` : `${dayText(list[0].t0Ms)} – ${dayText(list.at(-1).t0Ms)}`
        ),
        tile('compliancePct', 'check', '30-Day Compliance', L.compliancePct, 0, '%', esc(w.complianceSub(L)), esc(w.complianceSub(L))),
        textTile('usageHours', 'clock', 'Usage Trend, 7 Days', fin(L.usageTrend7d) ? (L.usageTrend7d > 0 ? '+' : '') + num(L.usageTrend7d, 2) : '—', 'h/night', esc(w.usageTrendSub(L))),
        a ? textTile('residualAHI', 'wave', `AHI, ${a.n} Nights`, `${REG().fmtBand('residualAHI', a.mean, 1)} ± ${num(a.sd, 1)}`, '/hr', esc(w.ahiTrendSub(a))) : ''
      ),
      nyCards: TREND.map((t) => trendCard(nights, t[0], false, word(t[0]))).join(''),
      nyMore:
        hoursTable(n, nights) +
        table(
          'list',
          'The Nights',
          'newest first',
          ['Night', 'Mask on', 'Sessions', 'AHI', 'Large leak', 'ODI'],
          list
            .slice()
            .reverse()
            .map((x) => {
              const m = x.metrics,
                o = odiOf(x),
                v = (id, q, d, u) => (fin(q) ? `${badge(id)}${REG().fmtBand(id, q, d)}${u}` : `— <small>${whyNot(id, x)}</small>`);
              return [
                new Date(x.t0Ms).toISOString().slice(0, 10),
                v('usageHours', m.usageReason ? null : m.usageHours, 1, ' h'),
                String(x.nSessions),
                v('residualAHI', m.residualAHI, 1, ' /hr'),
                v('largeLeakPct', m.largeLeakPct, 1, ' %'),
                v('odi', o, 1, ' /hr')
              ];
            })
        )
    };
  }
  /** The recorded time of the sessions in parts. The mask counts as off where the pressure lane has a value of zero.
      A cell with no number is no signal, and a session that does not tell the mask time is unknown. */
  function timeParts(n) {
    const o = { title: 'Recorded Time', label: 'recordedHours', icon: 'list' },
      F = window.DexForms;
    if (n.overlap) return F.absent(o, 'two sessions share a time, so the parts would count it twice');
    const s = { on: 0, off: 0, none: 0, unk: 0 };
    if (!n.sessions.length || !n.sessions.every((x) => fin(x.durMin))) return F.absent(o, 'a session does not tell how long it recorded');
    for (const x of n.sessions) {
      const len = x.durMin * 60,
        sq = x._pool && x._pool.sq,
        lane = sq && sq.lanes && sq.lanes.pressure,
        cell = x.maskOnCellMs > 0 ? x.maskOnCellMs : 0;
      if (!Array.isArray(x.maskOnSpans) || !fin(x.t0Ms) || !lane) {
        s.unk += len;
        continue;
      }
      const on = F.covered(
          x.maskOnSpans.map((m) => ({ a: (m.a - x.t0Ms) / 1000, b: (m.b + cell - x.t0Ms) / 1000 })),
          len
        ),
        rest = len - on;
      s.on += on;
      if (!fin(lane.heldSec) || !fin(lane.declaredSec)) {
        s.unk += rest;
        continue;
      }
      const none = Math.max(0, Math.min(rest, lane.declaredSec - lane.heldSec));
      s.none += none;
      s.off += rest - none;
    }
    /* With no mask time at all, "0 s with the mask on" would be a claim about the mask. */
    if (!(s.on + s.off + s.none > 0)) return F.absent(o, WORDS['mask-unknown']);
    const part = (k, name, label, why) => ({ k, name, sec: s[k], label, why });
    return F.timeBar({
      title: o.title,
      label: o.label,
      icon: o.icon,
      say: 'with the mask on',
      parts: [
        part('on', 'Mask on', 'usageHours'),
        part('off', 'Mask off', 'recordedHours', 'the machine recorded, and the pressure was zero'),
        part('none', 'No signal', 'recordedHours', 'the pressure has no number'),
        part('unk', 'Unknown', 'recordedHours', 'the file does not tell when the mask was on')
      ].filter((p) => p.k !== 'unk' || p.sec > 0),
      cap: 'The time between two sessions is not recorded, so it has no part here.'
    });
  }
  function qualityPage(n, nights) {
    let sq = null;
    try {
      sq = window.CpapDsp.signalQuality(n.night);
    } catch (_e) {
      sq = null; // the older table below states the error
    }
    /* The cells keep their value or their reason, as the table of the sensors prints them. */
    const cell = (k, f) => (sq && sq.channels && sq.channels[k] && sq.channels[k][f]) || null;
    const no = esc(window.CpapDsp.SQ_NO_CENSUS || 'no signal quality in this night');
    /* The export keeps a key before the sentence. The page prints the sentence. */
    const why = (c) => esc(String((c && (c.reason || c.why)) || no).replace(/^[a-z]+(?:-[a-z]+)+: /, ''));
    const share = (ic, name, k, sub) => {
      const c = cell(k, 'coverage');
      return tile('coverage', ic, name, c && c.value, 0, '%', sub || 'of the recorded time has a value', why(c));
    };
    const seal = cell('leak', 'nodeSqi'),
      flat = cell('flow', 'flatline'),
      read = cell('flow', 'epochs');
    const on = [];
    if (n.maskKnown)
      for (let a = 0; a < n.total; a += 3600) {
        const b = a + 3600;
        on.push({ l: clock(n.t0, a), v: n.runs.reduce((s, r) => s + Math.max(0, Math.min(b, r.b) - Math.max(a, r.a)), 0) / 60 });
      }
    for (const q of on) q.t = num(q.v, 0);
    return {
      sqTiles: tiles(
        tile('meanSQI', 'shield', 'Seal Score', seal && seal.value, 3, '', 'seal of the mask, 0 to 1', why(seal)),
        share('wave', 'Mask Airflow Coverage', 'flow'),
        share('bars', 'Pressure Coverage', 'pressure'),
        share('bell', 'Leak Coverage', 'leak'),
        share('heart', 'Oximeter Coverage', 'spo2'),
        tile('sqFlatline', 'wave', 'Flat Runs in the Airflow', flat && flat.value, 2, '%', 'samples in a run of one unchanged value', why(flat)),
        tile('sqEpochs', 'list', 'Sessions Read', read && read.value, 0, '', `of ${n.night.nSessions}, mask airflow`, why(read))
      ),
      sqCards:
        timeParts(n) +
        (on.length
          ? card('bars', 'Mask-on Time of Each Hour', 'minutes of 60', 'usageHours', barChart({ label: 'Mask-on minutes of each hour', items: on, least: 60 }))
          : noCard('bars', 'Mask-on Time of Each Hour', 'usageHours', WORDS['mask-unknown'])) +
        trendCard(nights, 'largeLeakPct', true)
    };
  }
  /** One small line for each lane, on the same time axis. The line breaks where the mask was off. */
  function spark(n, list) {
    const ok = list.filter((c) => fin(c.y));
    if (ok.length < 2 || !(n.total > 0)) return '';
    const [lo, hi] = extent(ok),
      y = (v) => (hi > lo ? 28 - (26 * (v - lo)) / (hi - lo) : 15).toFixed(1);
    let d = '',
      end = null;
    for (const c of ok) {
      d += (end != null && c.a - end <= 1 ? 'L' : 'M') + ((1000 * (c.a + c.b)) / 2 / n.total).toFixed(1) + ' ' + y(c.y);
      end = c.b;
    }
    return `<svg class="cx-spark" viewBox="0 0 1000 30" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg>`;
  }
  function numbersPage(n) {
    const withLine = (html, list) => html.replace(/<\/div>\s*<\/div>\s*$/, spark(n, list) + '</div></div>'),
      L = (k) => lane(n, k).list,
      b = breathTiles(n),
      o = oxiTiles(n);
    return {
      nuTiles: tiles(
        withLine(T.med(n), L('pressureMaskOn')),
        withLine(tile('medianLeak', 'bell', 'Median Leak', n.m.medianLeak, 1, 'L/min', '', leakWhy(n)), L('leakMaskOn')),
        withLine(b[0], series(n, 'respRateSeries', 'brpm').list),
        withLine(b[3], L('tvMaskOn')),
        withLine(b[4], L('mvMaskOn')),
        withLine(b[5], L('flMaskOn')),
        withLine(b[6], L('snMaskOn')),
        withLine(o[4], series(n, 'pulseSeries', 'bpm').list)
      )
    };
  }

  // ── the page as a whole ──────────────────────────────────────────────────
  /* One writer. Each word from a file or an export goes through `esc` before it reaches this line. */
  const put = (id, html) => {
    const el = $(id);
    if (el) el.innerHTML = html;
  };
  const say = (id, t) => {
    const el = $(id);
    if (el) el.textContent = t;
  };
  const PAGES = [homePage, eventsPage, pressurePage, breathPage, oxygenPage, nightsPage, qualityPage, numbersPage];
  const PLACES = [
    'homeTiles',
    'homeCounts',
    'homeCards',
    'homeSes',
    'homeSum',
    'evTiles',
    'evCounts',
    'evCards',
    'evMore',
    'prTiles',
    'prCards',
    'prMore',
    'brTiles',
    'brCards',
    'oxTiles',
    'oxCounts',
    'oxCards',
    'oxMore',
    'nyTiles',
    'nyCards',
    'nyMore',
    'sqTiles',
    'sqCards',
    'nuTiles'
  ];
  function head(n, count) {
    const off = n.between.reduce((s, g) => s + g.b - g.a, 0);
    say('ovNight', dayText(n.night.t0Ms, true));
    say('ovRange', n.total ? `${clock(n.t0, 0)} – ${clock(n.t0, n.total)} (${spanText(n.total)})` : '');
    say('ovCover', off >= 1 ? `${spanText(off)} between the sessions` : '');
    say('cxSideName', count > 1 ? `${count} nights open` : 'Night open');
    say(
      'cxSideInfo',
      `${count > 1 ? 'This is the latest night. ' : waits ? `${waits} other night${waits === 1 ? ' still loads' : 's still load'}. ` : ''}The times come from the clock of the machine.`
    );
  }
  /** `wait` is the number of nights that still load. The page then holds one night of them. */
  function render(night, nights, nowMs, wait) {
    clear();
    if (!night || !$('homeTiles')) return;
    waits = wait > 0 ? wait : 0;
    now = nightOf(night);
    const all = nights && nights.length ? nights : [night];
    document.body.classList.add('has-data');
    now.between = now.between || [];
    now.offs = now.offs || [];
    head(now, all.length);
    for (const page of PAGES) {
      const parts = page(now, all, nowMs);
      for (const id in parts) put(id, parts[id]);
    }
    if (!(now.total > 0)) return;
    const mid = now.events.length ? now.events[Math.floor(now.events.length / 2)].a : now.total / 2;
    for (const t of TLS) t.tl.open({ key: [now.t0, now.total].join('|'), total: now.total, t0Ms: now.t0, sec: mid });
  }
  function clear() {
    now = null;
    waits = 0;
    document.body.classList.remove('has-data');
    delete document.body.dataset.source;
    for (const id of PLACES.concat(
      TLS.map((t) => t.el),
      ['ovNight', 'ovRange', 'ovCover', 'cxSideInfo']
    ))
      say(id, '');
    say('cxSideName', 'Night open');
  }

  /* Paper has no click, so the closed parts open for the print and close again after it. Paper is white, so the print uses the light colors. */
  let opened = [],
    dark = false;
  window.addEventListener('beforeprint', () => {
    opened = [...document.querySelectorAll('main details.how:not([open])')];
    for (const d of opened) d.open = true;
    dark = !document.body.classList.contains('light');
    document.body.classList.add('light');
  });
  window.addEventListener('afterprint', () => {
    for (const d of opened) d.open = false;
    if (dark) document.body.classList.remove('light');
    dark = false;
    opened = [];
  });

  window.CpapNight = {
    render,
    clear,
    nightOf,
    minutes,
    lane,
    series,
    LANES,
    WORDS,
    TYPES,
    LEAK_LIMIT,
    tops,
    bins,
    summary,
    reasonText,
    timeParts,
    bySecond,
    aroundDips,
    hoursTable,
    pages: { homePage, eventsPage, pressurePage, breathPage, oxygenPage, nightsPage, qualityPage, numbersPage }
  };
})();
