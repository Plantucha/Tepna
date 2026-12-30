/*
 * dex-forms-render.js: two chart forms that more than one Dex app draws with (recorded time as one bar, own earlier nights as dots)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no metric and reads no recording. It adds up stretches of time that the app
 * found, and it places finished values on a line. An absent value is "—" with its reason.
 * It is a plain script and loads BEFORE the render file of the app. The look is in `dex-forms.css`.
 * The page gives `window.evBadge(label)`, as for `dex-parts-render.js`. Each text goes through `esc` here.
 * Exposes window.DexForms
 */
((global) => {
  'use strict';
  const fin = Number.isFinite;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const badge = (label) => (label && typeof global.evBadge === 'function' ? global.evBadge(label) : '');
  const cardH = (o) => `<div class="card-h">${o.icon && global.DexParts ? global.DexParts.icon(o.icon) : ''}${esc(o.title)} ${badge(o.label)}</div>`;
  const nights = (n) => `${n} earlier night${n === 1 ? '' : 's'}`;

  // ── recorded time ────────────────────────────────────────────────────────
  /** The length of the union of the stretches, in seconds, inside 0 to `total`. */
  function covered(spans, total) {
    let sum = 0,
      end = 0;
    const list = spans.map((s) => ({ a: Math.max(0, s.a), b: Math.min(total, s.b) })).filter((s) => s.b > s.a);
    for (const s of list.sort((x, y) => x.a - y.a)) {
      if (s.b > end) sum += s.b - Math.max(s.a, end);
      end = Math.max(end, s.b);
    }
    return sum;
  }
  /** Seconds of each mark. A second that two marks cover belongs to the first mark, so no second counts twice.
   *  `marks` is a list of `{ k, spans: [{ a, b }] }`. The answer has one key for each mark, and `rest`. */
  function split(total, marks) {
    const out = {};
    let all = [],
      before = 0;
    for (const m of marks) {
      all = all.concat(m.spans);
      const now = covered(all, total);
      out[m.k] = now - before;
      before = now;
    }
    out.rest = total - before;
    return out;
  }
  /** `42 s`, `3 min 20 s`, `41 min`, `6 h 12 min`. */
  function time(sec) {
    const s = Math.round(sec),
      m = Math.round(sec / 60);
    if (s < 60) return `${s} s`;
    if (s < 600) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
  }
  /* A small part never reads as 0 %, and the rest beside it never reads as 100 %. */
  function share(sec, total) {
    const p = (100 * sec) / total;
    if (p > 0 && p < 1) return '<1 %';
    if (p > 99 && p < 100) return '>99 %';
    return `${Math.round(p)} %`;
  }
  /** The steps below the bar: lengths from 0, and no clock times. */
  function lengths(total) {
    const step = [10, 30, 60, 120, 300, 600, 3600, 7200, 14400].find((s) => total / s <= 8) || Math.ceil(total / 8 / 3600) * 3600;
    const word = (s) => (s % 3600 === 0 && step >= 3600 ? `${s / 3600} h` : step >= 60 ? `${s / 60} min` : `${s} s`);
    const out = [];
    for (let s = 0; s <= total; s += step) out.push({ at: (100 * s) / total, text: word(s) });
    return out.filter((t) => t.at < 97);
  }
  /** One bar with parts that do not overlap.
   *  @param {{ title: string, label?: string, icon?: string, say: string, parts: { k: string, name: string, sec: number, label: string, why?: string }[], cap?: string }} o
   *  The first part is the one that `say` names. `k` is the look: on, off, low, none or unk. */
  function timeBar(o) {
    const total = o.parts.reduce((a, p) => a + p.sec, 0);
    if (!(total > 0) || o.parts.some((p) => !(p.sec >= 0))) return absent(o, 'the recorded time is not known');
    const seen = o.parts.filter((p) => p.sec > 0),
      first = o.parts[0];
    const tip = (p) =>
      esc(`${p.name}: ${time(p.sec)}, ${share(p.sec, total)}`)
        .replace('&lt;', 'under ')
        .replace('&gt;', 'over ');
    return (
      `<div class="card fm-card">${cardH(o)}<p class="fm-say"><b>${time(first.sec)}</b> ${esc(o.say)}, of <b>${time(total)}</b> recorded</p>` +
      `<div class="fm-bar" role="img" aria-label="${seen.map(tip).join('. ')}">${seen.map((p) => `<i class="fm-${p.k}" style="flex:${p.sec.toFixed(1)} 1 0" title="${tip(p)}"></i>`).join('')}</div>` +
      `<div class="fm-ax" aria-hidden="true">${lengths(total)
        .map((t) => `<span style="left:${t.at.toFixed(2)}%">${t.text}</span>`)
        .join('')}</div>` +
      `<table class="fm-parts"><tbody>${o.parts
        .map(
          (p) =>
            `<tr><th scope="row"><i class="fm-key fm-${p.k}"></i>${esc(p.name)} ${badge(p.label)}${p.why ? `<small>${esc(p.why)}</small>` : ''}</th><td>${time(p.sec)}</td><td>${share(p.sec, total).replace('<', '&lt;').replace('>', '&gt;')}</td></tr>`
        )
        .join('')}</tbody></table>` +
      `<p class="fm-cap">The bar adds up time. It does not show when each part was.${o.cap ? ' ' + esc(o.cap) : ''}</p></div>`
    );
  }
  const absent = (o, why) => `<div class="card fm-card">${cardH(o)}<p class="fm-say">— <small>${esc(why)}</small></p></div>`;

  // ── own earlier nights ───────────────────────────────────────────────────
  /** The band of the middle half needs this many earlier nights with a value in the same row. */
  const BAND_FROM = 10;
  function quantile(sorted, f) {
    const i = (sorted.length - 1) * f,
      j = Math.floor(i),
      up = sorted[Math.min(j + 1, sorted.length - 1)];
    return sorted[j] + (up - sorted[j]) * (i - j);
  }
  function steps(lo, hi) {
    const raw = (hi - lo) / 4,
      ten = 10 ** Math.floor(Math.log10(raw)),
      step = [1, 2, 5, 10].map((k) => k * ten).find((s) => s >= raw) || raw,
      out = [];
    for (let i = Math.ceil(lo / step); i * step <= hi; i++) out.push(i * step);
    return { list: out, digits: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) };
  }
  /** One row. `old` holds `{ v, when }`, oldest first. `now` is null with `why`, or the value of this night. */
  function nightRow(m) {
    const old = m.old.filter((d) => fin(d.v)),
      has = fin(m.now),
      f = (v) => v.toFixed(m.digits),
      unit = m.unit ? ' ' + esc(m.unit) : '';
    const head =
      `<div class="fm-name"><b>${esc(m.name)}</b> ${badge(m.label)}</div>` +
      `<div class="fm-now">${has ? `<b>${f(m.now)}</b>${unit}` : `<b>—</b><small>${esc(m.why || 'no value in this night')}</small>`}</div>`;
    const count = `<div class="fm-count">${old.length ? nights(old.length) : 'no earlier night with a value'}</div>`;
    const all = old.map((d) => d.v).concat(has ? [m.now] : []);
    if (!all.length) return `<div class="fm-row">${head}<div class="fm-plot"></div>${count}</div>`;
    const low = Math.min(...all),
      high = Math.max(...all),
      pad = (high - low) * 0.12 || Math.abs(high) * 0.05 || 1,
      lo = low - pad,
      hi = high + pad,
      X = (v) => (100 * (v - lo)) / (hi - lo);
    /* Dots at one place go apart up and down, so a reader can count them. The mark of this night keeps its place. */
    const taken = has ? [0, 1, 2].map((k) => ({ x: X(m.now), k, r: k ? 2 : 3.2 })) : [];
    const dots = old
      .slice()
      .sort((a, b) => a.v - b.v)
      .map((d) => {
        const x = X(d.v);
        let k = 0;
        while (k < 4 && taken.some((s) => s.k === k && Math.abs(s.x - x) < s.r)) k++;
        taken.push({ x, k, r: 2.2 });
        const y = k % 2 ? (k + 1) / 2 : -k / 2;
        return `<i class="fm-dot" style="left:${x.toFixed(2)}%;top:calc(50% + ${y * 8}px)" title="${esc(d.when ? d.when + ': ' : '')}${f(d.v)}${unit}"></i>`;
      });
    const sorted = old.map((d) => d.v).sort((a, b) => a - b),
      q1 = quantile(sorted, 0.25),
      q3 = quantile(sorted, 0.75);
    const band =
      old.length >= BAND_FROM
        ? `<i class="fm-mid" style="left:${X(q1).toFixed(2)}%;width:${(X(q3) - X(q1)).toFixed(2)}%" title="middle half of the earlier nights: ${f(q1)} to ${f(q3)}${unit}"></i>`
        : '';
    const ax = steps(lo, hi);
    const line = `<div class="fm-line">${band}${dots.join('')}${has ? `<i class="fm-this" style="left:${X(m.now).toFixed(2)}%" title="this night: ${f(m.now)}${unit}"></i>` : ''}</div>`;
    const ticks = ax.list.filter((t) => X(t) > 3 && X(t) < 97).map((t) => `<span style="left:${X(t).toFixed(2)}%">${t.toFixed(ax.digits)}</span>`);
    return `<div class="fm-row">${head}<div class="fm-plot">${line}<div class="fm-ax" aria-hidden="true">${ticks.join('')}</div></div>${count}</div>`;
  }
  /** This night beside the earlier nights of the same reader. The app passes only recordings of one kind.
   *  @param {{ count: number, rows: object[], label?: string, cap?: string, title?: string }} o `count` is the number of earlier nights */
  function ownNights(o) {
    const title = o.title || `This night beside your ${nights(o.count)}`;
    if (!(o.count > 0)) return absent({ title: o.title || 'This night beside your earlier nights', label: o.label }, 'no earlier night of the same kind is loaded');
    const banded = o.rows.some((m) => m.old.filter((d) => fin(d.v)).length >= BAND_FROM);
    return (
      `<div class="card fm-card">${cardH({ title, label: o.label })}<div class="fm-own">${o.rows.map(nightRow).join('')}</div>` +
      `<p class="fm-legend"><span><i class="fm-this"></i>this night</span><span><i class="fm-dot"></i>one earlier night</span>${banded ? `<span><i class="fm-mid"></i>middle half of the earlier nights, from ${BAND_FROM} nights</span>` : ''}</p>` +
      `<p class="fm-cap">Each row has its own scale.${banded ? ' The band only describes these nights. It is no normal range.' : ''}${o.cap ? ' ' + esc(o.cap) : ''}</p></div>`
    );
  }

  global.DexForms = { BAND_FROM, covered, split, time, share, lengths, timeBar, ownNights, absent };
})(window);
