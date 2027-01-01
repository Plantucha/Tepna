// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The states of MotionDex. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files, idle } from '../page.mjs';
const CLICKS = { json: '#mxExport' };
const BOX = '.kpi,.mx-li,.mx-row,.mx-legend>*,.mx-share,.mx-t,.mx-w,.mx-lg,.mx-empty,.mx-none,.alert,.card-h,.tl-chip,.tl-bar,.st-note,.pill,.status-pill,.mini-h';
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
const settle = async (p) => {
  await idle(p, () => /^Reading/.test(document.getElementById('mxStatus')?.textContent || ''));
  for (let last = -1, same = 0, i = 0; same < 4; i++) {
    const n = await p.evaluate(() => document.body.textContent.length);
    same = n === last ? same + 1 : 0;
    last = n;
    if (i > 120) throw Error('the page does not settle');
    await p.waitForTimeout(1500);
  }
};
const has = async (p) => {
  const s = await p.evaluate(() => [document.getElementById('mxStatus')?.textContent, document.getElementById('mxExport')?.disabled]);
  if (s[1]) throw Error('no result on the page: ' + s[0]);
};
/* Every page of the app is open at one time, so that each chart draws; then each part that is closed is opened. */
const wide = async (p) => {
  await p.evaluate(() => {
    window.MetricRegistry?.setTier?.('research');
    document.body.dataset.dx = 'all';
    window.dispatchEvent(new Event('resize'));
  });
  await p.waitForTimeout(1200);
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
  await p.waitForTimeout(700);
};
const flat = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v[0]?.text])),
  names = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.map((x) => x.name)]));
const take = async (p, label, sel = 0) => {
  await wide(p);
  const t = await texts(p, BOX),
    said = {},
    g = await files(p, CLICKS, 8000, said);
  said.json = [said.json, await p.evaluate(() => document.getElementById('mxStatus')?.textContent)].filter(Boolean).join(' / ');
  return { label, said, sel, texts: t, files: flat(g), names: names(g) };
};
const printed = async (p, label) => {
  await wide(p);
  await p.emulateMedia({ media: 'print' });
  await p.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await p.waitForTimeout(1000);
  const t = await texts(p, BOX);
  await p.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await p.emulateMedia({ media: 'screen' });
  const g = await files(p, CLICKS, 8000);
  return { label, said: {}, sel: 0, texts: t, files: flat(g), names: names(g) };
};
const load = async (p, d, s) => {
  await p.setInputFiles('#mxInput', dir(d, s));
  await settle(p);
  await has(p);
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
const light = async (p) => {
  const to = await p.evaluate(() => {
    const b = [...document.querySelectorAll('[data-theme-toggle],#themeToggle,.theme-toggle,#dexThemeBtn')][0],
      was = document.documentElement.getAttribute('data-theme');
    if (b) b.click();
    else document.documentElement.setAttribute('data-theme', was === 'light' ? 'dark' : 'light');
    return document.documentElement.getAttribute('data-theme') !== was;
  });
  if (!to) throw Error('the theme did not change');
  await settle(p);
};
export const scenes = {
  one: async (p, d) => {
    await load(p, d, 'one');
    return [await take(p, 'one-night'), await printed(p, 'one-night-print')];
  },
  many: async (p, d) => {
    for (const s of ['day1', 'day2', 'day3', 'day4']) await load(p, d, s);
    return [await take(p, 'nights', 3)];
  },
  absent: (p, d) =>
    each(p, d, [
      ['wrist-only', 'wrist'],
      ['chest-only', 'chest'],
      ['short', 'short'],
      ['no-stamp', 'nostamp'],
      ['still', 'still'],
      ['hole', 'hole']
    ]),
  refused: (p, d) => each(p, d, [['seam', 'seam']]),
  long: (p, d) => each(p, d, [['long', 'long']]),
  setting: (p, d) => each(p, d, [['light', 'wrist', light]]),
  back: async (p, d, o) => {
    const out = [],
      from = {
        'back-one': 'one/one-night',
        'back-many': 'many/nights',
        'back-seam': 'refused/seam',
        'back-hole': 'absent/hole',
        'back-still': 'absent/still',
        'back-wrist': 'absent/wrist-only',
        'back-short': 'absent/short',
        'back-no-stamp': 'absent/no-stamp',
        'back-long': 'long/long'
      };
    for (const k in from) {
      const as = path.join(o, k + '-input.json');
      fs.copyFileSync(path.join(o, from[k], 'json.txt'), as);
      await fresh(p);
      await p.setInputFiles('#mxInput', as);
      await p.waitForTimeout(4000);
      const s = await take(p, k);
      s.review = true;
      s.files.again = s.files.json;
      s.files.json = fs.readFileSync(as, 'utf8');
      out.push(s);
    }
    return out;
  }
};
