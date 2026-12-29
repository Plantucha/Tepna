/*
 * ecgdex-sleep-render.js: the tiles and the night chart of the Sleep & Surges page
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no metric. The surges, the stages, the breath rate and the phase lock
 * come from the analysis, and `ecgdex-night-render.js` draws the lanes. A value that the analysis refused
 * stays a dash with the reason that the analysis gives.
 */
(() => {
  'use strict';
  const doc = document,
    $ = (id) => doc.getElementById(id),
    fin = Number.isFinite;
  const NO_REM = 'the estimate found no REM';
  const NONE = 'the analysis stated no reason';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const reason = (code) => (code && window.ECGNight ? window.ECGNight.why(code) : esc(code || NONE));

  /** Minutes as hours and minutes, rounded one time so that 59.6 min does not read as 0 h 60 min. */
  function span(min) {
    const m = Math.round(min);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
  }

  /** The surge index stands beside its count and the hours that the search covered. */
  function surgeTile(r) {
    const U = window.ECGUI,
      c = r.cvhr || {},
      ok = !r.ambulatory && r.longRec && fin(c.index);
    const n = (c.events || []).length;
    const why = r.ambulatory ? 'no surge search for a recording made in motion' : !r.longRec ? 'the recording is too short for the surge search' : reason(c.reason);
    const over = c.denomSec > 0 ? ` in ${span(c.denomSec / 60)} searched` : '';
    return U.ovTile(
      'pulse',
      'Surges per hour',
      'CVHR index',
      ok ? c.index : '—',
      '/h',
      ok ? `${n.toLocaleString('en-US')} surge${n === 1 ? '' : 's'}${over}<br>not an apnea count` : 'unmeasured · ' + why,
      ''
    );
  }

  /** Light and deep sleep are one count, because the amount of deep sleep is not validated. */
  function stageTiles(r) {
    const U = window.ECGUI,
      m = !r.ambulatory && r.longRec && r.stageNet ? r.stageMin : null;
    const why = r.ambulatory ? 'no sleep estimate for a recording made in motion' : esc(r.stagesReason || (r.longRec ? NONE : 'the recording is too short for a sleep estimate'));
    const one = (icon, name, label, v, sub) => U.ovTile(icon, name, label, m && fin(v) ? span(v) : '—', '', m && fin(v) ? sub : 'unmeasured · ' + why, '');
    const unstaged = r.unstagedMin > 0 ? `<br>${span(r.unstagedMin)} not staged` : '';
    return (
      one('bed', 'Sleep, estimated', 'Total sleep', r.totSleep, m ? `Light + Deep ${span(m.NREM)} · ${m.REM > 0 ? 'REM ' + span(m.REM) : NO_REM}<br>from heart rate, not a sleep study` : '') +
      one('clock', 'Awake, estimated', 'Wake', m && m.Wake, `from heart rate, not a sleep study${unstaged}`)
    );
  }

  function breathTiles(r) {
    const U = window.ECGUI,
      c = r.crc || {};
    const lock = fin(c.crcPLV);
    const link = c.crcLink == null ? 'no chance level' : `highest value by chance: ${c.crcPLVChance}<br>${window.evBadge('Coupling link')}link ${esc(c.crcLink)}, one night proves nothing`;
    return (
      U.ovTile(
        'wave',
        'Breathing rate',
        'Resp rate',
        r.respRate > 0 ? r.respRate : '—',
        '/min',
        r.respRate > 0 ? 'from the heart-rate rhythm, not from airflow' : 'unmeasured · ' + reason(r.respRateReason),
        ''
      ) + U.ovTile('link', 'Phase lock', 'CRC PLV', lock ? c.crcPLV : '—', '', lock ? link : 'unmeasured · ' + reason(c.crcLinkReason), '')
    );
  }
  const tiles = (r) => surgeTile(r) + stageTiles(r) + breathTiles(r);

  /** What the surge search left out: one entry for each cause, with its time. */
  function legend(r, total) {
    const by = new Map();
    for (const g of window.ECGNight.skipped(r, total)) by.set(g.reason, (by.get(g.reason) || 0) + g.b - g.a); // absence-ok: a sum starts at 0
    if (!by.size) return '';
    const parts = [...by].map(([code, sec]) => `${window.ECGNight.why(code)}: ${sec < 60 ? Math.round(sec) + ' s' : span(sec / 60)}`);
    return `<span>The surge search left out: ${parts.join(' · ')}. Each part includes up to 72 s before and 37 s after the cause.</span>`;
  }

  const ORDER = ['hr', 'surge', 'stage', 'resp', 'lock'];
  function render(scope) {
    const r = scope.data,
      top = $('slTiles'),
      host = $('slNight');
    if (!r || !top || !host || !window.ECGNight) return;
    cur = r;
    /* A short recording has no night to show. Its page keeps the text that it had. */
    const show = !!(r.longRec || r.crc);
    top.hidden = host.hidden = !show;
    const row = show ? tiles(r) : '';
    top.innerHTML = row;
    const block = show
      ? `<div class="card-h">${window.ECGUI.ovIcon('wave')}The night on one time axis</div>${window.ECGNight.second('sl', ORDER)}` +
        `<div class="tl-foot"><span><i class="tl-hatch key"></i>left out of the analysis</span>${window.ECGNight.searched(r) ? '<span><i class="tl-bar surge key"></i>one surge</span>' : ''}${legend(r, window.ECGUI.recordedSec(scope))}</div>`
      : '';
    host.innerHTML = block;
    if (show) window.ECGNight.bindSecond();
    words();
  }

  /** The seconds with no heart rate, by cause. The time that the analysis cuts at the start is no dropout. */
  function gapText(r) {
    const by = {};
    for (const g of window.ECGNight.hrGaps(r)) by[g.reason] = (by[g.reason] || 0) + g.b - g.a; // absence-ok: a sum starts at 0
    const say = [
      ['settling-edge', 'at the start while the sensor settles'],
      ['dropout', 'with no beat found'],
      ['untrusted-beats', 'where most of the rate came from replaced or removed beats'],
      ['end-cut', 'at the end as a precaution']
    ]
      .filter(([k]) => by[k] > 0)
      .map(([k, t]) => `${Math.round(by[k])} s ${t}`);
    return say.length ? `The heart-rate line leaves out ${say.join(', ')}. ` : null;
  }

  /* The app writes these captions. The surge marks have one color on all pages, and the captions name it. */
  const CAPTIONS = ['cvhrBody', 'crcBody', 'accBody', 'sleepStats'];
  const GAP = /The ECG line has a gap of (\d+) s in total for dropouts, and of (\d+) s where most of the rate came from replaced or removed beats\. /;
  let cur = null;
  function words() {
    for (const row of ($('sleepStats') || { querySelectorAll: () => [] }).querySelectorAll('.sl-stat')) {
      const b = row.querySelector('b'),
        t = [...row.childNodes].find((n) => n.nodeType === 3 && n.data.trim() === 'REM');
      if (!t || !b || b.textContent !== '0m') continue;
      t.data = 'The estimate found no REM';
      b.remove();
      for (const s of row.querySelectorAll('.sl-pct')) s.remove();
    }
    for (const pill of ($('crcBody') || { querySelectorAll: () => [] }).querySelectorAll('.gang-pill'))
      for (const t of pill.childNodes) if (t.nodeType === 3) t.data = t.data.replace('highest chance value ', 'highest value by chance: ').replace('EDR resp', 'Breathing rate from R-peak height');
    for (const n of ($('cvhrBody') || { querySelectorAll: () => [] }).querySelectorAll('.q-note'))
      for (const t of n.childNodes) {
        const m = t.nodeType === 3 && cur && GAP.exec(t.data),
          sec = m && cur.cvhr && cur.cvhr.hrAbsentSec;
        /* The text can be of a newer recording than `cur`, so its two sums must be those of `cur`. */
        if (sec && +m[1] === sec.dropout && +m[2] === sec['untrusted-beats']) t.data = t.data.replace(GAP, gapText(cur) || '');
      }
    for (const id of CAPTIONS) {
      const box = $(id);
      if (!box) continue;
      for (const n of box.querySelectorAll('.q-note, .mini-sub'))
        for (const t of n.childNodes) if (t.nodeType === 3 && /red ticks/i.test(t.data)) t.data = t.data.replace('Red ticks', 'Purple ticks').replace('red ticks', 'purple ticks');
    }
  }
  if (typeof MutationObserver === 'function' && document.body) {
    const again = new MutationObserver(words);
    for (const id of CAPTIONS) if ($(id)) again.observe($(id), { childList: true });
  }

  window.ECGSleep = { render, tiles, legend, gapText, span, words, ORDER };
})();
