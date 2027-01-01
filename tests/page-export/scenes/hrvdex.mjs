// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The states of HRVDex and its print page. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files } from '../page.mjs';
const CLICKS = { csv: '[data-act="exportCSV"]', series: '[data-act="exportJSONL"]', json: '[data-act="exportGanglior"]' };
const BOX =
  '.kpi,.hrvrv-kpi,.readiness-hero,.readiness-note,.readiness-zone-chip,.proj-card,.proj-factor,.proj-stat,.alert,.chart-note,.pattern-stat,.legend-item,.prof-zone-row,.sidebar-readiness-badge,.loaded-card,.graph-card,.chart-card';
const busy = async (p) => {
  for (let i = 0; ; i++) {
    if (
      await p.evaluate(() => {
        return document.body.classList.contains('has-data') && document.getElementById('mainUI').checkVisibility();
      })
    )
      break;
    if (i > 240) throw Error('no result after 120 s');
    await p.waitForTimeout(500);
  }
  await p.waitForTimeout(2500);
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
const PROFILE = { age: '44', sex: 'F', weight: '68', height: '171', sbp: '118', dbp: '76', vo2: '38', hrRest: '56' };
const set = async (p, { win, scope, profile }) => {
  if (scope)
    await p.evaluate((x) => {
      const e = document.getElementById('measScope');
      e.value = x;
      if (e.value !== x) throw Error('no scope ' + x);
      e.dispatchEvent(new Event('change', { bubbles: true }));
    }, scope);
  if (win) await p.evaluate((x) => document.querySelector(`[data-act="setWindow"][data-win="${x}"]`).click(), win);
  if (profile) {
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
  }
  await p.waitForTimeout(1500);
};
/* The depth Research, each tab one time, and each open detail show the most numbers. */
const wide = async (p) => {
  await p.evaluate(() => {
    const b = document.querySelector('[data-act="setMode"][data-mode="research"]');
    if (b) b.click();
    else MetricRegistry.setTier('research');
  });
  await p.waitForTimeout(800);
  for (const id of await p.evaluate(() => [...new Set([...document.querySelectorAll('.tab-bar [data-tab],nav [data-page]')].map((e) => e.dataset.tab || e.dataset.page))])) {
    await p.evaluate((x) => [...document.querySelectorAll('.tab-bar [data-tab],nav [data-page]')].find((e) => (e.dataset.tab || e.dataset.page) === x).click(), id);
    await p.waitForTimeout(500);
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
  for (const [i, [label, s, how]] of list.entries()) {
    if (i) await fresh(p);
    await p.setInputFiles('#fileInput', dir(d, s));
    await busy(p);
    if (how) await set(p, how);
    out.push(await take(p, label));
  }
  return out;
};
const ALL = { win: '999' };
export const scenes = {
  one: async (p, d) => {
    await p.setInputFiles('#fileInput', dir(d, 'single'));
    await busy(p);
    return [await take(p, 'one-reading')];
  },
  many: async (p, d) => {
    await p.setInputFiles('#fileInput', dir(d, 'one'));
    await busy(p);
    return [await take(p, 'days-40'), await printed(p, 'days-40-print')];
  },
  mixed: (p, d) =>
    each(p, d, [
      ['twice-a-day', 'twice', ALL],
      ['node-night', 'node', ALL],
      ['kinds', 'kinds', { win: '999', scope: 'allnight' }]
    ]),
  absent: (p, d) =>
    each(p, d, [
      ['blanks', 'blanks', ALL],
      ['refused', 'refused', ALL],
      ['no-unit', 'nounit'],
      ['units', 'units']
    ]),
  setting: (p, d) =>
    each(p, d, [
      ['window-all', 'one', ALL],
      ['window-14', 'one', { win: '14' }],
      ['profile', 'one', { win: '999', profile: true }],
      ['scope-morning', 'twice', { win: '999', scope: 'morning' }]
    ]),
  back: async (p, d, o) => {
    const out = [],
      from = { 'back-one': 'one/one-reading', 'back-many': 'many/days-40', 'back-event': 'absent/no-unit' };
    for (const k in from) {
      const as = path.join(o, k + '-input.json');
      fs.copyFileSync(path.join(o, from[k], 'json.txt'), as);
      await fresh(p);
      await p.setInputFiles('#fileInput', as);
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
