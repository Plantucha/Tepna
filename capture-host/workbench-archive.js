// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The Archive page: where the bytes of each night are, and if they are still the same bytes. `/api/archive-nights`
// gives the state of each copy and seal. `MON` is the monitor's own Storage view (`workbench.archive_script`): it fills
// the form of the second copy and sends each request of it. This file decides the place of a fact, never its verdict.
const ARCH = (() => {
  const { esc } = MON,
    { st, MEASURED, hashOf, keyOf } = WB;
  const DAYS = 31,
    GIB = 1024 ** 3;
  const GL = { ok: '✓', part: '◐', rec: '●', low: '✕', unk: '?', none: '–' };
  const NOTE = {
    rsync: 'Vigil copies over SSH. It needs a key file.',
    nfs: 'A shared disk. Vigil writes only when the disk is really connected.',
    smb: 'A shared disk. It needs the path of a credentials file that only the administrator can read.',
    iscsi: 'A disk over the network.',
    nvmeof: 'A disk over the network.',
    webdav: 'Vigil copies over the web protocol.',
    ftp: 'FTP sends the data with no encryption.',
    local: 'A disk in this box. Vigil writes only when the disk is really connected.'
  };
  const many = (n, one, more = one + 's') => `${n} ${n === 1 ? one : more}`;
  /** A time as the box wrote it, to the minute and with its zone. */
  function when(iso) {
    const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)?$/.exec(iso || '');
    return m ? `${m[1]} ${m[2]}${!m[3] ? '' : /^(Z|\+00:00)$/.test(m[3]) ? ' UTC' : ' ' + m[3]}` : esc(iso || '');
  }
  /** The day that is `back` days before a day, both as `YYYY-MM-DD`. */
  function dayBefore(day, back) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day);
    return new Date(Date.UTC(+m[1], m[2] - 1, m[3] - back)).toISOString().slice(0, 10);
  }

  /* ── One night: [status, words] ── */
  const WAITS = 'waits: the night is not closed yet';
  function copyOf(n, L) {
    if (!L.copy_on || !n.copy) return ['none', 'the second copy is off'];
    const s = n.copy.state;
    if (s === 'copied') return ['ok', 'confirmed'];
    if (s !== 'changed' && s !== 'none') return ['unk', 'not known: the box could not read its mark'];
    if (n.writing) return ['rec', WAITS];
    return ['part', s === 'changed' ? 'not confirmed: the files or the target changed after the copy' : 'not confirmed'];
  }
  /** `seal` is what the seal job says. It gives the reason when a night has no seal. */
  function sealOf(n, L, seal) {
    if (n.seal) {
      const s = n.seal.state;
      if (s === 'verified') return ['ok', 'sealed'];
      if (s === 'refused') return ['low', `broken seal${n.seal.kind ? `: ${esc(n.seal.kind)}` : ''}`];
      return s === 'not-checked' ? ['rec', 'sealed, not checked yet'] : ['unk', `sealed, but the check gave no verdict (${esc(s)})`];
    }
    if (!L.seal_on) return ['none', 'the seal is off'];
    if (!L.seals_read) return ['unk', 'not known: the folder of the seals did not open'];
    if (n.writing) return ['rec', WAITS];
    const j = ((seal && seal.nights) || {})[n.night];
    const why = j && j.reason ? `: ${esc(j.reason)}` : '';
    if (!j) return ['none', 'no seal'];
    if (j.held_until) return ['rec', `waits until ${when(j.held_until)}${why}`];
    return [{ FAIL: 'low', UNKNOWN: 'unk' }[j.status] || 'none', `no seal${why}`];
  }
  /** The largest size that the box knows, or null when it knows none. */
  const largest = (nights) => nights.reduce((a, n) => (n.bytes == null || (a != null && a >= n.bytes) ? a : n.bytes), null);
  const sizeOf = (n) => (n.bytes == null ? 'not known' : MEASURED + MON.nMB(n.bytes));

  function tilesHtml(S, L, seal) {
    const tile = (mark, b, small) => `<div class="tile">${mark}<div><b>${b}</b><small>${small}</small></div></div>`;
    const sign = (k) => `<span class="seal ${k}" aria-hidden="true">${GL[k]}</span>`;
    const g = (S && S.storage) || {};
    const out = [
      tile(
        '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-disk"/></svg>',
        g.free_gb == null ? 'No answer' : `${MEASURED}${esc(g.free_gb)} GB free`,
        g.total_gb == null ? 'the size of the disk is not known' : `of ${esc(g.total_gb)} GB on this box`
      )
    ];
    if (!L) {
      const say = L === null ? 'not available yet' : 'no answer yet';
      for (const t of ['nights with a confirmed second copy', 'sealed nights', 'broken seals']) out.push(tile(sign('unk'), say === 'no answer yet' ? '…' : 'Not available yet', t));
      return out.join('');
    }
    const shut = L.nights.filter((n) => !n.writing),
      open = L.nights.length - shut.length,
      copies = shut.map((n) => copyOf(n, L)[0]),
      good = copies.filter((k) => k === 'ok').length,
      blind = copies.filter((k) => k === 'unk').length;
    out.push(
      L.copy_on
        ? tile(
            sign(!shut.length ? 'none' : good === shut.length ? 'ok' : blind && good + blind === shut.length ? 'unk' : 'part'),
            `${good} of ${shut.length}`,
            `closed nights with a confirmed second copy${blind ? `, ${blind} not known` : ''}`
          )
        : tile(sign('none'), 'Off', 'no second copy is on')
    );
    const seals = L.nights.filter((n) => n.seal),
      rest = L.nights.length - seals.length - L.nights.filter((n) => n.writing && !n.seal).length;
    const broken = seals.filter((n) => n.seal.state === 'refused').length,
      dark = seals.filter((n) => !['refused', 'verified'].includes(n.seal.state)).length;
    if (!L.seal_on) out.push(tile(sign('none'), 'Off', 'the box makes no seal'), tile(sign('none'), 'No check', 'the seal is off'));
    else if (!L.seals_read) out.push(...['sealed nights', 'broken seals'].map((t) => tile(sign('unk'), 'Not known', `${t}: the folder of the seals did not open`)));
    else {
      const waits = open ? `${many(open, 'waits', 'wait')}: the box did not close ${open === 1 ? 'that night' : 'those nights'} yet` : '';
      const bare = rest ? `${many(rest, 'closed night has', 'closed nights have')} no seal` : '';
      out.push(tile(sign(rest ? 'part' : seals.length ? 'ok' : 'none'), `${seals.length} sealed`, [waits, bare].filter(Boolean).join(' · ') || 'each night has a seal'));
      const say = [L.seal_check_at ? `last check ${when(L.seal_check_at)}` : 'no check has run yet', dark ? `${dark} with no verdict` : ''].filter(Boolean).join(' · ');
      // With no seal, or with no check, there is no count of broken seals, so the tile shows none.
      if (!seals.length) out.push(tile(sign('none'), 'No seal to check', say));
      else out.push(tile(sign(broken ? 'low' : !L.seal_check_at || dark ? 'unk' : 'ok'), L.seal_check_at ? many(broken, 'broken seal') : 'Not checked', say));
    }
    return out.join('');
  }

  /** One column for each of the last 31 days, the oldest at the left. A day with no folder is not a button. */
  function stripHtml(L, seal, cur) {
    const by = new Map(L.nights.map((n) => [n.night, n]));
    const days = Array.from({ length: DAYS }, (_, k) => dayBefore(L.nights[0].night, DAYS - 1 - k));
    const top = largest(days.map((d) => by.get(d)).filter(Boolean));
    return days
      .map((d) => {
        const n = by.get(d);
        if (!n)
          return `<button type="button" class="mc" disabled aria-label="${d}: not on the box" title="${d}: not on the box"><span class="bar"></span>${'<span class="none">–</span>'.repeat(3)}<em>${d.slice(8)}</em></button>`;
        const c = copyOf(n, L),
          s = sealOf(n, L, seal),
          say = `Night ${d}, size ${n.bytes == null ? 'not known' : MON.nMB(n.bytes)}. Second copy: ${c[1]}. Seal: ${s[1]}.`;
        return `<button type="button" class="mc" data-night="${d}" aria-pressed="${d === cur}" aria-label="${say}" title="${say}"><span class="bar">${n.bytes ? `<i style="height:${Math.max(2, (n.bytes / top) * 60).toFixed(0)}px"></i>` : n.bytes == null ? '?' : ''}</span><span class="ok">✓</span><span class="${c[0]}">${GL[c[0]]}</span><span class="${s[0]}">${GL[s[0]]}</span><em>${d.slice(8)}</em></button>`;
      })
      .join('');
  }

  const row = (a, b) => `<tr><td>${a}</td><td>${b}</td></tr>`;
  function nightHtml(n, L, seal) {
    const c = copyOf(n, L),
      s = sealOf(n, L, seal),
      j = ((seal && seal.nights) || {})[n.night];
    const same = { verified: ['ok', `the check found the same bytes${L.seal_check_at ? `, ${when(L.seal_check_at)}` : ''}`], refused: ['low', 'no: the check refused the seal'] };
    return [
      row('Size', sizeOf(n)),
      row('Files', n.files == null ? 'not known' : n.files),
      row('On this box', st('ok', n.writing ? 'yes, and it is still open' : 'yes')),
      row('Second copy', st(...c) + (n.copy && n.copy.at ? `<br><span class="dim sm">copied ${when(n.copy.at)}</span>` : '')),
      row('Seal', st(...s)),
      row('Seal revision', j && j.revision != null ? esc(j.revision) : n.seal ? 'not known' : 'none'),
      row('Same bytes', n.seal ? st(...(same[n.seal.state] || ['unk', 'no verdict'])) : 'no seal to check')
    ].join('');
  }
  const tableHtml = (L, seal) =>
    L.nights
      .map(
        (n) => `<tr><td><a class="mono" href="${esc(hashOf(n.night))}">${esc(n.night)}</a></td><td class="n">${sizeOf(n)}</td><td>${st(...copyOf(n, L))}</td><td>${st(...sealOf(n, L, seal))}</td></tr>`
      )
      .join('');

  /* ── The disk ── */
  /** [picture, key, message, notes]. The part of the nights is known only when the box could read each of them. */
  function diskHtml(g, L, W) {
    if (!g || g.free_gb == null || g.total_gb == null) return [`<p>${st('unk', 'The box gave no size of its disk.')}</p>`, '', '', ''];
    const known = L && L.nights.every((n) => n.bytes != null);
    const nights = known ? L.nights.reduce((a, n) => a + n.bytes, 0) / GIB : null,
      used = g.total_gb - g.free_gb;
    const split = nights != null && nights <= used;
    const parts = [
      ...(split
        ? [
            ['nights', nights, 'var(--sig)'],
            ['all else', used - nights, 'var(--st-unk)']
          ]
        : [['in use', used, 'var(--st-unk)']]),
      ['free', g.free_gb, 'url(#hatch)']
    ];
    const gb = (x) => `${x >= 10 ? x.toFixed(0) : x.toFixed(1)} GB`;
    let x = 0,
      s = '';
    for (const [, v, fill] of parts) {
      const w = (v / g.total_gb) * W;
      s += `<rect x="${x.toFixed(1)}" y="6" width="${Math.max(0, w - 2).toFixed(1)}" height="40" rx="3" fill="${fill}"/>`;
      x += w;
    }
    const pic = `<svg viewBox="0 0 ${W} 66" height="66" role="img" aria-label="Disk: ${parts.map(([t, v]) => `${t} ${gb(v)}`).join(', ')}">${s}<text x="0" y="62">0</text><text x="${W}" y="62" text-anchor="end">${gb(g.total_gb)}</text></svg>`;
    const key = parts.map(([t, v, fill]) => `<span><svg viewBox="0 0 16 12" aria-hidden="true"><rect width="16" height="12" fill="${fill}"/></svg>${MEASURED}${t} ${gb(v)}</span>`).join('');
    const held = (g.retention_held || []).length;
    const msg = held
      ? `<div class="msg old" style="margin:14px 0 0"><b>${many(held, 'night stays', 'nights stay')} on the box longer than planned</b>${held === 1 ? 'It has' : 'They have'} no confirmed second copy. While the second copy is on, Vigil deletes no night that has one copy only. With the copy off, only the age decides. If the target stays away, the disk fills. This is on purpose.${g.retention_held_reason ? `<br>The box says: ${esc(g.retention_held_reason)}` : ''}</div>`
      : '';
    const un = g.uncovered || [];
    const notes = [
      typeof g.keep_nights !== 'number' ? '' : g.keep_nights > 0 ? `Vigil keeps the newest ${many(g.keep_nights, 'night')}.` : 'Vigil deletes no night.',
      un.length
        ? `${many(un.length, 'folder')} beside the nights ${un.length === 1 ? 'has' : 'have'} no second copy: ${un.map((u) => `${esc(u.name)} (${many(u.files, 'file')}, ${MEASURED}${MON.nMB(u.bytes)})`).join(', ')}.`
        : '',
      L && !known ? 'The size of one night or more is not known, so the picture does not show the nights alone.' : ''
    ];
    return [pic, key, msg, notes.filter(Boolean).join(' ')];
  }

  /* ── The seal job: [state, message, facts] ── */
  function sealHtml(seal, L) {
    const gone = row('Seal', 'The box gives no state of the seal job.');
    if (!seal) return [L && L.seal_on === false ? st('none', 'off') : st('unk', 'not ready yet'), '', gone];
    if (!seal.armed) return [st('low', 'not armed'), seal.error ? `<div class="msg err"><b>The box makes no seal</b>${esc(seal.error)}</div>` : '', gone];
    const stray = seal.card_in_outbox || [];
    const msg =
      (stray.length
        ? `<div class="msg err"><b>The card that opens these seals is in the same folder</b>Move ${stray.map((x) => `<span class="mono">${esc(x)}</span>`).join(', ')} out of this folder before you copy it to another place.</div>`
        : '') + (seal.consent_error ? `<div class="msg err"><b>The box makes no seal until the consent is corrected</b>${esc(seal.consent_error)}</div>` : '');
    const last = L && (L.nights.find((n) => n.seal) || {}).night,
      seals = L ? L.nights.filter((n) => n.seal) : [],
      same = seals.filter((n) => n.seal.state === 'verified').length;
    const check = !L
      ? 'not available yet'
      : !L.seals_read
        ? st('unk', 'the folder of the seals did not open')
        : !seals.length
          ? st('none', 'no seal to check')
          : !L.seal_check_at
            ? st('unk', 'no check has run yet')
            : st(seals.some((n) => n.seal.state === 'refused') ? 'low' : same === seals.length ? 'ok' : 'unk', `${same} of ${seals.length} hold the same bytes`);
    const facts = [
      row('Box name', esc(seal.box_id)),
      row('Card key', `number ${esc(seal.key_id)}`),
      row('Consent', seal.consent_error ? st('low', 'not readable') : seal.consent == null ? st('none', 'not asked') : esc(String(seal.consent))),
      row('Key fingerprint', `<span class="mono">${esc(seal.fingerprint || 'not known')}</span>`),
      row('Folder of the seals', `<span class="mono">${esc(seal.outbox || 'not known')}</span>`),
      row('Last seal', !L ? 'not available yet' : last ? `<span class="mono">${esc(last)}</span>` : 'no night has a seal yet'),
      row('Check each day', check),
      row('Old seals', 'Vigil removes one only when the second copy holds it')
    ];
    return [stray.length || seal.consent_error ? st('low', 'on, with a fault') : st('ok', 'on'), msg, facts.join('')];
  }

  const isRing = (d) => d.vendor === 'Wellue' || d.vendor === 'Viatom',
    isPolar = (d) => d.vendor === 'Polar';
  function devicesHtml(devices) {
    return (
      devices
        .filter((d) => isRing(d) || isPolar(d))
        .map((d) =>
          row(
            esc(d.name),
            isPolar(d)
              ? `<div class="rec" id="${MON.recPanelId(d.address)}"><span class="dim">not asked yet</span></div>`
              : `The list is not available yet. The download takes the newest recording.<br><button type="button" data-ring="${esc(d.name)}" style="margin-top:6px">Download…</button>`
          )
        )
        .join('') || '<tr><td colspan="2">No device here keeps a recording of its own.</td></tr>'
    );
  }

  const RETRY_MS = 10000,
    OLD_MS = 300000;
  const FORM =
    'stProto stHost stPort stUser stShare stMount stIdent stCred stMode stAt stWin stVerify stMsg stHostWrap stPortWrap stUserWrap stShareWrap stMountWrap stIdentWrap stCredWrap stAtWrap stWinWrap stShareLbl stUnitCard stUnitWhy stSteps stUnit sealShowCard sealRotate'.split(
      ' '
    );
  function start() {
    // `L` is undefined before the first answer, and null when the box has no such route.
    let L,
      seal = null,
      devices = [],
      cur = '',
      age = 0,
      busy = false,
      more = false,
      timer = 0;
    const { $, put, get, run } = WB.shell({ draw: drawBox, own: 'The nights below stay as the page read them.' });
    // The rules of the monitor write into these fields of this page.
    for (const id of FORM) MON.els[id] = $(id);
    const note = () => {
      $('pn').textContent = NOTE[$('stProto').value] || '';
    };

    function ask(title, text, yes, go) {
      $('askT').textContent = title;
      $('askP').textContent = text;
      $('askYes').textContent = yes;
      $('askYes').onclick = () => {
        $('ask').close();
        go();
      };
      $('ask').showModal();
    }

    // The shell gives its state only after the first draw, so the page keeps the newest answer itself.
    let S = null;
    function drawBox(s, F) {
      S = s;
      $('hostTime').textContent = (S.host_time || '').replace('T', ' ');
      const c = F.main.find((r) => r.name === 'Copy to the archive');
      put('cpState', st(c.k, c.word));
      put('cpWhy', c.detail);
      drawDisk();
    }
    function drawDisk() {
      put('tiles', tilesHtml(S, L, seal));
      if (!S) return;
      const g = S.storage,
        [pic, key, msg, notes] = diskHtml(g, L, Math.max(300, $('dk').clientWidth - 18));
      put('dState', g && g.low ? st('part', 'low') : g && (g.retention_held || []).length ? st('part', 'nights are held') : '');
      put('dk', pic);
      put('dl', key);
      put('dMsg', msg);
      put('dn', notes);
    }
    function drawSeal() {
      const [word, msg, facts] = sealHtml(seal, L);
      put('slState', word);
      put('slMsg', msg);
      put('sf', facts);
      for (const id of ['sealShowCard', 'sealRotate']) $(id).disabled = !(seal && seal.armed);
    }
    function drawNights() {
      const has = !!L && L.nights.length > 0;
      for (const id of ['nights', 'one', 'all']) $(id).hidden = !has;
      drawDisk();
      drawSeal();
      if (!has) {
        put('cNight', 'not known');
        return;
      }
      const key = keyOf(location.hash).slice(0, 10),
        n = L.nights.find((x) => x.night === key) || L.nights[0];
      const other = n.night !== cur;
      cur = n.night;
      put('nightMsg', key && key !== cur ? `<div class="msg old"><b>The box has no night ${esc(key)}</b>The page shows the newest night.</div>` : '');
      put('cNight', esc(cur));
      put('nName', esc(cur));
      put('mg', stripHtml(L, seal, cur));
      put('nf', nightHtml(n, L, seal));
      put('nt', tableHtml(L, seal));
      $('toSe').href = 'workbench-sessions' + hashOf(cur);
      const top = largest(L.nights);
      put('sk', `Size: ${top != null ? `${MEASURED}largest night ${MON.nMB(top)}` : 'not known'}. A day with a dash in each line has no folder on the box.`);
      const b = other && [...document.querySelectorAll('.mc')].find((x) => x.dataset.night === cur);
      if (b) $('ms').scrollLeft = Math.max(0, b.offsetLeft - $('ms').offsetLeft - $('ms').clientWidth + 80);
    }

    /* ── What the page reads. One request at a time. ── */
    async function readForm() {
      if ((MON.storageNow() || {}).protocols) return true;
      try {
        await MON.loadStorage();
        if (!MON.storageNow().protocols) throw new Error('the answer has no protocols');
        note();
        put('cpMsg', '');
        $('form').hidden = false;
        return true;
      } catch (e) {
        put('cpMsg', `<p>${st('unk', `The target did not arrive (${esc(e.message)}). The page asks again.`)}</p>`);
        return false;
      }
    }
    async function readNights() {
      try {
        const a = await get('/api/archive-nights');
        if (!a || !Array.isArray(a.nights)) throw new Error('the answer has no list of nights');
        L = a;
        put('listMsg', L.nights.length ? '' : '<div class="msg"><b>No night is on the box yet</b>The box works, but it has no recording.</div>');
        return true;
      } catch (e) {
        if (e.message === 'status 404') L = null;
        put(
          'listMsg',
          e.message === 'status 404'
            ? '<div class="msg"><b>The state of each night is not available yet</b>This box does not have the route for the size, the copy and the seal of a night. Its next update brings it.</div>'
            : `<div class="msg old"><b>The state of each night did not arrive</b>${/^status/.test(e.message) ? `The box could not read its folders (${esc(e.message)}).` : `${esc(e.message)}.`}${L && L.nights.length ? ' The nights below are from an earlier answer.' : ''} The page asks again.</div>`
        );
        return e.message === 'status 404';
      }
    }
    async function readState() {
      try {
        const s = await get('/api/state');
        seal = s.seal || null;
        devices = s.devices || [];
        // `put` writes only a new text, so the same devices keep the lists that they gave.
        put('rc', devicesHtml(devices));
        for (const d of devices.filter(isPolar)) MON.els[MON.recPanelId(d.address)] = $(MON.recPanelId(d.address));
        $('askDev').disabled = !devices.some(isPolar);
        return true;
      } catch (e) {
        if (!devices.length) put('rc', `<tr><td colspan="2">${st('unk', `The list of devices did not arrive (${esc(e.message)}). The page asks again.`)}</td></tr>`);
        return false;
      }
    }
    async function load() {
      // A save during the first reading needs a new reading after it.
      if (busy) {
        more = true;
        return;
      }
      busy = true;
      more = false;
      clearTimeout(timer);
      age = Date.now();
      let good = await readNights();
      drawNights();
      good = (await readState()) && good;
      drawNights();
      // The form is last: its route waits some seconds for a target that is away.
      good = (await readForm()) && good;
      // The rules of the form also lock the buttons of the card.
      drawSeal();
      busy = false;
      if (more) return load();
      // A hidden page asks again when it comes back.
      if (!good) {
        age = 0;
        if (!document.hidden) timer = setTimeout(load, RETRY_MS);
      }
    }

    /* ── What the page sends ── */
    $('save').onclick = () =>
      ask('Save this target?', 'Vigil sends the next finished nights to it. Nights that are on the old target stay there.', 'Save the target', async () => {
        await MON.saveStorage($('save'));
        load();
      });
    $('test').onclick = () => MON.testStorage($('test'));
    $('sealShowCard').onclick = () => ask('Show the recovery card?', 'Anyone who sees it can read the sealed nights. Nothing stops.', 'Show the card', () => window.open('/api/seal/card', '_blank'));
    $('sealRotate').onclick = () => ask('Make a new card key?', 'Nights sealed from now on need the NEW card. Old nights stay readable with the old card. Keep both cards.', 'Make a new key', rotate);
    async function rotate() {
      try {
        const r = await fetch('/api/seal/rotate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const j = await r.json();
        if (!j.ok) throw new Error(j.error || r.status);
        if (seal) seal = { ...seal, key_id: j.keyId };
        put('slSays', st('ok', `The new card has key number ${esc(j.keyId)}. Show the card now, and print or photograph it.`));
        drawSeal();
      } catch (e) {
        put('slSays', st('low', `The box made no new key: ${esc(e.message)}`));
      }
    }
    $('askDev').onclick = () =>
      ask(
        'Ask the devices for their lists?',
        'The live capture of each device pauses while the box reads its list. If a device is on a body, the page asks one more time.',
        'Ask the devices',
        async () => {
          for (const d of devices.filter(isPolar)) await MON.pullRec(d.address, $('askDev'));
        }
      );
    const pulls = (name) => [`Download from the ${name}?`, 'The live capture of this device pauses until the download ends. Other devices continue.', 'Download'];
    // The list of a device comes from the monitor, and each button in it calls this name.
    window.doPull = (address, path, btn) => ask(...pulls((devices.find((d) => d.address === address) || {}).name || 'device'), () => MON.doPull(address, path, btn));

    $('askNo').onclick = () => $('ask').close();
    document.addEventListener('change', (e) => {
      if (e.target.id === 'stProto') note();
    });
    document.addEventListener('click', (e) => {
      const m = e.target.closest('[data-night]'),
        r = e.target.closest('[data-ring]');
      if (m) location.hash = hashOf(m.dataset.night);
      else if (r) ask(...pulls(r.dataset.ring), () => MON.pullStored(r));
    });
    addEventListener('hashchange', drawNights);
    addEventListener('resize', drawDisk);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTimeout(timer);
      else if (Date.now() - age > OLD_MS) load();
    });
    put('lg', st('ok', 'confirmed') + st('part', 'not confirmed') + st('rec', 'waits') + st('unk', 'not known') + st('low', 'fault') + st('none', 'none'));
    run();
    load();
  }
  return { when, dayBefore, copyOf, sealOf, tilesHtml, stripHtml, nightHtml, tableHtml, diskHtml, sealHtml, devicesHtml, NOTE, start };
})();
if (document.getElementById && document.body.dataset.page === 'archive') ARCH.start();
