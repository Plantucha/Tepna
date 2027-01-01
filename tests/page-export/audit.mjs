// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// One state is one look at the page: its texts and the files that it saved. This part judges states. No browser, no file.
import * as C from './compare.mjs';

export const mask = (s) =>
  String(s ?? '')
    .replace(/\b(?=[a-f]*\d)[0-9a-f]{8,}\b/g, '#hex')
    .replace(/\d[\d,.]*/g, '#');
const FAULT = (w) => !C.GOOD.has(w) && w !== 'not a result' && w !== 'export only';
/* The words of the page after each export are page texts too. */
const said = (s) =>
  s.review
    ? []
    : Object.entries(s.said || {})
        .filter(([k, t]) => s.files[k] && /\d/.test(t))
        .map(([k, t]) => ({ at: '#said>.' + k, box: '', row: '', col: -1, shown: true, before: '', t }));

/** One state: the page against its exports, and the exports against each other. A refused recording gives no export and no number of a night. */
export function examine(E, s) {
  if (s.noExport) {
    const rows = C.pageCompare(E.refusedRules, s.texts, { j: { get: () => undefined } }).rows;
    const files = Object.entries(s.files).filter(([, v]) => v != null);
    return {
      rows: rows.map((q) => (q.word === 'not a result' ? q : { ...q, word: 'number of a refused recording' })),
      pairs: files.map(([k]) => ({ word: 'export of a refused recording', a: k, b: '' })),
      only: [],
      hits: [],
      refused: true
    };
  }
  const exp = s.review ? E.reviewExports(s.files) : E.exportsOf(s.files, s.sel);
  const r = C.pageCompare(s.review ? E.reviewRules : E.rules, [...s.texts, ...said(s)], exp);
  const pairs = C.pairCompare(s.review ? E.reviewPairs(exp) : E.pairs(exp), exp);
  for (const q of pairs) r.used.add(q.a).add(q.b);
  for (const u of exp.j.also || []) r.used.add(u);
  return { rows: r.rows, pairs, only: s.review ? [] : C.exportOnly(exp.j.raw, r.used, E.META), hits: r.hits };
}
const place = (q) => mask((q.row || (q.box || '').split(' | ')[0] || q.at.slice(-40)).slice(0, 40)).trim();
/** The name of one fault. It holds no number, so the name stays when a value moves. */
export const nameOf = (q) =>
  (q.a !== undefined
    ? [q.word, 'exports', mask(q.a), mask(q.b)]
    : q.word === 'other record'
      ? [q.word, 'page', q.why]
      : [q.word, 'page', q.word === 'unmatched' ? mask(q.at.slice(-50)) : place(q), q.ref ? mask(q.ref) : q.why || '']
  ).join(' | ');
const seen = (q) =>
  q.a !== undefined
    ? `${q.x === '' ? '(empty)' : q.x} against ${q.y === '' ? '(empty)' : q.y}`
    : `${q.raw}${q.ref ? ' against ' + (q.lost ? 'no field' : q.ex === '' ? '(empty)' : q.ex) : ''} in "${String(q.text).slice(0, 160)}"`;
/** The faults of one examined state. A number with no export is a fault, unless its rule gives the reason. */
export const faultsOf = (x) => [...x.rows, ...x.pairs].filter((q) => FAULT(q.word) && !(q.word === 'page only' && q.why)).map((q) => ({ name: nameOf(q), word: q.word, seen: seen(q) }));

