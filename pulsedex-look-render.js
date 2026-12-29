/*
 * pulsedex-look-render.js: the pages of PulseDex
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DISPLAY ONLY. This file reads the result that the app has drawn and calculates no health number.
 */
(() => {
  'use strict';
  const doc = document,
    body = doc.body;
  const $ = (id) => doc.getElementById(id);

  /* THE STATE OF THE PAGE. The app shows its progress bar and its export buttons, and the shell reads two classes
     on <body>. This part copies the first into the second, so the app file stays as it is. */
  const prog = $('prog'),
    bar = $('exportBar');
  function state() {
    const review = $('pulseReviewCard');
    body.classList.toggle('is-loading', !!prog && prog.classList.contains('show'));
    body.classList.toggle('has-data', (!!bar && bar.classList.contains('show')) || !!(review && review.childNodes.length && review.style.display !== 'none'));
  }
  const watch = new MutationObserver(state);
  for (const el of [prog, bar]) if (el) watch.observe(el, { attributes: true, attributeFilter: ['class'] });
  const main = doc.querySelector('main');
  if (main) watch.observe(main, { childList: true });
  state();
})();
