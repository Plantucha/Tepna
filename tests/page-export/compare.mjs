// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The shared compare part: page numbers against the exports of the same page. No browser, no file, no clock.
export const DASH = /^([—–]|no estimate)$/;
/* A build id is no number. Each build gives a new id, so it gets one answer for each shape: "0c12…" and "c012…". */
const ID = '(?:(?=\\d*[a-f])[0-9a-f]{8,}|\\d{12})\\b';
const NUM = new RegExp(`(?<![\\w.])(?!${ID})[-−+]?\\d[\\d,]*(?:\\.\\d+)?`, 'g');
export const nums = (t) => [...String(t).matchAll(NUM)].map((m) => ({ i: m.index, end: m.index + m[0].length, raw: m[0] }));
/** One printed number: value and digits after the point. A dash is null. "1 h 49 min" and "109m" are minutes. */
export function read(raw) {
  const s = String(raw).trim();
  if (DASH.test(s) || s === '') return { v: null, d: 0 };
  const hm = s.match(/^(?:(\d+) ?h ?)?(\d+) ?m(?:in)?$/);
  if (hm) return { v: +(hm[1] || 0) * 60 + +hm[2], d: 0 };
  const c = s.replace(/−/g, '-').replace(/[+,]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(c)) return null;
  return { v: +c, d: (c.split('.')[1] || '').length };
}
const absent = (x) => x === null || x === '' || (typeof x === 'number' && !Number.isFinite(x));
/** The word for one page number and one exported value. `f` is the factor from the export unit to the page unit.
    `digits` is the count of digits that the export keeps after the point. JSON drops a zero at the end, so the table gives the count. */
export function judge(raw, ex, f = 1, digits = null) {
  const p = read(raw);
  if (ex === undefined) return p && p.v === null ? 'no field, dash' : 'page only';
  if (!p) return String(raw).trim() === String(ex).trim() ? 'same' : 'different';
  if (typeof ex === 'string' && ex !== '') {
    const e = read(ex.trim());
    if (!e) return 'different';
    ex = e.v;
  }
  if (absent(ex) && p.v === null) return 'same';
  if (absent(ex) || p.v === null) return 'absence differs';
  if (typeof ex !== 'number') return 'different';
  const e = ex * f;
  if (Math.abs(p.v - e) < 1e-9 * Math.max(1, Math.abs(e))) return f === 1 ? 'same' : 'unit';
  /* The export is a rounded number too. Where the table gives its count of digits, half of its last digit counts beside half of the page digit.
     A field with no count of digits gets no such room. */
  const slack = digits == null ? 0 : 0.5 * 10 ** -digits * Math.abs(f);
  return Math.abs(p.v - e) <= 0.5 * 10 ** -p.d + slack + 1e-9 ? (f === 1 ? 'rounded' : 'unit') : 'different';
}
export const GOOD = new Set(['same', 'rounded', 'unit', 'no field, dash']);
export function csvRows(text) {
  const rows = [[]];
  let c = '',
    q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const h = s[i];
    if (q) {
      if (h === '"' && s[i + 1] === '"') {
        c += '"';
        i++;
      } else if (h === '"') q = false;
      else c += h;
    } else if (h === '"') q = true;
    else if (h === ',') {
      rows.at(-1).push(c);
      c = '';
    } else if (h === '\n') {
      rows.at(-1).push(c.replace(/\r$/, ''));
      c = '';
      rows.push([]);
    } else c += h;
  }
  if (c) rows.at(-1).push(c);
  return rows.filter((r) => r.length && r.some((x) => x !== ''));
}
/* A field below a null is absent with its parent, so it is null. A field that the export does not name is undefined. */
export const dig = (o, path) => path.split('.').reduce((v, k) => (v === null ? null : v === undefined ? undefined : v[k]), o);
/** A reference `x:name` is one field of the export x. `get` of that export gives its value, or undefined when it holds no such field. */
export const look = (exp, ref) => {
  const i = ref.indexOf(':'),
    k = ref.slice(0, i);
  if (!exp[k]) throw Error('no export "' + k + '" for ' + ref);
  return exp[k].get(ref.slice(i + 1));
};

/** rules: {at, box, row, col, t, to, mul, none, skip}. Each capture group of `t` is one page number, and `to[n]` lists its export fields, `x:field*factor~digits`.
    A digit that no rule takes is an unmatched number. `skip` names why a number is no result, and `none` that no export has it. */
