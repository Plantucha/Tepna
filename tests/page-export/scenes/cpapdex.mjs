// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The states of CPAPDex and its print page. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files } from '../page.mjs';
const CLICKS = { json: '#btnJSON', csv: '#btnCSV' };
const BOX = '.chart-wrap,.metric,.stat,.card,.tile,.chip';
const busy = async (p) => {
  for (let i = 0; ; i++) {
    if (
      await p.evaluate(() => {
        const r = document.getElementById('results');
        return !!(r && r.checkVisibility() && r.textContent.trim());
      })
    )
      break;
    if (i > 240) throw Error('no result after 120 s');
    await p.waitForTimeout(500);
  }
  await p.waitForTimeout(2500);
};
const load = async (p, f, sel = '#fileInput') => {
  await p.setInputFiles(sel, [].concat(f));
  await busy(p);
};
const fresh = async (p) => {
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(800);
};
const dir = (d, ...s) =>
  s.flatMap((x) =>
    fs
      .readdirSync(path.join(d, x))
      .sort()
      .map((f) => path.join(d, x, f))
  );
/* The depth Research, each page of the menu one time, and each open detail show the most numbers. */
const wide = async (p) => {
  await p.evaluate(() => MetricRegistry.setTier('research'));
  await p.waitForTimeout(800);
  for (const id of await p.evaluate(() => [...new Set([...document.querySelectorAll('nav [data-page]')].map((e) => e.dataset.page))])) {
    await p.evaluate((x) => [...document.querySelectorAll('nav [data-page]')].find((e) => e.dataset.page === x).click(), id);
    await p.waitForTimeout(300);
  }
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
const take = async (p, label) => {
  await wide(p);
  const t = await texts(p, BOX),
    said = {},
    g = await files(p, CLICKS, 6000, said);
  return { label, said, sel: 0, texts: t, files: flat(g), names: names(g) };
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
const each = async (p, d, list) => {
  const out = [];
  for (const [i, [label, ...s]] of list.entries()) {
    if (i) await fresh(p);
    await load(p, dir(d, ...s));
    out.push(await take(p, label));
  }
  return out;
};
export const scenes = {
  one: async (p, d) => {
    await load(p, dir(d, 'one'));
    return [await take(p, 'one-night'), await printed(p, 'one-night-print')];
  },
  many: async (p, d) => {
    await load(p, dir(d, 'eight'));
    const a = await take(p, 'many');
    await fresh(p);
    await load(p, dir(d, 'eight').slice(0, 10));
    return [a, await take(p, 'two-nights')];
  },
  absent: (p, d) =>
    each(p, d, [
      ['absent-oximeter', 'no-oximeter'],
      ['absent-all-but-flow', 'flow-only'],
      ['absent-mask-off', 'mask-off'],
      ['absent-cut', 'cut']
    ]),
  counts: (p, d) =>
    each(p, d, [
      ['counts', 'counts'],
      ['copies', 'copies'],
      ['two-sessions', 'two-sessions'],
      ['with-export', 'one', 'with-export']
    ]),
  compare: async (p, d) => {
    await load(p, dir(d, 'compare-sd'));
    await load(p, dir(d, 'compare-live'), '#compareInput');
    return [await take(p, 'compare')];
  },
  /* The one setting of the page that touches an export: the scrub box. */
  setting: async (p, d) => {
    await load(p, dir(d, 'one'));
    await p.evaluate(() => {
      const c = [...document.querySelectorAll('input[type=checkbox]')].find((e) => /scrub/.test(e.parentElement.textContent));
      if (!c) throw Error('no scrub box');
      c.click();
    });
    return [await take(p, 'setting-scrub')];
  },
  back: async (p, d, o) => {
    const out = [],
      from = { 'back-alone': 'one/one-night', 'back-many': 'many/many' };
    for (const k in from) {
      const as = path.join(o, k + '-input.json');
      fs.copyFileSync(path.join(o, from[k], 'json.txt'), as);
      await fresh(p);
      await load(p, as);
      const s = await take(p, k);
      s.review = true;
      s.files.again = s.files.json;
      s.files.json = fs.readFileSync(as, 'utf8');
      out.push(s);
    }
    await fresh(p);
    await load(p, dir(d, 'cut'));
    await load(p, path.join(o, 'back-alone-input.json'));
    const s = await take(p, 'back-after-a-file');
    s.review = true;
    s.files.again = s.files.json;
    s.files.json = out[0].files.json;
    out.push(s);
    return out;
  }
};
