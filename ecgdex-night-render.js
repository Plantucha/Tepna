/*
 * ecgdex-night-render.js: the timeline of the Whole Night page
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. Each lane draws a series that the analysis already holds. This file calculates no metric
 * and sets no exclusion rule. Hatching marks a stretch that the analysis left out, and the title of the
 * hatched block gives the reason. `dex-timeline-render.js` draws the lanes and moves the one time line; this
 * file gives it the lanes of the ECG and moves the ECG below them.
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
  const { gaps, at, counts, reasonText, create } = window.DexTimeline;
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
  const why = (code) => reasonText(WORDS, code);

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

  // ── what the analysis left out ───────────────────────────────────────────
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
      none: NO_SURGE,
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

  // ── the block on the page ────────────────────────────────────────────────
  let scope = null, // the recording that the page shows
    fromScope = false;
  const secAt = (samp) => sampleToSec(samp, scope.times, scope.peakSamp, scope.fs);
  const TL = create({
    el: 'nightTl',
    id: 'tl',
    chip: 'tlChip',
    lanes: LANES,
    lane: (def) => def.make(scope.data, window.ECGUI.recordedSec(scope), secAt),
    words: WORDS,
    how: 'Left: the value at the blue line. Drag to move the line, and the ECG follows. Click a lane to open its page at that time.',
    key: '<span><i class="tl-bar low key"></i>beats of low quality</span>',
    spans: [
      [null, 'Night'],
      [3600, '1 h'],
      [600, '10 min'],
      [10, '10 s']
    ],
    events: () => (scope.data.events || []).map((e) => e._sec),
    /* The ECG goes with the line. `quiet` leaves it where it is, because the ECG itself asked for the move. */
    onTime: (sec, quiet) => {
      const samp = window.ECGUI.secToSample(sec, scope.times, scope.peakSamp, scope.fs);
      scope.cur = Math.max(0, Math.min(scope.N, samp));
      fromScope = true;
      if (quiet) scope.draw();
      else scope.goToSec(scope.cur / scope.fs);
      fromScope = false;
    },
    /* From 10 minutes down the ECG can show the same stretch, so it takes the same length. */
    onSpan: (sec) => {
      if (sec == null || sec > 600) return false;
      scope.setSpanSec(sec);
      const sel = $('spanSel');
      if (sel) sel.value = String(sec);
      return true;
    },
    /* The number is the seconds in one unit of the x axis of that chart. */
    charts: { tachoBody: 60, trendBody: 60, hvTrendBody: 60, cvhrBody: 60, hypnoBody: 60, stabilityBody: 3600, crcBody: 60, morphIntervals: 60 }
  });
  /** A chart of the whole night for another page, with the same line. `ids` names its lanes in their order. */
  function second(id, ids) {
    const all = LANES.concat(LOCK);
    return TL.second(
      id,
      ids.map((k) => all.find((l) => l.id === k))
    );
  }
  /** The ECG moved by its own controls. The line stays when it is still in the ECG window. */
  function scopeMoved(sc) {
    if (fromScope || !sc || sc !== scope || !sc.data || sc.cur == null) return;
    const { start, span } = sc.view;
    if (sc.cur >= start && sc.cur <= start + span) return;
    TL.setTime(secAt(start + span / 2), true);
  }

  /* The counts that a reader looks for first. Each one stands on the page that its link opens, and a
     count of zero gives no entry. The list grades nothing. */
  function notes(r) {
    const m = r.morph || {};
    return counts('Counts of this night', [
      { n: m.nPVC, one: 'PVC', many: 'PVCs', ev: 'PVCs (V)', to: 'morphSection' },
      { n: m.nPAC, one: 'PAC', many: 'PACs', ev: 'PACs (S)', to: 'morphSection' },
      { n: surges(r) ? (r.cvhr.events || []).length : 0, one: 'heart-rate surge', many: 'heart-rate surges', ev: 'CVHR events', to: 'cvhrCard' },
      { n: (r.epochsRefused || []).length, one: '5-minute window left out', many: '5-minute windows left out', ev: 'Beat coverage', to: 'qualitySection' },
      { n: (r.flatSpans || []).length, one: 'stretch with a flat trace', many: 'stretches with a flat trace', ev: 'Beat coverage', to: 'qualitySection' }
    ]);
  }

  /** Called by `renderOverview` for each recording that the page shows. */
  function render(sc) {
    const r = sc.data;
    if (!$('nightTl') || !r) return;
    scope = sc;
    const list = $('nightNotes');
    if (list) list.innerHTML = notes(r);
    TL.open({ key: [r.t0Ms, sc.N, sc.fs].join('|'), total: window.ECGUI.recordedSec(sc), t0Ms: r.t0Ms, sec: secAt(sc.view.start + sc.view.span / 2) });
    if (window.ECGSleep) window.ECGSleep.render(sc);
  }

  window.ECGNight = {
    render,
    scopeMoved,
    setTime: TL.setTime,
    time: TL.time,
    sampleToSec,
    gaps,
    epochGaps,
    signalSpans,
    notes,
    skipped,
    searched,
    hrGaps,
    why,
    second,
    bindSecond: TL.bindSecond,
    LANES
  };
})();
