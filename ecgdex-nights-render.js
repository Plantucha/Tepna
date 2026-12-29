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
    { group: 'Heart rate and HRV', name: 'Heart rate', label: 'Mean HR', unit: 'bpm', digits: 1, get: (r) => r.dispHr },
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
  function axis(kept, gaps) {
    const first = nightOf(kept[0].t0Ms),
      last = nightOf(kept[kept.length - 1].t0Ms) + 1;
    const at = (x) => x - first - gaps.reduce((s, g) => s + (g.n > LONG && x > g.a ? Math.min(1, (x - g.a) / g.n) * (g.n - LONG) : 0), 0);
    return { at, total: at(last) };
  }

  const W = 400,
    H = 150,
    P = { l: 46, r: 14, t: 12, b: 26 };
  function chart(c, kept, gaps) {
    const pts = kept.map((r) => ({ night: nightOf(r.t0Ms), x: r.t0Ms / DAY - 0.5, y: valueOf(c, r), r }));
    const ys = pts.map((p) => p.y).filter(fin);
    if (!ys.length) return `<div class="nt-c"><div class="mini-h">${window.evBadge(c.label)}${c.name}</div><p class="nt-no">No recording in this period holds a value.</p></div>`;
    const first = pts[0].night,
      last = pts[pts.length - 1].night,
      ax = axis(kept, gaps);
    let lo = Math.min(...ys),
      hi = Math.max(...ys);
    const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.05 || 1;
    lo -= pad;
    hi += pad;
    const sx = (x) => P.l + (ax.at(x) / ax.total) * (W - P.l - P.r),
      sy = (y) => P.t + (1 - (y - lo) / (hi - lo)) * (H - P.t - P.b);
    const f = (v) => v.toFixed(c.digits);
    const band = gaps
      .map((g) => {
        const x = sx(g.a),
          w = Math.max(1, sx(g.b + 1) - x),
          say = g.n > LONG ? `<text class="nt-n" x="${(x + w / 2).toFixed(1)}" y="${H - P.b - 8}" text-anchor="middle">${g.n.toLocaleString('en-US')} nights</text>` : '';
        return `<rect class="nt-gap" x="${x.toFixed(1)}" y="${P.t}" width="${w.toFixed(1)}" height="${H - P.t - P.b}"><title>${holeWord(g.n)}</title></rect>${w > 60 ? say : ''}`;
      })
      .join('');
    const none = pts
      .filter((p) => !fin(p.y))
      .map((p) => `<path class="nt-x" d="M${(sx(p.x) - 4).toFixed(1)} ${H - P.b - 9}l8 8m0 -8l-8 8"><title>${dateOf(p.night)}: no value</title></path>`)
      .join('');
    const line = joined(pts)
      .map(([a, b]) => `<path class="nt-l" d="M${sx(a.x).toFixed(1)} ${sy(a.y).toFixed(1)}L${sx(b.x).toFixed(1)} ${sy(b.y).toFixed(1)}"/>`)
      .join('');
    const dots = pts
      .filter((p) => fin(p.y))
      .map((p) => `<circle class="nt-d" cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="4"><title>${dateOf(p.night)}: ${f(p.y)} ${c.unit}</title></circle>`)
      .join('');
    const top = Math.max(...ys),
      low = Math.min(...ys);
    const yText = [...new Set([top, low])].map((v) => `<text x="${P.l - 7}" y="${(sy(v) + 4).toFixed(1)}" text-anchor="end">${f(v)}</text>`).join('');
    const a = dateOf(first),
      z = dateOf(last);
    const xText = `<text x="${P.l}" y="${H - 7}">${a}</text>` + (a === z ? '' : `<text x="${W - P.r}" y="${H - 7}" text-anchor="end">${z}</text>`);
    const end = [...pts].reverse().find((p) => fin(p.y));
    const now = `<b>${f(end.y)}</b>${c.unit ? ' ' + c.unit : ''} <span>on ${dateOf(end.night)}</span>`;
    const said = `${c.name}: ${ys.length} of ${pts.length} recordings hold a value, from ${f(low)} to ${f(top)} ${c.unit}`;
    return `<div class="nt-c"><div class="mini-h">${window.evBadge(c.label)}${c.name}</div><div class="nt-now">${now}</div><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(said.trim())}">${band}<path class="nt-ax" d="M${P.l} ${H - P.b}H${W - P.r}"/>${line}${dots}${none}${yText}${xText}</svg></div>`;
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
    const one = (r) => {
      const d = fin(r.t0Ms) ? dateOf(nightOf(r.t0Ms)) : 'No date';
      const name = r._key == null ? d : `<button type="button" class="nb-open" data-night-key="${esc(r._key)}">${d}</button>`;
      const cells = CHARTS.map((c) => {
        const v = valueOf(c, r);
        return `<td>${v == null ? '<span class="nt-none">no value</span>' : v.toFixed(c.digits)}</td>`;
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

  let LIST = [];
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
    $('ntSaid').textContent = cut + 'A night runs from noon to noon. A hatched part has no recording, and no line crosses it. More than 4 absent nights are drawn as 4.';
    $('ntTiles').innerHTML = tiles(kept, undated, gaps);
    const groups = [...new Set(CHARTS.map((c) => c.group))].filter((g) => !pick || g === pick);
    box.innerHTML = kept.length
      ? groups
          .map(
            (g) =>
              `<div class="card"><div class="card-h">${g}</div><div class="nt-grid">${CHARTS.filter((c) => c.group === g)
                .map((c) => chart(c, kept, gaps))
                .join('')}</div></div>`
          )
          .join('')
      : '<div class="card"><p class="nt-no">No recording with a date is in this period.</p></div>';
    $('ntTable').innerHTML = kept.length || undated.length ? table(kept, undated, gaps) : '';
    $('ntTableCard').hidden = !(kept.length || undated.length);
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

  /* The app keeps its list of recordings to itself. The page and the export both hand it to this one engine, so the
     page reads the list there. The engine gets the same list and its answer goes back unchanged. */
  function listen(cross) {
    if (!cross || typeof cross.crossNightBlock !== 'function') return;
    const engine = cross.crossNightBlock;
    cross.crossNightBlock = function (list) {
      const block = engine.apply(this, arguments);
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
    /* A night in the table opens its recording, as its entry in the side bar does. */
    $('ntTable').addEventListener('click', (e) => {
      const b = e.target.closest('[data-night-key]'),
        item = b && [...doc.querySelectorAll('.rec-item')].find((n) => n.dataset.key === b.dataset.nightKey);
      if (!item) return;
      item.click();
      if (window.DexUI) window.DexUI.show('night');
    });
  }

  window.ECGNights = { CHARTS, nightOf, dateOf, within, holes, joined, axis, LONG, chart, tiles, table, take, draw, listen };
})();
