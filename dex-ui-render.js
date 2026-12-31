/*
 * dex-ui-render.js: the page shell of a Dex app (menu, page switch, export menu, empty pages, print)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file calculates no value and reads no recording. It shows and hides blocks that the
 * app has drawn. The sheet of the app hides each block whose `data-view` does not name the page in `body[data-dx]`.
 * With no script, or with `data-dx="all"`, every block shows, so a fault here can hide no result.
 *
 * THE PAGE GIVES EACH WORD AND EACH PAGE NAME, so this file names no app:
 *   <nav class="dx-nav" data-home="KEY" data-files="KEY" data-print="Title of the printed report">
 *   <a data-page="KEY" data-always>             a page that needs no recording (its key is no empty page)
 *   <template data-dx-empty="start|KEY|other">  the text and the buttons of an empty page: with no recording,
 *                                               for one page, or for each page that has no text of its own
 *   <section class="dx-page" data-view="KEY">   the blocks of a page; a page whose sections show no result is empty
 *   data-dx-result                              a block that counts as a result and is no card, table or chart
 * THE APP SETS TWO CLASSES ON <body>, and the shell only reads them:
 *   has-data     while a result is on the page. Without it each page that is not `data-always` stays empty, and
 *                the report and export buttons stay off
 *   is-loading   from the start of a load to its end, also when the load fails
 * and `data-source="synthetic"` while one made-up file is in the result: the printed note then says so.
 * ON PAPER the shell sends `dx-ink` on `window` two times: after it sets the class `dx-paper`, and after it removes
 * the class. An app that draws on a canvas draws again at each one, so the chart has the colors of the paper.
 * The page also holds #dxTitle and #dxEmpty. #dxExport with #dxExportBtn, #dxReport and #dxReady are optional.
 */
