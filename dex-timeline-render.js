/*
 * dex-timeline-render.js: the night on one time axis, with one time line over all lanes
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no metric and reads no recording. The app gives each lane as data, and
 * the reason for each stretch that has no value. Such a stretch is hatched and never drawn as a line.
 * All times are recorded seconds from the start of the recording.
 *
 *   const TL = DexTimeline.create({
 *     el, id,        the id of the block on the page, and the start of the id of each part in it
 *     lanes,         [{ id, name, unit, ev, to, col, h, note, more }]. `ev` is the registry label that grades
 *                    the lane, `to` the block that a click opens, `more` a lane that the reader adds
 *     lane(def),     gives { kind, absent: [{ a, b, reason }], value(sec) } and the data of its kind:
 *                    line: series, one value for each second · step: blocks [{ a, b, y }] · tick: events [{ sec }]
 *                    stage: blocks [{ a, b, s }] with s one of Wake, REM, Light, Deep · text: blocks [{ a, b, s }]
 *                    band: low [{ a, b }]. `value` gives a text or null, `scale` fixes the axis { lo, hi, cut },
 *                    and `none` is the value that is shown in gray. A value outside the scale stays at the edge
 *                    with a mark there. With no scale, a peak far above the rest is cut and marked the same way:
 *                    give the lane a scale when that peak is the finding
 *     words,         { code: text } for the reasons; a code with no text is read with spaces, and a stretch
 *                    with no code says "no reason given"
 *     absentText,    optional: what the hatching means, for the legend and the tips. The default is
 *                    "left out of the analysis"; a sensor that was off needs its own text, such as "no value"
 *     how, key,      the line above the lanes, and the legend below them
 *     spans,         [[seconds or null, name]], the zoom buttons; null is the whole recording
 *     events(),      optional: the seconds that the two Event buttons go to
 *     onTime(sec, quiet), onSpan(sec),   optional: the line moved, or the zoom changed. When `onSpan` gives
 *                    true, `onTime` runs again
 *     chip, charts   optional: the id of a block that shows the time (in its <b> when it has one), and { id: seconds in one unit of the x axis }
 *   });
 *   ONE NIGHT. The ruler shows clock times and no date, so an axis of many days needs a chart of its own.
 *   TL.open({ key, total, t0Ms, sec });   the names, notes, `how` and `key` are markup of the app: escape file text
 */
