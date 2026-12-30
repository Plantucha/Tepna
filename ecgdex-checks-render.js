/*
 * ecgdex-checks-render.js: the tiles and the charts of the Signal Quality, Cross-checks and Sensor Clock pages
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. Each number and each series comes from the analysis. This file counts rows into windows and
 * bands, and it takes the difference of two lines that the page already draws. A value that the analysis
 * refused stays a dash with its reason, and a window with no value stays a gap.
 */
(() => {
  'use strict';
  const doc = document,
    $ = (id) => doc.getElementById(id),
    fin = Number.isFinite;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const num = (n) => n.toLocaleString('en-US');
  const NONE = 'the analysis stated no reason';
  const none = (why) => 'unmeasured · ' + esc(why || NONE);
  const WINDOW = 300;
  const HOLE_SEC = 5; // as in the signal lane of ecgdex-night-render.js

  /** Seconds as text: `55 s`, `8 min 54 s`. */
  function secs(s) {
    const n = Math.round(s);
    return n < 60 ? `${n} s` : `${Math.floor(n / 60)} min ${n % 60} s`;
  }
  const sum = (list) => list.reduce((a, g) => a + g.b - g.a, 0);

  /** A tile whose value can be absent. `why` stands in the place of the note. */
  function tile(icon, name, label, v, unit, sub, why) {
    const ok = v != null && v !== '';
    return window.ECGUI.ovTile(icon, name, label, ok ? v : '—', unit, ok ? sub : none(why), '');
  }
  const val = (v, d) => (fin(v) ? (d == null ? String(v) : v.toFixed(d)) : null);

  // ── Series ─────────────────────────────────────────────────────────────

  /** One row for each five-minute window of the analysis. A refused window has no value. */
  function windows(r, get) {
    const kept = (r.epochs || []).map((e) => ({ a: e.startSec, b: e.startSec + WINDOW, y: get(e) }));
    const refused = (r.epochsRefused || []).map((e) => ({ a: e.tMin * 60, b: e.tMin * 60 + WINDOW, y: null, why: e.reason }));
    return kept.concat(refused).sort((p, q) => p.a - q.a);
  }

  /** The number of corrected intervals in each window. */
  function corrected(r) {
    const at = r.ttSec,
      flag = r.nnCorrected;
    if (!at || !flag || at.length !== flag.length) return [];
    const list = windows(r, () => 0);
    let k = 0;
    for (let i = 0; i < at.length; i++) {
      if (!flag[i]) continue;
      while (k < list.length && at[i] >= list[k].b) k++;
      if (k < list.length && at[i] >= list[k].a && list[k].y != null) list[k].y++;
    }
    return list;
  }

  /** The probability that the sleep network gives to the stage that it chose, for each 30 s. It has a value
      only where the stage lane of the first page draws a stage: a refused five-minute window is a gap. */
  function stageSure(r) {
    const net = r.stageNet;
    if (r.ambulatory || !r.longRec || !r.stageMin || !net || !Array.isArray(net.epochs)) return [];
    const step = net.epochSec,
      cut = new Set();
    for (const w of r.epochsRefused || []) for (let i = Math.round((w.tMin * 60) / step), k = 0; k < Math.round(WINDOW / step); i++, k++) cut.add(i);
    return net.epochs.map((e, i) => ({ a: i * step, b: (i + 1) * step, y: e.stage && !cut.has(i) && Array.isArray(e.posterior) ? Math.max(...e.posterior) : null }));
  }
  function median(ys) {
    const s = ys.filter(fin).sort((a, b) => a - b);
    if (!s.length) return null;
    return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  }

  // ── Drawing ────────────────────────────────────────────────────────────

  function ticks(total, t0Ms, room) {
    const hours = [1, 2, 3, 4, 6, 12].find((h) => total / 3600 / h <= room) || 24;
    const step = total < 5400 ? Math.max(60, Math.ceil(total / 60 / room) * 60) : hours * 3600;
    const off = t0Ms == null ? 0 : (((t0Ms / 1000) % step) + step) % step;
    const out = [];
    for (let s = off ? step - off : 0; s <= total; s += step)
      out.push({ s, t: t0Ms == null ? (step < 3600 ? `${Math.round(s / 60)} min` : `${s / 3600} h`) : new Date(t0Ms + s * 1000).toISOString().slice(11, 16) });
    return out;
  }

  /**
   * One series against the time of the recording.
   * `c.pts` holds rows `{a, b, y}` in seconds. `form` is `step` (one level for each row), `bar` or `line`.
   */
  function timeChart(c) {
    const have = c.pts.filter((p) => fin(p.y));
    const head = `<div class="mini-h">${window.evBadge(c.label)}${c.name}</div>`;
    if (have.length < 2) return `<div class="nt-c ck-c">${head}<div class="nt-none">${esc(c.empty || 'No value for this recording.')}</div></div>`;
    const phone = typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches;
    const W = phone ? 360 : c.wide ? 1300 : 430,
      H = c.wide ? 190 : 170,
      P = { l: 50, r: 10, t: 10, b: 24 };
    const ys = have.map((p) => p.y);
    let lo = c.lo != null ? Math.min(c.lo, ...ys) : Math.min(...ys),
      hi = c.hi != null ? Math.max(c.hi, ...ys) : Math.max(...ys);
    if (c.even) {
      hi = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
      lo = -hi;
    }
    if (hi === lo) hi = lo + 1;
    const sx = (s) => P.l + (Math.max(0, Math.min(c.total, s)) / c.total) * (W - P.l - P.r),
      sy = (y) => H - P.b - ((y - lo) / (hi - lo)) * (H - P.t - P.b),
      n1 = (v) => v.toFixed(1),
      f = (v) => (c.even && v > 0 ? '+' : '') + v.toFixed(c.digits);
    const hint = (p) => `<title>${clock(p.a, c.t0Ms)}: ${f(p.y)}${c.unit ? ' ' + c.unit : ''}</title>`;
    let mark = '';
    if (c.form === 'bar') {
      for (const p of have)
        mark += `<rect class="ck-b" x="${n1(sx(p.a) + 0.5)}" y="${n1(sy(p.y))}" width="${n1(Math.max(1, sx(p.b) - sx(p.a) - 1))}" height="${n1(H - P.b - sy(p.y))}">${hint(p)}</rect>`;
    } else {
      let d = '',
        last = null;
      for (const p of c.pts) {
        if (!fin(p.y)) {
          last = null;
          continue;
        }
        const join = last && p.a - last.b <= (last.b - last.a) / 2;
        if (c.form === 'line') d += `${join ? 'L' : 'M'}${n1(sx((p.a + p.b) / 2))} ${n1(sy(p.y))}${join ? '' : 'h.01'}`;
        else d += `${join ? 'L' : 'M'}${n1(sx(p.a))} ${n1(sy(p.y))}H${n1(sx(p.b))}`;
        last = p;
      }
      mark = `<path class="nt-l" d="${d}"/>`;
      if (have.length <= 400)
        for (const p of have) mark += `<rect class="ck-hit" x="${n1(sx(p.a))}" y="${P.t}" width="${n1(Math.max(1, sx(p.b) - sx(p.a)))}" height="${H - P.t - P.b}">${hint(p)}</rect>`;
    }
    const holes = (c.holes || [])
      .map(
        (g) =>
          `<rect class="${g.reason === 'untrusted-beats' ? 'ck-amb' : 'ck-hole'}" x="${n1(sx(g.a))}" y="${g.reason === 'untrusted-beats' ? H - P.b - 8 : P.t}" width="${n1(Math.max(2, sx(g.b) - sx(g.a)))}" height="${g.reason === 'untrusted-beats' ? 8 : H - P.t - P.b}"><title>${window.ECGNight ? window.ECGNight.why(g.reason) : esc(g.reason)}: ${secs(g.b - g.a)}</title></rect>`
      )
      .join('');
    const yAt = c.even ? [lo, 0, hi] : [lo, hi];
    const grid = yAt
      .map((v) => `<path class="nt-ax" d="M${P.l} ${n1(sy(v))}H${W - P.r}"/><text x="${P.l - 6}" y="${n1(sy(v) + 4)}" text-anchor="end">${v === 0 && c.even ? '0' : f(v)}</text>`)
      .join('');
    const xs = ticks(c.total, c.t0Ms, c.wide && !phone ? 12 : 5);
    const axis = xs.map((t) => `<text x="${n1(sx(t.s))}" y="${H - 6}" text-anchor="${sx(t.s) < P.l + 14 ? 'start' : sx(t.s) > W - 30 ? 'end' : 'middle'}">${t.t}</text>`).join('');
    const said = `${c.name}: ${num(have.length)} values from ${f(Math.min(...ys))} to ${f(Math.max(...ys))} ${c.unit}`.trim();
    return `<div class="nt-c ck-c">${head}<svg viewBox="0,0,${W},${H}" role="img" aria-label="${esc(said)}"><defs><pattern id="ckHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path class="ck-hl" d="M0 0V6"/></pattern></defs>${holes}${grid}${mark}${axis}</svg><p class="ck-cap">${c.cap}</p></div>`;
  }
  function clock(sec, t0Ms) {
    if (t0Ms != null) return new Date(t0Ms + sec * 1000).toISOString().slice(11, 16);
    return `${Math.round(sec / 60)} min`;
  }

  /** Horizontal bars with a name and a value on each row. */
  function barList(c) {
    const head = `<div class="mini-h">${c.label ? window.evBadge(c.label) : ''}${c.name}</div>`;
    if (!c.rows.length) return `<div class="nt-c ck-c">${head}<div class="nt-none">${esc(c.empty || 'No value for this recording.')}</div></div>`;
    const top = c.max || Math.max(...c.rows.map((x) => x.v)) || 1;
    const rows = c.rows
      .map((x) => `<div class="ck-row"><span>${x.name}</span><i><u style="width:${((100 * x.v) / top).toFixed(2)}%"${x.v > 0 ? '' : ' hidden'}></u></i><b>${x.text}</b></div>`)
      .join('');
    return `<div class="nt-c ck-c">${head}<div class="ck-bars">${rows}</div><p class="ck-cap">${c.cap}</p></div>`;
  }

  // ── Signal Quality ─────────────────────────────────────────────────────

  function qualityTiles(r) {
    const m = r.morph || {},
      out = window.ECGNight ? window.ECGNight.hrGaps(r) : [],
      sure = stageSure(r).map((p) => p.y),
      ref = (r.epochsRefused || []).length,
      ep = (r.epochs || []).length;
    const gap = r.nGaps ? ` · ${r.nGaps} gap${r.nGaps === 1 ? '' : 's'}` : '';
    const sureMid = median(sure);
    return (
      tile('check', 'Usable signal', 'Analyzable', val(r.analyzablePct), '%', `clean beats ${val(r.cleanBeatPct) || '—'} % × beat coverage`, r.analyzablePctReason) +
      tile(
        'pulse',
        'Signal present',
        'Beat coverage',
        val(r.coveragePct),
        '%',
        r.spanMin == null ? `${val(r.activeMin) || '—'} min covered` : `${val(r.activeMin) || '—'} of ${r.spanMin} min${gap}`,
        r.coveragePctReason
      ) +
      tile('heart', 'Mean beat score', 'Mean SQI', val(r.meanSQI), '', 'from 0 to 1, one score for each beat', '') +
      tile('list', 'Beats found', 'Beats', r.peaks && r.peaks.length ? num(r.peaks.length) : null, '', fin(r.nBeats) ? `${num(r.nBeats)} intervals used for HRV` : '', 'no beat was found') +
      tile(
        'info',
        'Beats not assessed',
        'Beats',
        fin(m.beatsUnassessed) ? num(m.beatsUnassessed) : null,
        '',
        'shape or timing is not clear, so the beat has no class',
        'no beat class for this recording'
      ) +
      tile(
        'bars',
        'Corrected intervals',
        'Correction rate',
        val(r.correctionRate),
        '%',
        fin(r.nCorrected) ? `${num(r.nCorrected)} replaced, as a share of all found intervals` : '',
        r.correctionRateReason
      ) +
      tile(
        'clock',
        'Left out of heart rate',
        'Beat coverage',
        r.cvhr && r.cvhr.hrAbsentSec ? secs(sum(out)) : null,
        '',
        `in ${out.length} part${out.length === 1 ? '' : 's'} of the recording`,
        'no heart-rate line for this recording'
      ) +
      tile('wave', 'Flat signal', 'Flatline share', fin(r.flatSec) ? secs(r.flatSec) : null, '', 'total time with a flat trace', '') +
      tile('grid', 'Windows used', 'Epoch population', ep + ref ? num(ep) : null, '', `of ${num(ep + ref)} five-minute windows`, 'the recording is too short for a window') +
      tile(
        'bed',
        'Sleep estimate, own confidence',
        'Total sleep',
        sureMid == null ? null : sureMid.toFixed(2),
        '',
        'median of the network, 0 to 1<br>not an accuracy',
        r.stagesReason || 'no sleep estimate for this recording'
      )
    );
  }

  const BANDS = [
    ['0.95 to 1.00', 0.95],
    ['0.90 to 0.95', 0.9],
    ['0.80 to 0.90', 0.8],
    ['0.50 to 0.80', 0.5],
    ['below 0.50', -Infinity]
  ];
  function scoreBands(sqi) {
    const n = BANDS.map(() => 0);
    let all = 0;
    for (const v of sqi || []) {
      if (!fin(v)) continue;
      n[BANDS.findIndex((b) => v >= b[1])]++;
      all++;
    }
    return all ? BANDS.map((b, i) => ({ name: b[0], v: n[i], text: num(n[i]) })) : [];
  }
  function causeRows(r) {
    const by = new Map();
    for (const g of window.ECGNight ? window.ECGNight.hrGaps(r) : []) by.set(g.reason, (by.get(g.reason) || 0) + g.b - g.a); // absence-ok: a sum starts at 0
    return [...by].sort((p, q) => q[1] - p[1]).map(([k, v]) => ({ name: window.ECGNight.why(k), v, text: secs(v) }));
  }
  const GRADES = ['measured', 'validated', 'emerging', 'experimental', 'heuristic'];
  function gradeRows(reg) {
    const n = {};
    for (const k of Object.keys(reg || {})) n[reg[k].evidence] = (n[reg[k].evidence] || 0) + 1; // absence-ok: a count starts at 0
    return GRADES.filter((g) => n[g]).map((g) => ({ name: g === 'heuristic' ? 'rule of thumb' : g, v: n[g], text: String(n[g]) }));
  }

  /* The stretches of the beats that the analysis left out of the variability numbers. The filter drops a beat for its
     own score, and also for the confidence of the beats near it. */
  function leftOut(t, tt) {
    const kept = new Set(tt),
      out = [];
    for (let k = 0; k < t.length; k++) {
      if (kept.has(t[k])) continue;
      if (k && out.length && !kept.has(t[k - 1])) out[out.length - 1].b = t[k] + 0.5;
      else out.push({ a: t[k] - 0.5, b: t[k] + 0.5 });
    }
    return out;
  }

  /** The recorded time in parts. A second takes the first cause that fits it: the cut, then no beat, then low quality.
      The cut and the holes are those of the signal lane. The lane marks only the single beats of a low score, so the
      part of low quality is longer here than in the lane. */
  function timeParts(r, total, toSec) {
    const F = window.DexForms,
      o = { title: 'Recorded Time', label: 'Coverage' };
    const t = r.times || [];
    if (!window.ECGNight || !toSec || !t.length || !(total > 0)) return F.absent(o, 'the analysis found no beat in this recording');
    if (!r.tt) return F.absent(o, 'the analysis did not name the beats that it used');
    const { out } = window.ECGNight.signalSpans(r, total, toSec),
      cut = (g) => g.reason === 'settling time' || g.reason === 'end-cut';
    const none = out.filter((g) => !cut(g)),
      last = t[t.length - 1];
    /* The lane draws a hole between two beats. The time before the first beat and after the last one counts here too. */
    if (t[0] > HOLE_SEC) none.push({ a: 0, b: t[0] });
    if (total - last > HOLE_SEC) none.push({ a: last, b: total });
    const s = F.split(total, [
      { k: 'off', spans: out.filter(cut) },
      { k: 'none', spans: none },
      { k: 'low', spans: leftOut(t, r.tt) }
    ]);
    return F.timeBar(
      Object.assign(o, {
        say: 'used for the numbers',
        parts: [
          { k: 'on', name: 'Used', sec: s.rest, label: 'Coverage' },
          { k: 'low', name: 'Low signal quality', sec: s.low, label: 'Mean SQI', why: 'left out of the variability numbers' },
          { k: 'off', name: 'Start and end left out', sec: s.off, label: 'Coverage', why: 'the sensor settles at the start, and the end is a precaution' },
          { k: 'none', name: 'No signal', sec: s.none, label: 'Coverage', why: `no beat found, or a flat trace, for more than ${HOLE_SEC} seconds` }
        ]
      })
    );
  }
  function qualityCharts(r, total, toSec) {
    const base = { total, t0Ms: r.t0Ms },
      out = window.ECGNight ? window.ECGNight.hrGaps(r) : [],
      T = r.sqiTerms,
      few = 'This chart needs two or more five-minute windows.';
    const part = (name, v) => (fin(v) ? [{ name, v, text: v.toFixed(3) }] : []);
    const score = timeChart(
      Object.assign({}, base, {
        name: 'Where the signal was good, and what was left out',
        label: 'Mean SQI',
        unit: '',
        digits: 2,
        pts: windows(r, (e) => e.sqi),
        lo: 0.9,
        hi: 1,
        holes: out,
        wide: true,
        empty: few,
        cap: '<i class="ck-k line"></i>mean beat score of one five-minute window <i class="ck-k hole"></i>no beats, or the start and the end that the analysis cuts <i class="ck-k amb"></i>beats not reliable enough for the heart rate. The axis does not start at 0.'
      })
    );
    const six =
      timeChart(
        Object.assign({}, base, {
          name: 'Corrected intervals in each window',
          label: 'Correction rate',
          unit: 'corrected',
          digits: 0,
          form: 'bar',
          lo: 0,
          pts: corrected(r),
          empty: few,
          cap: 'Number of intervals in five minutes that the filter replaced.'
        })
      ) +
      timeChart(
        Object.assign({}, base, {
          name: 'Sleep estimate: confidence of the network',
          label: 'Total sleep',
          unit: '',
          digits: 2,
          lo: 0.25,
          hi: 1,
          pts: stageSure(r),
          empty: r.stagesReason || 'No sleep estimate for this recording.',
          cap: 'Probability of the chosen stage in each 30 s. With four stages, 0.25 is a guess. High confidence is not accuracy.'
        })
      ) +
      barList({ name: 'Beats in each score band', label: 'Mean SQI', rows: scoreBands(r.sqi), cap: 'Number of beats. A higher score is a cleaner beat.' }) +
      barList({
        name: 'What the beat score reads',
        label: 'Mean SQI',
        max: 1,
        rows: T ? part('Peak shape (kSQI)', T.kSQI).concat(part('Two detectors agree (bSQI)', T.bSQI), part('Beat spacing', T.rrPlaus), part('Signal range', T.ampOK)) : [],
        cap: 'Mean of each part over all beats, from 0 to 1.'
      }) +
      barList({ name: 'Left out of the heart rate, by cause', label: 'Beat coverage', rows: causeRows(r), empty: 'No part was left out.', cap: 'Time that has no point on the heart-rate line.' }) +
      barList({ name: 'ECGDex measures at each evidence grade', rows: gradeRows(window.ECG_REGISTRY), cap: 'The grade belongs to the method. It is the same for every night.' });
    return (
      `${timeParts(r, total, toSec)}<div class="card">${score}</div><div class="card"><div class="nt-grid ck-grid">${six}</div></div>` +
      '<div class="q-note ck-limit"><b>A clean signal does not make a method valid.</b> One chest lead cannot show what a 12-lead ECG shows. No number on these pages is a diagnosis. A doctor must confirm a rhythm finding.</div>'
    );
  }

  // ── Cross-checks ───────────────────────────────────────────────────────

  /* The words of the card below each tile (`_accCardConsensus` in the app). */
  const NOPLACE = 'the motion file has no place on the ECG clock',
    NOVOTE = {
      'no-motion-range': 'no movement range: too few windows moved, or most of them did',
      'no-motion-data': 'no window holds enough motion samples to vote',
      'too-few-votes': 'fewer than three windows hold a stage and a clear motion vote'
    };
  function checkTiles(r, hr, rr) {
    const D = r.driftProfile && r.driftProfile.night,
      ax = r.hostAxis,
      ex = r._accEx,
      ag = ex && ex.agreement,
      co = ex && ex.consensus,
      sign = (v) => (v > 0 ? '+' : '') + v.toFixed(1),
      noAcc = 'no chest motion file is loaded',
      place = ex && ex.off == null;
    const refused = ax && ax.applied === false;
    return (
      tile(
        'heart',
        'Heart rate difference',
        'Mean abs error',
        hr ? val(hr.mae) : null,
        'bpm',
        hr ? `mean of single seconds, largest ${hr.maxErr}<br>${num(hr.n)} of ${num(hr.comparableSec)} s` : '',
        r.deviceHR ? 'no second holds both values' : 'no strap heart-rate file is loaded'
      ) +
      tile(
        'list',
        'Intervals used here',
        'Beats',
        rr ? num(rr.nSelf) : null,
        '',
        rr ? (rr.devReason ? esc(short(rr.devReason)) : `the strap gave ${num(rr.nDev)} after the same cleaning`) : '',
        r.deviceRR ? 'the strap file holds no interval' : 'no strap interval file is loaded'
      ) +
      tile(
        'wave',
        'Breathing difference',
        'Mean Δ (bias)',
        ag && fin(ag.meanDelta) ? sign(ag.meanDelta) : null,
        '/min',
        ag ? `chest motion minus heart rhythm, ${ag.n} windows` : '',
        !r.deviceACC ? noAcc : place ? NOPLACE : 'too few windows hold both breathing rates'
      ) +
      tile(
        'bed',
        'Sleep against motion',
        'Sleep-Stage Consensus (ACC Motion Vote)',
        co && fin(co.rate) ? co.rate : null,
        '%',
        co ? `the two agree in ${co.nVoted - co.nConflict} of ${co.nVoted} windows` : '',
        !r.deviceACC ? noAcc : NOVOTE[ex && ex.consensusReason] || (place ? NOPLACE : 'no sleep estimate to compare')
      ) +
      tile(
        'clock',
        'Strap clock',
        'Night drift',
        D && !refused ? val(D.ppm, 1) : null,
        'ppm',
        D && fin(D.spanMs) ? `${Math.abs((D.ppm * D.spanMs) / 1e9).toFixed(2)} s over ${(D.spanMs / 3.6e6).toFixed(1)} h` : '',
        short(refused ? ax.reason || 'the clock engine did not use this rate' : (r.driftProfile && r.driftProfile.nightReason) || 'the file has no second clock')
      )
    );
  }
  function hrDiff(r, hr, total) {
    if (!hr || !hr.overlay || !hr.overlay.length) return '';
    const half = hr.overlayStepSec / 2;
    return timeChart({
      total,
      t0Ms: r.t0Ms,
      wide: true,
      form: 'line',
      even: true,
      name: 'Heart-rate difference',
      label: 'Mean abs error',
      unit: 'bpm',
      digits: 1,
      pts: hr.overlay.map((o) => ({ a: o.t - half, b: o.t + half, y: fin(o.ecg) && fin(o.dev) ? o.ecg - o.dev : null })),
      empty: 'Too few points hold both values.',
      cap: `ECG minus strap, in bpm. Each point is the difference of two medians over ${hr.overlayStepSec} s, so a short difference does not show here.`
    });
  }

  // ── Sensor Clock ───────────────────────────────────────────────────────

  const RATES = 8;
  function rateBands(list) {
    const ys = list.map((w) => w.ppm).filter(fin);
    if (ys.length < 2) return [];
    const lo = Math.min(...ys),
      hi = Math.max(...ys);
    if (hi === lo) return [{ name: `${lo.toFixed(1)}`, v: ys.length, text: String(ys.length) }];
    const step = Math.max(1, Math.ceil((hi - lo) / RATES / 5) * 5),
      from = Math.floor(lo / step) * step,
      n = Array(Math.floor((hi - from) / step) + 1).fill(0);
    for (const y of ys) n[Math.floor((y - from) / step)]++;
    return n.map((v, i) => ({ name: `${from + i * step} to ${from + (i + 1) * step}`, v, text: String(v) }));
  }
  function clockCharts(r, total) {
    const dp = r.driftProfile,
      list = (dp && dp.windows) || [];
    if (!list.length) return '';
    const len = dp.epochSec || WINDOW;
    const rows = (k) => list.map((w) => ({ a: w.tMin * 60, b: w.tMin * 60 + len, y: fin(w[k]) ? w[k] : null }));
    const base = { total, t0Ms: r.t0Ms, empty: 'Too few windows hold a value.' };
    return (
      `<div class="card"><div class="nt-grid ck-grid">` +
      timeChart(
        Object.assign({}, base, {
          name: 'Spread inside each window',
          label: 'Host divergence',
          unit: 'ms',
          digits: 1,
          lo: 0,
          pts: rows('residRangeMs'),
          cap: 'Highest minus lowest clock difference in five minutes, in ms. This is mostly the jitter of the arrival times.'
        })
      ) +
      timeChart(
        Object.assign({}, base, {
          name: 'Clock pairs in each window',
          label: 'Epoch population',
          unit: 'pairs',
          digits: 0,
          lo: 0,
          form: 'bar',
          pts: rows('anchors'),
          cap: 'One pair is one row with a sensor time and an arrival time.'
        })
      ) +
      barList({ name: 'Windows at each clock rate', label: 'Per-window rate', rows: rateBands(list), empty: base.empty, cap: 'Number of windows. The rate is in ppm, millionths of the time.' }) +
      '</div></div>'
    );
  }

  // ── Page ───────────────────────────────────────────────────────────────

  let cur = null;
  const BODIES = ['hrBody', 'valBody', 'accBody'];
  function put(id, html) {
    const el = $(id);
    if (!el) return;
    el.innerHTML = html;
    el.hidden = !html;
  }
  /** The comparison of the beat intervals with the strap, or null with no strap file. The Whole Night page reads it too. */
  const strapNight = (r) => (r.deviceRR ? window.ECGDSP.validateNight(r) : null);
  /* The app fills the cards of this page later than the first screen, so the tiles are written again then. */
  function checks() {
    if (!cur) return;
    const r = cur.r,
      D = window.ECGDSP;
    const any = !!((r.deviceRR && r.deviceRR.length) || (r.deviceHR && r.deviceHR.length) || r.deviceACC);
    const hr = any && r.deviceHR ? D.validateHR(r.cvhr && r.cvhr.hrSeries, r.deviceHR, r.t0Ms) : null,
      night = any ? strapNight(r) : null;
    put('ckTiles', any ? checkTiles(r, hr, night && night.v) : '');
    put('hrDiff', hrDiff(r, hr, cur.total));
    if ($('ckNote')) $('ckNote').hidden = !any;
  }
  function render(scope) {
    const r = scope.data;
    if (!r || !$('qlTiles')) return;
    cur = { r, total: window.ECGUI.recordedSec(scope) };
    /* The direction of the main wave stands at each PVC count and on Signal Quality. */
    for (const [id, full] of [
      ['wvQuality', true],
      ['wvEctopy', false],
      ['wvKlopytat', false]
    ])
      put(id, window.ECGUI.waveNotice(r.mainWave, full, id === 'wvKlopytat' && !!(r.morph && r.morph.oppositeIdx)));
    put('qlTiles', qualityTiles(r));
    put('qlCharts', qualityCharts(r, cur.total, window.ECGNight && ((i) => window.ECGNight.sampleToSec(i, scope.times, scope.peakSamp, scope.fs))));
    put('ckClock', clockCharts(r, cur.total));
    checks();
    say($('sqTableCard'));
  }

  /** A channel tile with no value names its reason. The table prints the reason in its closed notes. */
  function say(box) {
    if (!box) return;
    const why = {};
    for (const n of box.querySelectorAll('.sq-note-row')) {
      const k = n.querySelector('.sq-note-k'),
        w = n.querySelector('.sq-why');
      if (k && w) why[k.textContent] = short(w.textContent);
    }
    for (const t of box.querySelectorAll('.sq-stat')) {
      if (!t.querySelector('.sq-val-abs') || t.querySelector('.ck-why')) continue;
      const [name, chan] = ['.q-lbl', '.sq-sub-ch'].map((q) => (t.querySelector(q) || {}).textContent);
      const p = doc.createElement('div');
      p.className = 'q-sub ck-why';
      p.textContent = 'unmeasured · ' + (why[`${name} \u00b7 ${chan}`] || 'the scope note of this channel gives the reason');
      t.appendChild(p);
    }
  }
  /** The first sentence of a reason, with no code word in front. */
  const short = (t) =>
    t
      .replace(/^[a-z-]+: |`/g, '')
      .split(/\. |Details/)[0]
      .trim();

  if (typeof MutationObserver === 'function' && doc.body) {
    const again = new MutationObserver(checks);
    for (const id of BODIES) if ($(id)) again.observe($(id), { childList: true });
    /* The app writes the channel table again after a late file. */
    if ($('sqTableCard')) new MutationObserver(() => say($('sqTableCard'))).observe($('sqTableCard'), { childList: true });
  }

  window.ECGChecks = {
    timeParts,
    strapNight,
    render,
    say,
    qualityTiles,
    qualityCharts,
    checkTiles,
    hrDiff,
    clockCharts,
    windows,
    corrected,
    stageSure,
    scoreBands,
    gradeRows,
    rateBands,
    timeChart,
    secs
  };
})();