(() => {
  'use strict';
  const doc = document,
    body = doc.body,
    main = doc.querySelector('main');
  const $ = (id) => doc.getElementById(id);
  const items = [...doc.querySelectorAll('a[data-page]')];
  if (!main || !items.length || !$('dxTitle') || !$('dxEmpty')) return;

  /* One entry for each page: the title is the menu text, so the two cannot differ. */
  const pages = new Map();
  for (const a of doc.querySelectorAll('.dx-nav a[data-page]')) pages.set(a.dataset.page, { title: a.querySelector('span').textContent, href: a.getAttribute('href') });

  const nav = doc.querySelector('.dx-nav');
  const first = [...pages.keys()][0];
  const named = (key) => (pages.has(nav.dataset[key]) ? nav.dataset[key] : first);
  const HOME = named('home'),
    FILES = named('files');
  const always = new Set(items.filter((a) => a.hasAttribute('data-always')).map((a) => a.dataset.page));
  /* Why a page can be empty: the page holds one template for each cause. */
  const EMPTY = new Map();
  for (const t of doc.querySelectorAll('template[data-dx-empty]')) EMPTY.set(t.dataset.dxEmpty, t);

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
    let id = '';
    try {
      id = decodeURIComponent(String(hash || '').replace(/^#/, ''));
    } catch (_e) {
      return false; // a broken escape such as `#%` names no section
    }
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
    if (!follow(location.hash, true)) show(has() ? HOME : FILES);
  });

  /* ── Export menu ── */
  const exp = $('dxExport'),
    expBtn = $('dxExportBtn');
  function openExport(on) {
    if (!exp || !expBtn) return;
    exp.classList.toggle('open', on);
    expBtn.setAttribute('aria-expanded', String(on));
  }
  if (exp && expBtn) {
    expBtn.addEventListener('click', () => openExport(!exp.classList.contains('open')));
    doc.addEventListener('click', (e) => {
      if (!exp.contains(e.target)) openExport(false);
    });
    exp.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      openExport(false);
      expBtn.focus();
    });
  }

  /* ── State that the app changes: a recording, the load panel, a section with no result ── */
  /** True when the page shows a result block and not only its headings. `data-part` marks a block of a page that stands outside the page element. */
  function pageHasContent() {
    for (const sec of main.querySelectorAll('.dx-page, [data-part]')) {
      if (!views(sec).includes(page)) continue;
      /* A canvas has no child when it is drawn, so its size alone counts. */
      for (const n of sec.querySelectorAll('.card, table, .kpi, .ov-tile, [data-dx-result], canvas, svg')) if (n.getClientRects().length && (n.childNodes.length || n.matches('canvas'))) return true;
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

  function refresh() {
    const box = $('dxEmpty');
    let cause = '';
    if (!loading() && !always.has(page)) {
      if (!has()) cause = 'start';
      else if (!pageHasContent()) cause = EMPTY.has(page) ? page : 'other';
    }
    if (box.dataset.cause !== cause) {
      box.dataset.cause = cause;
      box.replaceChildren(...(EMPTY.has(cause) ? [EMPTY.get(cause).content.cloneNode(true)] : []));
    }
    box.hidden = !cause;
    for (const b of [$('dxReport'), expBtn]) if (b) b.disabled = !has();
    if (!has()) openExport(false);
    if ($('dxReady')) $('dxReady').textContent = loading() ? 'Working' : 'Ready';
    ageNote();
  }

  /* ── Chart text. A chart is scaled to its card, so its text needs the scale to keep one size on the screen.
     The ring keeps its own sizes, and HR Variability sizes its own charts (`hv-one`). ── */
  function fit(svg) {
    const m = svg.getBoundingClientRect().width > 0 ? svg.getScreenCTM() : null,
      k = m ? m.d : 0;
    if (!(k > 0) || svg.classList.contains('hv-one')) return; // no width on a hidden page: the observer calls again
    const text = String(Math.round(k * 1000) / 1000);
    if (svg.style.getPropertyValue('--k') === text) return;
    svg.classList.add('dx-fit');
    svg.style.setProperty('--k', text);
  }
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver((list) => list.forEach((e) => fit(e.target))) : null;
  const seenCharts = new WeakSet();
  function fitCharts() {
    for (const svg of main.querySelectorAll('svg[viewBox]:not(.ov-ring)')) {
      if (!svg.querySelector('text')) continue;
      fit(svg);
      if (!sizes || seenCharts.has(svg)) continue;
      seenCharts.add(svg);
      sizes.observe(svg);
    }
  }

  let was = { data: has(), load: loading() };
  function changed() {
    const now = { data: has(), load: loading() };
    const before = was;
    was = now;
    if (now.load && !before.load && page === FILES) {
      loadingFromFiles = true;
      show(HOME);
      toTop();
    } else if (!now.load && before.load && loadingFromFiles) {
      loadingFromFiles = false;
      if (!now.data) show(FILES);
    }
    if (now.data && !before.data && page === FILES) show(HOME);
    if (!now.data && before.data && !now.load) show(FILES);
    refresh();
    fitCharts();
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
  /** @type {any} */
  let held = null;
  /** The blocks that stand in another page for the time of the print: [the mark of the old place, the block]. */
  const lent = [];
  /** A block outside the page elements prints in the first page that shows it: below the title of that page, or at
      its end when the block stands after the page. So the paper keeps the order of the screen. */
  function lend() {
    const last = new Map();
    const walk = (el, keys) => {
      if (el.matches('.dx-page') || !el.getClientRects().length) return;
      const own = views(el),
        fit = own.length ? keys.filter((k) => own.includes(k)) : keys;
      if (el.querySelector('[data-view]')) {
        for (const kid of [...el.children]) walk(kid, fit);
        return;
      }
      if (fit.length === pages.size || !fit.length) return;
      const home = [...main.querySelectorAll('.dx-page')].find((s) => views(s).includes(fit[0])),
        after = last.get(home) || (home && home.querySelector('.dx-print-title'));
      if (!after) return;
      const mark = doc.createComment('');
      el.before(mark);
      if (home.compareDocumentPosition(mark) & 4) home.append(el);
      else {
        after.after(el);
        last.set(home, el);
      }
      lent.push([mark, el]);
    };
    for (const el of [...main.children]) walk(el, [...pages.keys()]);
  }
  /** The lists that open for the time of the print, and the words "show …" that leave their titles. */
  const unfolded = [];
  const shownWords = [];
  /** Paper has no click: the rows of a closed list print, and no title asks the reader to open it. */
  function unfold() {
    for (const list of main.querySelectorAll(':is(.acc-details, .adv-trends, .sq-sc-more):not([open])')) {
      list.open = true;
      unfolded.push(list);
    }
    for (const title of main.querySelectorAll('.acc-details > summary, .sq-sc-more > summary')) {
      const text = title.lastChild,
        at = text && text.nodeType === 3 ? text.data.search(/\s*[—–·,(]*\s*\bshow\b/i) : -1;
      if (at < 1) continue;
      shownWords.push([text, text.data]);
      text.data = text.data.slice(0, at);
    }
  }
  function fold() {
    for (const list of unfolded.splice(0)) list.open = false;
    for (const [text, was] of shownWords.splice(0)) text.data = was;
  }
  /** The note at the top of page 1. The app sets `body[data-source]`, and "synthetic" is its word for made-up data. */
  const paperNote = () => {
    const mark = body.dataset.source === 'synthetic' ? 'Made-up data, not a recording. ' : '';
    return mark + 'Not a medical device · does not diagnose or treat · not FDA/CE cleared · research & personal use only';
  };
  const note = doc.createElement('p');
  note.className = 'dx-note';
  /* Paper is white, so a dark page prints in the light theme and is dark again after it. An app that has its own
     print code asks for the light theme two times and then forgets that it was dark. The listeners of a window run in
     the order of the scripts, so this part can come second and find a page that is already light. It keeps the theme
     of the screen instead: the last one that stood when a timer ran, because no timer runs between two listeners. */
  let dark = !body.classList.contains('light'),
    paper = false;
  new MutationObserver(() => {
    setTimeout(() => {
      if (!paper) dark = !body.classList.contains('light');
    }, 0);
  }).observe(body, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('beforeprint', () => {
    paper = true;
    body.classList.add('light');
  });
  window.addEventListener('afterprint', () => {
    paper = false;
    if (dark) body.classList.remove('light');
  });
  window.addEventListener('beforeprint', () => {
    if (body.classList.contains('dx-paper')) return;
    screenPage = page;
    held = doc.activeElement; // a block that moves loses the focus
    body.dataset.dx = 'all';
    /* The class sets the width of the paper, so a chart takes its size from the paper and not from the window. */
    body.classList.add('dx-paper');
    if (nav.dataset.print) $('dxTitle').textContent = nav.dataset.print;
    note.textContent = paperNote();
    ($('dxTitle').closest('.topbar') || $('dxTitle')).after(note);
    lend();
    unfold();
    window.dispatchEvent(new Event('dx-ink')); // the colors of the paper stand now: an app draws its canvas again
    window.dispatchEvent(new Event('resize'));
    fitCharts();
  });
  window.addEventListener('afterprint', () => {
    note.remove();
    for (const [mark, el] of lent.splice(0)) mark.replaceWith(el);
    fold();
    body.classList.remove('dx-paper');
    show(screenPage || page);
    window.dispatchEvent(new Event('dx-ink'));
    window.dispatchEvent(new Event('resize'));
    if (held && held !== body && held !== doc.activeElement && held.focus) held.focus({ preventScroll: true });
    held = null;
  });

  if (!follow(location.hash, true)) show(has() ? HOME : FILES);
  window.DexUI = { show, page: () => page };
})();
