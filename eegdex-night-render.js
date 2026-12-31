/*
 * eegdex-night-render.js — Tepna · EEGDex
 * The pages of EEGDex: the number cards, the time lines, the counts and the cards below them.
 *
 * It draws the answer of `EEGDSP.compute` and calculates no result. `EEGUI` calls `render` when a night
 * is on the page and `clear` when it leaves. An absent value prints a dash and its own reason.
 * The parts come from `dex-parts-render.js` and the time line from `dex-timeline-render.js`.
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 */
(function () {
  'use strict';
  if (!window.DexTimeline || !window.DexParts) return;
  const { create, gaps, counts, plot, at } = window.DexTimeline;
  const { tile, chartW, icon } = window.DexParts;

  const $ = (id) => document.getElementById(id);
  const fin = Number.isFinite;
  const ui = () => window.EEGUI;
  const esc = (s) => ui().esc(s);
  const badge = (l) => (window.evBadge ? window.evBadge(l) : '');
  const num = (v, d) => ui().num(v, d);

  const STAGES = ['wake', 'light', 'deep', 'REM'];
  const WORD = { wake: 'Wake', light: 'Light', deep: 'Deep', REM: 'REM' };
  const BANDS = ['delta', 'theta', 'alpha', 'sigma', 'beta'];
  const BAND_NAME = { delta: 'Delta', theta: 'Theta', alpha: 'Alpha', sigma: 'Sigma', beta: 'Beta' };
  const BAND_HZ = { delta: '0.5 to 4 Hz', theta: '4 to 8 Hz', alpha: '8 to 12 Hz', sigma: '12 to 16 Hz', beta: '16 to 30 Hz' };
  const BAND_COL = { delta: 'blue', theta: 'teal', alpha: 'green', sigma: 'purple', beta: 'amber' };
  const GREEK = { delta: 'δ', theta: 'θ', alpha: 'α', sigma: 'σ', beta: 'β' };
  const bandLabel = (k) => GREEK[k] + ' rel';

  /* The reasons that the signal gives. Each other reason comes from the stage model. */
  const SIGNAL = [
    'no-samples',
    'no-sample-rate',
    'epoch-too-short',
    'signal-absent',
    'partial-hole',
    'flat-signal',
    'no-spectrum',
    'no-band-power',
    'rail-run',
    'flat-run',
    'clock-seam',
    'mains-dominated'
  ];
  const REASON_NAME = {
    'no-samples': 'Epoch with no samples',
    'epoch-too-short': 'Epoch too short',
    'signal-absent': 'Every sample absent',
    'partial-hole': 'Hole in an epoch',
    'flat-signal': 'Flat epoch',
    'no-spectrum': 'No spectrum',
    'no-band-power': 'No band power',
    'rail-run': 'Part at the limit',
    'flat-run': 'Flat part',
    'clock-seam': 'Clock break',
    'mains-dominated': 'Mains tone',
    'ambiguous-posterior': 'No clear stage',
    'under-half-measured': 'Too few inputs'
  };
  const WORDS = {
    'no-link': 'no recording here: the file has a gap',
    'other-stage': 'the stored stage is not one of the four classes',
    'no-reason-given': 'no reason given',
    'not-in-export': 'the export does not carry this series',
    'no-stretch-power': 'this NREM stretch has no measured power'
  };
  const words = () => Object.assign({}, ui().ABSENCE_WHY, ui().RESULT_WHY, WORDS);

  /** 7.65 h → "7 h 39 min". */
  function hm(hours) {
    if (!fin(hours)) return '—';
    const m = Math.round(hours * 60);
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
  }
  const span = (sec) => (sec < 60 ? `${num(sec, 0)} s` : sec < 3600 ? `${num(sec / 60, sec % 60 ? 1 : 0)} min` : hm(sec / 3600));

  // ── the night: one second axis for each lane ──────────────────────────────
  let N = null;
  function night(summary, truth, review) {
    const hyp = summary.hypnogram || [],
      H = summary.epochSec || 30,
      t0 = summary.t0Ms;
    /* An epoch behind a gap starts later than its number says, so its own stamp gives its place. A clock
       that steps back has no such order, and the axis is then the epoch number. */
    let secs = hyp.map((e, i) => (t0 != null && e.tMs != null ? (e.tMs - t0) / 1000 : i * H));
    const ordered = secs.every((s, i) => i === 0 || s > secs[i - 1]);
    if (!ordered) secs = hyp.map((_, i) => i * H);
    /* Two neighbour stamps of a recorded clock can sit some ms apart. That is not a gap: `gaps` names none
       under 1 s, so an epoch reaches the next one here also, and one gap stays one stretch. */
    const ends = secs.map((s, i) => (i + 1 < secs.length && secs[i + 1] - s - H <= 1 ? secs[i + 1] : s + H));
    const total = hyp.length ? ends[ends.length - 1] : 0;
    const holes = gaps(
      secs.map((a, i) => ({ a, b: ends[i] })),
      total,
      () => 'no-link'
    );
    const cells = (f) => hyp.map((e, i) => Object.assign({ a: secs[i], b: ends[i] }, f(e, i)));
    const secAt = (epoch) => (epoch < secs.length ? secs[epoch] : total);
    return { s: summary, truth: truth || null, review: !!review, hyp, H, t0: ordered ? t0 : null, secs, ends, total, holes, cells, secAt };
  }
  const reasonOf = (e) => (e.stage == null ? e.absentReason || 'no-reason-given' : STAGES.includes(e.stage) ? null : 'other-stage');
  /** Neighbour cells with one reason are one stretch. */
  function merge(list) {
    const out = [];
    for (const c of list) {
      const last = out[out.length - 1];
      if (last && last.reason === c.reason && c.a - last.b < 0.01) last.b = c.b;
      else out.push({ a: c.a, b: c.b, reason: c.reason });
    }
    return out;
  }
  const whole = (reason) => [{ a: 0, b: N.total, reason }];

  // ── lanes ─────────────────────────────────────────────────────────────────
  /** One value for each epoch. `pick` gives `{ y }` or `{ reason }`. */
  function perEpoch(pick, digits, scale) {
    const cells = N.cells(pick),
      blocks = cells.filter((c) => fin(c.y)),
      absent = blocks.length ? merge(cells.filter((c) => !fin(c.y))).concat(N.holes) : whole((cells[0] && cells[0].reason) || 'no-reason-given');
    return {
      kind: 'step',
      scale,
      blocks,
      absent,
      value: (sec) => {
        const b = at(blocks, sec);
        return b ? num(b.y, digits) : null;
      }
    };
  }
  const own = (key, digits, scale, times) => () =>
    perEpoch((e) => (fin(e[key]) ? { y: e[key] * (times || 1) } : { reason: reasonOf(e) || (N.review ? 'not-in-export' : 'no-reason-given') }), digits, scale);
  function stages(list, reason) {
    const cells = N.cells((e, i) => list(e, i)),
      blocks = [];
    for (const c of cells) {
      if (!c.s) continue;
      const last = blocks[blocks.length - 1];
      if (last && last.s === c.s && c.a - last.b < 0.01) last.b = c.b;
      else blocks.push({ a: c.a, b: c.b, s: c.s });
    }
    const absent = merge(cells.filter((c) => !c.s).map((c) => Object.assign(c, { reason: c.reason || reason }))).concat(N.holes);
    return {
      kind: 'stage',
      blocks,
      absent,
      value: (sec) => {
        const b = at(blocks, sec);
        return b ? b.s : null;
      }
    };
  }
  const stageLane = () => stages((e) => (reasonOf(e) ? { reason: reasonOf(e) } : { s: WORD[e.stage] }));
  function planLane() {
    const plan = (N.truth && N.truth.hypnogram) || [];
    return stages((_, i) => {
      const p = plan[i];
      return p && !p.absent && WORD[p.stage] ? { s: WORD[p.stage] } : { reason: 'signal-absent' };
    });
  }
  function bandLane(key) {
    return () => {
      const series = (N.s.spectra && N.s.spectra.series) || [];
      return perEpoch(
        (e, i) => {
          const c = series[i];
          if (c && c.rel && fin(c.rel[key])) return { y: 100 * c.rel[key] };
          return { reason: (c && c.reason) || (series.length ? e.absentReason : null) || (N.review ? 'not-in-export' : 'no-spectrum') };
        },
        1,
        { lo: 0, hi: 100 }
      );
    };
  }
  /** Each stretch where the signal gives no epoch, with its reason. */
  const lost = () => merge(N.cells((e) => ({ reason: SIGNAL.includes(e.absentReason) ? e.absentReason : null })).filter((c) => c.reason));
  /** The parts of one block outside the stretches of `list`. */
  function without(block, list) {
    const parts = [];
    let from = block.a;
    for (const g of list) {
      if (g.b <= from || g.a >= block.b) continue;
      if (g.a > from) parts.push(Object.assign({}, block, { a: from, b: g.a }));
      from = Math.max(from, g.b);
    }
    if (from < block.b) parts.push(Object.assign({}, block, { a: from }));
    return parts;
  }
  function swaLane() {
    const periods = (N.s.swa && N.s.swa.periods) || [];
    const all = periods.map((p) => ({ a: N.secAt(p.fromEpoch), b: N.secAt(p.toEpoch), y: p.deltaPower }));
    /* The bar of a stretch is one number, but the part with no signal gave nothing to it. So the bar
       stops there, and the hatch takes its place. */
    const out = lost()
        .concat(N.holes)
        .sort((x, y) => x.a - y.a)
        .filter((g) => all.some((b) => b.a < g.b && g.a < b.b)),
      blocks = all.filter((b) => fin(b.y)).flatMap((b) => without(b, out)),
      top = Math.max(0, ...blocks.map((b) => b.y));
    return {
      kind: 'step',
      scale: { lo: 0, hi: Math.ceil(top) || 1 },
      blocks,
      absent: periods.length
        ? all
            .filter((b) => !fin(b.y))
            .flatMap((b) => without({ a: b.a, b: b.b, reason: 'no-stretch-power' }, out))
            .concat(
              out,
              N.holes.filter((g) => !out.includes(g))
            )
        : whole(N.review ? 'not-in-export' : ui().swaReason(N.s) || 'no-reason-given'),
      none: 'no NREM stretch here',
      value: (sec) => {
        if (!periods.length || at(out, sec) || (at(all, sec) && !at(blocks, sec))) return null;
        const b = at(blocks, sec);
        return b ? num(b.y, 1) : 'no NREM stretch here';
      }
    };
  }
  /** Ticks at their own second. The number is the count in the epoch at the line. */
  function ticks(list, noAnswer) {
    const place = (x) => {
      const e = Math.floor(x.atSec / N.H);
      return e < N.secs.length ? N.secs[e] + (x.atSec - e * N.H) : null;
    };
    const events = list
      .map((x) => ({ sec: place(x) }))
      .filter((x) => x.sec != null)
      .sort((a, b) => a.sec - b.sec);
    const absent = noAnswer ? whole(noAnswer) : lost().concat(N.holes);
    return {
      kind: 'tick',
      events,
      absent,
      value: (sec) => {
        if (at(absent, sec)) return null;
        const i = N.secs.findIndex((a, k) => sec >= a && sec < N.ends[k]);
        return i < 0 ? null : String(events.filter((x) => x.sec >= N.secs[i] && x.sec < N.ends[i]).length);
      }
    };
  }
  function spindleLane() {
    const sp = N.s.spindles;
    const none = !sp || (sp.density == null && !(sp.spindles || []).length) ? (N.review ? 'not-in-export' : (sp && sp.reason) || 'no-reason-given') : N.review && !sp.spindles ? 'not-in-export' : null;
    return ticks((sp && sp.spindles) || [], none);
  }
  const plantedLane = () => ticks((N.truth && N.truth.spindles) || [], null);
  /* A part with no sample is a gap of the link and no fault of the signal, so it is hatched. */
  const LINK = ['no-samples', 'signal-absent', 'partial-hole'];
  /** The width of the night, each gap with its hatch and each bad stretch in red. */
  function faultLane(codes) {
    const found = merge(N.cells((e) => ({ reason: codes.includes(e.absentReason) ? e.absentReason : null })).filter((c) => c.reason));
    const low = found.filter((c) => !LINK.includes(c.reason)),
      gap = found.filter((c) => LINK.includes(c.reason));
    return {
      kind: 'band',
      low,
      absent: gap.concat(N.holes),
      value: (sec) => {
        if (at(N.holes, sec) || (codes.length > 1 && at(gap, sec))) return null;
        const l = at(found, sec);
        return l ? (codes.length > 1 ? (REASON_NAME[l.reason] || l.reason).toLowerCase() : 'yes') : codes.length > 1 ? 'present' : 'no';
      }
    };
  }

  const L = {
    stage: { id: 'stage', name: 'Sleep stage', unit: '', ev: 'Hypnogram', to: 'stagesTl', h: 66, make: stageLane, note: 'from one EEG channel' },
    plan: { id: 'plan', name: 'Planned stage', unit: '', ev: '', h: 66, make: planLane, note: 'the plan of the simulator' },
    conf: { id: 'conf', name: 'Model confidence', unit: '', ev: 'Hypnogram', h: 50, col: 'teal', make: own('conf', 2, { lo: 0, hi: 1 }), note: 'of the stage' },
    deep: { id: 'deep', name: 'Deep score', unit: '', ev: 'Hypnogram', h: 50, col: 'blue', make: own('deepScore', 2, { lo: 0, hi: 1 }), note: 'of the model' },
    swa: { id: 'swa', name: 'NREM delta power', unit: '', ev: 'NREM delta power', to: 'wavesTl', h: 54, col: 'blue', make: swaLane, note: 'one bar for a stretch' },
    spindle: { id: 'spindle', name: 'Spindles', unit: 'in this epoch', ev: 'Spindles', to: 'wavesTl', h: 38, col: 'purple', make: spindleLane, note: 'one tick for each' },
    planted: { id: 'planted', name: 'Planted spindles', unit: 'in this epoch', ev: '', h: 38, col: 'green', make: plantedLane, note: 'of the simulator' },
    signal: { id: 'signal', name: 'Signal', unit: '', ev: '% Analyzable', to: 'qualityTl', h: 30, make: () => faultLane(SIGNAL) },
    flat: { id: 'flat', name: 'Flat share', unit: '%', ev: 'Flatline share', h: 50, col: 'amber', make: own('flatShare', 0, { lo: 0, hi: 100 }, 100), note: 'of each epoch' }
  };
  const band = (k, h) => ({ id: k, name: BAND_NAME[k] + ' share', unit: '%', ev: bandLabel(k), to: 'spectrumTl', h: h || 50, col: BAND_COL[k], make: bandLane(k), note: BAND_HZ[k] });
  const here = (l) => Object.assign({}, l, { to: null });

  // ── the five time lines. One line moves them all. ─────────────────────────
  /* Paper has no line to drag: there the text says the time of the values. */
  const scr = (t) => `<span class="eg-scr">${t}</span>`;
  const HOW = scr('Left: the value at the blue line. Drag to move the line.') + '<span class="eg-prt">Left: the values at <b class="eg-at"></b>.</span>';
  const LOW = '<span><i class="tl-bar low key"></i>the signal gives no epoch here</span>';
  let moving = false;
  const lines = {};
  const stageChanges = () =>
    stageLane()
      .blocks.slice(1)
      .map((b) => b.a);
  function line(id, lanes, how, events, key) {
    const opts = {
      el: id,
      id: id + 'L',
      lanes: [],
      lane: (def) => def.make(),
      words: {},
      absentText: 'no value here, and the reason stands beside the line',
      how: HOW + ' ' + how,
      key: '',
      spans: [
        [null, 'Night'],
        [3600, '1 h'],
        [600, '10 min']
      ],
      events,
      onTime: (sec) => {
        if (moving) return;
        moving = true;
        for (const k of Object.keys(lines)) if (k !== id && lines[k]) lines[k].setTime(sec, true);
        moving = false;
      }
    };
    let own = null;
    /** Opens the night. The line of the app is made one time, and it takes the lanes of the night each time. */
    return (o) => {
      opts.lanes = lanes();
      opts.words = words();
      opts.key = key && opts.lanes.some((l) => (l.make().low || []).length) ? key : '';
      if (!own) own = create(opts);
      own.open(o);
      return own;
    };
  }
  const only = (l) => (N.truth ? [l] : []);
  const faults = () => {
    const seen = [...new Set(N.hyp.map((e) => e.absentReason).filter((r) => r && REASON_NAME[r]))].slice(0, 4);
    return seen.map((r) => ({ id: 'f-' + r, name: REASON_NAME[r], unit: 'in this epoch', ev: '% Analyzable', h: 34, make: () => faultLane([r]) }));
  };
  const absentStarts = () => merge(N.cells((e) => ({ reason: reasonOf(e) })).filter((c) => c.reason)).map((c) => c.a);
  const MAKE = {
    nightTl: line(
      'nightTl',
      () => [L.stage, band('delta', 62), band('sigma'), L.swa, L.spindle, L.signal],
      scr('Click a lane to open its page at that time. An event is a change of stage.'),
      stageChanges,
      LOW
    ),
    stagesTl: line(
      'stagesTl',
      () => [here(L.stage), ...only(L.plan), L.conf, L.deep, L.signal],
      scr('An event is a change of stage.') + ' Model confidence and deep score say how sure the model is. They are not the chance that the stage is correct.',
      stageChanges,
      LOW
    ),
    spectrumTl: line('spectrumTl', () => BANDS.map((k) => here(band(k))), scr('An event is a change of stage.') + ' The five shares do not add to 100 %.', stageChanges),
    wavesTl: line(
      'wavesTl',
      () => [L.stage, here(L.spindle), ...only(L.planted), band('sigma'), band('delta'), L.signal],
      scr('An event is a spindle.'),
      () => spindleLane().events.map((x) => x.sec),
      LOW
    ),
    qualityTl: line('qualityTl', () => [here(L.signal), ...faults(), L.flat, L.conf], scr('An event is the start of a stretch with no stage.'), absentStarts, LOW)
  };

  // ── number cards ──────────────────────────────────────────────────────────
  const DASH = '—';
  function facts(s) {
    const a = s.architecture || {},
      ab = s.architectureAbsence || {},
      U = ui(),
      subs = U.scoredSubs(s, s.epochSec),
      why = (k) => (ab[k] ? U.ARCH_WHY[ab[k]] || ab[k] : 'absent, with no reason given');
    const arch = (key, digits, unit, sub) => (a[key] == null ? { v: DASH, u: unit, sub: why(key) } : { v: num(a[key], digits), u: unit, sub });
    const none = N.hyp.length > 0 && N.hyp.every((e) => e.stage == null),
      refused = none && N.hyp.some((e) => /^stage-(net|model)-refused$/.test(e.absentReason || '')) ? '. The stage model refused this record.' : '';
    const noStage = (key) => U.archSpanNote(key, s.architectureUnscoredSpans);
    return {
      tst: a.TST == null ? { v: DASH, sub: why('TST') } : { v: hm(a.TST).replace(/ min$/, ''), u: 'min', sub: subs.TST },
      se: arch('SE', 1, '%', subs.SE),
      deep: arch('deepPct', 1, '%', 'of total sleep time'),
      light: arch('lightPct', 1, '%', 'of total sleep time'),
      rem: arch('remPct', 1, '%', 'of total sleep time'),
      wake: arch('wakePct', 1, '%', 'of all scored epochs'),
      sol: arch('latencySleepMin', 1, 'min', ['from the start of the recording', noStage('latencySleepMin')].filter(Boolean).join(' · ')),
      remLat: arch('latencyRemMin', 1, 'min', 'from the first sleep epoch'),
      waso: arch('wasoMin', 1, 'min', noStage('wasoMin')),
      awak: arch('awakenings', 0, '', noStage('awakenings')),
      shifts: arch('stageShifts', 0, '', noStage('stageShifts')),
      remPer: arch('remPeriods', 0, '', noStage('remPeriods')),
      refused: refused !== '',
      usable: s.quality && s.quality.analyzablePct != null ? { v: num(s.quality.analyzablePct, 1), u: '%', sub: subs.analyzable + refused } : { v: DASH, sub: subs.analyzable }
    };
  }
  const card = (ic, name, label, f, lead) => tile(ic, name, label, f.v, f.u, [lead, esc(f.sub)].filter(Boolean).join(' · '));
  const tiles = (id, list, four) => put(id, `<div class="ov-tiles${four ? ' n4' : ''}">${list.join('')}</div>`);
  function put(id, html) {
    const el = $(id);
    if (el) el.innerHTML = html;
  }
  /* `late` marks a card that needs the stages: it turns a ring until they are ready (`dex-load-render.js`). */
  const block = (ic, title, small, body, late) =>
    `<div class="card"${late ? ' data-late' : ''}><div class="card-h">${icon(ic)}${title} ${small ? `<span class="scope-scale">${small}</span>` : ''}</div>${body}</div>`;
  const row = (name, label, f) =>
    `<div class="eg-line"><span>${name} ${label ? badge(label) : ''}<small>${esc(f.sub || '')}</small></span><b>${esc(f.v)}${f.v !== DASH && f.u ? ' ' + f.u : ''}</b></div>`;

  function bandsOf(s) {
    const b = s.bands || {},
      pop = b.population || {},
      why = (r, no) => ui().resultWhy(r, no);
    const out = {};
    for (const k of BANDS) out[k] = b.rel && b.rel[k] != null ? { v: num(b.rel[k], 1), u: '%', sub: BAND_HZ[k] } : { v: DASH, sub: why(b.reason, 'no band summary') };
    out.sef = b.sef95 == null ? { v: DASH, sub: why(b.sefReason || b.reason, 'refused') } : { v: num(b.sef95, 2), u: 'Hz', sub: '95 % of the power is below it' };
    out.power =
      b.totalPower == null
        ? { v: DASH, sub: why(b.reason, 'no band summary') }
        : { v: ui().pow(b.totalPower), u: '', sub: N.review ? 'median epoch · the export carries no amplitude unit' : ui().powerSub(s) };
    out.ratio =
      b.alphaTheta == null
        ? { v: DASH, sub: why(b.ratioReason || b.reason, 'refused') }
        : { v: num(b.alphaTheta, 3), u: '', sub: `median over ${pop.ratioEpochs == null ? DASH : pop.ratioEpochs} epochs` };
    return out;
  }
  function wavesOf(s) {
    const sp = s.spindles,
      sw = s.swa,
      pop = (sp && sp.population) || {},
      swp = (sw && sw.population) || {},
      why = (r, no) => ui().resultWhy(r, no);
    const noSp = why(sp && sp.reason, 'no spindle answer'),
      noSw = why(ui().swaReason(s), N.review ? 'the export does not carry it' : 'no slow-wave answer');
    const known = sp && sp.density != null;
    return {
      rate: known ? { v: num(sp.density, 2), u: '/min', sub: 'in the NREM time used' } : { v: DASH, sub: noSp },
      found: pop.detections != null ? { v: String(pop.detections), u: '', sub: `${pop.excludedByHole == null ? DASH : pop.excludedByHole} dropped beside an absent part` } : { v: DASH, sub: noSp },
      decay: sw && sw.decayPctPerPeriod != null ? { v: num(sw.decayPctPerPeriod, 2).replace('-', '−'), u: '%', sub: 'for each NREM stretch, against the first' } : { v: DASH, sub: noSw },
      stretches: swp.stretches != null ? { v: String(swp.stretches), u: '', sub: `${swp.measured} measured, ${swp.excluded} excluded` } : { v: DASH, sub: noSw },
      time: pop.coveredMin != null ? { v: num(pop.coveredMin, 1), u: 'min', sub: known ? 'the time that the spindle rate uses' : noSp } : { v: DASH, sub: noSp }
    };
  }

  // ── cards ─────────────────────────────────────────────────────────────────
  const STAGE_COL = { wake: 'var(--amber)', light: 'var(--teal)', deep: 'var(--blue)', REM: 'var(--purple)' };
  const COL = (k) => `var(--${BAND_COL[k]})`;
  const bar = (parts) => `<div class="eg-stk">${parts.map((p) => `<i title="${esc(p[2])}" style="width:${Math.max(0, p[0])}%;background:${p[1]}"></i>`).join('')}</div>`;
  const key = (c) => `<i class="eg-key" style="background:${c}"></i>`;
  const note = (t) => `<p class="eg-nt">${t}</p>`;

  function shareCard(f) {
    const three = [
      ['deep', 'Deep sleep', 'Deep %', f.deep],
      ['light', 'Light sleep', 'Light %', f.light],
      ['REM', 'REM sleep', 'REM %', f.rem]
    ];
    const known = three.every((x) => x[3].v !== DASH);
    return block(
      'bars',
      'Share of each stage',
      'the bar holds sleep only',
      (known ? bar(three.map((x) => [Number(x[3].v), STAGE_COL[x[0]], `${x[1]} ${x[3].v} %`])) : '') +
        three.map((x) => row(key(STAGE_COL[x[0]]) + x[1], x[2], x[3])).join('') +
        `<div class="eg-apart">${row(key(STAGE_COL.wake) + 'Awake', 'Wake %', f.wake)}</div>` +
        note('Deep, light and REM are shares of sleep. Awake is a share of all scored epochs, so it is not in the bar.')
    );
  }
  function changeCard(s) {
    const t = s.stageTransitions;
    if (!t || !t.counts) return block('list', 'From one stage to the next', '', note(esc(N.review ? WORDS['not-in-export'] : ui().resultWhy(t && t.reason, 'no count of stage pairs'))));
    const cell = (a, b) => (t.counts[a] && t.counts[a][b] != null ? t.counts[a][b] : null);
    const shade = (a, n) => (n ? Math.round(8 + 20 * Math.log10(1 + n)) : 0);
    return block(
      'list',
      'From one stage to the next',
      `${esc(t.pairs)} pairs of neighbour epochs ${badge('Transitions')}`,
      `<table class="eg-mx"><thead><tr><th scope="col">From</th>${STAGES.map((k) => `<th scope="col">to ${WORD[k]}</th>`).join('')}</tr></thead><tbody>${STAGES.map(
        (a) =>
          `<tr><th scope="row">${WORD[a]}</th>${STAGES.map((b) => `<td style="background:color-mix(in srgb,${STAGE_COL[a]} ${shade(a, cell(a, b))}%,var(--surface3))">${cell(a, b) == null ? DASH : esc(cell(a, b))}</td>`).join('')}</tr>`
      ).join('')}</tbody></table>${note('Each cell is a count. The shade follows the logarithm of the count.')}`
    );
  }
  function stageBandCard(s) {
    const by = s.stageBands && s.stageBands.byStage;
    if (!by) return block('wave', 'Bands in each stage', '', note(esc(N.review ? WORDS['not-in-export'] : ui().resultWhy(s.stageBands && s.stageBands.reason, 'no band shares for the stages'))));
    const have = STAGES.filter((k) => by[k]);
    return block(
      'wave',
      'Bands in each stage',
      `median share, % ${badge('Stage bands')}`,
      `<table class="eg-tb"><thead><tr><th scope="col">Stage</th>${BANDS.map((k) => `<th scope="col">${key(COL(k))}${GREEK[k]}</th>`).join('')}<th scope="col">Epochs</th></tr></thead><tbody>${have
        .map((k) => {
          const rel = by[k].rel;
          const shares = rel ? BANDS.map((q) => `<td>${rel[q] == null ? DASH : num(rel[q], 1)}</td>`).join('') : `<td colspan="5">${DASH} ${esc(ui().resultWhy(by[k].reason, 'no band shares'))}</td>`;
          const strip = rel ? `<tr class="eg-strip"><td colspan="7">${bar(BANDS.filter((q) => rel[q] != null).map((q) => [rel[q], COL(q), `${BAND_NAME[q]} ${num(rel[q], 1)} %`]))}</td></tr>` : '';
          return `<tr><th scope="row">${WORD[k]}</th>${shares}<td>${esc(by[k].epochs == null ? DASH : by[k].epochs)}</td></tr>${strip}`;
        })
        .join('')}</tbody></table>${note('Each number is a median of its own, so a row does not add to 100 %.')}`
    );
  }

  /** The power of each NREM stretch, with the line that the engine fitted. */
  function powerCard(s) {
    const sw = s.swa || {},
      ps = sw.periods || [];
    const small = `one bar for each NREM stretch · unit ${s.unit ? esc(s.unit) + '²' : 'not declared'} ${badge('NREM delta power')}`;
    if (!ps.some((p) => fin(p.deltaPower)))
      return block('wave', 'NREM delta power', small, note(esc(N.review ? WORDS['not-in-export'] : ui().resultWhy(ui().swaReason(s), 'no NREM stretch has a power'))));
    const W = chartW(700),
      HT = 240,
      left = 46,
      base = HT - 40,
      top = 18,
      fit = sw.fit,
      at = (i) => fit.intercept + i * fit.slope;
    const max = Math.max(...ps.map((p) => p.deltaPower).filter(fin), fit ? at(0) : 0) || 1;
    const mag = 10 ** Math.floor(Math.log10(max / 3)),
      step = [1, 2, 5, 10].map((k) => k * mag).find((k) => max / k <= 4) || max;
    const hi = Math.ceil(max / step) * step;
    const slot = (W - left - 8) / ps.length,
      x = (i) => left + (i + 0.5) * slot,
      y = (v) => base - ((base - top) * v) / hi,
      every = Math.ceil(46 / slot);
    let g = '';
    for (let k = 0; k * step <= hi * 1.0001; k++) {
      const v = k * step;
      g += `<line x1="${left}" x2="${W}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--border)"/><text x="${left - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${esc(Number(v.toPrecision(3)))}</text>`;
    }
    ps.forEach((p, i) => {
      const w = Math.min(68, slot * 0.72),
        ok = fin(p.deltaPower);
      if (ok)
        g += `<rect x="${(x(i) - w / 2).toFixed(1)}" width="${w.toFixed(1)}" y="${y(p.deltaPower).toFixed(1)}" height="${(base - y(p.deltaPower)).toFixed(1)}" rx="3" fill="var(--blue)" opacity=".75"/>`;
      if (i % every) return;
      g += `<text class="v" x="${x(i).toFixed(1)}" y="${((ok ? y(p.deltaPower) : base) - 5).toFixed(1)}" text-anchor="middle">${ok ? num(p.deltaPower, 1) : DASH}</text>`;
      g += `<text x="${x(i).toFixed(1)}" y="${base + 16}" text-anchor="middle">${esc(window.DexTimeline.clock(N.t0, N.secAt(p.fromEpoch), false))}</text><text x="${x(i).toFixed(1)}" y="${base + 32}" text-anchor="middle">${esc(p.epochs)} ep.</text>`;
    });
    /* Power cannot go below zero, so the line stops where the fit reaches it. */
    if (fit && at(0) > 0) {
      const end = fit.slope < 0 ? Math.min(ps.length - 1, -fit.intercept / fit.slope) : ps.length - 1;
      g += `<path d="M${x(0).toFixed(1)} ${y(at(0)).toFixed(1)}L${x(end).toFixed(1)} ${y(Math.max(0, at(end))).toFixed(1)}" stroke="var(--amber)" stroke-width="2" stroke-dasharray="6 5" fill="none"/>`;
    }
    const text = fit
      ? `<i class="eg-dash"></i>least squares over ${esc((sw.population || {}).measured)} stretches, slope ${esc(ui().pow(fit.slope).replace('-', '−'))} for each stretch ${badge('SWA Decay')}`
      : esc('No line: ' + ui().resultWhy(ui().swaReason(s), 'this night has no fit'));
    return block(
      'wave',
      'NREM delta power',
      small,
      `<svg class="eg-pow" viewBox="0 0 ${W} ${HT}" role="img" aria-label="Delta power of ${ps.length} NREM stretches">${g}</svg>${note(text)}${note('Below each bar: the start of the stretch, and its number of epochs.')}`
    );
  }
  function densityCard(s) {
    const sp = s.spindles || {},
      cov = (sp.population || {}).stageCoveredMin || {},
      by = sp.byStage || {},
      list = ['light', 'deep'].filter((k) => by[k] != null);
    const limit = note('The detector follows a rule of thumb. On 8 expert-marked excerpts, about 7 of 10 detections matched no expert mark.');
    if (!list.length) return block('pulse', 'Spindles in each stage', '', note(esc(ui().resultWhy(sp.reason, 'no spindle answer'))) + limit);
    const hi = Math.max(1, Math.ceil(Math.max(...list.map((k) => by[k]))));
    return block(
      'pulse',
      'Spindles in each stage',
      `for each minute ${badge('Spindles')}`,
      list
        .map(
          (k) =>
            `<div class="eg-den"><div><span>${WORD[k]} sleep <small>${cov[k] == null ? '' : 'over ' + num(cov[k], 1) + ' min'}</small></span><b>${num(by[k], 2)} /min</b></div>${bar([[(100 * by[k]) / hi, STAGE_COL[k], `${num(by[k], 2)} /min`]])}</div>`
        )
        .join('') +
        `<div class="eg-ax">${[0, 0.25, 0.5, 0.75, 1].map((q) => `<span>${Number((q * hi).toFixed(2))}</span>`).join('')}</div>` +
        limit +
        note('No slow-wave events are detected. The page shows the delta power only.')
    );
  }
  function refusedCard(s) {
    const rows = ui()
      .refusals(s)
      .map((r) => row(r.name, r.label, { v: DASH, sub: r.why }));
    if (!N.review) {
      if (!s.hostAxis) rows.push(row('Axis rate', 'Axis rate', { v: DASH, sub: 'no second clock on this input' }));
      if (s.sqCensus && !s.sqCensus.railable) rows.push(row('Samples at the limit (Rail census)', 'Rail census', { v: DASH, sub: 'this input declares no limit of its range' }));
    }
    return rows.length ? block('info', 'What this input cannot give', 'each absent value shows its reason', rows.join('')) : '';
  }

  // ── Measurement Summary: fixed rules over the values of the number cards ───
  const some = (n, one, many) => `${n} ${Number(n) === 1 ? one : many}`;
  const has = (x) => x.v !== DASH;
  const reason = (x) => String(x.sub || WORDS['no-reason-given']);
  /** The parts of the night with no signal, from the epochs. */
  function silent() {
    const cells = N.cells((e) => ({ reason: e.absentReason === 'signal-absent' || e.absentReason === 'no-samples' ? 'no-link' : null })).filter((c) => c.reason);
    return merge(cells.concat(N.holes.map((g) => ({ a: g.a, b: g.b, reason: 'no-link' }))).sort((x, y) => x.a - y.a));
  }
  const total = (list) => list.reduce((n, c) => n + c.b - c.a, 0);
  /** The time with no signal, for the title line and the summary. A file that declares its gaps gives their
   *  length and count, because a gap can start inside an epoch. For each other file the epochs give them. */
  function lostTime(s) {
    const rt = s.recordTime;
    if (rt && rt.placed === 'onsets' && fin(rt.gapSec) && fin(rt.gapCount)) return { sec: rt.gapSec, count: rt.gapCount };
    const parts = silent();
    return { sec: total(parts), count: parts.length };
  }
  function sumQuality(s, f) {
    const q = s.quality || {},
      n = N.hyp.length,
      gone = lostTime(s),
      min = num(gone.sec / 60, 1);
    if (!has(f.usable)) return { say: `The usable share is unmeasured: ${reason(f.usable)}.` };
    const gap = !gone.count ? '' : gone.count === 1 ? ` It has one gap of ${min} min.` : ` It has ${gone.count} gaps, ${min} min in all.`;
    const first = f.refused
      ? `The stage model refused this record, so 0 of ${n} epochs have a stage.`
      : `${f.usable.v} % of the signal is usable: ${q.scoredEpochs == null ? DASH : q.scoredEpochs} of ${n} epochs have a stage.`;
    return { say: first + gap, tag: 'Measured', ev: [['Usable signal', '% Analyzable']] };
  }
  function sumSleep(s, f) {
    if (!has(f.tst)) return { say: `There is no sleep estimate: ${reason(f.tst)}.` };
    const se = has(f.se) ? `Sleep efficiency is ${f.se.v} % of the epochs with a stage, and not of the time in bed.` : `There is no sleep efficiency: ${reason(f.se)}.`;
    return { say: `The stages are consistent with ${f.tst.v} min of sleep. ${se}`, tag: 'Estimated', ev: [['Sleep', 'TST']].concat(has(f.se) ? [['Sleep efficiency', 'SE']] : []) };
  }
  function sumStages(s, f) {
    const none = [f.deep, f.light, f.rem].find((x) => !has(x));
    if (none) return { say: `${has(f.tst) ? 'There are no shares of sleep' : 'There is no sleep estimate'}: ${reason(none)}.` };
    return {
      say: `Of this sleep, ${f.deep.v} % is deep, ${f.light.v} % is light and ${f.rem.v} % is REM.`,
      tag: 'Estimated',
      ev: [
        ['Deep', 'Deep %'],
        ['Light', 'Light %'],
        ['REM', 'REM %']
      ]
    };
  }
  function sumSpectrum(s, f, b) {
    const known = BANDS.filter((k) => has(b[k])),
      top = Math.max(...known.map((k) => Number(b[k].v))),
      first = known.filter((k) => Number(b[k].v) === top),
      names = first.map((k) => BAND_NAME[k]);
    const out = [],
      ev = [];
    if (names.length) {
      const list = names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
      out.push(names.length === 1 ? `${list} has the largest median share, ${b[first[0]].v} %.` : `${list} have the largest median share, ${b[first[0]].v} % each.`);
      for (const k of first) ev.push([BAND_NAME[k], bandLabel(k)]);
    } else out.push(`There are no band shares: ${reason(b.delta)}.`);
    if (has(b.sef)) {
      out.push(`The spectral edge is ${b.sef.v} Hz.`);
      ev.push(['Spectral edge', 'SEF95']);
    } else out.push(`There is no spectral edge: ${reason(b.sef)}.`);
    return { say: out.join(' '), tag: ev.length ? 'Measured' : null, ev };
  }
  function sumWaves(s, f, b, w) {
    const out = [],
      ev = [];
    if (has(w.found) && has(w.time) && has(w.rate)) {
      out.push(`The app found ${some(w.found.v, 'spindle', 'spindles')} in ${w.time.v} min of NREM time, ${w.rate.v} each minute.`);
      ev.push(['Spindles', 'Spindles'], ['NREM time', 'Hypnogram']);
    } else out.push(`There is no spindle rate: ${reason([w.rate, w.found, w.time].find((x) => !has(x)))}.`);
    if (has(w.decay)) {
      out.push(`Slow-wave power changes by ${w.decay.v} % for each NREM stretch.`);
      ev.push(['Slow-wave change', 'SWA Decay']);
    } else out.push(`There is no slow-wave change: ${reason(w.decay)}.`);
    return { say: out.join(' '), tag: ev.length ? 'Estimated' : null, ev };
  }
  const SUMMARY = [
    ['Recording quality', sumQuality],
    ['Sleep estimate', sumSleep],
    ['Sleep stages', sumStages],
    ['Spectrum', sumSpectrum],
    ['Slow waves and spindles', sumWaves],
    ['Cross-validation', () => ({ say: 'There is no comparison. No second EEG device reaches this app.' })],
    [
      'Important limitations',
      () => ({
        say: 'The stages come from one EEG channel and a model, and not from a sleep study. On 497 laboratory nights, none of the twelve sleep numbers met the rule of our study. No night came from a headband at home.',
        tag: 'Insufficient evidence',
        limit: true
      })
    ]
  ];
  function sumCard(s, f, b, w) {
    const rows = SUMMARY.map(([name, make]) => {
      const { say, tag, ev = [], limit } = make(s, f, b, w);
      const marks = ev.length ? `<div class="eg-sum-ev">${ev.map((k) => `<span>${k[0]} ${badge(k[1])}</span>`).join('')}</div>` : '';
      return `<div class="eg-sum-r${limit ? ' limit' : ''}"><dt>${name}</dt><dd><p>${esc(say)}</p>${marks}</dd><dd class="eg-sum-t"><span>${tag || 'Not measured'}</span></dd></div>`;
    });
    const from = s.source === 'synthetic' ? 'a simulated night' : 'this recording';
    return `<div class="card-h">${icon('list')}Measurement Summary <span class="scope-scale">Made from ${from} by fixed rules</span></div><dl>${rows.join('')}</dl>`;
  }

  /** Puts the long texts of the signal-quality table into fold-outs. Each number stays open. */
  function foldTexts(card) {
    const wrap = (list, title) => {
      if (!list.length) return;
      const d = document.createElement('details'),
        h = document.createElement('summary');
      d.className = 'how eg-more';
      h.textContent = title;
      list[0].before(d);
      d.append(h, ...list);
    };
    const all = (q) => [...card.querySelectorAll(q)];
    wrap(all('.sq-scopes'), 'What each channel can and cannot give');
    wrap(all('.sq-notes'), 'Notes on single numbers');
    wrap(all('.sq-foot > .q-note:last-child:not(.sq-sc-none)'), 'How to read these numbers');
  }

  // ── All Numbers: each number one time, and its series beside it ────────────
  function numbers(s, f, b, w) {
    const view = { a: 0, b: N.total };
    const spark = (l) => {
      const lane = l.make();
      return lane.blocks && !lane.blocks.length ? '' : `<div class="tl-plot eg-sp${l.col ? ' c-' + l.col : ''}" aria-hidden="true">${plot(lane, view)}</div>`;
    };
    const an = (name, label, x, extra) =>
      `<div class="eg-an"><span>${name} ${label ? badge(label) : ''}</span><b>${esc(x.v)}${x.v !== DASH && x.u ? ' ' + x.u : ''}</b><div>${extra || ''}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</div></div>`;
    const share = (x, c) => (x.v === DASH ? '' : bar([[Number(x.v), c, x.v + ' %']]));
    const q = s.quality || {},
      U = ui();
    const left =
      block(
        'bed',
        'Sleep',
        'stages from one EEG channel, not a sleep study',
        an('Hypnogram', 'Hypnogram', { v: N.hyp.length ? some(N.hyp.length, 'epoch', 'epochs') : DASH }, spark(L.stage)) +
          an('Sleep, estimated (TST)', 'TST', f.tst) +
          an('Sleep efficiency (SE)', 'SE', f.se) +
          an('Deep sleep (Deep %)', 'Deep %', f.deep, share(f.deep, STAGE_COL.deep)) +
          an('Light sleep (Light %)', 'Light %', f.light, share(f.light, STAGE_COL.light)) +
          an('REM sleep (REM %)', 'REM %', f.rem, share(f.rem, STAGE_COL.REM)) +
          an('Awake (Wake %)', 'Wake %', f.wake, share(f.wake, STAGE_COL.wake)) +
          an('Time to fall asleep (SOL)', 'SOL', f.sol) +
          an('Time to first REM (REM Lat)', 'REM Lat', f.remLat) +
          an('Awake after sleep onset (WASO)', 'WASO', f.waso) +
          an('Awakenings (Awak)', 'Awak', f.awak) +
          an('Stage shifts (Shifts)', 'Shifts', f.shifts) +
          an('REM periods (REM Per)', 'REM Per', f.remPer) +
          U.archCautionNote(s),
        true
      ) +
      block(
        'file',
        'Recording',
        '',
        an('Channel', '', { v: s.channel || DASH, sub: [s.channel ? '' : 'channel label absent', s.source ? 'source ' + s.source : '', U.channelRuleNote(s)].filter(Boolean).join(' · ') }) +
          an('Sample rate', 'Sample rate', { v: s.fs == null ? DASH : num(s.fs, 0), u: 'Hz' }) +
          an('Duration', 'Duration', { v: s.durSec == null ? DASH : span(s.durSec), sub: U.tailNote(q) }) +
          an('Start', '', { v: U.startStamp(s.t0Ms), sub: s.t0Reason ? String(s.t0Reason) : '' })
      );
    const right =
      block(
        'bars',
        'Spectrum',
        'the graph is the series of the night, from 0 to 100 %',
        BANDS.map((k) => an(`${BAND_NAME[k]} share (${bandLabel(k)})`, bandLabel(k), b[k], spark(band(k)))).join('') +
          an('Alpha to theta (α/θ)', 'α/θ', b.ratio) +
          an('Spectral edge (SEF95)', 'SEF95', b.sef) +
          an('Total power', 'Total Power', b.power)
      ) +
      block(
        'wave',
        'Slow waves and spindles',
        '',
        an('Spindles', 'Spindles', w.rate, w.rate.v === DASH ? '' : spark(L.spindle)) +
          an('Spindle detections', 'Spindles', w.found) +
          an('NREM time used', 'Hypnogram', w.time) +
          an('Slow-wave decay (SWA Decay)', 'SWA Decay', w.decay, w.decay.v === DASH ? '' : spark(L.swa)) +
          an('NREM stretches', 'SWA Decay', w.stretches),
        true
      ) +
      block(
        'shield',
        'Signal',
        '',
        an('Usable signal (% Analyzable)', '% Analyzable', f.usable, spark(L.signal)) +
          census(s)
            .map((c) => an(c.name, c.label, c))
            .join('') +
          U.refusals(s)
            .map((r) => an(r.name, r.label, { v: DASH, sub: r.why }))
            .join(''),
        true
      );
    put('egAll', `<div class="eg-two"><div>${left}</div><div>${right}</div></div>`);
  }
  function census(s) {
    const c = s.sqCensus;
    if (!c) return [];
    return [
      { name: 'Real samples (Coverage)', label: 'Coverage', v: c.coveragePct == null ? DASH : num(c.coveragePct, 1), u: '%', sub: 'of the samples that the time needs' },
      {
        name: 'Flat signal (Flatline share)',
        label: 'Flatline share',
        v: c.flatPct == null ? DASH : num(c.flatPct, 1),
        u: '%',
        sub: c.flatPct == null ? String(c.flatReason || 'absent, with no reason given') : 'of samples in a constant run'
      }
    ];
  }

  // ── the title line, the side card and the text of each page ───────────────
  function head(s) {
    const t = N.t0,
      clock = (sec) => window.DexTimeline.clock(t, sec, false),
      gone = lostTime(s).sec;
    const text = (id, v) => {
      if ($(id)) $(id).textContent = v;
    };
    text('ovNight', t == null ? 'No date in this file' : new Date(t).toISOString().slice(0, 10));
    text('ovRange', N.total ? `${clock(0)} – ${clock(N.total)} (${span(N.total)})` : 'no epoch');
    text('ovCover', N.total ? `${span(Math.max(0, N.total - gone))} with signal · ${gone ? span(gone) + ' without' : 'no gap'}` : '');
    const sim = s.source === 'synthetic';
    text('egSideName', sim ? 'Simulated night' : N.review ? 'Stored export' : 'Night loaded');
    const usable = s.quality && s.quality.analyzablePct != null ? badge('% Analyzable') + esc(num(s.quality.analyzablePct, 1) + ' % analyzable') : esc(DASH + ' analyzable');
    put(
      'egSideInfo',
      [sim ? 'Not a recording' : '', esc(`Channel ${s.channel || 'not named'} · ${s.fs == null ? 'rate absent' : num(s.fs, 0) + ' Hz'}`), `<span class="side-val" data-late="quiet">${usable}</span>`]
        .filter(Boolean)
        .join('<br>')
    );
    text('egFootNote', sim ? 'Simulated night, not a recording: each number on this page describes the generator and not a person.' : '');
    document.body.dataset.source = sim ? 'synthetic' : 'recording';
  }

  function render(summary, truth, review) {
    if (!$('nightTl') || !window.EEGUI) return;
    N = night(summary, truth, review);
    const s = summary,
      f = facts(s),
      b = bandsOf(s),
      w = wavesOf(s),
      U = ui();
    head(s);
    tiles('nightTiles', [
      card('bed', 'Sleep, estimated', 'TST', f.tst, 'TST'),
      card('moon', 'Sleep efficiency', 'SE', f.se, 'SE'),
      card('wave', 'Deep sleep', 'Deep %', f.deep),
      card('pulse', 'REM sleep', 'REM %', f.rem),
      card('check', 'Usable signal', '% Analyzable', f.usable)
    ]);
    put('egSpectroEv', badge('Total Power'));
    put('nightNote', U.tileCautionNote(s) + U.longRecordNote(s));
    tiles('stagesTiles', [
      card('bed', 'Sleep, estimated', 'TST', f.tst, 'TST'),
      card('moon', 'Sleep efficiency', 'SE', f.se, 'SE'),
      card('clock', 'Time to fall asleep', 'SOL', f.sol, 'SOL'),
      card('pulse', 'Time to first REM', 'REM Lat', f.remLat, 'REM Lat'),
      card('info', 'Awake after sleep onset', 'WASO', f.waso, 'WASO')
    ]);
    tiles(
      'spectrumTiles',
      [card('bars', 'Spectral edge', 'SEF95', b.sef, 'SEF95'), card('pulse', 'Total power', 'Total Power', b.power), card('wave', 'Alpha to theta', 'α/θ', b.ratio, 'α/θ')].concat(
        BANDS.map((k) => card('wave', BAND_NAME[k] + ' share', bandLabel(k), b[k], bandLabel(k)))
      ),
      true
    );
    tiles('wavesTiles', [
      card('pulse', 'Spindles', 'Spindles', w.rate),
      card('list', 'Spindle detections', 'Spindles', w.found),
      card('wave', 'Slow-wave decay', 'SWA Decay', w.decay, 'SWA Decay'),
      card('list', 'NREM stretches', 'SWA Decay', w.stretches),
      card('bed', 'NREM time used', 'Hypnogram', w.time)
    ]);
    const c = census(s);
    tiles('qualityTiles', [
      card('check', 'Usable signal', '% Analyzable', f.usable).replace('<div class="ov-tile"', '<div class="ov-tile" data-late'),
      ...c.map((x, i) => card(i ? 'wave' : 'pulse', x.name.split(' (')[0], x.label, x)),
      card('list', 'Epochs', 'Epoch population', { v: N.hyp.length ? N.hyp.length.toLocaleString('en-US') : DASH, u: '', sub: `of ${N.H} s` }),
      card('file', 'Sample rate', 'Sample rate', { v: s.fs == null ? DASH : num(s.fs, 0), u: 'Hz', sub: 'Channel ' + (s.channel || 'not named') })
    ]);

    const a = s.architecture || {},
      changes = [
        { n: a.awakenings, one: 'awakening', many: 'awakenings', ev: 'Awak', to: 'stagesTl' },
        { n: a.stageShifts, one: 'stage shift', many: 'stage shifts', ev: 'Shifts', to: 'stagesTl' },
        { n: a.remPeriods, one: 'REM period', many: 'REM periods', ev: 'REM Per', to: 'stagesTl' }
      ];
    const found = s.spindles && s.spindles.population ? s.spindles.population.detections : null;
    const T = 'Counts of this night';
    put('nightNotes', counts(T, [{ n: found, one: 'spindle detection', many: 'spindle detections', ev: 'Spindles', to: 'wavesTl' }].concat(changes)));
    put('stagesNotes', counts(T, changes));
    const by = {};
    for (const e of N.hyp) if (e.stage == null) by[e.absentReason || 'no-reason-given'] = (by[e.absentReason || 'no-reason-given'] || 0) + 1; // absence-ok: a tally starts at zero occurrences
    put(
      'qualityNotes',
      counts(
        T,
        Object.keys(by)
          .map((r) => ({ n: by[r], one: `epoch: ${esc(words()[r] || r)}`, many: `epochs: ${esc(words()[r] || r)}`, ev: '% Analyzable', to: 'qualityTl' }))
          .concat([
            { n: absentStarts().length, one: 'stretch with no stage', many: 'stretches with no stage', ev: '% Analyzable', to: 'qualityTl' },
            { n: N.holes.length, one: 'gap in the recording', many: 'gaps in the recording', ev: '% Analyzable', to: 'qualityTl' }
          ])
      )
    );
    put('stagesCards', shareCard(f) + changeCard(s));
    put('stagesSim', N.truth ? note('The planned stage comes from the simulator. A simulated night does not test the model.') : '');
    put('spectrumCards', stageBandCard(s));
    put('wavesCards', powerCard(s) + densityCard(s));
    put('qualityCards', refusedCard(s));
    put('nightSummary', sumCard(s, f, b, w));
    put('modelNow', `<p>${esc('The stages on these pages: ' + U.modelLine(s) + '.')}</p>` + (U.positionNote(s) ? `<p>${esc(U.positionNote(s))}</p>` : ''));
    numbers(s, f, b, w);

    const key = [s.t0Ms, s.nEpochs, s.fs, s.channel, review ? 'r' : ''].join('|');
    for (const id of Object.keys(MAKE)) {
      if (N.hyp.length) lines[id] = MAKE[id]({ key, total: N.total, t0Ms: N.t0, sec: N.total * 0.45 });
      else put(id, note('This recording has no epoch.'));
    }
  }

  const SLOTS =
    'egSpectroEv nightSummary nightTiles nightNote nightTl nightNotes stagesTiles stagesTl stagesNotes stagesCards stagesSim spectrumTiles spectrumTl spectrumCards wavesTiles wavesTl wavesCards egAll qualityTiles qualityTl qualityNotes qualityCards modelNow egSideInfo'.split(
      ' '
    );
  /* The first part of the report ends with its summary, and the spectrogram belongs to a later part. */
  let home = null;
  window.addEventListener('beforeprint', () => {
    for (const at of document.querySelectorAll('.eg-at')) {
      const tl = at.closest('.eg-tl'),
        tag = tl && $(tl.id + 'LTag');
      at.textContent = tag ? tag.textContent : '';
    }
    const sum = $('nightSummary'),
      end = $('egStatusHere');
    if (sum && end) {
      home = sum.parentNode;
      end.after(sum);
    }
  });
  window.addEventListener('afterprint', () => {
    if (home) home.append($('nightSummary'));
    home = null;
  });

  function clear() {
    N = null;
    for (const k of Object.keys(lines)) lines[k] = null;
    for (const id of SLOTS) put(id, '');
    for (const id of ['egFootNote', 'ovCover']) if ($(id)) $(id).textContent = '';
    delete document.body.dataset.source;
  }

  window.EEGNight = { render, clear, foldTexts, hm };
})();
