// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The Evidence page: what is known about each number. `REG` is the registries of the analyzers
// (`workbench.registries_script`), and `MON` is the monitor's own rules for the clocks and the late packets
// (`workbench.evidence_script`). This file decides the place of a fact. It holds no grade and no verdict.
const EVI = (() => {
  const { esc } = MON,
    { st, MEASURED, evOf } = WB;
  const GRADES = ['measured', 'validated', 'emerging', 'experimental', 'heuristic'];
  const num = (v, d) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;

  /* ── The registries ── */
  /** Each entry of each registry, in their order: {app, id, ...entry}. */
  const entriesOf = (reg) => Object.entries(reg).flatMap(([app, r]) => Object.entries(r).map(([id, e]) => ({ ...e, app, id })));
  const keyOf = (e) => `${e.app}/${e.id}`;
  const countOf = (all, g) => all.filter((e) => e.evidence === g).length;
  const totalHtml = (reg) =>
    `<span class="big">${entriesOf(reg).length} <small>entries in ${Object.keys(reg).length} registries</small></span><br><span class="dim sm">One metric can count more than once, because each analyzer has its own entry.</span>`;
  function gradesHtml(all) {
    const n = GRADES.map((g) => countOf(all, g)),
      most = Math.max(...n);
    return GRADES.map((g, i) => `<span>${evOf(g)}</span><div class="b"><i style="width:${((100 * n[i]) / most).toFixed(1)}%"></i></div><span class="n">${n[i]}</span>`).join('');
  }
  function appsHtml(reg) {
    const rows = Object.entries(reg).map(([app, r]) => [app, GRADES.map((g) => countOf(Object.values(r), g))]),
      most = Math.max(...rows.flatMap((r) => r[1]));
    return `<thead><tr><th>Analyzer</th>${GRADES.map((g) => `<th>${evOf(g)}</th>`).join('')}</tr></thead><tbody>${rows
      .map(
        ([app, n]) =>
          `<tr><th scope="row">${esc(app)}</th>${n.map((v) => `<td style="background:color-mix(in srgb,var(--text2) ${Math.round((42 * v) / most)}%,transparent)">${v || 'none'}</td>`).join('')}</tr>`
      )
      .join('')}</tbody>`;
  }
  const wordOf = (g) => (g === 'heuristic' ? 'rule of thumb' : g);
  const found = (all, q) => {
    const t = q.trim().toLowerCase();
    return all.filter((e) => `${e.app} ${e.label} ${e.id} ${wordOf(e.evidence)}`.toLowerCase().includes(t));
  };
  const listHtml = (rows, pick) =>
    rows
      .map(
        (e) =>
          `<tr data-m="${esc(keyOf(e))}"${keyOf(e) === pick ? ' class="sel"' : ''}><td><button type="button" tabindex="${keyOf(e) === pick ? 0 : -1}">${esc(e.label)}</button></td><td>${esc(e.app)}</td><td>${evOf(e.evidence)}</td></tr>`
      )
      .join('') || '<tr><td colspan="3">No metric has this name.</td></tr>';
  const NOT = st('none', 'not recorded in the registry');
  function oneHtml(all, e) {
    const same = all.filter((x) => x.label === e.label && x.app !== e.app).map((x) => x.app);
    const rows = [
      ['Unit', esc(e.unit) || 'no unit'],
      ['Better when', { up: 'higher', down: 'lower' }[e.goodDirection] || 'no direction'],
      ['Shown at level', esc(e.depth)],
      ['Same name in', esc([...new Set(same)].join(', ')) || 'no other registry'],
      ['Reference data', NOT],
      ['Size of the error', NOT],
      ['Persons tested', NOT]
    ];
    if (e.dormant) rows.unshift(['Value', 'not calculated yet']);
    return `<div class="t"><h2>${esc(e.label)} · ${esc(e.app)}</h2><span class="sp"></span><span>${evOf(e.evidence)}</span></div><p style="margin-bottom:8px;overflow-wrap:anywhere">${esc(e.cite)}</p><table class="facts"><tbody>${rows
      .map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`)
      .join(
        ''
      )}</tbody></table><div class="acts"><a href="/${encodeURI(`${e.app} Reference.html`)}" target="_blank" rel="noopener">Open the reference page</a><a href="/Glossary.html" target="_blank" rel="noopener">Glossary</a><a href="/Science.html" target="_blank" rel="noopener">Sources</a></div>`;
  }

  /* ── The clocks ── */
  const NONE = '<span class="dim">none</span>';
  function clockRow(d) {
    const c = MON.clockStatus(d),
      n = d.connected ? d.clock_rate_windows : null,
      rate = n == null ? '' : MON.driftChip(d),
      ppm = / ppm<\/span>$/.test(rate),
      why = c && d.device_time ? WB.chipWhy(MON.clkChip(d)) : '';
    const state = c ? st(WB.PILL[c.cls] || 'unk', esc(c.txt)) : st('none', d.connected ? 'no reading of its clock' : 'no reading: no link');
    const word = ppm ? WB.chipsOf(rate).replace('-', '−') : '';
    return `<tr><td>${esc(d.name)}</td><td>${state}${why ? `<br><span class="dim sm">${why}</span>` : ''}</td><td class="n">${ppm ? (/class="clk warn"/.test(rate) ? st('part', word) : word) : NONE}</td><td class="n">${n == null ? NONE : esc(n)}</td><td class="n">${ppm && d.clock_rate_span_s ? `${(d.clock_rate_span_s / 3600).toFixed(1)} h` : NONE}</td></tr>`;
  }
  const clocksHtml = (devices) => devices.map(clockRow).join('') || '<tr><td colspan="5">No device is set up.</td></tr>';
  /** `net` is the answer about the time servers: undefined while the page waits, and null when it did not arrive. */
  function hostHtml(h, net) {
    if (!h) return `<p>${st('unk', 'unknown')}</p>`;
    const ok = !!h.absolute_ok;
    MON.loadChrony(net);
    const vs = />[^<]* · vs ([^<]+) ([+−]\S+ \S+)<\/span>$/.exec(MON.hostClockChip(h)),
      jit = h.jitter_us;
    const rows = [
      ['Source', esc([h.stratum == null ? '' : 'S' + h.stratum, h.time_source, h.server || h.reference].filter(Boolean).join(' · ')) || 'not known'],
      ['Reason', esc(h.reason) || 'not known'],
      ['Last answer', esc(MON.agoUtc(h.last_sync_utc) || 'not known')],
      ['Jitter', jit == null ? 'not known' : `<span class="mono">${esc(jit >= 1000 ? (jit / 1000).toFixed(1) + ' ms' : jit + ' µs')}</span> ${MEASURED}`],
      ['Error of its rate', h.chrony_skew_ppm == null ? 'not known' : `<span class="mono">±${esc(h.chrony_skew_ppm)} ppm</span> ${MEASURED}`],
      ['Network clock minus box', vs ? `<span class="mono">${vs[2]}</span> ${MEASURED}<br><span class="dim sm">server ${vs[1]}</span>` : net === undefined ? 'the page reads it' : 'not known']
    ];
    return `<p>${st(ok ? 'ok' : 'part', `<b style="font-size:20px">${ok ? 'sourced' : 'unsourced'}</b>`)}</p><table class="facts" style="margin-top:8px"><tbody>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</tbody></table>`;
  }

  /* ── The late packets ── */
  const rank = (k) => (k.control ? 2 : k.standsOut == null ? 3 : k.standsOut ? 0 : 1);
  const share = (k) => (k.extraShare == null ? -1 : k.extraShare);
  const kindsOf = (t) => [...t.kinds].sort((a, b) => rank(a) - rank(b) || share(b) - share(a));
  const nameOf = (k) => k.label + (k.control ? ' (the control)' : '');
  function kindsChart(t, W) {
    const rows = kindsOf(t),
      nar = W < 620,
      L = nar ? 0 : 285,
      lh = nar ? 42 : 27,
      most = Math.max(1, ...rows.filter((k) => k.standsOut != null).flatMap((k) => [k.nearLate, k.chance])),
      X = (v) => L + (v / most) * (W - L - 56);
    return `<svg viewBox="0 0 ${W} ${rows.length * lh}" height="${rows.length * lh}" role="img" aria-label="Late seconds beside each row, and by chance. The table below has the same figures.">${rows
      .map((k, i) => {
        const y = i * lh,
          by = nar ? y + 20 : y + 6,
          name = `<text class="l" x="0" y="${nar ? y + 14 : y + 18}"${k.standsOut ? ' style="font-weight:700"' : ''}>${esc(nameOf(k))}</text>`;
        if (k.standsOut == null) return `${name}<text x="${L}" y="${by + 12}">not judged: ${esc(k.reason)}</text>`;
        const c = X(k.chance).toFixed(1);
        return `${name}<rect x="${L}" y="${by}" width="${(X(k.nearLate) - L).toFixed(1)}" height="14" rx="2" fill="var(--sig)" opacity="${k.standsOut ? 1 : 0.45}"/><line x1="${c}" x2="${c}" y1="${by - 3}" y2="${by + 17}" stroke="var(--text)" stroke-width="2"/><text x="${(Math.max(X(k.nearLate), X(k.chance)) + 7).toFixed(1)}" y="${by + 12}">${k.nearLate}</text>`;
      })
      .join('')}</svg>`;
  }
  function kindsHtml(t, W) {
    const r = t.rules,
      n = t.nights.length;
    return (
      `<p style="font-size:15px;margin-bottom:8px">${esc(MON.nTmSay(t))}</p><div class="plot">${kindsChart(t, W)}</div>` +
      '<div class="leg"><span><svg viewBox="0 0 16 12" aria-hidden="true"><rect y="2" width="16" height="8" fill="var(--sig)"/></svg>late seconds beside this row</span><span><svg viewBox="0 0 16 12" aria-hidden="true"><path d="M8 0V12" stroke="var(--text)" stroke-width="2"/></svg>what chance gives</span></div>' +
      `<p class="note">The share is the late seconds above chance, divided by all late seconds. Company is not cause. The box judges ${t.kinds.length} rows over ${n} night folder${n === 1 ? '' : 's'} with ${Math.round(t.liveSeconds / 3600)} h of sensor data. A row needs ${esc(r.minEvents)} events.</p>` +
      `<details style="margin-top:10px"><summary>The rows as a table</summary><div class="tw"><table><thead><tr><th>What happened</th><th>Answer</th><th class="n">Share</th><th class="n">Late seconds</th><th class="n">By chance</th><th class="n">Times</th></tr></thead><tbody>${kindsOf(
        t
      )
        .map(
          (k) =>
            `<tr><td>${esc(nameOf(k))}</td><td>${evOf(t.evidence)} ${esc(MON.nTmAnswer(k))}</td><td class="n">${k.extraShare == null || k.extraShare <= 0 ? NONE : `${(100 * k.extraShare).toFixed(1)} %`}</td><td class="n">${k.standsOut == null ? NONE : k.nearLate}</td><td class="n">${k.chance == null ? NONE : Math.round(k.chance)}</td><td class="n">${k.events}</td></tr>`
        )
        .join(
          ''
        )}</tbody></table></div><p class="note">A packet is late when it is among the slowest ${100 * r.lateShare} % of its stream. “Beside” means from ${esc(r.beforeS)} s before the work to ${esc(r.afterS)} s after it. Chance moves the same work around the same nights, ${r.turns.toLocaleString('en-US')} times. A signal is weak in the weakest ${100 * r.weakShare} % of the minutes of its sensor.</p></details>`
    );
  }
  function pairsHtml(t) {
    const X = (v) => 100 + 100 * v;
    return (
      t.pairs
        .map((p) => {
          const has = p.r != null,
            say = has ? (p.together ? 'a weaker signal goes with more delay' : 'no clear link') : `not judged: ${p.reason}`;
          const pic = has
            ? `<svg viewBox="0 0 200 18" preserveAspectRatio="none" aria-hidden="true"><line x1="0" x2="200" y1="9" y2="9" stroke="var(--border2)"/><rect x="${X(p.chance[0]).toFixed(1)}" y="2" width="${(X(p.chance[1]) - X(p.chance[0])).toFixed(1)}" height="14" fill="var(--st-unk)" opacity=".4"/><rect x="${Math.min(100, X(p.r)).toFixed(1)}" y="5" width="${Math.abs(100 * p.r).toFixed(1)}" height="8" fill="var(--sig)"/></svg>`
            : '';
          return `<div class="pr"><b>${esc(p.name)}</b> ${has ? `<span class="mono">${num(p.r, 2)}</span> ${evOf(t.evidence)}` : ''}${pic}<span class="dim sm">${esc(say)}${has ? `. Chance gives ${num(p.chance[0], 2)} to ${num(p.chance[1], 2)}` : ''}, ${esc(p.minutes)} minutes</span></div>`;
        })
        .join('') || `<p>${st('none', 'No sensor gives a signal and a delay yet.')}</p>`
    );
  }

  /* ── The studies and the gates ── */
  // A page without an address is not on the box: a link would answer "not found".
  const MADE = 'made-up group',
    OWN = 'recordings that you select';
  const STUDIES = [
    ['ODI-4 against AHI', 'How far do oxygen dips differ from breathing events?', MADE, 'odi-bias-analysis.html'],
    ['rMSSD in three ways', 'Do three analyzers give the same variability?', MADE, 'qrs-equiv-analysis.html'],
    ['Beats found during apnea', 'How many beats does each method miss?', MADE, 'qrs-yield-analysis.html'],
    ['Breathing from the chest sensor', 'Does it agree with the CPAP flow?', OWN, 'resp-acc-analysis.html'],
    ['Noise with no reference', 'What can three sensors say about each other?', `stored results, and ${OWN}`, 'sigma-no-reference-analysis.html'],
    ['How many windows are necessary', 'When is the noise figure stable?', 'simulation, with recordings beside it', 'sensor-trio-power-analysis.html'],
    ['How many nights are necessary', 'When does a figure repeat from night to night?', MADE, 'nights-icc-analysis.html'],
    ['Age and apnea in variability', 'Which effect hides the other?', MADE, 'hrv-confound-analysis.html'],
    ['Glucose and night variability', 'Do they move together?', MADE, 'cgm-hrv-coupling-analysis.html'],
    ['Start of a treatment', 'Does the method find the night of the change?', MADE, 'treatment-response-analysis.html'],
    ['PpgDex against ECG', 'Do pulse beats agree with heart beats?', OWN, ''],
    ['PpgDex: fidelity and fusion', 'Notes on the method', 'notes, no test', '']
  ];
  const AWAY = st('none', 'not on this box');
  const GATES = [
    ['Provenance', 'The code of each page is the code on record.', AWAY],
    ['No network', 'No page asks the network for data.', AWAY],
    ['Test suite', 'The calculations give the known answers.', AWAY],
    ['Comparison with the record', 'A new run gives the same result as the stored run.', st('none', 'command line, no page yet')],
    ['Code identity', 'Each page has two fingerprints: all code, and calculation only.', 'in the record of each analyzer']
  ];
  const row = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  const studiesHtml = () => STUDIES.map(([name, asks, data, to]) => row([to ? `<a href="/${encodeURI(to)}" target="_blank" rel="noopener">${name}</a>` : `${name}<br>${AWAY}`, asks, data])).join('');
  const gatesHtml = () => GATES.map(row).join('');

  const ERR_MS = 10000,
    OLD_MS = 300000;
  function start() {
    let all = [],
      pick = '',
      t = null,
      net,
      age = 0,
      busy = false,
      late = 0;
    const { $, put, get, fail, run, state } = WB.shell({ draw: drawClocks, own: 'The grades below come from the registries, and they stay.' });
    const land = WB.lander();
    function drawClocks(s) {
      $('hostTime').textContent = (s.host_time || '').replace('T', ' ');
      put('ct', clocksHtml(s.devices));
      put('hc', hostHtml(s.host_clock, net));
    }
    const rowsNow = () => [...document.querySelectorAll('[data-m]')];
    /** One metric. The list stays as it is, so its place and the focus stay too. */
    function show(key) {
      const e = all.find((x) => keyOf(x) === key);
      if (!e) return false;
      pick = key;
      put('one', oneHtml(all, e));
      for (const r of rowsNow()) {
        r.className = r.dataset.m === key ? 'sel' : '';
        r.querySelector('button').tabIndex = r.dataset.m === key ? 0 : -1;
      }
      return true;
    }
    /** The person chose a metric: the address names it too, so a copied link opens the same one. */
    function choose(key) {
      show(key);
      history.replaceState(null, '', '#/' + key);
    }
    function drawList() {
      const rows = found(all, $('q').value);
      // The keyboard needs one row to start from.
      put('mt', listHtml(rows, rows.some((e) => keyOf(e) === pick) ? pick : rows.length ? keyOf(rows[0]) : ''));
      put('mc', `${rows.length} of ${all.length} entries.`);
      const r = rowsNow().find((x) => x.dataset.m === pick);
      $('ml').scrollTop = r ? r.offsetTop - 60 : 0;
    }
    function drawMetrics() {
      if (typeof REG === 'undefined') {
        put('regMsg', '<div class="msg err"><b>The registries did not arrive</b>The page shows no grade, because it holds none of its own. Load the page again.</div>');
        return;
      }
      all = entriesOf(REG);
      put('total', totalHtml(REG));
      put('gr', gradesHtml(all));
      put('dt', appsHtml(REG));
      $('metrics').hidden = false;
      fromAddress() || show(keyOf(all[0]));
      drawList();
    }
    /** `#/OxyDex/odi4` names one metric. A damaged address names none. */
    function fromAddress() {
      try {
        if (!location.hash.startsWith('#/') || !show(decodeURIComponent(location.hash.slice(2)))) return false;
        $('one').scrollIntoView({ block: 'nearest' });
        return true;
      } catch {
        return false;
      }
    }
    function drawTiming() {
      put('kd', kindsHtml(t, Math.max(300, $('kd').clientWidth - 24)));
    }
    async function load() {
      if (busy) return;
      busy = true;
      clearTimeout(late);
      age = Date.now();
      let again = false;
      // One request at a time: the box records while it answers.
      try {
        t = await get('/api/timing');
        if (t.error) throw new Error(t.error);
        put('c2', evOf(t.evidence));
        drawTiming();
        put('pr', pairsHtml(t));
      } catch (e) {
        t = null;
        put('c2', '');
        again = !!e.net && !/^status 4/.test(e.message);
        for (const id of ['kd', 'pr'])
          if (/^status 404$/.test(e.message)) put(id, `<p>${st('none', 'No timing yet: the daily job did not write it.')}</p>`);
          else fail(id, 'The timing')(e);
      }
      try {
        net = (await get('/api/clock')).chrony || null;
      } catch {
        net = null;
        again = true;
      }
      if (state()) drawClocks(state());
      land();
      busy = false;
      if (again && !document.hidden) late = setTimeout(load, ERR_MS);
    }

    put('c1', MEASURED);
    put('sd', studiesHtml());
    put('gt', gatesHtml());
    drawMetrics();
    land();
    $('q').oninput = drawList;
    $('mt').onclick = (ev) => {
      const r = ev.target.closest('[data-m]');
      if (!r) return;
      choose(r.dataset.m);
      // On a phone the facts stand below the list.
      $('one').scrollIntoView({ block: 'nearest' });
    };
    $('mt').onkeydown = (ev) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[ev.key],
        rows = rowsNow(),
        r = step && rows[rows.indexOf(ev.target.closest('[data-m]')) + step];
      if (!r) return;
      ev.preventDefault();
      choose(r.dataset.m);
      r.querySelector('button').focus();
    };
    addEventListener('hashchange', fromAddress);
    addEventListener('resize', () => t && drawTiming());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTimeout(late);
      else if (!t || Date.now() - age > OLD_MS) load();
    });
    run();
    load();
  }
  return { GRADES, STUDIES, GATES, entriesOf, totalHtml, gradesHtml, appsHtml, found, listHtml, oneHtml, clocksHtml, hostHtml, kindsOf, kindsHtml, pairsHtml, studiesHtml, gatesHtml, start };
})();
if (document.getElementById && document.body.dataset.page === 'evidence') EVI.start();
