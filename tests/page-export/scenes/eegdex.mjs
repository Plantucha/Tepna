// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The states of EEGDex. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files, idle } from '../page.mjs';
const CLICKS = { json: '#egExport' };
const BOX = '.kpi,.eg-row,.eg-legend>*,.eg-lg,.eg-empty,.eg-den,.eg-key,.eg-tb tr,.eg-nt,.ov-tile,.alert,.card-h,.tl-chip,.tl-bar,.st-note,.pill,.status-pill,.mini-h,.tl-counts>ul>li';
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
const busy = () => {
  const t = document.getElementById('egStatus').textContent.trim();
  return document.body.classList.contains('is-loading') || !document.getElementById('dxLoad').hidden || !t || /not ready yet|^Cleared/.test(t);
};
const settle = async (p) => {
  await p.waitForTimeout(1200);
  for (let i = 0; await p.evaluate(busy); i++) {
    if (i > 400) throw Error('the analysis does not end');
    await p.waitForTimeout(1000);
  }
  await idle(p);
  for (let last = -1, same = 0, i = 0; same < 4; i++) {
    const n = await p.evaluate(() => document.body.textContent.length);
    same = n === last ? same + 1 : 0;
    last = n;
    if (i > 200) throw Error('the page does not settle');
    await p.waitForTimeout(1500);
  }
};
const has = async (p) => {
  const s = await p.evaluate(() => [document.getElementById('egStatus')?.textContent, document.getElementById('egExport')?.disabled]);
  if (s[1]) throw Error('no result on the page: ' + s[0]);
};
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
  said.json = [said.json, await p.evaluate(() => document.getElementById('egStatus')?.textContent)].filter(Boolean).join(' / ');
  return { label, said, sel, texts: t, files: flat(g), names: names(g) };
};
const load = async (p, d, s) => {
  await p.setInputFiles('#egInput', dir(d, s));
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
const none = async (p, d, list) => {
  const out = [];
  for (const [i, [label, f]] of list.entries()) {
    if (i) await fresh(p);
    await p.setInputFiles('#egInput', dir(d, f));
    await settle(p);
    const s = await take(p, label);
    s.noExport = await p.evaluate(() => document.getElementById('egStatus').textContent.trim());
    out.push(s);
  }
  return out;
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
const light = async (p) => {
  const was = await p.evaluate(() => document.body.classList.contains('light'));
  await p.evaluate(() => document.getElementById('themeBtn').click());
  if ((await p.evaluate(() => document.body.classList.contains('light'))) === was) throw Error('the theme did not change');
  await settle(p);
};
export const scenes = {
  one: async (p, d) => {
    await load(p, d, 'one');
    return [await take(p, 'one-night'), await printed(p, 'one-night-print')];
  },
  many: (p, d) => each(p, d, [['two-leads', 'many']]),
  absent: (p, d) =>
    each(p, d, [
      ['hole', 'hole'],
      ['flat', 'flat'],
      ['short', 'short'],
      ['no-stamp', 'nostamp'],
      ['no-unit', 'nounit'],
      ['cut', 'cut'],
      ['awake', 'awake']
    ]),
  more: (p, d) =>
    each(p, d, [
      ['two-gaps', 'gaps'],
      ['one-hour', 'hour'],
      ['little-sleep', 'little']
    ]),
  refused: (p, d) =>
    none(p, d, [
      ['no-eeg', 'noeeg'],
      ['tiny', 'tiny']
    ]),
  muse: (p, d) => each(p, d, [['muse', 'muse']]),
  long: (p, d) => each(p, d, [['long', 'long']]),
  setting: (p, d) => each(p, d, [['light', 'short', light]]),
  back: async (p, d, o) => {
    const out = [],
      from = {
        'back-one': 'one/one-night',
        'back-hole': 'absent/hole',
        'back-short': 'absent/short',
        'back-no-stamp': 'absent/no-stamp',
        'back-cut': 'absent/cut',
        'back-awake': 'absent/awake',
        'back-muse': 'muse/muse',
        'back-long': 'long/long',
        'back-gaps': 'more/two-gaps'
      };
    for (const k in from) {
      const as = path.join(o, k + '-input.json');
      fs.copyFileSync(path.join(o, from[k], 'json.txt'), as);
      await fresh(p);
      await p.setInputFiles('#egInput', as);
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
