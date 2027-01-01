/*
 * dex-around-render.js: two chart forms that the Dex apps share (a signal around an event, and nights as rows)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. The page gives finished events and the signal of each second. This file cuts the signal around each
 * event, draws the average of the cuts, and draws the range that the same night gives by chance. No export holds
 * these numbers. An absent second is null here and stays a hole in the line.
 *
 * CHANCE IS THE SAME NIGHT, with the rule of `night-windows.js`: the whole set of events moves round the scored part in
 * SHIFTS equal steps. A place counts when at least half of the events have a line there, and at least LEAST. Under
 * MIN_SHIFTS places the card gives the reason and no range.
 *
 * The page gives `window.evBadge(label)` or the finished badge markup. Each text goes through `esc` here.
 */
(() => {
  'use strict';
  const SHIFTS = 80,
    MIN_SHIFTS = 40,
    LEAST = 5, // lines under an average
    A = -60, // seconds of the window, from the event
    B = 90,
    BASE = -30, // the level before is the mean from A to here
    BASE_N = 15, // values that a level needs
    REST = 15, // seconds after the event before, which the level leaves out
    LEN = B - A + 1,
    FULL = 2700; // seconds of signal that give a cell its color
  const fin = Number.isFinite;
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const two = (n) => String(n).padStart(2, '0');
  const sign = (v, d) => {
    const t = Math.abs(v).toFixed(d);
    return (Number(t) === 0 ? '' : v > 0 ? '+' : '−') + t;
  };
  const minus = (v) => String(v).replace('-', '−');

  // ── a signal around an event ────────────────────────────────────────────
  /** The seconds from A to B around `t`, or null when a step of the clock lies between them. Only [from, to) counts. */
  function cut(x, series, t) {
    if (x.seams.some((s) => s > t + A && s <= t + B)) return null;
    const out = Array.from({ length: LEN }, (_, i) => {
      const s = t + A + i;
      return s >= x.from && s < x.to && fin(series[s]) ? series[s] : null;
    });
    return out.some(fin) ? out : null;
  }
  /** The same line as a change from its level before the event. `free` is the first second that the event before leaves quiet. */
  function change(line, free) {
    if (!line) return null;
    const base = line.filter((v, i) => i <= BASE - A && i + A >= free && fin(v));
    if (base.length < BASE_N) return null;
    const mid = base.reduce((a, v) => a + v, 0) / base.length;
    return line.map((v) => (fin(v) ? v - mid : null));
  }
  function average(lines) {
    return Array.from({ length: LEN }, (_, i) => {
      const a = lines.map((l) => l[i]).filter(fin);
      return a.length < LEAST ? null : a.reduce((p, v) => p + v, 0) / a.length;
    });
  }
  const quantile = (a, q) => (a.length ? [...a].sort((x, y) => x - y)[Math.round(q * (a.length - 1))] : null);
  /** The second and the value of the highest (`way` 1) or lowest (-1) point of a line. */
  function top(line, way) {
    let k = -1;
    line.forEach((v, i) => {
      if (fin(v) && (k < 0 || way * (v - line[k]) > 0)) k = i;
    });
    return k < 0 ? null : { v: line[k], s: k + A };
  }
  /** `pass(shift)` for each place of the night, and only the places that count. */
  function placements(span, used, pass) {
    const out = [];
    for (let k = 1; k <= SHIFTS; k++) {
      const m = pass((span * k) / (SHIFTS + 1));
      if (m.n >= LEAST && 2 * m.n >= used) out.push(m);
    }
    return out;
  }
  /* `x` is { at, ends, ox, hr, from, to, seams }: the second of each event and of its end, the two signals by second,
     the scored part, and the steps of the clock. */
  function around(all) {
    /* An event outside the scored part has no signal, and the move round that part would give it a false place. */
    const own = all.at.map((t, i) => i).filter((i) => all.at[i] >= all.from && all.at[i] < all.to),
      x = { ...all, at: own.map((i) => all.at[i]), ends: own.map((i) => all.ends[i]) };
    /* The dip before counts here also when it is outside that part: its recovery can reach into the level. */
    const free = own.map((i) => (i && fin(all.ends[i - 1]) ? all.ends[i - 1] + REST - all.at[i] : A));
    const ox = x.at.map((t) => cut(x, x.ox, t)).filter(Boolean);
    const pulse = (shift) => {
      const span = x.to - x.from;
      return x.at.map((t, i) => change(cut(x, x.hr, x.from + ((((Math.round(t + shift) - x.from) % span) + span) % span)), free[i])).filter(Boolean);
    };
    const hr = x.hr ? pulse(0) : [];
    const out = { dips: x.at.length, noHr: !x.hr || !x.hr.some(fin), ox, hr, oxMean: null, hrMean: null, low: null, peak: null, chance: null };
    if (ox.length >= LEAST) {
      out.oxMean = average(ox);
      out.low = top(out.oxMean, -1);
    }
    if (hr.length >= LEAST) {
      out.hrMean = average(hr);
      out.peak = top(out.hrMean, 1);
      const P = placements(x.to - x.from, hr.length, (shift) => {
        const l = pulse(shift);
        return { n: l.length, l };
      }).map((m) => average(m.l));
      const tops = P.map((p) => top(p, 1)).filter(Boolean);
      const edge = (q) =>
        Array.from({ length: LEN }, (_, i) => {
          const a = P.map((p) => p[i]).filter(fin);
          return a.length < MIN_SHIFTS ? null : quantile(a, q);
        });
      out.chance =
        tops.length < MIN_SHIFTS
          ? { count: tops.length, peak: null }
          : {
              count: tops.length,
              peak: quantile(
                tops.map((t) => t.v),
                0.95
              ),
              lo: edge(0.05),
              hi: edge(0.95)
            };
    }
    return out;
  }

  /** One panel: the name and the number at the left, the lines at the right. */
  function panel(o) {
    const all = o.lines
      .flat()
      .concat(o.mid || [], o.band ? o.band.lo.concat(o.band.hi) : [])
      .filter(fin);
    if (!all.length) return `<div class="da-row"><div class="da-name"><b>${esc(o.name)}</b>${o.ev}</div><p class="tl-foot">${esc(o.none)}</p></div>`;
    const lo = Math.min(o.lo, ...(all.length > 400 ? [quantile(all, 0.002)] : all)),
      hi = Math.max(o.hi, ...(all.length > 400 ? [quantile(all, 0.998)] : all)),
      pad = (hi - lo) * 0.05,
      Y = (v) => +(100 - (100 * (v - lo + pad)) / (hi - lo + 2 * pad)).toFixed(1),
      step = [2, 5, 10, 20, 50].find((s) => (hi - lo) / s <= 5) || 100,
      ticks = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
    /* A second with the value of both neighbors adds no corner, so it is not written. */
    const path = (l) => l.map((v, i) => (!fin(v) ? '' : !fin(l[i - 1]) ? `M${i} ${Y(v)}h.01` : v === l[i - 1] && v === l[i + 1] ? '' : `L${i} ${Y(v)}`)).join('');
    let band = '';
    if (o.band) {
      const run = [];
      o.band.lo.forEach((v, i) => {
        if (!fin(v)) return;
        if (run.length && run[run.length - 1].at(-1) === i - 1) run[run.length - 1].push(i);
        else run.push([i]);
      });
      const edge = (r, l) => r.map((i) => `${i} ${Y(l[i])}`).join('L');
      band = run.map((r) => `<path class="da-chance" d="M${edge(r, o.band.hi)}L${edge([...r].reverse(), o.band.lo)}Z"/>`).join('');
    }
    return (
      `<div class="da-row"><div class="da-name"><b>${esc(o.name)}</b>${o.ev}<p>${o.big == null ? '<b>—</b>' : `<b>${esc(o.big)}</b> ${esc(o.unit)}`}</p><small>${esc(o.small)}</small></div>` +
      `<div class="da-plot"><div class="da-ticks">${ticks.map((t) => `<span style="top:${Y(t)}%">${o.signed && t > 0 ? '+' : ''}${minus(t)}</span>`).join('')}</div>` +
      `<svg viewBox="0 0 ${LEN - 1} 100" preserveAspectRatio="none" role="img" aria-label="${esc(o.aria)}">${ticks.map((t) => `<path class="da-grid" d="M0 ${Y(t)}H${LEN - 1}"/>`).join('')}` +
      `${o.lines.map((l) => `<path class="da-thin" d="${path(l)}"/>`).join('')}${band}${o.mid ? `<path class="da-mid" d="${path(o.mid)}"/>` : ''}<path class="da-zero" d="M${-A} 0V100"/></svg></div></div>`
    );
  }
  const few = (count) => `The range of chance is absent: ${count} of ${SHIFTS} other places in this night count, and ${MIN_SHIFTS} are the minimum.`;
  /** The inside of the card. `o` is { measured, weak }: the badge of the oxygen and the badge of the pulse change. */
  function drawAround(r, o) {
    const many = r.ox.length >= LEAST,
      p = r.peak,
      c = r.chance,
      dips = (n) => `${n} dip${n === 1 ? '' : 's'}`;
    let say;
    if (!many) say = `<b>${dips(r.ox.length)}</b> ${r.ox.length === 1 ? 'is' : 'are'} too few for an average. Each line is one dip.`;
    else if (!p)
      say = r.hr.length
        ? `Only ${dips(r.hr.length)} ${r.hr.length === 1 ? 'has' : 'have'} a pulse level before. An average needs ${LEAST}.`
        : r.noHr
          ? 'The pulse has no average: the file has no pulse value.'
          : 'No dip has a pulse level before, so the pulse has no average.';
    else
      say =
        (p.s >= 0
          ? `The pulse rises by <b>${p.v.toFixed(1)} bpm</b> on average, ${p.s} s after the lowest oxygen. `
          : `The average pulse is highest ${-p.s} s before the lowest oxygen, <b>${p.v.toFixed(1)} bpm</b> above its level. `) +
        (c.peak == null ? few(c.count) : `In 95 of 100 chance placements, the highest point stays under ${c.peak.toFixed(1)} bpm. `) +
        o.weak;
    const ends = [A, BASE, 0, -BASE, 60, B].map((t) => `<span style="left:${((100 * (t - A)) / (LEN - 1)).toFixed(1)}%">${t === 0 ? 'lowest oxygen' : `${sign(t, 0)} s`}</span>`).join('');
    return (
      `<p class="da-say">${say}</p><div class="da-around${many ? '' : ' da-few'}">` +
      panel({
        name: 'Oxygen',
        ev: o.measured,
        big: r.low ? r.low.v.toFixed(1) : null,
        unit: '%',
        small: many ? 'lowest point of the average' : `no average under ${LEAST} dips`,
        lo: 90,
        hi: 98,
        lines: r.ox,
        mid: r.oxMean,
        aria: `Oxygen around ${dips(r.ox.length)}`,
        none: 'No dip has an oxygen value around it.'
      }) +
      panel({
        name: 'Pulse, change',
        ev: o.weak,
        big: p ? sign(p.v, 1) : null,
        unit: 'bpm',
        small: p ? 'highest point of the average' : `no average under ${LEAST} dips`,
        signed: true,
        lo: -5,
        hi: 10,
        lines: r.hr,
        mid: r.hrMean,
        band: c && c.peak != null ? c : null,
        aria: `Change of the pulse around ${dips(r.hr.length)}`,
        none: r.noHr ? 'No line: the file has no pulse value.' : 'No dip has a pulse level before it, so this signal has no line.'
      }) +
      `<div class="da-row da-foot"><div class="da-name"></div><div class="da-plot"><div class="da-secs">${ends}</div></div></div></div>` +
      `<p class="da-legend"><span><i class="da-k1"></i>one dip (oxygen ${r.ox.length}, pulse ${r.hr.length}, of ${r.dips})</span>` +
      (many ? '<span><i class="da-k2"></i>average of these dips</span>' : '') +
      (c && c.peak != null ? '<span><i class="da-k3"></i>range that chance gives at each second</span>' : '') +
      '</p>' +
      `<p class="tl-foot">${
        many
          ? `The pulse is the change from its mean between ${-A} and ${-BASE} s before the lowest oxygen. That mean leaves out the dip before and ${REST} s after it. A dip with fewer than ${BASE_N} values there has no pulse line. ` +
            (c && c.peak != null
              ? `For the amber range, the same dips move round the night in ${SHIFTS} equal steps. Compare the highest point with the value in the first sentence. The range holds for each second alone. `
              : '') +
            `A rise does not say that the dip is the cause. A line stops where the signal is absent. The average stops where fewer than ${LEAST} lines have signal.`
          : `From ${LEAST} dips the card shows the average and the range of chance.`
      }</p>`
    );
  }

  // ── nights as rows, hours as columns ────────────────────────────────────
  /** One cell for each hour of the clock: the seconds with a value, and the events. The key is the hour since 1970. */
  function hours(x) {
    const out = new Map(),
      cell = (s) => {
        const k = Math.floor((x.t0 + s * 1000) / 3600000);
        if (!out.has(k)) out.set(k, { sec: 0, v: 0 });
        return out.get(k);
      };
    for (let s = Math.max(0, Math.ceil(x.from)); s < x.to; s++) {
      const c = cell(s);
      if (fin(x.series[s])) c.sec++;
    }
    for (const s of x.at) if (s >= x.from && s < x.to) cell(s).v++;
    return out;
  }
  /** The hours of the day in use, in the order of a night: the first one follows the longest stretch with no hour in use. */
  function columns(used) {
    const has = (h) => used.has((h + 24) % 24);
    let from = 12,
      most = 0;
    for (let h = 0; h < 24; h++) {
      if (has(h) || !has(h - 1)) continue;
      let n = 1;
      while (n < 24 && !has(h + n)) n++;
      if (n > most) {
        most = n;
        from = h + n;
      }
    }
    return Array.from({ length: 24 - most }, (_, i) => (from + i) % 24);
  }
  /* A cell can also hold `words` (a reading with no number, such as "Low") and `why` (the cause of its dash). `o.dash` and
     `o.words` are the legend of the two; without them the table says "no signal" and has no cell with a word.
     A column is an hour of the clock. With `o.head` it is another hour, and `o.head(h)` is its name. `o.time` names the
     minutes of a cell when they are not minutes of signal, and `o.one` is the unit of the number 1.
     `o` is { cols, rows, steps, digits, unit, total }. A row is { name, now, cells, reason, total, sub }, and `cells` has one
     item for each column: null for no signal, or { v, sec }. A row with a reason draws no cell. */
  function grid(o) {
    const rate = (v) => o.steps.filter((s) => v >= s).length,
      most = o.steps.length - 1;
    const head = o.head || two,
      time = o.time || 'of signal';
    const cell = (r, c, i) => {
      const at = `${r.name}, ${o.head ? o.head(o.cols[i]) : `${two(o.cols[i])}:00`}`;
      const words = (c && c.words) || [],
        small = words.map((w) => `<small>${esc(w)}</small>`).join('');
      if (!c || !c.sec) {
        if (words.length) return `<td class="da-word" title="${esc(`${at} · the sensor said ${words.join(' and ')}, with no number`)}">${words.map(esc).join('<br>')}</td>`;
        return `<td class="da-no" title="${esc(`${at} · ${(c && c.why) || 'no signal, or not recorded'}`)}">–</td>`;
      }
      const v = c.v.toFixed(o.digits),
        min = c.sec < 60 ? 'under 1 min' : `${Math.floor(c.sec / 60)} min`,
        unit = (v === '1' && o.one) || o.unit;
      if (words.length) return `<td class="da-word" title="${esc(`${at} · ${v} ${unit} in ${min} of numbers; the sensor also said ${words.join(' and ')}, with no number`)}">${v}${small}</td>`;
      if (c.sec < FULL) return `<td class="da-part" title="${esc(`${at} · ${v} ${unit} in ${min} ${time}`)}"><span>${v}<small>${min}</small></span></td>`;
      return `<td class="da-q${rate(c.v)}" title="${esc(`${at} · ${v} ${unit} in ${min} ${time}`)}">${v}</td>`;
    };
    const body = o.rows
      .map(
        (r) =>
          `<tr${r.now ? ' class="da-now" aria-current="true"' : ''}><th scope="row">${esc(r.name)}</th>` +
          (r.reason ? `<td class="da-why" colspan="${o.cols.length}">${esc(r.reason)}</td>` : r.cells.map((c, i) => cell(r, c, i)).join('')) +
          `<td class="da-total"><b>${r.total == null ? '—' : esc(r.total)}</b>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</td></tr>`
      )
      .join('');
    return (
      `<div class="da-scroll"><table class="da-table${o.cols.length > 14 ? ' da-wide' : ''}"><thead><tr><th></th>${o.cols.map((h) => `<th scope="col">${esc(head(h))}</th>`).join('')}<th scope="col" class="da-total">${esc(o.total)}</th></tr></thead><tbody>${body}</tbody></table></div>` +
      `<p class="da-legend">${[0, ...o.steps].map((s, i) => `<span><i class="da-sq da-q${i}"></i>${i === 0 ? `under ${o.steps[0]}` : i > most ? `${s} or more` : `${s} to under ${o.steps[i]}`}</span>`).join('')}<span>${esc(o.unit)}</span></p>` +
      `<p class="da-legend"><span><i class="da-sq da-part"></i>under 45 min ${esc(time)}: the number and its minutes, with no color</span><span><i class="da-no">–</i>${esc(o.dash || 'no signal, or not recorded')}</span>${o.words ? `<span>${esc(o.words)}</span>` : ''}</p>`
    );
  }

  window.DexAround = { SHIFTS, MIN_SHIFTS, LEAST, FULL, A, B, cut, change, average, placements, around, drawAround, hours, columns, grid };
})();
