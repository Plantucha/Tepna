// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Drives one built page and gives back its texts and the files that it saves. Made-up input only.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from '../../tools/pw-launch.mjs';

/** True when the file or folder is below `root`, after each link is followed. */
export const below = (root, f) => (fs.realpathSync(f) + path.sep).startsWith(fs.realpathSync(root) + path.sep);

/** Opens one page. `work` is the folder of this run: the page gets no file from another place. */
export async function open(html, { work, timezoneId = 'UTC' }) {
  const { chromium } = await import('playwright');
  const b = await launch(chromium, {});
  const p = await (await b.newContext({ viewport: { width: 1680, height: 1050 }, reducedMotion: 'reduce', timezoneId })).newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => {
    errors.push('dialog: ' + d.message());
    d.dismiss();
  });
  await p.route(/^https?:/, (r) => r.abort());
  const give = p.setInputFiles.bind(p);
  p.setInputFiles = (sel, list, o) => {
    for (const f of [].concat(list)) if (!below(work, f)) throw Error('a scene asks for a file that this run did not make');
    return give(sel, list, o);
  };
  await p.addInitScript(() => {
    window.__files = [];
    const o = URL.createObjectURL;
    URL.createObjectURL = function (x) {
      const u = o.call(URL, x);
      if (x instanceof Blob) (window.__blobs = window.__blobs || {})[u] = x;
      return u;
    };
    HTMLAnchorElement.prototype.click = new Proxy(HTMLAnchorElement.prototype.click, {
      apply(f, a, g) {
        const x = a.download && (window.__blobs || {})[a.href];
        if (x) {
          window.__files.push({ name: a.download, blob: x });
          return;
        }
        return Reflect.apply(f, a, g);
      }
    });
    window.print = () => {
      window.__printed = (window.__printed || 0) + 1;
    };
  });
  await p.goto('file://' + path.resolve(html));
  await p.waitForTimeout(800);
  return { b, p, errors };
}
/* Each text with a digit or a dash that stands for an absent value, with the row, tile or pill that holds it.
   `at` is the path of classes, `row` the name in the first cell of a table row, `col` the number of the cell. */
export const texts = (p, more = '') =>
  p.evaluate((more) => {
    const r = [],
      sq = (s) => (s || '').replace(/\s+/g, ' ').trim(),
      w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const BOX =
      'tr,.ov-tile,.ov-row,.kpi,.readiness-subscore,.acc-stat,.sl-stat,.gang-ev,.gang-pill,.q-stat,.tl-i,.prof-derived-item,.prof-field,.mini-h,.bt-n,li,.poincare-stats>span,.acc-consensus-hero,.erv-kpi,.nt-c,.rec-item,.erv-tlrow,.xload-card' +
      (more && ',' + more);
    while (w.nextNode()) {
      const n = w.currentNode,
        t = sq(n.nodeValue),
        e = n.parentElement;
      if (!e || !(/\d/.test(t) || /^[—–]$/.test(t)) || e.closest('script,style,template,noscript')) continue;
      const cls = [];
      for (let x = e; x && x !== document.body && cls.length < 7; x = x.parentElement) {
        cls.unshift((x.id ? '#' + x.id : '') + (x.getAttribute('class') ? '.' + x.getAttribute('class').trim().split(/\s+/)[0] : x.tagName.toLowerCase()));
        if (x.id) break;
      }
      const box = e.closest(BOX),
        tr = e.closest('tr'),
        td = e.closest('td,th');
      const first = tr && tr.cells[0];
      let row = '';
      if (first) {
        const f = document.createTreeWalker(first, NodeFilter.SHOW_TEXT);
        while (f.nextNode()) {
          const x = sq(f.currentNode.nodeValue);
          if (x) {
            row = x;
            break;
          }
        }
      }
      const parts = [];
      if (box) {
        const f = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        while (f.nextNode() && parts.length < 14) {
          const x = sq(f.currentNode.nodeValue);
          if (x) parts.push(x);
        }
      }
      r.push({
        own: e.closest('[id]')?.id || '',
        at: cls.join('>'),
        t,
        box: parts.join(' | ').slice(0, 300),
        row,
        col: td ? td.cellIndex : -1,
        prev: sq(n.previousSibling?.textContent).slice(-60),
        next: sq(n.nextSibling?.textContent).slice(0, 60),
        before: sq(e.previousSibling?.textContent).slice(-60),
        after: sq(e.nextSibling?.textContent).slice(0, 60),
        shown: e.checkVisibility()
      });
    }
    return r;
  }, more);
/* The visible messages of the page. An older message is emptied before each click, so it cannot stand for a new one. */
const SAID = () =>
  [...document.querySelectorAll('.alert-body')]
    .filter((e) => e.offsetParent)
    .map((e) => e.textContent.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
/* Clicks each export and waits for its file. An export with no file gives an empty list, and the caller reports it. */
export const files = async (p, clicks, ms = 6000, said = {}) => {
  const got = {};
  for (const [k, sel] of Object.entries(clicks)) {
    await p.evaluate(() => document.querySelectorAll('.alert-body').forEach((e) => (e.textContent = '')));
    const there = await p.evaluate((s) => {
      window.__files = [];
      const e = document.querySelector(s);
      if (e) e.click();
      return !!e;
    }, sel);
    for (let t = 0; there && t < ms && !(await p.evaluate(() => window.__files.length)); t += 200) await p.waitForTimeout(200);
    const now = await p.evaluate(SAID);
    said[k] = there ? now.join(' / ') : 'the page has no button for it';
    got[k] = await p.evaluate(() => Promise.all(window.__files.map(async (f) => ({ name: f.name, text: await f.blob.text() }))));
  }
  return got;
};
export const idle = async (p, busy = () => document.getElementById('prog')?.classList.contains('show')) => {
  await p.waitForTimeout(2500);
  for (let i = 0; ; i++) {
    if (!(await p.evaluate(busy))) break;
    if (i > 400) throw Error('the analysis did not end');
    await p.waitForTimeout(1000);
  }
  await p.waitForTimeout(2500);
};
