// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The five states of OxyDex and its print page. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files, idle as wait } from '../page.mjs';
const CLICKS = { json: '[data-act="exportJSON"]', csv: '[data-act="exportCSV"]' };
const BOX = '.nr-chip,.nr-kpi,.ss-row,.ss-kpi,.proj-card,.opc-row,.opc-kpi,.dxp-card,.sq-note-row,.sq-scope,.fpill,.prof-zone-row,.readiness-zone-chip,.chart-wrap,.auto-pill,.metric,.stat';
const idle = (p) =>
  wait(p, () => {
    const e = document.getElementById('progressWrap');
    return !!e && e.checkVisibility() && e.getBoundingClientRect().height > 0;
  });
/* Research mode and each open detail show the most numbers. */
const wide = async (p) => {
  await p.evaluate(() => {
    document.querySelector('[data-act="setMode"][data-mode="research"]').click();
    for (const d of document.querySelectorAll('details')) d.open = true;
  });
  await p.waitForTimeout(1500);
  /* The stages of each night come after the other figures. `data-late` marks a night that still waits. */
  for (let i = 0; await p.evaluate(() => !!document.querySelector('[id^="oxStageNet"][data-late]')); i++) {
    if (i > 400) throw Error('the sleep stages did not end');
    await p.waitForTimeout(1000);
  }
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
const load = async (p, f) => {
  await p.setInputFiles('#fileInput', [].concat(f));
  await idle(p);
};
const fresh = async (p) => {
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(800);
};
const S = 'synthetic_oxydex_o2ring';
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
export const SETTING = [
  ['age', '63'],
  ['sex', 'F'],
  ['weight', '61'],
  ['height', '165'],
  ['elevation', '2100']
];
export const scenes = {
  one: async (p, d) => {
    await load(p, path.join(d, S + '_longnight.csv'));
    return [await take(p, 'one-night'), await printed(p, 'one-night-print')];
  },
  many: async (p) => {
    await p.evaluate(() => {
      document.getElementById('genDays').value = '3';
      document.getElementById('genBtn').click();
    });
    await idle(p);
    return [await take(p, 'many')];
  },
  absent: async (p, d) => {
    await load(p, path.join(d, S + '_gap.csv'));
    const a = await take(p, 'absent-gap');
    await fresh(p);
    await load(p, path.join(d, S + '_lossy.csv'));
    return [a, await take(p, 'absent-lossy')];
  },
  setting: async (p, d) => {
    await load(p, path.join(d, S + '_longnight.csv'));
    await p.evaluate((v) => {
      for (const [k, x] of v) {
        const e = document.querySelector(`#profileHeader ~ * [data-k="${k}"], [data-k="${k}"]`);
        if (!e) throw Error('no field ' + k);
        e.value = x;
        e.dispatchEvent(new Event('input', { bubbles: true }));
        e.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, SETTING);
    await p.waitForTimeout(1500);
    await idle(p);
    return [await take(p, 'setting-profile')];
  },
  back: async (p, d, o) => {
    const as = path.join(o, 'back-input.json');
    fs.copyFileSync(path.join(o, 'one', 'one-night', 'json.txt'), as);
    await load(p, as);
    const a = await take(p, 'back-alone');
    a.review = true;
    a.files.again = a.files.json;
    a.files.json = fs.readFileSync(as, 'utf8');
    await fresh(p);
    await load(p, path.join(d, S + '.csv'));
    await load(p, as);
    const b = await take(p, 'back-after-a-file');
    b.review = true;
    b.files.again = b.files.json;
    b.files.json = a.files.json;
    const am = path.join(o, 'back-many-input.json');
    fs.copyFileSync(path.join(o, 'many', 'many', 'json.txt'), am);
    await fresh(p);
    await load(p, am);
    const c = await take(p, 'back-many');
    c.review = true;
    c.files.again = c.files.json;
    c.files.json = fs.readFileSync(am, 'utf8');
    return [a, b, c];
  }
};
