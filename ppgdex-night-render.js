/*
 * ppgdex-night-render.js: the cards, the time lanes and the summaries of the PpgDex pages
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. Each card, lane and row shows a value that the analysis already holds. This file calculates
 * no metric, sets no limit and grades nothing. A stretch with no value stays empty, and its hatch gives the
 * reason. `dex-timeline-render.js` draws the lanes and moves the one time line. This file gives it the lanes
 * of the light pulse, and it moves the pulse wave to the same time.
 *
 * All times here are seconds on the clock from the start of the recording, before the two ends are left out.
 * A hole or a step of the clock adds time and no samples. `recordedSec` is the only length in samples.
 */
(() => {
  'use strict';
  const { gaps, at, counts, reasonText, create } = window.DexTimeline;
  const { icon, tile } = window.DexParts;
  const $ = (id) => document.getElementById(id);
  const fin = Number.isFinite;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const badge = (label) => (typeof window.evBadge === 'function' ? window.evBadge(label) : '');
  const EPOCH_SEC = 300;
  const RATE_SEC = 15;

  const WORDS = {
    'settling-edge': 'the start of the recording, while the sensor settles',
    'end-cut': 'the end of the recording, left out as a precaution',
    gap: 'no signal here',
    'no-value': 'no value for this window',
    'too-few-pulses': 'fewer than 4 clean pulses',
    'no-window': 'no full 5-minute window',
    'no-interval': 'no interval between pulses here',
    'no-pulse-contact': 'no pulse contact',
    'no-movement': 'no movement data beside this recording',
    'no-examined': 'the movement check did not run'
  };

  // ── numbers as text ──────────────────────────────────────────────────────
  const num = (v, d) => (fin(v) ? (d == null ? v.toLocaleString('en-US') : v.toFixed(d)) : '—').replace('-', '−');
  const mins = (sec) => (sec / 60).toFixed(1) + ' min';
  const hours = (sec) => (sec >= 5400 ? (sec / 3600).toFixed(1) + ' h' : mins(sec));
  const PROF = () => window.PPGProfile;

  // ── the parts of the recording that have no value ────────────────────────
  /** The recorded length: the samples divided by the rate. It does not say when the recording ends. */
  const recordedSec = (r) => (r.settle && r.settle.applied && r.settle.recordedDurSec > 0 ? r.settle.recordedDurSec : r.durSec);
  /** The time from the first sample to the last one. The axis, the end time and the two ends read it. */
  function totalSec(r) {
    const s = r.settle;
    if (s && s.applied) return fin(s.endSec) && fin(s.endFloorSec) ? s.endSec + s.endFloorSec : recordedSec(r);
    const last = r.relSec && r.relSec.length ? r.relSec[r.relSec.length - 1] : null;
    return fin(last) && last > 0 ? last : recordedSec(r);
  }
  /** The two ends that the analysis leaves out. */
  function ends(r, total) {
    const s = r.settle;
    if (!s || !s.applied) return [];
    const out = [];
    if (s.startSec > 0) out.push({ a: 0, b: s.startSec, reason: 'settling-edge' });
    if (fin(s.endSec) && total - s.endSec > 1) out.push({ a: s.endSec, b: total, reason: 'end-cut' });
    return out;
  }
  /** The holes that the analysis found between two pulses. The list and its rule are those of the analysis. */
  function holes(r) {
    const out = [];
    for (const [i] of r.gapBeforeRuns || []) {
      if (!(i > 0) || !r.tt || !fin(r.tt[i]) || !fin(r.nn[i])) continue;
      const a = r.tt[i - 1],
        b = r.tt[i] - r.nn[i] / 1000;
      if (b > a) out.push({ a, b, reason: 'gap' });
    }
    return out;
  }
  const left = (r, total) => ends(r, total).concat(holes(r));
  /** The parts of a stretch that no hole covers. */
  function outside(a, b, cuts) {
    let parts = [[a, b]];
    for (const c of cuts)
      parts = parts.flatMap(([x, y]) =>
        c.b <= x || c.a >= y
          ? [[x, y]]
          : [
              [x, Math.min(y, c.a)],
              [Math.max(x, c.b), y]
            ].filter(([p, q]) => q > p)
      );
    return parts;
  }
  /** Each stretch without a value, with the reason of the hole or the end that it lies in. */
  function absentOf(r, total, blocks, otherwise) {
    const known = left(r, total);
    const out = known.slice();
    for (const g of gaps(blocks.concat(known), total, () => otherwise)) out.push(g);
    return out.sort((x, y) => x.a - y.a);
  }

  // ── the lanes ────────────────────────────────────────────────────────────
  const top = (ys, step) => {
    const ok = ys.filter(fin);
    if (!ok.length) return step;
    const cut = window.DexParts.outlierTop(ok);
    return Math.ceil(((cut != null ? cut : Math.max(...ok)) * 1.05) / step) * step || step;
  };
  const stepLane = (blocks, absent, scale, d) => ({
    kind: 'step',
    blocks,
    absent,
    scale,
    value: (sec) => {
      const b = at(blocks, sec);
      return b ? num(b.y, d) : null;
    }
  });
  function epochLane(r, total, key, d, step, hi) {
    const cuts = holes(r),
      blocks = [];
    let none = 'no-window';
    for (const e of r.epochs || []) {
      if (!fin(e[key])) {
        none = (key === 'pi' && e.piReason) || 'no-value';
        continue;
      }
      const a = fin(e.startSec) ? e.startSec : e.tMin * 60;
      for (const [x, y] of outside(a, Math.min(total, a + (r.epochSec || EPOCH_SEC)), cuts)) blocks.push({ a: x, b: y, y: e[key] });
    }
    if (r.hrvRefusal === 'no-pulse-contact') none = 'no-pulse-contact';
    const max =
      hi != null
        ? hi
        : top(
            blocks.map((b) => b.y),
            step
          );
    return stepLane(blocks, absentOf(r, total, blocks, none), { lo: 0, hi: max, cut: blocks.some((b) => b.y > max) }, d);
  }
  /** The pulse rate of each 15 seconds: 60,000 divided by the mean interval of the pulses in it. */
  function rateLane(r, total) {
    const nn = r.nn || [],
      tt = r.tt || [],
      sum = new Map();
    for (let i = 0; i < nn.length; i++) {
      const k = Math.floor(tt[i] / RATE_SEC);
      const s = sum.get(k) || { n: 0, ms: 0 };
      s.n++;
      s.ms += nn[i];
      sum.set(k, s);
    }
    const cuts = holes(r),
      blocks = [];
    for (const [k, s] of [...sum].sort((x, y) => x[0] - y[0])) for (const [a, b] of outside(k * RATE_SEC, Math.min(total, (k + 1) * RATE_SEC), cuts)) blocks.push({ a, b, y: (60000 * s.n) / s.ms });
    const ys = blocks.map((b) => b.y);
    const hi = top(ys, 10),
      lo = ys.length ? Math.max(0, Math.floor(Math.min(...ys) / 10) * 10) : 0;
    const none = r.hrvRefusal === 'no-pulse-contact' ? 'no-pulse-contact' : 'no-interval';
    return stepLane(blocks, absentOf(r, total, blocks, none), { lo, hi, cut: ys.some((y) => y > hi) }, 0);
  }
  /** One mark at the start of each stretch with strong movement. */
  function movementLane(r, total) {
    const ran = !r.motionRejectedPctReason && fin(r.motionRejectedPct);
    const ev = (r.events || []).filter((e) => e.impulse === 'motion_artifact_segment' && fin(e._sec)).map((e) => ({ sec: e._sec }));
    const absent = ran ? ends(r, total) : [{ a: 0, b: total, reason: r.motion ? 'no-examined' : 'no-movement' }];
    return {
      kind: 'tick',
      events: ev,
      absent,
      none: 'none',
      value: (sec) => {
        if (at(absent, sec)) return null;
        const e = (r.epochs || []).find((x) => sec >= x.startSec && sec < x.startSec + (r.epochSec || EPOCH_SEC));
        if (!e) return ev.length ? num(ev.length) + ' in all' : 'none';
        const n = ev.filter((x) => x.sec >= e.startSec && x.sec < e.startSec + (r.epochSec || EPOCH_SEC)).length;
        return n ? n + ' in this window' : 'none here';
      }
    };
  }

  /* `ev` is the registry label that grades the lane. `to` is the block that a click on the lane opens. */
  const LANES = {
    hr: { id: 'hr', name: 'Pulse rate', unit: 'bpm', ev: 'Pulse HR', to: 'tachoCard', col: 'teal', h: 74, note: '15 s means', make: rateLane },
    rmssd: { id: 'rmssd', name: 'rMSSD', unit: 'ms', ev: 'rMSSD', to: 'trendCard', col: 'teal', h: 62, make: (r, t) => epochLane(r, t, 'rmssd', 1, 20) },
    sdnn: { id: 'sdnn', name: 'SDNN', unit: 'ms', ev: 'SDNN', to: 'hvTiles', col: 'blue', h: 62, make: (r, t) => epochLane(r, t, 'sdnn', 1, 20) },
    pnn50: { id: 'pnn50', name: 'pNN50', unit: '%', ev: 'pNN50', to: 'hvTiles', col: 'purple', h: 62, make: (r, t) => epochLane(r, t, 'pnn50', 1, 10) },
    lfhf: { id: 'lfhf', name: 'LF/HF', unit: '', ev: 'LF/HF', to: 'hvMore', col: 'amber', h: 62, make: (r, t) => epochLane(r, t, 'lfhf', 2, 0.5) },
    pi: { id: 'pi', name: 'Perfusion index', unit: '%', ev: 'Perfusion Idx', to: 'morphSection', col: 'blue', h: 54, make: (r, t) => epochLane(r, t, 'pi', 2, 0.2) },
    mi: { id: 'mi', name: 'Movement index', unit: '', ev: 'Mean motion idx', to: 'motionCard', col: 'gray', h: 54, make: (r, t) => epochLane(r, t, 'motionIndex', 2, 0.1) },
    mot: { id: 'mot', name: 'Strong movement', unit: '', ev: 'Motion-rejected', to: 'motionCard', col: 'amber', h: 34, make: movementLane },
    led: {
      id: 'led',
      name: 'Light sensors agree',
      unit: '%',
      ev: 'LED agreement',
      to: 'qualitySection',
      col: 'teal',
      h: 54,
      note: 'of the pulses that the app kept',
      make: (r, t) => epochLane(r, t, 'ledAgreementPct', 0, 50, 100)
    },
    beats: { id: 'beats', name: 'Pulses found', unit: '', ev: 'Coverage', to: 'qualitySection', col: 'blue', h: 54, make: (r, t) => epochLane(r, t, 'beats', 0, 100) }
  };
  const lanes = (...ids) => ids.map((k) => LANES[k]);

  /* The page that holds each chart. The shared time line moves two charts: the one of the first page, and
     one more. So the chart of a page is drawn when that page opens. */
  const CHARTS = {
    hrv: { id: 'hvNight', title: 'Variability through the night', note: 'Each step is one 5 min window', lanes: lanes('rmssd', 'sdnn', 'pnn50', 'lfhf') },
    pulse: {
      id: 'puNight',
      title: 'Perfusion and movement through the night',
      note: 'Each step is one 5 min window. Movement index: 0 still, 1 moving. An amber mark is the start of a stretch with strong movement',
      lanes: lanes('pi', 'mi', 'mot', 'hr')
    },
    quality: {
      id: 'quNight',
      title: 'Quality through the night',
      note: 'Each step is one 5 min window. Movement index: 0 still, 1 moving. An amber mark is the start of a stretch with strong movement',
      lanes: lanes('led', 'beats', 'mi', 'mot', 'pi')
    }
  };

  // ── the one time line ────────────────────────────────────────────────────
  let scope = null, // the drawn pulse wave
    rec = null, // the recording on the page
    fromScope = false;
  const TL = create({
    el: 'nightTl',
    id: 'tl',
    chip: 'tlChip',
    lanes: lanes('hr', 'rmssd', 'pi', 'mi', 'mot'),
    lane: (def) => def.make(rec, totalSec(rec)),
    words: WORDS,
    absentText: 'left out or no value',
    how: '<b class="pp-tl-title">The night at a glance</b> <span class="pp-hint">Drag to move the blue line, and the pulse wave follows. Click a name to open its chart.</span>',
    key: '<span>rMSSD, perfusion, movement: each step is one 5 min window</span><span>Movement index: 0 still, 1 moving</span><span><i class="pp-tick"></i>Start of a stretch with strong movement</span>',
    spans: [
      [null, 'Night'],
      [3600, '1 h'],
      [600, '10 min'],
      [10, '10 s']
    ],
    events: () => (rec.events || []).map((e) => e._sec).filter(fin),
    onTime: (sec, quiet) => {
      if (!scope) return;
      fromScope = true;
      scope.goToSec(sec, quiet);
      fromScope = false;
    },
    /* From 10 minutes down the pulse wave can show the same stretch, so it takes the same length. */
    onSpan: (sec) => {
      if (!scope || sec == null || sec > 600) return false;
      scope.setSpanSec(sec);
      return true;
    },
    /* The number is the seconds in one unit of the x axis of that chart. */
    charts: { tachoBody: 60, trendBody: 60, morphTrendBody: 60, motionCard: 60, qualityCard: 60 }
  });
  /** The pulse wave moved by its own controls. The line stays when it is still inside the wave. */
  function scopeMoved(sc) {
    if (fromScope || !rec || sc !== scope || sc.curSec == null || !sc.view) return;
    const a = sc._secAt(sc.view.start),
      b = sc._secAt(sc.view.start + sc.view.span);
    if (sc.curSec >= a && sc.curSec <= b) return;
    TL.setTime((a + b) / 2, true);
  }
  function pageChart() {
    if (!rec) return;
    const now = CHARTS[document.body.dataset.dx];
    for (const c of Object.values(CHARTS)) {
      const el = $(c.id);
      if (el && c !== now) el.textContent = '';
    }
    if (!now || !$(now.id)) return;
    $(now.id).innerHTML = `<div class="card-h">${now.title} <span class="st-note">${now.note}</span></div>` + TL.second(now.id, now.lanes);
    TL.bindSecond();
  }

  // ── cards, rows and summaries ────────────────────────────────────────────
  const rows = (basis, ref, more) =>
    `<span class="pp-r"><i>Basis</i><span>${basis}</span></span>${ref ? `<span class="pp-r"><i>Reference</i><span>${ref}</span></span>` : ''}${more ? `<span class="pp-r"><i>Note</i><span>${more}</span></span>` : ''}`;
  const card = (ic, name, label, v, unit, basis, ref, more) => tile(ic, name, label, v, unit, rows(basis, ref, more));
  /** A row of a small table: name with its evidence word, value with its unit, and a note. */
  const kvRow = ([name, label, v, unit, note, mark]) =>
    `<tr><td>${mark || ''}${name} ${badge(label)}</td><td>${v}${v === '—' || !unit ? '' : ` <small>${unit}</small>`}</td><td>${note || ''}</td></tr>`;
  const kv = (list) => `<table class="pp-kv"><tbody>${list.map(kvRow).join('')}</tbody></table>`;
  const CHIP = { teal: 'pp-w t', blue: 'pp-w b', amber: 'pp-w a' };
  /** The summary of a page. Each row names its words from the values of this recording. */
  function summary(list, limit, from) {
    const row = ([a, b, w, c]) => `<tr><th scope="row">${a}</th><td>${b}</td><td><span class="${CHIP[c]}">${w}</span></td></tr>`;
    return (
      `<div class="card-h">Measurement Summary <span class="st-note">Made from ${from || 'this recording'} by fixed rules</span></div><table class="pp-sumt"><tbody>${list.map(row).join('')}` +
      `<tr class="lim"><th scope="row">Important limitations</th><td>${limit}</td><td><span class="${CHIP.amber}">Insufficient evidence</span></td></tr></tbody></table>`
    );
  }
  const put = (id, html) => {
    const el = $(id);
    if (el) el.innerHTML = html;
  };
  /** One entry of a row of counts, for a value that is no count. */
  const entry = (v, text, label, to) => `<li><a href="#${to}"><b>${v}</b> ${text} ${badge(label)}</a></li>`;
  function noteList(title, list) {
    const out = list.filter(Boolean);
    return out.length ? `<h3>${title}</h3><ul>${out.join('')}</ul>` : '';
  }

  /** Why the numbers of the intervals are empty, or an empty text. */
  const noHrv = (r) => (r.hrvRefusal === 'no-pulse-contact' ? 'No pulse contact' : r.hrvLowConfidence ? 'Low confidence' : '');
  const whole = (r, v) => (fin(v) ? 'Whole recording' : noHrv(r) || 'No value for this recording');
  const siteName = (r) => (r.site ? String(r.site).replace(/-/g, ' ') : null);
  const assumed = (r) => r.siteSource !== 'declared';
  const siteText = (r) => (siteName(r) ? siteName(r) + (assumed(r) ? ' assumed' : '') : 'place unknown');
  const side = (v, lo, hi) => (v < lo ? 'Below' : v > hi ? 'Above' : 'Within');

  function rateCard(r) {
    const some = fin(r.dispHrEpochs) && r.epochs && r.dispHrEpochs < r.epochs.length ? `, ${r.dispHrEpochs} of ${r.epochs.length} have one` : '';
    const basis = !fin(r.dispHr) ? esc(PROF().rateSub(r)) : fin(r.dispHrEpochs) ? 'Median of the 5 min windows' + some : 'Mean of the recording';
    const own = r.ageEntered && r.expRHR && fin(r.dispHr) ? `App estimate ${r.expRHR} bpm` : 'None set';
    return card('heart', 'Pulse rate', 'Pulse HR', num(r.dispHr), 'bpm', basis, own);
  }
  function sdnnCard(r) {
    const v = PROF().sdnnShown(r),
      g = PROF().sdnnGrade(r);
    const basis = !fin(v) ? whole(r, v) : r.sdnnRobust != null ? 'Median of the 5 min windows' : 'Whole recording';
    const raw = r.sdnnRobustBasis === 'ungated-fallback' ? 'Windows not checked for quality' : '';
    const hold = g.hold ? 'Not graded: ' + esc(g.hold.replace(/^not graded · /, '')) : '';
    const ref = !fin(v) || hold ? hold || 'None set' : `50 to 100 ms. ${side(v, 50, 100)}. Source not checked`;
    return card('wave', 'SDNN', 'SDNN', num(v), 'ms', basis, ref, raw);
  }
  function rmssdText(r) {
    const g = PROF().rmssdGrade(r, r.rmssd);
    if (g.reason !== 'no-reference') return 'Not graded: ' + esc(g.text);
    return r.ageEntered && fin(r.expRmssd) ? `App estimate ${r.expRmssd} ms` : 'None with a source';
  }
  /** The sentence of the profile file takes the full width of the tile: a value column is 53 px at 1280 px. */
  const rmssdCard = (r) => {
    const note = PROF().rmssdPulseNote(r.rmssd);
    return tile('pulse', 'rMSSD', 'rMSSD', num(r.rmssd), 'ms', rows(whole(r, r.rmssd), rmssdText(r)) + (note ? `<span class="pp-r pp-wide"><i>Note</i><span>${note}</span></span>` : ''));
  };
  function perfusionCard(r) {
    const pi = r.perfusionIndex,
      b = PROF().perfusionBand(pi, r.site),
      cover = PROF().perfCoverText(r).replace(/^ · /, '');
    const ref = pi == null ? 'None set' : b.why ? (r.site ? `None published for the ${esc(siteName(r))}` : 'Place of the sensor unknown') : b.txt.charAt(0).toUpperCase() + b.txt.slice(1);
    return card(
      'bars',
      'Perfusion index',
      'Perfusion Idx',
      num(pi),
      '%',
      'Pulse part of the light',
      ref,
      [PROF().perfAbsentText(pi, r.perfusionIndexReason), cover ? 'Covers ' + cover : ''].filter(Boolean).join(' · ')
    );
  }
  /** The count of the scored pulses, from the one helper of the profile file. */
  const scored = (r) => PROF().withBeatCount('', r).replace(/^ · /, '');
  const usableCard = (r) =>
    card(
      'shield',
      'Usable signal',
      '% Analyzable',
      num(r.analyzablePct),
      '%',
      fin(r.analyzablePct) ? 'Clean pulses, less coverage gaps and movement' : noHrv(r) || 'No pulses found',
      'None set',
      fin(r.analyzablePct) ? scored(r) : ''
    );
  const movementCard = (r) =>
    card(
      'wave',
      'Strong movement',
      'Motion-rejected',
      num(r.motionRejectedPct),
      '%',
      fin(r.motionRejectedPct) ? `Of the ${num(r.nBeatsMotionExamined)} pulses with movement data` : r.motion ? 'The movement check did not run' : 'No movement data',
      'None set'
    );

  // ── the pages ────────────────────────────────────────────────────────────
  function gapText(r) {
    const h = holes(r);
    if (!h.length) return '';
    const all = h.reduce((s, x) => s + x.b - x.a, 0);
    return h.length === 1 ? `one gap of ${mins(all)}` : `${h.length} gaps, ${mins(all)} in all`;
  }
  function head(r) {
    const total = totalSec(r),
      cut = ends(r, total),
      out = cut.reduce((s, x) => s + x.b - x.a, 0),
      gap = gapText(r);
    const clock = window.PPGUI.timeX(r.t0Ms, 1);
    put(
      'ppId',
      [
        ['Recording', `<b>Light pulse, ${esc(siteText(r))}</b>`],
        ['Recorded', `<b>${hours(recordedSec(r))}</b>`],
        ['Analysed', `<b>${mins(r.durSec)}</b>${gap ? `, ${gap} not counted` : ''}`],
        ['Left out', out ? `<b>${mins(out)}</b> at ${cut.length === 2 ? 'the two ends' : 'one end'}` : '<b>None</b>'],
        ['Calculated', '<b>On this device</b>']
      ]
        .map(([k, v]) => `<div><small>${k}</small><span>${v}</span></div>`)
        .join('')
    );
    const day = fin(r.t0Ms) ? new Date(r.t0Ms).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }) : 'No date in the file';
    const set = (id, t) => {
      const el = $(id);
      if (el) el.textContent = t;
    };
    set('ovNight', day);
    set('ovRange', fin(r.t0Ms) ? `${clock(0)} to ${clock(total)}` : '');
    set('ovCover', `${mins(r.durSec)} analysed${gap ? ', ' + gap : ''}`);
  }
  function nightPage(r) {
    put('ovTiles', rateCard(r) + rmssdCard(r) + sdnnCard(r) + perfusionCard(r) + usableCard(r));
    const cut = (r.events || []).filter((e) => e.impulse === 'motion_artifact_segment').length;
    put(
      'nightNotes',
      noteList('Counts of this night', [
        r.nPulses > 0 && entry(num(r.nPulses), 'pulses found', 'Coverage', 'qualitySection'),
        cut > 0 && entry(num(cut), cut === 1 ? 'stretch with strong movement' : 'stretches with strong movement', 'Motion-rejected', 'motionCard'),
        fin(r.motionRejectedPct) && entry(num(r.motionRejectedPct) + ' %', `of ${num(r.nBeatsMotionExamined)} pulses with strong movement`, 'Motion-rejected', 'motionCard'),
        fin(r.correctionRate) && entry(num(r.correctionRate) + ' %', 'of intervals corrected', 'Correction', 'qualitySection')
      ])
    );
    const gap = gapText(r),
      n = holes(r).length;
    const use = !fin(r.analyzablePct) ? 'No pulse has a score.' : r.analyzablePct > 50 ? 'Most pulses are usable.' : 'Half of the pulses or fewer are usable.';
    put(
      'sumNight',
      summary(
        [
          ['Recording quality', use + (n ? ` There ${n === 1 ? 'is' : 'are'} ${gap}.` : ' There is no gap.'), fin(r.analyzablePct) ? 'Measured' : 'No value', fin(r.analyzablePct) ? 'teal' : 'amber'],
          [
            'Pulse rate and variability',
            fin(r.dispHr) ? 'Both come from the light pulse, not from an ECG.' : 'The recording gives no pulse rate.',
            fin(r.dispHr) ? 'Measured' : 'No value',
            fin(r.dispHr) ? 'teal' : 'amber'
          ],
          crossRow(r, false)
        ],
        'This recording cannot give oxygen level, blood pressure, an apnea count or a rhythm diagnosis.'
      )
    );
  }
  /** The row about the app and the device. The limits are those of the table on the quality page. */
  function crossRow(r, long) {
    const v = r.validation;
    if (!v || !v.hasData || !v.usable || !fin(v.dMean)) return ['Cross-validation', 'There are no device intervals to compare with.', 'Not independently validated', 'blue'];
    const near = v.dMean < 2;
    const beats = v.nDevice > 0 ? ((Math.abs(v.nSelf - v.nDevice) / v.nDevice) * 100).toFixed(1) : null;
    const first = long
      ? `The mean interval ${near ? 'agrees' : 'differs'}.${beats != null ? ` The pulse count differs by ${beats} %.` : ''} Both come from one device.`
      : `The app and the device give ${near ? 'nearly the same mean interval' : 'different mean intervals'}. Both numbers come from one device.`;
    return ['Cross-validation', first, 'Not independently validated', 'blue'];
  }
  const BANDS = [
    ['VLF', 'vlf', 'Very low frequency', 'gray'],
    ['LF', 'lf', 'Low frequency', 'blue'],
    ['HF', 'hf', 'High frequency', 'teal']
  ];
  function bandsCard(r) {
    const f = r.freq || {},
      sum = BANDS.reduce((s, [, k]) => s + (fin(f[k]) ? f[k] : 0), 0);
    const share = (k) => (f[k] / sum > 0 && f[k] / sum < 0.01 ? 'under 1\u00a0%' : `${((f[k] / sum) * 100).toFixed(0)}\u00a0%`);
    const bar =
      sum > 0
        ? `<div class="pp-bands" role="img" aria-label="Share of each frequency band">${BANDS.map(([n, k, , c]) => {
            const p = (f[k] / sum) * 100;
            return fin(p) ? `<i class="c-${c}" style="width:${p.toFixed(2)}%"><b>${n} ${share(k)}</b></i>` : '';
          }).join('')}</div>`
        : '';
    const list = BANDS.map(([n, k, t, c]) => [n, n, num(f[k]), 'ms²', sum > 0 && fin(f[k]) ? `${t}, ${share(k)}` : t, `<i class="pp-key c-${c}"></i>`]);
    return `<div class="card"><div class="card-h">Frequency bands <span class="st-note">Share of the total power</span></div>${bar}${kv(list)}</div>`;
  }
  function hrvPage(r) {
    const f = r.freq || {};
    const dfa = !fin(r.dfa1) ? esc(r.dfa1Reason ? 'No value: ' + r.dfa1Reason : noHrv(r) || 'No value for this recording') : 'Whole recording';
    const hold = PROF().gradeHold(r) || (r.hrvLowConfidence ? 'low confidence' : null);
    put(
      'hvTiles',
      rmssdCard(r) +
        sdnnCard(r) +
        card('bars', 'pNN50', 'pNN50', num(r.dispPn != null ? r.dispPn : r.pnn50), '%', whole(r, r.dispPn != null ? r.dispPn : r.pnn50), 'None set') +
        card('bars', 'LF/HF', 'LF/HF', num(f.lfhf), '', whole(r, f.lfhf), 'None set') +
        card('wave', 'DFA α1', 'DFA α1', num(r.dfa1), '', dfa, fin(r.dfa1) && !hold ? `0.9 to 1.2. ${side(r.dfa1, 0.9, 1.2)}. Source not checked` : hold ? 'Not graded: ' + esc(hold) : 'None set')
    );
    put(
      'hvMore',
      bandsCard(r) +
        `<div class="card"><div class="card-h">More numbers</div>${kv([
          ['Mean interval', 'Mean PPI', num(r.meanRR), 'ms', 'Pulse to pulse'],
          ['ln rMSSD', 'ln rMSSD', num(r.lnRMSSD), '', 'Logarithm of rMSSD'],
          ['Triangular index', 'Triangular index', num(r.triIdx), '', 'Shape of the interval histogram'],
          ['SampEn', 'SampEn', num(r.sampen), '', r.sampen == null && r.sampenReason ? 'No value: ' + esc(r.sampenReason) : 'How irregular the series is']
        ])}</div>`
    );
    const time = fin(r.rmssd),
      freq = fin(f.totalPower);
    put(
      'sumHrv',
      summary(
        [
          [
            'Time numbers',
            time ? 'rMSSD, SDNN and pNN50 come from the light pulse, not from an ECG.' : 'This recording gives no rMSSD. ' + (noHrv(r) ? noHrv(r) + '.' : ''),
            time ? 'Measured' : 'No value',
            time ? 'teal' : 'amber'
          ],
          [
            'Frequency numbers',
            freq ? 'The powers cover the whole recording. Slow changes of the night raise the very low band.' : 'This recording gives no powers.',
            freq ? 'Estimated' : 'No value',
            freq ? 'blue' : 'amber'
          ]
        ],
        'A low number does not name a cause. Age, medicine and movement change each of them.'
      )
    );
  }
  function pulsePage(r) {
    const m = r.morph || {},
      mo = r.motion;
    const none = r.morph ? 'Not found on the median pulse' : 'No median pulse';
    put(
      'puTiles',
      card('pulse', 'Rise time', 'Rise time', num(m.riseTimeMs), 'ms', fin(m.riseTimeMs) ? 'Start to top of the pulse' : none, 'None set') +
        card(
          'wave',
          'Pulse width',
          'Pulse width',
          num(m.pulseWidthMs),
          'ms',
          fin(m.pulseWidthMs) || m.pulseWidthReason !== 'no-half-crossing-after-the-peak' ? (r.morph ? 'At half height' : none) : 'The pulse does not fall to half height',
          'None set',
          assumed(r) && siteName(r) ? esc(siteName(r).charAt(0).toUpperCase() + siteName(r).slice(1)) + ' assumed' : ''
        ) +
        perfusionCard(r) +
        card(
          'wave',
          'Mean movement index',
          'Mean motion idx',
          num(mo && mo.meanMotionIndex),
          '',
          mo && fin(mo.meanMotionIndex) ? 'Two sensors. Scale: 0 still, 1 moving' : 'No movement data',
          'None set'
        ) +
        movementCard(r)
    );
    const cut = (r.events || []).filter((e) => e.impulse === 'motion_artifact_segment').length;
    put('puNotes', noteList('Counts of this page', [cut > 0 && entry(num(cut), cut === 1 ? 'stretch with strong movement' : 'stretches with strong movement', 'Motion-rejected', 'motionCard')]));
    const shape = fin(m.riseTimeMs),
      second = m.dicroticNotchPresent === true;
    put(
      'sumPulse',
      summary(
        [
          [
            'Pulse shape',
            !shape
              ? 'This recording gives no median pulse with a rise time.'
              : second
                ? 'The rise time and the second wave have values.'
                : 'The rise time has a value. The numbers of the second wave stay empty.',
            shape ? 'Measured' : 'No value',
            shape ? 'teal' : 'amber'
          ],
          [
            'Movement',
            fin(r.nBeatsMotionExamined) && fin(r.motionRejectedPct)
              ? `Movement data cover ${num(r.nBeatsMotionExamined)} of the ${num(r.nPulses)} pulses.`
              : 'There are no movement data for the pulses.',
            fin(r.motionRejectedPct) ? 'Measured' : 'No value',
            fin(r.motionRejectedPct) ? 'teal' : 'amber'
          ]
        ],
        assumed(r)
          ? `The shape numbers ${siteName(r) ? 'assume a ' + esc(siteName(r)) : 'have no place'}. The file does not name the place of the sensor.`
          : `You named the place of the sensor: ${esc(siteName(r))}. The file does not confirm it.`
      )
    );
  }
  function qualityPage(r) {
    const v = r.validation,
      chan = r.channel != null && r.channelScores ? r.channelScores[r.channel] : null;
    const agree = v && v.hasData && v.usable ? v.deviceAgreementPct : null;
    const voters = r.ledVoterCount;
    put(
      'quTiles',
      usableCard(r) +
        card(
          'pulse',
          'Clean pulses',
          'Clean pulses',
          num(r.cleanBeatPct),
          '%',
          fin(r.cleanBeatPct) ? 'Signal score 0.5 or more' : 'No pulses found',
          'None set',
          fin(r.cleanBeatPct) ? scored(r) : ''
        ) +
        card('bars', 'Mean signal score', 'Mean SQI', num(r.meanSQI, 2), '', fin(r.meanSQI) ? '0 to 1, for each pulse' : 'No pulses found', 'None set', fin(r.meanSQI) ? scored(r) : '') +
        card(
          'check',
          'Light sensors agree',
          'LED agreement',
          num(r.ledAgreementPct),
          '%',
          !fin(r.ledAgreementPct) ? 'One light sensor only, or no pulses' : fin(r.ledAgree3of3Pct) ? `${num(r.ledAgree3of3Pct)} % with all three` : `${num(voters)} light sensors`,
          voters === 3 ? 'Two of three' : 'None set',
          fin(r.ledAgreementPct) ? 'Of the pulses that the app kept' : ''
        ) +
        card(
          'check',
          'Mean interval, app and device',
          'Agreement',
          num(agree),
          '%',
          fin(agree) ? 'Agreement of the two means' : 'No device intervals to compare with',
          'None set',
          fin(agree) ? 'One device' : ''
        )
    );
    put(
      'quNotes',
      noteList('Counts of this night', [
        r.nDroppedBeats > 0 && entry(num(r.nDroppedBeats), 'peaks left out, seen by one light sensor only', 'LED agreement', 'qualitySection'),
        fin(r.motionRejectedPct) && entry(num(r.motionRejectedPct) + ' %', `of ${num(r.nBeatsMotionExamined)} pulses with strong movement`, 'Motion-rejected', 'motionCard'),
        fin(r.correctionRate) && entry(num(r.correctionRate) + ' %', 'of intervals corrected', 'Correction', 'qualitySection'),
        fin(r.cadenceDoubtPct) && entry(num(r.cadenceDoubtPct) + ' %', `rate doubt in ${num(r.cadenceDoubtWindows)} windows`, 'Cadence doubt', 'qualitySection'),
        chan && fin(chan.snr) && entry(num(chan.snr, 2), 'signal to noise ratio', 'In-band SNR', 'qualitySection')
      ])
    );
    const all = r.ledAgreementPct === 100;
    put(
      'sumQuality',
      summary(
        [
          [
            'Signal',
            !fin(r.ledAgreementPct)
              ? 'The light sensors have no agreement value.'
              : all
                ? 'The light sensors agree on 100 % of the pulses that the app kept, rounded' + (holes(r).length ? `, except in the ${holes(r).length === 1 ? 'gap' : 'gaps'}.` : '.')
                : 'The light sensors do not agree on each pulse that the app kept.',
            fin(r.ledAgreementPct) ? 'Measured' : 'No value',
            fin(r.ledAgreementPct) ? 'teal' : 'amber'
          ],
          crossRow(r, true)
        ],
        'Good signal does not make a number true. A second instrument did not record this night.'
      )
    );
  }

  /** Called for each recording that the page shows, after the analysis and the other parts of the page. */
  function render(sc, r) {
    if (!$('nightTl') || !r) return;
    scope = sc;
    rec = r;
    head(r);
    nightPage(r);
    hrvPage(r);
    pulsePage(r);
    qualityPage(r);
    const total = totalSec(r);
    if (total > 0) {
      const mid = sc && sc.view && sc.N ? sc._secAt(sc.view.start + sc.view.span / 2) : total / 2;
      TL.open({ key: [r.t0Ms, r.nPulses, total].join('|'), total, t0Ms: r.t0Ms, sec: mid });
      pageChart();
    }
  }
  function clear() {
    rec = scope = null;
    for (const id of [
      'ppId',
      'ovTiles',
      'hvTiles',
      'puTiles',
      'quTiles',
      'nightTl',
      'hvNight',
      'puNight',
      'quNight',
      'nightNotes',
      'puNotes',
      'quNotes',
      'hvMore',
      'sumNight',
      'sumHrv',
      'sumPulse',
      'sumQuality',
      'sumNights',
      'ovNight',
      'ovRange',
      'ovCover'
    ]) {
      const el = $(id);
      if (el) el.textContent = '';
    }
  }
  new MutationObserver(pageChart).observe(document.body, { attributes: true, attributeFilter: ['data-dx'] });

  /* The theme script of the page writes a picture sign before the word. That script is in the compute
     closure, so it keeps its bytes and the sign goes away here. This listener runs after that one. */
  document.addEventListener('DOMContentLoaded', () => {
    const b = $('themeBtn');
    if (!b) return;
    const plain = () => {
      b.textContent = document.body.classList.contains('light') ? 'Dark' : 'Light';
    };
    plain();
    b.addEventListener('click', plain);
  });

  // ── the summary of the recordings together (Tern #30881) ─────────────────
  const and = (list) => (list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]);
  const named = (f) => `${esc(f.name)} ${badge(f.label)}`;
  /**
   * Says why a number of the page has no answer in `list`. A number with `min` values or more and a reason of
   * the engine has a cause of its own, and each other number has too few values.
   */
  function absent(x, list, min, what) {
    const held = x.facts.filter((f) => !list.includes(f) && f.st.n >= min && f.st.trendLabelReason),
      out = x.asked.filter((n) => !list.concat(held).some((f) => f.name === n)),
      say = [];
    for (const [code, why] of [
      ['undated-item', 'a recording has no date'],
      ['no-day-rate', 'the start times do not differ']
    ]) {
      const k = held.filter((f) => f.st.trendLabelReason === code).length;
      if (k) say.push(`${k} ${k === 1 ? 'number has' : 'numbers have'} no ${what}, because ${why}.`);
    }
    if (out.length) say.push(`${esc(and(out))} ${out.length === 1 ? 'has' : 'have'} too few values.`);
    return { held: held.length > 0, text: say.join(' ') };
  }
  /**
   * @param {{ n: number, dates: string[], undated: number, asked: string[], limit: number, facts: {name: string, label: string, unit: string, st: any, own: boolean, z: string}[] }} x
   *   `asked` = the name of each number of the page. `facts` = those with two values or more. `z` = the text of the card.
   */
  function nightsSummary(x) {
    const row = (name, text, tag) => [name, text, tag, tag === 'Measured' ? 'teal' : tag === 'Estimated' ? 'blue' : 'amber'];
    const { facts } = x,
      NONE = 'Not measured';
    const range = !x.dates.length ? '' : x.dates[0] === x.dates[1] ? ` of ${x.dates[0]}` : ` from ${x.dates[0]} to ${x.dates[1]}`;
    const first = `${x.n} recordings${range}.${x.undated ? ` ${x.undated} ${x.undated === 1 ? 'has' : 'have'} no date.` : ''}`;

    const own = facts.filter((f) => f.own),
      far = own.filter((f) => Math.abs(f.st.zLatest) >= x.limit),
      based = facts.filter((f) => f.st.n >= 3).length;
    // The baseline text counts the numbers inside the limit. The next sentence names the others.
    const near = own.length - far.length || !own.length ? PROF().baselineText(own.length - far.length, x.limit, based) : '';
    const same = far.every((f) => f.st.n === far[0].st.n);
    const before = (f) => `from the mean of the ${f.st.n - 1} recordings before`;
    const out = !far.length ? '' : same ? and(far.map((f) => `${named(f)} is ${f.z}`)) + ` ${before(far[0])}.` : far.map((f) => `${named(f)} is ${f.z} ${before(f)}.`).join(' ');
    const newest = [near, out].filter(Boolean).join(' ');

    const ruled = facts.filter((f) => f.st.trendLabel !== 'insufficient'),
      moved = ruled.filter((f) => f.st.trendLabel !== 'stable'),
      still = ruled.length - moved.length;
    const way = (f) => `${named(f)} went ${f.st.tau > 0 ? 'up' : 'down'}`;
    const p = (f) => (f.st.p > 0 ? `p = ${f.st.p}` : 'p &lt; 0.001');
    const noTrend = absent(x, ruled, 4, 'trend');
    const trend = !ruled.length
      ? (noTrend.held && noTrend.text) || 'A trend needs four recordings with a value.'
      : (!moved.length
          ? 'No number shows a clear trend.'
          : moved.length === 1
            ? `${way(moved[0])} over these recordings (Mann–Kendall ${p(moved[0])}).`
            : `${and(moved.map((f) => `${way(f)} (${p(f)})`))} over these recordings (Mann–Kendall).`) +
        (moved.length && still ? (still === 1 ? ' The other number shows no clear trend.' : ` The other ${still} numbers show no clear trend.`) : '') +
        (noTrend.text && ' ' + noTrend.text);

    const cut = facts.filter((f) => f.st.ci && f.st.n >= 7),
      shift = cut.filter((f) => f.st.ci[0] > 0 || f.st.ci[1] < 0);
    const by = (f) => `${named(f)} shifted by ${(f.st.deltaHalves > 0 ? '+' : '') + String(f.st.deltaHalves).replace('-', '−')} ${f.unit}`;
    const noHalves = absent(x, cut, 7, 'comparison');
    const halves = !cut.length
      ? (noHalves.held && noHalves.text) || 'This comparison needs seven recordings with a value.'
      : (!shift.length ? 'No number shows a clear shift.' : `${and(shift.map(by))}. The 95 % range of ${shift.length === 1 ? 'this' : 'each'} shift does not include 0.`) +
        (noHalves.text && ' ' + noHalves.text);

    return summary(
      [
        row('Recordings', first, 'Measured'),
        row('Newest recording', newest, own.length ? 'Estimated' : NONE),
        row('Trend', trend, ruled.length ? 'Estimated' : NONE),
        row('First and second half', halves, cut.length ? 'Estimated' : NONE)
      ],
      'The page tests several numbers at one time, so one can stand out by chance. A change does not name its cause, and it is no diagnosis.',
      'these recordings'
    );
  }

  /* Paper opens no fold-out, so each one is open while the page prints. */
  let shut = [];
  window.addEventListener?.('beforeprint', () => {
    shut = [...document.querySelectorAll('main details.how:not([open])')];
    for (const d of shut) d.open = true;
  });
  window.addEventListener?.('afterprint', () => {
    for (const d of shut) d.open = false;
    shut = [];
  });

  window.PPGNight = {
    render,
    clear,
    scopeMoved,
    setTime: TL.setTime,
    time: TL.time,
    holes,
    totalSec,
    recordedSec,
    ends,
    outside,
    epochLane,
    rateLane,
    movementLane,
    summary,
    nights: (x) => put('sumNights', nightsSummary(x)),
    nightsSummary,
    kv,
    icon,
    counts,
    reasonText,
    WORDS,
    LANES,
    CHARTS
  };
})();
