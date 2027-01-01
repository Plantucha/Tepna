/*
 * oxydex-look-render.js: the pages of OxyDex
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. `renderAll` writes the result of each night as before. This file gives each block of the selected
 * night its page, makes cards from its number tiles, and draws the charts of the finished result. It calculates no
 * health number. An absent value stays a gap or keeps the reason that its tile had. Exposes window.OxyLook.
 */
(() => {
  'use strict';
  const doc = document,
    body = doc.body,
    P = window.DexParts,
    { create, clock } = window.DexTimeline,
    AR = window.DexAround,
    fin = Number.isFinite;
  const $ = (id) => doc.getElementById(id);
  const esc = (v) => window.escHTML(String(v));
  const badge = (label) => (typeof window.evBadge === 'function' ? window.evBadge(label) : '');
  const adult = () => window._oxyAdult(true) === true;
  const phone = () => typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches;
  const wide = () => (phone() ? 400 : 860);
  /** A count prints whole. A part of a minute prints with one decimal, so two bars of 1.6 and 2.4 do not both read 2. */
  const num = (v) => (Number.isInteger(v) || v >= 10 ? String(Math.round(v)) : v < 0.05 ? '&lt;0.1' : v.toFixed(1));
  let DREW = null; // the width class of the last drawing
  const minus = (v) => String(v).replace('-', '−');
  /* The two writers of this file. Each text of a tile, a date or a name passes esc before it gets here. */
  const paint = (el, html) => {
    el.innerHTML = html;
  };
  const add = (el, html) => {
    el.insertAdjacentHTML('beforeend', html);
  };
  const put = (id, html) => {
    const el = $(id);
    if (el) paint(el, html);
  };
  const svg = (w, h, inner, name) => `<svg class="ox-svg" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(name)}">${inner}</svg>`;
  /** A card with a chart. `label` is the registry name that grades what the chart draws. */
  const card = (id, title, label, foot) =>
    `<div class="card"><div class="card-h">${title} ${label ? badge(label) : ''}</div><div id="${id}"></div>${foot ? `<p class="tl-foot">${foot}</p>` : ''}</div>`;
  const row = (name, label, text) => `<div class="ox-line"><span>${name} ${label ? badge(label) : ''}</span><b>${text}</b></div>`;
  const none = (text) => `<p class="tl-foot">${text}</p>`;

  // ── the words of the flags ──────────────────────────────────────────────
  /* The export, the CSV and the filters keep the codes. Only the page shows these words. `#` takes the value that
     stands in the brackets, or the minutes after the wave sign. */
  const FLAG = {
    T90_ELEVATED: 'More than 1 % of the time below 90 % oxygen',
    T95_HIGH: 'More than 15 % of the time below 95 % oxygen',
    SPO2_CRITICAL_DIP: 'Lowest oxygen 88 % or less',
    ODI4_ABNORMAL: '5 or more dips of 4 % per hour',
    ODI4_BORDERLINE: '2 to 5 dips of 4 % per hour',
    ODI3_ELEVATED: '15 or more dips of 3 % per hour',
    HR_SPIKES: '# fast pulse rises (limit in the app: 4)',
    PLM_CANDIDATE: 'Pulse rises at regular times, about # min apart',
    PERIODIC_BREATHING: '# periods with regular oxygen swings (limit in the app: 4)',
    MAX_HR: 'Highest pulse # bpm (limit in the app: 105)',
    HRV_LOW_pNN3: 'Few pulse steps of 3 bpm or more: # (limit in the app: 0.2 %)',
    HRV_HR_RISING: 'Pulse rises through the night, # bpm per hour (limit in the app: 1.5)',
    RESTLESS_NIGHT: '# of the night in half hours with movement (limit in the app: 40 %)',
    POOR_STABILITY: 'Sleep stability score # of 100 (limit in the app: 50)',
    BRADYCARDIA: 'Pulse below 40 bpm for 10 s or more, # times',
    TACHYCARDIA_EVENTS: 'Pulse above 100 bpm for 10 s or more, # times',
    BLUNTED_AROUSAL: 'Few pulse rises for the number of oxygen swings',
    HIGH_AROUSAL_IDX: 'Pulse rises and 4 % dips together: # per hour (limit in the app: 5)',
    NOCTURNAL_STRESS: 'Night stress score # of 100 (limits in the app: 60 and 80)',
    WTDSI_ELEVATED: 'Dip score from depth and length: # (limit in the app: 5)',
    SBII_Q4: 'SBII #, group 4 of 5 in the SHHS study',
    SBII_Q5: 'SBII #, group 5 of 5 in the SHHS study',
    PRED3P_Q4: 'pRED-3p #, group 4 of 5 in the SHHS study',
    PRED3P_Q5: 'pRED-3p #, group 5 of 5 in the SHHS study'
  };
  const NOTE = {
    REGULAR: 'Pulse rises at regular times, about # min apart',
    REM_BOUNDARY: 'Pulse rises at regular times, about # min apart',
    HRV_FLOOR_HIGH: 'Low end of the pulse: # bpm (limit in the app: 65)',
    CADENCE_THINNED: 'The file has a row each #. The app uses one row per second',
    CADENCE_HELD: 'The file has a row each #, not each second',
    HR_ARTIFACT_CLEANED: '# pulse values corrected after a sudden jump',
    HR_DOUBLED_REMOVED: '# pulse values left out, because the sensor counted double',
    CLOCK_SPIKES_REMOVED: '# pulse rises left out, too fast for a heart',
    SENSOR_WARMUP_TRIMMED: 'First # s left out, the sensor was not ready',
    SENSOR_COOLDOWN_TRIMMED: 'Last # s left out, the sensor gave a fixed value',
    SPO2_NADIR_GATED: 'Lowest oxygen is #',
    NOT_FULLY_ASSESSED: 'Not fully assessed',
    OK: 'No flag'
  };
  /** The words of one flag code as `{ text, note }`, or null for a code that this table does not know. The text is not escaped. */
  function flagWords(code, share) {
    const m = /^([A-Za-z0-9_]+?)(?:~([\d.]+)min|\(([^)]*)\))?$/.exec(String(code));
    if (!m) return null;
    const own = (t) => Object.prototype.hasOwnProperty.call(t, m[1]);
    if (!own(FLAG) && !own(NOTE)) return null;
    let text = own(FLAG) ? FLAG[m[1]] : NOTE[m[1]];
    const v = m[2] || m[3];
    if (m[1] === 'SPO2_NADIR_GATED') {
      const g = /^([\d.]+)\D+([\d.]+)/.exec(v || '');
      if (!g) return null;
      text = `Lowest oxygen is ${g[2]} %. A value of ${g[1]} % was left out as a sensor effect`;
    } else if (m[1] === 'NOT_FULLY_ASSESSED') {
      const c = /([\d.]+)\s*%/.exec(v || '');
      if (c) text += `, oxygen measured in ${c[1]} % of the time`;
      else if (fin(share)) text += `, oxygen measured in ${+(share * 100).toFixed(1)} % of the time`;
    } else if (text.includes('#')) {
      if (!v) return null; // a code with no value keeps its own text
      text = text.replace('#', v.replace(/(\d)([%s])/, '$1 $2').replace(/ s$/, text.includes('# s') ? '' : ' s'));
    }
    return { text, note: own(NOTE) };
  }

  // ── the selected night ──────────────────────────────────────────────────
  let N = null, // what the charts read
    want = null, // the name of the night that the user selected
    TL = null;
  const nameOf = (n) => (n ? (n.date || '') + '|' + (n.t0Ms ?? '') + '|' + (n.fname || '') : null);
  /** The place of the selected night in the list. A night that is gone gives place to the newest one. */
  function pick(nights) {
    const i = want == null ? -1 : nights.findIndex((n) => nameOf(n) === want);
    if (i < 0) want = null;
    return Math.max(0, i);
  }
  /** Selects one night and draws all pages again. */
  function select(n, page) {
    want = nameOf(n);
    window.renderAll();
    if (page && window.DexUI) window.DexUI.show(page);
  }
  let LIST = [];

  // ── each block of a night has one page ──────────────────────────────────
  const HOME = [
    [/^Signal Quality/, 'quality'],
    [/^(Smart Summary|Flagged metrics|Flags)/, 'sum'],
    [/^Recording/, 'night'],
    [/^(SpO₂|Desaturation Profile|Clinical Hypoxic|CT Thresholds|Hypoxic Burden|Periodic Breathing|Desaturation · Pulse)/, 'oxygen'],
    [/^(Performance Projection|\W*Next-Day Training|HR Profile|Cross-Signal|HR Advanced|HRV · 1Hz|HR Spikes|Respiratory Rate)/, 'pulse'],
    [/^(Sleep Quality|Sleep Architecture|Sleep Stages|Composite Scores|Movement Profile|30-min Motion)/, 'sleep']
  ];
  const TRACE = [
    [/^(Asleep|Motion)/, 'sleep'],
    [/^Pulse/, 'pulse'],
    [/^SpO/, 'oxygen'],
    [/./, 'night']
  ];
  const homeOf = (table, text, other) => {
    const t = text.replace(/\s+/g, ' ').trim(),
      hit = table.find((x) => x[0].test(t));
    return hit ? hit[1] : other;
  };
  const box = (page) => $(page === 'sum' ? 'oxNightSum' : 'oxOld-' + page);
  function section(page, tier) {
    const el = doc.createElement('div');
    el.className = 'card ox-sec';
    if (tier && tier !== 'primary') el.dataset.tier = tier;
    box(page).appendChild(el);
    return el;
  }
  /** Moves the blocks of one night view to their pages. A heading takes along all that stands below it. */
  function deal(from, tier) {
    let to = null;
    for (const el of [...from.children]) {
      const inner = el.matches('.sec-label') ? null : el.querySelector('.sec-label');
      if (el.matches('.night-detail-header')) $('oxNightSum').prepend(el);
      else if (el.id && /^oxStageNet/.test(el.id)) {
        const s = section('sleep', el.dataset.tier || tier);
        s.appendChild(el);
        s.classList.add('ox-chart', 'ox-net');
      } else if (el.matches('.research-accordion') && !inner) {
        const s = section('numbers', el.dataset.tier || tier);
        s.appendChild(el);
      } else if (el.matches('.research-accordion-header')) el.remove();
      else if (el.matches('.sec-label')) {
        const t = el.textContent;
        if (/^\s*Night traces/.test(t)) {
          el.remove();
          to = null;
        } else if (/^\s*T-Index/.test(t)) {
          to = section('oxygen', tier);
          to.appendChild(el);
          to.dataset.split = '1';
        } else if (el.matches('.sec-label-xs') && to) to.appendChild(el);
        else {
          to = section(homeOf(HOME, t, 'numbers'), tier);
          to.appendChild(el);
        }
      } else if (el.matches('.chart-wrap') && !to) {
        const s = section(homeOf(TRACE, el.textContent, 'night'), tier);
        s.classList.add('ox-chart');
        s.appendChild(el);
      } else if (inner && !el.matches('.grid, .proj-grid, .smart-summary, .oxy-sq')) {
        deal(el, el.dataset.tier && el.dataset.tier !== 'primary' ? el.dataset.tier : tier);
        el.remove();
        to = null;
      } else if (to) to.appendChild(el);
      else $('oxNotes').appendChild(el);
    }
  }
  /** One heading held two cards that now have two pages: the time below each level, and the sleep stability. */
  function split() {
    const s = doc.querySelector('.ox-sec[data-split]');
    if (!s) return;
    const cards = s.querySelectorAll('.proj-grid > *');
    s.querySelector('.sec-label').textContent = 'T-Index';
    for (const c of cards)
      if (/Sleep Stability/i.test(c.textContent)) {
        const to = section('sleep', s.dataset.tier);
        paint(to, '<div class="sec-label">Sleep Stability</div><div class="proj-grid"></div>');
        to.lastChild.appendChild(c);
      }
  }

  /** A block that opens on a click. It stands open on paper. */
  function fold(title, list, into) {
    const d = doc.createElement('details');
    d.className = 'card acc-details ox-fold';
    paint(d, `<summary>${esc(title)}</summary>`);
    for (const x of list) if (x) d.appendChild(x);
    if (into) into.appendChild(d);
    return d;
  }
  /** The last steps for the blocks of a night: two small blocks stand side by side, and long ones open on a click. */
  function tidy() {
    for (const s of doc.querySelectorAll('.ox-old > .ox-sec')) {
      const chart = s.classList.contains('ox-chart'),
        one = chart && s.parentElement.querySelectorAll('.ox-chart').length === 1;
      if (s.matches('.ox-net')) s.classList.add('ox-half');
      if (one || s.querySelector('.proj-grid, table, .oxy-sq, .acc-details') || (!chart && s.querySelectorAll('.metric').length > 3)) continue;
      s.classList.add('ox-half');
    }
    for (const t of doc.querySelectorAll('.ox-chart .chart-title')) {
      const ev = t.querySelectorAll('.ev');
      if (ev.length === 1) t.insertBefore(ev[0], t.querySelector('.cite-note'));
    }
    const folded = (page, find, title) => {
      const s = [...box(page).querySelectorAll('.ox-sec')].find((x) => x.querySelector(find) && (!title.at || title.at.test(x.textContent)));
      if (!s) return;
      const d = fold(
        title.text,
        [...s.childNodes].filter((x) => !(x.matches && x.matches('.sec-label')))
      );
      if (s.dataset.tier) d.dataset.tier = s.dataset.tier;
      d.classList.add('ox-sec');
      s.replaceWith(d);
    };
    folded('oxygen', '.opc-head, .oxy-projcard', { text: 'Apnea Bench' });
    folded('oxygen', '.proj-grid', { text: 'T-Index: the share of the time below each level', at: /T-Index/ });
    folded('quality', '.oxy-sq', { text: 'All facts of the signal quality' });
    pair();
  }
  /** A half block with no neighbor takes the full row. The level hides some blocks, so each change of the level counts again.
      The charts stand first, so the block without a neighbor is the last one that is no chart, or the last chart. */
  function pair() {
    for (const b of doc.querySelectorAll('.ox-old:not(.ox-three)')) {
      const half = [...b.querySelectorAll(':scope > .ox-half')];
      for (const x of half) x.classList.remove('ox-wide');
      const seen = half.filter((x) => getComputedStyle(x).display !== 'none'),
        small = seen.filter((x) => !x.matches('.ox-chart'));
      if (seen.length % 2) (small.length ? small : seen)[(small.length || seen.length) - 1].classList.add('ox-wide');
    }
  }
  /** One card at the end of the page: the sentence of the summary, the flags, and the first five flagged numbers. */
  function summary() {
    const at = $('oxNightSum'),
      secs = [...at.querySelectorAll('.ox-sec')],
      by = (re) => secs.find((x) => re.test(x.querySelector('.sec-label')?.textContent || '')),
      smart = by(/^\s*Smart/),
      flags = by(/^\s*Flags/),
      ranked = by(/^\s*Flagged/),
      first = smart && smart.querySelector('.smart-summary > :not(.proj-grid)');
    const c = doc.createElement('div');
    c.className = 'card';
    paint(c, '<div class="card-h">Measurement Summary</div><div class="ox-sum"><div><h4>In one sentence</h4></div><div><h4>Flags</h4></div><div><h4>First flagged numbers</h4></div></div>');
    const col = c.querySelectorAll('.ox-sum > div');
    if (first) col[0].appendChild(first);
    if (flags) for (const x of [...flags.children]) if (!x.matches('.sec-label:not(.sec-label-xs)')) col[1].appendChild(x);
    const top = ranked ? [...ranked.querySelectorAll('.metric')].slice(0, 5) : [];
    for (const m of top) {
      const ev = m.querySelector('.ev');
      add(col[2], `<div class="ox-line"><span>${esc(m.querySelector('.m-label').textContent)} ${ev ? ev.outerHTML : ''}</span><b>${esc(m.querySelector('.m-val').textContent)}</b></div>`);
    }
    if (!top.length) add(col[2], none('No flagged number.'));
    const head = at.querySelector('.night-detail-header');
    at.replaceChildren(c);
    if (head) c.appendChild(head);
    if (smart) fold('All parts of the summary', [...smart.children].slice(1), at);
    if (ranked) fold('All flagged numbers, the most severe first', [...ranked.children].slice(1), at);
  }

  // ── the cards at the top of each page ───────────────────────────────────
  const hm = (sec) => Math.floor(sec / 3600) + ' h ' + String(Math.floor((sec % 3600) / 60)).padStart(2, '0') + ' min';
  const group = (q) => (q && /^Q[1-5]/.test(q) ? `group ${String(q)[1]} of 5 in the SHHS study, 5 is the highest` : null);
  /* [page, icon, name on the card, name of the tile, unit, text below, tip]. The number, its color, its evidence word and an
     absent value with its reason come from the tile that `nightDetail` wrote. The tile then leaves the page. */
  const FROM30 = 'The windows start 30 minutes into the file.';
  const CARDS = [
    ['Night', 'bars', 'Oxygen dips of 4 % (ODI-4)', 'ODI-4', '/h', (n, u) => u.replace(/^evt\/hr · /, '').replace(' total', ' dips') + tierText(u)],
    ['Night', 'wave', 'Mean oxygen', 'Mean SpO₂', '%', (_n, u) => u.replace(/^std /, 'standard deviation ')],
    ['Night', 'wave', 'Lowest oxygen', 'Min SpO₂', '%', (_n, u) => u.replace(/^max (\S+)%/, 'highest $1 %')],
    [
      'Night',
      'clock',
      'Time below 90 %',
      'T90',
      '%',
      (n, u) => (n.ctPrec && fin(n.ctPrec.ct90m) && fin(n.stats.spo2MeasuredSec) ? `${n.ctPrec.ct90m} min of ${hm(n.stats.spo2MeasuredSec)} with a value` : u)
    ],
    [
      'Night',
      'heart',
      'Mean pulse',
      'Mean HR',
      'bpm',
      (n) => (n.hrProf && fin(n.hrProf.hrCoveredN) && n.hrProf.hrCoveredN > 0 ? `${(n.hrProf.hrCoveredN / 3600).toFixed(1)} h with a pulse value` : '')
    ],
    ['Night', 'bars', 'Oxygen dips of 3 % (ODI-3)', 'ODI-3', '/h', (_n, u) => u.replace(/^evt\/hr · /, '').replace(' total', ' dips')],
    ['Night', 'clock', 'Time below 88 %', 'CT<88', 'min', (_n, u) => u.replace(/^\((\d+)s\)$/, '$1 s')],
    ['Night', 'list', 'Hypoxic burden rate', 'Burden Rate', '%-min/hr', () => 'below 94 %'],
    ['Night', 'heart', 'Lowest steady pulse', 'HR Floor', 'bpm', () => '5th percentile'],
    ['Night', 'bell', 'Movement', 'Motion %', '%', null],
    ['Oxy', 'clock', 'T95', 'T95', '%', () => 'time below 95 %'],
    ['Oxy', 'bars', 'Delta index', 'Δ-Index', '', () => (adult() ? 'limit in the app: 1.0' : '')],
    ['Oxy', 'wave', 'SpO₂ CoV', 'SpO₂ CoV', '%', () => 'SD / mean × 100'],
    ['Oxy', 'list', 'AUC-90 rate', 'AUC-90 Rate', '%-min/hr', () => 'below 90 %'],
    ['Oxy', 'arrow', 'Nadir depth', 'Nadir Depth', '%', (n) => 'mean drop below the usual level' + (fin(n.desat?.nadir?.count) ? `, ${n.desat.nadir.count} dips` : '')],
    [
      'Oxy',
      'clock',
      'Nadir recovery',
      'Nadir Recov',
      's',
      (n) => 'to baseline' + (fin(n.desat?.nadir?.recoveredCount) ? ` · ${n.desat.nadir.recoveredCount} of ${n.desat.nadir.count} dips recovered` : '')
    ],
    ['Oxy', 'list', 'Total burden', 'Total Burden', '%-min', () => 'below 94 %'],
    ['Oxy', 'bars', 'SBII', 'SBII', '%²·min/hr', (n, u) => group(n.sbii?.sbiiQ) || u],
    ['Oxy', 'bars', 'pRED-3p', 'pRED-3p', '%', (n, u) => group(n.pred3p?.pred3pQ) || u],
    ['Oxy', 'bars', 'DesSev', 'DesSev', '%-min/hr', () => 'Kulkas'],
    ['Oxy', 'bars', 'WtDSI', 'WtDSI', '', null],
    ['Oxy', 'wave', 'Cond Mean', 'Cond Mean', '%', () => 'only the time below 94 %'],
    ['Oxy', 'clock', 'Cond %', 'Cond %', '%', () => 'time below 94 %'],
    ['Oxy', 'bars', 'Dip-3/hr', 'Dip-3/hr', '/h', () => 'each dip of 3 %, with no shortest length'],
    ['Oxy', 'wave', 'SpO₂ IQR', 'SpO₂ IQR', '%', () => 'p75 − p25'],
    ['Pulse', 'heart', 'HR range', 'HR Range', 'bpm', () => 'lowest and highest'],
    ['Pulse', 'heart', 'Mean HR rest', 'Mean HR Rest', 'bpm', () => 'outside periodic breathing'],
    ['Pulse', 'arrow', 'Pulse, end minus start', 'Pulse, end minus start', 'bpm', () => 'last 60 min minus first 60 min'],
    ['Pulse', 'pulse', 'Decel Cap', 'Decel Cap', 'bpm', () => 'drop'],
    ['Pulse', 'bars', 'ApEn', 'ApEn', '', null],
    ['Pulse', 'pulse', 'HR-Var SD', 'HR-Var SD', 'bpm', () => 'from 1 Hz pulse, not HRV from beats'],
    ['Pulse', 'bars', 'pNN3-equiv', 'pNN3-equiv', '%', () => 'steps of 3 bpm or more'],
    ['Pulse', 'pulse', 'RMSSD proxy', 'RMSSD proxy', 'bpm', () => 'from 1 Hz pulse, not HRV from beats'],
    ['Pulse', 'wave', 'RSA proxy', 'RSA proxy', '', (_n, u) => u.replace('SD/30s', 'SD / 30 s')],
    ['Pulse', 'arrow', 'HR slope', 'HR Slope', 'bpm/h', () => 'over the night'],
    ['Pulse', 'bars', 'HR IQR', 'HR IQR', 'bpm', () => 'spread'],
    ['Pulse', 'bell', 'Bradycardia', 'Bradycardia', '', () => 'events below 40 bpm'],
    ['Pulse', 'bell', 'Tachycardia', 'Tachycardia', '', () => 'events above 100 bpm'],
    ['Pulse', 'bars', 'Coupling', 'Coupling', '%', () => 'dips with a pulse rise'],
    ['Pulse', 'wave', 'CRC index', 'CRC Index', '', () => 'oxygen and pulse together'],
    ['Sleep', 'moon', 'Sleep Eff', 'Sleep Eff', '%', () => 'time with no movement'],
    ['Sleep', 'clock', 'WASO', 'WASO', 'min', () => 'minutes with movement after the first sleep'],
    ['Sleep', 'clock', 'WASO %', 'WASO %', '%', () => 'share of 5-minute windows with more than 5 % movement', FROM30],
    ['Sleep', 'bars', 'WASO windows', 'WASO Win', '', () => '5-minute windows with more than 5 % movement', FROM30],
    ['Sleep', 'clock', 'SOL', 'SOL', 'min', () => 'time to sleep onset'],
    ['Sleep', 'wave', 'Ultradian cycles', 'Ultradian Cycles', '', () => 'cycles of about 90 minutes'],
    ['Sleep', 'heart', 'HR valleys', 'HR Valleys', '', () => 'low points of the pulse'],
    ['Sleep', 'bed', 'Position shifts', 'Pos Shifts', '', () => 'position changes'],
    ['Sleep', 'bell', 'Restless windows', 'Restless Windows', '', (_n, u) => u.replace(/^of (\d+) read \(30min\)$/, 'of $1 windows of 30 minutes')],
    ['Sleep', 'bell', 'Arousal index', 'Arousal Index', '%', null],
    ['Sleep', 'bars', 'NSI', 'NSI', '/100', () => 'stress load'],
    ['Sleep', 'bars', 'Frag index', 'Frag Index', '/h', () => 'breaks of the sleep']
  ];
  /* The note of the head card of today names the band of ODI-4 in words. It stands on the ODI-4 card now. */
  function tierText(said) {
    const hero = $('sec-readiness'),
      t = hero && hero.querySelector('.readiness-tier'),
      left = hero && [...hero.children].filter((x) => x.matches('.readiness-date-badge')).slice(1);
    return (
      (t ? ' · ' + t.textContent : '') +
      (left
        ? left
            .filter((x) => !said.includes(x.textContent.trim()))
            .map((x) => ' · ' + x.textContent)
            .join('')
        : '')
    );
  }
  const TILE = { good: 'ok', warn: 'warn', bad: 'bad' };
  function cards() {
    const out = { Night: '', Oxy: '', Pulse: '', Sleep: '' },
      tiles = [...doc.querySelectorAll('.ox-sec .metric')].filter((m) => !m.closest('#oxNightSum'));
    const label = (m) =>
      m.querySelector('.m-label')
        ? m
            .querySelector('.m-label')
            .textContent.trim()
            .replace(/\s*\(\d+ of \d+ rows.*$/, '')
        : '';
    const kill = (m) => {
      const grid = m.parentElement,
        sec = m.closest('.ox-sec');
      m.remove();
      if (grid && grid.matches('.grid') && !grid.children.length) grid.remove();
      if (sec && ![...sec.children].some((x) => !x.matches('.sec-label'))) sec.remove();
    };
    for (const [page, icon, name, old, unit, below, tip] of CARDS) {
      const m = tiles.find((x) => x.isConnected && label(x) === old);
      if (!m) continue;
      const u = (m.querySelector('.m-unit') ? m.querySelector('.m-unit').textContent : '').trim(),
        text = m.querySelector('.m-val').textContent.trim(),
        got = /^([+−-]?[\d.,]+(?:\s*[–-]\s*[\d.,]+)?)/.exec(text),
        absent = !got,
        v = absent ? text : got[1],
        sub = absent || !below ? u : below(N.n, u),
        cls = ['good', 'warn', 'bad'].find((c) => m.classList.contains(c)),
        ev = m.querySelector('.m-label .ev'),
        note = m.querySelector('.m-label').textContent.trim().slice(old.length).trim();
      out[page] +=
        `<div class="ov-tile ox-${cls && cls !== 'good' ? TILE[cls] : 'ok'}" data-old="${esc(old)}"${tip ? ` title="${esc(tip)}"` : ''}><div class="ov-ti">${P.icon(icon)}</div><div class="ov-tb">` +
        `<div class="ov-tl">${name}${ev ? ev.outerHTML : badge(old)}</div><div class="ov-tv">${esc(minus(v))}${absent || !unit ? '' : `<small>${unit}</small>`}</div>` +
        `<div class="ov-ts">${esc([sub, sub.includes(note) ? '' : note].filter(Boolean).join(' · '))}</div></div></div>`;
      kill(m);
    }
    for (const p of Object.keys(out)) put('ox' + p + 'Tiles', out[p]);
    /* These tiles repeat a card or a chart of their page, so they leave when that card or chart stands. */
    const n = N.n,
      gone = ['Date', 'Duration', 'Start'];
    if (fin(n.desat?.nadir?.count) && doc.querySelector('[data-old="Nadir Depth"]')) gone.push('Nadir Count');
    if (group(n.sbii?.sbiiQ) && doc.querySelector('[data-old="SBII"]')) gone.push('SBII Quintile');
    if (group(n.pred3p?.pred3pQ) && doc.querySelector('[data-old="pRED-3p"]')) gone.push('pRED Quintile');
    if (bins()) gone.push('Nadir >91%', 'Nadir 90-91%', 'Nadir 88-89%', 'Nadir <88%');
    for (const m of tiles) if (m.isConnected && gone.includes(label(m)) && !(N.t0 == null && ['Date', 'Start'].includes(label(m)))) kill(m);
  }

  // ── the parts that each chart uses ──────────────────────────────────────
  /** The left room of a chart, from its longest axis label. One rule counts it for each chart of the app. */
  const room = (labels) => window.axisRoom(labels, 40);
  /** Bars with a zero line. An item is `{ k, v, c }`; `v` null draws an empty frame. `top` writes each value above its bar. */
  function bars(id, list, name, opt) {
    const { w = 430, h = 190, fmt = String, every = 1, top = false, col = '' } = opt || {},
      peak = Math.max(...list.map((x) => (fin(x.v) ? x.v : 0)), 0) || 1,
      left = room([fmt(peak)]),
      bw = (w - left - 10) / list.length,
      sky = top ? 32 : 20;
    let s = `<path d="M${left} ${h - 24}H${w}"/><text x="${left - 4}" y="${sky + 4}" text-anchor="end">${fmt(peak)}</text><text x="${left - 4}" y="${h - 24}" text-anchor="end">0</text>`;
    list.forEach((x, i) => {
      const at = left + 4 + i * bw,
        mid = (at + bw / 2).toFixed(1),
        y = fin(x.v) ? (x.v / peak) * (h - 24 - sky) : 0;
      if (!fin(x.v)) s += `<rect class="gone" x="${at.toFixed(1)}" y="20" width="${Math.max(1, bw - 3).toFixed(1)}" height="${h - 44}"><title>${esc(x.k)}: no value</title></rect>`;
      else if (x.v > 0) {
        s += `<rect class="${x.c || col}" x="${at.toFixed(1)}" y="${(h - 24 - y).toFixed(1)}" width="${Math.max(1.5, bw - 3).toFixed(1)}" height="${Math.max(0.8, y).toFixed(1)}"><title>${esc(x.k)}: ${esc(fmt(x.v))}</title></rect>`;
        if (top) s += `<text class="val" x="${mid}" y="${(h - 28 - y).toFixed(1)}" text-anchor="middle">${num(x.v)}</text>`;
      } else if (top) s += `<text class="val" x="${mid}" y="${h - 28}" text-anchor="middle">0</text>`;
      if (i % every === 0) s += `<text x="${mid}" y="${h - 8}" text-anchor="middle">${esc(x.k)}</text>`;
    });
    put(id, svg(w, h, s, name));
  }
  /** Hour labels along a chart of the whole recording. */
  function hours(X, y, w, total = N.total) {
    const most = w < 500 ? 4 : 8,
      step = [600, 1800, 3600, 7200, 14400, 28800].find((x) => total / x <= most) || 43200,
      off = N.t0 == null ? 0 : (N.t0 / 1000) % 86400;
    let h = '';
    for (let k = Math.ceil(off / step); k * step - off < total; k++) {
      const x = X(k * step - off);
      if (x > 60 && x < w - 30) h += `<text x="${x.toFixed(1)}" y="${y}" text-anchor="middle">${clock(N.t0, k * step - off)}</text>`;
    }
    return h;
  }
  /** Values with one place each, joined by a line. A null breaks the line. `pts` is [x label, value, tip]. */
  function dots(id, pts, name, opt) {
    const { w = 430, h = 190, every = 1, text = false, dg = 1, col = '' } = opt || {},
      ok = pts.map((p) => p[1]).filter(fin);
    if (!ok.length) return put(id, none('No value on this night.'));
    const e0 = Math.min(...ok),
      e1 = Math.max(...ok),
      pad = Math.max((e1 - e0) * 0.2, Math.abs(e1) * 0.01, 0.05),
      lo = e0 - pad,
      hi = e1 + pad,
      left = room([e0, e1].map((v) => +v.toFixed(dg + 1))),
      half = Math.max(34, room(pts.filter((_p, i) => i % every === 0).map((p) => p[0])) / 2), // half of the longest label below a point
      X = (i) => left + 22 + (i * (w - left - 22 - half)) / Math.max(1, pts.length - 1),
      Y = (v) => 18 + ((hi - v) / (hi - lo)) * (h - 48);
    let s = `<path d="M${left} ${h - 24}H${w}"/>`,
      d = '',
      pen = false;
    for (const v of e0 === e1 ? [e0] : [e0, e1])
      s += `<path d="M${left} ${Y(v).toFixed(1)}H${w}" opacity=".5"/><text x="${left - 4}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${minus(+v.toFixed(dg + 1))}</text>`;
    pts.forEach(([k, v, tip], i) => {
      const x = X(i).toFixed(1);
      if (i % every === 0) s += `<text x="${x}" y="${h - 8}" text-anchor="middle">${esc(k)}</text>`;
      if (!fin(v)) return void (pen = false);
      d += (pen ? 'L' : 'M') + x + ' ' + Y(v).toFixed(1);
      pen = true;
      s += `<circle class="${col}" r="3" cx="${x}" cy="${Y(v).toFixed(1)}"><title>${esc((tip || k) + ': ' + v)}</title></circle>`;
      if (text) s += `<text class="val" x="${x}" y="${(Y(v) - 8).toFixed(1)}" text-anchor="middle">${minus(v)}</text>`;
    });
    put(id, svg(w, h, s + `<path class="ln ${col}" d="${d}"/>`, name));
  }

  // ── what the charts read ────────────────────────────────────────────────
  function runs(a) {
    const o = [];
    for (let i = 0; i < a.length; i++)
      if (a[i] == null) {
        const l = o[o.length - 1];
        if (l && l.b === i) l.b++;
        else o.push({ a: i, b: i + 1, reason: 'no-reading' });
      }
    return o;
  }
  function read(n) {
    const sp = Array.isArray(n.spo2Series) && n.spo2Series.length >= 60 ? n.spo2Series : null,
      hr = Array.isArray(n.hrSeries) && n.hrSeries.length >= 60 && n.hrSeries.some(fin) ? n.hrSeries : null,
      t0 = n.t0Ms ?? null,
      total = sp ? sp.length : hr ? hr.length : 0,
      from = n.settle && fin(n.settle.computeStartMs) && t0 != null ? (n.settle.computeStartMs - t0) / 1000 : 0;
    const sec = (ms) => (ms - t0) / 1000;
    const ev = t0 == null ? [] : ((n.desat && n.desat.events) || []).filter((e) => fin(e.startTMs) && fin(e.endTMs)).map((e) => ({ a: sec(e.startTMs), b: sec(e.endTMs), e }));
    const seg = (n.sleepWake && n.sleepWake.segments) || [],
      sw = seg.map((s, i) => ({ a: s.tMin * 60, b: i + 1 < seg.length ? seg[i + 1].tMin * 60 : total, s: s.stage }));
    const half = ((n.motion && n.motion.windows) || []).map((m, i) => ({ a: from + i * 1800, b: Math.min(total, from + (i + 1) * 1800), y: m.motionPct, k: m.start }));
    const five = t0 == null ? [] : (n.tchEpochs || []).filter((e) => fin(e.tMs)).map((e) => ({ a: sec(e.tMs), b: Math.min(total, sec(e.tMs) + 300), y: e.hr }));
    /* A column with no value at all was not measured. A count of 0 over it says nothing, so each chart and card reads this. */
    const none = (a) => Array.isArray(a) && a.length > 0 && !a.some(fin);
    return { n, noOx: none(n.spo2Series) || (n.stats || {}).nSpo2 === 0, noHr: none(n.hrSeries), sp, hr, t0, total, from, ev, sw, half, five, holeS: sp ? runs(sp) : [], holeH: hr ? runs(hr) : [] };
  }
  const bins = () => {
    const b = N.n.spo2Adv && N.n.spo2Adv.nadirBins;
    return b && [b.above91, b.b90_91, b.b88_89, b.b85_87, b.below85].every(fin) ? b : null;
  };
  const NO_OX = 'No result: the file has no oxygen value.';
  const at = (l, s) => l.find((x) => s >= x.a && s < x.b);

  // ── the time line ───────────────────────────────────────────────────────
  const WORDS = { 'no-reading': 'the ring gave no reading', 'not-scored': 'not scored', 'no-window': 'no window here' };
  const LANES = [
    { id: 'sp', name: 'Oxygen', unit: '%', ev: 'Mean SpO₂', to: 'ox-oxygen', col: 'teal', h: 96 },
    { id: 'dip', name: 'Oxygen dips of 4 %', unit: '', ev: 'ODI-4', note: 'the word is for the count per hour, not for the time of one dip', to: 'ox-oxygen', h: 32 },
    { id: 'hr', name: 'Pulse', unit: 'bpm', ev: 'Mean HR', to: 'ox-pulse', col: 'blue', h: 70 },
    { id: 'mv', name: 'Movement', unit: '%', ev: 'Motion %', note: 'one value for each 30 minutes', to: 'ox-sleep', h: 44 },
    { id: 'sw', name: 'Awake', unit: '', ev: 'Asleep / Awake', note: 'from movement and pulse; quiet rest reads as sleep', to: 'ox-sleep', h: 26 }
  ];
  const rest = (list) => {
    const out = [];
    let end = 0;
    for (const x of list) {
      if (x.a > end) out.push({ a: end, b: x.a, reason: 'no-window' });
      if (!fin(x.y)) out.push({ a: x.a, b: x.b, reason: 'no-reading' });
      end = x.b;
    }
    if (end < N.total) out.push({ a: end, b: N.total, reason: 'no-window' });
    return out;
  };
  function lane(def) {
    const v = (a) => (s) => (a && fin(a[Math.floor(s)]) ? String(a[Math.floor(s)]) : null);
    if (def.id === 'sp') {
      const lo = N.sp.reduce((m, x) => (fin(x) && x < m ? x : m), 100);
      return { kind: 'line', series: N.sp, scale: { lo: Math.min(80, lo - 1), hi: 100 }, absent: N.holeS, value: v(N.sp) };
    }
    if (def.id === 'hr') return { kind: 'line', series: N.hr || [], absent: N.hr ? N.holeH : [{ a: 0, b: N.total, reason: 'no-reading' }], value: v(N.hr) };
    if (def.id === 'dip') return { kind: 'tick', events: N.ev.map((e) => ({ sec: e.a })), absent: N.holeS, none: 'none', value: (s) => (at(N.holeS, s) ? null : at(N.ev, s) ? 'in a dip' : 'none') };
    if (def.id === 'mv')
      return {
        kind: 'step',
        blocks: N.half.filter((x) => fin(x.y)),
        absent: rest(N.half),
        value: (s) => {
          const x = at(N.half, s);
          return x && fin(x.y) ? String(x.y) : null;
        }
      };
    return {
      kind: 'tick',
      events: N.sw.filter((x) => x.s === 'Wake').map((x) => ({ sec: x.a })),
      absent: N.sw.length ? N.sw.filter((x) => !x.s).map((x) => ({ a: x.a, b: x.b, reason: 'not-scored' })) : [{ a: 0, b: N.total, reason: 'not-scored' }],
      none: 'asleep',
      value: (s) => {
        const x = at(N.sw, s);
        return !x || !x.s ? null : x.s === 'Wake' ? 'awake' : 'asleep';
      }
    };
  }
  /** Ten minutes of oxygen around the blue line, and the dip that is nearest to it. */
  function near(sec) {
    if (!N || !N.sp || !$('oxNear')) return;
    const W = wide(),
      H = 210,
      a = Math.floor(Math.max(0, Math.min(N.total - 600, sec - 300))),
      v = N.sp.slice(a, a + 601),
      ok = v.filter(fin);
    if (!ok.length) put('oxNear', none('No oxygen value in these ten minutes.'));
    else {
      const lo = Math.min(...ok) - 1,
        hi = Math.min(101, Math.max(...ok) + 1),
        left = room([+(hi - 1).toFixed(1), +(lo + 1).toFixed(1)]),
        X = (t) => left + 4 + ((t - a) / 600) * (W - left - 20),
        Y = (y) => 12 + ((hi - y) / (hi - lo)) * (H - 44);
      let d = '',
        pen = false,
        h = P.hatchDef('oxNearH');
      v.forEach((y, i) => {
        if (!fin(y)) return void (pen = false);
        d += (pen ? 'L' : 'M') + X(a + i).toFixed(1) + ' ' + Y(y).toFixed(1);
        pen = true;
      });
      for (const g of N.holeS) if (g.b > a && g.a < a + 600) h += P.hatchRect('oxNearH', X(Math.max(a, g.a)), X(Math.min(a + 600, g.b)), 12, H - 32, WORDS['no-reading']);
      for (const e of N.ev)
        if (e.b > a && e.a < a + 600)
          h += `<rect class="dip" x="${X(Math.max(a, e.a)).toFixed(1)}" y="12" width="${(X(Math.min(a + 600, e.b)) - X(Math.max(a, e.a))).toFixed(1)}" height="${H - 44}"/>`;
      const off = N.t0 == null ? 0 : (N.t0 / 1000) % 120;
      for (let m = Math.ceil((a + off) / 120) * 120 - off; m <= a + 600; m += 120)
        if (X(m) > 60 && X(m) < W - 30) h += `<text x="${X(m).toFixed(1)}" y="${H - 10}" text-anchor="middle">${clock(N.t0, m)}</text>`;
      for (const y of [hi - 1, lo + 1]) h += `<text x="${left - 4}" y="${(Y(y) + 4).toFixed(1)}" text-anchor="end">${+y.toFixed(1)}</text>`;
      put('oxNear', svg(W, H, h + `<path class="ln" d="${d}"/><path class="now" d="M${X(sec).toFixed(1)} 6V${H - 30}"/>`, 'Oxygen, ten minutes around the blue line'));
    }
    if (N.noOx) return put('oxDip', none(NO_OX));
    if (!N.ev.length) return put('oxDip', none(N.n.desat?.events?.length ? 'The file has no start time, so no dip has a place here.' : 'No dip of 4 % on this night.'));
    let k = 0;
    N.ev.forEach((x, i) => {
      if (Math.abs(x.a - sec) < Math.abs(N.ev[k].a - sec)) k = i;
    });
    const e = N.ev[k].e,
      say = (x, u) => (fin(x) ? x + u : '—');
    put(
      'oxDip',
      row('Start', 'Date', long(N.ev[k].a)) +
        row('Length', 'Date', say(e.duration, ' s') + (e.missingSec > 0 ? `, ${e.missingSec} s absent` : '')) +
        row('Lowest oxygen', 'Min SpO₂', say(e.nadir, ' %')) +
        row('Depth', 'Nadir Depth', say(e.depth, ' %')) +
        row('Dip', 'Date', `${k + 1} of ${N.ev.length}`)
    );
    for (const s of doc.querySelectorAll('#oxDip .ox-line')) {
      const word = ['Start', 'Length', 'Dip'].find((x) => s.textContent.startsWith(x + ' '));
      if (word) paint(s.querySelector('span'), word + ' ' + window.MetricRegistry.badge('heuristic'));
    }
  }
  const long = (sec) => (N.t0 == null ? clock(null, sec) : new Date(N.t0 + sec * 1000).toISOString().slice(11, 19));
  function nightPage() {
    if (!N.sp) {
      put('oxNightTime', none('The time line needs the value of each second. An export does not hold them for this night.'));
      put('oxNightCards', grid());
    } else {
      put('oxNightTime', '<div id="oxTl"></div>');
      put(
        'oxNightCards',
        `<div class="ox-g21">${card('oxNear', 'Oxygen, ten minutes around the blue line', 'Mean SpO₂', 'Amber: a counted dip of 4 %.')}${card('oxDip', 'Selected dip', '', 'The start is the first value 4 % below the usual level before the dip.')}</div>` +
          grid()
      );
      if (!TL)
        TL = create({
          el: 'oxTl',
          id: 'oxt',
          lanes: LANES,
          lane,
          words: WORDS,
          absentText: 'no reading',
          how: 'Left: the value at the blue line. Drag to move the line.',
          spans: [
            [null, 'Night'],
            [3600, '1 h'],
            [600, '10 min']
          ],
          events: () => N.ev.map((e) => e.a),
          onTime: near
        });
      const low = N.ev.reduce((m, x) => (!m || (fin(x.e.nadir) && x.e.nadir < m.e.nadir) ? x : m), null);
      TL.open({ key: nameOf(N.n), total: N.total, t0Ms: N.t0, sec: low ? low.a : N.total / 2 });
      near(TL.time());
    }
    trend();
  }
  /** ODI-4 of the last nights, one place for each day. A day with no recording keeps its place. */
  function trend() {
    const by = new Map();
    for (const x of LIST) if (x.date && /^\d{4}-\d\d-\d\d$/.test(x.date) && !by.has(x.date)) by.set(x.date, x);
    if (by.has(N.n.date)) by.set(N.n.date, N.n); // two recordings of one date: the selected one gives the value of its day
    const days = [...by.keys()].sort(),
      end = days.indexOf(N.n.date);
    if (days.length < 2 || end < 1) return;
    const day = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)), // `by` holds YYYY-MM-DD only
      stop = day(N.n.date),
      start = Math.max(day(days[0]), stop - 13 * 864e5),
      list = [];
    for (let t = start; t <= stop; t += 864e5) {
      const d = new Date(t).toISOString().slice(0, 10),
        x = by.get(d);
      list.push({ k: d.slice(5), v: x && x.odi4 && fin(x.odi4.rate) ? x.odi4.rate : null });
    }
    if (list.filter((x) => fin(x.v)).length < 2) return;
    const s = section('night');
    s.classList.add('ox-chart');
    s.parentElement.classList.add('ox-three');
    paint(s, `<div class="card-h">Dips of 4 % per hour, last ${list.length} days ${badge('ODI-4')}</div><div id="oxTrend"></div><p class="tl-foot">Dashed: a day with no recording or no result.</p>`);
    bars('oxTrend', list, 'Dips of 4 % per hour on the last days', { every: Math.ceil(list.length / 5) });
  }

  /* ── nights as rows ── */
  const WHY = { 'no-measured-spo2': 'the file has no oxygen value', 'under-60-measured-seconds': 'under 60 seconds have an oxygen value' };
  /** Why a night has no ODI-4. */
  const noOdi = (n) => 'No result: ' + (WHY[(n.absentReasons || {}).odi4] || 'the night has no ODI-4 value') + '.';
  const DAY = 864e5;
  /** The part of the night that the numbers use, in seconds from its start. */
  const scored = (x) => {
    const s = x.n.settle;
    return { from: Math.ceil(x.from), to: s && s.applied && fin(s.computeEndMs) ? Math.min(x.total, Math.floor((s.computeEndMs - x.t0) / 1000) + 1) : x.total };
  };
  /** The start of a day written YYYY-MM-DD, or null when the text is no day of the calendar. */
  function dayMs(text) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text || '');
    if (!m) return null;
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    return new Date(t).toISOString().slice(0, 10) === text ? t : null;
  }
  /** One row of the hour table: its cells by hour of the clock, or the reason that it has none. */
  function hourRow(n) {
    const x = read(n),
      name = new Date(dayMs(n.date)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', ''),
      row = { name, now: n === N.n, total: n.odi4 && fin(n.odi4.rate) ? n.odi4.rate.toFixed(1) : null, reason: '', by: new Map() };
    if (x.noOx || row.total == null) row.reason = x.noOx ? NO_OX : noOdi(n);
    else if (!x.sp) row.reason = 'An export does not hold the value of each second.';
    else if (x.t0 == null) row.reason = 'The file has no start time.';
    else {
      const all = AR.hours({ t0: x.t0, series: x.sp, ...scored(x), at: x.ev.map((e) => ((fin(e.e.tMs) ? e.e.tMs : e.e.startTMs) - x.t0) / 1000) });
      if (all.size > 24) row.reason = 'The recording has more than 24 hours of the clock.';
      else for (const [k, c] of all) row.by.set(k % 24, c);
    }
    return row;
  }
  /** The order of two nights of one day. A night with no start time comes last. */
  const byStart = (a, b) => (a.t0Ms == null || b.t0Ms == null ? (a.t0Ms == null) - (b.t0Ms == null) : a.t0Ms - b.t0Ms);
  /** The dips of each hour, 14 days with the selected night. A day with no recording keeps its place. */
  function grid() {
    const dated = LIST.filter((x) => dayMs(x.date) != null);
    if (LIST.length < 2) return '';
    const shell = (html, foot) =>
      `<div class="ox-g1">${card('oxHours', 'Oxygen dips of 4 % in each hour', 'ODI-4', foot).replace('<div id="oxHours"></div>', `<div id="oxHours">${html}</div>`)}</div>`;
    if (!dated.includes(N.n)) return shell(none('The selected file has no date, so its night has no place in the table.'), '');
    const at = (x) => dayMs(x.date),
      days = dated.map(at),
      last = Math.min(Math.max(...days), Math.max(at(N.n), Math.min(...days) + 13 * DAY)),
      rows = [];
    for (let t = last - 13 * DAY; t <= last; t += DAY) {
      const own = dated.filter((x) => at(x) === t).sort(byStart);
      if (own.length) for (const n of own) rows.push(hourRow(n));
      else if (rows.length) rows.push({ name: hourRow({ date: new Date(t).toISOString().slice(0, 10) }).name, total: null, reason: 'Not recorded.', by: new Map() });
    }
    if (rows.filter((r) => r.reason !== 'Not recorded.').length < 2) return shell(none('No other night in these 14 days, so there is nothing to compare.'), '');
    const used = new Set();
    for (const r of rows) for (const h of r.by.keys()) used.add(h);
    if (!used.size) return shell(none('No night in these 14 days has the value of each second. An export does not hold them.'), '');
    const cols = AR.columns(used);
    return shell(
      '<p class="da-say">Each row is one night. Each cell is the count of dips in one hour of the clock.</p>' +
        AR.grid({ cols, rows: rows.map((r) => ({ ...r, cells: cols.map((h) => r.by.get(h) || null) })), steps: [3, 6, 9, 12], digits: 0, unit: 'dips', one: 'dip', total: 'ODI-4' }),
      'A gray pattern marks an hour with less signal, as in the first and the last hour of a night. A dash is not a zero. The last column is the ODI-4 of the night, in dips per hour. It ends a dip and counts the time by its own rule, so the cells and the minutes do not always give the same value. All nights have the same color scale. The colors only show more or less, and they give no grade.'
    );
  }

  // ── Oxygen ──────────────────────────────────────────────────────────────
  /** The signals around the lowest oxygen of each dip. */
  function aroundDips() {
    const ev = N.ev.filter((x) => fin(x.e.tMs)).sort((a, b) => a.e.tMs - b.e.tMs),
      why = N.noOx
        ? NO_OX
        : !N.sp
          ? 'This chart needs the value of each second. An export does not hold them for this night.'
          : N.t0 == null
            ? 'The file has no start time, so no dip has a place here.'
            : !(N.n.odi4 && fin(N.n.odi4.rate))
              ? noOdi(N.n)
              : !N.ev.length
                ? 'No dip of 4 % on this night.'
                : !ev.length
                  ? 'The result does not hold the time of the lowest oxygen.'
                  : '';
    const html = why
      ? none(why)
      : AR.drawAround(
          AR.around({
            at: ev.map((x) => Math.round((x.e.tMs - N.t0) / 1000)),
            ends: ev.map((x) => x.b),
            ox: N.sp,
            hr: N.hr,
            ...scored(N),
            seams: (N.n.clockSeams || []).map((s) => (s.atMs - N.t0) / 1000)
          }),
          { measured: badge('Mean SpO₂'), weak: window.MetricRegistry ? window.MetricRegistry.badge('experimental') : '' }
        );
    return `<div class="ox-g1">${card('oxAround', 'Around each oxygen dip', '', why ? '' : '“Post-Dip HR Response” in the CSV file uses another rule: it compares the pulse 60 s after the lowest oxygen with the pulse at that second. The number here is the highest point of the average, so the two can differ.').replace('<div id="oxAround"></div>', `<div id="oxAround">${html}</div>`)}</div>`;
  }
  let allDips = false;
  function oxygenPage() {
    const n = N.n,
      ev = N.ev.filter((x) => fin(x.e.nadir)),
      len = N.ev.map((x) => x.e.duration).filter(fin),
      B = N.noOx ? null : bins(),
      lim = Object.entries(n.tIdx || {})
        .map(([k, v]) => [+k, v && v.secs])
        .filter((x) => fin(x[0]) && x[0] >= 80 && x[0] <= 95 && fin(x[1]))
        .sort((a, b) => b[0] - a[0]);
    const cut = (c) => (adult() ? c : ''),
      gated = n.stats && fin(n.stats.minSpo2Raw) ? ' This chart includes the values that the lowest oxygen leaves out.' : '';
    let h = '';
    if (ev.length) h += card('oxDep', 'Lowest oxygen of each dip', 'Min SpO₂', 'One dot for each dip of 4 %, at its start time.');
    if (len.length) h += card('oxLen', 'Length of each dip', '', 'Number of dips for each length in seconds.');
    if (B) {
      const sum = B.above91 + B.b90_91 + B.b88_89 + B.b85_87 + B.below85;
      h += card(
        'oxBin',
        'Dips by lowest oxygen',
        'Nadir <88%',
        `${sum} dips. This chart ends a dip by another rule than ODI-4, so its count can differ.${gated}${adult() ? ' Amber: 88–89 %. Red: below 88 %.' : ''}`
      );
    }
    const g = h ? `<div class="ox-g3">${h}</div>` : '';
    const l = N.noOx
      ? `<div class="ox-g1">${card('oxLim', 'Time below each level', 'CT<90', '')}</div>`
      : lim.length
        ? `<div class="ox-g1">${card('oxLim', 'Time below each level', 'CT<90', 'Minutes above each bar. Each bar includes the bars to its right.' + gated + (adult() ? ' Amber: below 90 % and 89 %. Red: below 88 % and less.' : ''))}</div>`
        : '';
    const t = N.ev.length
      ? `<div class="card ox-dips"><div class="card-h">Each dip of 4 %</div><div class="ox-scroll"><table><thead><tr><th>Start</th><th>Length</th><th>Lowest</th><th>Depth</th><th>Recovery</th></tr></thead><tbody id="oxDips"></tbody></table></div><p class="tl-foot"><span id="oxDipsN"></span> <button type="button" class="dx-btn" id="oxDipsAll">Show all</button></p></div>`
      : '';
    const src = doc.querySelector('[data-old="SBII"], [data-old="pRED-3p"]')
      ? '<p class="tl-foot">SBII and pRED-3p, with their five groups: Hui 2024, Respirology, 4,485 people of the SHHS study.</p>'
      : '';
    put('oxOxyCards', src + g + l + aroundDips() + t);
    const heur = window.MetricRegistry ? window.MetricRegistry.badge('heuristic') : '';
    if (ev.length) {
      const lo = Math.min(...ev.map((x) => x.e.nadir)) - 1,
        hi = Math.max(...ev.map((x) => x.e.nadir)) + 1,
        /* A saved review has no series, so its axis takes the span from the first to the last row. */
        span = N.total || Math.max(...ev.map((x) => x.b), n.tEndMs == null ? 0 : (n.tEndMs - N.t0) / 1000),
        left = room([hi - 1, lo + 1]),
        X = (s) => left + 4 + (s / span) * (420 - left - 4),
        Y = (v) => 14 + ((hi - v) / (hi - lo)) * 148;
      let s = `<path d="M${left} 166H430"/><text x="${left - 4}" y="${(Y(hi - 1) + 4).toFixed(1)}" text-anchor="end">${hi - 1}</text><text x="${left - 4}" y="${(Y(lo + 1) + 4).toFixed(1)}" text-anchor="end">${lo + 1}</text>`;
      for (const x of ev) s += `<circle r="4" cx="${X(x.a).toFixed(1)}" cy="${Y(x.e.nadir).toFixed(1)}"/>`;
      put('oxDep', svg(430, 190, s + hours(X, 182, 430, span), 'Lowest oxygen of each dip in %'));
    }
    if (len.length) {
      add($('oxLen').previousElementSibling, heur);
      const top = Math.max(...len),
        step = [5, 10, 20, 60, 120, 300].find((s) => top / s <= 14) || 600,
        list = [];
      for (let k = Math.floor(Math.min(...len) / step) * step; k <= top; k += step) list.push({ k: `${k}–${k + step - 1}`, v: len.filter((x) => x >= k && x < k + step).length });
      bars('oxLen', list, 'Number of dips for each length in seconds', { every: Math.ceil(list.length / 6), top: true });
    }
    if (B)
      bars(
        'oxBin',
        [
          { k: '> 91', v: B.above91 },
          { k: '90–91', v: B.b90_91 },
          { k: '88–89', v: B.b88_89, c: cut('lo') },
          { k: '85–87', v: B.b85_87, c: cut('vlo') },
          { k: '< 85', v: B.below85, c: cut('vlo') }
        ],
        'Number of dips by the lowest oxygen in %',
        { top: true }
      );
    if (N.noOx) put('oxLim', none(NO_OX));
    else if (lim.length)
      bars(
        'oxLim',
        lim.map(([k, s]) => ({ k: '< ' + k, v: s / 60, c: cut(k <= 88 ? 'vlo' : k <= 90 ? 'lo' : '') })),
        'Minutes below each level of oxygen',
        { w: wide(), h: 210, fmt: (v) => (v < 10 ? v.toFixed(1) : Math.round(v)) + ' min', every: phone() ? 2 : 1, top: true }
      );
    dips();
    const b = $('oxDipsAll');
    if (b)
      b.addEventListener('click', () => {
        allDips = !allDips;
        dips();
      });
  }
  function dips() {
    const el = $('oxDips');
    if (!el) return;
    const show = allDips || N.ev.length <= 10 ? N.ev : N.ev.slice(0, 8),
      say = (x, u) => (fin(x) ? x + u : '—');
    if (!el.closest('table').querySelector('.ev')) {
      const grade = ['heuristic', 'heuristic', 'measured', 'measured', 'experimental'];
      el.closest('table')
        .querySelectorAll('th')
        .forEach((th, i) => {
          add(th, ' ' + window.MetricRegistry.badge(grade[i]));
        });
    }
    paint(
      el,
      show
        .map(
          ({ a, e }) =>
            `<tr><td>${long(a)}</td><td>${say(e.duration, ' s')}${e.missingSec > 0 ? ` (${e.missingSec} s absent)` : ''}</td><td>${say(e.nadir, ' %')}</td><td>${say(e.depth, ' %')}</td><td>${say(e.recovery, ' s')}</td></tr>`
        )
        .join('')
    );
    $('oxDipsN').textContent = `${show.length} of ${N.ev.length} dips.`;
    $('oxDipsAll').hidden = N.ev.length <= 10;
    $('oxDipsAll').textContent = allDips ? 'Show fewer' : 'Show all';
  }

  // ── Pulse & Training, Sleep & Motion ────────────────────────────────────
  function pulsePage() {
    const n = N.n,
      q = n.hrQuart || {},
      Q = [q.hrQ1, q.hrQ2, q.hrQ3, q.hrQ4],
      arc = (n.rmssdArc && n.rmssdArc.rmssdArcWindows) || [];
    let h = '';
    if (N.hr) h += card('oxRate', 'Time at each pulse rate', 'Mean HR', 'Minutes at each rate in bpm.');
    if (N.five.some((x) => fin(x.y))) h += card('oxFive', 'Mean pulse, each 5 minutes', 'Mean HR', 'In bpm. The axis does not start at 0.');
    if (N.hr && !Q.some(fin)) h += card('oxQuart', 'Pulse in each quarter of the night', 'HR Quartile Trend', '');
    else if (N.hr) h += card('oxQuart', 'Pulse in each quarter of the night', 'HR Quartile Trend', 'In bpm. The time below each point is the start of the quarter. The axis does not start at 0.');
    if (arc.some(fin)) h += card('oxArc', 'rMSSD arc, each 30 minutes', 'RMSSD Arc', 'From 1 Hz pulse, in bpm. It is not HRV from beats.');
    put('oxPulseCards', h ? `<div class="ox-g2">${h}</div>` : '');
    if (N.hr) {
      const m = new Map();
      for (const v of N.hr) if (fin(v)) m.set(Math.round(v), (m.get(Math.round(v)) || 0) + 1); // absence-ok: a count of the seconds at each rate
      const ks = [...m.keys()],
        list = [];
      for (let k = Math.min(...ks); k <= Math.max(...ks); k++) {
        const sec = m.get(k) || 0; // absence-ok: a rate that no second had is a measured count of 0
        list.push({ k: String(k), v: sec / 60 });
      }
      bars('oxRate', list, 'Minutes at each pulse rate', { fmt: (v) => (v < 10 ? v.toFixed(1) : Math.round(v)) + ' min', every: Math.ceil(list.length / 8), col: 'b' });
    }
    if ($('oxFive')) five();
    const span = (N.total - N.from) / 4;
    if ($('oxQuart') && !Q.some(fin))
      put('oxQuart', none(N.total < 1200 ? 'No result: the recording is shorter than 20 minutes.' : 'No result: at least one quarter of the night has no pulse value.'));
    else if ($('oxQuart'))
      dots(
        'oxQuart',
        Q.map((v, i) => [N.t0 == null || !N.total ? 'Q' + (i + 1) : `Q${i + 1} ${clock(N.t0, N.from + i * span)}`, v]),
        'Mean pulse in each quarter',
        { text: true, col: 'b' }
      );
    if ($('oxArc'))
      dots(
        'oxArc',
        arc.map((v, i) => [N.t0 == null ? String(i + 1) : clock(N.t0, N.from + i * 1800), v]),
        'rMSSD of each 30 minutes',
        { every: Math.ceil(arc.length / 6), dg: 1, col: 'b' }
      );
  }
  function five() {
    const ys = N.five.map((x) => x.y).filter(fin),
      lo = Math.min(...ys) - 1,
      hi = Math.max(...ys) + 1,
      W = 430,
      left = room([+(hi - 1).toFixed(1), +(lo + 1).toFixed(1)]),
      X = (s) => left + 4 + (s / N.total) * (W - left - 14),
      Y = (v) => 14 + ((hi - v) / (hi - lo)) * 148;
    let d = '',
      end = null,
      h = `<path d="M${left} 166H${W}"/>`;
    for (const v of [hi - 1, lo + 1]) h += `<text x="${left - 4}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${+v.toFixed(1)}</text>`;
    for (const x of N.five) {
      if (!fin(x.y)) continue;
      d += `${end != null && Math.abs(x.a - end) < 2 ? 'L' : 'M'}${X(x.a).toFixed(1)} ${Y(x.y).toFixed(1)}H${X(x.b).toFixed(1)}`;
      end = x.b;
    }
    put('oxFive', svg(W, 190, h + `<path class="ln b" d="${d}"/>` + hours(X, 182, W), 'Mean pulse of each 5 minutes in bpm'));
  }
  function sleepPage() {
    const ok = N.half.some((x) => fin(x.y));
    if (!ok) return;
    const s = section('sleep');
    s.classList.add('ox-chart');
    paint(s, `<div class="card-h">Movement, each 30 minutes ${badge('Motion %')}</div><div id="oxHalf"></div><p class="tl-foot">In % of the rows of the window. Dashed: no value.</p>`);
    movement();
  }
  /** The movement bars, in the shape of their card: a half row or the full row. */
  function movement() {
    const s = $('oxHalf') && $('oxHalf').closest('.ox-sec');
    if (!s) return;
    const full = s.matches('.ox-wide') && !phone();
    bars(
      'oxHalf',
      N.half.map((x) => ({ k: x.k || '', v: fin(x.y) ? x.y : null })),
      'Movement in each 30 minutes in %',
      { every: Math.ceil(N.half.length / 5), fmt: (v) => +v.toFixed(1) + ' %', col: 'mv', ...(full ? { w: 860, h: 210 } : {}) }
    );
  }

  // ── Signal Quality ──────────────────────────────────────────────────────
  function qualityPage() {
    const n = N.n,
      s = n.stats || {},
      c = n.sqCensus,
      d = n.rowsDropped,
      gap = n.ctPrec && n.ctPrec.ctAbsentSec,
      seam = n.clockSeamScan,
      /* A saved file can hold any text in a field, so each text passes esc here. `why` is the reason of an absent value. */
      T = (icon, name, v, unit, sub, why) => {
        const there = fin(v) || v === 'none';
        return P.tile(icon, name, 'Duration', there ? v : '—', unit, esc(there ? sub : why || 'not in this result'));
      },
      count = (x) => (fin(x) ? x.toLocaleString('en-US') : '—'),
      span = (sec) => (sec < 600 ? sec + ' s' : +(sec / 60).toFixed(1) + ' min');
    /* The calculation answers true, false, or null when the run holds fewer than two pulse values. */
    const pulseSaid =
      s.spo2RunPulseFrozen === true
        ? 'the pulse stood still too'
        : s.spo2RunPulseFrozen === false
          ? 'the pulse moved in this time'
          : s.spo2RunPulseSamples === 0
            ? 'no pulse value in this time'
            : 'too few pulse values to say if the pulse moved';
    const longest = (l) => l.reduce((m, x) => Math.max(m, x.b - x.a), 0);
    let h = '';
    if (N.sp)
      h += T(
        'clock',
        'Time with no oxygen value',
        fin(gap) ? (gap < 600 ? gap : +(gap / 60).toFixed(1)) : null,
        gap < 600 ? 's' : 'min',
        /* The total starts after the rows that the calculation leaves out, and the gaps start at the first row. So a gap at the start can be longer than the total, and then no longest gap prints. */
        N.noOx
          ? 'the file has no oxygen value'
          : N.holeS.length
            ? `${N.holeS.length} ${N.holeS.length === 1 ? 'gap' : 'gaps'}${longest(N.holeS) <= gap ? ', longest ' + span(longest(N.holeS)) : ''}`
            : 'no gap'
      );
    if (c && fin(c.rows) && fin(c.expected))
      h += T('list', 'Absent rows', Math.max(0, c.expected - c.rows) || 'none', '', c.expected > c.rows ? 'times with no row in the file' : 'the file has a row for each time');
    if (N.hr) h += T('clock', 'Pulse gaps', N.holeH.length, '', N.holeH.length ? `longest ${span(longest(N.holeH))}` : 'no gap');
    if (d && fin(d.total)) h += T('list', 'Rows left out', d.total, '', `short ${d.short} · not readable ${d.unreadable} · out of range ${d.outOfRange} · bad time ${d.stamp}`);
    if (c && fin(c.stepSec)) h += T('clock', 'Time between two rows', c.stepSec, 's', `${count(c.rows)} rows, ${count(c.expected)} expected`);
    if (seam && seam.scanned) h += T('clock', 'Clock steps', seam.seams, '', fin(seam.unsettled) ? `${seam.unsettled} not settled` : '');
    if (fin(s.spo2RunLongestSec)) h += T('wave', 'Longest run of one oxygen value', s.spo2RunLongestSec, 's', pulseSaid);
    const ch = c && c.channels,
      noHr = N.noHr || s.hrColumnAbsent === true;
    if (ch && ch.hr && fin(ch.hr.flatRuns))
      h += T('heart', 'Flat pulse runs', noHr ? null : ch.hr.flatRuns, '', `${ch.hr.bar} s or longer, ${count(ch.hr.flatSamples)} rows in all`, noHr && 'the file has no pulse value');
    if (ch && ch.spo2 && fin(ch.spo2.plateauRuns))
      h += T('wave', 'Oxygen runs at the ceiling', N.noOx ? null : ch.spo2.plateauRuns, '', `${count(ch.spo2.plateauSamples)} rows in all`, N.noOx && 'the file has no oxygen value');
    const mo = s.motionOverlap;
    if (mo && fin(mo.below90MovingPct)) h += T('bell', 'Time below 90 % while moving', mo.below90MovingPct, '%', `${mo.below90MovingN} of ${mo.below90N} rows`);
    if (n.settle && n.settle.applied) h += T('clock', 'Start left out', n.settle.firstRow, 'rows', 'the sensor was not ready');
    put('oxQualTiles', h);
    if (!N.sp) return put('oxQualCards', '');
    put(
      'oxQualCards',
      `<div class="ox-g2">${card('oxStrip', 'When each channel had a value', 'Duration', '<span><i class="tl-hatch key"></i>no value</span>')}${card('oxCov', 'Rows with a value, each 30 minutes', 'Duration', 'In % of the time. Teal: oxygen. Blue: pulse.')}</div>`
    );
    const W = 430,
      X = (x) => 74 + (x / N.total) * (W - 84);
    let q = P.hatchDef('oxStripH');
    [
      ['Oxygen', N.holeS, true, ''],
      ['Pulse', N.holeH, !!N.hr, 'b']
    ].forEach(([name, holes, there, cls], i) => {
      const y = 24 + i * 62;
      q += `<text x="66" y="${y + 24}" text-anchor="end">${name}</text>`;
      if (there) q += `<rect class="${cls}" x="${X(0)}" y="${y}" width="${X(N.total) - X(0)}" height="38" opacity=".75"/>`;
      for (const g of there ? holes : [{ a: 0, b: N.total }])
        q +=
          `<rect class="ground" x="${X(g.a).toFixed(1)}" y="${y}" width="${Math.max(1, X(g.b) - X(g.a)).toFixed(1)}" height="38"/>` +
          P.hatchRect('oxStripH', X(g.a), Math.max(X(g.a) + 1, X(g.b)), y, y + 38, 'no value');
    });
    put('oxStrip', svg(W, 190, q + hours(X, 170, W), 'When oxygen and pulse had a value'));
    const list = [];
    for (let a = 0; a < N.total; a += 1800) {
      const part = (l) => {
        const cut = l.slice(a, Math.min(N.total, a + 1800));
        return (cut.filter(fin).length / cut.length) * 100;
      };
      list.push({ k: clock(N.t0, a), v: part(N.sp) });
      if (N.hr) list.push({ k: '', v: part(N.hr), c: 'b' });
    }
    bars('oxCov', list, 'Share of the rows with a value in each 30 minutes', { fmt: (v) => +v.toFixed(1) + ' %', every: (N.hr ? 2 : 1) * Math.ceil(list.length / (N.hr ? 2 : 1) / 5) });
  }

  // ── head, flags, night picker ───────────────────────────────────────────
  function head() {
    const n = N.n,
      s = n.stats || {},
      len = fin(s.durationMin) ? (s.durationMin / 60).toFixed(1) + ' h' : 'length not known',
      gap = n.ctPrec && n.ctPrec.ctAbsentSec;
    $('ovNight').textContent = n.date || 'No date in the file';
    $('ovRange').textContent = s.start && s.end ? `${String(s.start).slice(0, 5)} – ${String(s.end).slice(0, 5)} (${len})` : len;
    $('ovCover').textContent = fin(gap) && fin(s.durationMin) ? `${len} from start to end, ${gap < 600 ? gap + ' s' : Math.round(gap / 60) + ' min'} with no oxygen value` : '';
    const days = [...new Set(LIST.map((x) => x.date).filter(Boolean))].sort();
    $('ovNights').textContent = `${LIST.length} night${LIST.length > 1 ? 's' : ''}` + (days.length > 1 ? ` · ${days[0]} to ${days[days.length - 1]}` : '');
    const el = $('oxNight');
    $('oxPick').hidden = LIST.length < 2;
    paint(
      el,
      LIST.map((x, i) => `<option value="${i}"${x === n ? ' selected' : ''}>${esc(x.date || 'no date')}${x.stats && x.stats.start ? ' ' + esc(String(x.stats.start).slice(0, 5)) : ''}</option>`).join(
        ''
      )
    );
  }
  /** The measured share that the flag of this code carries on the selected night, or undefined. */
  const shareOf = (code) => (N.n.flags || []).find((f) => f && f.code === code)?.measuredShare;
  /* The row 'Active flags' of the table prints the words. The search still finds the code. */
  function flagRow() {
    for (const tr of doc.querySelectorAll('.oxy-fulltable tbody tr')) {
      if (!/Active flags$/.test((tr.cells[0]?.textContent || '').trim()) || !tr.cells[1]) continue;
      const codes = tr.cells[1].textContent;
      tr.dataset.find = codes;
      /* The measured share belongs to the selected night, so the table of another night does not take it. */
      const own = !!tr.closest('#oxOld-numbers'),
        words = codes.split(' · ').map((c) => flagWords(c.trim(), own ? shareOf(c.trim()) : null) || { text: c }),
        note = words.filter((w) => w.note && w.text !== 'No flag').length,
        flag = words.filter((w) => !w.note).length,
        many = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
      tr.cells[1].textContent = words.map((w) => w.text).join(' · ');
      if (tr.cells[5]) tr.cells[5].textContent = [flag && many(flag, 'flag'), note && many(note, 'note')].filter(Boolean).join(', ') || 'no flag';
    }
    /* No gap says nothing about the quality of the signal, so the page does not call it clean. */
    for (const tr of doc.querySelectorAll('#oxOld-numbers tbody tr'))
      if (/Gap Label$/.test((tr.cells[0]?.textContent || '').trim()) && tr.cells[1]?.textContent === 'Clean') tr.cells[1].textContent = 'none';
    /* One spelling of the burden unit on every page. The export keeps its own. */
    for (const td of doc.querySelectorAll('#oxOld-numbers tbody td'))
      if (/^%·min(\/h)?$/.test(td.textContent.trim())) td.textContent = td.textContent.replace('%·min/h', '%-min/hr').replace('%·min', '%-min');
  }
  function flagList() {
    const wrap = doc.querySelector('#oxNightSum .flags-wrap');
    if (!wrap) return;
    const notes = doc.createElement('div');
    notes.className = 'flags-wrap';
    for (const el of [...wrap.children]) {
      const w = flagWords(el.textContent.trim(), shareOf(el.textContent.trim()));
      if (!w) continue;
      const mark = el.querySelector('.ev');
      el.textContent = w.text;
      if (mark) el.prepend(mark);
      if (w.note && !/^(No flag|Not fully)/.test(w.text)) notes.appendChild(el);
    }
    if (!wrap.children.length) paint(wrap, '<span class="cite-note">No flag</span>');
    if (notes.children.length) {
      wrap.after(notes);
      wrap.insertAdjacentHTML('afterend', '<div class="sec-label sec-label-xs">Notes on the recording</div>');
    }
  }
  const PARTS =
    'oxNotes oxNightTiles oxNightTime oxNightCards oxOld-night oxNightSum oxOxyTiles oxOxyCards oxOld-oxygen oxPulseTiles oxPulseCards oxOld-pulse oxSleepTiles oxSleepCards oxOld-sleep oxOld-numbers oxQualTiles oxQualCards oxOld-quality oxOld-files'.split(
      ' '
    );
  /** The parts of `renderAll` that belong to one page and not to the list of nights. */
  function common(sel, review) {
    const res = $('results'),
      move = (el, id, first) => el && (first ? $(id).prepend(el) : $(id).appendChild(el));
    for (const el of [...res.children]) {
      if (el.matches('.ev-legend')) el.remove();
      else if (el.matches('.oxy-ecgfuse, #sec-ecgfusion') || /ECG/.test(el.id || '')) move(el, 'oxOld-files');
      else if (el.matches('#oxyAgeLimit, .parse-warning-banner')) move(el, 'oxNotes');
      else if (el.id === 'sec-fulltable') move(el, 'oxOld-numbers');
    }
    if (review) {
      for (const el of [...res.children]) {
        if (el.matches('.global-controls, .sec-label, #heroTop, .night-table')) break;
        move(el, 'oxNotes');
      }
    }
    const top = $('heroTop');
    if (!top) return;
    const bench = [...top.children].find((x) => x.id !== 'sec-readiness');
    if (bench) {
      const t = bench.querySelector('.opc-head');
      if (t && sel > 0) for (const x of t.childNodes) if (x.nodeType === 3) x.textContent = x.textContent.replace('Last Night', LIST[sel].date || 'this night');
      const s = section('oxygen');
      s.appendChild(bench);
    }
  }
  function draw(nights, review) {
    LIST = nights;
    for (const id of PARTS) put(id, '');
    body.classList.toggle('has-data', nights.length > 0);
    /* The menu and the paper name made-up data. One made-up file is enough, and the mark goes when the last one goes. */
    body.dataset.source = nights.some((n) => /^O2Ring_synthetic_/.test(n.fname || '')) ? 'synthetic' : '';
    if (!nights.length) {
      N = null;
      return;
    }
    const i = pick(nights),
      det = $('det' + i);
    N = read(nights[i]);
    DREW = phone();
    allDips = false;
    common(i, review);
    /* The page 'All Numbers' holds the full table of the selected night, so the shorter list in its view goes. */
    if (det && $('sec-fulltable')) for (const x of det.querySelectorAll(':scope > .research-accordion')) if (/Full Metrics Table/.test(x.textContent.slice(0, 200))) x.remove();
    if (det) deal(det, '');
    for (const x of doc.querySelectorAll('#results .night-table')) x.setAttribute('data-dx-result', ''); // the shell reads this mark: the page is not empty
    flagRow();
    split();
    cards();
    const low = doc.querySelector('#sec-readiness .readiness-lower');
    if (low) {
      /* The training block of this page prints the same score. So only the reason and the advice go beside it. */
      const home = [...doc.querySelectorAll('#oxOld-pulse .ox-sec')].find((x) => /Next-Day/.test(x.querySelector('.sec-label')?.textContent || '') && /Recovery Readiness/.test(x.textContent)),
        score = low.querySelector('.readiness-lower-score');
      if (home && score && /Recovery Readiness/.test(score.textContent)) {
        score.remove();
        home.querySelector('.sec-label').after(low);
      } else {
        const s = doc.createElement('div');
        s.className = 'card ox-sec';
        s.dataset.tier = 'secondary';
        s.appendChild(low);
        $('oxOld-pulse').prepend(s);
      }
    }
    if ($('heroTop')) $('heroTop').remove();
    head();
    flagList();
    summary();
    nightPage();
    oxygenPage();
    pulsePage();
    sleepPage();
    qualityPage();
    tidy();
    movement();
    filter();
  }
  function clear() {
    N = null;
    want = null;
    LIST = [];
    for (const id of PARTS) put(id, '');
    for (const id of ['ovNight', 'ovRange', 'ovNights', 'ovCover', 'sidebarInfo']) if ($(id)) $(id).textContent = '';
    if ($('sidebarDataCard')) $('sidebarDataCard').style.display = 'none';
    body.classList.remove('has-data');
    delete body.dataset.source;
  }

  /* SEARCH IN ALL NUMBERS. */
  const find = $('numFind');
  function filter() {
    if (!find) return;
    const q = find.value.trim().toLowerCase();
    let hits = 0;
    for (const tr of doc.querySelectorAll('#oxOld-numbers tbody tr')) {
      const hit = !q || (tr.textContent + ' ' + (tr.dataset.find || '')).toLowerCase().includes(q);
      tr.hidden = !hit;
      if (hit) hits++;
    }
    $('numNone').hidden = hits > 0 || !N;
  }
  if (find) find.addEventListener('input', filter);
  const chooser = $('oxNight');
  if (chooser) chooser.addEventListener('change', () => LIST[+chooser.value] && select(LIST[+chooser.value]));

  /* The profile panel is shared with other apps and draws its legend again after each entry. The marks of this page say
     'rule of thumb', so the legend takes the same words. */
  const legend = () => {
    for (const b of doc.querySelectorAll('.dxp-legend b')) if (b.textContent === 'Heuristic') b.textContent = 'Rule of thumb';
  };
  legend();
  if ($('dexProfilePanel') && typeof MutationObserver === 'function') new MutationObserver(legend).observe($('dexProfilePanel'), { childList: true, subtree: true });
  new MutationObserver(() => {
    if (!N) return;
    pair();
    movement();
  }).observe(body, { attributes: true, attributeFilter: ['data-mode'] });
  /* The paper of a print is narrower than the phone limit. A redraw then closes each list that the shell opened for the paper. */
  if (typeof matchMedia === 'function') matchMedia('(max-width: 720px)').addEventListener('change', () => N && !body.classList.contains('dx-paper') && phone() !== DREW && window.renderAll());

  window.OxyLook = { draw, clear, pick, open: (i) => LIST[i] && select(LIST[i], 'night'), flagWords };
})();
