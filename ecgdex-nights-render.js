/*
 * ecgdex-nights-render.js: the tiles, the charts and the night table of the Across Nights page
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. Each point is a value that the analysis of that recording holds. No value is filled in: a night
 * without a recording, and a recording without the value, stay a gap. The means, slopes and z-scores come from
 * the cross-night engine, in the table that the app writes.
 */
(() => {
  'use strict';
  const doc = document,
    $ = (id) => doc.getElementById(id),
    fin = Number.isFinite,
    DAY = 864e5;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const span = (min) => window.ECGSleep.span(min);

  /** A night runs from noon to noon, and it has the date of its evening. */
  const nightOf = (t0Ms) => (fin(t0Ms) ? Math.floor((t0Ms - DAY / 2) / DAY) : null);
  const dateOf = (night) => new Date(night * DAY).toISOString().slice(0, 10);

  const rested = (r) => !r.ambulatory && r.longRec;
  const staged = (r, k) => (rested(r) && r.stageNet && r.stageMin ? (k === 'sleep' ? r.totSleep : r.stageMin[k]) : null);
  /* `label` is the name in the registry, so each chart has the evidence word of its number. */
  const CHARTS = [
    {
      group: 'Heart rate and HRV',
      name: 'Heart rate',
      label: 'Mean HR',
      unit: 'bpm',
      digits: 1,
      get: (r) => r.dispHr,
      why: (r) => r.dispHrReason,
      note: (r) => (r.dispBasis !== 'epoch-median' && window.ECGNight ? window.ECGNight.cover(r.hrReadShare) : '')
    },
    { group: 'Heart rate and HRV', name: 'rMSSD', label: 'rMSSD', unit: 'ms', digits: 1, get: (r) => r.dispRm },
    { group: 'Heart rate and HRV', name: 'SDNN', label: 'SDNN', unit: 'ms', digits: 1, get: (r) => r.dispSd },
    { group: 'Heart rate and HRV', name: 'DFA α1', label: 'DFA α1', unit: '', digits: 2, get: (r) => r.dfa1 },
    { group: 'Sleep, estimated', name: 'Sleep, estimated', label: 'Total sleep', unit: 'min', digits: 0, get: (r) => staged(r, 'sleep') },
    { group: 'Sleep, estimated', name: 'REM, estimated', label: 'REM', unit: 'min', digits: 0, get: (r) => staged(r, 'REM') },
    { group: 'Sleep, estimated', name: 'Awake, estimated', label: 'Wake', unit: 'min', digits: 0, get: (r) => staged(r, 'Wake') },
    { group: 'Breathing and surges', name: 'Breathing rate', label: 'Resp rate', unit: '/min', digits: 1, get: (r) => (r.respRate > 0 ? r.respRate : null) },
    { group: 'Breathing and surges', name: 'Surges per hour', label: 'CVHR index', unit: '/h', digits: 1, get: (r) => (rested(r) && r.cvhr ? r.cvhr.index : null) },
    { group: 'Breathing and surges', name: 'Phase lock', label: 'CRC PLV', unit: '', digits: 2, get: (r) => (r.crc ? r.crc.crcPLV : null) },
    { group: 'Signal quality', name: 'Usable signal', label: '% Analyzable', unit: '%', digits: 1, get: (r) => r.analyzablePct },
    { group: 'Signal quality', name: 'Beat coverage', label: 'Coverage', unit: '%', digits: 1, get: (r) => r.coveragePct },
    { group: 'Signal quality', name: 'Corrected beats', label: 'Correction', unit: '%', digits: 2, get: (r) => r.correctionRate }
  ];
  const NOTES = { 'Heart rate and HRV': 'heart rate, rMSSD and SDNN of a long recording are medians of its 5-minute windows' };
  const valueOf = (c, r) => {
    const v = c.get(r);
    return fin(v) ? v : null;
  };

  /** The recordings between two dates, and the number that has no date. A recording with no date fits no choice of dates. */
  function within(list, from, to) {
    const dated = list.filter((r) => fin(r.t0Ms)).sort((a, b) => a.t0Ms - b.t0Ms);
    const kept = dated.filter((r) => (!from || dateOf(nightOf(r.t0Ms)) >= from) && (!to || dateOf(nightOf(r.t0Ms)) <= to));
    return { kept, undated: from || to ? [] : list.filter((r) => !fin(r.t0Ms)), dated: dated.length };
  }
  /** The runs of nights without a recording between the first night and the last one. */
  function holes(kept) {
    const out = [];
    for (let i = 1; i < kept.length; i++) {
      const a = nightOf(kept[i - 1].t0Ms),
        b = nightOf(kept[i].t0Ms);
      if (b - a > 1) out.push({ a: a + 1, b: b - 1, n: b - a - 1, after: i - 1 });
    }
    return out;
  }
  const holeWord = (n) => `${n.toLocaleString('en-US')} night${n === 1 ? '' : 's'} without a recording`;

  /** Pairs of neighbours that a line may join: two nights in a row, both with a value. */
  function joined(pts) {
    const out = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1],
        b = pts[i];
      if (fin(a.y) && fin(b.y) && b.night - a.night <= 1) out.push([a, b]);
    }
    return out;
  }

  /** The place of each night on the axis. A run of absent nights that is longer than LONG takes the room of LONG nights. */
  const LONG = 4;
  function axis(first, last, gaps) {
    const at = (x) => x - first - gaps.reduce((s, g) => s + (g.n > LONG && x > g.a ? Math.min(1, (x - g.a) / g.n) * (g.n - LONG) : 0), 0);
    return { at, total: at(last + 1) };
  }

  /* A chart is drawn at the width that the page has for it, so its text keeps one size. */
  const ROOM = { w: 580, h: 190, l: 52, r: 14, t: 14, b: 28 },
    SMALL = { w: 260, h: 84, l: 44, r: 8, t: 10, b: 20 };
  /** One line over the nights. `pts` holds { night, x, y } in the order of time, and an absent `y` is null. */
  function plot(pts, gaps, f, B, o) {
    const ys = pts.map((p) => p.y).filter(fin),
      top = Math.max(...ys),
      low = Math.min(...ys),
      first = pts[0].night,
      last = pts[pts.length - 1].night,
      ax = axis(first, last, gaps),
      foot = B.h - B.b;
    const pad = (top - low) * 0.12 || Math.abs(top) * 0.05 || 1,
      lo = low - pad,
      hi = top + pad;
    const sx = (x) => B.l + (ax.at(x) / ax.total) * (B.w - B.l - B.r),
      sy = (y) => B.t + (1 - (y - lo) / (hi - lo)) * (foot - B.t);
    const band = gaps
      .map((g) => {
        const x = sx(g.a),
          w = Math.max(1, sx(g.b + 1) - x),
          say = g.n > LONG && w > 60 ? `<text class="nt-n" x="${(x + w / 2).toFixed(1)}" y="${foot - 8}" text-anchor="middle">${g.n.toLocaleString('en-US')} nights</text>` : '';
        return `<rect class="nt-gap" x="${x.toFixed(1)}" y="${B.t}" width="${w.toFixed(1)}" height="${foot - B.t}"><title>${holeWord(g.n)}</title></rect>${say}`;
      })
      .join('');
    const mean = fin(o.mean) ? `<path class="nt-m" d="M${B.l} ${sy(o.mean).toFixed(1)}H${B.w - B.r}"><title>mean ${o.mean}</title></path>` : '';
    const none = pts
      .filter((p) => !fin(p.y))
      .map((p) => `<path class="nt-x" d="M${(sx(p.x) - 4).toFixed(1)} ${foot - 9}l8 8m0 -8l-8 8"><title>${dateOf(p.night)}: no value</title></path>`)
      .join('');
    const line = joined(pts)
      .map(([p, q]) => `<path class="nt-l" d="M${sx(p.x).toFixed(1)} ${sy(p.y).toFixed(1)}L${sx(q.x).toFixed(1)} ${sy(q.y).toFixed(1)}"/>`)
      .join('');
    const dots = pts
      .filter((p) => fin(p.y))
      .map((p) => `<circle class="nt-d" cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="${o.dot}"><title>${dateOf(p.night)}: ${f(p.y)} ${o.unit}</title></circle>`)
      .join('');
    const yText = [...new Set([top, low])].map((v) => `<text x="${B.l - 7}" y="${(sy(v) + 4).toFixed(1)}" text-anchor="end">${f(v)}</text>`).join('');
    const a = dateOf(first),
      z = dateOf(last);
    const xText = `<text x="${B.l}" y="${B.h - 6}">${a}</text>` + (a === z ? '' : `<text x="${B.w - B.r}" y="${B.h - 6}" text-anchor="end">${z}</text>`);
    const said = `${o.name}: ${ys.length} of ${pts.length} recordings hold a value, from ${f(low)} to ${f(top)} ${o.unit}`;
    /* The commas keep this chart out of the style rules for the charts whose view box begins with "0 0 6". */
    return `<svg viewBox="0,0,${B.w},${B.h}" role="img" aria-label="${esc(said.trim())}">${band}<path class="nt-ax" d="M${B.l} ${foot}H${B.w - B.r}"/>${mean}${line}${dots}${none}${yText}${xText}</svg>`;
  }
  /** The digits of a chart. The highest and the lowest value get more digits while they read the same, up to four. */
  function apart(ys, d) {
    const lo = Math.min(...ys),
      hi = Math.max(...ys);
    while (d < 4 && hi !== lo && hi.toFixed(d) === lo.toFixed(d)) d++;
    return d;
  }
  /* A recording stands at its start, and its night starts at noon. */
  const point = (t0Ms, y) => ({ night: nightOf(t0Ms), x: t0Ms / DAY - 0.5, y });
  function chart(c, kept, gaps, w) {
    const pts = kept.map((r) => point(r.t0Ms, valueOf(c, r))),
      end = [...pts].reverse().find((p) => fin(p.y)),
      d = apart(pts.map((p) => p.y).filter(fin), c.digits),
      f = (v) => v.toFixed(d),
      name = `<div class="mini-h">${window.evBadge(c.label)}${c.name}</div>`;
    if (!end) return `<div class="nt-c">${name}<p class="nt-no">No recording in this period holds a value.</p></div>`;
    const now = `<b>${f(end.y)}</b>${c.unit ? ' ' + c.unit : ''} <span>on ${dateOf(end.night)}</span>`;
    return `<div class="nt-c">${name}<div class="nt-now">${now}</div>${plot(pts, gaps, f, { ...ROOM, w: w || ROOM.w }, { name: c.name, unit: c.unit, dot: 4 })}</div>`;
  }

  /* ── THE TREND TABLE ── the app writes the rows and their numbers. Its small line has no dates and joins recordings
     with absent nights between them, so this file draws the same values over the dates. */
  /** The fewest digits that keep two different values apart, up to three. */
  function digitsOf(ys) {
    const lo = Math.min(...ys),
      hi = Math.max(...ys);
    for (let d = 0; d < 3; d++) if (hi - lo >= 3 * 10 ** -d) return d;
    return hi === lo ? 1 : 3;
  }
  function small(block, m) {
    const kept = block.series.filter((s) => fin(s.t0Ms)).sort((p, q) => p.t0Ms - q.t0Ms),
      off = block.series.length - kept.length,
      M = block.metrics[m.id],
      pts = kept.map((s) => point(s.t0Ms, fin(s.values[m.id]) ? s.values[m.id] : null)),
      ys = pts.map((p) => p.y).filter(fin);
    if (!ys.length) return '<span class="nt-none">no value with a date</span>';
    const d = digitsOf(ys),
      way = M.trend.label === 'improving' ? ' up' : M.trend.label === 'declining' ? ' down' : '';
    const svg = plot(pts, holes(kept), (v) => v.toFixed(d), SMALL, { name: m.label, unit: m.unit, dot: 3, mean: M.central.mean });
    return `<div class="nt-s${way}">${svg}${off ? `<span class="nt-none">${off} with no date, not drawn</span>` : ''}</div>`;
  }
  let BLOCK = null;
  function trends() {
    const box = $('crossNightTable');
    if (!box || !BLOCK) return;
    const rows = window.ECGCross.METRICS.filter((m) => BLOCK.metrics[m.id] && BLOCK.metrics[m.id].n >= 2),
      cells = [...box.querySelectorAll('td.cn-spark')];
    /* One cell for each metric, in the order of the app. With another count, the lines of the app stay. */
    if (cells.length !== rows.length) return;
    cells.forEach((td, i) => {
      td.innerHTML = small(BLOCK, rows[i]);
    });
  }

  function tiles(kept, undated, gaps) {
    const U = window.ECGUI,
      all = kept.concat(undated),
      cover = all.map((r) => r.durMin).filter(fin),
      use = all.map((r) => r.analyzablePct).filter(fin),
      nights = new Set(kept.map((r) => nightOf(r.t0Ms))).size,
      off = gaps.reduce((s, g) => s + g.n, 0);
    const period = kept.length ? `${dateOf(nightOf(kept[0].t0Ms))} to ${dateOf(nightOf(kept[kept.length - 1].t0Ms))}` : 'no recording has a date';
    const part = (n, m, what) => (n === m ? '' : `<br>${m - n} of ${m} recordings ${what}`);
    return (
      U.ovTile(
        'cal',
        'Nights recorded',
        'Coverage',
        kept.length ? nights : '—',
        kept.length ? `of ${(nights + off).toLocaleString('en-US')}` : '',
        `${period}${undated.length ? `<br>${undated.length} with no date` : ''}`,
        ''
      ) +
      U.ovTile(
        'clock',
        'Time with beats',
        'Coverage',
        cover.length ? span(cover.reduce((s, v) => s + v, 0)) : '—',
        '',
        cover.length
          ? `from ${span(Math.min(...cover))} to ${span(Math.max(...cover))} in one recording${part(cover.length, all.length, 'hold no length')}`
          : 'unmeasured · no recording holds its length',
        ''
      ) +
      U.ovTile(
        'check',
        'Lowest usable signal',
        '% Analyzable',
        use.length ? Math.min(...use) : '—',
        '%',
        use.length ? `highest ${Math.max(...use)} %${part(use.length, all.length, 'hold no share')}` : 'unmeasured · no recording holds its share',
        ''
      )
    );
  }

  /** One row for each recording, and one row for each run of nights without a recording. */
  function table(kept, undated, gaps) {
    const head = ['Night', 'Start', 'Time with beats', ...CHARTS.map((c) => c.name)];
    const th = head
      .map(
        (h, i) =>
          `<th scope="col">${i > 1 ? window.evBadge(i > 2 ? CHARTS[i - 3].label : 'Coverage') + '<br>' : ''}${h}${i > 2 && CHARTS[i - 3].unit ? ` <small>${CHARTS[i - 3].unit}</small>` : ''}</th>`
      )
      .join('');
    /* A column has the digits of its chart. */
    const digits = CHARTS.map((c) => apart(kept.map((r) => valueOf(c, r)).filter(fin), c.digits));
    const one = (r) => {
      const d = fin(r.t0Ms) ? dateOf(nightOf(r.t0Ms)) : 'No date';
      const name = r._key == null ? d : `<button type="button" class="nb-open" data-night-key="${esc(r._key)}">${d}</button>`;
      const cells = CHARTS.map((c, i) => {
        const v = valueOf(c, r);
        const code = v == null && c.why ? c.why(r) : null;
        return `<td>${v == null ? `<span class="nt-none">no value${code ? ': ' + esc(window.ECGNight ? window.ECGNight.why(code) : code) : ''}</span>` : v.toFixed(digits[i]) + (c.note && c.note(r) ? ` <span class="nt-none">${esc(c.note(r))}</span>` : '')}</td>`;
      });
      return `<tr><th scope="row">${name}</th><td>${fin(r.t0Ms) ? new Date(r.t0Ms).toISOString().slice(11, 16) : '—'}</td><td>${fin(r.durMin) ? span(r.durMin) : '<span class="nt-none">no value</span>'}</td>${cells.join('')}</tr>`;
    };
    const body = [];
    kept.forEach((r, i) => {
      body.push(one(r));
      for (const g of gaps) if (g.after === i) body.push(`<tr class="nt-hole"><td colspan="${head.length}">${dateOf(g.a)}${g.n > 1 ? ' to ' + dateOf(g.b) : ''} · ${holeWord(g.n)}</td></tr>`);
    });
    return `<table class="hv-t nt-t"><thead><tr>${th}</tr></thead><tbody>${body.concat(undated.map(one)).join('')}</tbody></table>`;
  }

  let LIST = [],
    OPEN = null,
    wide = 0;
  /** The widths of the panels: two in a row, and one alone on a narrow page. The last one of an odd count takes the full row. */
  function widths(n, w) {
    const one = w < 700 ? w : (w - 24) / 2;
    return Array.from({ length: n }, (_, i) => Math.round(i === n - 1 && n % 2 ? w : one));
  }
  /* The rows of the card below. `wants` are names of CHARTS, so a row and its chart read one value. */
  const OWN = ['Heart rate', 'rMSSD', 'SDNN', 'DFA α1', 'Breathing rate', 'Surges per hour'];
  /** The open night beside the nights before it. Only long recordings at rest count, and one night gives one dot.
      `open` is the recording on the other pages. Without it, the newest night of the period takes its place. */
  function ownNights(kept, open) {
    const list = kept.filter(rested),
      now = (open && list.find((r) => r.t0Ms === open.t0Ms)) || (open ? null : list[list.length - 1]);
    if (!now)
      return window.DexForms.absent(
        { title: 'This night beside your earlier nights', label: 'Mean HR' },
        open && kept.some((r) => r.t0Ms === open.t0Ms) ? 'the open recording is not a night at rest' : 'the open recording is not in these dates'
      );
    const by = new Map();
    for (const r of list) {
      const k = nightOf(r.t0Ms),
        had = by.get(k);
      if (k < nightOf(now.t0Ms) && (!had || (fin(r.durSec) && !(had.durSec >= r.durSec)))) by.set(k, r);
    }
    const old = [...by.values()];
    const row = (c) => ({
      name: c.name,
      label: c.label,
      unit: c.unit,
      digits: c.digits,
      now: valueOf(c, now),
      why: 'no value in this night',
      old: old.map((r) => ({ v: valueOf(c, r), when: dateOf(nightOf(r.t0Ms)) }))
    });
    return window.DexForms.ownNights({
      count: old.length,
      rows: OWN.map((n) => CHARTS.find((c) => c.name === n)).map(row),
      cap: `This night is ${dateOf(nightOf(now.t0Ms))}. Only long recordings at rest in the dates above count.`
    });
  }
  function draw() {
    const box = $('ntCharts');
    if (!box || LIST.length < 2) return;
    const from = $('ntFrom').value,
      to = $('ntTo').value,
      pick = $('ntGroup').value;
    const { kept, undated, dated } = within(LIST, from, to),
      gaps = holes(kept);
    const cut =
      from || to
        ? `${kept.length} of ${LIST.length} recordings are in these dates` +
          (LIST.length > dated ? `, and ${LIST.length - dated} with no date ${LIST.length - dated === 1 ? 'is' : 'are'} left out` : '') +
          '. '
        : '';
    $('ntSaid').textContent =
      cut +
      'A night runs from noon to noon and has the date of its evening. In the charts below, a hatched part has no recording, and no line crosses it. More than 4 absent nights are drawn as 4. Each chart has its own scale.';
    $('ntTiles').innerHTML = tiles(kept, undated, gaps);
    const groups = [...new Set(CHARTS.map((c) => c.group))].filter((g) => !pick || g === pick);
    wide = box.clientWidth;
    const card = (g) => {
      const own = CHARTS.filter((c) => c.group === g),
        w = widths(own.length, wide > 80 ? wide - 38 : 2 * ROOM.w + 24);
      return `<div class="card"><div class="card-h">${g}${NOTES[g] ? ` <span class="st-note">${NOTES[g]}</span>` : ''}</div><div class="nt-grid">${own.map((c, i) => chart(c, kept, gaps, w[i])).join('')}</div></div>`;
    };
    box.innerHTML = kept.length ? ownNights(kept, OPEN) + groups.map(card).join('') : '<div class="card"><p class="nt-no">No recording with a date is in this period.</p></div>';
    $('ntTable').innerHTML = kept.length || undated.length ? table(kept, undated, gaps) : '';
    $('ntTableCard').hidden = !(kept.length || undated.length);
  }

  /** The recording that the other pages show. `renderOverview` calls this for each one. */
  function open(sc) {
    OPEN = sc.data;
    draw();
  }
  /** `list` is the list that the app gives to the cross-night engine. */
  function take(list) {
    LIST = (list || []).slice();
    if (!$('ntBar') || LIST.length < 2) return;
    const days = LIST.map((r) => nightOf(r.t0Ms)).filter((n) => n != null);
    for (const id of ['ntFrom', 'ntTo']) {
      $(id).min = days.length ? dateOf(days.reduce((a, b) => Math.min(a, b))) : '';
      $(id).max = days.length ? dateOf(days.reduce((a, b) => Math.max(a, b))) : '';
    }
    draw();
  }

  /** The columns that stand beside the name of the night on one width of paper. */
  const PAPER_COLS = 6;
  /** Paper cannot scroll sideways, so a wide table prints in parts, and each part names its nights again. @param {any} box */
  function fold(box) {
    const whole = box && box.querySelector('table');
    if (!whole) return;
    const count = whole.rows[0].cells.length - 1;
    if (count <= PAPER_COLS) return;
    for (let at = 0; at < count; at += PAPER_COLS) {
      const part = whole.cloneNode(true);
      for (const row of part.rows) {
        const cells = [...row.cells].slice(1);
        /* A row of absent nights is one wide cell, and it stays in each part. */
        if (cells.length !== count) row.cells[0].colSpan = Math.min(PAPER_COLS, count - at) + 1;
        else cells.forEach((c, i) => (i < at || i >= at + PAPER_COLS) && c.remove());
      }
      whole.before(part);
    }
    whole.remove();
  }

  /* The app keeps its list of recordings to itself. The page and the export both hand it to this one engine, so the
     page reads the list there. The engine gets the same list and its answer goes back unchanged. */
  function listen(cross) {
    if (!cross || typeof cross.crossNightBlock !== 'function') return;
    const engine = cross.crossNightBlock;
    cross.crossNightBlock = function (list) {
      const block = engine.apply(this, arguments);
      BLOCK = block;
      take(list);
      return block;
    };
  }
  if ($('ntBar')) {
    listen(window.ECGCross);
    for (const id of ['ntFrom', 'ntTo', 'ntGroup']) $(id).addEventListener('input', draw);
    $('ntAll').addEventListener('click', () => {
      $('ntFrom').value = $('ntTo').value = $('ntGroup').value = '';
      draw();
    });
    const can = typeof MutationObserver === 'function' && doc.body;
    /* The app writes the trend table after the engine answers. The new cells are deeper, so they start no second run. */
    if (can && $('crossNightTable')) new MutationObserver(trends).observe($('crossNightTable'), { childList: true });
    /* The page is hidden while a night loads, and it has no width until a reader opens it. */
    if (can && typeof ResizeObserver === 'function')
      new ResizeObserver(() => {
        const w = $('ntCharts').clientWidth;
        if (w && Math.abs(w - wide) > 20) draw();
      }).observe($('ntCharts'));
    /* The printed report shows all nights. The choice of the reader comes back after it. */
    let mine = null;
    window.addEventListener('beforeprint', () => {
      mine = ['ntFrom', 'ntTo', 'ntGroup'].map((id) => [id, $(id).value]);
      for (const [id] of mine) $(id).value = '';
      draw();
      fold($('ntTable'));
    });
    window.addEventListener('afterprint', () => {
      for (const [id, v] of mine || []) $(id).value = v;
      mine = null;
      draw();
    });
    /* A night in the table opens its recording, as its entry in the side bar does. */
    $('ntTable').addEventListener('click', (e) => {
      const b = e.target.closest('[data-night-key]'),
        item = b && [...doc.querySelectorAll('.rec-item')].find((n) => n.dataset.key === b.dataset.nightKey);
      if (!item) return;
      item.click();
      if (window.DexUI) window.DexUI.show('night');
    });
  }

  window.ECGNights = { PAPER_COLS, fold, CHARTS, nightOf, dateOf, within, holes, joined, axis, LONG, widths, chart, apart, digitsOf, small, trends, tiles, table, ownNights, open, take, draw, listen };
})();
