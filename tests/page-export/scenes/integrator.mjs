// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The states of the Integrator. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files, idle } from '../page.mjs';
const CLICKS = { json: '#exportBtn', csv: '#csvBtn' };
const BOX =
  '.kpi,.ov-tile,.warn-row,.row,.pair-card,.chip,.fc,.fcard,.finding,.nr-card,.nr-q,.nr-row,.ix-sum>p,.hero,.tl-v,.ev,.card-h,.ix-note,.stat,.node-chip,.tch-row,.tch-block,.finding-card,.f-card';
const fresh = async (p) => {
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(1000);
};
const dir = (d, s) =>
  fs
    .readdirSync(path.join(d, s))
    .sort()
    .map((f) => path.join(d, s, f));
const settle = async (p) => {
  await p.waitForTimeout(1500);
  await idle(p);
  for (let last = -1, same = 0, i = 0; same < 4; i++) {
    const n = await p.evaluate(() => document.body.textContent.length);
    same = n === last ? same + 1 : 0;
    last = n;
    if (i > 200) throw Error('the page does not settle');
    await p.waitForTimeout(1500);
  }
};
const wide = async (p) => {
  await p.evaluate(() => {
    window.MetricRegistry?.setTier?.('research');
    window.dispatchEvent(new Event('resize'));
    document.getElementById('findAll')?.click();
  });
  await p.waitForTimeout(1000);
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
  await p.waitForTimeout(500);
};
const flat = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v[0]?.text])),
  names = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.map((x) => x.name)]));
/* The files that went in go with the state: the page repeats values of them that its own export does not hold. */
const take = async (p, label, list = []) => {
  await wide(p);
  const t = await texts(p, BOX),
    said = {},
    g = await files(p, CLICKS, 8000, said),
    f = flat(g);
  f.input = JSON.stringify(list.map((x) => JSON.parse(fs.readFileSync(x, 'utf8'))));
  return { label, said, sel: 0, texts: t, files: f, names: names(g) };
};
const load = async (p, d, s) => {
  const l = dir(d, s);
  /* The page lists the files in the order in which their reads end. One file at a time keeps that order the same in each run. */
  await p.evaluate(() => {
    if (window.__ends !== undefined) return;
    window.__ends = 0;
    const read = FileReader.prototype.readAsText;
    FileReader.prototype.readAsText = function (...a) {
      this.addEventListener('loadend', () => window.__ends++);
      return read.apply(this, a);
    };
  });
  for (const f of l) {
    const n = await p.evaluate(() => window.__ends);
    await p.setInputFiles('#fileInput', f);
    /* The content rule of the page refuses `waitForFunction` from its second look on. */
    for (let t = 0; !(await p.evaluate((k) => window.__ends > k, n)); t += 50) {
      if (t >= 30000) throw Error('the page did not read the file ' + path.basename(f));
      await p.waitForTimeout(50);
    }
  }
  await settle(p);
  return l;
};
const each = async (p, d, list) => {
  const out = [];
  for (const [i, [label, s, how]] of list.entries()) {
    if (i) await fresh(p);
    const l = await load(p, d, s);
    if (how) await how(p);
    out.push(await take(p, label, l));
  }
  return out;
};
const report = async (p) => {
  await p.evaluate(() => document.getElementById('nightBtn').click());
  await settle(p);
  if (!(await p.evaluate(() => document.getElementById('nightReport')?.textContent.trim().length))) throw Error('no night report');
};
const tol = (v) => async (p) => {
  await p.evaluate((x) => {
    const i = document.getElementById('tolInput');
    i.value = x;
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new Event('change', { bubbles: true }));
  }, v);
  await settle(p);
};
const second = async (p) => {
  await p.evaluate(() => {
    const s = document.getElementById('nightSel');
    if (s.options.length < 2) throw Error('one night only');
    s.selectedIndex = 1;
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle(p);
};
const light = async (p) => {
  const was = await p.evaluate(() => document.documentElement.className + document.body.className + document.documentElement.dataset.theme + document.body.dataset.theme);
  await p.evaluate(() => document.getElementById('themeToggle').click());
  if ((await p.evaluate(() => document.documentElement.className + document.body.className + document.documentElement.dataset.theme + document.body.dataset.theme)) === was)
    throw Error('the theme did not change');
  await settle(p);
};
const made = (kind, days) => async (p) => {
  await p.evaluate(
    ([k, n]) => {
      document.getElementById('genScenario').value = k;
      document.getElementById('genDays').value = n;
      document.getElementById('genBtn').click();
    },
    [kind, days]
  );
  await p.waitForTimeout(6000);
  await settle(p);
};
export const scenes = {
  one: (p, d) =>
    each(p, d, [
      ['pair', 'demo'],
      ['night', 'night'],
      ['night-report', 'night', report]
    ]),
  many: (p, d) =>
    each(p, d, [
      ['nights', 'nights'],
      [
        'nights-second',
        'nights',
        async (p) => {
          await second(p);
          await report(p);
        }
      ],
      ['nights-report', 'nights', report]
    ]),
  absent: (p, d) =>
    each(p, d, [
      ['single', 'single'],
      ['apart', 'apart'],
      ['no-stamp', 'nostamp'],
      ['gaps', 'gaps']
    ]),
  more: (p, d) =>
    each(p, d, [
      ['position', 'position'],
      ['waves', 'waves'],
      ['beats', 'beats']
    ]),
  made: async (p) => {
    const out = [];
    for (const [i, [l, k, n]] of [
      ['made-7', 'baseline', '7'],
      ['made-cpap', 'cpap', '7']
    ].entries()) {
      if (i) await fresh(p);
      await made(k, n)(p);
      out.push(await take(p, l));
    }
    return out;
  },
  setting: (p, d) =>
    each(p, d, [
      ['window-30', 'demo', tol('30')],
      ['light', 'demo', light]
    ])
};
