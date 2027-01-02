// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The opening page of the workbench. It asks for `/api/summary` and draws the verdicts of `MON`, which is the
// monitor's own rules (`workbench.shared_script`). This file decides the place of a fact and never its verdict.
const WB = (() => {
  const esc = MON.esc;
  // The four classes of the monitor's pills, as the statuses of this page.
  const PILL = { ok: 'ok', warn: 'part', bad: 'low', idle: 'none' };
  const EDGE = { 'status-ok': 'ok', 'status-caution': 'part', 'status-bad': 'low', border2: 'none' };
  // The name and the source page of each check. A check that is not here keeps the monitor's own name.
  const NAMES = {
    Box: ['Capture host', 'devices'],
    Clock: ['Host clock', 'devices'],
    Alerts: ['Push alerts', 'settings'],
    'System files': ['System files', 'devices'],
    'Disk · free': ['Disk', 'storage'],
    'Tonight (QC)': ['Quality of this night', 'nights'],
    'CPAP capture': ['CPAP capture', 'devices'],
    CPAP: ['CPAP card', 'devices'],
    'GATT table': ['Bluetooth table', 'devices']
  };
  const MEASURED = '<span class="ev ev-measured" role="img" aria-label="Measured" title="Measured"></span><span class="evw">measured</span>';
  // These places have a page here. Each other place is still a view of the present monitor.
  const PAGE = {
    nights: 'workbench-sessions',
    scope: 'workbench-scope',
    storage: 'workbench-archive',
    devices: 'workbench-system',
    cpap: 'workbench-system#cpap',
    settings: 'workbench-system#capture'
  };
  const hrefOf = (to) => PAGE[to] || './#' + to;
  const st = (k, html) => `<span class="st ${k}">${html}</span>`;
  // "All streaming" in the monitor counts devices, and the count beside it counts streams. So each one gets its name.
  const linkedText = () => esc('devices ' + MON.linkedWhy().replace('all streaming', 'each one sends a stream'));
  // A "<" that stays after the tags go can come only from an attribute that a browser wrote without an escape.
  const plain = (h) =>
    h
      .replace(/:?<br>/g, (m) => (m[0] === ':' ? ': ' : '; '))
      .replace(/<[^>]*>/g, '')
      .replace(/</g, '&lt;')
      .replace(/\s+/g, ' ')
      .trim();

  /** The monitor's box-health strip as rows. Every text in it is already escaped. */
  function boxCards(html) {
    return html
      .split('<div class="ov-stat"')
      .slice(1)
      .map((c) => {
        const edge = /^[^>]*border-left-color:\s*var\(--([\w-]+)\)/.exec(c);
        const lab = plain(/<div class="lab">([\s\S]*?)<\/div>/.exec(c)[1]);
        const subs = [...c.matchAll(/<div class="sub[^"]*">([\s\S]*?)<\/div>/g)].map((m) => plain(m[1])).filter(Boolean);
        const [name, to] = NAMES[lab] || [lab, 'devices'];
        return { name, to, k: (edge && EDGE[edge[1]]) || 'none', word: plain(/<div class="val"[^>]*>([\s\S]*?)<\/div>/.exec(c)[1]), detail: subs.join(' · ') };
      });
  }

  /** One pill of the monitor's side bar as a row, or null when the monitor hides it. */
  function pillRow(id, name, to, idle) {
    const E = MON.els;
    if (E[id + 'Card'] && E[id + 'Card'].hidden) return null;
    const cls = E[id + 'Pill'].className.replace('data-pill', '').trim();
    return { name, to, k: cls === 'idle' && idle ? idle : PILL[cls] || 'unk', word: esc(E[id + 'Text'].textContent), detail: esc((E[id + 'Detail'] || E[id + 'Target']).textContent) };
  }

  const chipText = (h) => plain(h).replace(/^[^\w+-]+/, '');
  const chipCls = (h) => (/class="clk (\w+)"/.exec(h) || [])[1];
  /** The chips of the monitor in one text, as plain words. */
  const chipsOf = (h) => h.split('</span>').map(chipText).filter(Boolean).join(', ');
  const chipWhy = (h) => plain((/title="([^"]*)"/.exec(h) || [])[1] || '');

  function streamRows(s) {
    const out = [];
    for (const d of s.devices) {
      const bad = s.streams
        .filter((x) => x.active && MON.deviceForStream(x.key) === d)
        .map((x) => ({ x, v: MON.streamState(x, d) }))
        .filter((o) => o.v.cls === 'warn' || o.v.cls === 'bad');
      const by = {};
      for (const o of bad) {
        by[o.v.txt] ??= [];
        by[o.v.txt].push(o);
      }
      const since = typeof d.last_sample === 'string' ? 'last sample ' + d.last_sample.slice(11, 16) : '';
      for (const [txt, os] of Object.entries(by))
        out.push({
          name: `${esc(d.name)}: ${esc(txt)}`,
          to: 'scope',
          k: os[0].v.cls === 'bad' ? 'low' : 'part',
          word: '',
          detail: `${os.map((o) => esc(o.x.label || o.x.key)).join(', ')}. ${esc(os[0].v.why)}`,
          since: esc(since)
        });
      const wf = MON.writeFailChip(d);
      if (wf) out.push({ name: `${esc(d.name)}: ${chipText(wf)}`, to: 'devices', k: chipCls(wf) === 'bad' ? 'low' : 'part', word: '', detail: chipWhy(wf), since: '' });
      if (d.battery_alert)
        out.push({
          name: `${esc(d.name)}: battery ${esc(d.battery_alert.pct)} %`,
          to: 'devices',
          k: MON.battClass(d.battery_alert.pct) === 'bad' ? 'low' : 'part',
          word: '',
          detail: 'The box sent a push alert for this level.',
          since: esc(d.battery_alert.at || '')
        });
    }
    // A stream that no one device owns still has a state.
    for (const x of s.streams) {
      if (!x.active || MON.deviceForStream(x.key)) continue;
      const v = MON.streamState(x, null);
      if (v.cls === 'warn' || v.cls === 'bad') out.push({ name: `${esc(x.label || x.key)}: ${esc(v.txt)}`, to: 'scope', k: 'part', word: '', detail: esc(v.why), since: '' });
    }
    return out;
  }

  /** All facts of one answer: `main` and `more` are the health table, `att` is what needs attention. */
  function facts(s) {
    MON.load(s);
    MON.renderBoxHealth(s.storage, s.qc, s.host, s.alerts, s.host_clock, s.cpap, s.cpap_live, s.heartbeat_ms, s.gatt);
    MON.renderStoragePill(s.storage);
    MON.renderAutopull(s.autopull);
    MON.renderRadioDistress(s.radio_distress, s.radio_distress_adapter, s.radio_switches);
    MON.renderPower(s.power);
    MON.renderHostLoad(s.loop, s.gates, s.tasks);
    MON.renderBle(s.ble);
    MON.renderLiveLoss(s.live_loss);
    MON.renderSolidNight(s.solid);
    MON.renderSideStats();
    const cards = boxCards(MON.els.boxHealth.innerHTML);
    const take = (name) => {
      const i = cards.findIndex((c) => c.name === name);
      return i < 0 ? null : cards.splice(i, 1)[0];
    };
    const none = (name, to, detail) => ({ name, to, k: 'unk', word: 'no answer', detail });

    const probs = streamRows(s);
    const active = s.streams.filter((x) => x.active).length;
    const count = MON.els.ovGridTitle.textContent.replace(/^Streams · /, '');
    const streams = {
      name: 'Streams',
      to: 'scope',
      derived: true,
      k: !active ? 'none' : probs.some((p) => p.to === 'scope') ? 'part' : 'ok',
      word: active ? esc(count) : 'none started',
      detail: linkedText()
    };

    const clocks = s.devices.map((d) => ({ d, c: MON.clockStatus(d), chip: MON.clkChip(d) })).filter((o) => o.c || o.chip);
    const rank = { ok: 0, warn: 1, bad: 2 };
    const worst = Math.max(...clocks.map((o) => (o.c ? rank[o.c.cls] : 0)), 0);
    const sensors = {
      name: 'Sensor clocks',
      to: 'devices',
      k: !clocks.length ? 'none' : ['ok', 'part', 'low'][worst],
      word: !clocks.length ? 'no sensor linked' : ['no fault seen', 'see detail', 'fault'][worst],
      detail: clocks.map((o) => `${esc(o.d.name)}: ${chipsOf(o.chip)}`).join(' · ')
    };

    const a = s.archive;
    const notCopied = Object.keys((a && a.failed) || {});
    const off = esc(MON.els.storeTarget.textContent);
    const copy = !a
      ? none('Copy to the archive', 'storage', 'no copy has run since the start of the box')
      : {
          name: 'Copy to the archive',
          to: 'storage',
          k: notCopied.length || a.verified === false ? 'part' : a.last ? 'ok' : 'unk',
          word: notCopied.length || a.verified === false ? 'not complete' : a.last ? 'done' : 'no result',
          detail: [off, a.verified === false && a.detail ? esc(a.detail) : ''].filter(Boolean).join(' · ')
        };

    const adapter = {
      name: 'Bluetooth adapter',
      to: 'devices',
      k: s.adapter_present === false || (s.adapter_present && s.adapter_listed === false) ? 'low' : s.adapter && s.adapter_present ? 'ok' : 'unk',
      word: s.adapter_present === false ? 'absent' : s.adapter_present && s.adapter_listed === false ? 'not listed' : s.adapter && s.adapter_present ? 'present' : 'no answer',
      detail: esc(MON.adapterInfoText(s))
    };

    const radio =
      pillRow('rd', 'Bluetooth radio', 'devices', Object.values(s.radio_distress || {}).some((v) => v && v.reason === 'link-down') ? 'none' : 'unk') ||
      none('Bluetooth radio', 'devices', 'the scan has not run yet');
    const main = [take('Capture host') || none('Capture host', 'devices', ''), streams, radio, take('Host clock') || none('Host clock', 'devices', 'the time service gave no result'), sensors, copy];
    const store = pillRow('store', 'Storage', 'storage', 'unk');
    const more = [
      adapter,
      ...cards,
      // The strip names a low disk already. The pill adds only the retention that is held.
      store && store.k === 'low' ? store : null,
      s.storage ? null : none('Disk', 'storage', ''),
      pillRow('sn', 'Verdict of the last night', 'nights', s.solid && s.solid.status === 'UNKNOWN' ? 'rec' : 'none'),
      pillRow('ll', 'Open files', 'devices'),
      // For these two, the monitor's quiet color still means a fault that is there now.
      pillRow('pw', 'Ring power', 'devices', 'part'),
      pillRow('hl', 'Event loop', 'devices', 'part'),
      pillRow('ble', 'Bluetooth operations', 'devices', 'none'),
      pillRow('ap', 'Automatic copy of the ring', 'devices', 'none'),
      ...s.devices.map((d) => {
        const c = MON.retryChip(d);
        return c ? { name: `${esc(d.name)}: next try`, to: 'devices', k: 'none', word: chipText(c), detail: chipWhy(c) } : null;
      })
    ].filter(Boolean);
    const all = [...main, ...more];
    const order = { low: 0, part: 1 };
    // The Streams row repeats its devices, so the list names the devices only.
    const att = [...probs, ...all.filter((r) => !r.derived)].filter((r) => r.k in order).sort((x, y) => order[x.k] - order[y.k]);
    return { main, more, att, unknown: all.filter((r) => r.k === 'unk'), count: active ? count : '', store };
  }

  /** The state of the page. `last` is the time of the last good answer on this screen's clock, or null. `fault` is
   *  the text of an error in this page's own code: the box did answer then, and the page cannot draw the answer. */
  function stateOf(s, last, failed, now, fault) {
    if (last == null) return failed ? 'error' : 'loading';
    if (fault) return failed ? 'error' : 'fault';
    if (failed || now - last > MON.STATE_STALE_MS) return 'old';
    return s.devices.length ? 'normal' : 'empty';
  }

  const ago = (ms) => MON.agoSecs(ms / 1000);
  const rowHtml = (r) => `<tr><td>${r.name}</td><td>${st(r.k, r.word)}</td><td>${r.detail}</td></tr>`;

  function tilesHtml(s, f) {
    const n = f.att.length,
      u = f.unknown.length;
    // With no device there is nothing to capture, so an empty list is not a good result.
    const bare = !n && !s.devices.length;
    const k = f.att.some((r) => r.k === 'low') ? 'low' : n ? 'part' : u ? 'unk' : bare ? 'none' : 'ok';
    const say = n ? `${n} item${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} attention` : bare ? 'No device is set up' : 'No item needs attention';
    const tile = (to, i, b, small) =>
      `<a class="tile" href="${hrefOf(to)}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${i}"/></svg><div><b>${b}</b><small>${small}</small></div></a>`;
    const clock = f.main.find((r) => r.name === 'Host clock');
    const linked = s.devices.filter((d) => d.connected).length;
    const free = s.storage && s.storage.free_gb != null;
    return [
      `<div class="tile"><span class="seal ${k}" aria-hidden="true">${n || (u ? '?' : bare ? '–' : '✓')}</span><div><b>${say}</b><small>${u ? `${u} check${u === 1 ? '' : 's'} gave no result: ${f.unknown.map((r) => r.name).join(', ')}` : bare ? 'The checks of the box gave no fault.' : 'Each check gave a result.'}</small></div></div>`,
      tile('scope', 'pulse', f.count ? esc(f.count).replace(/ live$/, '') : 'none', st(f.main[1].k, 'streams live')),
      tile('devices', 'chip', `${linked} of ${s.devices.length}`, linkedText()),
      tile(
        'storage',
        'disk',
        free ? `${MEASURED}${esc(s.storage.free_gb)} GB` : 'no answer',
        st(f.store.k, free ? `free${s.storage.free_pct != null ? `, ${esc(s.storage.free_pct)} %` : ''}` : 'disk')
      ),
      tile('devices', 'clock', clock.word, st(clock.k, 'host clock'))
    ].join('');
  }

  const attHtml = (f) =>
    f.att
      .map(
        (r) =>
          `<tr><td>${st(r.k, `<b>${r.name}</b>`)}</td><td>${r.word}${r.word && r.detail ? '. ' : ''}${r.detail}</td><td>${r.since || ''}</td><td><a class="btn" href="${hrefOf(r.to)}">${{ scope: 'See the channel', nights: 'Open the nights', storage: 'Open the archive', settings: 'Open the settings' }[r.to] || 'Open the devices'}</a></td></tr>`
      )
      .join('');

  /* ── The nights ── */
  const CELL = { ok: 'Complete', part: 'Partial', low: 'Short', rec: 'Coverage not measured', unk: 'Unknown', none: 'Not recorded', unworn: 'Not worn' };
  const AUDIT = { ok: 'ok', low: 'low', unk: 'unk', probe: 'none', none: 'none' };
  const cellWord = (n, d) => {
    const k = MON.nCls(n, d);
    return k === 'none' ? MON.nNone(n, CELL.none) : k === 'unk' && MON.nWaits(n) ? MON.nWaits(n) : CELL[k];
  };

  /** The heading of the newest night. A night that still records, or that has no result yet, is not "last night". */
  function newestHtml(n) {
    if (!n) return ['Last night, ', ''];
    const [t, why] = MON.nSolidTxt(n.night),
      waits = MON.nWaits(n);
    const audit = st(AUDIT[MON.nSolidCls(n.night)], esc(t === '—' ? why : `${t} · ${why}`));
    return [waits ? 'Newest night, ' : 'Last night, ', (waits ? st('rec', esc(waits)) + ' ' : '') + audit];
  }

  function recentHtml(rows) {
    if (!rows.length) return '<p>No night is recorded yet.</p>';
    const devs = MON.NIGHT_DEVICES.filter((d, i) => i < 4 || rows.some((n) => MON.nHas(n, d.k)));
    return `<table><thead><tr><th>Night</th>${devs.map((d) => `<th title="${esc(d.sub)}">${esc(d.name)}</th>`).join('')}<th>Audit</th></tr></thead><tbody>${rows
      .map((n) => {
        const [t, why] = MON.nSolidTxt(n.night);
        return `<tr><td class="mono">${esc(n.night)}</td>${devs
          .map((d) => {
            const w = esc(cellWord(n, d));
            return `<td><span class="st ${MON.nCls(n, d)}" role="img" aria-label="${w}" title="${w}"></span></td>`;
          })
          .join(
            ''
          )}<td title="${esc(why)}">${st(AUDIT[MON.nSolidCls(n.night)], esc(t === '—' ? why : t))}${MON.nSolidCls(n.night) === 'low' ? `<br><span class="dim sm">${esc(why)}</span>` : ''}</td></tr>`;
      })
      .join('')}</tbody></table>`;
  }

  function recordedHtml(n) {
    const none = '<span class="dim">none</span>';
    return `<table><thead><tr><th>Device</th><th>State</th><th class="n">Hours</th><th class="n">Lost</th></tr></thead><tbody>${MON.NIGHT_DEVICES.filter((d, i) => i < 4 || MON.nHas(n, d.k))
      .map((d) => {
        const v = n[d.node],
          has = MON.nHas(n, d.k) && v;
        const lost = has ? MON.nLost(v).replace(' lost', '') : '';
        return `<tr><td>${esc(d.name)}</td><td>${st(MON.nCls(n, d), esc(cellWord(n, d)) + (has ? esc(MON.nOneOf(v)) : ''))}</td><td class="n">${has && v.hours != null ? `${MEASURED}${(+v.hours).toFixed(1)} h` : none}</td><td class="n">${lost ? MEASURED + esc(lost) : '<span class="dim">not measured</span>'}</td></tr>`;
      })
      .join('')}</tbody></table>`;
  }

  function appsHtml(n) {
    return MON.NIGHT_COLS.map((c) => {
      const v = n[c],
        why = MON.NIGHT_WHY_NOT[c];
      const has = v && Array.isArray(v.files) && v.files.length > 0;
      const [k, t] = why ? ['none', 'needs a different input'] : has && v.loadable !== false ? ['ok', 'opens'] : ['none', 'no input in this night'];
      return `<div${why ? ` title="${esc(why)}"` : ''}><b>${esc(c)}</b>${st(k, t)}</div>`;
    }).join('');
  }

  /* ── The strip of the last night ── */
  const LANE = { captured: ['var(--sig)', 1], degraded: ['var(--st-part)', 0.6], nosignal: ['url(#hatch)', 1], wedged: ['var(--st-low)', 1], gap: ['url(#hatch)', 0.6], idle: ['url(#hatch)', 0.3] };
  const p2 = (x) => String(x).padStart(2, '0');
  // The bounds are seconds. The writer's offset takes an absolute bound back to the box's own wall clock. An
  // absolute bound with no offset has no wall clock: the shift is null, and the strip then shows no time.
  function shiftOf(tl) {
    const o = tl.writer_offset || {};
    if (o.frame !== 'absolute') return 0;
    return typeof o.offset_sec === 'number' ? o.offset_sec : null;
  }
  function clockOf(shift) {
    return (t) => {
      const d = new Date((t - shift) * 1000);
      return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
    };
  }
  function lanesOf(tl) {
    return tl.devices
      .map((d) => {
        const keys = Object.keys(d.streams || {});
        const key = ['ecg', 'ppg', 'spo2'].find((k) => keys.includes(k)) || keys[0];
        const x = key && d.streams[key];
        return x && x.states && x.states.length ? { name: d.name, key, x, rssi: d.rssi } : null;
      })
      .filter(Boolean);
  }
  /** The signal strength below one lane. The scale is fixed, as in the monitor: a scale of its own would draw a
   *  steady strong link as rough as a weak one. An absent reading breaks the line. */
  const RSSI_LO = -100,
    RSSI_HI = -40;
  function rssiHtml(rssi, L, R, y, W) {
    const v = Array.isArray(rssi) ? rssi : [];
    let d = '',
      pen = false;
    v.forEach((a, i) => {
      if (a == null) {
        pen = false;
        return;
      }
      const x = L + ((i + 0.5) / v.length) * (W - L - R),
        q = (Math.min(RSSI_HI, Math.max(RSSI_LO, a)) - RSSI_LO) / (RSSI_HI - RSSI_LO);
      // A reading with no neighbour is a dot, so it stays in view.
      d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${(y + 21 * (1 - q)).toFixed(1)}${pen ? '' : 'h.1'}`;
      pen = true;
    });
    return `<text x="${W}" y="${y + 7}" text-anchor="end">−40</text><text x="${W}" y="${y + 21}" text-anchor="end">−100</text><line x1="${L}" x2="${W - R}" y1="${y + 21}" y2="${y + 21}" stroke="var(--border)"/>${d ? `<path d="${d}" fill="none" stroke="var(--text2)" stroke-width="1.3" stroke-linecap="round"/>` : ''}`;
  }
  /** `sig` adds the signal strength of each device below its lane. */
  function stripHtml(tl, W, sig) {
    const lanes = lanesOf(tl);
    if (!lanes.length || !(tl.t1 > tl.t0)) return '<p class="dim">No device wrote a file for this night, so there is no strip.</p>';
    const L = W < 500 ? 84 : 130,
      R = sig ? 38 : 6,
      lh = sig ? 54 : 26,
      H = lanes.length * lh + 22,
      shift = shiftOf(tl),
      hm = clockOf(shift);
    const X = (t) => L + ((t - tl.t0) / (tl.t1 - tl.t0)) * (W - L - R);
    const step = [900, 1800, 3600, 7200, 14400].find((k) => (tl.t1 - tl.t0) / k <= (W - L) / 60) || 28800;
    const span = (a, b) => (shift == null ? '' : `${hm(a)}–${hm(b)} · `);
    let g = '';
    if (shift != null)
      for (let t = Math.ceil((tl.t0 - shift) / step) * step + shift; t <= tl.t1; t += step)
        g += `<line x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="0" y2="${H - 18}" stroke="var(--border)"/><text x="${Math.min(X(t), W - R - 14).toFixed(1)}" y="${H - 4}" text-anchor="middle">${hm(t)}</text>`;
    lanes.forEach((l, i) => {
      const y = i * lh,
        n = l.x.states.length;
      g += `<text class="l" x="0" y="${y + 17}">${esc(l.name.length > (L > 100 ? 17 : 10) ? l.name.slice(0, L > 100 ? 16 : 9) + '…' : l.name)}</text>`;
      for (let a = 0; a < n; ) {
        let b = a;
        const k = l.x.states[a];
        while (b < n && l.x.states[b] === k) b++;
        const [fill, h] = LANE[k] || LANE.idle,
          at = (q) => tl.t0 + ((tl.t1 - tl.t0) * q) / n,
          x0 = X(at(a));
        g += `<rect x="${x0.toFixed(1)}" y="${(y + 4 + 18 * (1 - h)).toFixed(1)}" width="${Math.max(1, X(at(b)) - x0).toFixed(1)}" height="${18 * h}" fill="${fill}"><title>${esc(l.name)} · ${span(at(a), at(b))}${esc((MON.TL_STATE[k] || MON.TL_STATE.idle).t)}</title></rect>`;
        a = b;
      }
      if (sig) g += rssiHtml(l.rssi, L, R, y + 28, W);
    });
    // The end of the last part that holds data. Its step is one bucket, so the text says "about".
    const endOf = (x) => {
      const i = Math.max(x.states.lastIndexOf('captured'), x.states.lastIndexOf('degraded'));
      return i < 0 || shift == null ? '' : ` · last data at about ${hm(tl.t0 + ((tl.t1 - tl.t0) * (i + 1)) / x.states.length)}`;
    };
    return `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Coverage of each device${shift == null ? '' : `, ${hm(tl.t0)} to ${hm(tl.t1)}`}. ${esc(lanes.map((l) => `${l.name}: ${MON.coverageText(l.x)}`).join('. '))}">${g}</svg><p class="note">${lanes.map((l) => `${MEASURED}${esc(l.name)} (${esc(l.key.toUpperCase())}) ${esc(MON.coverageText(l.x))}${endOf(l.x)}`).join('<br>')}${shift == null ? `<br>${st('unk', 'The clock offset of this night is absent, so the strip shows no time.')}` : ''}</p>`;
  }
  const legHtml = () =>
    ['captured', 'degraded', 'nosignal', 'wedged', 'gap', 'idle']
      .map(
        (k) =>
          `<span><svg viewBox="0 0 16 12" aria-hidden="true"><rect x="0" y="${12 * (1 - LANE[k][1])}" width="16" height="${12 * LANE[k][1]}" fill="${LANE[k][0]}"/></svg>${esc(MON.TL_STATE[k].t)}</span>`
      )
      .join('');

  function battHtml(devices, hist) {
    const names = [...new Set([...devices.filter((d) => d.battery != null).map((d) => d.name), ...Object.keys(hist)])];
    if (!names.length) return '<p class="dim">No battery reading yet.</p>';
    return `<table><tbody>${names
      .map((n) => {
        const d = devices.find((x) => x.name === n),
          h = hist[n];
        const p = d && d.battery != null ? d.battery : h ? h.last : null;
        const k = { bad: 'low', warn: 'part', ok: 'ok' }[MON.battClass(p)] || 'unk';
        const d24 = h && h.d24 != null ? `${MEASURED}${h.d24 > 0 ? '+' : ''}${esc(h.d24)} % in 24 h` : '';
        return `<tr><td>${esc(n)}</td><td class="spark">${MON.battSpark(h && h.points)}</td><td class="n">${MEASURED}${st(k, p == null ? 'unknown' : `${esc(p)} %`)}<br><span class="dim sm">${[d24, esc(MON.battAsOf(d, h))].filter(Boolean).join('<br>')}</span></td></tr>`;
      })
      .join('')}</tbody></table>`;
  }

  /** The badge of a grade, with its word. */
  const evOf = (e) => {
    const w = e === 'heuristic' ? 'rule of thumb' : esc(e);
    return `<span class="ev ev-${esc(e)}" role="img" aria-label="${w}" title="${w}"></span><span class="evw">${w}</span>`;
  };
  /* ── The night of a page ── */
  const SOLID = { ok: 'solid', low: 'not solid', unk: 'unknown', probe: 'probe night', none: 'not judged' };
  /** The verdict of one row: [status, word, reason]. A daytime recording has none of its own. */
  function solid(n) {
    if (n.daytime) return ['none', SOLID.none, 'a daytime recording'];
    const k = MON.nSolidCls(n.night),
      [t, why] = MON.nSolidTxt(n.night);
    return [k, t === '…' ? '…' : SOLID[k] || SOLID.unk, why];
  }
  const startOf = (n) => (typeof n.recording_start === 'string' ? n.recording_start.slice(11, 16) : '');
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
  /** The row of an address: {n, missing}. An address with a date only means the night, before a daytime row of it. */
  function find(rows, key) {
    const same = rows.filter((n) => n.night === key),
      n = rows.find((x) => MON.nRowKey(x) === key) || same.find((x) => !x.daytime) || same[0];
    return { n: n || rows[0], missing: key && !n ? key.replace('@', ' ') : '' };
  }

  /* ── The page ── */
  /** An address `#name` goes to that part of the page. The page grows above the part when its data arrives, so a page
   *  calls the result after each such step. It goes there again until the person moves the page. */
  function lander() {
    let to = /^#\w+$/.test(location.hash) ? location.hash.slice(1) : '';
    for (const k of ['wheel', 'touchstart', 'keydown', 'pointerdown'])
      addEventListener(
        k,
        () => {
          to = '';
        },
        { passive: true }
      );
    return () => {
      const part = to && document.getElementById(to);
      if (part) part.scrollIntoView();
    };
  }
  const POLL_MS = 5000,
    SLOW_MS = 300000,
    WAIT_MS = 60000;
  /** What each page of the workbench has: the poll of the short state, the banner, the pill, the foot and the keys.
   *  `draw(s, f)` runs after each good answer, and `after(s)` after each one that the page could draw.
   *  `own` is for a page with its own data, which stays in view when the short state is late. It is the sentence that
   *  says so. */
  function shell({ draw, after = () => {}, own = '' }) {
    const $ = (id) => document.getElementById(id);
    let S = null,
      F = null,
      last = null,
      failed = false,
      fault = '',
      began = Date.now(),
      busy = false,
      tick = 0;
    // A write only when the text differs: an open list or a selection then lives through the next answer.
    const seen = {};
    const put = (id, html) => {
      if (seen[id] !== html) {
        seen[id] = html;
        $(id).innerHTML = html;
      }
    };

    async function get(url, opt) {
      const c = new AbortController(),
        t = setTimeout(() => c.abort(), 20000);
      try {
        const r = await fetch(url, { cache: 'no-store', signal: c.signal, ...opt });
        if (!r.ok) throw new Error('status ' + r.status);
        return await r.json();
      } catch (e) {
        throw Object.assign(new Error(e.message), { net: true });
      } finally {
        clearTimeout(t);
      }
    }
    function drawState() {
      const now = Date.now(),
        k = stateOf(S, last, failed, now, fault);
      document.body.dataset.state = k;
      if (!own) {
        $('wait').hidden = k !== 'loading';
        $('view').hidden = S == null || k === 'fault' || k === 'error';
        $('lastAnswer').textContent = last == null ? 'none yet' : ago(now - last);
      }
      put(
        'banner',
        k === 'loading'
          ? own
            ? ''
            : `<div class="msg"><b>Waiting for the first answer</b>The page asked the box ${ago(now - began)}. It shows no figure until the answer arrives.</div>`
          : k === 'error'
            ? '<div class="msg err"><b>The box does not answer</b>The page tries again each 5 s. The capture can still run, because this page does not control it. Check the power and the network of the box first.</div>'
            : k === 'fault'
              ? `<div class="msg err"><b>This page has a fault</b>The box answered, but the page cannot draw the answer (${esc(fault)}). The capture does not depend on this page. Open the <a href="./">present monitor</a>.</div>`
              : k === 'old'
                ? `<div class="msg old"><b>Old data: the last answer came ${ago(now - last)}</b>${own ? own + ' The state of the box is' : 'All figures below are'} from ${esc((S.host_time || '').slice(11))} box time${own ? ', and it can be wrong now.' : '. They can be wrong now.'}</div>`
                : k === 'empty'
                  ? '<div class="msg"><b>No device is set up</b>The box works, but it has no remembered device. Open the <a href="workbench-system#devices">devices</a> and start a scan.</div>'
                  : ''
      );
      const n = F ? F.att.length : 0,
        fresh = k === 'normal' || k === 'empty';
      const pk = !fresh ? (k === 'error' || k === 'fault' ? 'low' : 'unk') : F.att.some((r) => r.k === 'low') ? 'low' : n ? 'part' : F.unknown.length ? 'unk' : k === 'empty' ? 'none' : 'ok';
      const pill = `<span class="pill ${pk}">${st(pk, !fresh ? { loading: 'Waiting', error: 'No answer', old: 'Old data', fault: 'Page fault' }[k] : n ? `${n} need${n === 1 ? 's' : ''} attention` : F.unknown.length ? `${F.unknown.length} unknown` : k === 'empty' ? 'No device' : 'No item')}</span>`;
      put('pill', own ? `<a href="workbench">${pill}</a>` : pill);
      const foot = (r) => (fresh && r ? st(r.k, r.word) : st('unk', k === 'loading' ? 'waiting' : 'unknown'));
      put('footHost', foot(F && F.main[0]));
      put('footClock', foot(F && F.main[3]));
    }
    const fail = (id, what) => (e) =>
      put(id, `<p>${st('unk', e.net ? `${what} did not arrive (${esc(e.message)}). The page asks again.` : `This page has a fault. It cannot draw this part (${esc(e.message)}).`)}</p>`);

    async function poll() {
      if (busy) return;
      busy = true;
      let s = null;
      try {
        s = await get('/api/summary');
        last = Date.now();
        failed = false;
      } catch (_) {
        failed = true;
      }
      if (s) {
        try {
          F = facts(s);
          S = s;
          draw(S, F);
          fault = '';
        } catch (e) {
          fault = e.message || 'no text';
        }
      }
      busy = false;
      drawState();
      if (S) after(S);
    }
    // No timer runs behind a hidden tab. The first look at the tab asks again.
    function run() {
      clearInterval(tick);
      if (document.hidden) return;
      if (last == null) began = Date.now();
      drawState();
      poll();
      tick = setInterval(() => {
        drawState();
        poll();
      }, POLL_MS);
    }
    const setTheme = (l) => document.body.classList.toggle('light', l);
    try {
      setTheme(localStorage.getItem('vigil-theme') === 'light');
    } catch (_) {
      /* a browser can refuse the store; the page is then dark */
    }
    $('theme').onclick = () => {
      const l = !document.body.classList.contains('light');
      setTheme(l);
      try {
        localStorage.setItem('vigil-theme', l ? 'light' : 'dark');
      } catch (_) {
        /* the choice then holds for this page only */
      }
    };
    let g = 0;
    addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
      if (e.key === 'g') {
        g = Date.now();
        return;
      }
      const a = Date.now() - g < 1500 && [...document.querySelectorAll('[data-k]')].find((x) => x.dataset.k === e.key);
      g = 0;
      if (a) a.click();
    });
    document.addEventListener('visibilitychange', run);
    return { $, put, get, fail, run, state: () => S };
  }

  function start() {
    let rows = null,
      hist = null,
      tl = null,
      slowAt = 0,
      slowBusy = false,
      pending = 0;
    const { $, put, get, fail, run, state } = shell({
      draw: drawFacts,
      after: () => {
        if (Date.now() - slowAt > (pending ? WAIT_MS : SLOW_MS)) slow();
      }
    });
    function drawFacts(S, F) {
      $('hostTime').textContent = (S.host_time || '').replace('T', ' ');
      put('tiles', tilesHtml(S, F));
      $('attPane').hidden = !F.att.length;
      put('att', attHtml(F));
      put('health', F.main.map(rowHtml).join(''));
      put('more', F.more.map(rowHtml).join(''));
      $('moreT').textContent = `${F.more.length} more checks`;
      if (hist) put('batt', battHtml(S.devices, hist));
    }
    function drawNights() {
      put('recent', recentHtml(rows));
      const n = rows[0];
      put('lnName', n ? esc(n.night) : 'none');
      const [title, audit] = newestHtml(n);
      put('lnTitle', title);
      put('lnAudit', audit);
      $('lnOpen').hidden = !n;
      put('recorded', n ? recordedHtml(n) : '<p>No night is recorded yet.</p>');
      put('apps', n ? appsHtml(n) : '<p>No night is recorded yet.</p>');
    }
    const drawStrip = () => {
      if (tl) put('ln', stripHtml(tl, Math.max(300, $('ln').clientWidth - 18)));
    };
    async function slow() {
      if (slowBusy) return;
      slowBusy = true;
      slowAt = Date.now();
      pending = 0;
      const battery = get('/api/battery')
        .then((j) => {
          hist = j.devices || {};
          put('batt', battHtml(state().devices, hist));
        })
        .catch((e) => {
          pending = 1;
          if (!hist || !e.net) fail('batt', 'The battery history')(e);
        });
      await get('/api/nights?n=5&lists=0')
        .then(async (j) => {
          if (j.error) throw Object.assign(new Error(j.error), { net: true });
          rows = j.nights.map(MON.nUnfoldRow).reverse();
          if (j.pending) pending = 1;
          MON.loadNightRows(rows, drawNights);
          drawNights();
          // The last night can get its verdict while the page is open, so its answer is asked for again.
          for (const n of rows) if (MON.NIGHT_SOLID[n.night] && MON.NIGHT_SOLID[n.night].state !== 'ok') delete MON.NIGHT_SOLID[n.night];
          const strip = rows.length
            ? get(`/api/timeline?night=${encodeURIComponent(rows[0].night)}&buckets=240`)
                .then((x) => {
                  tl = x;
                  drawStrip();
                })
                .catch((e) => {
                  pending = 1;
                  if (!tl || !e.net) fail('ln', 'The strip')(e);
                })
            : put('ln', '<p>No night is recorded yet.</p>');
          await Promise.all([MON.nLoadSolid(rows.map((n) => n.night)), strip]);
        })
        .catch((e) => {
          pending = 1;
          if (!rows || !e.net) ['recent', 'recorded', 'apps', 'ln'].forEach((id) => fail(id, 'The list of nights')(e));
        });
      await battery;
      slowBusy = false;
    }
    put('leg', legHtml());
    addEventListener('resize', drawStrip);
    run();
  }
  return {
    boxCards,
    facts,
    stateOf,
    tilesHtml,
    attHtml,
    newestHtml,
    recentHtml,
    recordedHtml,
    appsHtml,
    stripHtml,
    legHtml,
    battHtml,
    lander,
    shell,
    start,
    st,
    plain,
    chipsOf,
    chipWhy,
    chipCls,
    PILL,
    shiftOf,
    clockOf,
    LANE,
    MEASURED,
    AUDIT,
    evOf,
    SOLID,
    solid,
    startOf,
    hashOf,
    keyOf,
    find
  };
})();
// A page of its own names itself on the body and starts its own script.
if (document.getElementById && !document.body.dataset.page) WB.start();
