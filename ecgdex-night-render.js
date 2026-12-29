/*
 * ecgdex-night-render.js: the timeline of the Whole Night page
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. Each lane draws a series that the analysis already holds. This file calculates no metric
 * and sets no exclusion rule. Hatching marks a stretch that the analysis left out, and the title of the
 * hatched block gives the reason. One time cursor runs over all lanes and moves the ECG below them.
 *
 * All times here are recorded seconds from the start of the recording. The ECG plot counts samples, and a
 * dropout makes the two differ, so `ECGUI.secToSample` and `sampleToSec` convert between them.
 */
(() => {
  'use strict';
  const EPOCH_SEC = 300; // the window length of `r.epochs`
  const HOLE_SEC = 5; // a longer stretch with no beat is drawn as no signal, as in the RR tachogram
  const LOW_SQI = 0.3; // the limit under which the ECG lanes draw a beat in red
  const fin = Number.isFinite;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  /* The codes of the analysis in words. A code with no entry here is read with spaces. */
  const WORDS = {
    dropout: 'no beat found',
    'untrusted-beats': 'mostly replaced or removed beats',
    'settling-edge': 'start of the recording while the sensor settles',
    'end-cut': 'end of the recording, left out as a precaution',
    'cvhr-exclusion-covers-most-of-span': 'too much of the recording is close to a dropout',
    'implausible-span': 'the times of the recording are not plausible',
    'low-sqi': 'beat quality too low',
    'clock-seam': 'the clock jumps here'
  };
  const why = (code) => esc(WORDS[code] || String(code || 'left out of the analysis').replace(/-/g, ' '));

  // ── time ─────────────────────────────────────────────────────────────────
  /** The recorded second of a sample: the inverse of `ECGUI.secToSample`, read from the nearest beat. */
  function sampleToSec(samp, times, peaks, fs) {
    const n = Math.min(times.length, peaks.length);
    if (!n) return samp / fs;
    let lo = 0,
      hi = n;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (peaks[m] <= samp) lo = m + 1;
      else hi = m;
    }
    const a = lo - 1,
      k = a < 0 ? 0 : lo >= n ? a : samp - peaks[a] <= peaks[lo] - samp ? a : lo;
    return times[k] + (samp - peaks[k]) / fs;
  }
  /** Clock time when the file has a date, and time from the start when it has none. */
  function clock(r, sec, withSec) {
    const s = Math.max(0, Math.round(sec));
    if (r.t0Ms != null) return new Date(r.t0Ms + s * 1000).toISOString().slice(11, withSec ? 19 : 16);
    const p = (v) => String(v).padStart(2, '0');
    return Math.floor(s / 3600) + ':' + p(Math.floor(s / 60) % 60) + (withSec ? ':' + p(s % 60) : '');
  }

  // ── what the analysis left out ───────────────────────────────────────────
  /** The parts of 0..total that no block covers. `reasonAt(sec)` names the reason of a part. */
  function gaps(blocks, total, reasonAt) {
    const out = [];
    let at = 0;
    for (const b of blocks.slice().sort((x, y) => x.a - y.a)) {
      if (b.a - at > 1) out.push({ a: at, b: b.a });
      at = Math.max(at, b.b);
    }
    if (total - at > 1) out.push({ a: at, b: total });
    for (const g of out) g.reason = reasonAt((g.a + g.b) / 2);
    return out;
  }
  function epochGaps(r, total, key) {
    const win = (e, reason) => ({ a: e.tMin * 60, b: Math.min(total, e.tMin * 60 + EPOCH_SEC), reason });
    const ep = r.epochs || [];
    const has = ep.filter((e) => fin(e[key])).map((e) => win(e));
    /* A window with other values but not this one, and a window that the analysis refused with its reason. */
    const out = ep.filter((e) => !fin(e[key])).map((e) => win(e, 'no value for this window'));
    for (const e of r.epochsRefused || []) out.push(win(e, e.reason));
    return out.concat(gaps(has.concat(out), total, () => 'no full 5-minute window')).sort((x, y) => x.a - y.a);
  }
  /** Stretches of the signal lane: no beat, flat trace, settling time, and beats of low quality. */
  function signalSpans(r, total, toSec) {
    const out = [],
      t = r.times || [],
      q = r.sqi || [];
    const st = r.settle;
    if (st && st.applied && fin(st.a) && fin(st.b)) {
      if (st.a > 0) out.push({ a: 0, b: toSec(st.a), reason: 'settling time' });
      if (toSec(st.b) < total - 1) out.push({ a: toSec(st.b), b: total, reason: 'end-cut' });
    }
    for (const f of r.flatSpans || []) if (f && f.t1 > f.t0) out.push({ a: toSec(f.t0 * r.fs), b: toSec(f.t1 * r.fs), reason: 'flat trace' });
    for (let k = 1; k < t.length; k++) if (t[k] - t[k - 1] > HOLE_SEC) out.push({ a: t[k - 1], b: t[k], reason: 'no beat found' });
    const low = [];
    for (let k = 0; k < t.length; k++) {
      if (!(q[k] < LOW_SQI)) continue;
      const last = low[low.length - 1];
      if (last && t[k] - last.b < 2) last.b = t[k] + 0.5;
      else low.push({ a: t[k] - 0.5, b: t[k] + 0.5 });
    }
    return { out, low };
  }

  /** The analysis cuts the start and the end of a long recording. A stretch with no beat that lies in such a
      cut takes the cut as its cause, and only the rest is a stretch where no beat was found. Beside a cut,
      a rest shorter than HOLE_SEC is the time to the nearest beat and no hole. */
  function causes(list, r) {
    const st = r.settle;
    if (!st || !st.applied || !fin(st.startSec) || !fin(st.endSec)) return list;
    const out = [];
    for (const g of list) {
      if (g.reason !== 'dropout') {
        out.push(g);
        continue;
      }
      let a = g.a < st.startSec ? Math.min(g.b, st.startSec) : g.a,
        b = g.b > st.endSec ? Math.max(g.a, st.endSec) : g.b;
      if (a > g.a && g.b - a < HOLE_SEC) a = g.b;
      if (b < g.b && b - g.a < HOLE_SEC) b = g.a;
      if (a > g.a) out.push({ a: g.a, b: a, reason: 'settling-edge' });
      if (b > a) out.push({ a, b, reason: 'dropout' });
      if (g.b > Math.max(a, b)) out.push({ a: Math.max(a, b), b: g.b, reason: 'end-cut' });
    }
    return out;
  }
  /** The stretches with no heart rate that the analysis names, each with its cause. */
  const hrGaps = (r) =>
    causes(
      ((r.cvhr && r.cvhr.hrAbsent) || []).map((g) => ({ a: g.from, b: g.to + 1, reason: g.reason })),
      r
    );

  // ── lanes ────────────────────────────────────────────────────────────────
  const at = (list, sec) => list.find((s) => sec >= s.a && sec < s.b) || null;
  /** A lane of 5-minute windows. The value belongs to the whole window, so the line is a step. */
  function epochLane(r, total, key, digits, scale) {
    const blocks = (r.epochs || []).filter((e) => fin(e[key])).map((e) => ({ a: e.tMin * 60, b: Math.min(total, e.tMin * 60 + EPOCH_SEC), y: e[key] }));
    return {
      kind: 'step',
      blocks,
      scale,
      absent: epochGaps(r, total, key),
      value: (sec) => {
        const b = at(blocks, sec);
        return b ? b.y.toFixed(digits) : null;
      }
    };
  }
  /** Heart rate of each second when the analysis holds it, and of each 5-minute window when it does not. */
  function hrLane(r, total) {
    const s = (r.cvhr && r.cvhr.hrSeries) || [];
    if (!s.some(fin)) return epochLane(r, total, 'hr', 0);
    /* The analysis names the cause of each absent second, so this lane does not guess it. */
    const cause = [];
    for (const g of hrGaps(r)) for (let i = Math.floor(g.a); i < g.b; i++) cause[i] = g.reason;
    const absent = [];
    for (let i = 0; i < s.length; i++) {
      if (fin(s[i])) continue;
      const last = absent[absent.length - 1];
      if (last && last.b === i && last.reason === cause[i]) last.b = i + 1;
      else absent.push({ a: i, b: i + 1, reason: cause[i] });
    }
    if (total - s.length > 1) absent.push(...causes([{ a: s.length, b: total, reason: 'dropout' }], r));
    return { kind: 'line', series: s, absent, value: (sec) => (fin(s[Math.floor(sec)]) ? s[Math.floor(sec)].toFixed(0) : null) };
  }
  const STAGE = { wake: 'Wake', rem: 'REM', light: 'Light', deep: 'Deep' };
  function stageLane(r, total) {
    const net = !r.ambulatory && r.longRec && r.stageNet && r.stageMin ? r.stageNet : null;
    const blocks = [],
      refused = [];
    /* The minutes of the stages skip each network epoch inside a refused 5-minute window, so the lane does too. */
    const cut = new Map();
    if (net)
      for (const w of r.epochsRefused || [])
        for (let i = Math.round((w.tMin * 60) / net.epochSec), k = 0; k < Math.round(EPOCH_SEC / net.epochSec); i++, k++) if (!cut.has(i)) cut.set(i, w.reason || 'left out');
    if (net)
      net.epochs.forEach((e, i) => {
        const a = i * net.epochSec,
          b = Math.min(total, a + net.epochSec),
          refusal = cut.get(i),
          s = refusal ? undefined : STAGE[String(e.stage || '').toLowerCase()],
          reason = refusal || e.reason;
        const list = s ? blocks : refused,
          last = list[list.length - 1];
        if (last && last.b === a && last.s === s && last.reason === (s ? undefined : reason)) last.b = b;
        else list.push(s ? { a, b, s } : { a, b, s, reason });
      });
    const none = r.ambulatory
      ? 'no sleep estimate for a recording made in motion'
      : r.stagesReason || (r.longRec ? 'no sleep estimate for this recording' : 'the recording is too short for a sleep estimate');
    return {
      kind: 'stage',
      blocks,
      absent: refused.concat(gaps(blocks.concat(refused), total, () => (net ? 'not staged' : none))),
      value: (sec) => {
        const b = at(blocks, sec);
        return b ? b.s : null;
      }
    };
  }
  /* About this time only. A second that the search left out is hatched, so it does not read as "no surge". */
  const NO_SURGE = 'no surge marked here';
  /** The app shows surges for a long recording that was not made in motion. Each part of this file asks here. */
  const surges = (r) => !!(r.longRec && !r.ambulatory && r.cvhr);
  /** The seconds that the surge search left out, each with its cause. A span ends at the end of the night,
      and the time after the last beat is left out too. */
  function skipped(r, total) {
    if (!surges(r)) return [];
    const c = r.cvhr;
    const out = (c.skipped || []).map((g) => ({ a: g.from, b: Math.min(total, g.to + 1), reason: g.reason })).filter((g) => g.b > g.a);
    const end = Math.max((c.hrSeries || []).length, ...out.map((g) => g.b));
    if (end > 0 && total - end > 1) out.push(...causes([{ a: end, b: total, reason: 'dropout' }], r));
    return out;
  }
  /** True when the search ran and gave a result. */
  const searched = (r) => surges(r) && (r.cvhr.index != null || (r.cvhr.events || []).length > 0);
  function surgeLane(r, total) {
    const c = r.cvhr || {},
      ev = surges(r) ? (c.events || []).filter((e) => fin(e.sec)) : [];
    const known = searched(r);
    const none = r.ambulatory
      ? 'no surge search for a recording made in motion'
      : (r.longRec && c.reason) || (r.longRec ? 'left out of the analysis' : 'the recording is too short for the surge search');
    const absent = known ? skipped(r, total) : [{ a: 0, b: total, reason: none }];
    return {
      kind: 'tick',
      events: ev,
      absent,
      value: (sec) => {
        /* `sec` is the slow point of a cycle, and the fast point follows inside one period. */
        if (ev.some((e) => sec >= e.sec && sec <= e.sec + (e.periodSec || 1))) return 'surge';
        return at(absent, sec) ? null : NO_SURGE;
      }
    };
  }
  /** The phase lock of heart rate and breath in each 5-minute window. Its scale is always 0 to 1. */
  function lockLane(r, total) {
    const plv = new Map(((r.crc && r.crc.epochCRC) || []).map((e) => [e.tMin, e.plv]));
    const epochs = (r.epochs || []).map((e) => ({ tMin: e.tMin, plv: plv.get(e.tMin) }));
    return epochLane({ epochs, epochsRefused: r.epochsRefused }, total, 'plv', 2, { lo: 0, hi: 1, cut: false });
  }
  function signalLane(r, total, toSec) {
    const s = signalSpans(r, total, toSec);
    return {
      kind: 'band',
      low: s.low,
      absent: s.out,
      value: (sec) => {
        const g = at(s.out, sec);
        if (g) return WORDS[g.reason] || g.reason;
        return at(s.low, sec) ? 'low quality' : 'beats found';
      }
    };
  }
  function postureLane(r, total) {
    const name = (p) => (window.ECGUI && window.ECGUI.postureName ? window.ECGUI.postureName(p) : p);
    const blocks = (r.epochs || []).filter((e) => e.position && e.position !== 'unknown').map((e) => ({ a: e.tMin * 60, b: Math.min(total, e.tMin * 60 + EPOCH_SEC), s: name(e.position) }));
    return {
      kind: 'text',
      blocks,
      absent: gaps(blocks, total, () => 'no body position'),
      value: (sec) => {
        const b = at(blocks, sec);
        return b ? b.s : null;
      }
    };
  }

  /* `ev` is the registry label that grades the lane. `to` is the block that a click on the lane opens. */
  const LANES = [
    { id: 'hr', name: 'Heart rate', unit: 'bpm', ev: 'Mean HR', to: 'trendCard', col: 'teal', h: 74, make: hrLane },
    { id: 'rmssd', name: 'rMSSD', unit: 'ms', ev: 'rMSSD', to: 'trendCard', col: 'teal', h: 64, make: (r, t) => epochLane(r, t, 'rmssd', 0) },
    { id: 'sdnn', name: 'SDNN', unit: 'ms', ev: 'SDNN', to: 'hvTrendCard', col: 'teal', h: 64, more: true, make: (r, t) => epochLane(r, t, 'sdnn', 0) },
    { id: 'lfhf', name: 'LF/HF', unit: '', ev: 'LF/HF', to: 'hvTrendCard', col: 'purple', h: 64, more: true, make: (r, t) => epochLane(r, t, 'lfhf', 2) },
    { id: 'resp', name: 'Breathing', unit: '/min', ev: 'Resp rate', to: 'crcCard', col: 'blue', h: 54, make: (r, t) => epochLane(r, t, 'resp', 1), note: 'from the ECG' },
    { id: 'stage', name: 'Sleep estimate', unit: '', ev: 'built-in stage network', to: 'hypnoCard', h: 62, make: stageLane, note: 'from heart rate' },
    { id: 'surge', name: 'Heart-rate surges', unit: '', ev: 'CVHR events', to: 'cvhrCard', col: 'surge', h: 34, make: surgeLane },
    { id: 'posture', name: 'Body position', unit: '', ev: 'Body position', to: 'accCard', h: 34, more: true, make: postureLane },
    { id: 'signal', name: 'Signal', unit: '', ev: 'Mean SQI', to: 'qualitySection', h: 26, make: signalLane }
  ];

  /* Lanes of other pages. The list above is the timeline of the Whole Night page. */
  const LOCK = { id: 'lock', name: 'Phase lock', unit: '', ev: 'CRC PLV', to: 'crcCard', col: 'blue', h: 54, make: lockLane, note: 'heart rate and breath' };

  // ── drawing ──────────────────────────────────────────────────────────────
  const pct = (f) => (f * 100).toFixed(3) + '%';
  function hatches(list, v) {
    let h = '';
    for (const s of list) {
      const a = Math.max(v.a, s.a),
        b = Math.min(v.b, s.b);
      if (!(b > a)) continue;
      h += `<i class="tl-hatch" title="Left out: ${why(s.reason)}" style="left:${pct((a - v.a) / (v.b - v.a))};width:${pct((b - a) / (v.b - v.a))}"></i>`;
    }
    return h;
  }
  /** The value range of a lane over the whole night, so that a zoom does not change the scale. */
  function range(ys) {
    const ok = ys.filter(fin);
    if (!ok.length) return null;
    let lo = Infinity,
      hi = -Infinity;
    for (const y of ok) {
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    const top = window.ECGUI && window.ECGUI.outlierTop ? window.ECGUI.outlierTop(ok) : null;
    if (top != null) hi = top;
    const pad = (hi - lo) * 0.08 || 1;
    return { lo: Math.max(0, lo - pad), hi: hi + pad, cut: top != null };
  }
  /** A lane with values but no scale of its own takes the range of its values. */
  function scaleOf(lane) {
    const own = range(lane.kind === 'step' ? lane.blocks.map((b) => b.y) : lane.series);
    return own && lane.scale ? lane.scale : own;
  }
  function curve(lane, v) {
    const step = lane.kind === 'step';
    const R = scaleOf(lane);
    if (!R) return '';
    const x = (s) => ((s - v.a) / (v.b - v.a)) * 1000,
      y = (q) => 100 - ((Math.min(q, R.hi) - R.lo) / (R.hi - R.lo)) * 100;
    let d = '',
      area = '';
    if (step) {
      let end = null;
      for (const b of lane.blocks) {
        const a0 = x(b.a).toFixed(1),
          a1 = x(b.b).toFixed(1),
          h = y(b.y).toFixed(1);
        d += (end != null && b.a - end <= 1 ? 'L' : 'M') + a0 + ' ' + h + 'L' + a1 + ' ' + h;
        area += `M${a0} 100L${a0} ${h}L${a1} ${h}L${a1} 100Z`;
        end = b.b;
      }
    } else {
      /* More seconds than pixels: each bin draws its lowest and its highest second, so no peak is lost. */
      const s = lane.series,
        i0 = Math.max(0, Math.floor(v.a)),
        i1 = Math.min(s.length, Math.ceil(v.b) + 1),
        bin = Math.max(1, Math.floor((i1 - i0) / 700));
      let up = true;
      for (let i = i0; i < i1; i += bin) {
        let lo = null,
          hi = null;
        for (let j = i; j < Math.min(i1, i + bin); j++) {
          if (!fin(s[j])) continue;
          if (lo == null || s[j] < s[lo]) lo = j;
          if (hi == null || s[j] > s[hi]) hi = j;
        }
        if (lo == null) {
          up = true;
          continue;
        }
        for (const j of lo === hi ? [lo] : [Math.min(lo, hi), Math.max(lo, hi)]) {
          d += (up ? 'M' : 'L') + x(j).toFixed(1) + ' ' + y(s[j]).toFixed(1);
          up = false;
        }
      }
    }
    return `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${area ? `<path class="a" d="${area}"/>` : ''}<path class="l" d="${d}"/></svg>`;
  }
  const ROWS = ['Wake', 'REM', 'Light', 'Deep'];
  /** The labels beside a plot: the two ends of its scale, or the four stages. A `+` marks a cut top. */
  function axis(lane) {
    if (lane.kind === 'stage') return lane.blocks.length ? ROWS.map((s, i) => `<span style="top:${3 + i * 24}%">${s}</span>`).join('') : '';
    if (lane.kind !== 'step' && lane.kind !== 'line') return '';
    const R = scaleOf(lane);
    if (!R) return '';
    const lab = (q) => q.toFixed(R.hi - R.lo < 4 && !lane.scale ? 1 : 0);
    return `<span class="t">${lab(R.hi)}${R.cut ? '+' : ''}</span><span class="b">${lab(R.lo)}</span>`;
  }
  function bars(list, v, cls, top, height) {
    let h = '';
    for (const s of list) {
      const a = Math.max(v.a, s.a),
        b = Math.min(v.b, s.b);
      if (b > a) h += `<i class="${cls(s)}" style="left:${pct((a - v.a) / (v.b - v.a))};width:${pct((b - a) / (v.b - v.a))};top:${top(s)};height:${height}"></i>`;
    }
    return h;
  }
  function plot(lane, v) {
    if (lane.kind === 'step' || lane.kind === 'line') return curve(lane, v);
    if (lane.kind === 'stage')
      return bars(
        lane.blocks,
        v,
        (s) => 'tl-bar st-' + s.s.toLowerCase(),
        (s) => 4 + ROWS.indexOf(s.s) * 24 + '%',
        '18%'
      );
    if (lane.kind === 'tick') {
      let d = '';
      for (const e of lane.events) if (e.sec >= v.a && e.sec <= v.b) d += `M${(((e.sec - v.a) / (v.b - v.a)) * 1000).toFixed(1)} 15V85`;
      return d ? `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><path class="l" d="${d}"/></svg>` : '';
    }
    if (lane.kind === 'text') {
      const same = [];
      for (const b of lane.blocks) {
        const last = same[same.length - 1];
        if (last && last.s === b.s && b.a - last.b <= 1) last.b = b.b;
        else same.push({ ...b });
      }
      return same
        .map((s) => ({ s, a: Math.max(v.a, s.a), b: Math.min(v.b, s.b) }))
        .filter((o) => o.b > o.a)
        .map((o) => `<i class="tl-word" title="${esc(o.s.s)}" style="left:${pct((o.a - v.a) / (v.b - v.a))};width:${pct((o.b - o.a) / (v.b - v.a))}">${esc(o.s.s)}</i>`)
        .join('');
    }
    return (
      '<i class="tl-bar ok" style="left:0;width:100%;top:24%;height:52%"></i>' +
      bars(
        lane.low,
        v,
        () => 'tl-bar low',
        () => '24%',
        '52%'
      )
    );
  }
  const TICKS = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 7200];
  function ruler(r, v) {
    const span = v.b - v.a,
      step = TICKS.find((s) => span / s <= 9) || 14400;
    const off = r.t0Ms != null ? (r.t0Ms / 1000) % 86400 : 0;
    let h = '';
    for (let k = Math.ceil((v.a + off) / step); k * step - off <= v.b; k++) {
      const s = k * step - off;
      const f = (s - v.a) / span;
      if (f > 0.07 && f < 0.93) h += `<span style="left:${pct(f)}">${clock(r, s, step < 60)}</span>`; // no label cut at an end
    }
    return h;
  }

  // ── the block on the page ────────────────────────────────────────────────
  const S = { scope: null, r: null, total: 0, sec: 0, span: null, view: null, lanes: [], second: null, extra: new Set(), key: '' };
  const SPANS = [
    [null, 'Night'],
    [3600, '1 h'],
    [600, '10 min'],
    [10, '10 s']
  ];
  const badge = (label) => (window.evBadge ? window.evBadge(label) : '');

  function setView() {
    const T = S.total,
      w = S.span == null ? T : Math.min(T, S.span);
    const a = Math.max(0, Math.min(T - w, S.sec - w / 2));
    S.view = { a, b: a + w };
  }
  function build() {
    const r = S.r,
      toSec = (n) => sampleToSec(n, S.scope.times, S.scope.peakSamp, S.scope.fs);
    S.lanes = LANES.filter((l) => !l.more || S.extra.has(l.id)).map((l) => ({ def: l, data: l.make(r, S.total, toSec) }));
  }
  /** The rows of a chart with its line and its time axis. `id` starts the name of each part, so two charts can stand on one page. */
  function body(id, r, lanes, v) {
    return (
      `<div class="tl-body" id="${id}Body"><div class="tl-cur" aria-hidden="true"><b id="${id}Tag"></b></div>` +
      lanes
        .map(
          ({ def, data }) =>
            `<div class="tl-row" data-lane="${def.id}" style="--h:${def.h}px"><a class="tl-name" href="#${def.to}"><span>${def.name} ${badge(def.ev)}${def.note ? ` <small>${def.note}</small>` : ''}</span>` +
            `<span class="tl-v" id="${id}v-${def.id}"></span></a><div class="tl-y" aria-hidden="true">${axis(data)}</div><div class="tl-plot${def.col ? ' c-' + def.col : ''}">${plot(data, v)}${hatches(data.absent, v)}</div></div>`
        )
        .join('') +
      `<div class="tl-row tl-rule"><span class="tl-name">Time</span><div class="tl-y"></div><div class="tl-plot" id="${id}Rule" role="slider" tabindex="0" aria-label="Selected time">${ruler(r, v)}</div></div></div>`
    );
  }
  function draw() {
    const el = $('nightTl'),
      v = S.view;
    if (!el || !v) return;
    const spans = SPANS.map(([s, n]) => `<button type="button" class="tl-b" data-span="${s == null ? '' : s}" aria-pressed="${S.span === s}">${n}</button>`).join('');
    const add = LANES.filter((l) => l.more)
      .map((l) => `<label><input type="checkbox" data-lane-add="${l.id}"${S.extra.has(l.id) ? ' checked' : ''}> ${l.name}</label>`)
      .join('');
    const open = el.querySelector('.tl-add') && el.querySelector('.tl-add').open;
    const block =
      `<div class="tl-head"><p class="tl-how">Left: the value at the blue line. Drag to move the line, and the ECG follows. Click a lane to open its page at that time.</p>` +
      `<div class="tl-tools"><span class="tl-g"><button type="button" class="tl-b" id="tlPrev">◂ Event</button><button type="button" class="tl-b" id="tlNext">Event ▸</button></span>` +
      `<span class="tl-g" role="group" aria-label="Time span">${spans}</span>` +
      `<details class="tl-add"${open ? ' open' : ''}><summary class="tl-b">+ Add a lane</summary><div>${add}</div></details></div></div>` +
      body('tl', S.r, S.lanes, v) +
      `<div class="tl-foot"><span><i class="tl-hatch key"></i>left out of the analysis</span><span><i class="tl-bar low key"></i>beats of low quality</span>${S.lanes.some(({ data }) => axis(data).indexOf('+</span>') > 0) ? '<span>+ the line is cut at the top</span>' : ''}</div>`;
    el.innerHTML = block;
    bind(el);
    cursor();
  }
  /** Puts the line and the values of one chart at the selected time. */
  function point(id, lanes, v) {
    const host = $(id + 'Body');
    if (!v || !host) return;
    host.style.setProperty('--f', ((S.sec - v.a) / (v.b - v.a)).toFixed(5));
    /* A span leaves out its own end, so a line at the end of the night reads the second before it. */
    const sec = Math.max(0, Math.min(S.sec, S.total - 1));
    const now = clock(S.r, S.sec, true);
    $(id + 'Tag').textContent = now;
    for (const { def, data } of lanes) {
      const val = data.value(sec),
        gap = val == null ? at(data.absent, sec) : null;
      const value = val == null ? `—<small>${why(gap && gap.reason)}</small>` : `<b${val === NO_SURGE ? ' class="none"' : ''}>${esc(val)}</b>${def.unit ? `<small>${def.unit}</small>` : ''}`;
      $(id + 'v-' + def.id).innerHTML = value;
    }
    const rule = $(id + 'Rule');
    rule.setAttribute('aria-valuemin', '0');
    rule.setAttribute('aria-valuemax', String(Math.round(S.total)));
    rule.setAttribute('aria-valuenow', String(Math.round(S.sec)));
    rule.setAttribute('aria-valuetext', now);
  }
  function cursor() {
    if (!S.view || !$('tlBody')) return;
    point('tl', S.lanes, S.view);
    if (S.second) point(S.second.id, S.second.lanes, S.second.view);
    const chip = $('tlChip');
    if (chip) {
      chip.hidden = false;
      chip.querySelector('b').textContent = clock(S.r, S.sec, true);
    }
    marks();
  }
  /** A chart of the whole night for another page, with the same line. `ids` names its lanes in their order. */
  function second(id, ids) {
    const all = LANES.concat(LOCK),
      lanes = ids.map((k) => all.find((l) => l.id === k)).map((def) => ({ def, data: def.make(S.r, S.total, () => 0) }));
    S.second = { id, lanes, view: { a: 0, b: S.total } };
    return body(id, S.r, lanes, S.second.view);
  }
  function bindSecond() {
    if (!S.second) return;
    move(S.second.id, () => S.second.view, false);
    cursor();
  }

  /* The other pages keep the time: a line at the selected time on each chart that has a night axis.
     The number is the seconds in one unit of the x axis of that chart. */
  const NIGHT_CHARTS = { tachoBody: 60, trendBody: 60, hvTrendBody: 60, cvhrBody: 60, hypnoBody: 60, stabilityBody: 3600, crcBody: 60, morphIntervals: 60 };
  function marks() {
    for (const id in NIGHT_CHARTS) {
      const host = $(id);
      if (!host) continue;
      for (const svg of host.querySelectorAll('svg[data-night-x]')) {
        const [x0, x1, l, rt, top, bottom] = svg.dataset.nightX.split(' ').map(Number),
          f = (S.sec / NIGHT_CHARTS[id] - x0) / (x1 - x0);
        const old = svg.querySelector('.tl-mark');
        if (old) old.remove();
        if (!(f >= 0 && f <= 1)) continue;
        const ln = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        ln.setAttribute('class', 'tl-mark');
        ln.setAttribute('d', `M${(l + f * (rt - l)).toFixed(1)} ${top}V${bottom}`);
        svg.appendChild(ln);
      }
    }
  }

  let frame = 0,
    fromScope = false;
  /** Moves the line. `quiet` leaves the ECG where it is, because the ECG itself asked for the move. */
  function setTime(sec, quiet) {
    if (!S.r || !fin(sec)) return;
    S.sec = Math.max(0, Math.min(S.total, sec));
    const v = S.view,
      out = !v || S.sec < v.a || S.sec > v.b;
    if (out) {
      setView();
      draw();
    } else cursor();
    const sc = S.scope,
      go = () => {
        frame = 0;
        const samp = window.ECGUI.secToSample(S.sec, sc.times, sc.peakSamp, sc.fs);
        sc.cur = Math.max(0, Math.min(sc.N, samp));
        fromScope = true;
        if (quiet) sc.draw();
        else sc.goToSec(sc.cur / sc.fs);
        fromScope = false;
      };
    if (quiet) go();
    else if (!frame) frame = requestAnimationFrame(go);
  }
  /** The ECG moved by its own controls. The line stays when it is still in the ECG window. */
  function scopeMoved(sc) {
    if (fromScope || sc !== S.scope || !S.r || sc.cur == null) return;
    const { start, span } = sc.view;
    if (sc.cur >= start && sc.cur <= start + span) return;
    setTime(sampleToSec(start + span / 2, sc.times, sc.peakSamp, sc.fs), true);
  }
  function setSpan(sec) {
    S.span = sec;
    setView();
    draw();
    /* From 10 minutes down the ECG can show the same stretch, so it takes the same length. */
    if (sec != null && sec <= 600) {
      S.scope.setSpanSec(sec);
      const sel = $('spanSel');
      if (sel) sel.value = String(sec);
      setTime(S.sec);
    }
  }
  function stepEvent(dir) {
    const secs = ((S.r && S.r.events) || [])
      .map((e) => e._sec)
      .filter(fin)
      .sort((a, b) => a - b);
    const next = dir > 0 ? secs.find((s) => s > S.sec + 0.5) : secs.filter((s) => s < S.sec - 0.5).pop();
    if (next != null) setTime(next);
  }

  function bind(el) {
    $('tlPrev').onclick = () => stepEvent(-1);
    $('tlNext').onclick = () => stepEvent(1);
    for (const b of el.querySelectorAll('[data-span]'))
      b.onclick = () => {
        setSpan(b.dataset.span ? Number(b.dataset.span) : null);
        const again = el.querySelector(`[data-span="${b.dataset.span}"]`);
        if (again) again.focus();
      };
    for (const c of el.querySelectorAll('[data-lane-add]'))
      c.onchange = () => {
        if (c.checked) S.extra.add(c.dataset.laneAdd);
        else S.extra.delete(c.dataset.laneAdd);
        build();
        draw();
        const again = el.querySelector(`[data-lane-add="${c.dataset.laneAdd}"]`);
        if (again) again.focus();
      };
    move('tl', () => S.view, true);
  }
  /** The pointer and the keys that move the line of one chart. `open` makes a click also open the page of the lane. */
  function move(id, view, open) {
    const rule = $(id + 'Rule'),
      host = $(id + 'Body');
    const secAt = (e) => {
      const q = rule.getBoundingClientRect();
      return view().a + Math.max(0, Math.min(1, (e.clientX - q.left) / q.width)) * (view().b - view().a);
    };
    let down = null;
    host.onpointerdown = (e) => {
      const p = e.target.closest('.tl-plot');
      if (!p || e.button) return;
      down = { x: e.clientX, moved: false, row: p.parentElement };
      host.setPointerCapture(e.pointerId);
    };
    host.onpointermove = (e) => {
      if (!down) return;
      if (Math.abs(e.clientX - down.x) > 3) down.moved = true;
      if (down.moved) setTime(secAt(e));
    };
    host.onpointerup = (e) => {
      if (!down) return;
      const d = down;
      down = null;
      setTime(secAt(e));
      const a = d.row.querySelector('a.tl-name');
      if (open && !d.moved && a) a.click();
    };
    host.onpointercancel = () => {
      down = null;
    };
    rule.onkeydown = (e) => {
      const w = view().b - view().a;
      const to = { ArrowLeft: S.sec - w / 100, ArrowRight: S.sec + w / 100, PageUp: S.sec + w / 10, PageDown: S.sec - w / 10, Home: 0, End: S.total }[e.key];
      if (to == null) return;
      e.preventDefault();
      setTime(to);
      $(id + 'Rule').focus();
    };
  }

  /* The counts that a reader looks for first. Each one stands on the page that its link opens, and a
     count of zero gives no entry. The list grades nothing. */
  function notes(r) {
    const m = r.morph || {},
      out = [];
    const add = (n, one, many, ev, to) => {
      if (n > 0) out.push(`<li><a href="#${to}"><b>${esc(n.toLocaleString('en-US'))}</b> ${n === 1 ? one : many} ${badge(ev)}</a></li>`);
    };
    add(m.nPVC, 'PVC', 'PVCs', 'PVCs (V)', 'morphSection');
    add(m.nPAC, 'PAC', 'PACs', 'PACs (S)', 'morphSection');
    add(surges(r) ? (r.cvhr.events || []).length : 0, 'heart-rate surge', 'heart-rate surges', 'CVHR events', 'cvhrCard');
    add((r.epochsRefused || []).length, '5-minute window left out', '5-minute windows left out', 'Beat coverage', 'qualitySection');
    add((r.flatSpans || []).length, 'stretch with a flat trace', 'stretches with a flat trace', 'Beat coverage', 'qualitySection');
    return out.length ? `<h3>Counts of this night</h3><ul>${out.join('')}</ul>` : '';
  }

  /** Called by `renderOverview` for each recording that the page shows. */
  function render(scope) {
    const el = $('nightTl'),
      r = scope.data;
    if (!el || !r) return;
    S.scope = scope;
    S.r = r;
    S.total = window.ECGUI.recordedSec(scope);
    S.second = null;
    const key = [r.t0Ms, scope.N, scope.fs].join('|');
    /* The same recording comes again when a second sensor file is added: the line keeps its place. */
    if (key !== S.key) {
      S.key = key;
      S.span = null;
      S.sec = sampleToSec(scope.view.start + scope.view.span / 2, scope.times, scope.peakSamp, scope.fs);
    }
    const list = $('nightNotes');
    if (list) list.innerHTML = notes(r);
    build();
    setView();
    draw();
    setTime(S.sec);
    if (window.ECGSleep) window.ECGSleep.render(scope);
  }

  if (typeof MutationObserver === 'function' && document.body) new MutationObserver(() => S.r && marks()).observe(document.body, { attributes: true, attributeFilter: ['data-dx'] });

  window.ECGNight = { render, scopeMoved, setTime, time: () => S.sec, sampleToSec, gaps, epochGaps, signalSpans, notes, skipped, searched, hrGaps, why, second, bindSecond, LANES };
})();
