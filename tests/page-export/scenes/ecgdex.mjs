// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The five states of ECGDex and its print page. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files, idle } from '../page.mjs';
const CLICKS = { json: '#btnJSON', csv: '#btnCSV', rr: '#btnRR', hrv: '#btnHRV', edf: '#btnEDF', hypJ: '[data-act="hypnoExport"][data-fmt="json"]', hypC: '[data-act="hypnoExport"][data-fmt="csv"]' };
const flat = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v[0]?.text]));
const names = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.map((x) => x.name)]));
const take = async (p, label, sel = 0) => {
  const t = await texts(p),
    said = {},
    g = await files(p, CLICKS, 6000, said);
  return { label, said, sel, texts: t, files: flat(g), names: names(g) };
};
const gen = async (p, v) => {
  await p.evaluate((v) => {
    document.getElementById('genScenario').value = v;
    document.getElementById('genBtn').click();
  }, v);
  await idle(p);
};
const load = async (p, f) => {
  await p.setInputFiles('#ecgInput', [].concat(f));
  await idle(p);
};
const printed = async (p, label) => {
  await p.emulateMedia({ media: 'print' });
  await p.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await p.waitForTimeout(800);
  const t = await texts(p);
  await p.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await p.emulateMedia({ media: 'screen' });
  const said = {},
    g = await files(p, CLICKS, 6000, said);
  return { label, said, sel: 0, texts: t.filter((x) => x.shown), files: flat(g), names: names(g) };
};
export const scenes = {
  one: async (p) => {
    await gen(p, 'overnight');
    return [await take(p, 'one-night'), await printed(p, 'one-night-print')];
  },
  many: async (p) => {
    await p.evaluate(() => {
      const d = document.getElementById('genPatientDays');
      d.value = '3';
      d.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('genPatientBtn').click();
    });
    await idle(p);
    const keys = await p.evaluate(() => [...document.querySelectorAll('.rec-item[data-key]')].map((b) => b.getAttribute('data-key')));
    if (keys.length < 2) throw Error('the page shows ' + keys.length + ' recordings');
    const out = [];
    for (const [i, k] of keys.entries()) {
      await p.evaluate((k) => [...document.querySelectorAll('.rec-item[data-key]')].find((b) => b.getAttribute('data-key') === k).click(), k);
      await idle(p);
      out.push(await take(p, 'many-' + (i + 1), i));
    }
    return out;
  },
  absent: async (p, d) => {
    await load(p, path.join(d, 'synthetic_ecgdex_h10_gapped.txt'));
    const a = await take(p, 'absent-gap');
    await p.evaluate(() => document.getElementById('btnClear').click());
    await p.waitForTimeout(800);
    await load(p, path.join(d, 'synthetic_ecgdex_flat_edr.txt'));
    return [a, await take(p, 'absent-short')];
  },
  setting: async (p) => {
    await gen(p, 'overnight');
    await p.evaluate((v) => {
      document.getElementById('dexProfilePanel')?.closest('details')?.setAttribute('open', '');
      const f = (id, x) => {
        const e = document.querySelector(id);
        if (!e) throw Error('no field ' + id);
        e.value = x;
        e.dispatchEvent(new Event('input', { bubbles: true }));
        e.dispatchEvent(new Event('change', { bubbles: true }));
      };
      for (const [id, x] of v) f(id, x);
    }, SETTING);
    await p.waitForTimeout(1500);
    await idle(p);
    return [await take(p, 'setting-profile')];
  },
  back: async (p, d, o) => {
    const j = path.join(o, 'one', 'one-night', 'json.txt');
    const as = path.join(o, 'back-input.json');
    fs.copyFileSync(j, as);
    await load(p, as);
    const a = await take(p, 'back-alone');
    a.files.json = fs.readFileSync(as, 'utf8');
    a.review = true;
    await p.reload();
    await p.waitForTimeout(800);
    await load(p, path.join(d, 'synthetic_ecgdex_h10.txt'));
    await load(p, as);
    const b = await take(p, 'back-after-a-file');
    b.files.json = a.files.json;
    b.review = true;
    return [a, b];
  }
};
export const SETTING = [
  ['[data-k="age"]', '63'],
  ['[data-k="sex"]', 'F'],
  ['[data-k="weight"]', '61'],
  ['[data-k="height"]', '165'],
  ['[data-k="elevation"]', '2100']
];
