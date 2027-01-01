// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The states of PulseDex and its print page. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files } from '../page.mjs';
const CLICKS = { json: '#btnGanglior', sum: '#btnJSON', csv: '#btnSumCSV', line: '#btnCSV' };
const BOX = '.kpi,.readiness-hero,.hero,.readiness-subscore,.graph-card,.gauge-card,.metric,.alert,.erv-kpi,.erv-card,.cn-head-item-px,.legend-item,.prof-zone-row,.rec-item,.acc-stat';
const done = async (p) => {
  for (let i = 0; ; i++) {
    if (
      await p.evaluate(() => {
        const r = document.getElementById('kpiGrid');
        return !!(r && r.checkVisibility() && r.textContent.trim());
      })
    )
      break;
    if (i > 240) throw Error('no result after 120 s');
    await p.waitForTimeout(500);
  }
  for (let last = -1, same = 0, i = 0; same < 4; i++) {
    const n = await p.evaluate(() => document.body.textContent.length);
    same = n === last ? same + 1 : 0;
    last = n;
    if (i > 120) throw Error('the page does not settle');
    await p.waitForTimeout(1500);
  }
};
const fresh = async (p) => {
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(800);
};
const dir = (d, s) =>
  fs
    .readdirSync(path.join(d, s))
    .sort()
    .map((f) => path.join(d, s, f));
const PROFILE = { age: '44', sex: 'F', weight: '68', height: '171', vo2: '38', hrRest: '56' };
const profile = async (p) => {
  const bad = await p.evaluate(
    (v) =>
      Object.keys(v).filter((k) => {
        const at = () => document.querySelector(`#dexProfilePanel [data-k="${k}"]`),
          e = at();
        if (!e) return true;
        e.value = v[k];
        e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        return !at() || at().value !== v[k];
      }),
    PROFILE
  );
  if (bad.length) throw Error('no profile field: ' + bad.join(', '));
  await p.waitForTimeout(1500);
};
const wide = async (p) => {
  await p.evaluate(() => MetricRegistry.setTier('research'));
  await p.waitForTimeout(800);
  for (
    let i = 0;
    i < 9 &&
    (await p.evaluate(() => {
      const f = [...document.querySelectorAll('details:not([open])')];
      f.forEach((d) => {
        d.open = true;
      });
      return f.length;
    }));
    i++
  )
    await p.waitForTimeout(300);
};
const flat = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v[0]?.text]));
const names = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.map((x) => x.name)]));
const take = async (p, label, sel = 0) => {
  await wide(p);
  const t = await texts(p, BOX),
    said = {},
    g = await files(p, CLICKS, 6000, said);
  return { label, said, sel, texts: t, files: flat(g), names: names(g) };
};
const printed = async (p, label) => {
  await wide(p);
  await p.emulateMedia({ media: 'print' });
  await p.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await p.waitForTimeout(800);
  const t = await texts(p, BOX);
  await p.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await p.emulateMedia({ media: 'screen' });
  const g = await files(p, CLICKS);
  return { label, sel: 0, texts: t.filter((x) => x.shown), files: flat(g), names: names(g) };
};
const load = async (p, d, s) => {
  await p.setInputFiles('#rawInput', dir(d, s));
  await done(p);
};
const extra = async (p, id, list) => {
  await p.setInputFiles(id, list);
  await done(p);
};
const each = async (p, d, list) => {
  const out = [];
  for (const [i, [label, s, how]] of list.entries()) {
    if (i) await fresh(p);
    await load(p, d, s);
    if (how) await how(p);
    out.push(await take(p, label));
  }
  return out;
};
export const scenes = {
  one: async (p, d) => {
    await load(p, d, 'one');
    return [await take(p, 'one-night'), await printed(p, 'one-night-print')];
  },
  many: (p, d) =>
    each(p, d, [
      ['nights', 'days'],
      ['few-nights', 'few-days']
    ]),
  spot: (p, d) =>
    each(p, d, [
      ['spot', 'spot'],
      ['no-stamp', 'no-stamp']
    ]),
  absent: (p, d) =>
    each(p, d, [
      ['gap', 'gap'],
      ['ectopic', 'ectopic'],
      ['flat', 'flat'],
      ['flat-window', 'flat-window']
    ]),
  refused: (p, d) =>
    each(p, d, [
      ['seam', 'seam'],
      ['runs', 'runs'],
      ['removed', 'removed']
    ]),
  setting: async (p, d) => {
    const a = await each(p, d, [['profile', 'one', profile]]);
    return a;
  },
  beside: async (p, d) => {
    const a = await each(p, d, [['compare', 'one', (q) => extra(q, '#cmpInput', dir(d, 'compare'))]]);
    await fresh(p);
    await load(p, d, 'one');
    await extra(p, '#wtInput', dir(d, 'welltory'));
    return [...a, await take(p, 'welltory')];
  },
  back: async (p, d, o) => {
    const out = [],
      from = { 'back-one': 'one/one-night', 'back-seam': 'refused/seam' };
    for (const k in from) {
      const as = path.join(o, k + '-input.json');
      fs.copyFileSync(path.join(o, from[k], 'json.txt'), as);
      await fresh(p);
      await p.setInputFiles('#rawInput', as);
      await p.waitForTimeout(3000);
      const s = await take(p, k);
      s.review = true;
      s.files.again = s.files.json;
      s.files.json = fs.readFileSync(as, 'utf8');
      out.push(s);
    }
    return out;
  }
};
