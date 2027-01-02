// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The System page: the devices, the network, the clock and the settings of the box. `MON` holds the rules of the present
// monitor (`workbench.system_script`). Each request has the address and the body that the monitor sends, and the box
// still refuses a dangerous one by itself. This file only asks first, and it shows what the box answers.
const SYS = (() => {
  const { esc } = MON,
    { st, MEASURED, plain, chipsOf, chipWhy, chipCls } = WB;
  const HOURS = 12,
    HOUR = 3600000;
  const many = (n, one, more = one + 's') => `${n} ${n === 1 ? one : more}`;
  const row = (name, value) => `<tr><td>${name}</td><td>${value}</td></tr>`;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const same = (a, b) => String(a || '').toUpperCase() === String(b || '').toUpperCase();
  const clockOfStamp = (t) => esc(String(t || '').slice(11, 16));
  const ringOf = (d) => /o2ring/i.test(d.model || '') || /^(wellue|viatom)$/i.test(d.vendor || '');
  const isMuse = (d) => /muse/i.test(`${d.vendor || ''} ${d.name || ''}`);
  const K = { ok: 'ok', warn: 'part', bad: 'low', idle: 'none' };

  /** The names of the sensors that are on a body now, for each question that ends a link. */
  const wornNames = (devices) => devices.filter((d) => d.connected && d.worn === true).map((d) => d.name);
  function bodyText(devices) {
    const on = wornNames(devices),
      dark = devices.filter((d) => d.connected && d.worn == null).map((d) => d.name);
    return (on.length ? ` ON THE BODY NOW: ${on.join(', ')}.` : ' No sensor says that it is on the body.') + (dark.length ? ` Not known: ${dark.join(', ')}.` : '');
  }
  /** The second question: the box refused, and it names the sensors that record on the body. */
  function wornText(r, act) {
    const c = r.cost || {},
      gaps = Object.entries(c.gaps_sec || {}).map(([k, v]) => `${k} ${(v || []).map((x) => x + ' s').join(' + ')}`);
    return (
      `RECORDING ON THE BODY: ${r.worn.join(', ')}. ` +
      (gaps.length ? `One measured press${c.measured ? ` (${c.measured})` : ''} gave these holes: ${gaps.join(', ')}. ` : '') +
      (c.device_clock_risk ? c.device_clock_risk + '. ' : '') +
      act
    );
  }

  /* ── The four tiles ── */
  function tilesHtml(S, clock, wifi, build, owed, now) {
    const tile = (to, icon, big, small) =>
      `<a class="tile" href="#${to}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${icon}"/></svg><div><b>${big}</b><small>${small}</small></div></a>`;
    const d = S && S.devices,
      off = d && d.filter((x) => !x.connected).map((x) => esc(x.name));
    const t = (clock && clock.chrony && clock.chrony.tracking) || {};
    const net = networkOf(wifi);
    return (
      tile(
        'devices',
        'chip',
        !d ? 'waiting' : !d.length ? 'no device' : `${d.length - off.length} of ${d.length} linked`,
        !d ? 'no answer yet' : !d.length ? 'start a scan' : off.length ? `not there: ${off.join(', ')}` : 'each device is there'
      ) +
      tile('network', 'wave', net.big, net.small) +
      tile(
        'clock',
        'clock',
        !clock ? 'waiting' : esc(t.reference || clock.server_active || 'no source'),
        !clock ? 'no answer yet' : clock.available === false ? 'the time service did not answer' : clock.synchronized ? 'clock of the box, synchronized' : 'clock of the box, not synchronized'
      ) +
      tile(
        'daemon',
        owed ? 'warn' : 'pulse',
        owed ? 'restart is due' : build && build.started ? 'up ' + upText(now / 1000 - build.started) : build ? 'time not known' : 'waiting',
        owed ? 'a change waits for it' : build ? 'since the last start of the daemon' : 'no answer yet'
      )
    );
  }
  const upText = (sec) =>
    MON.fmtUptime(sec)
      .replace(/(\d)([dhm])(?=\d|$)/g, (_, n, u) => `${n} ${{ d: 'd', h: 'h', m: 'min' }[u]} `)
      .trim();
  function networkOf(w) {
    if (!w) return { big: 'waiting', small: 'no answer yet', k: 'unk', word: 'no answer yet' };
    if (w.state === 'up') return { big: 'Wi-Fi', small: 'the box uses its Wi-Fi', k: 'ok', word: 'connected' };
    if (w.state === 'down' || w.state === 'interface_disabled') return { big: 'not Wi-Fi', small: 'the Wi-Fi of the box is not in use', k: 'none', word: 'Wi-Fi not in use' };
    return { big: 'not known', small: 'the box gave no clear state', k: 'unk', word: esc(w.state || 'unknown') };
  }

  /* ── One device ── */
  const chip = (h) => {
    const why = chipWhy(h);
    return `<span${why ? ` title="${esc(why)}"` : ''}>${st(K[chipCls(h)] || 'none', chipsOf(h))}</span>`;
  };
  function clockCell(d) {
    const c = MON.clockStatus(d),
      h = MON.clkChip(d),
      set = d.clock_synced ? `, set ${clockOfStamp(d.clock_synced)}` : '';
    if (c || h) return st(K[(c || {}).cls] || 'none', esc(chipsOf(h)) + set);
    return d.clock_synced ? st('ok', `set ${clockOfStamp(d.clock_synced)}`) : isMuse(d) ? st('none', 'not set by the box') : st('unk', 'no answer yet');
  }
  function rateCell(d) {
    const u = Object.entries(d.rate_unmet || {});
    if (u.length) return st('part', u.map(([k, v]) => `${esc(k)}: the device gives ${esc(v.got)} Hz, the setting asks ${esc(v.want)} Hz`).join('; '));
    const h = MON.driftChip(d);
    return h ? chip(h) + (d.clock_rate_ppm != null ? ' ' + MEASURED : '') : st('none', 'no figure yet');
  }
  function wornCell(d) {
    const c = d.worn,
      o = d.worn_optical,
      why = d.worn_why ? `: ${esc(d.worn_why)}` : '';
    if (c != null && o != null && c !== o) return st('part', `the two detectors do not agree: contact says ${c ? 'yes' : 'no'}, light says ${o ? 'yes' : 'no'}`);
    return c === true ? st('ok', 'yes') : c === false ? st('none', 'no' + why) : st('unk', 'unknown' + why);
  }
  function writesCell(d) {
    const fail = MON.writeFailChip(d);
    if (fail) return chip(fail);
    const h = MON.deviceHealth(d).health;
    return !d.connected ? st('none', 'nothing now') : h === 'good' ? st('ok', 'no fault seen') : st(h === 'stall' ? 'low' : 'part', { stall: 'stopped', weak: 'weak', idle: 'idle' }[h] || esc(h));
  }
  /** The rows of one card. They change with each answer, and the controls below them do not. */
  function factsHtml(d) {
    const rows = [row('Clock', clockCell(d)), row('Rate', rateCell(d)), row('Worn', wornCell(d))];
    rows.push(row('Signal', d.connected && num(d.rssi) != null ? `${esc(d.rssi).replace('-', '−')} dBm ${MEASURED}` : 'none'));
    rows.push(row('Writes', writesCell(d)));
    if (!d.connected) rows.push(row('Next try', MON.retryChip(d) ? esc(chipsOf(MON.retryChip(d))) : 'not planned'));
    const states = [MON.chargeChip(d), MON.oxyLifeChip(d), MON.oxyRecChip(d), MON.oxyStormChip(d), MON.presenceChip(d), MON.witnessChip(d), MON.radioChip(d)].filter(Boolean);
    if (states.length) rows.push(row('State', states.map((h) => `<span title="${esc(chipWhy(h))}">${esc(chipsOf(h))}</span>`).join(' · ')));
    if (ringOf(d)) {
      const c = d.ring_config || {};
      rows.push(row('Motor now', c.motor != null ? `${esc(c.motor)} of 255` : 'not read yet'));
      if (d.ring_buzz_at) rows.push(row('Last buzz', clockOfStamp(d.ring_buzz_at)));
      if (d.ring_config_verdict) rows.push(row('Last change', esc(d.ring_config_verdict)));
    }
    return rows.join('');
  }
  /** What the monitor shows in the second line of a device. It stands below "More". */
  function moreHtml(d) {
    const rows = [row('Address', `<span class="mono">${esc(d.address || 'none')}</span>`), row('Streams', esc((d.streams || []).map((k) => MON.STREAM_LABEL[k] || k).join(', ')) || 'none')];
    if (d.last_sample) rows.push(row('Last sample', esc(String(d.last_sample).slice(11, 19))));
    if (d.link_epoch > 1) rows.push(row('New links', esc(d.link_epoch)));
    if (d.last_error && !d.charging) rows.push(row('Last error', esc(d.last_error)));
    if (d.frames_refused)
      rows.push(
        row(
          'Frames refused',
          `${esc(d.frames_refused)} ${esc(
            Object.entries(d.refused_reasons || {})
              .map(([k, v]) => `${k} ${v}`)
              .join(', ')
          )}`
        )
      );
    const ring = plain((MON.renderRingRtc(d) + MON.renderRingIdentity(d)).replace(/<\/div>/g, '; ')).replace(/; *$/, '');
    if (ring) rows.push(row('Ring', ring));
    return rows.join('');
  }
  function sdkHtml(s) {
    if (!s || !s.sdk_capable) return '';
    const act = s.sdk_mode_actual,
      lost = (s.streams || []).filter((k) => k === 'ppi' || k === 'hr');
    const say = !s.sdk_mode ? '' : act === true ? ' The device confirms it.' : act === false ? ' The device says that it is off.' : ' The device did not say its mode yet.';
    return `<p class="sm">Raw mode (SDK): ${s.sdk_mode ? 'on' : 'off'} <button type="button" data-sdk="${esc(s.address)}">Change…</button>${say}${s.sdk_mode && lost.length ? ` ${st('part', `no ${lost.map(esc).join(' and no ')} while it is on`)}` : ''}</p>`;
  }
  function presetHtml(s) {
    if (!s || !s.muse_preset_options) return '';
    const act = s.muse_preset_actual;
    return (
      `<label class="sm">Preset<select class="fi presetsel" data-addr="${esc(s.address)}">${Object.entries(s.muse_preset_options)
        .map(([k, why]) => `<option value="${esc(k)}"${k === s.muse_preset ? ' selected' : ''}>${esc(k)}: ${esc(why)}</option>`)
        .join('')}</select></label>` +
      `<p class="sm dim">${act == null ? 'The headband did not confirm a preset yet.' : act === s.muse_preset ? `The headband confirms ${esc(act)}.` : `The headband runs ${esc(act)}. The change starts at the next link.`} Save it with the streams below.</p>`
    );
  }
  function ringHtml(d) {
    if (!ringOf(d)) return '';
    const c = d.ring_config || {},
      a = esc(d.address);
    return `<div class="frm"><label>Screen<select class="ringcfg" data-addr="${a}" data-field="brightness">${c.brightness == null ? '<option value="">not read yet</option>' : ''}${[
      'low',
      'medium',
      'high'
    ]
      .map((w, i) => `<option value="${i}"${c.brightness === i ? ' selected' : ''}>${w}</option>`)
      .join(
        ''
      )}</select></label><label>Motor, 0 to 255<input class="ringcfg" data-addr="${a}" data-field="motor" type="number" min="0" max="255" value="${c.motor != null ? esc(c.motor) : ''}"></label></div>`;
  }
  function cardHtml(d, i, set) {
    const a = esc(d.address),
      n = esc(d.name);
    return `<section class="pane"><div class="t"><h2>${n}</h2><span class="sp"></span><span id="dl${i}"></span></div><table class="facts"><tbody id="df${i}"></tbody></table>${sdkHtml(set)}${presetHtml(set)}${ringHtml(d)}<p class="sm" id="dm${i}" role="status"></p><div class="acts">${
      isMuse(d) || ringOf(d) ? '' : `<button type="button" data-clock="${a}">Set clock…</button>`
    }${ringOf(d) ? `<button type="button" data-buzz="${a}">Buzz</button><span class="dim sm">The ring buzzes one time, and the box logs the time.</span>` : ''}<details class="mo"><summary>More</summary><table class="facts"><tbody id="dx${i}"></tbody></table><div class="acts"><button type="button" data-bond="${a}">Pair</button><button type="button" data-keep="${a}">Remember</button><button type="button" data-unbond="${a}">Unbond…</button><button type="button" data-forget="${a}">Forget…</button></div></details></div></section>`;
  }
  /** The rows that the monitor shows after a scan: a device with a name, a known one, a sensor or a CPAP. */
  const found = (list) => list.filter((d) => MON.knownDevice(d.address) || d.health || d.kind || d.label || (/[a-z]/i.test(d.name || '') && !/^[0-9A-F-]+$/.test(d.name || '')));
  function foundHtml(list) {
    if (!list) return '<p class="dim">No scan yet on this page.</p>';
    const shown = found(list);
    if (!shown.length) return '<p class="dim">The scan found no device with a name.</p>';
    return `<table class="facts"><tbody>${shown
      .map((d) => {
        const k = MON.knownDevice(d.address),
          a = esc(d.address),
          named = d.name && !/^[0-9A-F]{2}([-:][0-9A-F]{2}){5}$/i.test(d.name) ? d.name : '',
          n = esc((k && k.name) || named || d.label || d.address),
          cpap = d.kind === 'cpap';
        const words = [cpap ? 'CPAP' : d.health ? 'sensor' : '', k ? 'remembered' : '', d.bonded ? 'paired' : ''].filter(Boolean).join(', ');
        const b = cpap
          ? `<button type="button" data-cpair="${a}">Pair ${n}</button>`
          : (d.bonded ? `<button type="button" data-unbond="${a}">Unbond…</button>` : `<button type="button" data-bond="${a}">Pair ${n}</button>`) +
            (k ? `<button type="button" data-forget="${a}">Forget…</button>` : `<button type="button" data-keep="${a}">Remember</button>`);
        return row(
          `${n}<br><span class="dim sm">${words}${words ? ', ' : ''}<span class="mono">${a}</span></span>`,
          `${num(d.rssi) != null ? `${String(d.rssi).replace('-', '−')} dBm ${MEASURED}` : 'no signal figure'}<div class="acts">${b}</div>`
        );
      })
      .join('')}</tbody></table>`;
  }
  function battHtml(devices) {
    if (!devices.length) return '<p class="dim">No device is remembered.</p>';
    return devices
      .map((d) => {
        const v = num(d.battery);
        return `<div class="gr bt"><span>${esc(d.name)}</span><span class="b${v == null ? ' no' : ''}">${v == null ? '' : `<i style="width:${Math.max(0, Math.min(100, v))}%"></i>`}</span><span class="n">${v == null ? 'none' : v + ' %'}</span></div>`;
      })
      .join('');
  }
  function powerHtml(power, devices) {
    const v = MON.powerVerdict(power),
      rings = devices.filter(ringOf);
    if (!v && !rings.length) return '<p class="dim">No ring is remembered.</p>';
    const rows = [row('State', v ? esc(v.text) : st('unk', 'the box gave no state yet'))];
    if (v && v.detail) rows.push(row('Detail', esc(v.detail)));
    for (const d of rings) rows.push(row(rings.length > 1 ? `Battery, ${esc(d.name)}` : 'Battery', num(d.battery) != null ? `${d.battery} % ${MEASURED}` : 'none'));
    for (const d of rings)
      rows.push(
        row(
          rings.length > 1 ? `Charge alert, ${esc(d.name)}` : 'Charge alert',
          d.battery_alert
            ? st('part', `below ${esc(d.battery_alert.threshold)} % at ${clockOfStamp(d.battery_alert.at)}`)
            : num(d.battery) != null
              ? st('ok', 'none')
              : st('unk', 'the battery is not known')
        )
      );
    return `<table class="facts"><tbody>${rows.join('')}</tbody></table>`;
  }

  /* ── The two lines of twelve hours ── */
  const LINES = [
    ['var(--sig)', ''],
    ['var(--text)', '7 3'],
    ['var(--text2)', '2 3'],
    ['var(--sig)', '9 3 2 3'],
    ['var(--text)', '2 5']
  ];
  const utc = (ms) => new Date(ms).toISOString().slice(11, 16);
  /** The points of each daemon process, on one axis. A point with no place on the axis stays out. */
  function axisOf(j) {
    const segs = ((j && j.segments) || []).map((s) => (s.points || []).filter((p) => num(p.axisMs) != null)).filter((s) => s.length);
    if (!segs.length) return null;
    const lastSeg = segs[segs.length - 1],
      last = lastSeg[lastSeg.length - 1];
    return { segs, t1: last.axisMs, t0: last.axisMs - HOURS * HOUR, end: num(last.tMs) };
  }
  function lineChart(a, lines, { W, H = 210, L = 46, top, unit, limit, label }) {
    const R = lines.some((l) => l.name) ? 74 : 10,
      x = (t) => L + ((t - a.t0) / (a.t1 - a.t0)) * (W - L - R),
      y = (v) => 18 + ((top - v) / top) * (H - 44);
    let s = '';
    for (let i = 0; i <= 4; i++) {
      const v = (top * i) / 4;
      s += `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--border)"/><text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${+v.toFixed(1)}${i === 4 ? unit : ''}</text>`;
    }
    if (limit != null)
      s += `<line x1="${L}" x2="${W - R}" y1="${y(limit).toFixed(1)}" y2="${y(limit).toFixed(1)}" stroke="var(--st-low)" stroke-dasharray="6 4"/><text x="${W - R}" y="${(y(limit) - 5).toFixed(1)}" text-anchor="end">limit, ${limit} in one hour</text>`;
    a.segs.slice(1).forEach((g) => {
      const t = x(g[0].axisMs);
      if (g[0].axisMs > a.t0)
        s += `<line x1="${t.toFixed(1)}" x2="${t.toFixed(1)}" y1="14" y2="${H - 26}" stroke="var(--text3)" stroke-dasharray="3 3"/><text x="${(t - 4).toFixed(1)}" y="${H - 32}" text-anchor="end">restart</text>`;
    });
    const ends = [];
    for (const l of lines) {
      let d = '',
        lastP = null;
      for (const g of a.segs) {
        const p = g.map((q) => (q.axisMs < a.t0 ? null : [x(q.axisMs), l.of(q)]));
        p.forEach((q, i) => {
          if (!q || q[1] == null) return;
          const from = i && p[i - 1] && p[i - 1][1] != null,
            to = i + 1 < p.length && p[i + 1] && p[i + 1][1] != null;
          // A point with a hole on each side gets a short mark, or the picture would lose it.
          d += `${from ? 'L' : 'M'}${q[0].toFixed(1)} ${y(q[1]).toFixed(1)}${from || to ? '' : 'h1.5'}`;
          lastP = q;
        });
      }
      if (d) s += `<path d="${d}" fill="none" stroke="${l.color}" stroke-width="2" stroke-dasharray="${l.dash}"/>`;
      if (l.name && lastP) ends.push([y(lastP[1]) + 4, l.name]);
    }
    ends.sort((p, q) => p[0] - q[0]);
    ends.forEach((e, i) => {
      if (i) e[0] = Math.max(e[0], ends[i - 1][0] + 13);
    });
    const over = ends.length ? Math.max(0, ends[ends.length - 1][0] - (H - 26)) : 0;
    for (const e of ends) s += `<text x="${W - R + 6}" y="${(e[0] - over).toFixed(1)}">${esc(e[1].length > 10 ? e[1].slice(0, 9) + '…' : e[1])}</text>`;
    const step = W < 480 ? 6 : 3;
    for (let h = HOURS; h >= 0; h -= step)
      s += `<text x="${x(a.t1 - h * HOUR).toFixed(1)}" y="${H - 3}" text-anchor="${h === HOURS ? 'start' : h ? 'middle' : 'end'}">${h ? `−${h} h` : a.end != null ? utc(a.end) : 'newest'}</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}">${s}</svg>`;
  }
  /** The newest rate of each device. Null when the count does not cover its window yet. */
  function newestRates(j) {
    const a = axisOf(j);
    if (!a) return null;
    const g = a.segs[a.segs.length - 1];
    return Object.entries(g[g.length - 1].rates || {}).map(([name, r]) => ({ name, rate: num(r.rate), min: r.window_min, why: r.reason }));
  }
  function bleHtml(j, W) {
    const a = axisOf(j),
      names = (j && j.devices) || [];
    if (!a || !names.length) return ['<p class="dim">The journal has no count of failed links in the last 12 h.</p>', ''];
    const limit = MON.bleBudgetPerHour();
    const vals = a.segs.flatMap((g) => g.filter((p) => p.axisMs >= a.t0).flatMap((p) => Object.values(p.rates || {}).map((r) => num(r.rate)))).filter((v) => v != null);
    const lines = names.map((n, i) => ({ name: n, color: LINES[i % LINES.length][0], dash: LINES[i % LINES.length][1], of: (p) => num(((p.rates || {})[n] || {}).rate) }));
    const now = newestRates(j).map((r) => (r.rate == null ? `${r.name} no figure yet` : `${r.name} ${r.rate}`));
    const pic = lineChart(a, lines, {
      W,
      top: Math.max(limit * 1.2, Math.ceil(Math.max(0, ...vals) * 1.1)),
      unit: '',
      limit,
      label: `Failed links in each hour. Newest: ${now.join(', ')}. The limit is ${limit}.`
    });
    return [pic, `Newest: ${esc(now.join(', '))}.`];
  }
  function memHtml(j, W) {
    const a = axisOf(j);
    if (!a) return '<p class="dim">The journal has no memory line in the last 12 h.</p>';
    const mb = (k) => (p) => (num(p[k]) == null ? null : p[k] / 1024);
    const all = mb('rss_kb'),
      used = mb('uordblks_kb');
    const vals = a.segs.flatMap((g) => g.filter((p) => p.axisMs >= a.t0).flatMap((p) => [all(p), used(p)])).filter((v) => v != null);
    if (!vals.length) return '<p class="dim">The memory lines of the last 12 h have no figure.</p>';
    const top = Math.ceil((Math.max(...vals) * 1.15) / 40) * 40;
    return lineChart(
      a,
      [
        { color: 'var(--sig)', dash: '', of: all },
        { color: 'var(--text2)', dash: '6 4', of: used }
      ],
      { W, top, unit: ' MB', label: `Memory of the daemon over ${HOURS} hours, up to ${Math.round(Math.max(...vals))} MB` }
    );
  }

  /* ── CPAP ── */
  const CP = { ok: 'ok', partial: 'part', barren: 'part', error: 'low', running: 'rec', waiting: 'rec', idle: 'none' };
  function cardState(c) {
    if (!c) return st('unk', 'no answer yet');
    if (!c.enabled) return st('none', 'off in the settings of the box');
    return st(CP[c.state] || 'unk', esc(MON.cpapStatusLabel(c)[1].replace(/^\W+/, '')));
  }
  function cardFacts(c) {
    if (!c || !c.enabled) return '';
    const t = (v) => esc(String(v).slice(0, 16).replace('T', ' '));
    const rows = [
      row('Last good download', c.last_ok ? t(c.last_ok) : st('unk', c.last_run ? `none. Last try ${t(c.last_run)}` : 'none yet')),
      row('Nights on the card', c.nights_on_card != null ? esc(c.nights_on_card) : 'not known'),
      row('Files already on the box', c.skipped != null ? esc(c.skipped) : 'not known'),
      row('Time it took', c.duration_sec != null && c.state !== 'running' ? `${esc(c.duration_sec)} s` : 'not known'),
      row('Short reads', !c.short ? 'not known' : c.short.length ? st('part', c.short.map(esc).join(', ')) : 'none')
    ];
    if ((c.errors || []).length) rows.push(row('Errors', st('low', c.errors.map(esc).join('; '))));
    if (c.reachable === false && c.last_unreachable_class)
      rows.push(
        row(
          'Detector',
          st(
            'part',
            `not reachable: ${esc(c.last_unreachable_class)}${c.last_unreachable_msg ? ', ' + esc(c.last_unreachable_msg) : ''}${c.unreachable_streak > 1 ? `, ${esc(c.unreachable_streak)} times` : ''}`
          )
        )
      );
    return rows.join('');
  }
  function pullText(status, j) {
    if (status === 409 && j.busy) return [false, `Not now. These sensors record: ${j.busy.join(', ')}.`];
    if (!j.ok) return [false, j.error || 'The download failed.'];
    return [
      true,
      [many(j.files, 'file'), j.bytes ? (j.bytes / 1048576).toFixed(1) + ' MB' : '', j.nights ? many(j.nights, 'night') : '', j.skipped ? `${j.skipped} already on the box` : '']
        .filter(Boolean)
        .join(', ') + '.'
    ];
  }
  const radioOpts = (radios, role) =>
    (radios || [])
      .map((r) => {
        const pick = role === 'cpap' ? r.configured : r.reserved,
          dead = role === 'cpap' ? !r.usable || !r.up : !r.mac || !r.up;
        const words = [r.reserved ? 'for the sensors' : '', r.configured ? 'for the CPAP' : '', r.up ? '' : 'down'].filter(Boolean).join(', ');
        return `<option value="${esc((role === 'cpap' ? r.mac || r.hci : r.mac) || '')}"${pick ? ' selected' : ''}${dead ? ' disabled' : ''}>${esc(r.hci || '?')}${words ? ': ' + words : ''}</option>`;
      })
      .join('');

  /* ── Network and clock ── */
  const SEC = { open: 'open, with no password', company: 'a company login, and the box cannot join it' };
  function netsHtml(nets) {
    if (!nets) return '<tr><td colspan="3" class="dim">No scan yet on this page.</td></tr>';
    if (!nets.length) return '<tr><td colspan="3" class="dim">The scan found no network.</td></tr>';
    return nets
      .map(
        (n, i) =>
          `<tr><td>${esc(n.ssid) || 'no name'}${SEC[n.security] ? `<br><span class="dim sm">${SEC[n.security]}</span>` : ''}</td><td class="n">${num(n.signal) != null ? `${esc(n.signal)}${n.signal < 0 ? ' dBm' : ' %'}`.replace('-', '−') : 'none'}</td><td class="n">${n.security === 'company' ? '' : `<button type="button" data-join="${i}">Join…</button>`}</td></tr>`
      )
      .join('');
  }
  const SRC = { selected: 'ok', combined: 'ok', excluded: 'none', 'not selected': 'none', unreachable: 'low', falseticker: 'low', unstable: 'part' };
  function sourcesHtml(c) {
    const s = (c && c.chrony && c.chrony.available && c.chrony.sources) || [];
    if (!s.length) return `<tr><td colspan="4" class="dim">${c ? 'The time service gave no list of sources.' : 'No answer yet.'}</td></tr>`;
    return s
      .map((r) => {
        // The time service keeps one bit for each of the last eight questions.
        const n = num(r.reach) == null ? null : [...(r.reach & 255).toString(2)].filter((b) => b === '1').length;
        return `<tr><td>${st(SRC[r.state] || 'unk', esc(r.name))}<br><span class="dim sm">${esc(r.state)}, ${esc(r.mode)}, stratum ${esc(r.stratum)}</span></td><td class="n">${MON.fmtS(r.offset_s)}</td><td class="n">${MON.fmtSabs(r.error_s)}</td><td class="n">${n == null ? 'none' : `${n} of 8`}</td></tr>`;
      })
      .join('');
  }
  function clockFacts(c) {
    if (!c) return '';
    const t = (c.chrony && c.chrony.tracking) || {},
      k = c.contract || {};
    return [
      row('Box against the source', `${MON.fmtS(t.system_offset_s)}${t.rms_offset_us != null ? `, rms ${esc(t.rms_offset_us)} µs` : ''}`),
      row('Asks the source every', `${MON.fmtEvery(c.poll_now_sec)}${c.poll_max_sec ? `, at most ${MON.fmtEvery(c.poll_max_sec)}` : ''}`),
      row('Time zone', `${esc(c.timezone || 'not known')} ${MON.fmtOffset(c.offset_min)}`),
      row(
        'Stamps in the files',
        c.available === false ? st('unk', 'not known') : k.synced && k.tz_set ? st('ok', 'local time, source and zone are set') : st('part', 'look at the zone and the source')
      )
    ].join('');
  }

  /* ── Capture settings ── */
  const offerOf = (d) => {
    const o = d.supported && d.supported.length ? d.supported.slice() : (d.streams || []).slice();
    if (d.vendor === 'Polar' && !o.includes('hr')) o.push('hr');
    return o;
  };
  /** One row for each stream that a device offers. A rate with no choice travels as a hidden field, as in the monitor. */
  function streamsHtml(devices) {
    if (!devices) return '<tr><td colspan="4" class="dim">No answer yet.</td></tr>';
    if (!devices.length) return '<tr><td colspan="4" class="dim">No device is remembered.</td></tr>';
    return devices
      .flatMap((d) =>
        offerOf(d).map((k) => {
          const opts = (d.rate_options || {})[k] || [],
            cur = (d.rates || {})[k],
            a = esc(d.address),
            name = `${esc(d.name)} ${esc(MON.STREAM_LABEL[k] || k)}`,
            adv = MON.rateAdvice(d, k, opts);
          const carry = cur != null ? `<input type="hidden" class="ratecarry" data-addr="${a}" data-rate="${esc(k)}" value="${esc(cur)}">` : '';
          const rate =
            opts.length > 1
              ? `<select class="fi ratesel" aria-label="Rate of ${name}" data-addr="${a}" data-rate="${esc(k)}">${opts
                  .map(
                    (r) =>
                      `<option value="${esc(r)}"${Number(cur || MON.defaultRate(d, k, opts)) === Number(r) ? ' selected' : ''}>${esc(r)} Hz${MON.PREF_RATE[k] === r ? ', recommended' : ''}</option>`
                  )
                  .join('')}</select>`
              : (opts.length ? `${esc(opts[0])} Hz` : cur != null ? `${esc(cur)} Hz` : '<span class="dim">no list yet</span>') + carry;
          return `<tr><td${adv ? ` title="${esc(plain(adv.head + (adv.why ? '. ' + adv.why : '')))}"` : ''}>${name}</td><td><input type="checkbox" aria-label="Record ${name}" data-addr="${a}" data-stream="${esc(k)}"${(d.streams || []).includes(k) ? ' checked' : ''}></td><td>${rate}</td><td class="n" data-mb="${a}|${esc(k)}"></td></tr>`;
        })
      )
      .join('');
  }
  const LABEL = {
    'time.auto_sync_devices': ['Set the clock of a device when it links'],
    'time.drift_check_sec': ['Look for a clock jump every', 's'],
    'time.resync_jump_sec': ['Set the clock again after a jump of', 's'],
    'link.rssi_interval_sec': ['Read the signal strength every', 's'],
    'watchdog.enabled': ['Repair a Bluetooth radio that hangs'],
    'watchdog.interval_sec': ['Look at the radio every', 's'],
    'watchdog.grace_checks': ['Bad checks before the radio restarts'],
    'watchdog.max_adapter_cycles': ['Most radio restarts'],
    'power.drop_not_worn_sec': ['Drop a strap that nobody wears after', 's'],
    'power.not_worn_recheck_sec': ['Look again for that strap every', 's']
  };
  const LABEL2 = {
    'link.log_enabled': ['Write the link file of each night'],
    'link.rssi_enabled': ['Read the signal strength'],
    'link.rssi_retry_sec': ['Try the signal strength again after', 's'],
    'power.reconnect_backoff_cap_sec': ['Longest wait before a new link', 's'],
    'o2ring.rtc_resync_sec': ['Set the clock of the ring again every', 's'],
    'o2ring.ppg_fs': ['Pulse wave rate of the ring', 'Hz'],
    'mem.log_sec': ['Write a memory line every', 's'],
    'heap_probe.enabled': ['Trace the memory'],
    'heap_probe.start_after_min': ['Start the trace after', 'min'],
    'heap_probe.interval_min': ['Time between two traces', 'min'],
    'heap_probe.snapshots': ['Number of traces'],
    'heap_probe.top': ['Rows in each trace']
  };
  function fieldHtml(s, [label, unit = ''] = [s.key]) {
    const tip = [s.help, s.min != null ? `${s.min} to ${s.max}` : '', s.is_default ? '' : `The value of the box is ${s.default}.`].filter(Boolean).join(' '),
      at = `data-key="${esc(s.key)}" data-default="${esc(s.default)}" aria-label="${esc(label)}"`;
    const field =
      typeof s.value === 'boolean'
        ? `<input type="checkbox" ${at}${s.value ? ' checked' : ''}>`
        : `<input class="fi" type="number" step="any"${s.min != null ? ` min="${esc(s.min)}" max="${esc(s.max)}"` : ''} ${at} value="${esc(s.value)}"> <span class="dim sm un">${unit}</span>`;
    return `<tr title="${esc(tip)}"><td>${esc(label)}</td><td class="n">${field}</td></tr>`;
  }
  /** The two lists of fields. A key that this page does not know yet still shows, with its own name. */
  function behaviorHtml(settings) {
    if (!settings) return ['<tr><td class="dim">No answer yet.</td></tr>', ''];
    const by = Object.fromEntries(settings.map((s) => [s.key, s]));
    const list = (L) =>
      Object.keys(L)
        .filter((k) => by[k])
        .map((k) => fieldHtml(by[k], L[k]))
        .join('');
    return [
      list(LABEL),
      list(LABEL2) +
        settings
          .filter((s) => !LABEL[s.key] && !LABEL2[s.key])
          .map((s) => fieldHtml(s))
          .join('')
    ];
  }
  function savedText(r) {
    if (!r.ok) return [false, `The box refused the change: ${r.error || 'no reason given'}`];
    const c = r.changed || [],
      w = (r.warnings || []).join('; ');
    return [!w, (c.length ? `Saved: ${c.join(', ')}.` : 'Nothing changed.') + (c.length && r.restart_needed ? ' The change works after a new link or a restart.' : '') + (w ? ` Note: ${w}` : '')];
  }

  /* ── Alerts and daemon ── */
  function alertsState(a) {
    return !a ? st('unk', 'no answer yet') : !a.configured && !(a.emails || []).length ? st('part', 'no address: an alert goes nowhere') : a.enabled ? st('ok', 'on') : st('none', 'off');
  }
  function alertsStored(a) {
    if (!a) return '';
    const L = a.emails || [];
    return (
      `<p class="note">Stored: ${a.configured ? `1 address (${esc(a.hint || 'set')})` : 'no address'}, ${many(L.length, 'e-mail')}. The address works like a password, so this page never shows it.</p>` +
      (L.length ? `<table class="facts"><tbody>${L.map((h, i) => row(esc(h), `<button type="button" data-mail="${i}">Remove…</button>`)).join('')}</tbody></table>` : '')
    );
  }
  function syncText(r) {
    if (r.busy) return [false, `${r.busy} is busy. Try again later.`];
    if (!r.ok) return [false, `The clock did not change: ${r.error || r.detail || 'no reason given'}`];
    if (r.skipped === 'auto') return [true, 'This device gets its clock at each link, so nothing was necessary.'];
    return r.readback ? [true, `The clock is set. The device reads ${r.skew_sec >= 0 ? '+' : ''}${r.skew_sec} s against the box.`] : [true, 'The clock is set. This device cannot read it back.'];
  }
  function syncAllText(r) {
    const L = r.devices || [],
      n = L.filter((d) => d.ok).length,
      host = !!(r.host && r.host.ok);
    if (!r.ok && !L.length && !host) return [false, r.error || 'The box set no clock.'];
    return [host && n === L.length, `Clock of the box: ${host ? 'set' : 'not confirmed'}. Devices: ${n} of ${L.length}.`];
  }
  function healthHtml(S, F, build, ble, owed) {
    const rows = [
      row(
        'Code in use',
        !build ? 'no answer yet' : `build ${esc(build.git || 'not known')}${build.dirty ? ', with changes by hand' : build.dirty == null ? ', and it is not known if it is changed' : ''}`
      ),
      row('Code on disk', owed === 'code' ? st('part', 'newer: a restart is due') : st('unk', 'not known until you get new code'))
    ];
    if (!F) return rows.join('');
    const all = [...F.main, ...F.more];
    for (const [name, as] of [
      ['Bluetooth radio', 'Radio'],
      ['Bluetooth adapter', 'Adapter'],
      ['Event loop', 'Program loop'],
      ['Open files', 'Open files'],
      ['Bluetooth operations', 'Bluetooth operations']
    ]) {
      const r = all.find((x) => x.name === name);
      rows.push(row(as, r ? `${st(r.k, r.word)}${r.detail ? `<br><span class="dim sm">${r.detail}</span>` : ''}` : st('unk', 'no answer')));
    }
    const rates = (newestRates(ble) || []).filter((r) => r.rate != null).sort((a, b) => b.rate - a.rate)[0];
    rows.push(row('Most failed links, last hour', rates ? `${esc(rates.name)}, ${rates.rate} (limit ${MON.bleBudgetPerHour()}) ${MEASURED}` : 'no figure yet'));
    const bad = S.devices.filter((d) => MON.writeFailChip(d)).map((d) => esc(d.name));
    rows.push(row('Files', bad.length ? st('low', `a write failed: ${bad.join(', ')}`) : S.devices.length ? st('ok', 'no failed write seen') : st('unk', 'no device')));
    return rows.join('');
  }
  /** The seven controls. `verb` is what the page sends; `worn` adds the sensors on the body to the question. */
  const CONTROLS = [
    {
      verb: 'deploy',
      name: 'Get new code now',
      note: 'Recording goes on. The box says if a restart is due.',
      go: 'Get new code…',
      ask: 'Get the new code now? Recording goes on. The new code does not run until a restart.'
    },
    {
      verb: 'restart',
      name: 'Restart the daemon',
      note: 'All sensors disconnect for some seconds. This page, the live CPAP stream and a download stop too.',
      go: 'Restart…',
      worn: true,
      ask: 'Restart the daemon now? All sensors disconnect for some seconds, and the night gets a hole. This page, the live CPAP stream and a download stop too.'
    },
    {
      verb: 'stop',
      name: 'Stop the capture for a time',
      note: 'Nothing records, and this page stops too. So the page cannot start the capture again. The daemon starts by itself after 1 to 480 min.',
      go: 'Stop…',
      worn: true,
      ask: 'Stop the capture for # min? Nothing records, and this page stops for the full time. You cannot start the capture again from here. The daemon starts again by itself.'
    },
    { verb: 'reload', name: 'Read the unit files again', note: 'Nothing stops. The new files work after a restart.', go: 'Read again…', ask: 'Read the unit files again? Nothing stops.' },
    {
      verb: 'radio',
      name: 'Restart Bluetooth',
      note: 'All sensor links drop, and the links of the CPAP and the Muse too.',
      go: 'Restart Bluetooth…',
      worn: true,
      ask: 'Restart Bluetooth? All sensor links drop, and the links of the CPAP and the Muse too. Then they connect again. The night gets a hole.'
    },
    {
      verb: 'rebind',
      name: 'Connect the radio again',
      note: 'Only the links of this one radio drop. Use it when a restart of Bluetooth does not help.',
      go: 'Connect again…',
      worn: true,
      ask: 'Connect the USB radio again? Only the links of this one radio drop. The night gets a hole.'
    },
    {
      verb: 'reboot',
      name: 'Reboot the box',
      note: 'All stops for some minutes, also this page.',
      go: 'Reboot…',
      worn: true,
      ask: 'Reboot the box? Recording, downloads and this page stop for some minutes.'
    }
  ];
  const controlsHtml = () =>
    CONTROLS.map(
      (c) =>
        `<div class="stop"><div><b>${c.name}</b><p>${c.note}</p></div><div class="acts">${c.verb === 'stop' ? '<label class="sm">Minutes <input class="fi mi" id="mins" type="number" min="1" max="480" value="30"></label>' : ''}<button type="button" data-verb="${c.verb}">${c.go}</button></div></div>`
    ).join('');

  const FAST_MS = 30000,
    OLD_MS = 300000,
    RETRY_MS = 10000,
    SECOND_MS = 1000;
  // The parts that the page reads again each 30 s.
  const FAST = ['state', 'version', 'clock', 'wifi'];
  function start() {
    let S = null,
      F = null,
      full = [],
      build = null,
      set = null,
      alerts = null,
      clock = null,
      wifi = null,
      scan = null,
      nets = null,
      pick = null,
      radios = null,
      ble = null,
      mem = null,
      owed = '',
      paired = null,
      frame = '',
      shown = null,
      busy = false,
      age = 0,
      timer = 0,
      fastAt = 0;
    // A change that nobody saved yet: in the streams, and in the fields of the behavior.
    const dirty = { streams: false, fields: false };
    const { $, put, get, run } = WB.shell({ draw: drawBox, own: 'The settings below stay as the page read them.' });
    const q = (sel) => [...document.querySelectorAll(sel)];
    /** One line of answer. It is text of the box, so it never goes in as HTML. */
    const tell = (id, ok, text) => {
      const e = $(id);
      e.textContent = text;
      e.className = 'sm say ' + (ok === true ? 'ok' : ok === false ? 'bad' : '');
    };

    /* ── Questions and requests ── */
    let answer = null;
    const settle = (v) => {
      const a = answer;
      answer = null;
      if ($('ask').open) $('ask').close();
      if (a) a(v);
    };
    /** Resolves to true only when the person presses the named button. Escape and Cancel are a no.
        A double click or a held Enter key must not answer it: Cancel has the focus, and the named button is off for `hold` ms. */
    let holdT = 0;
    const ask = (title, text, yes, hold = 400) =>
      new Promise((ok) => {
        settle(false);
        answer = ok;
        $('askT').textContent = title;
        $('askP').textContent = text;
        const y = $('askYes');
        y.textContent = yes;
        y.disabled = true;
        clearTimeout(holdT);
        holdT = setTimeout(() => {
          y.disabled = false;
        }, hold);
        $('ask').showModal();
        $('askNo').focus();
      });
    /** One POST, as the monitor sends it. It gives the status and the answer, also when the box refuses. */
    async function post(path, body) {
      const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      let j = null;
      try {
        j = await r.json();
      } catch (_) {
        throw new Error(`the box sent no answer that the page can read (status ${r.status})`);
      }
      return [r.status, j];
    }
    const lost = (e) => [false, `The page got no answer: ${e.message}. Look at the state before you try again.`];
    /** Runs one request with its buttons off, and puts the answer into one line. */
    async function work(id, wait, btns, go) {
      for (const b of btns) b.disabled = true;
      tell(id, null, wait);
      try {
        const [ok, text] = (await go()) || [null, ''];
        tell(id, ok, text);
        return ok;
      } catch (e) {
        tell(id, ...lost(e));
        return false;
      } finally {
        for (const b of btns) b.disabled = false;
        drawAlerts(false);
        drawClock(false);
        pullState();
      }
    }
    /** The second question stays with the box: a refusal names the sensors, and only a new yes sends `force`.
        A download ends in less than a minute, so the page never sends `force` against it. */
    async function guarded(path, body, title, act, yes) {
      const [s, r] = await post(path, body);
      if (!r.ok && Array.isArray(r.worn) && r.worn.length) return (await ask(title, wornText(r, act), yes, SECOND_MS)) ? post(path, { ...body, force: true }) : null;
      if (!r.ok && r.harvesting === true) return [s, { ok: false, error: 'The box refused, because a download from the CPAP card runs now. Try again after the download.' }];
      return [s, r];
    }
    const NO = [null, 'The box refused, and nothing changed.'];

    /* ── Drawing ── */
    /** No download starts while the CPAP card is off, and none beside one that runs. */
    function pullState() {
      for (const b of q('[data-pull]')) if (!b.dataset.busy) b.disabled = !!(S && S.cpap && !S.cpap.enabled);
    }
    function drawBox(s, f) {
      S = s;
      F = f;
      $('hostTime').textContent = (S.host_time || '').replace('T', ' ');
      // The short state comes each 5 s. The full one has the fields that only this page shows.
      drawDevices();
      drawTiles();
      put('ba', battHtml(S.devices));
      put('pw', powerHtml(S.power, devs()));
      put('cpState', cardState(S.cpap));
      put('cf', cardFacts(S.cpap));
      pullState();
      const live = [...F.main, ...F.more].find((r) => /^CPAP capture/.test(r.name));
      put('lvNow', live ? `${st(live.k, live.word)} <span class="dim sm">${live.detail}</span>` : '');
      put('he', healthHtml(S, F, build, ble, owed));
    }
    const devs = () => S.devices.map((d) => ({ ...(full.find((x) => same(x.address, d.address)) || {}), ...d }));
    const setOf = (d) => ((set && set.devices) || []).find((x) => same(x.address, d.address));
    function drawTiles() {
      put('tiles', tilesHtml(S, clock, wifi, build, owed, Date.now()));
      put('dmState', owed ? st('part', 'restart is due') : '');
      $('upFor').textContent = build && build.started ? 'up ' + upText(Date.now() / 1000 - build.started) : 'not known';
    }
    function drawDevices() {
      if (!S) return;
      const D = devs();
      // The controls of a card stay while only its figures change, so an open list does not close.
      const key = JSON.stringify(D.map((d) => [d.address, d.name, d.model, (d.ring_config || {}).brightness, (d.ring_config || {}).motor, setOf(d)]));
      const held = document.activeElement && document.activeElement.closest && document.activeElement.closest('#dc .frm, #dc select');
      const list = D.map((d) => d.address).join(),
        keep = list === shown && (held || dirty.streams);
      if (key !== frame && !keep) {
        shown = list;
        frame = key;
        put(
          'dc',
          D.length ? D.map((d, i) => cardHtml(d, i, setOf(d))).join('') : '<section class="pane"><p>No device is remembered. Start a scan, and press Remember on a found device.</p></section>'
        );
        // New cards are empty, so the shell must write each part again.
        D.forEach((_, i) => {
          for (const k of ['dl', 'df', 'dx']) put(k + i, '');
        });
      }
      D.forEach((d, i) => {
        for (const [id, h] of [
          ['dl' + i, d.connected ? st('ok', 'linked') : st('none', 'not there')],
          ['df' + i, factsHtml(d)],
          ['dx' + i, moreHtml(d)]
        ])
          put(id, h);
      });
    }
    function drawCharts() {
      const W = (id) => Math.max(300, $(id).clientWidth - 18);
      if (ble) {
        const [pic, now] = bleHtml(ble, W('bo'));
        put('bo', pic);
        put('boN', now);
      }
      if (mem) put('mm', memHtml(mem, W('mm')));
    }
    /** The estimates follow the rate that is chosen now. */
    function drawSizes() {
      const D = (set && set.devices) || [];
      for (const e of q('[data-mb]')) {
        const [a, k] = e.dataset.mb.split('|'),
          bps = MON.bpsFor(
            D.find((d) => d.address === a),
            k
          );
        e.textContent = bps ? `${MON.mbNight(bps)} MB` : 'none yet';
      }
    }
    /** A part with a change that nobody saved yet stays as it is on the screen. */
    function drawSettings() {
      if (!dirty.streams) put('ss', streamsHtml(set && set.devices));
      if (!dirty.fields) {
        const [a, b] = behaviorHtml(set && set.settings);
        put('bh', a);
        put('b2', b);
      }
      drawSizes();
      drawDevices();
    }
    function drawAlerts(fields) {
      put('alState', alertsState(alerts));
      put('alStored', alertsStored(alerts));
      // Without the stored state, the empty box would switch the alerts off.
      $('alSave').disabled = !alerts;
      if (!alerts) return;
      if (fields) {
        $('alOn').checked = !!alerts.enabled;
        $('alUrl').value = '';
      }
      $('alAdd').disabled = (alerts.emails || []).length >= (alerts.emails_max || 5);
    }
    function drawClock(fields) {
      const t = (clock && clock.chrony && clock.chrony.tracking) || {};
      put(
        'ckState',
        !clock
          ? st('unk', 'no answer yet')
          : clock.available === false
            ? st('unk', 'the time service did not answer')
            : clock.synchronized
              ? st('ok', esc(t.reference || clock.server_active || 'synchronized'))
              : st('part', clock.ntp_enabled ? 'not synchronized yet' : 'the time service is off')
      );
      put('ck', sourcesHtml(clock));
      put('ckF', clockFacts(clock));
      $('ckSave').disabled = !clock;
      if (!clock) return;
      $('ckNo').hidden = clock.can_write !== false;
      if (!fields) return;
      if ((clock.servers || []).length) $('ntp').value = clock.servers.join(' ');
      if (clock.timezone) $('tz').value = clock.timezone;
      if ([...$('every').options].some((o) => +o.value === clock.poll_max_sec)) $('every').value = String(clock.poll_max_sec);
    }
    function drawWifi() {
      const n = networkOf(wifi),
        v = wifi && wifi.saved;
      put('wfState', st(n.k, n.word));
      put(
        'wfNow',
        !wifi
          ? ''
          : `${wifi.state === 'up' ? `The box is on ${esc(wifi.ssid || 'a network with no name')}${wifi.ip ? ` with the address <span class="mono">${esc(wifi.ip)}</span>` : ''}. ` : ''}${v ? `Saved: ${esc(v.ssid)}, ${v.security === 'open' ? 'open' : v.has_credential ? 'with a key' : 'with no key'}.` : 'No network is saved.'}${wifi.error ? ` ${esc(wifi.error)}` : ''}`
      );
      $('wfOff').disabled = !wifi || wifi.state !== 'up';
      $('wfForget').disabled = !v;
    }

    /* ── What the page reads. One request at a time, and the two journal reads last. ── */
    const readSettings = async () => {
      const r = await get('/api/settings');
      if (!r || !Array.isArray(r.settings) || !Array.isArray(r.devices)) throw new Error('the answer has no settings');
      set = r;
      drawSettings();
    };
    const readAlerts = async (fields = !alerts) => {
      const r = await get('/api/alerts');
      if (!r || typeof r.enabled !== 'boolean') throw new Error('the answer has no alerts');
      alerts = r;
      drawAlerts(fields);
    };
    const readClock = async (fields = !clock) => {
      const r = await get('/api/clock');
      if (!r || typeof r.available !== 'boolean') throw new Error('the answer has no clock');
      clock = r;
      drawClock(fields);
      drawTiles();
    };
    const readWifi = async () => {
      const r = await get('/api/wifi');
      if (!r || typeof r.state !== 'string') throw new Error('the answer has no state');
      wifi = r;
      drawWifi();
      drawTiles();
    };
    const readFull = async () => {
      const r = await get('/api/state');
      if (!Array.isArray(r.devices)) throw new Error('the answer has no devices');
      full = r.devices;
      fastAt = Date.now();
      drawDevices();
      if (S) put('pw', powerHtml(S.power, devs()));
    };
    const readVersion = async () => {
      const r = await get('/api/version');
      if (!r || !('git' in r)) throw new Error('the answer has no build');
      // A daemon that someone else started again runs the new code and the new settings.
      if (build && build.started && r.started && r.started !== build.started) owed = '';
      build = r;
      drawTiles();
      if (S) put('he', healthHtml(S, F, build, ble, owed));
    };
    async function readPair() {
      const [s, j] = await post('/api/cpap/pair', { action: 'status' });
      if (s !== 200 && s !== 501) throw new Error('status ' + s);
      const t = s === 501 ? 'this daemon has no pairing' : '';
      paired = j;
      put('lvState', t ? st('none', t) : j.paired === true ? st('ok', 'paired') : j.paired === false ? st('none', 'not paired') : st('unk', 'not known'));
      if (j.pending) tell('lvMsg', null, 'A pairing is open. Type the code of the machine.');
      for (const b of q('#lv button')) b.disabled = s === 501;
      if (s === 501) return;
      const [s2, r] = await post('/api/cpap/pair', { action: 'radios' });
      if (s2 !== 200 || !r.ok || !Array.isArray(r.radios)) {
        if (!radios) for (const id of ['radio', 'cpRadio']) put(id, '<option value="">no list, the box picks</option>');
        return;
      }
      radios = r.radios;
      put('radio', radioOpts(radios, 'sensor'));
      put('cpRadio', radioOpts(radios, 'cpap'));
    }
    const readBle = async () => {
      const r = await get('/api/ble-rate?hours=' + HOURS);
      if (!r || !Array.isArray(r.segments)) throw new Error('the answer has no lines');
      ble = r;
      drawCharts();
      if (S) put('he', healthHtml(S, F, build, ble, owed));
    };
    const readMem = async () => {
      const r = await get('/api/memory?hours=' + HOURS);
      if (!r || !Array.isArray(r.segments)) throw new Error('the answer has no lines');
      mem = r;
      drawCharts();
    };
    // Name, reader, the field that says a fault, and if the page holds an older answer.
    const READS = [
      ['state', readFull, 'dMsg', () => full.length > 0, 'The details of the devices'],
      ['version', readVersion, 'heMsg', () => build, 'The build of the daemon'],
      ['settings', readSettings, 'setMsg', () => set, 'The settings'],
      ['alerts', readAlerts, 'alRead', () => alerts, 'The alerts'],
      ['clock', readClock, 'ckRead', () => clock, 'The clock of the box'],
      ['wifi', readWifi, 'wfRead', () => wifi, 'The network'],
      ['pair', readPair, 'lvRead', () => paired, 'The state of the live link'],
      ['ble', readBle, 'boRead', () => ble, 'The count of failed links'],
      ['memory', readMem, 'mmRead', () => mem, 'The memory lines']
    ];
    const missed = new Set(),
      want = new Set();
    const ALL = READS.map((r) => r[0]);
    /** Reads the named parts, or all. A part that someone asks for during a read waits for its turn. */
    async function load(only) {
      for (const n of only || ALL) want.add(n);
      if (!only) age = Date.now();
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      for (let r = READS.find((x) => want.has(x[0])); r; r = READS.find((x) => want.has(x[0]))) {
        const [name, read, msg, has, what] = r;
        want.delete(name);
        try {
          await read();
          missed.delete(name);
          put(msg, '');
        } catch (e) {
          const gone = e.message === 'status 404';
          if (gone) missed.delete(name);
          else missed.add(name);
          put(msg, `<p class="sm">${st('unk', `${what} did not arrive (${esc(e.message)}).${has() ? ' The page shows its last answer.' : ''}${gone ? '' : ' The page asks again.'}`)}</p>`);
        }
      }
      busy = false;
      next();
    }
    /** The parts of FAST come again each 30 s, and a part that failed after 10 s. Nothing runs when hidden. */
    function next() {
      clearTimeout(timer);
      if (document.hidden) return;
      const again = missed.size > 0;
      timer = setTimeout(() => load(again ? new Set([...missed, ...(Date.now() - fastAt > FAST_MS ? FAST : [])]) : new Set(FAST)), again ? RETRY_MS : FAST_MS);
    }

    /* ── Devices ── */
    const byAddress = (a) => S.devices.find((d) => same(d.address, a)) || ((scan || []).find((d) => same(d.address, a)) ?? { address: a, name: a });
    const lineOf = (a) => {
      const i = S ? S.devices.findIndex((d) => same(d.address, a)) : -1;
      return i >= 0 && $('dm' + i) ? 'dm' + i : 'scMsg';
    };
    async function doScan(btn) {
      if (!(await ask('Scan for devices?', 'The scan shares the radio with the live streams. A stream can have short holes during the scan.', 'Scan'))) return;
      const radio = $('radio').value || '';
      await work('scMsg', 'The scan runs.', [btn], async () => {
        const [s, r] = await post('/api/scan', radio ? { adapter: radio } : {});
        if (!Array.isArray(r)) return [false, `The scan did not work: ${r.error || 'status ' + s}`];
        scan = r;
        put('found', foundHtml(scan));
        return [true, `${many(found(scan).length, 'device')} found.`];
      });
    }
    async function setClock(a, btn) {
      const d = byAddress(a);
      const year = /h10/i.test(`${d.name} ${d.model || ''}`) ? ' The H10 can come back with a date of the year 2000.' : '';
      if (!(await ask(`Set the clock of ${d.name}?`, `The link drops and the recording pauses. One measured press gave two holes of 11 to 44 seconds for each sensor.${year}`, 'Set the clock')))
        return;
      await work(lineOf(a), 'The box sets the clock.', [btn], async () => {
        const r = await guarded('/api/timesync', { address: a }, `Set the clock of ${d.name} now?`, 'The recording of this sensor pauses. Set the clock anyway?', 'Set it anyway');
        return r ? syncText(r[1]) : NO;
      });
    }
    async function setAllClocks(btn) {
      if (
        !(await ask(
          'Set all clocks?',
          `The box sets its own clock, and then the clock of each sensor.${bodyText(S.devices)} Each Polar sensor drops its link and pauses. One measured press gave two holes of 11 to 44 seconds for each sensor. The H10 can come back with a date of the year 2000. The ring sets its own clock, and the box skips the Muse.`,
          'Set all clocks'
        ))
      )
        return;
      await work('scMsg', 'The box sets the clocks.', [btn], async () => {
        const r = await guarded('/api/timesync/all', {}, 'Set all clocks now?', 'The recording of each Polar sensor pauses. Set the clocks anyway?', 'Set them anyway');
        return r ? syncAllText(r[1]) : NO;
      });
    }
    const simple = (a, btn, wait, path, body, good) =>
      work(lineOf(a), wait, [btn], async () => {
        const [, r] = await post(path, body);
        return r.ok ? [true, good] : [false, `The box refused it: ${r.error || r.detail || 'no reason given'}${(r.missing || []).length ? ` (missing: ${r.missing.join(', ')})` : ''}`];
      });
    async function bond(a, btn) {
      await simple(a, btn, 'The box pairs the device.', '/api/bond', { address: a }, 'The device is paired.');
    }
    async function keep(a, btn) {
      const d = (scan || []).find((x) => same(x.address, a)) || byAddress(a);
      const ok = await simple(a, btn, 'The box writes the device.', '/api/remember', MON.guessDevice(d), 'The box remembers the device.');
      if (ok) load();
    }
    async function unbond(a, btn) {
      const d = byAddress(a);
      if (!(await ask(`Remove the Bluetooth bond of ${d.name || a}?`, 'Its stream stops. Pair it again before the next night.', 'Remove the bond'))) return;
      await work(lineOf(a), 'The box removes the bond.', [btn], async () => {
        const [, r] = await post('/api/unbond', { address: a });
        return r.ok ? [true, 'The bond is removed.'] : [false, `The bond is still there: ${r.error || r.detail || 'no reason given'}`];
      });
    }
    async function forget(a, btn) {
      const d = byAddress(a);
      if (!(await ask(`Forget ${d.name || a}?`, 'Its capture stops, its bond goes away, and the box does not look for it again. The files stay.', 'Forget'))) return;
      // The card goes away with the device, so the answer stands above the cards.
      await work('scMsg', 'The box forgets the device.', [btn], async () => {
        const [, r] = await post('/api/forget', { address: a });
        return r.ok === false ? [false, `The box refused it: ${r.error || 'no reason given'}`] : [true, `The box forgot ${d.name || a}.`];
      });
      load();
    }
    async function ringSet(el) {
      if (el.value === '') return;
      const v = Number(el.value);
      await work(lineOf(el.dataset.addr), 'The box sends the value to the ring.', [el], async () => {
        const [, r] = await post('/api/ring/config', { address: el.dataset.addr, field: el.dataset.field, value: v });
        return r.ok ? [true, 'Sent. The card shows the new value after the ring reads it back.'] : [false, `The ring did not take it: ${r.error || 'no reason given'}`];
      });
    }
    async function buzz(a, btn) {
      await work(lineOf(a), 'The ring gets the command.', [btn], async () => {
        const [, r] = await post('/api/ring/buzz', { address: a });
        return r.ok ? [true, 'The box sent the buzz and logged the time.'] : [false, `No buzz: ${r.error || 'no reason given'}`];
      });
    }

    /* ── Settings ── */
    const EMPTY = { settings: {}, streams: {}, rates: {}, sdk_mode: {}, muse_preset: {} };
    /** The streams and the rates as the monitor collects them: the whole list for each device on the page. */
    function streamPart() {
      const out = { streams: {}, rates: {}, muse_preset: {} };
      for (const e of q('input[data-stream]')) {
        out.streams[e.dataset.addr] ??= [];
        if (e.checked) out.streams[e.dataset.addr].push(e.dataset.stream);
      }
      for (const e of q('.ratecarry, .ratesel')) {
        const v = parseInt(e.value, 10);
        if (!Number.isFinite(v)) continue;
        out.rates[e.dataset.addr] ??= {};
        out.rates[e.dataset.addr][e.dataset.rate] = v;
      }
      for (const e of q('.presetsel')) out.muse_preset[e.dataset.addr] = e.value;
      return out;
    }
    /** An empty number box is not a value. It goes back to the value of the box, and it is not sent. */
    function fieldPart() {
      const settings = {};
      for (const e of q('input[data-key]')) {
        if (e.type === 'checkbox') settings[e.dataset.key] = e.checked;
        else if (Number.isFinite(parseFloat(e.value))) settings[e.dataset.key] = parseFloat(e.value);
        else e.value = e.dataset.default;
      }
      return { settings };
    }
    async function save(part, msg, btns) {
      let out = null;
      await work(msg, 'The box writes the change.', btns, async () => {
        const [, r] = await post('/api/settings', { ...EMPTY, ...part });
        out = r;
        // The tile says that a restart is due until the daemon has a new start time.
        if (r.ok && r.restart_needed && (r.changed || []).length) owed = owed || 'settings';
        return savedText(r);
      });
      drawTiles();
      return out && out.ok ? out : null;
    }
    async function saveStreams(restart) {
      const btns = [$('ssNow'), $('ssLater')];
      if (restart && !(await ask('Save the streams and restart the capture now?', `All sensors disconnect for some seconds. The night gets a hole.${bodyText(S.devices)}`, 'Save and restart'))) return;
      const r = await save(streamPart(), 'ssMsg', btns);
      if (!r) return;
      dirty.streams = false;
      if (restart) await daemon('restart', {}, 'ssMsg', btns, savedText(r));
      load();
    }
    async function saveFields(btn) {
      if (!(await ask('Save these settings?', 'Nothing stops now. The daemon uses the old values until you restart it.', 'Save settings'))) return;
      const r = await save(fieldPart(), 'bhMsg', [btn]);
      if (!r) return;
      dirty.fields = false;
      load(new Set(['settings']));
    }
    async function changeSdk(a, btn) {
      const d = setOf({ address: a });
      if (
        !(await ask(
          `Turn the raw mode of ${d.name} ${d.sdk_mode ? 'off' : 'on'}?`,
          `With raw mode on, the ${d.name} sends no pulse interval and no heart rate. The change starts at the next link.`,
          d.sdk_mode ? 'Turn it off' : 'Turn it on'
        ))
      )
        return;
      if (await save({ sdk_mode: { [a]: !d.sdk_mode } }, lineOf(a), [btn])) load(new Set(['settings']));
    }

    /* ── CPAP ── */
    const PULL = {
      last: ['Download last night?', '', 'Download last night'],
      week: ['Download the last 7 nights?', '', 'Download 7 nights'],
      missing: ['Download all nights that are not on the box?', 'One night takes about 20 seconds. ', 'Download all']
    };
    async function pull(scope) {
      const [title, first, yes] = PULL[scope];
      if (!(await ask(title, `${first}The box refuses this while a sensor records on the body. The network of the box stops only when the box uses Wi-Fi as its network.`, yes))) return;
      const btns = q('[data-pull]');
      for (const b of btns) b.dataset.busy = '1';
      await work('cpMsg', 'The download runs. Each night takes about 20 seconds.', btns, async () => pullText(...(await post('/api/cpap/pull', { scope }))));
      for (const b of btns) delete b.dataset.busy;
      pullState();
    }
    const pair = (wait, btn, body, good) =>
      work('lvMsg', wait, [btn], async () => {
        const [s, j] = await post('/api/cpap/pair', body);
        if (s === 501) return [false, 'This daemon has no pairing.'];
        if (!j.ok) return [false, j.error || 'The box gave no reason.'];
        return good(j);
      });
    const startPair = (btn) =>
      pair(
        'The box connects. The machine must be in its Bluetooth pairing mode.',
        btn,
        { action: 'start', ble_addr: $('cpAddr').value.trim() || undefined, adapter: $('cpRadio').value || undefined },
        (j) => {
          $('code').focus();
          return [null, `Type the code that the machine shows.${j.seconds_left ? ` You have ${Math.round(j.seconds_left)} s.` : ''}`];
        }
      );
    const CPAP = {
      find: (btn) =>
        pair('The box looks for the machine for about 6 s.', btn, { action: 'scan', adapter: $('cpRadio').value || undefined }, (j) => {
          if (!j.found.length) return [false, j.detail || 'No machine found.'];
          $('cpAddr').value = j.found[0].addr;
          return [
            true,
            `${many(j.found.length, 'machine')} found: ${j.found.map((h) => `${h.name || 'no name'}${h.rssi == null ? '' : ` (${h.rssi} dBm)`}`).join(', ')}.${j.found.length > 1 ? ' The strongest one is filled in. Make sure that it is yours.' : ''}`
          ];
        }),
      start: startPair,
      confirm: async (btn) => {
        const pin = $('code').value.trim();
        if (!/^\d{4,10}$/.test(pin)) return tell('lvMsg', false, 'Type the code of 4 to 10 digits that the machine shows.');
        const ok = await pair('The box checks the code.', btn, { action: 'passkey', passkey: pin }, (j) => [
          true,
          `The machine is paired.${j.restart_required ? ' Restart the daemon to use the new key.' : ''}`
        ]);
        if (!ok) return;
        $('code').value = '';
        load(new Set(['pair']));
      },
      cancel: async (btn) => {
        $('code').value = '';
        await work('lvMsg', 'The box stops the pairing.', [btn], async () => {
          await post('/api/cpap/pair', { action: 'cancel' });
          return [true, 'The pairing is closed.'];
        });
      },
      forget: async (btn) => {
        if (!(await ask('Delete the stored CPAP key from this box?', 'The next live link cannot start until you pair again. The machine keeps its own entry.', 'Delete the key'))) return;
        await pair('The box deletes the key.', btn, { action: 'forget' }, (j) => [true, j.forgotten ? 'The key is deleted. Pair again before the next live link.' : 'No key was stored.']);
        load(new Set(['pair']));
      },
      stream: (btn) => stream(btn, { action: 'start', sample_interval_ms: parseInt($('cpRate').value, 10) }, 'The live stream runs.'),
      stop: async (btn) => {
        if (await ask('Stop the live CPAP stream?', 'The flow and pressure of this night stop here. The card still records.', 'Stop the stream'))
          await stream(btn, { action: 'stop' }, 'The live stream stopped.');
      }
    };
    const stream = (btn, body, good) =>
      work('lvMsg', body.action === 'stop' ? 'The box stops the stream.' : 'The box opens the link.', [btn], async () => {
        const [s, j] = await post('/api/cpap/stream', body);
        return s === 501 ? [false, 'This daemon has no live CPAP stream.'] : j.ok ? [true, good] : [false, j.error || 'The box refused it.'];
      });

    /* ── Network ── */
    const WIFI = {
      scan: (btn) =>
        work('wfMsg', 'The scan runs.', [btn], async () => {
          const [, r] = await post('/api/wifi/scan', {});
          if (!r.ok) return [false, r.error || 'The scan did not work.'];
          nets = r.networks;
          put('wf', netsHtml(nets));
          return [true, `${many(nets.length, 'network')} found.`];
        }),
      // A name that is typed by hand has no `ssid_hex`: the box then uses the typed name.
      other: () => choose({ ssid: '', security: 'password' }),
      join: async (btn) => {
        const ssid = pick.ssid_hex ? pick.ssid : $('wfName').value.trim();
        if (!ssid) return tell('wfMsg', false, 'Type the name of the network.');
        if (!(await ask(`Join ${ssid}?`, 'The password goes to the box once. A recording goes on, but this page can lose the box when the box changes its network.', 'Join'))) return;
        const body = { ssid, ssid_hex: pick.ssid_hex, security: pick.security, remember: true },
          typed = $('wfPass').value;
        if (pick.security === 'open') body.passphrase = '';
        else if (typed) body.passphrase = typed;
        const ok = await work('wfMsg', 'The box connects.', [btn], async () => {
          const [, r] = await post('/api/wifi/connect', body);
          return r.ok ? [!r.warning, r.warning || 'The box is connected.'] : [false, r.error || 'The box could not connect.'];
        });
        $('wfPass').value = '';
        if (ok) $('wfJoin').hidden = true;
        load(new Set(['wifi']));
      },
      cancel: () => {
        $('wfPass').value = '';
        $('wfJoin').hidden = true;
      },
      off: async (btn) => {
        if (!(await ask('Disconnect the Wi-Fi?', 'If the box has no cable, this page loses the box.', 'Disconnect'))) return;
        await work('wfMsg', 'The box disconnects.', [btn], async () => {
          const [, r] = await post('/api/wifi/disconnect', {});
          return r.ok ? [true, 'The Wi-Fi is disconnected.'] : [false, r.error || 'The box refused it.'];
        });
        load(new Set(['wifi']));
      },
      forget: async (btn) => {
        if (!(await ask('Forget the saved network?', 'The stored key goes away. The box stays on the network until the link ends, and then it cannot return.', 'Forget'))) return;
        await work('wfMsg', 'The box deletes the key.', [btn], async () => {
          const [, r] = await post('/api/wifi/forget', {});
          return r.forgot ? [true, 'The network is forgotten.'] : [null, 'Nothing was saved.'];
        });
        load(new Set(['wifi']));
      }
    };
    function choose(n) {
      pick = n;
      const named = !!n.ssid_hex;
      $('wfName').value = n.ssid;
      $('wfName').disabled = named;
      $('wfPass').value = '';
      $('wfPass').disabled = n.security === 'open';
      const saved = wifi && wifi.saved;
      $('wfHint').textContent =
        n.security === 'open'
          ? 'This network has no password. Each person near it can read its traffic.'
          : named && saved && saved.ssid === n.ssid && saved.has_credential
            ? 'The box holds a key for this network. Leave the password empty to use it.'
            : '';
      $('wfJoin').hidden = false;
      (named ? $('wfPass') : $('wfName')).focus();
    }

    /* ── Clock of the box ── */
    async function clockSave(btn) {
      if (
        !(await ask(
          'Save these time servers and the zone?',
          'The time service starts again. The clock of the box can move a little, and a recording that runs can show a step. A new zone changes the local time in each new file.',
          'Save'
        ))
      )
        return;
      await work('ckMsg', 'The box writes the change.', [btn], async () => {
        const [, r] = await post('/api/clock', { servers: $('ntp').value.trim(), poll_max_sec: +$('every').value });
        if (!r.ok) return [false, r.error || r.detail || 'The box refused the servers.'];
        const zone = $('tz').value.trim();
        if (!zone || (clock && zone === clock.timezone)) return [true, r.detail || 'The servers are saved.'];
        const [, z] = await post('/api/clock/tz', { timezone: zone });
        return z.ok ? [true, 'The servers and the zone are saved.'] : [false, `The servers are saved, but not the zone: ${z.error || z.detail || 'no reason given'}`];
      });
      load(new Set(['clock']));
    }
    async function clockSet(btn) {
      if (!(await ask('Set the clock of the box now?', 'A recording that runs can show a step in time.', 'Set the clock'))) return;
      await work('ckMsg', 'The box asks its source.', [btn], async () => {
        const [, r] = await post('/api/clock/sync');
        return r.ok ? [true, r.detail || 'The box asked its source.'] : [false, r.error || r.detail || 'The box refused it.'];
      });
      load(new Set(['clock']));
    }

    /* ── Alerts ── */
    const alertPost = (btn, body, wait, good) =>
      work('alMsg', wait, [btn], async () => {
        const [, r] = await post('/api/alerts', body);
        if (!r.ok) return [false, r.error || 'The box refused it.'];
        await readAlerts('enabled' in body).catch(() => {});
        return [true, good];
      });
    const ALERT = {
      save: async (btn) => {
        const body = { enabled: $('alOn').checked },
          url = $('alUrl').value.trim();
        if (url) body.webhook_url = url;
        await alertPost(btn, body, 'The box writes the alerts.', 'The alerts are saved.');
      },
      add: async (btn) => {
        const mail = $('alMail').value.trim();
        if (!mail) return tell('alMsg', false, 'Type an e-mail address.');
        if (await alertPost(btn, { email_add: mail }, 'The box adds the e-mail.', 'The e-mail is added.')) $('alMail').value = '';
      },
      test: (btn) =>
        work('alMsg', 'The box sends a test.', [btn], async () => {
          const [, r] = await post('/api/alerts/test', {});
          return r.ok ? [true, r.detail || 'The test is sent. Look at your phone.'] : [false, r.error || r.detail || 'The test did not go out.'];
        }),
      clear: async (btn) => {
        if (await ask('Clear the alert address and each e-mail?', 'The box sends no alert until you type a new one.', 'Clear'))
          await alertPost(btn, { webhook_url: '', emails: [], enabled: false }, 'The box clears the alerts.', 'The alerts are cleared.');
      }
    };
    async function dropMail(i, btn) {
      const hint = alerts.emails[i];
      if (await ask(`Remove ${hint}?`, 'This address gets no more battery alert.', 'Remove'))
        await alertPost(btn, { email_remove: { index: i, hint } }, 'The box removes the e-mail.', 'The e-mail is removed.');
    }

    /* ── Daemon ── */
    /** Asks the box each second until it answers again. The page calls a command done only after that. */
    async function back(msg, tries, was) {
      let away = false;
      for (let i = 1; i <= tries; i++) {
        await new Promise((ok) => setTimeout(ok, 1000));
        try {
          const r = await fetch('/api/version', { cache: 'no-store' });
          if (!r.ok) throw new Error('status ' + r.status);
          const now = await r.json();
          // The old process can still answer for a moment, so the start time decides.
          if (was && now.started && now.started !== was) {
            build = now;
            return [true, 'The daemon is back. It started again.'];
          }
          if (!was && away) return [null, 'The box answers again. The page did not know the old start time, so it cannot say if the daemon started again.'];
        } catch (_) {
          /* The box is away. That is what the page waits for. */
          away = true;
        }
        tell(msg, null, `The page waits for the daemon: ${i} s.`);
      }
      return [null, 'The page did not see a new start of the daemon yet. During a stop this is normal.'];
    }
    async function daemon(verb, extra = {}, msg = 'dmMsg', btns = q('[data-verb]'), saved = null) {
      const end = { restart: 'Restart', stop: 'Stop the capture', reboot: 'Reboot' }[verb];
      let owes = false;
      // After a save, each answer about the restart keeps the answer of the save in front of it.
      const say = ([ok, text]) => (saved ? [saved[0] ? ok : false, `${saved[1]} ${text}`] : [ok, text]);
      const go = async () => {
        let was = null;
        if (end) {
          try {
            was = (await get('/api/version')).started || null;
          } catch (_) {
            /* No old start time: the page then claims no new start. */
          }
        }
        const r = await guarded(
          '/api/daemon',
          { verb, ...extra },
          `${end || 'Do it'} now?`,
          `This ends the recording of this night for these sensors. ${end || 'Do it'} anyway?`,
          `${end || 'Do it'} anyway`
        );
        if (!r) return saved ? [null, 'But the daemon did not restart, so it uses the old values until a restart.'] : NO;
        if (!r[1].ok) return [false, r[1].error || 'The box refused it.'];
        owes = !!r[1].restart_owed;
        if (!end) return [true, r[1].detail || 'Done.'];
        tell(msg, null, r[1].detail || 'The daemon stops.');
        const done = await back(msg, verb === 'reboot' ? 90 : 25, was);
        if (done[0]) owed = '';
        return done;
      };
      await work(msg, 'The box gets the command.', btns, async () => {
        try {
          return say(await go());
        } catch (e) {
          return say(lost(e));
        }
      });
      if (owes) owed = 'code';
      drawTiles();
      if (S) put('he', healthHtml(S, F, build, ble, owed));
      if (
        owes &&
        (await ask(
          'Restart the daemon now?',
          `New code is on the disk, and the daemon still runs the old code. All sensors disconnect for some seconds, and the night gets a hole.${bodyText(S.devices)}`,
          'Restart',
          SECOND_MS
        ))
      )
        await daemon('restart', {}, msg, btns);
    }
    async function control(verb) {
      const c = CONTROLS.find((x) => x.verb === verb),
        extra = {};
      if (verb === 'stop') {
        const m = parseInt($('mins').value, 10);
        if (!(m >= 1 && m <= 480)) return tell('dmMsg', false, 'Type 1 to 480 minutes.');
        extra.minutes = m;
      }
      const [title, ...rest] = c.ask.replace('#', extra.minutes).split('? ');
      if (await ask(title + '?', rest.join('? ') + (c.worn && S ? bodyText(S.devices) : ''), c.go.replace('…', ''))) await daemon(verb, extra);
    }

    /* ── Events ── */
    const ON = {
      scan: doScan,
      allClocks: setAllClocks,
      ssNow: () => saveStreams(true),
      ssLater: () => saveStreams(false),
      bhSave: saveFields,
      ckSave: clockSave,
      ckSet: clockSet
    };
    const DATA = {
      clock: setClock,
      buzz,
      bond,
      keep,
      unbond,
      forget,
      sdk: changeSdk,
      pull: (v) => pull(v),
      cpap: (v, b) => CPAP[v](b),
      wifi: (v, b) => WIFI[v](b),
      join: (v) => choose(nets[+v]),
      alert: (v, b) => ALERT[v](b),
      mail: (v, b) => dropMail(+v, b),
      verb: (v) => control(v),
      cpair: (v) => {
        $('cpAddr').value = v;
        location.hash = '#cpap';
        startPair($('lvStart'));
      }
    };
    document.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'askYes') return settle(true);
      if (b.id === 'askNo') return settle(false);
      if (ON[b.id]) return void ON[b.id](b);
      for (const k of Object.keys(DATA)) if (b.dataset[k] !== undefined) return void DATA[k](b.dataset[k], b);
    });
    // The browser reports a close late. A second question can be open by then, and this close is not its answer.
    $('ask').addEventListener('close', () => $('ask').open || settle(false));
    document.addEventListener('change', (e) => {
      const c = e.target;
      if (c.classList.contains('ringcfg')) ringSet(c);
      else if (c.dataset.stream || c.dataset.key || /\b(ratesel|presetsel)\b/.test(c.className)) {
        dirty[c.dataset.key ? 'fields' : 'streams'] = true;
        drawSizes();
      } else if (c.id === 'wfShow') $('wfPass').type = c.checked ? 'text' : 'password';
    });
    addEventListener('resize', drawCharts);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTimeout(timer);
      else if (Date.now() - age > OLD_MS) load();
      else if (!busy) next();
    });
    for (const id of ['bg1', 'bg2', 'bg3', 'bg4']) put(id, MEASURED);
    put('co', controlsHtml());
    put('found', foundHtml(null));
    put('wf', netsHtml(null));
    put('lvState', st('unk', 'no answer yet'));
    drawClock(false);
    drawAlerts(false);
    drawWifi();
    put('tiles', tilesHtml(null, null, null, null, '', Date.now()));
    run();
    load();
  }
  return {
    bodyText,
    wornText,
    tilesHtml,
    networkOf,
    factsHtml,
    moreHtml,
    cardHtml,
    foundHtml,
    battHtml,
    powerHtml,
    bleHtml,
    memHtml,
    newestRates,
    cardState,
    cardFacts,
    pullText,
    radioOpts,
    netsHtml,
    sourcesHtml,
    clockFacts,
    streamsHtml,
    behaviorHtml,
    savedText,
    alertsState,
    alertsStored,
    syncText,
    syncAllText,
    healthHtml,
    controlsHtml,
    LABEL,
    LABEL2,
    CONTROLS,
    start
  };
})();
if (document.getElementById && document.body.dataset.page === 'system') SYS.start();
