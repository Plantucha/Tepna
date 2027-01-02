/*
 * motiondex-night-render.js — the pages of MotionDex: the cards, the time lines, the charts and the tables.
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * It draws the result that motiondex-dsp.js made, or the stored one, and it calculates no measure of the body.
 * A count, a share of time and a bin in a chart are sums over the epochs that the result already holds.
 * A value that is absent shows "—" and its reason. The older cards stay below, in motiondex-render.js.
 */
(() => {
  'use strict';
  const { gaps, at, clock, counts, reasonText, create } = window.DexTimeline;
  const { tile } = window.DexParts;
  const $ = (id) => document.getElementById(id);
  const fin = Number.isFinite;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const badge = (label) => (typeof window.evBadge === 'function' ? window.evBadge(label) : '');
  const UI = () => window.MOTIONUI;
  const CELL = 10; // seconds: the cadence of the effort steps, and a divisor of the 30 s epoch
  const EFF_TOP = 0.04; // g: the top of the effort lane. `floorAt` gives the height of the floor line from it.

  const WORDS = {
    'no-samples': 'no samples',
    'no-chest': 'no chest sensor in these files',
    'no-arm': 'no arm or wrist sensor in these files',
    'no-posture': 'no position in this recording',
    'no-counts': 'no movement counts in this recording',
    'no-activity': 'no movement in the recorded hours',
    'fewer-than-two-days': 'the recording is shorter than two days',
    'no-variance': 'the values do not change',
    'no-covered-window': 'no window has enough samples',
    'no-24h-component': 'no rhythm of 24 h',
    'not-stored': 'not in this export',
    'no-time': 'the file gives no time for it',
    'none-judged': 'the app judged no epoch',
    'rows-out-of-time-order': 'the rows are not in the order of time',
    'low-coverage': 'too few samples in the epoch',
    'constant-magnitude': 'the signal does not change',
    'sensor-off': 'sensor off the body',
    'no-periodicity': 'no periodic signal',
    'slower-period': 'the movement is slower than the measured band',
    'low-confidence': 'the method was not sure of a rate',
    'no-window': 'no full window for a rate here',
    'unit-unknown': 'the unit of the acceleration is unknown',
    'no-acc-rows': 'too few rows of acceleration',
    'mount-unknown': 'the file does not say how the sensor sat on the body',
    'no-known-posture': 'no epoch has a known position',
    'no-covered-epoch': 'no epoch holds a recorded sample',
    'span-below-24h': 'the recording is shorter than 24 h',
    'no-seam-sidecar': 'the seam file is absent',
    'span-below-block': 'the recording is shorter than one block of 30 min',
    'no-complete-block': 'no block of 30 min is complete',
    'clock-seam': 'the clock of the sensor has a step',
    'blanking-run': 'the runs file marks no signal here',
    'counter-lost-time': 'the counter of the sensor lost time',
    'duration-unknown': 'the length of the recording is unknown',
    'axis-stuck': 'an axis of the sensor does not change'
  };
  const why = (code) => reasonText(WORDS, code);
  /* The clock check and the flat-signal check give their reason as developer text. The page says it in plain
     words, and the opened sensor table keeps the long text. The first fragment that the reason holds gives the
     words. A reason that is not in the list prints as it is, so a new one is seen and not lost. */
  const CHECK_WORDS = [
    ['no armband accelerometer stream', 'These files hold no arm acceleration.'],
    ['no chest accelerometer stream', 'These files hold no chest acceleration.'],
    ['no gyroscope stream', 'These files hold no arm rotation.'],
    ['no magnetometer stream', 'These files hold no arm magnetic field.'],
    ['device axis is DRAWN', 'This stream has no clock of its own, so it has no rate.'],
    ['drawn-column', 'This stream has no clock of its own, so it has no rate.'],
    ['UNMEASURED', 'The file does not show whether this stream has its own clock, so it has no rate.'],
    ['clock-apart', 'The two clocks move apart at one place by more than one second. A step of a clock or a long pause does this, so it has no rate.'],
    ['one-clock', 'The file holds one clock only, so it has no rate.'],
    ['no-axis', 'The clocks of this stream were not compared, so it has no rate.'],
    ['no row carried a host stamp', 'The file holds no time of the recording device, so it has no rate.'],
    ['no row was kept', 'The file holds no usable row, so it has no rate.'],
    ['under 3 rows', 'Fewer than three rows hold both clocks, so it has no rate.'],
    ['need ≥3', 'Fewer than three rows hold both clocks, so it has no rate.'],
    ['zero span', 'The clock of the sensor does not move, so it has no rate.'],
    ['device epoch change', 'The clock of the sensor jumped, so it has no rate.'],
    ['implausible', 'The two clocks differ too much to be a pair, so it has no rate.'],
    ['no-rate', 'No two time stamps differ, so a flat signal cannot be found.'],
    ['too-short', 'The stream is too short to look for a flat signal.']
  ];
  const checkWords = (reason) => (CHECK_WORDS.find(([part]) => String(reason || '').includes(part)) || [0, plain(reason)])[1];

  // ── numbers and words ────────────────────────────────────────────────────
  const num = (v, d) => (fin(v) ? v.toFixed(d).replace('-', '−') : '—');
  const share = (f) => (fin(f) ? (f * 100).toFixed(0) : '—');
  const many = (n, one, more) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
  const spanText = (sec) => (sec < 60 ? many(Math.round(sec), 'second', 'seconds') : sec < 5400 ? `${+(sec / 60).toFixed(1)} min` : `${(sec / 3600).toFixed(1)} h`);
  const POS = { upright: 'Upright', supine: 'Supine', lateral: 'Side', left: 'Side', right: 'Side', side: 'Side', prone: 'Prone', unknown: 'Unknown' };
  const POS_ROWS = [
    ['supine', 'Supine', 'Supine time'],
    ['side', 'Side', 'Lateral time'],
    ['prone', 'Prone', 'Prone time'],
    ['upright', 'Upright', 'Upright time'],
    ['unknown', 'Unknown', 'Unclassified time']
  ];

  // ── the records of one night, on one axis of seconds ─────────────────────
  /** The records of a list with their start and end in seconds. A record with no time is left out. */
  function placed(list, key, len, t0Ms, total) {
    const out = [];
    for (const e of list || []) {
      if (!fin(e[key]) || !fin(t0Ms)) continue;
      const a = Math.max(0, (e[key] - t0Ms) / 1000),
        b = total == null ? a + len : Math.min(total, a + len);
      if (b > a) out.push({ a, b, e });
    }
    return out;
  }
  /** The night of a result. Each list keeps the reason for its absence beside it. */
  function nightOf(r) {
    const pos = r.position || {},
      act = r.activity || {},
      eff = r.effort || {},
      st = r.streams || {};
    const lists = [
      [pos.track, 'tStartMs', pos.epochSec || act.epochSec || 30],
      [act.epochs, 'tStartMs', act.epochSec || 30],
      [eff.series, 'tMs', eff.cadenceSec || CELL],
      [eff.rateSeries, 'tMs', eff.rateEpochSec || 30]
    ];
    let t0 = fin(r.t0Ms) ? r.t0Ms : null;
    if (t0 == null) for (const [l, k] of lists) for (const e of l || []) if (fin(e[k]) && (t0 == null || e[k] < t0)) t0 = e[k];
    let total = fin(r.durSec) && r.durSec > 0 ? r.durSec : null;
    if (total == null) for (const [l, k, len] of lists) for (const x of placed(l, k, len, t0, null)) total = Math.max(total || 0, x.b); // absence-ok: the search for the last end starts at zero
    const [track, epochs, effort, rate] = lists.map(([l, k, len]) => placed(l, k, len, t0, total));
    const none = (list, has, block, word) => (list && list.length ? 'no-time' : r._fromExport && has ? 'not-stored' : block.reason || word);
    const n = {
      r,
      pos,
      act,
      eff,
      st,
      t0,
      total: total || 0, // absence-ok: a record with no length has no time line, and no page prints this number
      track,
      epochs,
      effort,
      rate,
      noTrack: none(pos.track, pos.hasData, pos, 'no-posture'),
      noEpochs: none(act.epochs, act.hasData, act, 'no-counts'),
      noEffort: none(eff.series, eff.hasData, eff, 'no-chest'),
      noRate: none(eff.rateSeries, eff.hasData, eff, eff.respRateReason || 'no-chest')
    };
    n.armOn = st.acc > 10;
    n.chestOn = st.chestAcc > 0 || r.positionStream === 'chestAcc';
    n.chest = n.chestOn ? cells(n, effort.length ? effort : track, (e) => (e.amp !== undefined ? (e.amp == null ? 0 : 2) : posState(e))) : null;
    n.arm = n.armOn ? cells(n, epochs, actState) : null;
    n.both = joined(n.chest, n.arm);
    /* A rate step with a confidence and no rate was recorded: the method was not sure. Only a step with no
       confidence has no samples (the export text of motiondex-dsp.js says the same). A stretch with samples and
       no step is too short for a window of the rate. */
    for (const x of rate) if (x.e.brpm == null && !x.e.reason && x.e.conf != null) x.e = { ...x.e, reason: 'low-confidence' };
    rate.gone = (sec) => (n.chest && n.chest[Math.floor(sec / CELL)] ? 'no-window' : 'no-samples');
    n.holes = runs(n, n.both, (s) => s === 0);
    return n;
  }
  /* What one record says about the samples below it: 2 = there, 0 = none, 1 = too few for the epoch, 3 = there, and
     the app refused the epoch for another reason. */
  const refused = (e) => (e.reason === 'low-coverage' ? 1 : 3);
  const actState = (e) => (e.count != null ? 2 : e.reason && e.reason !== 'no-samples' ? refused(e) : 0);
  const posState = (e) => (e.pos && e.pos !== 'unknown' ? 2 : e.reason === 'no-samples' ? 0 : e.reason && !seenUnknown(e) ? refused(e) : 2);
  const isLow = (s) => s === 1 || s === 3;
  function cells(n, list, state) {
    if (!list.length) return null;
    const out = new Uint8Array(Math.ceil(n.total / CELL));
    for (const x of list) for (let i = Math.round(x.a / CELL); i < Math.min(out.length, Math.ceil(x.b / CELL)); i++) out[i] = state(x.e);
    return out;
  }
  /** Two sensors on one lane: 2 = both give a good signal, 1 = one of them, 3 = samples and no good signal, 0 = none.
      An epoch of 30 s with too few samples does not prove a sample in each step of 10 s. So a step where the other
      sensor has none is a gap (board #31032). */
  function joined(a, b) {
    if (!a || !b) return a || b;
    return a.map((s, i) => {
      const t = b[i];
      if (s === 2 || t === 2) return s === t ? 2 : 1;
      return s + t < 2 ? 0 : 3;
    });
  }
  function runs(n, list, want) {
    const out = [];
    if (list)
      for (let i = 0; i < list.length; i++) {
        if (!want(list[i])) continue;
        const a = i * CELL,
          b = Math.min(n.total, a + CELL),
          last = out[out.length - 1];
        if (last && last.b === a) last.b = b;
        else out.push({ a, b });
      }
    return out;
  }

  // ── the lanes ────────────────────────────────────────────────────────────
  /** The stretches with no value. A record that says why keeps its own words, and a stretch with no record has no samples. */
  function absentOf(list, value, total, none) {
    if (!list.length) return [{ a: 0, b: total, reason: none }];
    const out = [];
    for (const x of list) {
      if (value(x.e) != null) continue;
      const reason = x.e.reason || 'no-samples',
        last = out[out.length - 1];
      if (last && last.reason === reason && x.a - last.b <= 1) last.b = x.b;
      else out.push({ a: x.a, b: x.b, reason });
    }
    return out.concat(gaps(list, total, list.gone || (() => 'no-samples'))).sort((p, q) => p.a - q.a);
  }
  function stepLane(list, value, total, none, d, scale) {
    const blocks = list.filter((x) => fin(value(x.e))).map((x) => ({ a: x.a, b: x.b, y: value(x.e) }));
    return {
      kind: 'step',
      blocks,
      absent: absentOf(list, value, total, none),
      scale: typeof scale === 'function' ? scale(blocks.map((b) => b.y)) : scale,
      value: (sec) => {
        const b = at(blocks, sec);
        return b ? num(b.y, d) : null;
      }
    };
  }
  /** A lane of words. `word` gives null for a record with no value. */
  function wordLane(list, word, total, none) {
    const blocks = list.filter((x) => word(x.e) != null).map((x) => ({ a: x.a, b: x.b, s: word(x.e) }));
    return {
      kind: 'text',
      blocks,
      absent: absentOf(list, word, total, none),
      value: (sec) => {
        const b = at(blocks, sec);
        return b ? b.s : null;
      }
    };
  }
  function bandLane(n, list, none, partly, neither) {
    const gone = list ? runs(n, list, (s) => s === 0) : [{ a: 0, b: n.total }],
      low = runs(n, list, isLow),
      bad = neither ? runs(n, list, (s) => s === 3) : [];
    return {
      kind: 'band',
      low,
      absent: gone.map((g) => ({ ...g, reason: list ? 'no-samples' : none })),
      value: (sec) => (at(gone, sec) ? null : at(bad, sec) ? neither : at(low, sec) ? partly : 'Recorded')
    };
  }
  /** The top of a lane that starts at 0: the first multiple of `step` that holds each value. */
  const topOf = (step) => (ys) => ({ lo: 0, hi: Math.max(step, Math.ceil(ys.reduce((m, y) => Math.max(m, y), 0) / step) * step) });
  /* The sensor recorded these epochs, and the rule found no position. So they are a gray value and not a gap. */
  const seenUnknown = (e) => e.pos === 'unknown' && (!e.reason || e.reason === 'mount-unknown' || e.reason === 'no-posture-label');
  const posWord = (e) => (!e.pos || (e.pos === 'unknown' && !seenUnknown(e)) ? null : POS[e.pos] || null);
  const hasUnknown = (n) => n.track.some((x) => seenUnknown(x.e));
  const LANES = {
    pos: { id: 'pos', name: 'Body position', unit: '', ev: 'Supine time', to: 'bodyTl', h: 66, note: 'device frame', make: (n) => wordLane(n.track, posWord, n.total, n.noTrack) },
    eff: {
      id: 'eff',
      name: 'Effort amplitude',
      unit: 'g',
      ev: 'Effort amplitude',
      to: 'respTl',
      h: 62,
      note: '10 s steps',
      make: (n) =>
        stepLane(
          n.effort,
          (e) => e.amp,
          n.total,
          n.noEffort,
          4,
          () => ({ lo: 0, hi: EFF_TOP })
        )
    },
    rate: {
      id: 'rate',
      name: 'Respiratory rate',
      unit: 'br/min',
      ev: 'Respiratory rate',
      to: 'respTl',
      col: 'blue',
      h: 62,
      note: '30 s steps',
      make: (n) =>
        stepLane(
          n.rate,
          (e) => e.brpm,
          n.total,
          n.noRate,
          1,
          () => ({ lo: 5, hi: 25 })
        )
    },
    conf: {
      id: 'conf',
      name: 'Rate confidence',
      unit: 'of 1',
      ev: 'Rate confidence',
      to: 'respTl',
      col: 'purple',
      h: 50,
      note: '30 s steps',
      make: (n) =>
        stepLane(
          n.rate,
          (e) => e.conf,
          n.total,
          n.noRate,
          2,
          () => ({ lo: 0, hi: 1 })
        )
    },
    pres: {
      id: 'pres',
      name: 'Effort present',
      unit: '',
      ev: 'Effort present',
      to: 'respTl',
      h: 34,
      note: 'at the floor or above it',
      make: (n) => wordLane(n.effort, (e) => (e.present == null ? null : e.present ? 'Yes' : 'No'), n.total, n.noEffort)
    },
    mov: {
      id: 'mov',
      name: 'Activity counts',
      unit: 'in this epoch',
      ev: 'Activity counts',
      to: 'bodyTl',
      col: 'blue',
      h: 54,
      note: '30 s epochs',
      make: (n) => stepLane(n.epochs, (e) => e.count, n.total, n.noEpochs, 1, topOf(20))
    },
    sig: {
      id: 'sig',
      name: 'Signal',
      unit: '',
      ev: 'Coverage',
      to: 'qualityTl',
      h: 30,
      make: (n) => bandLane(n, n.both, 'no-samples', n.chest && n.arm ? 'One sensor' : 'Epoch refused', n.chest && n.arm ? 'No good signal' : '')
    },
    chest: { id: 'chest', name: 'Chest acceleration', unit: '', ev: 'Coverage', to: 'qualityTl', h: 30, make: (n) => bandLane(n, n.chest, n.chestOn ? 'no-time' : 'no-chest', 'Epoch refused') },
    arm: { id: 'arm', name: 'Arm acceleration', unit: '', ev: 'Coverage', to: 'qualityTl', h: 30, make: (n) => bandLane(n, n.arm, n.armOn ? 'no-time' : 'no-arm', 'Epoch refused') }
  };
  const lanes = (...ids) => ids.map((k) => LANES[k]);

  // ── one time line on each page, and one selected time for all of them ────
  let now = null, // the night on the page
    syncing = false;
  /** The times where the position changes. A gap is not a change. */
  function turns(n) {
    const out = [];
    let last = null;
    for (const x of n.track) {
      const w = posWord(x.e);
      if (w == null || w === POS.unknown) continue; // it is not known that the position changed
      if (last != null && w !== last) out.push(x.a);
      last = w;
    }
    return out;
  }
  const HOW = 'Left: the value at the blue line. Drag to move the line.';
  const SPANS = [
    [null, 'Night'],
    [3600, '1 h'],
    [600, '10 min']
  ];
  /** The height of the floor line on the effort lane, in percent. null = the lane has no effort, or the result gives no floor on it. */
  const floorAt = (n) => (fin(n.eff.floorG) && n.eff.floorG <= EFF_TOP && n.effort.some((x) => fin(x.e.amp)) ? (100 * n.eff.floorG) / EFF_TOP : null);
  /** The legend of a time line. It names only what the lanes of this night show. */
  function keyOf(n, ids) {
    const has = (k) => ids.includes(k),
      out = [];
    const cell = n.epochs.length ? n.epochs : n.track;
    const gone = cell.filter((x) => (n.epochs.length ? actState(x.e) : posState(x.e)) === 0).length;
    /* A phone has no room for the words beside the lane of the position, so the key names the colors there. */
    if (has('pos'))
      out.push(
        'Body position:' +
          [
            ['upright', 'Upright'],
            ['supine', 'Supine'],
            ['side', 'Side'],
            ['prone', 'Prone']
          ]
            .map(([k, w]) => ` <i class="mx-dot p-${k}"></i>${w}`)
            .join('')
      );
    if (has('pos') && hasUnknown(n)) out.push('<i class="mx-dot p-unknown"></i>recorded, position unknown');
    if (gone) out.push(`${many(gone, 'epoch of 30 s has', 'epochs of 30 s have')} no samples`);
    const cutE = n.effort.some((x) => x.e.amp > EFF_TOP);
    if (has('eff') && n.effort.length) {
      if (floorAt(n) != null) out.push(`<i class="mx-dash"></i>effort floor, ${n.eff.floorG} g`);
      if (cutE) out.push(`an effort above ${EFF_TOP} g is drawn at ${EFF_TOP} g`);
    }
    const red = ['sig', 'chest', 'arm'].filter((k) => has(k) && (n[k === 'sig' ? 'both' : k] || []).some(isLow));
    if (red.length) {
      const two = red[0] === 'sig' && n.chest && n.arm,
        said = [n.both.includes(1) && 'only one of the two sensors gives a good signal', n.both.includes(3) && 'no sensor gives a good signal'];
      out.push(`<i class="tl-bar low key"></i>${two ? said.filter(Boolean).join(', or ') : 'the app refused the epoch'}`);
    }
    return out.map((t) => `<span${t.startsWith('Body position:') ? ' class="mx-pk"' : ''}>${t}</span>`).join('');
  }
  function line(el, id, ids, event, events, how, more) {
    const opts = {
      el,
      id,
      lanes: lanes(...ids).concat(lanes(...(more || [])).map((l) => ({ ...l, more: true }))),
      lane: (def) => def.make(now),
      words: WORDS,
      absentText: 'no value here',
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
    /* The shared buttons say "Event". Here an event has a name, so each new drawing gets it. */
    const host = $(el);
    const name = () => {
      for (const [k, t] of [
        ['Prev', '◂ ' + event],
        ['Next', event + ' ▸']
      ]) {
        const b = $(id + k);
        if (b && b.textContent !== t) b.textContent = t;
      }
    };
    if (host && typeof MutationObserver === 'function') new MutationObserver(name).observe(host, { childList: true });
    return { el, id, tl: create(opts) };
  }
  const gapStarts = (n) => n.holes.map((g) => g.a);
  const TLS = [
    line('nightTl', 'tl', ['pos', 'eff', 'rate', 'mov', 'sig'], 'Position change', turns, HOW + ' Click a lane to open its page at that time.', ['conf', 'pres']),
    line('bodyTl', 'bt', ['pos', 'mov', 'sig'], 'Position change', turns),
    line('respTl', 'rt', ['rate', 'conf', 'eff', 'pres', 'pos'], 'Position change', turns),
    line('qualityTl', 'qt', ['chest', 'arm', 'conf'], 'Gap', gapStarts)
  ];

  // ── small charts: the bars are boxes of the page, so the words keep their size on a phone and on paper ──
  const pc = (f) => (f * 100).toFixed(2) + '%';
  const cardH = (title, note, label) => `<div class="card-h">${title} ${label ? badge(label) : ''}${note ? ` <span class="st-note">${note}</span>` : ''}</div>`;
  const card = (title, note, label, body) => `<div class="card mx-card">${cardH(title, note, label)}${body}</div>`;
  const noCard = (title, label, reason) => card(title, '', label, `<p class="mx-none">— <small>${reason}</small></p>`);
  /** The first step of 1, 2, 5, 10 … that cuts `max` into 4 parts or fewer. */
  function stepOf(max) {
    let s = 10 ** Math.floor(Math.log10(max || 1));
    if (s * 4 < max) for (const k of [2, 2.5, 2]) if (s * 4 < max) s *= k;
    return s;
  }
  function frame(o) {
    const yl = o.y.map(([f, t]) => `<span style="bottom:${pc(f)}">${t}</span>`).join(''),
      gl = o.y.map(([f]) => `<i style="bottom:${pc(f)}"></i>`).join(''),
      xl = o.x.map(([f, t], i) => `<span${i % 2 ? ' class="odd"' : ''} style="left:${pc(f)}">${t}</span>`).join('');
    return `<div class="mx-fr" role="img" aria-label="${esc(o.label)}"><div class="mx-fy">${yl}</div><div class="mx-fp">${gl}${o.body}</div><div class="mx-fs">${o.strip || ''}</div><div class="mx-fx">${xl}</div></div>${[]
      .concat(o.foot)
      .filter(Boolean)
      .map((t) => `<p class="mx-fn">${t}</p>`)
      .join('')}`;
  }
  function yTicks(max, d) {
    const s = stepOf(max),
      out = [];
    for (let v = 0; v <= max * 1.0001; v += s) out.push([v / max, d ? v.toFixed(d) : String(+v.toFixed(6))]);
    return out;
  }
  const roof = (max) => {
    const s = stepOf(max);
    return Math.max(s, Math.ceil(max / s) * s);
  };
  /** How many values fall in each bin. `lo` is the start of the first bin, and the last bin can hold all values above it. */
  function bins(values, width, lo, limit) {
    const out = [];
    for (const v of values) {
      const i = Math.min(limit - 1, Math.floor((v - lo) / width + 1e-9));
      while (out.length <= i) out.push(0);
      out[i]++;
    }
    return out;
  }
  function histogram(o) {
    const list = bins(o.values, o.width, o.lo, o.limit),
      max = roof(list.reduce((m, n) => Math.max(m, n), 0)),
      W = 1 / list.length,
      d = o.d || 0; // absence-ok: the number of decimals of an axis, not a value
    const open = o.values.some((v) => v >= o.lo + o.limit * o.width);
    const name = (i) => (open && i === o.limit - 1 ? `${(o.lo + i * o.width).toFixed(d)} or more` : `${(o.lo + i * o.width).toFixed(d)} to ${(o.lo + (i + 1) * o.width).toFixed(d)}`);
    const every = Math.max(1, Math.ceil(list.length / 10));
    const x = [];
    for (let i = 0; i <= list.length; i += every) x.push([i * W, open && i === list.length ? 'more' : (o.lo + i * o.width).toFixed(d)]);
    return frame({
      label: o.title,
      y: yTicks(max),
      x,
      body: list.map((n, i) => (n ? `<b class="${o.col}" style="left:${pc(i * W)};width:${pc(W)};height:${pc(n / max)}" title="${name(i)} ${o.unit}: ${many(n, o.one, o.more)}"></b>` : '')).join(''),
      foot: o.foot
    });
  }
  /** The clock hours of the night, each with its own start and end. The first and the last one can be short. */
  function hours(n) {
    const out = [],
      lead = fin(n.t0) ? (((n.t0 / 1000) % 3600) + 3600) % 3600 : 0;
    for (let a = 0; a < n.total; ) {
      const b = Math.min(n.total, a === 0 ? 3600 - lead : a + 3600);
      out.push({ a, b });
      a = b;
    }
    return out;
  }
  function hourFrame(n, o) {
    const list = hours(n),
      every = Math.max(1, Math.ceil(list.length / 9)),
      full = list.filter((h, i) => i && i % every === 0);
    const holes = n.holes.map((g) => `<i title="No samples: ${spanText(g.b - g.a)} from ${clock(n.t0, g.a)}" style="left:${pc(g.a / n.total)};width:${pc((g.b - g.a) / n.total)}"></i>`).join('');
    const ends = [list[0], list[list.length - 1]].filter((h, i, all) => h.b - h.a < 3599 && all.indexOf(h) === i);
    const short =
      ends.length === 2
        ? `The first bar holds ${spanText(ends[0].b - ends[0].a)} and the last bar ${spanText(ends[1].b - ends[1].a)}.`
        : ends.length
          ? `The ${ends[0] === list[0] ? 'first' : 'last'} bar holds ${spanText(ends[0].b - ends[0].a)}.`
          : '';
    return frame({
      label: o.label,
      y: o.y,
      x: full.map((h) => [h.a / n.total, clock(n.t0, h.a)]),
      body: list.map((h) => o.bar(h, `left:${pc(h.a / n.total)};width:${pc((h.b - h.a) / n.total)}`)).join(''),
      strip: holes,
      foot: [o.foot, short, n.holes.length ? '<i class="mx-hole"></i>Below the bars: no samples, at the true time.' : '']
    });
  }
  const inHour = (list, h) => list.filter((x) => x.a >= h.a && x.a < h.b);

  function positionShare(n) {
    const T = 'Time in each position',
      f = n.pos.dwellFrac;
    if (!n.pos.hasData || !f || n.pos.dwellFracReason) return noCard(T, 'Supine time', why(n.pos.dwellFracReason || n.pos.reason || 'no-posture'));
    /* An older record tells left from right. One side alone keeps its share, and two absent sides stay absent. */
    const sides = [f.left, f.right].filter(fin);
    const v = { ...f, side: fin(f.lateral) ? f.lateral : sides.length ? sides.reduce((s, x) => s + x, 0) : null };
    const list = POS_ROWS.filter(([k]) => fin(v[k]) && (k !== 'unknown' || v[k] > 0));
    const minutes = (k) => (fin(n.pos.coveredEpochs) ? ` · ${spanText(v[k] * n.pos.coveredEpochs * (n.pos.epochSec || n.act.epochSec || 30))}` : '');
    return card(
      T,
      `of ${fin(n.pos.coveredEpochs) ? many(n.pos.coveredEpochs, 'recorded epoch', 'recorded epochs') : 'the recorded epochs'}`,
      '',
      `<div class="mx-share">${list.map(([k, w]) => (v[k] > 0 ? `<i class="p-${k}" style="width:${pc(v[k])}" title="${w}: ${share(v[k])} %"></i>` : '')).join('')}</div>` +
        list.map(([k, w, label]) => `<div class="mx-li"><i class="mx-dot p-${k}"></i><span>${w} ${badge(label)}</span><b>${share(v[k])} %<small>${minutes(k)}</small></b></div>`).join('') +
        '<p class="mx-fn">The program does not tell the left side from the right side.</p>'
    );
  }
  function positionHours(n) {
    const T = 'Position in each hour';
    if (!n.track.some((x) => posWord(x.e) != null)) return noCard(T, 'Supine time', why(n.noTrack));
    const keys = ['supine', 'side', 'prone', 'upright', 'unknown'];
    const bar = (h, box) => {
      const got = inHour(n.track, h),
        sum = {};
      for (const x of got) {
        const w = posWord(x.e),
          k = w == null ? 'none' : w === POS.unknown ? 'unknown' : w.toLowerCase();
        sum[k] = (sum[k] || 0) + (x.b - x.a) / 60; // absence-ok: a tally starts at zero minutes
      }
      const tip = keys.concat('none').filter((k) => sum[k]);
      return `<b class="mx-stack" style="${box};height:100%">${tip.map((k) => `<i class="p-${k}" style="height:${pc(sum[k] / 60)}" title="${k === 'none' ? 'No value' : POS[k]}: ${+sum[k].toFixed(1)} min"></i>`).join('')}</b>`;
    };
    return card(
      T,
      'minutes',
      'Supine time',
      hourFrame(n, {
        label: T,
        y: [0, 20, 40, 60].map((v) => [v / 60, v]),
        bar,
        foot:
          POS_ROWS.filter(([k]) => k !== 'unknown' || hasUnknown(n))
            .map(([k, w]) => `<i class="mx-dot p-${k}"></i>${w}`)
            .concat(n.holes.length ? '<i class="mx-dot p-none"></i>no value' : [])
            .join(' ') + '.'
      })
    );
  }
  const judgedOf = (n) => n.epochs.filter((x) => x.e.moving != null);
  /** Why no epoch has a count: the epochs are absent, or the app refused each one. */
  function noCounts(n) {
    if (!n.epochs.length) return n.noEpochs;
    if (n.epochs.some((x) => fin(x.e.count))) return 'not-stored'; // counts with no verdict beside them
    const codes = [...new Set(n.epochs.map((x) => x.e.reason).filter((c) => c && c !== 'no-samples'))],
      whole = n.act.totalCountsReason || n.act.accelStatsReason;
    /* The code of the whole night names no cause when it is the general one, so one shared cause goes first. */
    if (whole && whole !== 'no-covered-epoch') return whole;
    return codes.length === 1 ? codes[0] : codes.length ? 'none-judged' : whole || 'none-judged';
  }
  function movementHours(n) {
    const T = 'Activity counts in each hour',
      list = n.epochs.filter((x) => fin(x.e.count));
    if (!list.length) return noCard(T, 'Activity counts', why(noCounts(n)));
    const sum = (h) => {
      const got = inHour(list, h);
      return got.length ? got.reduce((s, x) => s + x.e.count, 0) : null;
    };
    const max = roof(hours(n).reduce((m, h) => Math.max(m, sum(h) || 0), 0)); // absence-ok: the height of the axis; an hour with no value draws no bar
    return card(
      T,
      'sum of the epochs',
      'Activity counts',
      hourFrame(n, {
        label: T,
        y: yTicks(max),
        bar: (h, box) => {
          const v = sum(h);
          return v == null ? '' : `<b class="c-blue" style="${box};height:${pc(v / max)}" title="From ${clock(n.t0, h.a)}: ${v.toFixed(1)}"></b>`;
        },
        foot: ''
      })
    );
  }
  function movementSizes(n) {
    const T = 'Epochs with movement',
      list = n.epochs.filter((x) => x.e.moving === true && fin(x.e.count)).map((x) => x.e.count);
    if (!judgedOf(n).length) return noCard(T, 'Activity counts', why(noCounts(n)));
    if (!list.length) return card(T, 'by activity count', 'Activity counts', '<p class="mx-none">0 epochs with movement</p>');
    return card(
      T,
      'by activity count',
      'Activity counts',
      histogram({
        title: T,
        values: list,
        width: 10,
        lo: 0,
        limit: 15,
        col: 'c-blue',
        unit: 'counts',
        one: 'epoch',
        more: 'epochs',
        foot: `Number of 30 s epochs for each activity count. ${many(list.length, 'epoch has', 'epochs have')} movement.`
      })
    );
  }
  function rateSizes(n) {
    const T = 'How often each respiratory rate occurs',
      list = n.rate.filter((x) => fin(x.e.brpm)).map((x) => x.e.brpm);
    if (!list.length) return noCard(T, 'Respiratory rate', why(n.eff.respRateReason || n.noRate));
    const lo = Math.max(0, Math.floor(list.reduce((m, v) => Math.min(m, v), Infinity)) - 1);
    return card(
      T,
      '',
      'Respiratory rate',
      histogram({
        title: T,
        values: list,
        width: 1,
        lo,
        limit: 40,
        col: 'c-teal',
        unit: 'br/min',
        one: 'step',
        more: 'steps',
        foot: `Steps of 30 s for each rate, in breaths a minute. ${many(list.length, 'step has', 'steps have')} a rate.`
      })
    );
  }
  function effortSizes(n) {
    const T = 'How often each effort amplitude occurs',
      list = n.effort.filter((x) => fin(x.e.amp)).map((x) => x.e.amp);
    if (!list.length) return noCard(T, 'Effort amplitude', why(n.noEffort));
    return card(
      T,
      '',
      'Effort amplitude',
      histogram({
        title: T,
        values: list,
        width: 0.002,
        lo: 0,
        limit: 11,
        d: 3,
        col: 'c-teal',
        unit: 'g',
        one: 'step',
        more: 'steps',
        foot: `Steps of 10 s for each amplitude, in g. ${many(list.length, 'step has', 'steps have')} an amplitude.`
      })
    );
  }

  // ── the cards of the numbers ─────────────────────────────────────────────
  const tiles = (...list) => `<div class="ov-tiles">${list.join('')}</div>`;
  /* The movement numbers use the arm or wrist sensor when its stream holds more than 10 rows, else the chest sensor. */
  const moveSensor = (n) => (n.armOn ? 'arm or wrist sensor' : n.chestOn ? 'chest sensor' : 'sensor not stated');
  /* A recording with no chest stream says so with the words of the lanes. */
  const noRateWhy = (n) => {
    const t = UI().respAbsenceWhy(n.eff);
    return t === 'no chest ACC' ? why('no-chest') : t;
  };
  const deviceNote = (n) => (n.r.positionStream === 'acc' ? 'from the arm or wrist, not the chest' : 'uncalibrated device frame');
  const T = {
    supine: (n) => {
      const v = n.pos.hasData ? n.pos.supineFrac : null;
      return tile(
        'bed',
        'Supine time',
        'Supine time',
        share(v),
        '%',
        fin(v) ? `of ${fin(n.pos.coveredEpochs) ? many(n.pos.coveredEpochs, 'recorded epoch', 'recorded epochs') : 'the recorded epochs'}<br>${deviceNote(n)}` : esc(UI().supineNote(n.pos, ''))
      );
    },
    immobile: (n) => {
      const v = n.act.hasData ? n.act.immobileFrac : null,
        judged = judgedOf(n),
        still = judged.filter((x) => !x.e.moving).length;
      return tile(
        'moon',
        'Immobile time',
        'Immobile time',
        share(v),
        '%',
        fin(v)
          ? `${judged.length ? `${still.toLocaleString('en-US')} of ${many(judged.length, 'epoch', 'epochs')}` : 'below the movement threshold'}, ${moveSensor(n)}<br>still is not the same as asleep`
          : n.act.hasData && n.act.immobileFracReason
            ? why(n.act.immobileFracReason)
            : esc(UI().actNote(n.act, null, n.act.immobileFracReason, ''))
      );
    },
    index: (n) => {
      const v = n.act.hasData ? n.act.movementIndex : null;
      return tile(
        'pulse',
        'Movement index',
        'Movement index',
        num(v, 2),
        '',
        fin(v) ? `mean count for each ${n.act.epochSec || 30} s epoch<br>${moveSensor(n)}` : esc(UI().actNote(n.act, null, n.act.accelStatsReason, ''))
      );
    },
    total: (n) => {
      const v = n.act.hasData ? n.act.totalCounts : null,
        sum = n.epochs.filter((x) => fin(x.e.count));
      if (fin(v)) return tile('pulse', 'Activity counts', 'Activity counts', num(v, 1), '', `sum of dynamic g over ${many(sum.length, 'epoch', 'epochs')}<br>${moveSensor(n)}`);
      return tile(
        'pulse',
        'Activity counts',
        'Activity counts',
        '—',
        '',
        n.r._fromExport && n.act.hasData && !n.act.totalCountsReason ? why('not-stored') : esc(UI().actNote(n.act, null, n.act.totalCountsReason, ''))
      );
    },
    nonwear: (n) => {
      const v = n.act.hasData ? n.act.nonwearFrac : null;
      return tile(
        'person',
        'Non-wear time',
        'Non-wear time',
        share(v),
        '%',
        fin(v)
          ? `of ${fin(n.act.nonwearBlocksJudged) ? many(n.act.nonwearBlocksJudged, 'judged block', 'judged blocks') : 'the judged blocks'}<br>${moveSensor(n)}`
          : why(n.act.nonwearReason || n.act.reason || 'no-counts')
      );
    },
    rate: (n) => {
      const v = n.eff.hasData ? n.eff.rateBrpm : null;
      return tile(
        'wave',
        'Respiratory rate',
        'Respiratory rate',
        num(v, 1),
        'br/min',
        fin(v) ? `from chest movement, not airflow<br>${esc(UI().respKeptNote(n.eff, ''))}` : esc(noRateWhy(n) || 'no rate in this export')
      );
    },
    effort: (n) => {
      const v = n.eff.hasData ? n.eff.amplitudeG : null;
      return tile(
        'bars',
        'Effort amplitude',
        'Effort amplitude',
        num(v, 4),
        'g',
        fin(v) ? 'RMS of the whole night, 0.1 to 0.6 Hz.<br>Short body movements raise it.' : why(n.r._fromExport && n.eff.hasData ? 'not-stored' : n.noEffort)
      );
    },
    present: (n) => {
      const v = UI().effortPresentPct(n.eff.series),
        k = n.effort.filter((x) => x.e.present != null).length;
      return tile('wave', 'Effort present', 'Effort present', v == null ? '—' : v, '%', v == null ? why(n.noEffort) : `of ${many(k, 'recorded step', 'recorded steps')} of 10 s`);
    },
    coverage: (n) => {
      const v = n.eff.hasData ? n.eff.rateCoverage : null;
      return tile(
        'check',
        'Rate coverage',
        'Rate coverage',
        fin(v) ? num(v * 100, 1) : '—',
        '%',
        fin(v) ? 'of the recorded windows<br>It does not say that the rate is correct.' : why(n.eff.rateCoverageReason || n.eff.respRateReason || n.noRate)
      );
    },
    /* The quality score of a stream. `chest` or `arm` names the stream, and a stream that is absent says so. */
    quality: (n, which) => {
      const chest = which === 'chest',
        name = chest ? 'Chest signal quality' : 'Arm or wrist quality';
      const q = n.r.positionStream === (chest ? 'chestAcc' : 'acc') ? n.r.sqi : !chest && n.armOn ? n.r.sqiActivity : null;
      if (!q) return tile('check', name, 'Signal quality', '—', '', why(chest ? 'no-chest' : 'no-arm'));
      const flags = q.flags && q.flags.length ? q.flags.map(esc).join(', ') : q.flags ? 'clean' : 'the export holds no list of faults';
      return tile('check', name, 'Signal quality', num(q.conf, 2), 'of 1', `${chest ? 'chest' : 'arm or wrist'} acceleration<br>${q.conf == null ? why(q.reason || (q.flags && q.flags[0])) : flags}`);
    },
    span: (n) => {
      const s = UI().mxSpan(n.r.durSec).split(' ');
      return tile('clock', 'Recording span', 'Recording span', s[0], s[1] || '', s[0] === '—' ? why('no-time') : 'first to last kept sample');
    },
    windows: (n) => {
      const c = [n.act.coveredEpochs, n.pos.coveredEpochs],
        v = fin(c[0]) && n.act.hasData ? c[0] : n.pos.hasData ? c[1] : null,
        of = (n.epochs.length || n.track.length) ?? null;
      return tile(
        'grid',
        'Epoch population',
        'Epoch population',
        fin(v) ? v.toLocaleString('en-US') : '—',
        'epochs',
        fin(v) ? `with a value${of ? `, of ${many(of, 'epoch', 'epochs')} of 30 s` : ''}` : why(n.noEpochs)
      );
    },
    seams: (n) => {
      const s = n.r.seams || {};
      return tile('info', 'Seams', 'Recorded seams', fin(s.seams) ? s.seams : '—', '', fin(s.seams) ? 'clock steps that the seam file names' : `unknown: ${why(s.reason || 'no-seam-sidecar')}`);
    }
  };

  // ── rows, tables and the summary ─────────────────────────────────────────
  const entry = (v, text, label, to) => `<li><a href="#${to}"><b>${v}</b> ${text} ${badge(label)}</a></li>`;
  const noteList = (title, list) => (list.filter(Boolean).length ? `<h3>${title}</h3><ul>${list.filter(Boolean).join('')}</ul>` : '');
  const table = (title, note, head, rows) =>
    `<div class="card mx-card">${cardH(title, note)}<div class="mx-scroll"><table class="mx-t"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows
      .map((r) => `<tr>${r.map((c, i) => (i ? `<td><span class="mx-h">${head[i]}</span>${c}</td>` : `<th scope="row">${c}</th>`)).join('')}</tr>`)
      .join('')}</tbody></table></div></div>`;
  const CHIP = { Measured: 't', Estimated: 'b', 'Insufficient evidence': 'a', 'No value': 'a' };
  const chip = (w) => `<span class="mx-w ${CHIP[w]}">${w}</span>`;
  const gapWords = (n, mark = '') => {
    const all = spanText(n.holes.reduce((s, g) => s + g.b - g.a, 0));
    return n.holes.length === 1 ? `one gap of at least ${mark}${all}` : `${mark}${n.holes.length} gaps, at least ${mark}${all} in all`;
  };
  /** A step of the sensor clock in the rows. The seam file is a different check. */
  const clockStep = (n) => [n.act.immobileFracReason, n.act.accelStatsReason, n.act.nonwearReason, n.pos.dwellFracReason].includes('clock-seam');
  function summary(n) {
    const mark = (label) => badge(label) + ' ';
    const list = [],
      few = (n.epochs.length ? n.epochs : n.track).filter((x) => x.e.reason === 'low-coverage').length,
      s = n.r.seams || {};
    /* A gap below 1 min can lie in an epoch that keeps some samples, so the row names that limit (board #31033). */
    const gap = [
      !n.both ? 'The app cannot place the samples in time.' : `The recording has ${n.holes.length ? gapWords(n, mark('Coverage')) : 'no gap of 1 min or more'}.`,
      n.both && few && `${mark('Epoch population')}${many(few, 'epoch has', 'epochs have')} too few samples, so shorter gaps are possible.`,
      clockStep(n) && 'The clock of the sensor has a step in this recording.'
    ]
      .filter(Boolean)
      .join(' ');
    list.push([
      'Recording quality',
      `${gap} ${fin(s.seams) ? `The seam file names ${mark('Recorded seams')}${many(s.seams, 'clock step', 'clock steps')}.` : s.reason === 'no-seam-sidecar' || !s.reason ? 'The seam file is absent, so the app cannot check the arrival times.' : `Seams are unknown: ${why(s.reason)}.`}`,
      n.both ? 'Measured' : 'No value'
    ]);
    const f = n.pos.dwellFrac || {},
      sides = [f.left, f.right].filter(fin);
    const best = [
      ['Supine', f.supine, 'Supine time'],
      ['Side', fin(f.lateral) ? f.lateral : sides.length ? sides.reduce((a, b) => a + b, 0) : null, 'Lateral time'],
      ['Prone', f.prone, 'Prone time'],
      ['Upright', f.upright, 'Upright time']
    ]
      .filter((x) => x[1] > 0)
      .sort((a, b) => b[1] - a[1])[0];
    list.push([
      'Body position',
      best && !n.pos.dwellFracReason
        ? `${best[0]} is the most frequent position: ${mark(best[2])}${share(best[1])} % of the recorded epochs.${f.unknown > 0 ? ` ${mark('Unclassified time')}${share(f.unknown)} % of them have no known position.` : ''}${n.r.positionStream ? ` The position comes from the ${n.r.positionStream === 'acc' ? 'arm or wrist' : 'chest'} sensor.` : ''}`
        : `No position: ${why(n.pos.dwellFracReason || n.pos.reason || 'no-posture')}.`,
      best && !n.pos.dwellFracReason ? 'Estimated' : 'No value'
    ]);
    const rate = n.eff.hasData && fin(n.eff.rateBrpm);
    list.push([
      'Respiration',
      rate ? `The rate of ${mark('Respiratory rate')}${num(n.eff.rateBrpm, 1)} breaths a minute comes from chest movement.` : `No respiratory rate: ${esc(noRateWhy(n) || 'not in this export')}.`,
      rate ? 'Estimated' : 'No value'
    ]);
    const judged = judgedOf(n),
      moving = judged.filter((x) => x.e.moving).length,
      noShare = (judged.length || !n.epochs.length) && n.act.hasData && n.act.immobileFrac == null && n.act.immobileFracReason;
    list.push([
      'Movement',
      noShare
        ? `No share of movement: ${why(noShare)}.`
        : judged.length
          ? `${mark('Activity counts')}${moving.toLocaleString('en-US')} of ${mark('Epoch population')}${many(judged.length, 'epoch', 'epochs')} ${moving === 1 ? 'has' : 'have'} movement. The counts come from the ${moveSensor(n)}.`
          : `No movement counts: ${why(noCounts(n))}.`,
      judged.length && !noShare ? 'Measured' : 'No value'
    ]);
    list.push(['Important limitations', 'This recording does not measure airflow. It cannot count apneas, show sleep or give a diagnosis.', 'Insufficient evidence']);
    return table(
      'Measurement Summary',
      `Made from this ${n.r._fromExport ? 'export' : 'recording'} by fixed rules`,
      ['Part', 'Result', 'State'],
      list.map(([a, b, w]) => [a, b, chip(w)])
    );
  }

  // ── the pages ────────────────────────────────────────────────────────────
  function homePage(n) {
    const v = UI().effortPresentPct(n.eff.series),
      q = n.r.sqiActivity;
    return {
      homeTiles: tiles(T.supine(n), T.immobile(n), T.index(n), T.rate(n), T.quality(n, n.chestOn || !n.armOn ? 'chest' : 'arm')),
      homeCounts: noteList('More of this night', [
        v != null && entry(v + ' %', 'of recorded steps have effort', 'Effort present', 'respTl'),
        fin(n.eff.amplitudeG) && entry(num(n.eff.amplitudeG, 4) + ' g', 'effort amplitude, RMS', 'Effort amplitude', 'respTl'),
        fin(n.act.totalCounts) && entry(num(n.act.totalCounts, 1), `activity counts, ${moveSensor(n)}`, 'Activity counts', 'bodyTl'),
        n.chestOn && n.armOn && q && fin(q.conf) && entry(num(q.conf, 2) + ' of 1', 'arm or wrist signal quality', 'Signal quality', 'qualityTl')
      ]),
      homeCards: positionShare(n) + rateSizes(n) + movementHours(n),
      homeSum: summary(n)
    };
  }
  function bodyPage(n) {
    const a = n.act,
      g = (v, d) => num(v, d) + ' g';
    const day = [
      ['Interdaily stability', a.interdailyStability, 2, '', a.isIvReason],
      ['Intradaily variability', a.intradailyVariability, 2, '', a.isIvReason],
      ['L5 activity', a.l5EnmoG, 4, 'g', a.l5M10Reason],
      ['M10 activity', a.m10EnmoG, 4, 'g', a.l5M10Reason],
      ['Relative amplitude', a.relativeAmplitude, 2, '', a.l5M10Reason],
      ['Cosinor MESOR', a.cosinorMesorG, 4, 'g', a.cosinorReason],
      ['Cosinor amplitude', a.cosinorAmplitudeG, 4, 'g', a.cosinorReason],
      ['Cosinor acrophase', a.cosinorAcrophaseMin, 0, 'min', a.cosinorReason],
      ['Cosinor percentage rhythm', fin(a.cosinorRhythmFrac) ? a.cosinorRhythmFrac * 100 : null, 0, '%', a.cosinorReason]
    ];
    const off = day.every((d) => !fin(d[1]));
    return {
      bodyTiles: tiles(T.supine(n), T.immobile(n), T.index(n), T.total(n), T.nonwear(n)),
      bodyCounts: noteList(n.armOn ? 'Acceleration of the arm or wrist sensor' : 'Acceleration of the chest sensor', [
        fin(a.meanEnmoG) && entry(g(a.meanEnmoG, 4), 'mean ENMO', 'Mean ENMO', 'bodyTl'),
        fin(a.p95EnmoG) && entry(g(a.p95EnmoG, 4), '95th percentile ENMO', '95th percentile ENMO', 'bodyTl'),
        fin(a.madG) && entry(g(a.madG, 4), 'mean amplitude deviation', 'Mean amplitude deviation', 'bodyTl'),
        fin(a.meanAccG) && entry(g(a.meanAccG, 3), 'mean acceleration', 'Mean acceleration', 'bodyTl')
      ]),
      bodyCards: positionShare(n) + positionHours(n) + movementHours(n) + movementSizes(n),
      bodySum: table(
        'Numbers of a day and night rhythm',
        off ? 'this recording has no value for them' : '',
        ['Number', 'Value', 'Reason'],
        day.map(([name, v, d, unit, reason]) => [`${name} ${badge(name)}`, `<b>${num(v, d)}</b>${fin(v) && unit ? ' ' + unit : ''}`, fin(v) ? '' : why(reason || a.reason || 'no-counts')])
      )
    };
  }
  function respPage(n) {
    const e = n.eff,
      got = n.rate.filter((x) => fin(x.e.brpm)).length,
      because = (code) => n.rate.filter((x) => x.e.brpm == null && x.e.reason === code).length,
      amp = n.effort.filter((x) => fin(x.e.amp)).length;
    return {
      respTiles: tiles(T.rate(n), T.effort(n), T.present(n), T.coverage(n), T.quality(n, 'chest')),
      respCounts: counts('Steps of this night', [
        { n: got, one: 'step of 30 s with a rate', many: 'steps of 30 s with a rate', ev: 'Respiration steps', to: 'respTl' },
        { n: because('no-periodicity'), one: 'step of 30 s with no periodic signal', many: 'steps of 30 s with no periodic signal', ev: 'Respiration steps', to: 'respTl' },
        { n: because('slower-period'), one: 'step of 30 s with a slower movement', many: 'steps of 30 s with a slower movement', ev: 'Respiration steps', to: 'respTl' },
        { n: because('low-confidence'), one: 'step of 30 s with low confidence', many: 'steps of 30 s with low confidence', ev: 'Respiration steps', to: 'respTl' },
        { n: amp, one: 'step of 10 s with an effort amplitude', many: 'steps of 10 s with an effort amplitude', ev: 'Respiration steps', to: 'respTl' }
      ]),
      respCards: rateSizes(n) + effortSizes(n),
      respSum: table(
        'Method and limits',
        '',
        ['Part', 'What it says'],
        [
          [
            'Rate',
            `${e.respRateMethod === 'acc-spectral-viterbi' || !e.respRateMethod ? 'Spectral method on chest acceleration' : 'Method ' + esc(e.respRateMethod) + ' on chest acceleration'}, one value for each 30 s.`
          ],
          ['Rate confidence', 'Agreement of the method with itself. Noise can also score high.'],
          ['Effort', 'A chest movement surrogate (Ryser 2022). It is not airflow.'],
          ['Low effort', 'A low amplitude can come from the position of the strap. It does not prove a pause in breathing.']
        ]
      )
    };
  }
  const STREAMS = [
    ['acc', 'Arm acceleration'],
    ['chestAcc', 'Chest acceleration'],
    ['gyro', 'Arm rotation'],
    ['mag', 'Arm magnetic field']
  ];
  const plain = (t) => esc(String(t || 'no reason given').replace(/^[a-z-]+: /, ''));
  function clockCard(n) {
    const ax = n.r.hostAxis || {},
      stream = (n.r.exportAxis && n.r.exportAxis.stream) || ax.stream,
      title = `Clock of the ${stream === 'chestAcc' ? 'chest' : 'arm'} sensor`;
    const pts = ((ax.stability && ax.stability.curve) || []).filter((p) => p.tauSec > 0 && p.adevPpm > 0);
    if (!pts.length || ax.independent === false)
      return noCard(
        title,
        'Axis rate',
        ax.deviceDrawn === true || ax.independent === false || ax.reason || ax.ppmReason
          ? checkWords(ax.deviceDrawn === true ? 'device axis is DRAWN' : ax.independent === false ? 'one-clock' : ax.reason || ax.ppmReason)
          : why('no-time')
      );
    const lg = Math.log10,
      xs = pts.map((p) => lg(p.tauSec)),
      ys = pts.map((p) => lg(p.adevPpm));
    const x0 = Math.floor(Math.min(...xs)),
      x1 = Math.ceil(Math.max(...xs)),
      y0 = Math.floor(Math.min(...ys)),
      y1 = Math.max(y0 + 1, Math.ceil(Math.max(...ys)));
    const X = (v) => (v - x0) / (x1 - x0),
      Y = (v) => (v - y0) / (y1 - y0);
    const pow = (k) => (k < 0 ? (10 ** k).toFixed(-k) : (10 ** k).toLocaleString('en-US')),
      ticks = (a, b, f) => Array.from({ length: b - a + 1 }, (_, i) => [f(a + i), pow(a + i)]);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${(X(xs[i]) * 1000).toFixed(1)} ${(100 - Y(ys[i]) * 100).toFixed(1)}`).join('');
    return card(
      title,
      'against the recording device',
      'Axis rate',
      frame({
        label: title,
        y: ticks(y0, y1, Y),
        x: ticks(x0, x1, X),
        body: `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg>`,
        foot: 'Allan deviation in ppm: how much the clock rate changes from one averaging time to the next. A line that falls shows jitter that averages away.'
      })
    );
  }
  const STATE = { read: 'Read', 'not-read': 'Not read', absent: 'Absent', 'not-applicable': 'Not applicable' };
  /** The note of one stream: the count and the span of its rate, and a reason for each absent value. */
  function clockNote(t, f) {
    const out = [t, f].filter((c) => c && !fin(c.value)).map((c) => checkWords(c.reason));
    /* A rate without its count and its span does not say how sure it is (Clock Contract §7). */
    if (t && fin(t.value))
      out.unshift(
        `${fin(t.anchors) ? many(t.anchors, 'anchor', 'anchors') : 'anchor count not stated'} over ${fin(t.spanMs) ? spanText(t.spanMs / 1000) : 'a span that is not stated'}, ${fin(t.ppmUncertainty) ? `± ${num(t.ppmUncertainty, 3)} ppm` : 'uncertainty not stated'}.`
      );
    return [...new Set(out)].join(' ');
  }
  function qualityPage(n) {
    const sq = window.MOTIONDSP && window.MOTIONDSP.signalQuality ? window.MOTIONDSP.signalQuality(n.r) : null,
      ch = (sq && sq.channels) || {};
    const have = STREAMS.filter(([k]) => ch[k]);
    const bars = have
      .map(([k, name]) => {
        const c = ch[k].coverage || {};
        return `<div class="mx-li"><span>${name} ${badge('Coverage')}</span><b>${fin(c.value) ? num(c.value, 1) + ' %' : '—'}</b></div>${fin(c.value) ? `<div class="mx-bar1"><i style="width:${pc(c.value / 100)}"></i></div>` : `<p class="mx-fn">${/^no-input:/.test(c.reason) ? checkWords(c.reason) : plain(c.reason)}</p>`}`;
      })
      .join('');
    const kept = STREAMS.filter(([k]) => fin(n.st[k])).map(([k, name]) => `<div class="mx-li"><span>${name} ${badge('Streams')}</span><b>${n.st[k].toLocaleString('en-US')}</b></div>`);
    const files = {};
    for (const s of (sq && sq.sidecars) || []) files[s.state] = (files[s.state] || []).concat(s);
    const fileRows = Object.keys(STATE)
      .concat(Object.keys(files).filter((k) => !STATE[k]))
      .filter((k) => files[k])
      .map(
        (k) =>
          `<div class="mx-li"><span>${STATE[k] || esc(k)} ${badge('Sidecar state')}${files[k].length <= 4 ? `<small>${files[k].map((s) => esc(s.label)).join(', ')}</small>` : ''}</span><b>${files[k].length}</b></div>`
      )
      .join('');
    const gone = 'the export does not hold it';
    const cell = (c, d, unit) => (c && fin(c.value) ? `<b>${num(c.value, d)}</b> ${unit}` : '<b>—</b>');
    return {
      qualityTiles: tiles(T.quality(n, 'chest'), T.quality(n, 'arm'), T.span(n), T.windows(n), T.seams(n)),
      qualityCards:
        (bars ? card('Coverage', 'samples of the recorded envelope', '', bars) : noCard('Coverage', 'Coverage', gone)) +
        (kept.length ? card('Samples kept', 'rows of each stream', '', kept.join('')) : noCard('Samples kept', 'Streams', gone)) +
        clockCard(n) +
        (fileRows ? card('Validity files', 'files beside the recording', '', fileRows) : noCard('Validity files', 'Sidecar state', gone)),
      qualitySum: have.length
        ? table(
            'Clock and flat signal, for each stream',
            '',
            ['Stream', `Axis rate ${badge('Axis rate')}`, `Flat signal ${badge('Flatline')}`, 'Note'],
            have.map(([k, name]) => {
              const t = ch[k].timing,
                f = ch[k].flatline;
              return [name, cell(t, 3, 'ppm'), cell(f, 1, '%'), clockNote(t, f)];
            })
          )
        : ''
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
  const PAGES = [homePage, bodyPage, respPage, qualityPage];
  const PLACES = [
    'homeTiles',
    'homeCounts',
    'homeCards',
    'homeSum',
    'bodyTiles',
    'bodyCounts',
    'bodyCards',
    'bodySum',
    'respTiles',
    'respCounts',
    'respCards',
    'respSum',
    'qualityTiles',
    'qualityCards',
    'qualitySum'
  ];
  function head(n) {
    const day = fin(n.t0) ? new Date(n.t0).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }) : 'No date in the file';
    say('ovNight', day);
    say('ovRange', fin(n.t0) && n.total ? `${clock(n.t0, 0)} – ${clock(n.t0, n.total)} (${spanText(n.total)})` : '');
    say('ovCover', n.holes.length ? gapWords(n) : '');
    say('mxSideName', n.r._fromExport ? 'Stored export' : 'Night loaded');
    say('mxSideInfo', [n.chestOn && 'chest', n.armOn && 'arm or wrist'].filter(Boolean).join(' and ') + ' acceleration');
  }
  const hasNight = (r) => !!(r && (r._fromExport || (r.streams && (r.streams.acc || r.streams.chestAcc))));
  function render(r) {
    clear();
    if (!hasNight(r) || !$('homeTiles')) return;
    now = nightOf(r);
    document.body.classList.add('has-data');
    head(now);
    LANES.sig.note = now.chest && now.arm ? 'chest and arm' : now.arm ? 'arm or wrist' : 'chest';
    LANES.pos.note = r.positionStream === 'acc' ? 'arm or wrist' : 'device frame';
    for (const page of PAGES) {
      const parts = page(now);
      for (const id in parts) put(id, parts[id]);
    }
    if (!(now.total > 0)) return;
    const floor = floorAt(now);
    for (const t of TLS) {
      const el = $(t.el);
      if (!el) continue;
      el.classList.toggle('mx-floor', floor != null);
      el.style.setProperty('--mx-floor', (floor || 0) + '%'); // absence-ok: a height that is not drawn, because the class is off without a floor
    }
    const mid = now.total * 0.625;
    for (const t of TLS) t.tl.open({ key: [now.t0, now.total, r.fname || ''].join('|'), total: now.total, t0Ms: now.t0, sec: mid });
  }
  function clear() {
    now = null;
    if (document.body && document.body.classList) document.body.classList.remove('has-data');
    if (document.body && document.body.dataset) delete document.body.dataset.source;
    for (const id of PLACES.concat(
      TLS.map((t) => t.el),
      ['ovNight', 'ovRange', 'ovCover']
    ))
      say(id, '');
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

  window.MotionNight = { render, clear, nightOf, turns, LANES, EFF_TOP, floorAt, pages: { homePage, bodyPage, respPage, qualityPage }, bins, hours, keyOf, gapWords, why, checkWords, clockNote };
})();