(() => {
  'use strict';
  const fin = Number.isFinite;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const badge = (label) => (window.evBadge ? window.evBadge(label) : '');
  const at = (list, sec) => list.find((s) => sec >= s.a && sec < s.b) || null;
  /** The text of a reason. `words` belongs to the app. */
  const reasonText = (words, code) => esc((words && words[code]) || String(code || 'no reason given').replace(/-/g, ' '));

  /** Clock time when the file has a date, and time from the start when it has none. */
  function clock(t0Ms, sec, withSec) {
    /* The start can hold a part of a second, so the sum is rounded and not the seconds alone: 08:00 must not read 07:59. */
    if (t0Ms != null) return new Date(Math.round(t0Ms / 1000 + Math.max(0, sec)) * 1000).toISOString().slice(11, withSec ? 19 : 16);
    const s = Math.max(0, Math.round(sec));
    const p = (v) => String(v).padStart(2, '0');
    return Math.floor(s / 3600) + ':' + p(Math.floor(s / 60) % 60) + (withSec ? ':' + p(s % 60) : '');
  }
  /** The parts of 0..total that no block covers. `reasonAt(sec)` names the reason of a part. */
  function gaps(blocks, total, reasonAt) {
    const out = [];
    let at = 0;
    for (const b of blocks.slice().sort((x, y) => x.a - y.a)) {
      if (b.a - at > 1) out.push({ a: at, b: b.a });
      at = Math.max(at, b.b);
    }
    if (total - at > 1) out.push({ a: at, b: total });
    for (const g of out) g.reason = reasonAt((g.a + g.b) / 2);
    return out;
  }

  // ── drawing: these parts hold no state ───────────────────────────────────
  const pct = (f) => (f * 100).toFixed(3) + '%';
  /** One hatch for each run of stretches that touch, so that its stripes show no seam. Each reason in it keeps its own tip.
      A window start is kept to 0.0001 minute, so two ends that differ by less than 0.01 s touch. */
  function hatches(list, v, why, head) {
    const runs = [];
    for (const s of list.slice().sort((x, y) => x.a - y.a)) {
      const a = Math.max(v.a, s.a),
        b = Math.min(v.b, s.b);
      if (!(b > a)) continue;
      const run = runs[runs.length - 1],
        last = run && run.parts[run.parts.length - 1];
      if (!run || a - run.b > 0.01) runs.push({ a, b, parts: [{ a, b, reason: s.reason }] });
      else {
        if (last.reason === s.reason && a - last.b <= 0.01) last.b = Math.max(last.b, b);
        else run.parts.push({ a, b, reason: s.reason });
        run.b = Math.max(run.b, b);
      }
    }
    const at = (p, from, span) => `title="${head}: ${why(p.reason)}" style="left:${pct((p.a - from) / span)};width:${pct((p.b - p.a) / span)}"`;
    return runs
      .map((run) => {
        const span = v.b - v.a;
        if (run.parts.length === 1) return `<i class="tl-hatch" ${at(run.parts[0], v.a, span)}></i>`;
        const tips = run.parts.map((p) => `<i class="tl-why" ${at(p, run.a, run.b - run.a)}></i>`).join('');
        return `<i class="tl-hatch" style="left:${pct((run.a - v.a) / span)};width:${pct((run.b - run.a) / span)}">${tips}</i>`;
      })
      .join('');
  }
  /** The value range of a lane over the whole night, so that a zoom does not change the scale. */
  function range(ys) {
    const ok = ys.filter(fin);
    if (!ok.length) return null;
    let lo = Infinity,
      hi = -Infinity;
    for (const y of ok) {
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    const top = window.DexParts ? window.DexParts.outlierTop(ok) : null;
    if (top != null) hi = top;
    const pad = (hi - lo) * 0.08 || 1;
    return { lo: lo < 0 ? lo - pad : Math.max(0, lo - pad), hi: hi + pad, cut: top != null };
  }
  /** A lane with values but no scale of its own takes the range of its values. */
  function scaleOf(lane) {
    const own = range(lane.kind === 'step' ? lane.blocks.map((b) => b.y) : lane.series);
    return own && lane.scale ? lane.scale : own;
  }
  /** The stretches where the line leaves the scale: `top` above it and `bottom` below it, each with its farthest value. */
  function cuts(lane) {
    const R = scaleOf(lane),
      out = { top: [], bottom: [] };
    if (!R) return out;
    const see = (a, b, y) => {
      const side = !fin(y) ? null : y > R.hi ? 'top' : y < R.lo ? 'bottom' : null;
      if (!side) return;
      const last = out[side][out[side].length - 1];
      if (last && a - last.b <= 1) {
        last.b = b;
        last.y = side === 'top' ? Math.max(last.y, y) : Math.min(last.y, y);
      } else out[side].push({ a, b, y });
    };
    if (lane.kind === 'step') for (const b of lane.blocks) see(b.a, b.b, b.y);
    else lane.series.forEach((y, i) => see(i, i + 1, y));
    return out;
  }
  function cutMarks(lane, v) {
    const c = cuts(lane);
    let h = '';
    for (const side of ['top', 'bottom'])
      for (const s of c[side]) {
        const a = Math.max(v.a, s.a),
          b = Math.min(v.b, s.b);
        if (b > a)
          h += `<i class="tl-cut ${side}" title="Off the scale, ${side === 'top' ? 'highest' : 'lowest'} ${Math.round(s.y * 100) / 100}" style="left:${pct((a - v.a) / (v.b - v.a))};width:${pct((b - a) / (v.b - v.a))}"></i>`;
      }
    return h;
  }
  function curve(lane, v) {
    const step = lane.kind === 'step';
    const R = scaleOf(lane);
    if (!R) return '';
    const x = (s) => ((s - v.a) / (v.b - v.a)) * 1000,
      y = (q) => 100 - ((Math.max(R.lo, Math.min(q, R.hi)) - R.lo) / (R.hi - R.lo)) * 100;
    let d = '',
      area = '';
    if (step) {
      let end = null;
      for (const b of lane.blocks) {
        if (!fin(b.y)) continue;
        const a0 = x(b.a).toFixed(1),
          a1 = x(b.b).toFixed(1),
          h = y(b.y).toFixed(1);
        d += (end != null && b.a - end <= 1 ? 'L' : 'M') + a0 + ' ' + h + 'L' + a1 + ' ' + h;
        area += `M${a0} 100L${a0} ${h}L${a1} ${h}L${a1} 100Z`;
        end = b.b;
      }
    } else {
      /* More seconds than pixels: each bin draws its lowest and its highest second, so no peak is lost. */
      const s = lane.series,
        i0 = Math.max(0, Math.floor(v.a)),
        i1 = Math.min(s.length, Math.ceil(v.b) + 1),
        bin = Math.max(1, Math.floor((i1 - i0) / 700));
      let up = true;
      for (let i = i0; i < i1; i += bin) {
        let lo = null,
          hi = null;
        for (let j = i; j < Math.min(i1, i + bin); j++) {
          if (!fin(s[j])) continue;
          if (lo == null || s[j] < s[lo]) lo = j;
          if (hi == null || s[j] > s[hi]) hi = j;
        }
        if (lo == null) {
          up = true;
          continue;
        }
        for (const j of lo === hi ? [lo] : [Math.min(lo, hi), Math.max(lo, hi)]) {
          d += (up ? 'M' : 'L') + x(j).toFixed(1) + ' ' + y(s[j]).toFixed(1);
          up = false;
        }
      }
    }
    return `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${area ? `<path class="a" d="${area}"/>` : ''}<path class="l" d="${d}"/></svg>${cutMarks(lane, v)}`;
  }
  const ROWS = ['Wake', 'REM', 'Light', 'Deep'];
  /** The labels beside a plot: the two ends of its scale, or the four sleep stages. A `+` marks a cut top, and a `<` a cut bottom. */
  function axis(lane) {
    if (lane.kind === 'stage') return lane.blocks.length ? ROWS.map((s, i) => `<span style="top:${3 + i * 24}%">${s}</span>`).join('') : '';
    if (lane.kind !== 'step' && lane.kind !== 'line') return '';
    const R = scaleOf(lane);
    if (!R) return '';
    /* A scale that the app gives keeps its own digits, and both ends show the same number of them. */
    const own = (q) => (String(Math.round(q * 1000) / 1000).split('.')[1] || '').length;
    const digits = lane.scale ? Math.max(own(R.lo), own(R.hi)) : R.hi - R.lo < 4 ? 1 : 0;
    const c = cuts(lane);
    return `<span class="t">${R.hi.toFixed(digits)}${R.cut || c.top.length ? '+' : ''}</span><span class="b">${c.bottom.length ? '&lt;' : ''}${R.lo.toFixed(digits)}</span>`;
  }
  function bars(list, v, cls, top, height) {
    let h = '';
    for (const s of list) {
      const a = Math.max(v.a, s.a),
        b = Math.min(v.b, s.b);
      if (b > a) h += `<i class="${cls(s)}" style="left:${pct((a - v.a) / (v.b - v.a))};width:${pct((b - a) / (v.b - v.a))};top:${top(s)};height:${height}"></i>`;
    }
    return h;
  }
  function plot(lane, v) {
    if (lane.kind === 'step' || lane.kind === 'line') return curve(lane, v);
    if (lane.kind === 'stage')
      return bars(
        lane.blocks,
        v,
        (s) => 'tl-bar st-' + s.s.toLowerCase(),
        (s) => 4 + ROWS.indexOf(s.s) * 24 + '%',
        '18%'
      );
    if (lane.kind === 'tick') {
      let d = '';
      for (const e of lane.events) if (e.sec >= v.a && e.sec <= v.b) d += `M${(((e.sec - v.a) / (v.b - v.a)) * 1000).toFixed(1)} 15V85`;
      return d ? `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><path class="l" d="${d}"/></svg>` : '';
    }
    if (lane.kind === 'text') {
      const same = [];
      for (const b of lane.blocks) {
        const last = same[same.length - 1];
        if (last && last.s === b.s && b.a - last.b <= 1) last.b = b.b;
        else same.push({ ...b });
      }
      return same
        .map((s) => ({ s, a: Math.max(v.a, s.a), b: Math.min(v.b, s.b) }))
        .filter((o) => o.b > o.a)
        .map((o) => `<i class="tl-word" title="${esc(o.s.s)}" style="left:${pct((o.a - v.a) / (v.b - v.a))};width:${pct((o.b - o.a) / (v.b - v.a))}">${esc(o.s.s)}</i>`)
        .join('');
    }
    /* `band`: a signal that is there, with the stretches of low quality in red. */
    return (
      '<i class="tl-bar ok" style="left:0;width:100%;top:24%;height:52%"></i>' +
      bars(
        lane.low,
        v,
        () => 'tl-bar low',
        () => '24%',
        '52%'
      )
    );
  }
  const TICKS = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 7200];
  /** The times that the ruler names, each with its place `f` from 0 to 1. A faint line runs down from each of them. */
  function ticks(t0Ms, v) {
    const span = v.b - v.a,
      step = TICKS.find((s) => span / s <= 9) || 14400;
    const off = t0Ms != null ? (t0Ms / 1000) % 86400 : 0;
    const out = [];
    for (let k = Math.ceil((v.a + off) / step); k * step - off <= v.b; k++) {
      const s = k * step - off;
      out.push({ f: (s - v.a) / span, text: clock(t0Ms, s, step < 60), odd: k % 2 !== 0 });
    }
    return out;
  }
  /* A phone has room for PHONE_LABELS names. With more of them, each second one has a class that hides it there. */
  const PHONE_LABELS = 5;
  function ruler(t0Ms, v) {
    const named = ticks(t0Ms, v).filter((t) => t.f > 0.07 && t.f < 0.93); // no label cut at an end
    const many = named.length > PHONE_LABELS;
    return named.map((t) => `<span${many && t.odd ? ' class="tl-2nd"' : ''} style="left:${pct(t.f)}">${t.text}</span>`).join('');
  }
  function grid(t0Ms, v) {
    let h = '';
    for (const t of ticks(t0Ms, v)) if (t.f > 0 && t.f < 1) h += `<i style="left:${pct(t.f)}"></i>`;
    return `<div class="tl-grid" aria-hidden="true">${h}</div>`;
  }
  /* A note of more than NOTE letters makes a third line in the label column, so it stands below the plot with the name of its lane. */
  const NOTE = 22;
  const longNote = (def) => (def.note || '').length > NOTE;
  const noteList = (lanes) =>
    lanes
      .filter((l) => longNote(l.def))
      .map((l) => `<span>${l.def.name}: ${l.def.note}</span>`)
      .join('');

  /** The row of counts above the time line. A count of zero or no count gives no entry. The row grades nothing. */
  function counts(title, list) {
    const out = list.filter((c) => c.n > 0).map((c) => `<li><a href="#${c.to}"><b>${esc(c.n.toLocaleString('en-US'))}</b> ${c.n === 1 ? c.one : c.many} ${badge(c.ev)}</a></li>`);
    return out.length ? `<h3>${title}</h3><ul>${out.join('')}</ul>` : '';
  }

  // ── one time line on a page ──────────────────────────────────────────────
  function create(opts) {
    const id = opts.id || 'tl',
      charts = opts.charts || {};
    const SPANS = opts.spans || [[null, 'Night']];
    const why = (code) => reasonText(opts.words, code);
    const absentText = esc(opts.absentText || 'left out of the analysis'),
      head = opts.absentText ? absentText.charAt(0).toUpperCase() + absentText.slice(1) : 'Left out';
    const S = { open: false, t0Ms: null, total: 0, sec: 0, first: 0, moved: false, span: null, view: null, lanes: [], second: null, extra: new Set(), key: null };

    function setView() {
      const T = S.total,
        w = S.span == null ? T : Math.min(T, S.span);
      const a = Math.max(0, Math.min(T - w, S.sec - w / 2));
      S.view = { a, b: a + w };
    }
    function build() {
      S.lanes = opts.lanes.filter((l) => !l.more || S.extra.has(l.id)).map((l) => ({ def: l, data: opts.lane(l) }));
    }
    /** The rows of a chart with its line and its time axis. `chart` starts the name of each part, so two charts can stand on one page. */
    function body(chart, lanes, v) {
      return (
        `<div class="tl-body" id="${chart}Body"><div class="tl-cur" aria-hidden="true"><b id="${chart}Tag"></b></div>${grid(S.t0Ms, v)}` +
        lanes
          .map(
            ({ def, data }) =>
              `<div class="tl-row" data-lane="${def.id}" style="--h:${def.h}px"><a class="tl-name"${def.to ? ` href="#${def.to}"` : ''}><span>${def.name} ${badge(def.ev)}${def.note && !longNote(def) ? ` <small>${def.note}</small>` : ''}</span>` +
              `<span class="tl-v" id="${chart}v-${def.id}"></span></a><div class="tl-y" aria-hidden="true">${axis(data)}</div><div class="tl-plot${def.col ? ' c-' + def.col : ''}" role="img" aria-label="${esc(def.name)} over time">${plot(data, v)}${hatches(data.absent, v, why, head)}</div></div>`
          )
          .join('') +
        `<div class="tl-row tl-rule"><span class="tl-name">Time</span><div class="tl-y"></div><div class="tl-plot" id="${chart}Rule" role="slider" tabindex="0" aria-label="Selected time">${ruler(S.t0Ms, v)}</div></div></div>`
      );
    }
    function draw() {
      const el = $(opts.el),
        v = S.view;
      if (!el || !v) return;
      const spans = SPANS.map(([s, n]) => `<button type="button" class="tl-b" data-span="${s == null ? '' : s}" aria-pressed="${S.span === s}">${n}</button>`).join('');
      const add = opts.lanes
        .filter((l) => l.more)
        .map((l) => `<label><input type="checkbox" data-lane-add="${l.id}"${S.extra.has(l.id) ? ' checked' : ''}> ${l.name}</label>`)
        .join('');
      const wasOpen = el.querySelector('.tl-add') && el.querySelector('.tl-add').open;
      const block =
        `<div class="tl-head"><p class="tl-how">${opts.how || ''}</p><div class="tl-tools">` +
        (opts.events ? `<span class="tl-g"><button type="button" class="tl-b" id="${id}Prev">◂ Event</button><button type="button" class="tl-b" id="${id}Next">Event ▸</button></span>` : '') +
        `<span class="tl-g" role="group" aria-label="Time span">${spans}</span>` +
        (add ? `<details class="tl-add"${wasOpen ? ' open' : ''}><summary class="tl-b">+ Add a lane</summary><div>${add}</div></details>` : '') +
        '</div></div>' +
        body(id, S.lanes, v) +
        `<div class="tl-foot"><span><i class="tl-hatch key"></i>${absentText}</span>${opts.key || ''}${noteList(S.lanes)}${S.lanes.some(({ data }) => axis(data).indexOf('+</span>') > 0) ? '<span>+ the line is cut at the top</span>' : ''}${S.lanes.some(({ data }) => axis(data).indexOf('&lt;') > 0) ? '<span>&lt; the line is cut at the bottom</span>' : ''}</div>`;
      el.innerHTML = block;
      bind(el);
      cursor();
    }
    /** Puts the line and the values of one chart at the selected time. */
    function point(chart, lanes, v) {
      const host = $(chart + 'Body');
      if (!v || !host) return;
      host.style.setProperty('--f', ((S.sec - v.a) / (v.b - v.a)).toFixed(5));
      /* A span leaves out its own end, so a line at the end of the night reads the second before it. */
      const sec = Math.max(0, Math.min(S.sec, S.total - 1));
      const now = clock(S.t0Ms, S.sec, true);
      $(chart + 'Tag').textContent = now;
      for (const { def, data } of lanes) {
        const val = data.value(sec),
          gap = val == null ? at(data.absent, sec) : null;
        const value =
          val == null
            ? `—<small>${why(gap && gap.reason)}</small>`
            : `<b${data.none != null && val === data.none ? ' class="none"' : ''}>${esc(val)}</b>${def.unit ? `<small>${def.unit}</small>` : ''}`;
        $(chart + 'v-' + def.id).innerHTML = value;
      }
      const rule = $(chart + 'Rule');
      rule.setAttribute('aria-valuemin', '0');
      rule.setAttribute('aria-valuemax', String(Math.round(S.total)));
      rule.setAttribute('aria-valuenow', String(Math.round(S.sec)));
      rule.setAttribute('aria-valuetext', now);
    }
    function cursor() {
      if (!S.view || !$(id + 'Body')) return;
      point(id, S.lanes, S.view);
      if (S.second) point(S.second.id, S.second.lanes, S.second.view);
      const chip = opts.chip ? $(opts.chip) : null;
      if (S.sec !== S.first) S.moved = true;
      if (chip) {
        /* Before the reader moves the line there is no selected time to go back to. */
        chip.hidden = !S.moved;
        (chip.querySelector('b') || chip).textContent = clock(S.t0Ms, S.sec, true);
      }
      marks();
    }
    /** A chart of the whole recording for another page, with the same line. `lanes` are its lanes in order. */
    function second(chart, lanes) {
      S.second = { id: chart, lanes: lanes.map((def) => ({ def, data: opts.lane(def) })), view: { a: 0, b: S.total } };
      const notes = noteList(S.second.lanes);
      return body(chart, S.second.lanes, S.second.view) + (notes ? `<div class="tl-foot">${notes}</div>` : '');
    }
    function bindSecond() {
      if (!S.second) return;
      move(S.second.id, () => S.second.view, false);
      cursor();
    }

    /* The other pages keep the time: a line at the selected time on each chart that has a night axis. */
    function marks() {
      for (const chart in charts) {
        const host = $(chart);
        if (!host) continue;
        for (const svg of host.querySelectorAll('svg[data-night-x]')) {
          const [x0, x1, l, rt, top, bottom] = svg.dataset.nightX.split(' ').map(Number),
            f = (S.sec / charts[chart] - x0) / (x1 - x0);
          const old = svg.querySelector('.tl-mark');
          if (old) old.remove();
          if (!(f >= 0 && f <= 1)) continue;
          const ln = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          ln.setAttribute('class', 'tl-mark');
          ln.setAttribute('d', `M${(l + f * (rt - l)).toFixed(1)} ${top}V${bottom}`);
          svg.appendChild(ln);
        }
      }
    }

    let frame = 0;
    /** Moves the line. `quiet` tells the app that the move came from its own plot. */
    function setTime(sec, quiet) {
      if (!S.open || !fin(sec)) return;
      S.sec = Math.max(0, Math.min(S.total, sec));
      const v = S.view,
        out = !v || S.sec < v.a || S.sec > v.b;
      if (out) {
        setView();
        draw();
      } else cursor();
      if (!opts.onTime) return;
      const go = () => {
        frame = 0;
        opts.onTime(S.sec, !!quiet);
      };
      if (quiet) go();
      else if (!frame) frame = requestAnimationFrame(go);
    }
    function setSpan(sec) {
      S.span = sec;
      setView();
      draw();
      if (opts.onSpan && opts.onSpan(sec)) setTime(S.sec);
    }
    function stepEvent(dir) {
      const secs = opts
        .events()
        .filter(fin)
        .sort((a, b) => a - b);
      const next = dir > 0 ? secs.find((s) => s > S.sec + 0.5) : secs.filter((s) => s < S.sec - 0.5).pop();
      if (next != null) setTime(next);
    }

    function bind(el) {
      if (opts.events) {
        $(id + 'Prev').onclick = () => stepEvent(-1);
        $(id + 'Next').onclick = () => stepEvent(1);
      }
      for (const b of el.querySelectorAll('[data-span]'))
        b.onclick = () => {
          setSpan(b.dataset.span ? Number(b.dataset.span) : null);
          const again = el.querySelector(`[data-span="${b.dataset.span}"]`);
          if (again) again.focus();
        };
      for (const c of el.querySelectorAll('[data-lane-add]'))
        c.onchange = () => {
          if (c.checked) S.extra.add(c.dataset.laneAdd);
          else S.extra.delete(c.dataset.laneAdd);
          build();
          draw();
          const again = el.querySelector(`[data-lane-add="${c.dataset.laneAdd}"]`);
          if (again) again.focus();
        };
      move(id, () => S.view, true);
    }
    /** The pointer and the keys that move the line of one chart. `open` makes a click also open the page of the lane. */
    function move(chart, view, open) {
      const rule = $(chart + 'Rule'),
        host = $(chart + 'Body');
      const secAt = (e) => {
        const q = rule.getBoundingClientRect();
        return view().a + Math.max(0, Math.min(1, (e.clientX - q.left) / q.width)) * (view().b - view().a);
      };
      let down = null;
      host.onpointerdown = (e) => {
        const p = e.target.closest('.tl-plot');
        if (!p || e.button) return;
        down = { x: e.clientX, moved: false, row: p.parentElement };
        host.setPointerCapture(e.pointerId);
      };
      host.onpointermove = (e) => {
        if (!down) return;
        if (Math.abs(e.clientX - down.x) > 3) down.moved = true;
        if (down.moved) setTime(secAt(e));
      };
      host.onpointerup = (e) => {
        if (!down) return;
        const d = down;
        down = null;
        setTime(secAt(e));
        const a = d.row.querySelector('a.tl-name');
        if (open && !d.moved && a) a.click();
      };
      host.onpointercancel = () => {
        down = null;
      };
      rule.onkeydown = (e) => {
        const w = view().b - view().a;
        const to = { ArrowLeft: S.sec - w / 100, ArrowRight: S.sec + w / 100, PageUp: S.sec + w / 10, PageDown: S.sec - w / 10, Home: 0, End: S.total }[e.key];
        if (to == null) return;
        e.preventDefault();
        setTime(to);
        $(chart + 'Rule').focus();
      };
    }

    /** Shows one recording. The same `key` comes again when a file is added: then the line keeps its place. */
    function open(o) {
      S.open = true;
      S.t0Ms = o.t0Ms;
      S.total = o.total;
      S.second = null;
      if (o.key !== S.key) {
        S.key = o.key;
        S.span = null;
        S.sec = S.first = o.sec;
        S.moved = false;
      }
      build();
      setView();
      draw();
      setTime(S.sec);
    }

    if (typeof MutationObserver === 'function' && document.body) new MutationObserver(() => S.open && marks()).observe(document.body, { attributes: true, attributeFilter: ['data-dx'] });

    return { open, setTime, time: () => S.sec, second, bindSecond };
  }

  window.DexTimeline = { create, clock, gaps, hatches, at, counts, plot, reasonText };
})();