/** The key of a text that is no result. A text with no words says nothing about itself, so its key holds its place too. */
export const textKey = (q) => {
  const t = mask(q.text),
    bare = (t.replace(/#hex/g, '').match(/\p{L}/gu) || []).length < 4;
  return q.why + ' | ' + t + (bare ? ' @ ' + mask(q.at.split('>').slice(-3).join('>')) + ' ' + place({ at: q.at, box: q.box, row: '' }) : '');
};

/** The rules that met no text and give no reason. */
const idleOf = (rules, hits, but = new Set()) =>
  rules.flatMap((r, i) => (hits[i] || r.idle || but.has(r) ? [] : [`${i} ${[r.at, r.box, r.row, r.t, r.skip || r.none].filter(Boolean).join(' ').slice(0, 160)}`]));

/** All states of one app: the faults, the texts that are no result, the counts, and the rules that no state used. */
export function audit(E, states) {
  const faults = new Map(),
    texts = new Map(),
    empty = [],
    hits = E.rules.map(() => 0),
    reviewHits = (E.reviewRules || []).map(() => 0);
  const n = { all: 0, compared: 0, noExport: 0, unmatched: 0, notAResult: 0, pairs: 0 };
  const add = (f, s) => {
    const o = faults.get(f.name) || { ...f, n: 0, states: new Map() };
    o.n++;
    o.states.set(s.label, (o.states.get(s.label) || 0) + 1);
    faults.set(f.name, o);
  };
  for (const s of states) {
    const x = examine(E, s),
      c = C.counts(x.rows);
    for (const k in n) n[k] += k === 'pairs' ? x.pairs.length : c[k];
    if (!s.noExport) x.hits.forEach((h, i) => ((s.review ? reviewHits : hits)[i] += h));
    if (!c.compared && !s.noExport) empty.push(s.label);
    for (const f of faultsOf(x)) add(f, s);
    for (const e of s.errors || []) add({ name: ['page error', mask(e)].join(' | '), word: 'page error', seen: e }, s);
    for (const q of x.rows)
      if (q.word === 'not a result') {
        const k = textKey(q);
        if (!texts.has(k)) texts.set(k, { state: s.label, text: q.text, at: q.at });
      }
  }
  return {
    faults,
    texts,
    empty,
    counts: n,
    /* A rule that both lists hold is judged on the page of a recording only. */
    idle: [...idleOf(E.rules, hits), ...(states.some((s) => s.review) ? idleOf(E.reviewRules, reviewHits, new Set(E.rules)) : [])]
  };
}

/* A listed row holds its fault in the states that it names only, and no more often than it says. */
const held = (d, state) => (d?.states && Object.hasOwn(d.states, state) ? d.states[state] : 0);
/** The result against the list of known differences. `whole` says that each scene ran, so a known difference that is absent is gone. */
export function judge(a, known, whole = true) {
  const list = new Map(known.differences.map((d) => [d.name, d])),
    allowed = new Set(Object.entries(known.texts).flatMap(([why, l]) => l.map((t) => why + ' | ' + t)));
  const bad = [];
  for (const d of known.differences) {
    if (!d.states || !Object.keys(d.states).length) bad.push(['known row that names no state', d.name, '']);
    if (!d.residue && !d.why) bad.push(['known row with no residue key and no reason', d.name, '']);
    if (d.name.startsWith('unmatched')) bad.push(['known row for an unmatched number', d.name, '']);
  }
  for (const f of a.faults.values()) {
    const more = [...f.states].filter(([s, n]) => f.word === 'unmatched' || n > held(list.get(f.name), s));
    if (more.length)
      bad.push([
        f.name,
        more
          .slice(0, 4)
          .map(([s, n]) => `${s} ${n}, listed ${held(list.get(f.name), s)}`)
          .join('; '),
        f.seen
      ]);
  }
  for (const [k, t] of a.texts) if (!allowed.has(k)) bad.push(['text that is no result and is not listed', t.state + ', ' + t.at.slice(-60), k]);
  for (const s of a.empty) bad.push(['scene with no compared number', s, '']);
  if (whole) {
    for (const d of known.differences)
      for (const [s, n] of Object.entries(d.states || {})) {
        const now = a.faults.get(d.name)?.states.get(s) || 0;
        if (now < n) bad.push(['known difference that is gone', d.name, `${s}: ${now} now, ${n} listed`, d.residue || d.why]);
      }
    for (const r of a.idle) bad.push(['rule with no text and no reason', r, '']);
  }
  return { bad, old: whole ? [...allowed].filter((k) => !a.texts.has(k)) : [] };
}

/* ── plants: one wrong value in the real texts or the real files of this run ── */
const LAST = /\d(?=\D*$)/,
  FIRST = /\d/;
const bump = (v, which) => v.replace(which, (d) => String((+d + 3) % 10));
function leaves(v, p = '', out = []) {
  for (const k of Object.keys(v)) {
    const q = p ? p + '.' + k : k;
    if (v[k] && typeof v[k] === 'object') leaves(v[k], q, out);
    else out.push({ at: q, v: v[k], in: v, k });
  }
  return out;
}
const textOf = (s, q) => s.texts.findIndex((t) => t.t === q.text && t.at === q.at && t.box === q.box && t.row === q.row);
function withText(s, i, q, which = LAST) {
  const texts = s.texts.slice(),
    t = texts[i].t;
  texts[i] = { ...texts[i], t: t.slice(0, q.pos) + bump(q.raw, which) + t.slice(q.pos + q.raw.length) };
  return { ...s, texts };
}
/* The names that a changed state adds. A name of the clean run or of the known list does not count. */
function adds(E, s, old, word) {
  try {
    const now = new Map();
    for (const f of faultsOf(examine(E, s))) if (!word || f.word === word) now.set(f.name, (now.get(f.name) || 0) + 1);
    return [...now].some(([k, n]) => n > old(k, s.label));
  } catch {
    return false; // a table that cannot read the changed file shows no fault, so this place is no plant
  }
}
/* Each JSON file of a state, parsed. A CSV file takes no plant of this kind. */
const jsonFiles = (s) =>
  Object.keys(s.files).flatMap((k) => {
    try {
      const v = JSON.parse(s.files[k]);
      return v && typeof v === 'object' ? [k] : [];
    } catch {
      return [];
    }
  });
/* Changes one field that the page reads. The last part of a reference is the name of the field. */
function filePlant(E, states, old, word, fits, change) {
  for (const s of states) {
    const names = new Set(
      examine(E, s)
        .rows.filter((q) => C.GOOD.has(q.word) && q.ref && fits(q))
        .map((q) => q.ref.split(/[.|:#]/).pop())
    );
    let n = 0;
    for (const f of jsonFiles(s))
      for (const { at, k } of leaves(JSON.parse(s.files[f]))) {
        if (!names.has(k)) continue;
        const j = JSON.parse(s.files[f]);
        if (!change(leaves(j).find((l) => l.at === at))) continue;
        if (adds(E, { ...s, files: { ...s.files, [f]: JSON.stringify(j) } }, old, word)) return `${s.label}: ${f}: ${at}`;
        if (++n >= 60) break;
      }
  }
  return null;
}
/** Five plants. Each must add a fault that neither the clean run nor the known list has. The result names the place of each one. */
export function plants(E, states, known) {
  const own = states.filter((s) => !s.review && !s.noExport),
    was = audit(E, states).faults,
    list = new Map(known.differences.map((d) => [d.name, d])),
    old = (name, state) => Math.max(was.get(name)?.states.get(state) || 0, held(list.get(name), state));
  const page = () => {
    for (const s of own)
      for (const q of examine(E, s).rows)
        if (C.GOOD.has(q.word) && q.ref && /\d/.test(q.raw) && textOf(s, q) >= 0 && adds(E, withText(s, textOf(s, q), q), old, 'different')) return `${s.label}: ${q.raw} in ${q.at.slice(-60)}`;
    return null;
  };
  const other = () => {
    for (const s of own) for (const o of own) if (o.label !== s.label && adds(E, { ...s, files: o.files, sel: o.sel }, old, 'different')) return `the page of ${s.label} with the files of ${o.label}`;
    return null;
  };
  const number = (q) => q.ex !== null && /\d/.test(q.raw);
  return {
    page: page(),
    export: filePlant(E, own, old, 'different', number, (l) => typeof l.v === 'number' && Reflect.set(l.in, l.k, l.v + Math.max(1, Math.abs(l.v)))),
    lost: filePlant(E, own, old, 'page only', number, (l) => delete l.in[l.k]),
    zero: filePlant(
      E,
      own,
      old,
      'absence differs',
      (q) => q.ex === null,
      (l) => l.v === null && Reflect.set(l.in, l.k, 0)
    ),
    other: other()
  };
}
/** One changed digit for each rule that compared a number. A change that adds no fault is a blind rule. */
export function sweep(E, states) {
  const done = new Set(),
    blind = [];
  for (const s of states) {
    if (s.noExport) continue;
    const x = examine(E, s),
      was = new Map();
    for (const f of faultsOf(x)) was.set(f.name, (was.get(f.name) || 0) + 1);
    for (const q of x.rows) {
      const id = (s.review ? 'back ' : '') + q.rule;
      if (done.has(id) || !C.GOOD.has(q.word) || !q.ref || !/\d/.test(q.raw)) continue;
      const i = textOf(s, q);
      if (i < 0) continue;
      done.add(id);
      /* The last digit can be finer than the export, so a second try changes the first digit. */
      const sees = (which) => {
        const now = new Map();
        for (const f of faultsOf(examine(E, withText(s, i, q, which)))) now.set(f.name, (now.get(f.name) || 0) + 1);
        return [...now].some(([k, n]) => n > (was.get(k) || 0));
      };
      if (!sees(LAST) && !sees(FIRST)) blind.push(`${id}: ${s.label}: ${q.raw} in "${q.text.slice(0, 80)}" (${q.ref})`);
    }
  }
  return { changed: done.size, blind };
}
