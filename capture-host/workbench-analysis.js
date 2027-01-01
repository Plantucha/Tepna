// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The Analysis page: what a recording shows. `MON` is the monitor's own Nights view and its trends
// (`workbench.analysis_script`). Which analyzer a night opens, with which files, and each figure of a trend come from
// there, so the two pages agree. This file decides the place of a fact and never its verdict.
const ANA = (() => {
  const { esc } = MON,
    { st, MEASURED, evOf } = WB;
  // One line of the picture for each input. `keys` are the streams that carry its times, the first one that exists.
  // The AirSense and a CGM have no stream on the box, so the page does not know their times. A line with `near` is drawn
  // only in a night that holds its file, and `near` is its short name on a narrow page. The headband writes one file for
  // its brain waves and its light signal: EEGDex reads the first, and each other page reads the second.
  const LANES = [
    { k: 'ECG', dev: 'H10', node: 'ECGDex', re: /Polar_H10_.*_ECG\.txt$/, name: /h10/i, keys: ['ecg'] },
    { k: 'RR', dev: 'H10', node: 'PulseDex', re: /Polar_H10_.*_RR\.txt$/, name: /h10/i, keys: ['rr', 'hr'] },
    { k: 'RR', dev: 'Verity', node: 'PulseDex', re: /Polar_VeritySense_.*_PPI\.txt$/, name: /verity/i, keys: ['ppi'], near: 'arm' },
    { k: 'Motion', dev: 'H10', node: 'MotionDex', re: /Polar_H10_.*_ACC\.txt$/, name: /h10/i, keys: ['acc'] },
    { k: 'Motion', dev: 'Verity', node: 'MotionDex', re: /Polar_VeritySense_.*_ACC\.txt$/, name: /verity/i, keys: ['acc'], near: 'arm' },
    { k: 'Motion', dev: 'O2Ring', node: 'MotionDex', re: /Wellue_O2Ring.*_ACCRAW\.txt$/, name: /ring/i, keys: ['acc'], near: 'ring' },
    { k: 'PPG', dev: 'Verity', node: 'PPGDex', re: /Polar_VeritySense_.*_PPG\.txt$/, name: /verity/i, keys: ['ppg'] },
    { k: 'PPG', dev: 'O2Ring', node: 'PPGDex', re: /Wellue_O2Ring.*_PPG(2W)?\.txt$/, name: /ring/i, keys: ['ppg'], near: 'ring' },
    { k: 'PPG', dev: 'Muse', node: 'PPGDex', re: /Muse_.*_RAW\.txt$/, name: /muse/i, keys: ['eeg'], near: 'head', by: (node) => node !== 'EEGDex' },
    { k: 'SpO₂', dev: 'O2Ring', node: 'OxyDex', re: /Wellue_O2Ring.*_SPO2\.csv$/, name: /ring/i, keys: ['spo2'] },
    { k: 'CPAP', dev: 'AirSense', node: 'CPAPDex', re: /\.edf$/i, keys: [] },
    { k: 'EEG', dev: 'Muse', node: 'EEGDex', re: /Muse_.*_RAW\.txt$/, name: /muse/i, keys: ['eeg'], by: (node) => node === 'EEGDex' },
    { k: 'Glucose', dev: 'CGM', node: 'GlucoDex', re: /./, keys: [] }
  ];
  const APPS = [
    ['ECGDex', 'heart beats, rhythm, variability', 'ECG'],
    ['PulseDex', 'variability from beat intervals', 'RR'],
    ['PPGDex', 'pulse wave', 'PPG'],
    ['OxyDex', 'oxygen and its dips', 'SpO₂'],
    ['CPAPDex', 'pressure, leak, events', 'CPAP'],
    ['MotionDex', 'position and movement', 'Motion'],
    ['EEGDex', 'brain waves', 'EEG'],
    ['HRVDex', 'reads a Welltory file or an export of ECGDex', ''],
    ['GlucoDex', 'has no way in from a night yet', '']
  ];
  const FUSED = {
    Integrator: 'opens OverDex, which reads the raw files',
    'Corner hat': 'noise of the sensors, no reference',
    'Hat fused': 'classic beside fused',
    PAT: 'time from heart beat to pulse',
    'PAT fused': 'classic beside fused',
    'Event response': 'what follows a breathing event',
    'Mask leak': 'oxygen during a high leak',
    'Breathing rate': 'rate from each source',
    Clocks: 'how the sensor clocks agree'
  };
  const nameOf = (node) => (node === 'PPGDex' ? 'PpgDex' : node);
  const filesOf = (n, node) => (n[node] && Array.isArray(n[node].files) ? n[node].files.filter((f) => typeof f === 'string') : []);
  const holds = (n, l) => filesOf(n, l.node).some((f) => l.re.test(f));
  const lanesOf = (n) => LANES.filter((l) => !l.near || holds(n, l));

  /** The files that a click hands over, from the rule of the monitor. */
  const filesFor = (n, node) => MON.nightFiles(n, node, MON.pickRecording(n).rec).files;

  /** Why the monitor opens nothing from this row, whatever the analyzer is. */
  function blocked(n) {
    if (MON.nIsErr(n)) return ['unk', MON.nWaits(n) || 'not indexed', `The box did not read this night (${MON.nWaits(n) || n.error}).`];
    const pick = MON.pickRecording(n);
    return pick.ambiguous ? ['unk', 'no recording of its own', `The files of this night belong to ${pick.others.join(' and ')}. Open that night.`] : null;
  }
  /** One analyzer as a card: {id, name, text, open, k, word, why, node, view}. */
  function appCard(n, [node, text, needs]) {
    const v = n[node],
      has = filesOf(n, node).length > 0,
      stop = blocked(n);
    const card = { id: node, name: nameOf(node), text, node, view: '', open: !stop && has && !!v.loadable };
    if (card.open) return { ...card, k: 'ok', word: 'opens with this night', why: '' };
    if (stop && needs) return { ...card, k: stop[0], word: stop[1], why: stop[2] };
    if (!needs) return { ...card, k: 'none', word: 'needs a different input', why: has ? cap(MON.NIGHT_WHY_NOT[node] || '') : '' };
    const wait = MON.nWaits(n);
    return { ...card, k: wait ? 'unk' : 'none', word: wait || `needs ${needs}`, why: '' };
  }
  const cap = (t) => t.slice(0, 1).toUpperCase() + t.slice(1);
  /** One fused page as a card, from the cell that the monitor draws for it. */
  function fusedCard(n, f) {
    const h = MON.nFusCell(n, f),
      m = /<i class="ng (\w+)">/.exec(h),
      sub = /class="sub">([^<]*)</.exec(h),
      stop = blocked(n);
    if (!m || !sub) throw new Error('a cell of the monitor has a new shape');
    const card = { id: f.name, name: f.name, text: FUSED[f.name] || f.sub, node: f.node, view: f.view || '', open: !stop && h.includes('<button') };
    if (stop) return { ...card, k: stop[0], word: stop[1], why: stop[2] };
    // The text of a cell is already escaped, and a card escapes its own.
    const say = sub[1].replace(/&amp;/g, '&');
    if (card.open) return { ...card, k: 'ok', word: 'opens with this night', why: '', note: f.sites || f.rec ? say : '' };
    const wait = MON.nWaits(n);
    return { ...card, k: wait ? 'unk' : 'none', word: wait || say.replace(/^no (?!inputs)/, 'needs '), why: '' };
  }
  const cardsOf = (n) => [APPS.map((a) => appCard(n, a)), MON.NIGHT_FUSED.map((f) => fusedCard(n, f))];
  const cardHtml = (c, pick) =>
    `<button type="button" class="ac" data-card="${esc(c.id)}" aria-pressed="${c.id === pick}"><b>${esc(c.name)}</b>${st(c.k, esc(c.word))}<small>${esc(c.text)}</small>${c.note ? `<small>${esc(c.note)}</small>` : ''}</button>`;

  /** The lines that a card reads. A card that does not open reads none. */
  function readsOf(n, c) {
    if (!c.open) return [];
    const files = filesFor(n, c.node);
    return lanesOf(n).filter((l) => l.k !== 'Glucose' && (!l.by || l.by(c.node)) && files.some((f) => l.re.test(f)));
  }
  const laneName = (l, all) => (all.filter((x) => x.k === l.k).length > 1 ? `${l.k} of the ${l.dev}` : l.k);
  function sayHtml(n, c) {
    if (!c) return 'Select an analyzer. The picture then shows the inputs that it reads.';
    const name = `<b>${esc(c.name)}</b>`;
    if (!c.open) return `${name}: ${esc(c.word)}. ${c.why ? esc(c.why) + (/[.]$/.test(c.why) ? ' ' : '. ') : ''}It cannot open with this night.`;
    const reads = readsOf(n, c),
      all = lanesOf(n);
    const files = filesFor(n, c.node),
      logs = files.length > 0 && files.every((f) => /_(PMDARRIVAL|CLOCK)\.csv$/.test(f));
    const what = reads.length ? `reads ${reads.map((l) => esc(laneName(l, all))).join(', ')}.` : `reads ${logs ? 'the log of the packets' : 'a file'} that has no line here.`;
    return `${name} ${what} <button type="button" data-open="${esc(c.id)}">Open in a new window</button>`;
  }

  /* ── The picture of the inputs ── */
  /** The parts of one line: [[from, to] as shares of the night], or null when the page does not know the times. */
  function partsOf(tl, l) {
    for (const key of l.keys)
      for (const d of (tl && tl.devices) || []) {
        const x = l.name.test(d.name) && d.streams && d.streams[key],
          s = x && x.states;
        if (!s || !s.length) continue;
        const out = [];
        s.forEach((a, i) => {
          if (a !== 'captured' && a !== 'degraded') return;
          const last = out[out.length - 1];
          if (last && last[1] === i) last[1] = i + 1;
          else out.push([i, i + 1]);
        });
        return out.map((p) => p.map((i) => i / s.length));
      }
    return null;
  }
  /** `tl` is the answer of the box, null while the page waits for it, and false when it did not arrive. */
  function inputsHtml(n, tl, W, reads) {
    const all = lanesOf(n),
      narrow = W < 500,
      L = narrow ? 74 : 130,
      lh = narrow ? 21 : 23,
      H = all.length * lh + 18,
      span = tl && tl.t1 > tl.t0 ? tl.t1 - tl.t0 : 0,
      shift = span ? WB.shiftOf(tl) : null;
    const X = (q) => L + q * (W - L - 4);
    let g = '';
    if (shift != null) {
      const hm = WB.clockOf(shift),
        step = [900, 1800, 3600, 7200, 14400].find((k) => span / k <= (W - L) / 60) || 28800;
      for (let t = Math.ceil((tl.t0 - shift) / step) * step + shift; t <= tl.t1; t += step) {
        const x = X((t - tl.t0) / span);
        g += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="0" y2="${H - 18}" stroke="var(--border)"/><text x="${Math.min(x, W - 18).toFixed(1)}" y="${H - 4}" text-anchor="middle">${hm(t)}</text>`;
      }
    }
    const say = [];
    all.forEach((l, i) => {
      const y = i * lh,
        parts = span ? partsOf(tl, l) : null,
        here = holds(n, l),
        wide = X(1) - X(0);
      const word =
        parts && parts.length
          ? 'recorded'
          : here
            ? tl === null && l.keys.length
              ? 'recorded, the page reads the times'
              : 'recorded, times not known'
            : MON.nIsErr(n)
              ? 'not read yet'
              : MON.nNone(n, 'no data');
      say.push(`${l.k} ${l.dev}: ${word}`);
      const body =
        here && !(parts && parts.length)
          ? `<rect x="${X(0)}" y="${y + 3}" width="${wide}" height="${lh - 8}" rx="2" fill="none" stroke="var(--sig)" stroke-dasharray="4 3"/><text x="${X(0) + 8}" y="${y + 15}">${tl === null && l.keys.length ? '…' : 'times not known'}</text>`
          : `<rect x="${X(0)}" y="${y + 3}" width="${wide}" height="${lh - 8}" fill="url(#hatch)" opacity=".6"/>${(parts || []).map(([a, b]) => `<rect x="${X(a).toFixed(1)}" y="${y + 3}" width="${Math.max(1, X(b) - X(a)).toFixed(1)}" height="${lh - 8}" rx="2" fill="var(--sig)"/>`).join('')}`;
      g += `<g opacity="${!reads || reads.includes(l) ? 1 : 0.25}"><title>${esc(say[i])}</title><text class="l" x="0" y="${y + 15}">${l.k}${narrow ? (l.near ? ` ${l.near}` : '') : ` <tspan fill="var(--text3)">${l.dev}</tspan>`}</text>${body}</g>`;
    });
    const no =
      tl === null || shift != null
        ? ''
        : `<p class="note">${st('unk', tl === false ? 'The times did not arrive. The page shows only which inputs the night holds.' : 'The box gives no clock time for this night.')}</p>`;
    return `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Inputs of the night ${esc(n.night)}. ${esc(say.join('. '))}">${g}</svg>${no}`;
  }

  /* ── The trends ── */
  function trendHtml(t) {
    const cut = MON.nTrHtml(t).split('<section>').slice(1);
    if (cut.length !== t.figures.length) throw new Error('the trends of the monitor have a new shape');
    return t.figures
      .map((f, i) => {
        const more = /<details>[\s\S]*<\/details>/.exec(cut[i]);
        if (!more) throw new Error('the trends of the monitor have a new shape');
        const v = f.recent.after,
          [num, ...unit] = MON.nTrFmt(v, f.unit).split(' ');
        const now = v == null ? '<span class="big dim">no figure</span>' : `<span class="big">${esc(num)} <small>${esc(unit.join(' '))}</small></span>`;
        return `<section class="pane"><div class="t"><h2>${esc(f.label)}</h2></div><div>${now} ${evOf(f.evidence)}<br><span class="dim sm">from ${esc(f.source)}${v == null ? '' : ', last 28 days'}</span></div><div class="plot">${MON.nTrChart(f) || `<p>${st('none', 'No week has a figure.')}</p>`}</div><p>${esc(MON.nTrSay(f))}</p>${more[0]}</section>`;
      })
      .join('');
  }
  const ruleText = (r) =>
    `Each point is one week: the median night, or the share of solid nights. The bar behind it goes from the lowest to the highest night. A night shorter than ${esc(r.minHours)} h is left out. A change does not show its cause. Each text compares the last ${esc(r.spanDays)} days with the ${esc(r.spanDays)} days before. Each side needs ${esc(r.minNights)} nights or more.`;
  function cpapHtml(t) {
    const c = t.cpap;
    if (!c.changes || !c.changes.length)
      return `<p>${esc(MON.nTrSettings(t))}</p><p class="dim">If a setting changes, this place shows each trend before and after that day. It needs ${esc(t.rules.minNights)} nights on each side.</p>`;
    return c.changes
      .map(
        (k) =>
          `<h3 class="h3"><span class="mono">${esc(k.date)}</span> ${esc(k.keys.join(', '))}</h3><div class="tw"><table><thead><tr><th>Trend</th><th class="n">Before</th><th class="n">After</th><th>Result</th></tr></thead><tbody>${t.figures
            .map((f) => {
              const x = k.figures[f.key],
                name = `<td>${evOf(f.evidence)}<br>${esc(f.label)}</td>`;
              return x.moved == null
                ? `<tr>${name}<td colspan="3">${st('none', `not compared, ${esc(x.reason)}`)}</td></tr>`
                : `<tr>${name}<td class="n">${esc(MON.nTrFmt(x.before, f.unit))}</td><td class="n">${esc(MON.nTrFmt(x.after, f.unit))}</td><td>${x.moved ? 'changed' : 'no clear change'}</td></tr>`;
            })
            .join('')}</tbody></table></div>`
      )
      .join('');
  }

  /* ── 31 nights in one result ── */
  const STITCHED = [
    ['3corner', 'Corner hat, classic'],
    ['3corner_fused', 'Corner hat, fused'],
    ['pat_h10_verity', 'PAT, H10 to Verity'],
    ['pat_h10_o2ring', 'PAT, H10 to O2Ring'],
    ['pat_verity_o2ring', 'PAT, Verity to O2Ring'],
    ['pat_fused', 'PAT, fused']
  ];
  const utc = (t) => (typeof t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(t) ? `${t.slice(0, 16).replace('T', ' ')} UTC` : 'an unknown time');
  /** What the last run of one tool did. An old result is never the result of a run that gave none. */
  function runHtml(r) {
    if (r === undefined) return st('unk', 'reading');
    if (r.fault) return /^status 404$/.test(r.fault) ? st('none', 'no run is recorded') : st('unk', `no answer (${esc(r.fault)})`);
    if (r.outcome === 'ok') return st('ok', utc(r.at));
    const old = r.resultAt ? `The result on its page is from ${utc(r.resultAt)}.` : 'There is no result.';
    return `${st(r.outcome === 'refused' ? 'part' : 'low', `${utc(r.at)}, ${r.outcome === 'refused' ? 'refused' : 'no result'}`)}<br><span class="dim sm">${esc(r.reason || 'no reason is recorded')}. ${old}</span>`;
  }
  const stitchHtml = (runs) =>
    STITCHED.map(
      ([k, name]) => `<tr><td>${name}</td><td>${runHtml(runs[k])}</td><td class="lnk"><a href="/monitor/stitched-31d.html?tool=${k}" target="_blank" rel="noopener">Open</a></td></tr>`
    ).join('');

  // A tool without an address is not on the box: its page would answer "not found".
  const TOOLS = [
    ['Integrator', 'joins the exports of the analyzers', 'exports', 'Integrator.html'],
    ['Data Unifier', 'sorts files and sends each one to its analyzer', 'raw files', 'Data Unifier.html'],
    ['Cohort harness', 'runs one method over many recordings', 'files that you select', 'cohort-harness.html'],
    ['ECG Splitter', 'cuts a long ECG file into nights', 'one ECG file', ''],
    ['Cohort runner and regression', 'run one method over many recordings', 'files that you select', ''],
    ['Beat interval simulator', 'makes beat intervals with a known answer', 'nothing', ''],
    ['Synthetic data generator', 'makes test recordings', 'nothing', '']
  ];
  const toolsHtml = () =>
    TOOLS.map(
      ([name, does, reads, to]) =>
        `<tr><td>${to ? `<a href="/${encodeURI(to)}" target="_blank" rel="noopener">${name}</a>` : `${name}<br>${st('none', 'not on this box')}`}</td><td>${does}</td><td>${reads}</td></tr>`
    ).join('');

  const WAIT_MS = 60000,
    ERR_MS = 10000,
    OLD_MS = 300000;
  function start() {
    let rows = null,
      cur = null,
      pick = '',
      tl = null,
      want = '',
      held = false,
      age = 0,
      wait = 0,
      timer = 0,
      busy = false,
      toastT = 0;
    const runs = {},
      land = WB.lander();
    const { $, put, get, fail, run } = WB.shell({ draw: () => {}, own: 'The night below stays as the page read it.' });
    function toast(text, bad) {
      $('toast').className = bad ? 'err' : '';
      $('toast').textContent = text;
      clearTimeout(toastT);
      toastT = setTimeout(
        () => {
          $('toast').textContent = '';
        },
        bad ? 9000 : 5000
      );
    }
    MON.onToast(toast);
    const cardNow = () =>
      cardsOf(cur)
        .flat()
        .find((c) => c.id === pick);

    function drawSolid() {
      const s = WB.solid(cur);
      put('cSolid', st(s[0], `<span title="${esc(s[2])}">${esc(s[1])}</span>`));
    }
    function drawInputs() {
      const c = cardNow();
      put('inp', inputsHtml(cur, tl, Math.max(300, $('inp').clientWidth - 4), c ? readsOf(cur, c) : null));
      put('say', sayHtml(cur, c));
    }
    function drawCards() {
      const [a, f] = cardsOf(cur);
      put('an', a.map((c) => cardHtml(c, pick)).join(''));
      put('fu', f.map((c) => cardHtml(c, pick)).join(''));
    }
    function drawNight() {
      put('cNight', esc(cur.night));
      put('cStart', esc(WB.startOf(cur)) || 'none');
      put('cRange', esc(MON.nSessions(cur).replace(/^ · /, '')) || 'no time in the files');
      $('toSess').href = 'workbench-sessions' + WB.hashOf(MON.nRowKey(cur));
      drawSolid();
      drawCards();
      drawInputs();
    }
    /** The times of the night. A build takes the box seconds, so the page holds one request at a time. An answer for
     *  another night is not for this page. */
    function readTimes() {
      if (held || !want || document.hidden) return;
      const my = want;
      held = true;
      get(`/api/timeline?night=${encodeURIComponent(my)}&buckets=240`)
        .then(
          (j) => {
            if (my !== want) return;
            want = '';
            tl = j;
          },
          (e) => {
            if (my !== want) return;
            // The same night keeps the times that it has.
            tl ||= false;
            want = '';
            // An answer with a 4 says that this night has no times, so the page does not ask again.
            if (!/^status 4/.test(e.message)) setTimeout(() => cur.night === my && again(my), ERR_MS);
          }
        )
        .then(() => {
          held = false;
          if (want) readTimes();
          else drawInputs();
        });
    }
    function again(night) {
      want = night;
      readTimes();
    }
    /** The night of the address. `fresh` asks the box again for a night that is already on the page. */
    function show(fresh) {
      if (!rows || !rows.length) return;
      const { n, missing } = WB.find(rows, WB.keyOf(location.hash)),
        other = !cur || n.night !== cur.night;
      cur = n;
      put('nightMsg', missing ? `<div class="msg old"><b>The box has no night ${esc(missing)}</b>The page shows the newest night.</div>` : '');
      if (other) tl = null;
      drawNight();
      if (other || fresh) again(n.night);
      MON.nLoadSolid([n.night]).catch((e) => toast('The verdict of the night was not read: ' + e.message, true));
    }
    function readTrends() {
      get('/api/trends')
        .then((t) => {
          if (t.error) throw new Error(t.error);
          put('tr', trendHtml(t));
          put('trRule', ruleText(t.rules));
          put('cpap', cpapHtml(t));
          land();
        })
        .catch((e) => {
          if (/^status 404$/.test(e.message)) ['tr', 'cpap'].forEach((id) => put(id, `<p>${st('none', 'No trends yet: the daily job did not write them.')}</p>`));
          else ['tr', 'cpap'].forEach((id) => fail(id, 'The trends')(e));
        });
    }
    function readRuns() {
      for (const [k] of STITCHED)
        get(`/api/stitched/${k}/run`)
          .catch((e) => ({ fault: e.message }))
          .then((r) => {
            runs[k] = r;
            put('sti', stitchHtml(runs));
          });
    }
    function later() {
      clearTimeout(timer);
      if (wait && !document.hidden) timer = setTimeout(load, wait);
    }
    async function load() {
      if (busy) return;
      busy = true;
      age = Date.now();
      try {
        const j = await get('/api/nights?n=120&lists=0');
        if (j.error) throw Object.assign(new Error(j.error), { net: true });
        rows = j.nights.map(MON.nUnfoldRow).reverse();
        wait = j.pending ? WAIT_MS : 0;
        MON.loadNightRows(rows, drawSolid, j.pending, j.rows_age_s);
        put('listMsg', rows.length ? '' : '<div class="msg"><b>No night is recorded yet</b>The box works, but it has no recording.</div>');
        $('first').hidden = true;
        $('night').hidden = !rows.length;
        // A night can get its verdict while the page is open, so only a verdict stays.
        for (const k of Object.keys(MON.NIGHT_SOLID)) if (MON.NIGHT_SOLID[k].state !== 'ok') delete MON.NIGHT_SOLID[k];
        show(true);
        land();
      } catch (e) {
        wait = e.net ? ERR_MS : 0;
        $('first').hidden = true;
        fail('listMsg', 'The list of nights')(e);
      }
      busy = false;
      later();
    }
    function loadAll() {
      load();
      readTrends();
      readRuns();
    }

    put('im', MEASURED);
    put('tools', toolsHtml());
    put('sti', stitchHtml(runs));
    document.addEventListener('click', (e) => {
      const at = (sel) => e.target.closest(sel),
        c = at('[data-card]'),
        o = at('[data-open]');
      if (o) {
        const x = cardNow();
        // No click on an analyzer may fail without a message.
        if (x) MON.openNight(MON.nRowKey(cur), x.node, x.view).catch((err) => toast(`${x.name} did not open: ${err.message}`, true));
      } else if (c) {
        pick = pick === c.dataset.card ? '' : c.dataset.card;
        // The cards stay in place, so the focus of a keyboard stays on the card.
        for (const b of document.querySelectorAll('.ac')) b.setAttribute('aria-pressed', String(b.dataset.card === pick));
        drawInputs();
      }
    });
    addEventListener('hashchange', () => show(false));
    addEventListener('resize', () => cur && drawInputs());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - age > (wait || OLD_MS)) loadAll();
      else later();
      readTimes();
    });
    run();
    loadAll();
  }
  return { LANES, APPS, STITCHED, TOOLS, cardsOf, cardHtml, filesFor, readsOf, sayHtml, inputsHtml, trendHtml, ruleText, cpapHtml, runHtml, stitchHtml, toolsHtml, start };
})();
if (document.getElementById && document.body.dataset.page === 'analysis') ANA.start();
