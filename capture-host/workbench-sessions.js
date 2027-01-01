// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The Sessions page: which recordings exist, and how complete each one is. `MON` is the monitor's own Nights view
// (`workbench.nights_script`). Each state, hour, part and glyph here comes from a cell that `MON` made, so the two
// pages agree. This file decides the place of a fact and never its verdict.
const SESS = (() => {
  const { esc } = MON,
    { st, plain, MEASURED } = WB;
  const WORD = { ok: 'Few rows lost', part: 'Incomplete', low: 'Mostly lost', rec: 'Recorded, coverage not measured', unworn: 'Not worn', unk: 'No figure yet', none: 'Not recorded' };
  const SOLID = { ok: 'solid', low: 'not solid', unk: 'unknown', probe: 'probe night', none: 'not judged' };
  // What an analyzer reads, for a night that does not have it.
  const NEEDS = {
    ECGDex: 'H10 · ECG',
    OxyDex: 'O2Ring · SpO₂',
    PPGDex: 'Verity · PPG',
    PulseDex: 'H10 · RR',
    CPAPDex: 'AirSense · EDF',
    MotionDex: 'H10 · ACC',
    EEGDex: 'Muse · EEG',
    GlucoDex: 'a CGM file',
    HRVDex: 'another input'
  };
  const RECENT = 31;
  const cap = (t) => t.slice(0, 1).toUpperCase() + t.slice(1);
  const DEVS = MON.NIGHT_DEVICES;

  /** One cell of the monitor as facts. `alt` is the cell of the ring's PPG in the place of an absent Verity. */
  function cell(n, d) {
    const h = MON.nDevCell(n, d);
    const m = /<i class="ng (\w+)">([^<]*)<\/i>([^<]*)</.exec(h),
      sub = /class="sub[^"]*">([^<]*)</.exec(h);
    if (!m || !sub) throw new Error('a cell of the monitor has a new shape');
    const k = m[1],
      alt = k !== 'none' && MON.nCls(n, d) === 'none',
      v = n[d.node];
    const waits = MON.nWaits(n);
    const word = alt
      ? 'No Verity, the ring has a PPG'
      : k === 'none'
        ? cap(MON.nNone(n, WORD.none))
        : k === 'unk' && (waits || MON.nIsErr(n))
          ? cap(waits || 'not indexed')
          : k === 'rec' && v.break_s > 0
            ? 'Recorded, no grade'
            : WORD[k];
    // The texts of a cell are already escaped.
    return { k, glyph: m[2], hours: m[3], sub: sub[1].replace(/\b1 frag\b/, '1 fragment').replace(/ frag\b/, ' fragments'), alt, word, has: k !== 'none' && !alt && !MON.nIsErr(n), v };
  }

  /** The verdict of one row: [status, word, reason]. A daytime recording has none of its own. */
  function solid(n) {
    if (n.daytime) return ['none', SOLID.none, 'a daytime recording'];
    const k = MON.nSolidCls(n.night),
      [t, why] = MON.nSolidTxt(n.night);
    return [k, t === '…' ? '…' : SOLID[k] || SOLID.unk, why];
  }
  const startOf = (n) => (typeof n.recording_start === 'string' ? n.recording_start.slice(11, 16) : '');

  function sumHtml(rows) {
    const s = rows.filter((n) => !n.daytime).map(solid),
      wait = s.some((x) => x[1] === '…');
    return Object.keys(SOLID)
      .map((k) => `<div><span class="big">${wait ? '…' : s.filter((x) => x[0] === k).length}</span><span class="st ${k}">${SOLID[k]}</span></div>`)
      .join('');
  }

  const h10 = (n) => {
    const c = cell(n, DEVS[0]);
    return c.has && typeof c.v.hours === 'number' ? c.v.hours : null;
  };
  /** One column for each night, the oldest at the left. */
  function matrixHtml(rows, cur) {
    const top = Math.max(1, ...rows.map(h10));
    return [...rows]
      .reverse()
      .map((n, i) => {
        const key = MON.nRowKey(n),
          s = solid(n),
          cs = DEVS.map((d) => cell(n, d)),
          h = h10(n);
        const day = i === 0 || n.night.endsWith('-01') ? MON.nMonth(n.night.slice(0, 7)).slice(0, 3) : '&nbsp;';
        const say = `Night ${n.night}${startOf(n) ? ' ' + startOf(n) : ''}, solid night: ${s[1]}. ${DEVS.map((d, j) => `${d.name}: ${cs[j].word.toLowerCase()}${cs[j].has ? ', ' + cs[j].hours : ''}`).join('. ')}`;
        return `<button type="button" class="mc" data-key="${esc(key)}" aria-pressed="${key === cur}" aria-label="${esc(say)}" title="${esc(say.replace(/\. /g, '\n'))}"><span class="bar"><i style="height:${h == null ? 0 : ((h / top) * 62).toFixed(0)}px"></i></span><span class="${s[0]}">${s[1] === '…' ? '…' : MON.NIGHT_GLYPH[s[0]]}</span>${cs.map((c) => `<span class="${c.k}">${c.glyph}</span>`).join('')}<em>${esc(n.night.slice(8))}<br>${day}</em></button>`;
      })
      .join('');
  }
  function barKey(rows) {
    const hs = rows.map(h10).filter((h) => h != null);
    return hs.length ? `Hours: ${MEASURED} tallest bar ${Math.max(...hs).toFixed(1)} h` : 'Hours: none';
  }

  /* ── One night ── */
  /** The ring shows the part of its own span that a device recorded. With no grade there is no ring to fill. */
  function ringHtml(c) {
    const turn = 2 * Math.PI * 24,
      cov = ['ok', 'part', 'low'].includes(c.k) ? c.v.coverage : null,
      col = `var(--st-${{ unworn: 'part', none: 'unk' }[c.k] || c.k})`;
    return `<svg class="ring" viewBox="0 0 56 56" role="img" aria-label="${c.word}"><circle cx="28" cy="28" r="24" fill="none" ${cov == null ? 'stroke="var(--text4)" stroke-width="1.5" stroke-dasharray="3 4"' : 'stroke="var(--surface3)" stroke-width="6"'}/>${cov == null ? '' : `<circle cx="28" cy="28" r="24" fill="none" stroke="${col}" stroke-width="6" stroke-dasharray="${(turn * cov).toFixed(1)} ${turn.toFixed(1)}" transform="rotate(-90 28 28)"/>`}<text x="28" y="35" text-anchor="middle" fill="${col}">${c.glyph}</text></svg>`;
  }
  function cardsHtml(n) {
    return DEVS.map((d) => {
      const c = cell(n, d),
        m = /^(.*?)([\d.]+) (h|min)$/.exec(c.hours);
      const fig =
        c.has && m
          ? `<span class="big">${m[1] ? `<small>${m[1]}</small>` : ''}${m[2]} <small>${m[3]}</small></span><br>${MEASURED}`
          : `<span class="dim">${c.k === 'none' || c.alt ? 'none' : 'no figure yet'}</span>`;
      const say =
        c.k === 'none'
          ? MON.nNone(n, 'No file in this night.')
          : c.alt
            ? 'PPGDex opens with the PPG of the ring.'
            : MON.nIsErr(n)
              ? esc(n.error)
              : MON.nWhy(c.v, 1)
                ? esc(cap(MON.nWhy(c.v, 1))) + '.'
                : c.sub === 'recorded'
                  ? 'The box has no row count for this file.'
                  : cap(c.sub);
      return `<div><h3>${esc(d.name)}<small>${esc(d.sub)}</small></h3><div class="g">${ringHtml(c)}<div>${fig}</div></div><p>${c.word}</p><p>${cap(say)}</p></div>`;
    }).join('');
  }

  function factsHtml(n) {
    const no = '<span class="dim">none</span>',
      un = 'unknown';
    return DEVS.map((d) => {
      const c = cell(n, d),
        v = c.v,
        name = `<td>${esc(d.name)}</td><td>${st(c.k, c.k === 'rec' && !c.alt ? 'Recorded' : c.word)}</td>`;
      if (!c.has) return `<tr>${name}${`<td class="n">${MON.nIsErr(n) ? un : no}</td>`.repeat(7)}</tr>`;
      const pieces = typeof v.pieces === 'number' ? v.pieces : null;
      const between = pieces == null ? un : [v.between_s > 0 ? MON.nDur(v.between_s) : '', v.break_s > 0 ? 'a break of ' + MON.nDur(v.break_s) : ''].filter(Boolean).join(', ') || no;
      const frag = v.fragments == null ? '' : ` <span class="dim">(${v.fragments} fragment${v.fragments === 1 ? '' : 's'})</span>`;
      const files = Array.isArray(v.files) ? v.files.length : null;
      return `<tr>${name}${[
        v.hours == null ? un : c.hours,
        v.coverage == null ? un : (100 * v.coverage).toFixed(1) + ' %',
        esc(MON.nLost(v).replace(' lost', '')) || un,
        (pieces ?? un) + frag,
        between,
        files == null ? un : files + `<span class="dim">${esc(MON.nOneOf(v).replace(/^ · (\d+) of (\d+) files$/, ' (figures: $1 of $2)'))}</span>`,
        v.bytes == null ? un : MON.nMB(v.bytes)
      ]
        .map((x) => `<td class="n">${x}</td>`)
        .join('')}</tr>`;
    }).join('');
  }

  /** The verdict of the night and each device of it, with all reasons. */
  function solidHtml(n) {
    const [k, word, why] = solid(n),
      s = MON.NIGHT_SOLID[n.night];
    const seal = `<span class="seal ${k}" aria-hidden="true">${word === '…' ? '…' : MON.NIGHT_GLYPH[k]}</span><div><b>${word === '…' ? 'Reading' : esc(cap(word))}</b><br><span class="dim">${esc(why)}</span></div>`;
    if (n.daytime)
      return [
        seal,
        `<li><b>Reason</b><span>${plain(MON.nSolidBlock(n))
          .replace(/^.* — /, '')
          .replace(/^t/, 'T')}.</span></li>`
      ];
    if (s && s.state === 'unreachable') return [seal, '<li><b>Reason</b><span>This address cannot read the folders of the nights. Open the page through vigil.local.</span></li>'];
    if (!s || s.state !== 'ok') return [seal, ''];
    return [
      seal,
      Object.entries((s.v.result && s.v.result.devices) || {})
        .map(([name, x]) => {
          const r = x || {};
          return `<li><b title="${esc(name)}">${esc(name.replace(/\s+[0-9A-F]{6,}$/i, ''))}</b>${st(MON.N_SOLID_CLS[r.status] || 'unk', esc(MON.N_SOLID_TXT[r.status] || r.status || SOLID.unk))}${(Array.isArray(r.reasons) ? r.reasons : []).map((w) => `<p>${esc(w)}</p>`).join('')}</li>`;
        })
        .join('')
    ];
  }

  /** The chips of the monitor's drawer: one for each device and analyzer. */
  function deviceChips(n) {
    return [...MON.nDrawer(n).matchAll(/data-node="(\w+)" data-dev="(\w+)"[^>]*>[^<]*<small>([^<]*)<\/small>/g)].map((m) => ({ node: m[1], dev: DEVS.find((d) => d.k === m[2]), suf: m[3] }));
  }
  const chip = (n, node, dev, title, small) =>
    `<button type="button" data-open="${esc(MON.nRowKey(n))}" data-node="${esc(node)}"${dev ? ` data-dev="${esc(dev)}"` : ''}><b>${title}</b><small>${small}</small></button>`;
  function appsHtml(n) {
    const all = deviceChips(n);
    return MON.NIGHT_COLS.filter((c) => c !== 'Integrator')
      .map((c) => {
        const v = n[c],
          has = v && Array.isArray(v.files) && v.files.length > 0;
        const reads = all
          .filter((x) => x.node === c)
          .map((x) => `${esc(x.dev.name)} · ${x.suf}`)
          .join(', ');
        if (has && v.loadable) return chip(n, c, '', esc(c), reads || `${v.files.length} files`);
        const why = has ? MON.NIGHT_WHY_NOT[c] || 'shown, not offered' : '';
        return `<span class="btn"${why ? ` title="${esc(why)}"` : ''}><b>${esc(c)}</b><small>${MON.nIsErr(n) ? 'the files are not read yet' : `needs ${NEEDS[c]}`}</small></span>`;
      })
      .join('');
  }
  const oneHtml = (n) =>
    deviceChips(n)
      .map((x) => chip(n, x.node, x.dev.k, `${esc(x.dev.name)} in ${esc(x.node)}`, x.suf))
      .join('');

  /* ── The delay strips ── */
  /** The strips of one night, from the drawing rule of the monitor: [picture, steps of each strip], or null. */
  function delayHtml(t, night, W) {
    const row = t.rows.find((r) => r.night === night),
      bins = row ? t.lanes.flatMap((l) => row.lanes[l.dev] || []) : [];
    if (!bins.length) return null;
    const hours = [Math.floor(Math.min(...bins.map((b) => b[0]))), Math.ceil(Math.max(...bins.map((b) => b[0] + t.binSeconds / 3600)))];
    const wide = W >= 500,
      L = wide ? 150 : 112,
      R = wide ? 190 : 4,
      sx = (W - L - R) / 472,
      H = t.lanes.length * 25 + 18;
    const X = (h) => L + ((h - hours[0]) / (hours[1] - hours[0])) * (W - L - R);
    let g = '',
      steps = '';
    t.lanes.forEach((l, i) => {
      // The monitor draws one row at x 42 to 514 and y 2 to 13. This page gives that row another place and size.
      const one = MON.nTmStrip(l, { ...t, rows: [row], hours }),
        paths = one.match(/<path class="l\d" d="[^"]*"\/>/g) || [];
      const say = /<title>([^<]*)<\/title>/.exec(one),
        keys = [...one.matchAll(/<\/svg>([^<]+)<\/span>/g)].map((m) => m[1]);
      if (!say || keys.length !== 5) throw new Error('a strip of the monitor has a new shape');
      const at = /place (-?[\d.]+ \S+) at (\d\d:\d\d)/.exec(say[1]),
        name = esc(l.name.replace(': the ', ' ')),
        y = i * 25;
      g += `<text class="l" x="0" y="${y + 14}">${name}</text><g transform="translate(${(L - 42 * sx).toFixed(2)} ${y - 3}) scale(${sx.toFixed(5)} 1.7)">${paths.join('')}</g><rect x="${L}" y="${y}" width="${W - L - R}" height="19" fill="transparent"><title>${name}: ${say[1].replace(/^[^:]*: /, '')}</title></rect>`;
      if (wide) g += `<text x="${W - R + 12}" y="${y + 14}">${at ? `${at[1].replace('-', '−')} at ${at[2]}` : 'no data'}</text>`;
      steps += `<tr><td>${name}</td>${keys.map((k) => `<td class="n">${k.replace(/(^|\s|–)-/g, '$1−')}</td>`).join('')}</tr>`;
    });
    const every = [1, 2, 3, 6].find((k) => (hours[1] - hours[0]) / k <= (W - L - R) / 48) || 6;
    for (let h = Math.ceil(hours[0] / every) * every; h <= hours[1]; h += every) g += `<text x="${X(h).toFixed(1)}" y="${H - 2}" text-anchor="middle">${String(h % 24).padStart(2, '0')}:00</text>`;
    return [`<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Delay and signal strips of the night ${esc(night)}">${g}</svg>`, steps];
  }
  const DELAY_LEG =
    ['short delay or strong signal', '', '', '', 'long delay or weak signal']
      .map((t, i) => `<span><svg viewBox="0 0 16 12" aria-hidden="true"><rect class="l${i}" width="16" height="12"/></svg>${t}</span>`)
      .join('') + `<span>${MEASURED}</span><span class="dim">At the right: the slowest or weakest place.</span>`;

  /* ── The copy of the ring ── */
  function ringCopyHtml(newest, last) {
    const row = (a, b) => `<tr><td>${a}</td><td>${b}</td></tr>`;
    if (!newest) return row('Last copy', 'The box keeps only the newest copy. It shows with the newest night.');
    if (MON.els.apCard.hidden) return row('Last copy', 'The box made no copy since its last start.');
    const k = { ok: 'ok', warn: 'part', idle: 'none' }[MON.els.apPill.className.replace('data-pill', '').trim()] || 'unk';
    const parts = MON.els.apDetail.textContent.split(' · ');
    const NAME = [
      [/^\d+ files?$/, 'Files copied'],
      [/^\d+ stranded/, 'Older pieces'],
      [/^drain /, 'Link'],
      [/^\d\d:\d\d$/, 'Time']
    ];
    return (
      row('Cause', st(k, esc(MON.els.apText.textContent.replace(/^Auto-pull · /, '')))) +
      parts
        .map((p) => {
          const name = (NAME.find(([re]) => re.test(p)) || [0, 'Also'])[1];
          return row(name, name === 'Time' ? `<span class="mono">${esc(String(last).slice(0, 16).replace('T', ' '))}</span>` : (/^\d/.test(p) ? MEASURED + ' ' : '') + esc(p));
        })
        .join('')
    );
  }

  /* ── The table of all nights ── */
  function textOf(n) {
    const s = solid(n);
    return `${n.night} ${MON.nWd(n.night)} ${MON.nMonth(n.night.slice(0, 7))} ${startOf(n)} ${n.daytime ? 'daytime' : ''} ${MON.nWaits(n)} ${s[1]} ${s[2]} ${DEVS.map((d) => `${d.name} ${cell(n, d).word}`).join(' ')}`.toLowerCase();
  }
  function rowHtml(n, cur) {
    const key = MON.nRowKey(n),
      s = solid(n),
      waits = MON.nWaits(n);
    const more = [MON.nWd(n.night), n.daytime ? 'daytime' : '', waits].filter(Boolean).join(' · ');
    const head = `<td><a class="mono" href="${esc(hashOf(key))}">${esc(n.night)}</a> <span class="dim sm">${esc(more)}</span></td>`;
    const at = `<td class="mono">${esc(startOf(n)) || '<span class="dim">none</span>'}</td><td title="${esc(s[2])}">${st(s[0], esc(s[1]))}</td>`;
    // A row that the box did not read has one cell with the reason, and no claim about a device.
    const rest = MON.nIsErr(n)
      ? `<td class="why2" colspan="${DEVS.length}">${st('unk', waits ? `${esc(waits)}. The box fills this row by itself.` : `not indexed: ${esc(n.error)}`)}</td>`
      : DEVS.map((d) => {
          const c = cell(n, d);
          return `<td title="${esc(c.word)}">${st(c.k, c.has ? `<span class="mono">${c.v.hours == null ? 'no figure' : c.hours}</span>` : c.alt ? c.hours : 'none')}</td>`;
        }).join('');
    return `<tr class="${key === cur ? 'sel' : ''}">${head}${at}${rest}</tr>`;
  }
  /** The newest 31 rows are open, and each older month is one line. A search goes over all rows. */
  function tableHtml(rows, cur, query, open) {
    const q = query.trim().toLowerCase(),
      span = DEVS.length + 3;
    if (q)
      return (
        rows
          .filter((n) => q.split(/\s+/).every((w) => textOf(n).includes(w)))
          .map((n) => rowHtml(n, cur))
          .join('') || `<tr><td colspan="${span}">No night agrees with this search.</td></tr>`
      );
    const months = new Map();
    for (const n of rows.slice(RECENT)) {
      const m = n.night.slice(0, 7);
      months.set(m, [...(months.get(m) || []), n]);
    }
    const old = [...months].map(([m, ns]) => {
      const isOpen = open.has(m),
        short = ns.filter((n) => DEVS.some((d) => ['part', 'low'].includes(MON.nCls(n, d)))).length,
        due = ns.filter((n) => n.waits === 'due').length,
        judged = ns.filter((n) => !n.daytime).map((n) => solid(n)[0]),
        good = judged.filter((k) => k === 'ok').length,
        bad = judged.filter((k) => k === 'low').length;
      const say = [`${ns.length} night${ns.length === 1 ? '' : 's'}`, due ? `${due} not computed yet` : '', `${short} with an incomplete device`, good || bad ? `${good} solid · ${bad} not solid` : '']
        .filter(Boolean)
        .join(' · ');
      return `<tr><td colspan="${span}"><button type="button" class="fold" data-month="${esc(m)}" aria-expanded="${isOpen}">${isOpen ? '▾' : '▸'} ${esc(MON.nMonth(m))}</button><span class="dim">${say}</span></td></tr>${isOpen ? ns.map((n) => rowHtml(n, cur)).join('') : ''}`;
    });
    return (
      rows
        .slice(0, RECENT)
        .map((n) => rowHtml(n, cur))
        .join('') + old.join('')
    );
  }

  /* ── The address: `#/2031-03-14/22:40` is the row `2031-03-14@22:40` of the monitor ── */
  const hashOf = (key) => '#/' + key.replace('@', '/');
  /** A damaged address (`#/%`) stays as it is written, so it is the name of a night that the box does not have. */
  function keyOf(hash) {
    if (!hash.startsWith('#/')) return '';
    let key = hash.slice(2);
    try {
      key = decodeURIComponent(key);
    } catch {}
    return key.replace('/', '@');
  }
  /** A daytime recording has a row of its own, but it is not a night. */
  function titleOf(some) {
    const day = some.filter((n) => n.daytime).length,
      nights = some.length - day;
    return `Last ${nights} night${nights === 1 ? '' : 's'}${day ? ` and ${day} daytime recording${day === 1 ? '' : 's'}` : ''}`;
  }
  /** The row of an address: {n, missing}. An address with a date only means the night, before a daytime row of it. */
  function find(rows, key) {
    const same = rows.filter((n) => n.night === key),
      n = rows.find((x) => MON.nRowKey(x) === key) || same.find((x) => !x.daytime) || same[0];
    return { n: n || rows[0], missing: key && !n ? key.replace('@', ' ') : '' };
  }

  const WAIT_MS = 60000,
    ERR_MS = 10000,
    REST_MS = 350,
    OLD_MS = 300000;
  function start() {
    let rows = null,
      age = 0,
      wait = 0,
      timer = 0,
      busy = false,
      cur = '',
      night = '',
      turn = 0,
      rest = 0,
      rested = 0,
      held = false,
      tl = null,
      tlTurn = 0,
      timing = null,
      pn = null,
      toastT = 0;
    const open = new Set();
    const { $, put, get, fail, run, state } = WB.shell({ draw: drawBox, own: 'The nights below stay as the page read them.' });
    const width = (id) => Math.max(300, $(id).clientWidth - 18);
    const now = () => rows.find((n) => MON.nRowKey(n) === cur);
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

    function drawBox(S) {
      const keep = S.storage && S.storage.keep_nights;
      put('keep', keep ? ` The box keeps the folders of ${esc(keep)} nights.` : '');
      if (rows && rows.length) put('rc', ringCopyHtml(now() === rows[0], S.autopull && S.autopull.last));
    }
    function drawList() {
      const some = rows.slice(0, RECENT);
      put('mxT', titleOf(some));
      put('sum', sumHtml(some));
      put('mg', matrixHtml(some, cur));
      put('hk', barKey(some));
      put('job', esc(MON.nJobSays()));
      drawTable();
    }
    const drawTable = () => put('nt', tableHtml(rows, cur, $('q').value || '', open));
    function drawSolid() {
      const n = now(),
        s = solid(n),
        [seal, why] = solidHtml(n);
      put('cSolid', st(s[0], esc(s[1])));
      put('nSolid', st(s[0], esc(s[1] === '…' ? s[2] : `${s[1]} · ${s[2]}`)));
      put('seal', seal);
      put('why', why);
    }
    const drawStrip = () => {
      if (tl) put('tl', WB.stripHtml(tl, width('tl'), true));
    };
    function drawDelay() {
      if (!timing) return;
      const got = delayHtml(timing, night, width('dl'));
      put('dl', got ? got[0] : `<p>${st('none', `This night has no strips. The box keeps them for ${timing.rows.length} night${timing.rows.length === 1 ? '' : 's'}.`)}</p>`);
      put('stp', got ? got[1] : '<tr><td colspan="6">No strips for this night.</td></tr>');
      put('dlN', ` The box has them for ${timing.rows.length} night${timing.rows.length === 1 ? '' : 's'}.`);
    }
    function drawProbe() {
      const n = now();
      MON.renderProbeNight(pn);
      $('probe').hidden = !pn || !!n.daytime;
      $('pnAsk').hidden = MON.els.pnBtn.hidden;
      $('pnAsk').textContent = MON.els.pnBtn.textContent + '…';
      $('pnSays').textContent = MON.els.pnDetail.textContent;
      $('pnSays').title = MON.els.pnDetail.title || '';
    }
    function drawNight() {
      const n = now(),
        i = rows.indexOf(n),
        parts = MON.nSessions(n).replace(/^ · /, '');
      put('cNight', esc(n.night));
      put('cStart', esc(startOf(n)) || 'none');
      put('cRange', esc(parts) || 'no time in the files');
      put('nName', esc(n.night));
      put('nParts', esc([MON.nWd(n.night), n.daytime ? 'daytime, outside the night' : '', MON.nWaits(n)].filter(Boolean).join(' · ')));
      $('old').disabled = i === rows.length - 1;
      $('new').disabled = i === 0;
      put('dv', cardsHtml(n));
      put('ft', factsHtml(n));
      put('apps', appsHtml(n));
      const one = oneHtml(n);
      $('oneD').hidden = !one;
      put('one', one);
      drawSolid();
      if (state()) drawBox(state());
    }

    /** The strip of the night. A build takes the box seconds, so the page holds one request at a time, and it asks for
     * no night that a fast step only goes past. An answer for another night is not for this page. */
    function readStrip() {
      if (held || rested !== turn || tlTurn === turn) return;
      const my = turn;
      held = true;
      get(`/api/timeline?night=${encodeURIComponent(night)}&buckets=240`)
        .then((j) => {
          if (my !== turn) return;
          tl = j;
          tlTurn = my;
          drawStrip();
        })
        .catch((e) => {
          if (my !== turn) return;
          fail('tl', 'The strip')(e);
          // A hidden page asks again when it comes back.
          if (e.net) setTimeout(() => !document.hidden && readStrip(), ERR_MS);
        })
        .then(() => {
          held = false;
          if (my !== turn) readStrip();
        });
    }
    function readProbe() {
      const my = turn;
      get(`/api/probe-night?night=${encodeURIComponent(night)}`)
        .catch((e) => ({ error: e.message }))
        .then((j) => {
          if (my !== turn) return;
          pn = j;
          drawProbe();
        });
    }
    /** `other` is a night that is new on the page. The same night keeps its strip until the new answer comes. */
    function readNight(other, ms) {
      const my = ++turn;
      if (other) {
        tl = null;
        pn = null;
        drawProbe();
        put('tl', '<div class="skel"></div><div class="skel"></div>');
      }
      clearTimeout(rest);
      rest = setTimeout(() => {
        rested = my;
        readStrip();
        readProbe();
      }, ms);
    }
    /** The night of the address. `fresh` asks the box again for a night that is already on the page. */
    function show(fresh) {
      if (!rows || !rows.length) return;
      const { n, missing } = find(rows, keyOf(location.hash)),
        key = MON.nRowKey(n),
        other = key !== cur || n.night !== night,
        first = !night;
      // The question names one night, so it does not stay open over another one.
      if (n.night !== night) $('ask').close();
      cur = key;
      night = n.night;
      put('nightMsg', missing ? `<div class="msg old"><b>The box has no night ${esc(missing)}</b>The page shows the newest night.</div>` : '');
      drawList();
      drawNight();
      if (other || fresh) readNight(other, first || !other ? 0 : REST_MS);
      if (other) drawDelay();
      const b = other && [...document.querySelectorAll('.mc')].find((x) => x.dataset.key === key);
      if (b) $('ms').scrollLeft = Math.max(0, b.offsetLeft - $('ms').offsetLeft - $('ms').clientWidth + 80);
    }
    const go = (i) => {
      if (rows && rows[i]) location.hash = hashOf(MON.nRowKey(rows[i]));
    };
    const step = (by) => rows && go(rows.indexOf(now()) + by);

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
        const first = !rows;
        rows = j.nights.map(MON.nUnfoldRow).reverse();
        wait = j.pending ? WAIT_MS : 0;
        MON.loadNightRows(rows, drawVerdicts, j.pending, j.rows_age_s);
        put('listMsg', rows.length ? '' : '<div class="msg"><b>No night is recorded yet</b>The box works, but it has no recording.</div>');
        $('first').hidden = true;
        $('nights').hidden = !rows.length;
        // A night can get its verdict while the page is open, so only a verdict stays.
        for (const n of rows) if (MON.NIGHT_SOLID[n.night] && MON.NIGHT_SOLID[n.night].state !== 'ok') delete MON.NIGHT_SOLID[n.night];
        show(true);
        if (!timing) readTiming();
        const all = rows.map((n) => n.night);
        MON.nLoadSolid(all.slice(0, RECENT))
          .then(() => MON.nLoadSolid(all))
          .catch((e) => toast('The verdicts of the nights were not read: ' + e.message, true));
        if (first) $('q').value = '';
      } catch (e) {
        wait = e.net ? ERR_MS : 0;
        $('first').hidden = true;
        fail('listMsg', 'The list of nights')(e);
      }
      busy = false;
      later();
    }
    function drawVerdicts() {
      drawList();
      drawSolid();
    }
    function readTiming() {
      get('/api/timing')
        .then((j) => {
          if (j.error) throw new Error(j.error);
          timing = j;
          put('dleg', DELAY_LEG);
          drawDelay();
        })
        .catch((e) => (/^status 404$/.test(e.message) ? put('dl', `<p>${st('none', 'No strips yet: the daily job did not write them.')}</p>`) : fail('dl', 'The strips')(e)));
    }

    /* ── The mark of a probe night ── */
    function askProbe() {
      const on = pn.marker_on !== true,
        which = night;
      $('askT').textContent = on ? `Mark ${which} as a probe night?` : `Clear the mark of ${which}?`;
      $('askP').textContent = on
        ? 'The 31-night run then skips this night, and nobody judges it as a night. No recording stops and no file changes. You can clear the mark later.'
        : 'The 31-night run can then judge this night again. A journal that shows the probe still declares it.';
      $('askYes').textContent = on ? 'Mark the night' : 'Clear the mark';
      $('askYes').onclick = () => {
        $('ask').close();
        sendProbe(which, on);
      };
      $('ask').showModal();
    }
    async function sendProbe(which, on) {
      let j;
      try {
        const r = await fetch('/api/probe-night', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on, night: which }) });
        j = await r.json();
        if (!j || !j.probe_night) throw new Error((j && j.error) || `status ${r.status}`);
      } catch (e) {
        toast(`The mark of ${which} did not change: ${e.message}`, true);
        return;
      }
      toast(on ? `${which} is marked as a probe night.` : `The mark of ${which} is cleared.`);
      if (which !== night) return;
      pn = j.probe_night;
      drawProbe();
    }

    put('lab', ['Hours, H10', 'Solid night', ...DEVS.map((d) => d.name)].map((t) => `<span>${esc(t)}</span>`).join(''));
    put(
      'key',
      Object.keys(WORD)
        .map((k) => st(k, WORD[k].toLowerCase()))
        .join('')
    );
    put('nh', ['Night', 'Start', 'Solid night', ...DEVS.map((d) => d.name)].map((t) => `<th>${esc(t)}</th>`).join(''));
    put('leg', WB.legHtml());
    put('m1', MEASURED);
    put('m2', MEASURED);
    $('old').onclick = () => step(1);
    $('new').onclick = () => step(-1);
    $('q').oninput = () => rows && drawTable();
    $('pnAsk').onclick = askProbe;
    $('askNo').onclick = () => $('ask').close();
    document.addEventListener('click', (e) => {
      const at = (sel) => e.target.closest(sel);
      const m = at('[data-key]'),
        o = at('[data-open]'),
        f = at('[data-month]');
      if (m) location.hash = hashOf(m.dataset.key);
      // No click on an analyzer may fail without a message.
      else if (o) MON.openNight(o.dataset.open, o.dataset.node, '', o.dataset.dev || undefined).catch((x) => toast(`${o.dataset.node} did not open: ${x.message}`, true));
      else if (f) {
        if (!open.delete(f.dataset.month)) open.add(f.dataset.month);
        drawTable();
      } else if (at('[data-all]')) {
        e.preventDefault();
        $('all').scrollIntoView();
      }
    });
    addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || $('ask').open) return;
      if (e.key === '[') step(1);
      else if (e.key === ']') step(-1);
      else if (e.key === '/') {
        e.preventDefault();
        $('q').focus();
      }
    });
    addEventListener('hashchange', () => show(false));
    addEventListener('resize', () => {
      drawStrip();
      drawDelay();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - age > (wait || OLD_MS)) load();
      else later();
      if (!document.hidden) readStrip();
    });
    run();
    load();
  }
  return { cell, solid, sumHtml, matrixHtml, barKey, cardsHtml, factsHtml, solidHtml, deviceChips, appsHtml, oneHtml, delayHtml, ringCopyHtml, tableHtml, titleOf, hashOf, keyOf, find, start };
})();
if (document.getElementById && document.body.dataset.page === 'sessions') SESS.start();
