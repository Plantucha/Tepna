// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The states of GlucoDex and its print page. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files } from '../page.mjs';
const CLICKS = { json: '#btnJSON', csv: '#btnSumCSV', clean: '#btnCSV' };
const BOX = '.grv-kpi,.grv-tlrow,.tir-leg,.tir-seg,.sq-stat,.sq-sc-row,.meal-row,.legend-row,.stat,.card,.chip';
const MEALS = [
  [450, 'Breakfast', 'medium'],
  [750, 'Lunch', 'heavy'],
  [1110, 'Dinner', 'medium']
].map(([minOfDay, label, category]) => ({ minOfDay, label, category }));
const until = async (p, what, f) => {
  for (let i = 0; !(await p.evaluate(f)); i++) {
    if (i > 240) throw Error('not seen after 120 s: ' + what);
    await p.waitForTimeout(500);
  }
};
const quiet = async (p) => {
  for (let last = '', same = 0, i = 0; same < 3; i++) {
    if (i > 240) throw Error('the page does not come to rest');
    const x = await p.evaluate(() => document.body.textContent);
    same = x === last ? same + 1 : 0;
    last = x;
    await p.waitForTimeout(300);
  }
};
const fresh = async (p) => {
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(800);
};
const load = async (p, d, L) => {
  const at = (f) => path.join(d, f);
  if (L.profile || L.meals) {
    await p.evaluate(
      ([prof, calib, meals]) => {
        if (meals) localStorage.setItem('glucodex_meals', JSON.stringify(meals));
        if (prof) for (const k in prof) window.DexProfile.setManual(k, prof[k]);
        if (calib) localStorage.setItem('glucodex_calib', 'true');
      },
      [L.profile || null, !!L.calib, L.meals ? MEALS : null]
    );
    await p.reload();
    await p.waitForTimeout(800);
  }
  await p.setInputFiles('#gluInput', at(L.cgm));
  await until(p, 'the rows of ' + L.cgm, () => document.getElementById('tblBody').children.length > 0);
  await quiet(p);
  if (L.food) {
    await p.setInputFiles('#nutInput', at(L.food));
    await until(p, 'the food log', () => document.getElementById('nutStatus').classList.contains('ok'));
    await quiet(p);
  }
  if (L.ecg) {
    await p.setInputFiles('#ecgJsonInput', at(L.ecg));
    await until(p, 'the ECGDex file', () => document.getElementById('ecgJsonStatus').classList.contains('ok'));
    await quiet(p);
  }
  if (L.switches)
    for (const id of ['togLevel', 'togDrift']) {
      await p.evaluate((x) => document.getElementById(x).click(), id);
      await quiet(p);
      if (!(await p.evaluate((x) => document.getElementById(x).checked, id))) throw Error('the switch is not on: ' + id);
    }
  if (L.mmol) {
    await p.evaluate(() => {
      const e = document.querySelector('.unit-btn[data-u=mmol]');
      if (!e) throw Error('no unit button');
      e.click();
    });
    await quiet(p);
  }
};
/* The deepest view, each page of the menu one time, and each open detail show the most numbers. */
const wide = async (p) => {
  await p.evaluate(() => {
    if (window.MetricRegistry?.setTier) MetricRegistry.setTier('research');
  });
  await p.waitForTimeout(500);
  for (const id of await p.evaluate(() => [...new Set([...document.querySelectorAll('nav [data-page]')].map((e) => e.dataset.page))])) {
    await p.evaluate((x) => [...document.querySelectorAll('nav [data-page]')].find((e) => e.dataset.page === x).click(), id);
    await p.waitForTimeout(400);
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
const flat = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v[0]?.text])),
  names = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.map((x) => x.name)]));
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
  const said = {},
    g = await files(p, CLICKS, 6000, said);
  return { label, said, sel: 0, texts: t, files: flat(g), names: names(g) };
};
const each = async (p, d, list) => {
  const out = [];
  for (const [label, L] of list) {
    await fresh(p);
    await load(p, d, L);
    out.push(await take(p, label));
  }
  return out;
};
const ONE = { cgm: 'cgm-14d.csv' },
  ALL = { cgm: 'cgm-14d.csv', food: 'food-servings.csv', ecg: 'ecgdex-night.json', meals: true, profile: { diabetes: 't1', dxTherapy: 'pump', glucoseTargetLo: 80, glucoseTargetHi: 160 } };
export const scenes = {
  one: async (p, d) => {
    await load(p, d, ONE);
    return [await take(p, 'one'), await printed(p, 'one-print')];
  },
  all: async (p, d) => {
    await load(p, d, ALL);
    return [await take(p, 'all'), await printed(p, 'all-print')];
  },
  many: (p, d) =>
    each(p, d, [
      ['sixty-days', { cgm: 'cgm-60d.csv' }],
      ['one-day', { cgm: 'cgm-1d.csv' }],
      ['food-days', { cgm: 'cgm-14d.csv', food: 'food-days.csv', ecg: 'ecgdex-1min.json' }]
    ]),
  absent: (p, d) =>
    each(p, d, [
      ['gaps', { cgm: 'cgm-gaps.csv' }],
      ['three-hours', { cgm: 'cgm-3h.csv' }]
    ]),
  setting: (p, d) =>
    each(p, d, [
      ['mmol-file', { cgm: 'cgm-mmol.csv' }],
      ['mmol-shown', { ...ALL, mmol: true }],
      ['lab-shift', { ...ALL, profile: { ...ALL.profile, a1c: 6.4 }, calib: true }],
      ['switches', { ...ONE, switches: true }]
    ]),
  back: async (p, d, o) => {
    const out = [],
      from = { 'back-one': 'one/one', 'back-all': 'all/all' };
    for (const k in from) {
      const as = path.join(o, k + '-input.json');
      fs.copyFileSync(path.join(o, from[k], 'json.txt'), as);
      await fresh(p);
      await p.setInputFiles('#gluInput', as);
      await p.waitForTimeout(1500);
      await quiet(p);
      const s = await take(p, k);
      s.review = true;
      s.files.again = s.files.json;
      s.files.json = fs.readFileSync(as, 'utf8');
      out.push(s);
    }
    return out;
  }
};
