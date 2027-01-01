// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The states of PpgDex and its night report. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { texts, files, idle } from '../page.mjs';
const CLICKS = { json: '#btnExportJSON', csv: '#btnExportCSV', ppi: '#btnExportPPI', edf: '#btnExportEDF' };
const BOX = '.kpi,.k,.q-stat,.pgrv-kpi,.cn-metric,.cn-head-item,.sess-item,.morph-row,.dev-line,.ctx-banner,.tl-chip,.alert,.mini-h,.pill,.status-pill,.srb-score,.sidebar-readiness-badge,.led-gap';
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
  await idle(p);
  for (let last = -1, same = 0, i = 0; same < 4; i++) {
    const n = await p.evaluate(() => document.body.textContent.length);
    same = n === last ? same + 1 : 0;
    last = n;
    if (i > 120) throw Error('the page does not settle');
    await p.waitForTimeout(1500);
  }
};
const has = async (p) => {
  if (!(await p.evaluate(() => document.body.classList.contains('has-data')))) throw Error('no result on the page');
};
const PROFILE = { age: '44', sex: 'F', weight: '68', height: '171', hrRest: '56' };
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
  await settle(p);
};
const site = async (p) => {
  const to = await p.evaluate(() => {
    const e = document.getElementById('siteDecl');
    if (!e || e.options.length < 2) return '';
    e.value = e.options[1].value;
    e.dispatchEvent(new Event('change', { bubbles: true }));
    return e.value;
  });
  if (!to) throw Error('no field for the site');
  await settle(p);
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
const flat = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, k === 'edf' && v[0] ? v[0].text.slice(0, 2048) : v[0]?.text])); // of the EDF only its header, which is plain text
const names = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.map((x) => x.name)]));
/* The chart of the pages for the intervals, the pulse and the quality is drawn only when that page is open. */
const EXTRA = { hrv: '#hvNight', pulse: '#puNight', quality: '#quNight' };
const pagesOf = async (p) => {
  const out = [],
    was = await p.evaluate(() => document.body.dataset.dx || '');
  for (const [k, id] of Object.entries(EXTRA)) {
    await p.evaluate((k) => {
      document.body.dataset.dx = k;
    }, k);
    await p.waitForTimeout(500);
    const t = (await texts(p, BOX)).filter((x) => x.at.startsWith(id));
    if (!t.length) throw Error('no text in ' + id);
    out.push(...t);
  }
  await p.evaluate((w) => {
    if (w) document.body.dataset.dx = w;
    else delete document.body.dataset.dx;
  }, was);
  await p.waitForTimeout(500);
  return out;
};
const take = async (p, label, sel = 0, rev = false) => {
  await wide(p);
  const t = [...(await texts(p, BOX)), ...(rev ? [] : await pagesOf(p))],
    said = {},
    g = await files(p, CLICKS, 8000, said);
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
  await p.setInputFiles('#fileInput', dir(d, s));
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
export const scenes = {
  one: async (p, d) => {
    await load(p, d, 'one');
    return [await take(p, 'one-night'), await printed(p, 'one-night-print')];
  },
  many: (p, d) => each(p, d, [['nights', 'days']]),
  bare: (p, d) =>
    each(p, d, [
      ['bare', 'bare'],
      ['short', 'short'],
      ['no-stamp', 'nostamp']
    ]),
  absent: (p, d) =>
    each(p, d, [
      ['flat', 'flat'],
      ['hole', 'hole']
    ]),
  refused: (p, d) => each(p, d, [['seam', 'seam']]),
  setting: (p, d) =>
    each(p, d, [
      ['site', 'bare', site],
      ['profile', 'bare', profile]
    ]),
  back: async (p, d, o) => {
    const out = [],
      from = { 'back-one': 'one/one-night', 'back-many': 'many/nights', 'back-seam': 'refused/seam' };
    for (const k in from) {
      const as = path.join(o, k + '-input.json');
      fs.copyFileSync(path.join(o, from[k], 'json.txt'), as);
      await fresh(p);
      await p.setInputFiles('#fileInput', as);
      await p.waitForTimeout(4000);
      const s = await take(p, k, 0, true);
      s.review = true;
      s.files.again = s.files.json;
      s.files.json = fs.readFileSync(as, 'utf8');
      out.push(s);
    }
    return out;
  }
};