export function pageCompare(rules, texts, exp) {
  const out = [],
    used = new Set(),
    hits = rules.map(() => 0);
  let k = 0;
  /* A skip with no text pattern reads last, so it can never hide a number that another rule compares. */
  const late = (r) => (r.other ? 2 : r.skip && !r.t ? 1 : 0),
    order = rules.map((r, n) => [r, n]).sort((a, b) => late(a[0]) - late(b[0]));
  for (const x of texts) {
    const taken = [];
    let whole = null,
      rest = null;
    order.forEach(([r, n]) => {
      if (
        whole ||
        (r.at && !r.at.test(x.at)) ||
        (r.shown != null && r.shown !== x.shown) ||
        (r.not && r.not.test(x.at)) ||
        (r.box && !r.box.test(x.box)) ||
        (r.row && !r.row.test(x.row)) ||
        (r.before && !String(x.before).endsWith(r.before)) ||
        (r.when && !r.when(x, texts)) ||
        (r.col != null && r.col !== x.col)
      )
        return;
      if (r.skip && !r.t) {
        if (taken.some((t) => t[2] === 'num')) {
          rest ??= r.skip;
          hits[n]++;
          return;
        }
        hits[n]++;
        whole = r.skip;
        return;
      }
      const re = new RegExp(r.t || /^(.+)$/, 'dg' + (r.t ? r.t.flags.replace(/[dg]/g, '') : ''));
      let m;
      while ((m = re.exec(x.t))) {
        if (!m[0]) {
          re.lastIndex++;
          continue;
        }
        hits[n]++;
        if (r.skip) {
          taken.push([...m.indices[0], 'skip', r.skip]);
          continue;
        }
        for (let g = r.g0 || 1; g < m.length; g++) {
          if (m[g] == null) continue;
          const [a, b] = m.indices[g];
          if (taken.some((t) => a < t[1] && b > t[0])) continue;
          taken.push([a, b, 'num']);
          const refs = r.none || r.other ? [] : typeof r.to === 'function' ? r.to(x, m, texts, g) : [].concat(r.to[g - 1]);
          const f = [].concat(r.mul ?? 1);
          const base = { k: ++k, at: x.at, box: x.box, row: x.row, text: x.t, pos: a, raw: m[g], rule: r.id || n, shown: x.shown };
          if (refs.some((R) => /#no name for /.test(R))) {
            out.push({ ...base, ref: null, ex: null, word: 'unmatched' });
            continue;
          } // the rule knows the place, but no row of the table knows the name
          if (!refs.length) out.push({ ...base, ref: null, ex: null, word: r.other ? 'other record' : 'page only', why: r.none || r.other });
          for (const R of refs) {
            const [, ref, k1, dg] = R.match(/^(.*?)(?:\*([\d.]+))?(?:~(\d))?$/),
              k2 = +(k1 || 1);
            used.add(ref);
            const ex = look(exp, ref);
            let word = judge(m[g], ex, (f[g - 1] ?? f[0]) * k2, dg == null ? null : +dg);
            if (!GOOD.has(word) && r.name === ref) word = 'name differs';
            out.push({ ...base, ref, ex: ex === undefined ? null : ex, lost: ex === undefined, word });
          }
        }
      }
    });
    if (whole) {
      for (const v of DASH.test(x.t) ? [{ raw: x.t }] : nums(x.t)) out.push({ at: x.at, box: x.box, row: x.row, text: x.t, raw: v.raw, word: 'not a result', why: whole, shown: x.shown });
      continue;
    }
    for (const v of DASH.test(x.t) ? [{ i: 0, end: 1, raw: x.t }] : nums(x.t)) {
      const t = taken.find((t) => v.i < t[1] && v.end > t[0]);
      if (!t) out.push({ at: x.at, box: x.box, row: x.row, text: x.t, raw: v.raw, word: rest ? 'not a result' : 'unmatched', why: rest, shown: x.shown });
      else if (t[2] === 'skip') out.push({ at: x.at, box: x.box, row: x.row, text: x.t, raw: v.raw, word: 'not a result', why: t[3], shown: x.shown });
    }
  }
  return { rows: out, used, hits };
}
/** pairs: [refA, refB, factor, 'name', digits]. Export A against export B: A has the printed form, B can have more digits. */
export function pairCompare(pairs, exp) {
  return pairs.map(([a, b, f = 1, clash, digits]) => {
    const x = look(exp, a),
      y = look(exp, b);
    let word = x === undefined || y === undefined ? 'export only' : judge(x === null ? '' : x, y, f, digits);
    if (word === 'different' && typeof clash === 'string') word = clash;
    else if (!GOOD.has(word) && clash === true) word = 'name differs';
    return { a, b, x: x ?? null, y: y ?? null, lost: x === undefined ? a : y === undefined ? b : null, word };
  });
}
/** The three counts of one page: all numbers, compared numbers and unmatched numbers. Beside them stand the numbers with no export and the numbers that are no result. */
const NOT_COMPARED = new Set(['unmatched', 'not a result', 'page only', 'other record', 'no field, dash']);
export function counts(rows) {
  const by = {};
  for (const r of rows) by[r.word] = (by[r.word] || 0) + 1;
  const keys = (f) => new Set(rows.filter(f).map((r) => r.k));
  const compared = keys((r) => !NOT_COMPARED.has(r.word));
  const none = [...keys((r) => NOT_COMPARED.has(r.word) && r.word !== 'unmatched' && r.word !== 'not a result')].filter((k) => !compared.has(k)).length;
  const u = by.unmatched || 0,
    n = by['not a result'] || 0;
  return { all: compared.size + none + u + n, compared: compared.size, noExport: none, unmatched: u, notAResult: n, words: by };
}
/** The last rule for a page with a loaded export: a visible number outside the card of the export belongs to another recording. */
export const otherRecord = (card) => ({ not: card, shown: true, t: /^(.*[\d—–].*)$/, other: 'a number of an earlier recording beside the loaded export' });
/** The exported numbers that no rule and no pair reads. `isMeta` names the paths that hold no result (schema, units, method). A list counts as one path. */
export function exportOnly(raw, used, isMeta) {
  const out = new Map();
  const walk = (v, p) => {
    if (Array.isArray(v)) {
      v.forEach((x) => walk(x, p + '.*'));
      return;
    }
    if (v && typeof v === 'object') {
      for (const k in v) walk(v[k], p ? p + '.' + k : k);
      return;
    }
    if ((typeof v === 'number' || v === null) && !isMeta.test(p) && !used.has('j:' + p)) {
      const o = out.get(p) || { path: p, n: 0, first: v };
      o.n++;
      out.set(p, o);
    }
  };
  walk(raw, '');
  return [...out.values()].map((o) => ({ ...o, word: 'export only' }));
}
