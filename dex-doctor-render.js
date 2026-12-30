/*
 * dex-doctor-render.js: the one sentence that tells a reader to show a value to a doctor, its limits and its words
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no metric and grades nothing. An app gives it finished values, and it returns
 * one note or null. The limits and the words live here, and no app keeps a copy (boards #29274 and #29286).
 *
 * WHO GETS NO NOTE: an absent or refused value, a value whose quality check failed (`ok: false`), and sample data.
 * WHAT HAS NO RULE, ON PURPOSE: QTc, because Tepna did not test its QT against the marks of experts. A pause,
 * Cheyne-Stokes, extra beats, one low oxygen sample, HRV, scores, sleep stages, EEG and movement, because we
 * found no limit with a source.
 *
 * `ours` names the part of a limit that Tepna chose. The guide of each app prints "chosen by Tepna" beside it.
 * Exposes window.DexDoctor
 */
((global) => {
  'use strict';

  const LIMITS = {
    ox88Min: 5, // minutes of the night below 88 %
    odi4: 15, // events per hour
    ahi: 15, // events per hour on therapy
    ahiUseH: 4, // hours of use that the AHI needs
    hrHigh: 131, // bpm, at or above
    hrLow: 40, // bpm, at or below
    hrMin: 10, // minutes in one run
    gluLowMgdl: 54, // below (3.0 mmol/L)
    gluLowMin: 15,
    gluHighMgdl: 300, // at or above (16.7 mmol/L)
    gluHighMin: 120
  };

  const NEWS2 = 'Royal College of Physicians 2017, National Early Warning Score (NEWS) 2';
  const AASM = 'Adult Obstructive Sleep Apnea Task Force of the American Academy of Sleep Medicine 2009, J Clin Sleep Med 5(3):263-276, doi:10.5664/jcsm.27497';
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const badge = (label) => (label && typeof global.evBadge === 'function' ? global.evBadge(label) : '');
  const show = (v) => String(Math.round(v * 10) / 10);
  const glu = (unit, mgdl, mmol) => (unit === 'mg/dL' ? mgdl + ' mg/dL' : mmol + ' mmol/L');

  /* One row for each value. `hit` reads the item of the app, and a value of a wrong type never hits. */
  const RULES = {
    ox88: {
      hit: (x) => num(x.value) && x.value >= LIMITS.ox88Min,
      reason: (x) => `Your oxygen was below 88 % for ${show(x.value)} minutes.`,
      source: 'CMS National Coverage Determination 240.2, oxygen saturation of 88 % in sleep',
      ours: '5 minutes or more in the night'
    },
    odi4: {
      hit: (x) => num(x.value) && x.value >= LIMITS.odi4,
      reason: (x) => `Your oxygen dropped ${show(x.value)} times per hour.`,
      source: AASM + ', the moderate band of the breathing events per hour',
      ours: 'this band for the oxygen drops of the 4 % rule'
    },
    ahi: {
      hit: (x) => num(x.value) && x.value >= LIMITS.ahi && num(x.useH) && x.useH >= LIMITS.ahiUseH,
      reason: (x) => `You had ${show(x.value)} breathing events per hour on therapy.`,
      end: 'If it shows again, or if you feel unwell, show this page to the team that manages your therapy.',
      source: AASM + ', the moderate band of the breathing events per hour',
      ours: 'this band for a night on therapy, with 4 hours of use or more'
    },
    /* `value` is true only when the screen of the app says "possible". The limit is the screen's own. */
    rhythm: {
      hit: (x) => x.value === true,
      reason: () => 'Your heartbeat was irregular in this recording.',
      source: 'Van Gelder IC et al. 2024, Eur Heart J 45(36):3314-3414, doi:10.1093/eurheartj/ehae176: atrial fibrillation needs an ECG to confirm it',
      ours: ''
    },
    /* `value` is the longest run in minutes, from `longestRunMin`, over minutes with no movement. */
    hrHigh: {
      hit: (x) => num(x.value) && x.value >= LIMITS.hrMin,
      reason: () => `Your heart rate stayed above 130 at rest for ${LIMITS.hrMin} minutes or more.`,
      source: NEWS2 + ', the highest score of the pulse',
      ours: '10 minutes or more in one run'
    },
    hrLow: {
      hit: (x) => num(x.value) && x.value >= LIMITS.hrMin,
      reason: () => `Your heart rate stayed at 40 or below for ${LIMITS.hrMin} minutes or more.`,
      more: 'A low heart rate can be normal in sleep and in trained persons.',
      source: NEWS2 + ', the highest score of the pulse',
      ours: '10 minutes or more in one run'
    },
    gluLow: {
      hit: (x) => num(x.value) && x.value >= LIMITS.gluLowMin,
      reason: (x) => `Your glucose was below ${glu(x.unit, '54', '3.0')} for 15 minutes or more.`,
      end: 'Tell your diabetes team about it, also if you felt nothing.',
      source:
        'American Diabetes Association Professional Practice Committee 2025, Diabetes Care 48(Suppl 1):S128-S145, doi:10.2337/dc25-S006 (level 2); Danne T et al. 2017, Diabetes Care 40(12):1631-1640, doi:10.2337/dc17-1600 (15 minutes)',
      ours: ''
    },
    gluHigh: {
      hit: (x) => num(x.value) && x.value >= LIMITS.gluHighMin,
      reason: (x) => `Your glucose stayed at ${glu(x.unit, '300', '16.7')} or above for 2 hours or more.`,
      source: 'CDC, About Diabetic Ketoacidosis: a blood sugar that stays at 300 mg/dL or above',
      ours: '2 hours or more in one run'
    }
  };

  const FAULT = 'A sensor fault can also cause this.';
  const END = 'If it shows again, or if you feel unwell, show this page to a doctor.';
  const NOW = 'This page shows a past recording. For chest pain, trouble with breathing or fainting now, call the emergency number.';

  /* The longest run of points that pass `test`, in minutes. `points` is `[{ min, v }]` in time order, and one
     point stands for `stepMin` minutes. An absent value ends a run, and so does a hole between two points.
     With no usable point the answer is null: nothing was looked at. */
  function longestRunMin(points, test, stepMin) {
    if (!Array.isArray(points) || !(stepMin > 0)) return null;
    let best = null,
      from = null,
      last = null;
    for (const p of points) {
      if (!p || !num(p.min)) continue;
      if (!num(p.v)) {
        from = null;
        continue;
      }
      if (best == null) best = 0;
      if (!test(p.v)) {
        from = null;
        continue;
      }
      if (from == null || p.min - last > stepMin * 1.5) from = p.min;
      last = p.min;
      /* Fractions of a minute add up to a hair under 10. The step of a millionth of a minute removes that. */
      best = Math.max(best, Math.round((last - from + stepMin) * 1e6) / 1e6);
    }
    return best;
  }
  const highRunMin = (points, stepMin) => longestRunMin(points, (v) => v >= LIMITS.hrHigh, stepMin);
  const lowRunMin = (points, stepMin) => longestRunMin(points, (v) => v <= LIMITS.hrLow, stepMin);

  /* `items` is `[{ id, value, label, ok, useH, unit }]`. `label` is the metric name that the registry of the
     app knows, and it gives the evidence mark of the number in the sentence. One note holds each reason and the common text one time.
     An unknown id throws: a misspelt rule would otherwise hide its sentence for ever. */
  function note(items, opts) {
    const list = Array.isArray(items) ? items : [];
    const hits = [];
    for (const x of list) {
      if (!x) continue;
      if (!Object.hasOwn(RULES, x.id)) throw new Error('DexDoctor: no rule for "' + x.id + '"');
      if (x.ok !== false && RULES[x.id].hit(x)) hits.push(x);
    }
    if (!hits.length || (opts && opts.sample)) return null;
    const rules = hits.map((x) => RULES[x.id]);
    const own = rules.find((r) => r.end);
    return {
      ids: hits.map((x) => x.id),
      reasons: hits.map((x) => RULES[x.id].reason(x)),
      labels: hits.map((x) => x.label || ''),
      text: [...rules.filter((r) => r.more).map((r) => r.more), FAULT, own ? own.end : END].join(' '),
      now: NOW
    };
  }

  /* The block for the page, in calm colours: the class carries no status word. No note gives no markup. */
  function html(n) {
    if (!n) return '';
    const why = n.reasons.map((s, i) => `<p class="doctor-why">${badge(n.labels[i])}<b>${s}</b></p>`).join('');
    return `<aside class="doctor-note" role="note">${why}<p>${n.text}</p><p class="doctor-now">${n.now}</p></aside>`;
  }

  global.DexDoctor = { LIMITS, RULES, note, html, longestRunMin, highRunMin, lowRunMin };
})(typeof window !== 'undefined' ? window : globalThis);
