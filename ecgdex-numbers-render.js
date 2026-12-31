/*
 * ecgdex-numbers-render.js: find, filter, sort, copy and open the rows of the All Numbers page
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. The app writes the full metrics table. This file moves, hides and opens the finished rows, and
 * changes no value, range or status in them. The exports read the source of the table and not these rows, so a
 * filter does not change a file.
 */
(() => {
  'use strict';
  const doc = document,
    $ = (id) => doc.getElementById(id);
  const TIERS = ['measured', 'validated', 'emerging', 'experimental', 'heuristic'];
  const MEANING = {
    measured: 'Read or counted directly from the recording.',
    validated: 'An established method with published support. The word is about the method. It does not say that Tepna tested its own result.',
    emerging: 'Published support is growing or mixed.',
    experimental: 'Tepna’s own method, or a method with little testing.',
    heuristic: 'A simple rule, only a guide.'
  };
  const WORD = { heuristic: 'rule of thumb' }; // the word that the mark shows
  /* The rows above the first title of the table describe the recording. */
  const FIRST = 'Recording';
  /* What each group reads, and the page that draws it. The key is the start of the title in the table. */
  const SOURCES = [
    [FIRST, 'The file and the beats that ECGDex found in it.', 'quality'],
    ['Personalised', 'The heart rate and rMSSD of this night, with the values on the Profile page.', 'profile'],
    ['Morphology', 'The ECG trace and its beats, from one lead.', 'beats'],
    ['Cardiac', 'The accepted beat intervals of the ECG.', 'hrv'],
    ['Dynamic HRV', 'The 5-minute windows of the accepted beat intervals.', 'hrv'],
    ['Cardiorespiratory', 'The beat intervals, and the breathing that the ECG shows.', 'sleep']
  ];
  const PAGES = { quality: 'Signal Quality', profile: 'Profile', beats: 'Beats & Rhythm', hrv: 'HR Variability', sleep: 'Sleep & Surges' };

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const absent = (v) => v === '' || v === '—' || v === '–';
  const fold = (s) =>
    String(s)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

  /** The rows of the finished table, each with its group and its place. Rows that this file added are left out. */
  function readAll(body) {
    const out = [];
    let group = FIRST;
    for (const tr of body.rows) {
      if (tr.dataset.nb) continue;
      if (tr.classList.contains('tbl-grp')) {
        group = tr.cells[0].firstChild ? tr.cells[0].firstChild.textContent.trim() : '';
        out.push({ tr, head: true, group });
        continue;
      }
      const q = window.ECGHrv.readRow(tr);
      if (!q) continue;
      const tier = q.badge ? TIERS.find((t) => q.badge.classList.contains('ev-' + t)) : null;
      out.push({ ...q, tr, group, tier: tier || null, find: fold([q.name, group, q.note, q.cite].join(' ')) });
    }
    return out.map((q, i) => ({ ...q, i }));
  }

  /** The rows that the reader asked for, in the order that the reader asked for. */
  function choose(rows, want) {
    const words = fold(want.text || '')
      .split(/\s+/)
      .filter(Boolean);
    const kept = rows.filter(
      (q) =>
        !q.head &&
        (!want.group || q.group === want.group) &&
        (!want.tier || (want.tier === 'none' ? !q.tier : q.tier === want.tier)) &&
        (!want.value || (want.value === 'no') === absent(q.value)) &&
        words.every((w) => q.find.includes(w))
    );
    /* A row with no evidence word goes last. The place in the table decides between equal rows. */
    const rank = (q) => (q.tier ? TIERS.indexOf(q.tier) : TIERS.length);
    if (want.sort === 'name') kept.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.i - b.i);
    if (want.sort === 'tier') kept.sort((a, b) => rank(a) - rank(b) || a.i - b.i);
    return kept;
  }

  const sourceOf = (group) => SOURCES.find(([k]) => group.startsWith(k)) || null;
  /** The page that draws a number. A few rows of the HRV group stand on Sleep & Surges. */
  const pageOf = (q) => {
    const s = sourceOf(q.group);
    if (!s) return null;
    return s[2] === 'hrv' && window.ECGHrv.ELSEWHERE.includes(q.name) ? 'sleep' : s[2];
  };

  /** The facts of one row as pairs of a word and a sentence. */
  function facts(q) {
    const none = absent(q.value),
      s = sourceOf(q.group);
    const unit = absent(q.unit) ? '' : ' ' + q.unit;
    const out = [['Value', none ? 'No value' : q.value + unit]];
    if (q.note) out.push([none ? 'Reason' : 'Note', q.note]);
    out.push(['Reference', absent(q.range) ? 'None set' : q.range]);
    out.push(['Evidence', q.tier ? (WORD[q.tier] || q.tier) + '. ' + MEANING[q.tier] : 'This row describes the recording and has no grade.']);
    if (q.cite) out.push(['Method and limits', q.cite]);
    if (s) out.push(['Source data', s[1]]);
    return out;
  }

  /** The shown rows as text with tabs, for a spreadsheet. A tab or a line break in a cell becomes a space. */
  function asText(rows) {
    const line = (cells) => cells.map((c) => String(c).replace(/\s+/g, ' ').trim()).join('\t');
    return [line(['Metric', 'Value', 'Unit', 'Reference range', 'Status', 'Evidence', 'Notes', 'Group'])]
      .concat(
        rows.map((q) => line([q.name, absent(q.value) ? '' : q.value, absent(q.unit) ? '' : q.unit, absent(q.range) ? '' : q.range, absent(q.status) ? '' : q.status, q.tier || '', q.note, q.group]))
      )
      .join('\n');
  }

  let ROWS = [],
    shown = [],
    open = null;
  const want = () => ({ text: $('nbFind').value, group: $('nbGroup').value, tier: $('nbTier').value, value: $('nbValue').value, sort: $('nbSort').value });

  function closeRow() {
    if (!open) return;
    open.row.remove();
    open.btn.setAttribute('aria-expanded', 'false');
    open = null;
  }
  function openRow(q, btn) {
    const same = open && open.btn === btn;
    closeRow();
    if (same) {
      apply();
      return;
    }
    const row = el('tr', 'nb-more'),
      cell = row.insertCell(),
      dl = el('dl');
    row.dataset.nb = 'more';
    row.id = 'nbMore';
    cell.colSpan = 6;
    for (const [k, v] of facts(q)) dl.append(el('dt', '', k), el('dd', '', v));
    cell.append(dl);
    const page = pageOf(q);
    if (page) {
      const go = el('button', 'tl-b', 'Open ' + PAGES[page]);
      go.type = 'button';
      go.addEventListener('click', () => window.DexUI && window.DexUI.show(page));
      cell.append(go);
    }
    btn.setAttribute('aria-expanded', 'true');
    open = { row, btn };
    apply();
  }

  /** Puts the rows in their order, hides the others, and writes the count. The watcher rests during the work. */
  function apply() {
    const body = $('tblBody');
    if (!body || !ROWS.length) return;
    const w = want();
    shown = choose(ROWS, w);
    const set = new Set(shown),
      grouped = w.sort === 'table';
    if (open && !shown.some((q) => q.tr.contains(open.btn))) closeRow();
    watch.disconnect();
    /* `append` moves a node, and that takes the focus from a button in it. */
    const focus = doc.activeElement;
    const list = grouped ? ROWS : shown.concat(ROWS.filter((q) => !set.has(q)));
    for (const q of list) {
      q.tr.hidden = q.head ? !grouped || !shown.some((k) => k.group === q.group) : !set.has(q);
      body.append(q.tr);
      if (open && q.tr.contains(open.btn)) body.append(open.row);
    }
    if (focus && body.contains(focus)) focus.focus({ preventScroll: true });
    watch.observe(body, { childList: true });
    const all = ROWS.filter((q) => !q.head).length,
      no = shown.filter((q) => absent(q.value)).length;
    $('nbCount').textContent = `${shown.length} of ${all} rows` + (no ? ` · ${no} with no value` : '');
    $('nbNone').hidden = shown.length > 0;
    $('nbSaid').textContent = '';
  }

  /** Runs after the app drew the table. The choices of the reader stay. */
  function take() {
    const body = $('tblBody');
    if (!body || !$('nbBar') || !window.ECGHrv) return;
    open = null;
    ROWS = readAll(body);
    $('nbBar').hidden = !ROWS.length;
    if (!ROWS.length) return;
    if (!ROWS[0].head) {
      const tr = el('tr', 'tbl-grp'),
        td = tr.insertCell();
      td.colSpan = 6;
      td.textContent = FIRST;
      tr.dataset.nb = 'head';
      ROWS.unshift({ tr, head: true, group: FIRST, i: -1 });
    }
    const pick = $('nbGroup'),
      old = pick.value,
      names = ROWS.filter((q) => q.head).map((q) => q.group);
    pick.replaceChildren(
      ...[['', 'All groups'], ...names.map((n) => [n, n])].map(([v, t]) => {
        const o = el('option', '', t);
        o.value = v;
        return o;
      })
    );
    pick.value = names.includes(old) ? old : '';
    for (const q of ROWS) {
      if (q.head) continue;
      const cell = q.tr.cells[0],
        btn = el('button', 'nb-open', q.name);
      btn.type = 'button';
      btn.setAttribute('aria-expanded', 'false');
      for (const n of [...cell.childNodes]) if (n !== q.badge) n.remove();
      cell.append(btn);
      btn.addEventListener('click', () => openRow(q, btn));
    }
    apply();
  }

  async function copy() {
    const n = shown.length,
      text = asText(shown);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      /* A browser can refuse the new way for a page that was opened as a file, so the old way comes next. */
      const box = el('textarea', '', text);
      box.style.cssText = 'position:fixed;opacity:0';
      doc.body.append(box);
      box.select();
      ok = doc.execCommand('copy');
      box.remove();
      $('nbCopy').focus({ preventScroll: true });
    }
    $('nbSaid').textContent = ok ? `Copied ${n} row${n === 1 ? '' : 's'}.` : 'The browser refused the copy. The summary CSV holds all rows.';
  }

  /* ── THE NUMBER CARDS ── a card whose number has a value for each 5-minute window also shows those values as a line.
     A refused window breaks the line. The key is the evidence name of the card, without its basis. */
  const LINES = { 'Mean HR': 'hr', rMSSD: 'rmssd', SDNN: 'sdnn', 'Resp Rate': 'resp', 'LF/HF': 'lfhf', 'Mean SQI': 'sqi' };
  let NIGHT = null;
  function series(r, key) {
    return (r.epochs || [])
      .map((e) => ({ x: e.tMin, y: e[key] }))
      .concat((r.epochsRefused || []).map((e) => ({ x: e.tMin, y: null })))
      .sort((a, b) => a.x - b.x);
  }
  function lines() {
    const grid = $('kpiGrid');
    if (!grid || !NIGHT) return;
    for (const card of grid.querySelectorAll('.kpi')) {
      const old = card.querySelector('.ov-spark');
      if (old) old.remove();
      const name = [...card.querySelector('.kpi-label').childNodes]
        .filter((x) => x.nodeType === 3)
        .map((x) => x.data)
        .join('')
        .replace(/\(.*/, '')
        .trim();
      const val = card.querySelector('.kpi-val');
      if (Object.hasOwn(LINES, name) && !absent(val.textContent.trim())) card.insertAdjacentHTML('beforeend', window.ECGUI.sparkline(series(NIGHT, LINES[name])));
    }
  }
  /** The app draws the trace before it writes the cards, and the new cards then ask for their lines. */
  function render(scope) {
    NIGHT = scope.data;
  }

  /* ── THE EVENT LIST ── the app writes the counts and the rows. Each count and each `conf` gets the mark of its rule. */
  function eventMark(name) {
    if (/^autonomic_surge$/.test(name)) return window.evBadge('CVHR events');
    if (/^stage/.test(name)) return window.evBadge('Total sleep');
    if (name === 'movement_onset') return window.MetricRegistry.badge('heuristic', 'Movement of the chest sensor above a limit from this recording; no test against marked movements yet');
    return '';
  }
  function marks() {
    const box = $('gangBody');
    if (!box || !window.evBadge || !window.MetricRegistry) return;
    const rule = $('gangRule');
    if (rule && !rule.firstChild) {
      rule.textContent = 'conf is a score from a simple rule. It is not the chance that the event is real.';
      rule.insertAdjacentHTML('afterbegin', window.MetricRegistry.badge('heuristic', 'A simple rule gives the score'));
    }
    for (const n of box.querySelectorAll('.gang-summary .gang-pill, .gang-stream .gang-ev')) {
      if (n.querySelector('.ev')) continue;
      const row = n.classList.contains('gang-ev'),
        at = row ? n.querySelector('.ge-imp') : n.querySelector('b');
      const name = row
        ? at && at.textContent.trim()
        : [...n.childNodes]
            .filter((x) => x.nodeType === 3)
            .map((x) => x.data)
            .join('')
            .trim();
      if (at && name) at.insertAdjacentHTML(row ? 'beforeend' : 'beforebegin', eventMark(name));
    }
  }

  const can = typeof MutationObserver === 'function' && doc.body;
  const watch = can ? new MutationObserver(take) : { observe() {}, disconnect() {} };
  /* The printed report shows each row in the order of the table. The choice of the reader comes back after it. */
  const BLANK = { nbFind: '', nbGroup: '', nbTier: '', nbValue: '', nbSort: 'table' };
  const setAll = (v) => {
    for (const id of Object.keys(BLANK)) $(id).value = v[id];
    apply();
  };
  let mine = null;
  /* The event list scrolls on the screen. Paper cannot scroll, so the sheet prints the first
     PAPER_ROWS rows and this line states the cut. The print rule in the sheet holds the same count. */
  const PAPER_ROWS = 12;
  const paperLine = (total) => (total > PAPER_ROWS ? `This paper copy shows the first ${PAPER_ROWS} of ${total} events. The JSON export has all of them.` : '');
  function printOn() {
    const line = $('gangPaper');
    if (line) {
      line.textContent = paperLine(Number($('gangCount').textContent));
      line.hidden = !line.textContent;
    }
    mine = Object.fromEntries(Object.keys(BLANK).map((id) => [id, $(id).value]));
    setAll(BLANK);
  }
  function printOff() {
    if ($('gangPaper')) $('gangPaper').hidden = true;
    if (mine) setAll(mine);
    mine = null;
  }
  if ($('nbBar')) {
    window.addEventListener('beforeprint', printOn);
    window.addEventListener('afterprint', printOff);
    for (const id of ['nbFind', 'nbGroup', 'nbTier', 'nbValue', 'nbSort']) $(id).addEventListener('input', apply);
    $('nbCopy').addEventListener('click', copy);
    $('nbClear').addEventListener('click', () => setAll(BLANK));
    if ($('tblBody')) watch.observe($('tblBody'), { childList: true });
    if (can && $('kpiGrid')) new MutationObserver(lines).observe($('kpiGrid'), { childList: true });
    if (can && $('gangBody')) new MutationObserver(marks).observe($('gangBody'), { childList: true });
  }

  window.ECGNumbers = { paperLine, PAPER_ROWS, readAll, choose, facts, asText, pageOf, sourceOf, eventMark, series, lines, render, LINES, take, apply, marks, TIERS, MEANING, SOURCES, PAGES };
})();
