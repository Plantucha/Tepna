// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The Live Scope page: what each stream sends now. `MON` is the monitor's own rules (`workbench.scope_script`): the
// state of a stream, the live rate, the averaged beat and pulse and their tables. This file keeps the samples, gives
// each one a time on this screen, and draws. It decides the place of a fact and never its verdict.
const SCOPE = (() => {
  const { esc } = MON,
    { st, MEASURED } = WB;
  const KEEP_MS = 12500, // the longest window, and a little more
    LATE_MS = 1000, // a batch that is later than this leaves a hole
    SLOW = 1.1, // a device whose clock runs this much slow still makes one line
    AHEAD_MS = 250, // samples that run this far ahead of the clock were only late
    EVENT_MS = 5000, // an event stream that is quiet for longer breaks its line
    OXI_CAP = 1800; // the monitor's own limit
  const K = { live: 'ok', warn: 'part', bad: 'low' };
  const none = (t = 'none') => `<span class="dim">${t}</span>`;
  const minus = (t) => String(t).replace(/(^|[\s/])-(?=\d)/g, '$1−');
  const GRADE = { heuristic: 'rule of thumb' };
  const badge = (g) => `<span class="ev ev-${g}" role="img" aria-label="${GRADE[g] || g}" title="${GRADE[g] || g}"></span><span class="evw">${GRADE[g] || g}</span>`;
  const devOf = (s) => MON.deviceForStream(s.key) || null;
  const stateOf = (s) => MON.streamState(s, devOf(s));
  const devName = (s) => (devOf(s) || {}).name || s.device || '';

  /* ── The samples ── */
  /** One stream: `tr` holds the samples with their times, and a break is the index of the first sample after a hole.
   *  `span` is the time that the last live batch covers, in ms. */
  const newTrace = () => ({ t: [], v: [], brk: [], span: 0 });
  const move = (tr, a, b, by) => {
    for (let i = a; i < b; i++) tr.t[i] -= by;
  };
  /** Samples that were only late come in a burst, and then run ahead of the clock. The part after the last hole goes
   *  back, and a hole that the burst fills is no hole. */
  function pullBack(tr, by, step) {
    let end = tr.t.length;
    while (by > 0) {
      const a = tr.brk.length ? tr.brk[tr.brk.length - 1] : 0;
      move(tr, a, end, by);
      if (!a) return;
      const gap = tr.t[a] - tr.t[a - 1] - step;
      if (gap > LATE_MS) return;
      tr.brk.pop();
      by = -gap;
      end = a;
    }
  }
  /** Gives a live batch its times. `now` is the time of its arrival, and it belongs to the last sample of the batch. */
  function addLive(tr, v, fs, now) {
    const n = v.length,
      last = tr.t.length ? tr.t[tr.t.length - 1] : null;
    if (!n) return;
    let from, step;
    if (fs > 0) {
      const one = 1000 / fs;
      step = last == null ? one : Math.min(SLOW * one, Math.max(0.97 * one, (now - last) / n));
      from = last == null ? now - (n - 1) * one : last + step;
      tr.span = n * one;
      if (last != null && now - (last + n * step) > LATE_MS) {
        step = one;
        from = now - (n - 1) * one;
        tr.brk.push(tr.t.length);
      }
    } else {
      // An event has the time of its message. More than one in a message share the time since the message before.
      const quiet = last == null || now - last > EVENT_MS;
      step = quiet ? 0 : (now - last) / n;
      from = now - (n - 1) * step;
      if (quiet && last != null) tr.brk.push(tr.t.length);
    }
    for (let i = 0; i < n; i++) {
      tr.t.push(from + i * step);
      tr.v.push(v[i]);
    }
    const ahead = tr.t[tr.t.length - 1] - now;
    if (ahead > AHEAD_MS) pullBack(tr, ahead, step);
    trim(tr, now);
  }
  function trim(tr, now) {
    let i = 0;
    while (i < tr.t.length && now - tr.t[i] > KEEP_MS) i++;
    // Not for each message: a cut of a long list costs more than some old samples.
    if (i < 64 && i < tr.t.length / 4) return;
    tr.t.splice(0, i);
    tr.v.splice(0, i);
    tr.brk = tr.brk.map((b) => b - i).filter((b) => b > 0);
  }
  /** The samples that the box still had have no times. They end now, at the set rate. */
  function addOld(tr, v, fs, now) {
    Object.assign(tr, newTrace());
    if (!(fs > 0)) return;
    for (let i = 0; i < v.length; i++) {
      tr.t.push(now - ((v.length - 1 - i) * 1000) / fs);
      tr.v.push(v[i]);
    }
    trim(tr, now);
  }

  const first = (x) => (Array.isArray(x) ? x[0] : x);
  /** Takes one message. `old` is a snapshot, and it replaces what the page has: a new connection sends it again. */
  function take(all, d, old, now, trusted) {
    const key = d.stream;
    if (!key) return;
    // 0 is the declared rate of an event stream, so only an absent rate gets another one.
    if (!all[key]) all[key] = { buf: [], sig: [], fs: d.fs ?? 1, last: null, rate: null, tr: newTrace(), at: null };
    const x = all[key];
    const fs = d.fs ?? x.fs,
      v = d.v || [];
    if (old || fs !== x.fs) {
      x.buf = [];
      x.sig = [];
      x.tr = newTrace();
    }
    x.fs = fs;
    for (const s of v) {
      // An absent sample is not a 0 for the rate or for the shape: both start again after it.
      if (!Number.isFinite(first(s))) {
        x.buf = [];
        x.sig = [];
      } else {
        x.buf.push(s);
        x.sig.push(first(s));
      }
    }
    const cap = fs > 0 ? Math.max(64, Math.floor(7 * fs)) : 256;
    if (x.buf.length > cap) x.buf.splice(0, x.buf.length - cap);
    const most = Math.max(Math.floor(7 * fs), 512);
    if (x.sig.length > most) x.sig.splice(0, x.sig.length - most);
    if (v.length) x.last = v[v.length - 1];
    if (old) {
      if (trusted) addOld(x.tr, v, fs, now);
    } else if (v.length) {
      addLive(x.tr, v, fs, now);
      x.at = now;
    }
  }

  /* ── Words and values ── */
  const num = (v) => (v == null || !Number.isFinite(+v) ? null : minus(Number.isInteger(+v) ? +v : Math.abs(v) < 10 ? (+v).toFixed(2) : (+v).toFixed(0)));
  const hz = (v) => (v == null ? null : (+v).toFixed(1));
  /** The value of one stream as [text, unit, stale], or null. A stream that is not trusted gives no number. */
  function valueOf(s, x, now) {
    if (!stateOf(s).trust) {
      // The next rate must not take the smooth value or the age of this one.
      if (x) x.rate = x.rateAt = x.last = null;
      return null;
    }
    if (!x || x.last == null) return null;
    const kind = MON.streamKind(s),
      a = Array.isArray(x.last) ? x.last : [x.last],
      unit = esc(s.unit || '');
    if (kind === 'hr') return x.rate ? [String(Math.round(x.rate)), 'bpm', MON.rateIsStale(x, now)] : null;
    if (kind === 'ppi') return a[0] == null ? null : [`${Math.round(a[0])}`, `ms${a[1] == null ? '' : ` · ${Math.round(a[1])} bpm`}`, false];
    if (kind === 'multi') return [a.map((v, i) => `${esc((s.labels || [])[i] ?? i + 1)} ${v == null ? 'none' : minus(Math.round(v))}`).join(' · '), unit, false];
    return num(a[0]) == null ? null : [num(a[0]), unit, false];
  }
  const stateSt = (s) => {
    const v = stateOf(s);
    return st(K[v.cls] || 'none', esc(v.txt === 'idle' ? 'off' : v.txt));
  };
  const agoMs = (ms) => (ms < 9950 ? (Math.max(0, ms) / 1000).toFixed(1) + ' s' : MON.agoSecs(ms / 1000).replace(/ ago$/, ''));
  /** The time since the last message. Before the first one, the clock time that the box gave for the device. */
  function lastOf(s, x, now) {
    if (x && x.at != null) return `<span class="mono">${esc(agoMs(now - x.at))}</span> ago`;
    const d = devOf(s);
    return d && typeof d.last_sample === 'string' ? `device at <span class="mono">${esc(d.last_sample.slice(11, 19))}</span>` : none();
  }

  function tilesHtml(f, S, OV, now) {
    const c = f.main[1],
      bad = f.att.filter((r) => r.to === 'scope'),
      n = bad.length;
    const head = `<div class="tile"><span class="seal ${c.k}" aria-hidden="true">${n || (c.k === 'none' ? '–' : '✓')}</span><div><b>${f.count ? `${esc(f.count).replace(/ live$/, '')} channels live` : 'No channel is on'}</b><small>${n ? bad.map((r) => r.name).join(' · ') : f.count ? 'No channel has a fault.' : 'Start a stream in the present monitor.'}</small></div></div>`;
    const USUAL = { ok: ['ok', 'usual range'], warn: ['part', 'outside the usual range'], bad: ['low', 'far outside the usual range'] };
    const tile = (icon, title, key) => {
      const s = S.streams.find((q) => q.key === key),
        v = s && s.active ? valueOf(s, OV[key], now) : null;
      const why = !s ? 'no such stream' : !s.active ? 'off' : stateOf(s).trust ? 'no value yet' : esc(stateOf(s).txt);
      const r = v && USUAL[MON.ovClass(key, +first(OV[key].last))];
      return `<div class="tile"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${icon}"/></svg><div><small>${title}</small>${
        v
          ? `<span class="big${v[2] ? ' dim' : ''}">${v[0]} <small>${v[1]}${v[2] ? ' (stale)' : ''}</small></span><br>${MEASURED} <small class="in">${esc(devName(s))}${r ? ' · ' + st(...r) : ''}</small>`
          : `<span class="big dim">none</span><br><small class="in">${why}</small>`
      }</div></div>`;
    };
    return head + tile('pulse', 'Heart rate', 'ecg') + tile('wave', 'Pulse rate', 'pr') + tile('wave', 'Oxygen, SpO₂', 'spo2') + tile('chip', 'CPAP flow', 'cpap_flow');
  }

  /* ── The choice of lanes ── */
  /** At most six channels: the signals with a beat, the motion of the chest strap, the flow and the EEG. The selected
   *  one is always there. */
  function lanesOf(streams, sel) {
    const on = streams.filter((s) => s.active),
      ecg = on.find((s) => s.key === 'ecg');
    const rank = (s) =>
      s.key === 'ecg' ? 0 : MON.isPulseKey(s.key) ? 1 : ecg && /^acc/.test(s.key) && devOf(s) && devOf(s) === devOf(ecg) ? 2 : s.key === 'cpap_flow' ? 3 : MON.isEegKey(s.key) ? 4 : null;
    const some = on.filter((s) => rank(s) != null).sort((a, b) => rank(a) - rank(b));
    const out = (some.length ? some : on).slice(0, 6),
      me = streams.find((s) => s.key === sel);
    return me && !out.includes(me) ? [...out, me] : out;
  }
  const tall = (s) => (s.key === 'ecg' || MON.isLaneStream(s) ? 118 : 82);

  /* ── The link of one channel ── */
  const meter = (v, a, b, k = '') =>
    v == null ? '<div class="bar2 hx"></div>' : `<div class="bar2 ${k}"><i style="width:${(100 * Math.min(1, Math.max(0, (v - a) / (b - a)))).toFixed(0)}%"></i></div>`;
  const KLS = { ok: '', warn: 'part', bad: 'low' };
  function factsHtml(s, x, now, tonight) {
    const d = devOf(s),
      v = stateOf(s),
      out = [],
      row = (k, t) => out.push(`<span>${k}</span><div>${t}</div>`);
    row('State', `${stateSt(s)}<br><span class="dim sm">${esc(v.why)}</span>`);
    row(
      'Rate now',
      !s.fs
        ? none('event stream, no set rate')
        : `${s.effFs == null ? none() : `<b class="mono">${hz(s.effFs)}</b>`} of ${esc(s.fs)} Hz ${s.effFs == null ? '' : MEASURED}${meter(s.effFs, 0, s.fs, KLS[v.cls] || '')}`
    );
    const r = d && d.rssi != null ? d.rssi : null;
    row('Signal', `${r == null ? none(d && d.connected ? 'the box gives no figure' : 'no link') : `<b class="mono">${minus(r)}</b> dBm ${MEASURED}`}${meter(r, -100, -40, KLS[MON.rssiClass(r)])}`);
    const b = d && d.battery != null ? d.battery : null;
    row('Battery', b == null ? none() : `<b class="mono">${esc(b)}</b> % ${MEASURED}${meter(b, 0, 100, KLS[MON.battClass(b)])}`);
    row('Last message', lastOf(s, x, now));
    row('On the body', d && d.worn === true ? st('ok', 'yes') : d && d.worn === false ? st('part', 'no') : st('unk', 'not known'));
    if (d) {
      const c = MON.clockStatus(d),
        chip = WB.chipsOf(MON.clkChip(d));
      row('Sensor clock', chip ? st(c ? { ok: 'ok', warn: 'part', bad: 'low' }[c.cls] || 'unk' : 'unk', chip) : none('no reading'));
      for (const [name, h] of [
        ['Charger', MON.chargeChip(d)],
        ['Write', MON.writeFailChip(d)],
        ['Next try', MON.retryChip(d)]
      ])
        if (h) row(name, WB.chipsOf(h));
    }
    row('Tonight', tonight);
    return out.join('');
  }

  /* ── The strip of this night ── */
  function nightOf(tl, key, w) {
    const got = tl && MON.tlForStream(key),
      x = got && got.st;
    if (!x || !x.states || !x.states.length) return null;
    const n = x.states.length;
    let g = '';
    for (let a = 0; a < n; ) {
      let b = a;
      while (b < n && x.states[b] === x.states[a]) b++;
      const [fill, h] = WB.LANE[x.states[a]] || WB.LANE.idle;
      g += `<rect x="${((a / n) * w).toFixed(1)}" y="${(16 - 16 * h).toFixed(1)}" width="${Math.max(1, ((b - a) / n) * w).toFixed(1)}" height="${16 * h}" fill="${fill}"/>`;
      a = b;
    }
    const say = esc(MON.coverageText(x));
    return { svg: `<svg viewBox="0 0 ${w} 16" height="16" preserveAspectRatio="none" role="img" aria-label="${say}"><title>${say}</title>${g}</svg>`, say };
  }
  function spanOf(tl) {
    const shift = WB.shiftOf(tl);
    if (shift == null || !(tl.t1 > tl.t0)) return '';
    const hm = WB.clockOf(shift);
    return `${hm(tl.t0)} to ${hm(tl.t1)}`;
  }

  /* ── The three shapes ── */
  /** An element gives its text back with `&lt;`, and this page escapes each text one time only. */
  const textOf = (h) => h.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  /** The table of the monitor as rows. The texts in it are the texts of its own rule. */
  function rowsOf(html) {
    const out = [...html.matchAll(/<tr class="(hi)?"><td>(.*?)<\/td><td class="v">(.*?)<\/td><td class="norm">(.*?)<\/td><td class="ev-cell"><span class="ev ev-(\w+)">/g)].map((m) => ({
      name: textOf(m[2]),
      v: m[3] === '—' ? null : textOf(m[3]),
      norm: m[4] === '—' ? null : textOf(m[4]),
      grade: m[5],
      hi: !!m[1]
    }));
    if (!out.length || out.length !== html.split('<tr').length - 1) throw new Error('a table of the monitor has a new shape');
    return out;
  }
  const unitOf = (v) => /^(−?[\d.]+) (.*)$/.exec(minus(v)) || [0, minus(v), ''];
  function fourHtml(rows, names) {
    return names
      .map(([lab, title]) => {
        const r = rows && rows.find((q) => q.name === lab);
        if (rows && !r) throw new Error('the monitor has no figure with the name ' + lab);
        const u = r && r.v != null ? unitOf(r.v) : null;
        return `<div><span class="k">${title}</span>${u ? `<span class="big">${u[1]} <small>${esc(u[2])}</small></span><br>${badge(r.grade)}${r.hi ? `<br>${st('part', 'outside the typical range')}` : ''}` : `<span class="big dim">none</span>`}</div>`;
      })
      .join('');
  }
  const FOUR = {
    beat: [
      ['RR interval', 'RR'],
      ['PR interval', 'PR'],
      ['QRS duration', 'QRS'],
      ['QTc (Bazett)', 'QTc']
    ],
    pulse: [
      ['Pulse rate', 'Pulse rate'],
      ['Systolic upstroke (crest)', 'Time to peak'],
      ['Pulse width @50%', 'Width at 50 %'],
      ['Reflection index', 'Reflection']
    ],
    oxy: [
      ['SpO₂ mean', 'Mean SpO₂'],
      ['SpO₂ nadir (min)', 'Lowest'],
      ['Time < 90% (session)', 'Time < 90 %'],
      ['Pulse mean', 'Mean pulse']
    ]
  };
  const featHtml = (rows, why) =>
    rows
      ? rows
          .map(
            (r) =>
              `<tr><td>${esc(r.name)}</td><td class="n">${r.v == null ? none() : esc(minus(r.v))}</td><td>${r.norm == null ? none('the monitor states no range') : esc(r.norm)}${r.hi ? ` ${st('part', 'outside')}` : ''}</td><td>${badge(r.grade)}</td></tr>`
          )
          .join('')
      : `<tr><td colspan="4">${st('none', why)}</td></tr>`;

  const svg = (w, h, say, g) => `<svg viewBox="0 0 ${w} ${h}" height="${h}" role="img" aria-label="${say}">${g}</svg>`;
  const bracket = (a, b, y, text) =>
    `<path d="M${a.toFixed(1)} ${y - 4}v8M${a.toFixed(1)} ${y}H${b.toFixed(1)}M${b.toFixed(1)} ${y - 4}v8" stroke="var(--act)" stroke-width="1.5" fill="none"/><text class="l" x="${((a + b) / 2).toFixed(1)}" y="${y + 16}" text-anchor="middle">${text}</text>`;
  /** The line of an average, in a box from `top` to `bot`. Gives the line and the place of each index. */
  function curve(b, base, w, top, bot) {
    let lo = Infinity,
      hi = -Infinity;
    for (const q of b.avg) {
      lo = Math.min(lo, q - base);
      hi = Math.max(hi, q - base);
    }
    if (!(hi > lo)) hi = lo + 1;
    const X = (i) => (i / (b.L - 1)) * w,
      Y = (v) => bot - ((v - lo) / (hi - lo)) * (bot - top);
    const d = Array.from(b.avg, (q, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(q - base).toFixed(1)}`).join('');
    return {
      X,
      Y,
      g: `<line x1="0" x2="${w}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}" stroke="var(--border2)" stroke-dasharray="3 4"/><path d="${d}" fill="none" stroke="var(--sig)" stroke-width="2.2" stroke-linejoin="round"/>`
    };
  }
  function beatSvg(a, w) {
    const { b, f } = a,
      { X, Y, g } = curve(b, f.base, w, 24, 138);
    const dots = [
      ['P', f.P],
      ['Q', f.Q],
      ['R', f.R],
      ['S', f.S],
      ['T', f.T]
    ]
      .map(([t, i]) => `<text class="l" x="${X(i).toFixed(1)}" y="${(Y(f.V(i)) + (f.V(i) < 0 ? 15 : -7)).toFixed(1)}" text-anchor="middle">${t}</text>`)
      .join('');
    return svg(
      w,
      212,
      `Average of ${a.n} ECG beats`,
      g + dots + bracket(X(f.pon), X(f.qon), 164, `PR ${minus(f.PR)} ms`) + bracket(X(f.qon), X(f.J), 164, 'QRS') + bracket(X(f.qon), X(f.toff), 190, `QT ${minus(f.QT)} ms`)
    );
  }
  function pulseSvg(a, w) {
    const { b, f } = a,
      { X, Y, g } = curve(b, f.base, w, 24, 150);
    const dots = [
      ['foot', f.foot, 16],
      ['peak', f.sys, -9],
      ['notch', f.notch, 17],
      ['second peak', f.dia, -9]
    ]
      .filter((q) => q[1] >= 0)
      .map(
        ([t, i, dy]) =>
          `<circle cx="${X(i).toFixed(1)}" cy="${Y(f.V(i)).toFixed(1)}" r="4" fill="var(--act)"/><text class="l" x="${X(i).toFixed(1)}" y="${(Y(f.V(i)) + dy).toFixed(1)}" text-anchor="middle">${t}</text>`
      )
      .join('');
    return svg(w, 208, `Average of ${a.n} pulses`, g + dots + bracket(X(f.foot), X(f.sys), 186, `time to peak ${minus(f.crest)} ms`));
  }
  /** Oxygen and pulse since the page opened. `o.sp` and `o.pr` are lists of [time, value]. */
  function oxySvg(o, now, w) {
    const all = [...o.sp, ...o.pr];
    const t0 = Math.min(now - 60000, ...all.slice(0, 1).map((q) => q[0]), ...o.pr.slice(0, 1).map((q) => q[0])),
      L = 30,
      X = (t) => L + ((t - t0) / (now - t0)) * (w - L - 4);
    const band = (arr, lo, hi, top, col, name) => {
      const vs = arr.map((q) => q[1]);
      const a = Math.min(lo, Math.floor(Math.min(...vs, lo) / 10) * 10),
        b = Math.max(hi, Math.ceil(Math.max(...vs, hi) / 10) * 10),
        y = (v) => top + 78 - ((v - a) / (b - a)) * 70;
      let d = '',
        prev = null;
      for (const [t, v] of arr) {
        d += prev == null || t - prev > 2 * EVENT_MS ? `M${X(t).toFixed(1)} ${y(v).toFixed(1)}h.1` : `H${X(t).toFixed(1)}V${y(v).toFixed(1)}`;
        prev = t;
      }
      return `${[a, (a + b) / 2, b].map((v) => `<line x1="${L}" x2="${w}" y1="${y(v)}" y2="${y(v)}" stroke="var(--border)"/><text x="${L - 5}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}<text class="l" x="${L + 6}" y="${top + 20}">${name}</text>${d ? `<path d="${d}" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round"/>` : ''}`;
    };
    const mins = (now - t0) / 60000;
    return svg(
      w,
      208,
      'Oxygen and pulse since the page opened',
      `${band(o.sp, 90, 100, 4, 'var(--sig)', 'SpO₂, %')}${band(o.pr, 50, 80, 96, 'var(--text2)', 'Pulse, bpm')}<text x="${L}" y="203">−${mins < 1.05 ? '1' : mins.toFixed(0)} min</text><text x="${w}" y="203" text-anchor="end">now</text>`
    );
  }

  /* ── The traces ── */
  /** A channel color of the monitor is for a dark page. A light page gets a darker one. */
  const inkOf = (hex, light) => (light ? `rgb(${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.6)).join(',')})` : hex);
  /** The range of a lane over the samples that it shows, with the monitor's margin. */
  function rangeOf(vals, ch) {
    let lo = Infinity,
      hi = -Infinity;
    for (const v of vals)
      for (const q of ch == null && Array.isArray(v) ? v : [ch == null ? v : Array.isArray(v) ? v[ch] : v])
        if (Number.isFinite(q)) {
          if (q < lo) lo = q;
          if (q > hi) hi = q;
        }
    if (lo > hi) return null;
    if (!(hi > lo)) {
      hi = lo + 1;
      lo -= 1;
    }
    const pad = (hi - lo) * 0.14;
    return [lo - pad, hi + pad];
  }
  function hatch(c, x, y, w, h, col) {
    c.save();
    c.beginPath();
    c.rect(x, y, w, h);
    c.clip();
    c.strokeStyle = col;
    c.lineWidth = 1.5;
    c.beginPath();
    for (let q = x - h; q < x + w; q += 7) {
      c.moveTo(q, y + h);
      c.lineTo(q + h, y);
    }
    c.stroke();
    c.restore();
  }
  /** One lane. `tr` can hold more than the window, and a stream that is not trusted is faint. */
  function drawLane(c, s, tr, box, view, C) {
    const { y, h, w } = box,
      { now, win } = view,
      X = (t) => 6 + (1 - (now - t) / (win * 1000)) * (w - 12);
    let a = 0;
    while (a < tr.t.length && now - tr.t[a] > win * 1000) a++;
    const v = stateOf(s),
      vals = tr.v.slice(a),
      shown = vals.length > 1;
    const note = !s.active ? 'This stream is off' : !v.trust ? `No figure: ${v.txt}` : shown ? '' : s.fs ? 'No samples in this window' : 'No event in this window';
    if (!shown) hatch(c, 6, y + 10, w - 12, h - 20, C.hatch);
    else {
      const chans = s.chans || 1,
        cols = MON.chanColors(s),
        lane = MON.isLaneStream(s),
        perCh = MON.isPpgKey(s.key) || s.key.indexOf('ppi') === 0,
        all = perCh || lane ? null : rangeOf(vals);
      c.globalAlpha = v.trust ? 1 : 0.22;
      for (let ch = 0; ch < chans; ch++) {
        const r = lane ? MON.laneRange(vals, ch) : perCh ? rangeOf(vals, ch) : all;
        const top = lane ? y + 5 + (ch * (h - 10)) / chans : y + 10,
          bot = lane ? y + 5 + ((ch + 1) * (h - 10)) / chans - 2 : y + h - 10;
        const col = cols ? inkOf(cols[ch % cols.length], C.light) : s.key === 'cpap_flow' ? C.flow : C.sig;
        if (r) {
          const Y = (q) => bot - Math.min(1, Math.max(0, (q - r[0]) / (r[1] - r[0]))) * (bot - top);
          const dashed = MON.isAmbientChan(s, ch);
          c.strokeStyle = col;
          c.lineWidth = dashed ? 1 : chans > 1 ? 1.3 : 1.8;
          c.setLineDash(dashed ? [3, 3] : []);
          c.beginPath();
          let pen = false;
          for (let i = a; i < tr.t.length; i++) {
            const q = Array.isArray(tr.v[i]) ? tr.v[i][ch] : tr.v[i];
            if (!Number.isFinite(q)) {
              pen = false;
              continue;
            }
            if (tr.brk.includes(i)) pen = false;
            c[pen ? 'lineTo' : 'moveTo'](X(tr.t[i]), Y(q));
            pen = true;
          }
          c.stroke();
          c.setLineDash([]);
        }
        if (chans > 1) {
          c.fillStyle = col;
          c.textAlign = 'left';
          const name = (s.labels || [])[ch] ?? `channel ${ch + 1}`;
          c.fillText(name, lane ? 9 : 9 + ch * Math.min(64, (w - 20) / chans), lane ? top + 10 : y + 13);
        }
      }
      c.globalAlpha = 1;
      // A hole is a fact of a stream with a set rate. An event stream is quiet between two events.
      if (s.fs) {
        const holes = tr.brk.filter((b) => b < tr.t.length && now - tr.t[b] < win * 1000).map((b) => [tr.t[b - 1], tr.t[b]]);
        const end = tr.t[tr.t.length - 1];
        // The next batch is not late before its own time span is over.
        if (now - end > LATE_MS + Math.max(tr.span || 0, 1000 / s.fs)) holes.push([end, now]);
        for (const [p, q] of holes) {
          const x0 = Math.max(6, X(p));
          hatch(c, x0, y + 10, X(q) - x0, h - 20, C.hatch);
        }
      }
    }
    if (note) {
      const tw = c.measureText(note).width + 18;
      c.fillStyle = C.well;
      c.fillRect(14, y + h / 2 - 13, tw, 26);
      c.fillStyle = C.text;
      c.textAlign = 'left';
      c.fillText(note, 23, y + h / 2 + 4);
    }
  }
  function drawAll(c, w, lanes, traces, view, C) {
    const H = lanes.reduce((a, s) => a + tall(s), 0) + 22;
    c.clearRect(0, 0, w, H);
    c.font = C.font;
    c.lineJoin = 'round';
    const X = (k) => 6 + (k / 12) * (w - 12);
    for (let k = 0; k <= 12; k++) {
      c.globalAlpha = k % 2 ? 0.45 : 1;
      c.fillStyle = C.border;
      c.fillRect(Math.round(X(k)), 0, 1, H - 22);
    }
    c.globalAlpha = 1;
    let y = 0;
    for (const s of lanes) {
      drawLane(c, s, traces[s.key] || newTrace(), { y, h: tall(s), w }, view, C);
      y += tall(s);
      c.fillStyle = C.border2;
      c.fillRect(0, y - 1, w, 1);
    }
    c.fillStyle = C.dim;
    const parts = w < 420 ? 3 : 6;
    for (let k = 0; k <= parts; k++) {
      const back = (view.win * (parts - k)) / parts;
      c.textAlign = k === parts ? 'right' : k ? 'center' : 'left';
      c.fillText(back ? `−${back} s` : view.paused ? 'stopped' : 'now', X((k / parts) * 12), H - 6);
    }
    return H;
  }

  /** The stream of an address. A damaged address names no stream, and the page then takes its usual one. */
  function keyOf(hash) {
    try {
      return hash.startsWith('#/') ? decodeURIComponent(hash.slice(2)) : '';
    } catch {
      return '';
    }
  }

  function start() {
    const OV = MON.OV,
      oxy = { sp: [], pr: [] },
      shapes = { beat: null, pulse: null, oxy: null },
      why = {
        beat: 'No average yet: it needs three beats in some seconds of ECG.',
        pulse: 'No average yet: it needs three pulses in some seconds of signal.',
        oxy: 'No value since this page opened.'
      };
    let S = null,
      F = null,
      es = null,
      again = 0,
      sel = '',
      win = 6,
      tab = 'beat',
      tl = null,
      tlAt = -Infinity,
      tlMsg = '',
      paused = null,
      lanes = [],
      shape = '',
      gen = 0,
      lastAt = null,
      still = matchMedia('(prefers-reduced-motion:reduce)').matches,
      raf = 0,
      drawn = 0,
      ticks = 0,
      n = 0;
    const { $, put, get, run } = WB.shell({ draw: drawBox, after: () => listen(), own: 'The signals below have a connection of their own. Their states and rates are old.' });
    const now = () => MON.nowMs();
    const width = (id) => Math.max(240, $(id).clientWidth - 18);
    const byKey = (key) => S.streams.find((s) => s.key === key);

    /* One connection for all streams. A hidden page has none. */
    function listen() {
      if (es || document.hidden || !S) return;
      es = new EventSource('/api/stream/_all');
      const on = (ev) => {
        const d = JSON.parse(ev.data),
          t = now(),
          s = byKey(d.stream),
          trust = !!s && stateOf(s).trust,
          old = ev.type === 'snapshot';
        take(OV, d, old, t, trust);
        // A reader who asked for less motion gets a still picture, and the first samples start its time.
        if (still && (d.v || []).length) {
          still = false;
          setTimeout(() => paused || pause(true), 2500);
        }
        if (old) return;
        lastAt = t;
        const o = trust && { spo2: oxy.sp, pr: oxy.pr }[d.stream];
        if (o) {
          for (const v of d.v || []) if (Number.isFinite(v)) o.push([t, v]);
          if (o.length > OXI_CAP) o.splice(0, o.length - OXI_CAP);
        }
      };
      es.addEventListener('snapshot', on);
      es.onmessage = on;
      es.onopen = () => put('linkMsg', '');
      es.onerror = () => {
        put('linkMsg', '<div class="msg old"><b>The signals stopped</b>The connection to the box ended. The page tries again by itself.</div>');
        // The browser tries again, but not after an answer with a fault.
        if (es && es.readyState === 2) {
          close();
          again = setTimeout(listen, 10000);
        }
      };
    }
    function close() {
      clearTimeout(again);
      if (es) es.close();
      es = null;
    }

    function drawBox(s, f) {
      S = s;
      F = f;
      $('first').hidden = true;
      $('live').hidden = false;
      const want = keyOf(location.hash);
      sel = byKey(want) ? want : byKey(sel) ? sel : (lanesOf(S.streams, '')[0] || S.streams[0] || { key: '' }).key;
      put('cHost', esc((S.host_time || '').replace('T', ' ')));
      const row = (name, text) => {
        const r = F.more.find((q) => q.name === name);
        return r ? `<tr><td>${name}</td><td>${st(r.k, r.word)}</td><td>${r.detail}</td></tr>` : `<tr><td>${name}</td><td>${st('unk', 'no answer')}</td><td>${text}</td></tr>`;
      };
      put('files', row('Open files', 'The box gave no count of its open files.'));
      put('gatt', row('Bluetooth table', 'The box gave no store of Bluetooth tables.'));
      build();
      values();
      night();
    }
    /** The buttons and the rows. They change only with the set of streams, so a click never meets a new button. */
    function build() {
      lanes = lanesOf(S.streams, sel);
      const sig = [sel, lanes.map((s) => s.key), S.streams.map((s) => [s.key, s.label, s.fs, devName(s)].join('|'))].join(';');
      if (sig === shape) return;
      shape = sig;
      gen++;
      const at = document.activeElement,
        held = at && at.dataset && at.dataset.ch ? [at.dataset.ch, !!at.closest('#all')] : null;
      const press = (s) => `data-ch="${esc(s.key)}" aria-pressed="${s.key === sel}"`;
      put(
        'lab',
        lanes
          .map(
            (s, i) =>
              `<button type="button" class="lb" ${press(s)} style="height:${tall(s)}px"><b>${esc(s.label || s.key)}</b><span>${esc(devName(s))}</span><span id="l${gen}s${i}"></span><span class="mono r" id="l${gen}r${i}"></span></button>`
          )
          .join('')
      );
      put(
        'all',
        S.streams
          .map(
            (s, i) =>
              `<tr class="${s.key === sel ? 'sel' : ''}"><td><button type="button" class="link" ${press(s)}>${esc(s.label || s.key)}</button></td><td>${esc(devName(s)) || none()}</td><td id="a${gen}s${i}"></td><td class="n" id="a${gen}v${i}"></td><td class="n" id="a${gen}r${i}"></td><td class="n">${s.fs ? esc(s.fs) + ' Hz' : none('event')}</td><td class="n" id="a${gen}t${i}"></td><td class="n" id="a${gen}d${i}"></td><td style="min-width:150px" id="a${gen}n${i}"></td></tr>`
          )
          .join('') || '<tr><td colspan="9">The box has no stream.</td></tr>'
      );
      if (held) {
        const b = [...document.querySelectorAll('[data-ch]')].find((q) => q.dataset.ch === held[0] && !!q.closest('#all') === held[1]);
        if (b) b.focus();
      }
      paint();
    }
    function values() {
      if (!S) return;
      const t = now();
      put('tiles', tilesHtml(F, S, OV, t));
      S.streams.forEach((s, i) => {
        const x = OV[s.key],
          v = valueOf(s, x, t),
          d = devOf(s);
        put(`a${gen}s${i}`, stateSt(s));
        put(`a${gen}v${i}`, v ? `${v[0]} ${v[1]}${v[2] ? ' (stale)' : ''}` : none());
        put(`a${gen}r${i}`, !s.fs ? none('event') : s.effFs == null ? none() : `${hz(s.effFs)} Hz`);
        put(`a${gen}t${i}`, s.active ? lastOf(s, x, t) : none('off'));
        put(`a${gen}d${i}`, d && d.rssi != null ? `${minus(d.rssi)} dBm` : none());
        const nt = nightOf(tl, s.key, 150);
        put(`a${gen}n${i}`, nt ? nt.svg : none(tl ? 'no strip for this stream' : tlMsg || 'not read yet'));
      });
      lanes.forEach((s, i) => {
        put(`l${gen}s${i}`, stateSt(s));
        put(`l${gen}r${i}`, s.fs ? `${s.effFs == null ? 'none' : hz(s.effFs)} of ${esc(s.fs)} Hz` : 'event');
      });
      const s = byKey(sel);
      if (s) {
        put('fT', esc([s.label || s.key, devName(s)].filter(Boolean).join(', ')));
        const nt = nightOf(tl, sel, 240);
        put(
          'facts',
          factsHtml(
            s,
            OV[sel],
            t,
            nt
              ? `<div class="plot" style="padding:4px 6px">${nt.svg}</div><span class="dim sm">${esc(spanOf(tl))}${spanOf(tl) ? '. ' : ''}${nt.say} ${MEASURED}</span>`
              : none(tl ? 'no strip for this stream' : tlMsg || 'not read yet')
          )
        );
      } else {
        put('fT', 'No channel');
        put('facts', '<span>State</span><div>The box has no stream.</div>');
      }
      put('cShow', paused ? 'the moment of the pause' : 'now');
      put('cLast', lastAt == null ? 'none yet' : `${esc(agoMs(t - lastAt))} ago`);
    }
    function night() {
      // One request at a time. The minute starts again at the answer.
      if (tlAt == null || now() - tlAt < 60000) return;
      tlAt = null;
      get('/api/timeline?buckets=240')
        .then((j) => {
          tl = j;
          MON.loadTimeline(j);
          put('allN', spanOf(tl) ? `“Recorded tonight” is the state of the device from ${esc(spanOf(tl))}.` : '');
          values();
        })
        .catch((e) => {
          if (!tl) tlMsg = /status 400/.test(e.message) ? 'no night yet' : 'no answer';
        })
        .finally(() => {
          tlAt = now();
        });
    }

    /* The shapes, at the pace of the monitor. */
    function analyze() {
      const t = now(),
        one = (key) => {
          const s = key && byKey(key),
            x = key && OV[key];
          if (!s || !x) return null;
          if (!s.active || !stateOf(s).trust) {
            x.bpm = null;
            return null;
          }
          return MON.shapeOf(key, x);
        };
      const on = S.streams.filter((s) => s.active && MON.isPulseKey(s.key)),
        pulse = on.find((s) => s.key === sel) || on.find((s) => stateOf(s).trust) || on[0];
      const a = one('ecg'),
        b = one(pulse && pulse.key);
      put('pulseT', pulse ? `Pulse shape, ${esc(pulse.label || pulse.key)}` : 'Pulse shape');
      for (const [id, v, draw, word] of [
        ['beat', a, beatSvg, 'beats'],
        ['pulse', b, pulseSvg, 'pulses']
      ]) {
        shapes[id] = v && rowsOf(v.rows);
        put(id, v ? draw(v, width(id)) : `<p class="dim">${why[id]}</p>`);
        put(id + 'N', v ? `average of ${v.n} ${word}` : '');
        put(id[0] + '4', fourHtml(shapes[id], FOUR[id]));
      }
      const some = oxy.sp.length || oxy.pr.length;
      const vs = (l) => l.map((q) => q[1]);
      shapes.oxy = some ? rowsOf(MON.oxiOf(vs(oxy.sp), vs(oxy.pr))) : null;
      put('oxy', some ? oxySvg({ sp: oxy.sp.filter((q) => q[1] >= 50 && q[1] <= 100), pr: oxy.pr.filter((q) => q[1] > 20 && q[1] < 250) }, t, width('oxy')) : `<p class="dim">${why.oxy}</p>`);
      put('o4', fourHtml(shapes.oxy, FOUR.oxy));
      put('ft', featHtml(shapes[tab], why[tab]));
    }

    function paint() {
      const cv = $('tr'),
        w = cv.clientWidth,
        H = lanes.reduce((a, s) => a + tall(s), 0) + 22,
        k = window.devicePixelRatio || 1;
      if (!w || !S) return;
      if (cv.width !== Math.round(w * k) || cv.height !== Math.round(H * k)) {
        cv.width = Math.round(w * k);
        cv.height = Math.round(H * k);
        cv.style.height = H + 'px';
      }
      const c = cv.getContext('2d'),
        css = getComputedStyle(document.body),
        q = (name) => css.getPropertyValue('--' + name).trim();
      c.setTransform(k, 0, 0, k, 0, 0);
      const C = {
        sig: q('sig'),
        flow: q('purple'),
        hatch: q('st-hatch'),
        well: q('well'),
        text: q('text2'),
        dim: q('text3'),
        border: q('border'),
        border2: q('border2'),
        light: document.body.classList.contains('light'),
        font: '12px system-ui,sans-serif'
      };
      const traces = paused ? paused.traces : Object.fromEntries(Object.entries(OV).flatMap(([key, x]) => (x.tr ? [[key, x.tr]] : [])));
      drawAll(c, w, lanes, traces, { now: paused ? paused.now : now(), win, paused: !!paused }, C);
    }
    function loop(t) {
      raf = requestAnimationFrame(loop);
      if (paused || t - drawn < 62) return;
      drawn = t;
      paint();
    }
    function pause(on) {
      paused = on ? { now: now(), traces: Object.fromEntries(Object.entries(OV).flatMap(([key, x]) => (x.tr ? [[key, { ...x.tr, t: [...x.tr.t], v: [...x.tr.v], brk: [...x.tr.brk] }]] : []))) } : null;
      $('pause').textContent = on ? 'Continue' : 'Pause';
      paint();
      values();
    }
    /** All clocks of the page. A hidden page has none, and no connection. */
    function wake() {
      cancelAnimationFrame(raf);
      clearInterval(ticks);
      if (document.hidden) {
        close();
        return;
      }
      listen();
      raf = requestAnimationFrame(loop);
      ticks = setInterval(() => {
        if (!S) return;
        n++;
        if (n % 4 === 0) MON.ovRates();
        if (n % 2 === 0) values();
        if (n % 4 === 1) analyze();
      }, 250);
    }
    function press(box, b) {
      for (const q of box.querySelectorAll('button')) q.setAttribute('aria-pressed', q === b);
    }
    document.addEventListener('click', (e) => {
      const ch = e.target.closest('[data-ch]'),
        w = e.target.closest('[data-win]'),
        t = e.target.closest('[data-tab]');
      if (ch) location.hash = '#/' + encodeURIComponent(ch.dataset.ch);
      else if (w) {
        win = +w.dataset.win;
        press($('win'), w);
        paint();
      } else if (t) {
        tab = t.dataset.tab;
        press($('tab'), t);
        put('ft', featHtml(shapes[tab], why[tab]));
      }
    });
    addEventListener('hashchange', () => {
      const key = keyOf(location.hash);
      if (!S || !byKey(key)) return;
      sel = key;
      build();
      values();
    });
    $('pause').onclick = () => pause(!paused);
    addEventListener('resize', paint);
    addEventListener('pagehide', close);
    addEventListener('pageshow', listen);
    document.addEventListener('visibilitychange', wake);
    put('am', MEASURED);
    put('leg', WB.legHtml());
    run();
    wake();
  }
  return { newTrace, addLive, addOld, take, valueOf, lanesOf, tilesHtml, factsHtml, nightOf, spanOf, rowsOf, fourHtml, featHtml, FOUR, beatSvg, pulseSvg, oxySvg, rangeOf, drawAll, keyOf, start };
})();
if (document.getElementById && document.body.dataset.page === 'scope') SCOPE.start();
