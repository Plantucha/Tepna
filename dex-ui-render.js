/*
 * dex-ui-render.js: the page shell of a Dex app (menu, page switch, export menu, empty pages, print)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no value and reads no recording. It shows and hides blocks that the
 * app has drawn. `dex-ui.css` hides each block whose `data-view` does not name the page in `body[data-dx]`.
 * With no script, or with `data-dx="all"`, every block shows, so a fault here can hide no result.
 */
(() => {
  'use strict';
  const doc = document,
    body = doc.body,
    main = doc.querySelector('main');
  const $ = (id) => doc.getElementById(id);
  const items = [...doc.querySelectorAll('a[data-page]')];
  if (!main || !items.length) return;

  /* One entry for each page: the title is the menu text, so the two cannot differ. */
  const pages = new Map();
  for (const a of doc.querySelectorAll('.dx-nav a[data-page]')) pages.set(a.dataset.page, { title: a.querySelector('span').textContent, href: a.getAttribute('href') });

  /* Why a page can be empty with a recording open. A page that is not here has no such state. */
  const EMPTY = {
    sleep: 'This recording gives no sleep or surge result. The Signal Quality page shows how much of it is usable.',
    nights: 'This page compares nights. Add a second recording to fill it.',
    checks: 'This page compares the ECG with other sensors of the same night. Load an RR, HR or ACC file to fill it.',
    clock: 'The recording has no sensor clock beside its time stamps, so no clock check is possible.'
  };

  const has = () => body.classList.contains('has-data');
  const loading = () => body.classList.contains('is-loading');
  let page = '';
  let loadingFromFiles = false;

  const views = (el) => (el.dataset.view || '').split(/\s+/).filter(Boolean);

  /** The page that shows `el`. The present page wins when the block belongs to more than one. */
  function pageOf(el) {
    let fit = [...pages.keys()];
    for (let n = el; n && n !== main; n = n.parentElement) if (n.dataset && n.dataset.view) fit = fit.filter((p) => views(n).includes(p));
    return fit.includes(page) ? page : fit[0] || null;
  }

  function show(next) {
    if (!pages.has(next)) return;
    page = next;
    body.dataset.dx = next;
    $('dxTitle').textContent = pages.get(next).title;
    for (const a of items) {
      const on = a.dataset.page === next;
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
      if (on && a.classList.contains('mobile-nav-item')) {
        /* The phone rail is wider than the screen: bring the open page into view. */
        for (const rail of [a.parentElement, a.closest('.mobile-nav')])
          if (rail.scrollWidth > rail.clientWidth) {
            const r = rail.getBoundingClientRect(),
              b = a.getBoundingClientRect();
            rail.scrollLeft += b.left - r.left - (r.width - b.width) / 2;
          }
      }
    }
    refresh();
  }

  function toTop() {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  /** Follow a hash. A menu link opens its page at the top, and any other link goes to its section. */
  function follow(hash, viaMenu) {
    const id = decodeURIComponent(String(hash || '').replace(/^#/, ''));
    const entry = id && [...pages].find(([, p]) => p.href === '#' + id);
    const el = id ? $(id) : null;
    if (!el || !main.contains(el)) return false;
    if (viaMenu && entry) {
      show(entry[0]);
      toTop();
      return true;
    }
    const target = pageOf(el);
    if (!target) return false;
    show(target);
    if (el.getClientRects().length) el.scrollIntoView({ block: 'start', behavior: 'instant' });
    else toTop();
    return true;
  }

  doc.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const hash = a.getAttribute('href');
    if (!follow(hash, !!a.dataset.page)) return;
    e.preventDefault();
    if (location.hash !== hash) history.pushState(null, '', hash);
    if (a.dataset.page) $('dxTitle').focus({ preventScroll: true });
  });
  window.addEventListener('popstate', () => {
    if (!follow(location.hash, true)) show(has() ? 'night' : 'files');
  });

  /* ── Export menu ── */
  const exp = $('dxExport'),
    expBtn = $('dxExportBtn');
  function openExport(on) {
    exp.classList.toggle('open', on);
    expBtn.setAttribute('aria-expanded', String(on));
  }
  expBtn.addEventListener('click', () => openExport(!exp.classList.contains('open')));
  doc.addEventListener('click', (e) => {
    if (!exp.contains(e.target)) openExport(false);
  });
  exp.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    openExport(false);
    expBtn.focus();
  });

  /* ── State that the app changes: a recording, the load panel, a section with no result ── */
  /** True when the page shows a result block and not only its headings. */
  function pageHasContent() {
    for (const sec of main.querySelectorAll('.dx-page')) {
      if (!views(sec).includes(page)) continue;
      for (const n of sec.querySelectorAll('.card, table, .kpi, #gangSection, canvas, svg')) if (n.getClientRects().length && n.childNodes.length) return true;
    }
    return false;
  }

  function ageNote() {
    const note = $('dxAge'),
      store = window.DexProfile;
    if (!note || !store || typeof store.get !== 'function') return;
    const from = (store.get() || {})._origins || {};
    note.hidden = from.age === 'you' || from.age === 'detected';
  }

  function button(text, target) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'dx-btn';
    b.dataset.act = 'clickEl';
    b.dataset.target = target;
    b.textContent = text;
    return b;
  }

  function refresh() {
    const box = $('dxEmpty');
    let text = '';
    let actions = [];
    if (!loading() && page !== 'files' && page !== 'profile') {
      if (!has()) {
        text = 'No recording is open. Open an ECG file, or make an example night.';
        actions = [button('Open file', 'addRecBtn'), button('Make an example', 'genBtn')];
      } else if (!pageHasContent()) {
        text = EMPTY[page] || 'This recording gives no result for this page.';
        if (page === 'nights') actions = [button('Add recording', 'addRecBtn')];
      }
    }
    if (box.dataset.text !== text) {
      box.dataset.text = text;
      const p = doc.createElement('p');
      p.textContent = text;
      box.replaceChildren(p, ...actions);
    }
    box.hidden = !text;
    $('dxReport').disabled = expBtn.disabled = !has();
    if (!has()) openExport(false);
    $('dxReady').textContent = loading() ? 'Working' : 'Ready';
    ageNote();
  }

  let was = { data: has(), load: loading() };
  function changed() {
    const now = { data: has(), load: loading() };
    const before = was;
    was = now;
    if (now.load && !before.load && page === 'files') {
      loadingFromFiles = true;
      show('night');
      toTop();
    } else if (!now.load && before.load && loadingFromFiles) {
      loadingFromFiles = false;
      if (!now.data) show('files');
    }
    if (now.data && !before.data && page === 'files') show('night');
    if (!now.data && before.data && !now.load) show('files');
    refresh();
  }
  let queued = false;
  function queue() {
    if (queued) return;
    queued = true;
    /* A timer and not a frame: a tab in the background draws no frame. */
    setTimeout(() => {
      queued = false;
      changed();
    }, 0);
  }
  new MutationObserver(queue).observe(body, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver((list) => {
    if (list.some((m) => !$('dxEmpty').contains(m.target))) queue();
  }).observe(main, { attributes: true, attributeFilter: ['style'], childList: true, subtree: true });

  /* ── Print: all pages, one after the other. A chart drawn on a hidden page has no size until now. ── */
  let screenPage = '';
  window.addEventListener('beforeprint', () => {
    screenPage = page;
    body.dataset.dx = 'all';
    $('dxTitle').textContent = 'Night report';
    window.dispatchEvent(new Event('resize'));
  });
  window.addEventListener('afterprint', () => {
    show(screenPage || page);
    window.dispatchEvent(new Event('resize'));
  });

  if (!follow(location.hash, true)) show(has() ? 'night' : 'files');
  window.DexUI = { show, page: () => page };
})();
