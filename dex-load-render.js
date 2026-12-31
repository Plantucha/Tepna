/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * DEX LOAD — window.DexLoad, one for all apps, and it names none of them. Its style is `dex-load.css`.
 *
 * A load has two parts. In the first one no figure is ready, and the page shows an outline with a ring. In the
 * second one the first figures stand on the page, and each part that still waits turns a ring of its own.
 *
 *   ask({ title, text, yes, no, go, stop })   a question before a very large load: two buttons, and nothing runs
 *   start({ title, steps, key, size, stop })  the outline, the ring and `body.is-loading`. With `stop`, a button
 *                                        ends the load: the panel goes first, then the app is called
 *   step(at, text, sec)                  the step that runs now, and the seconds of the whole load if the app knows
 *   late({ text, key, size, sec })       the first figures are ready: `body.is-late` and a ring on each `[data-late]`
 *   done()                               all of it is ready
 *   fail(text)                           the reason stands in the place of each ring, until the next load
 *   stop()                               the load is gone: a refused file, or Clear
 *   watch(sec, then)                     calls `then` one time after `sec` seconds with no new call of `watch`
 *
 * A TIME STANDS HERE ONLY WHEN THIS PAGE MEASURED ONE. `key` names a kind of work and `size` its amount. A part
 * that ends gives seconds for each unit, and the next part of the same key reads that pace. `sec` is an estimate
 * that the app made from a measured part of the same load. Without the two, the ring shows its step. The pace
 * lives as long as the page: nothing about a load is stored.
 *
 * The page source holds one empty `<div id="dxLoad" hidden></div>` in its main block, and it writes `data-late` on:
 *   a card                      data-late            a ring over the card
 *   a group of cards            data-late="each"     a ring over each card in it
 *   a line of text              data-late="quiet"    no ring: the line stays empty
 *   an item of the menu         data-late            a small ring, for a page with no part that is ready
 */
(function () {
  'use strict';
  const doc = document,
    body = doc.body;
  const TICK_MS = 500;
  const pace = {};
  let part = null; // the part that runs: { late, t0, key, size, sec, text }
  let timer = 0;
  let quiet = null; // { sec, gone, last, then }

  const now = () => performance.now();
  const node = (cls, ...kids) => {
    const n = doc.createElement('div');
    n.className = cls;
    n.append(...kids);
    return n;
  };
  const box = () => doc.getElementById('dxLoad');
  const text = (id, v) => {
    const n = doc.getElementById(id);
    if (n && n.textContent !== v) n.textContent = v;
  };

  /** Seconds that this part needs, or null: this page measured nothing like it. */
  function need(p) {
    if (Number.isFinite(pace[p.key]) && p.size > 0) return pace[p.key] * p.size;
    return p.sec > 0 ? p.sec : null;
  }
  /** Seconds left, or null: no estimate, or the part is slower than the estimate. */
  function left(p, goneSec) {
    const all = need(p);
    return all != null && all > goneSec ? Math.ceil(all - goneSec) : null;
  }
  const leftText = (sec) => (sec == null ? '' : `About ${sec} s left`);

  /** The words of each waiting part, as a string of CSS. */
  function say(v) {
    const flat = String(v).replace(/\s+/g, ' ').replace(/["\\]/g, '\\$&');
    body.style.setProperty('--ld-say', `"${flat}"`);
  }
  /** One line for a screen reader. It changes with the step and not with the seconds. */
  function tell(v) {
    let n = doc.getElementById('dxLoadSay');
    if (!n) {
      n = node('ld-sr');
      n.id = 'dxLoadSay';
      n.setAttribute('role', 'status');
      body.append(n);
    }
    n.textContent = v;
  }

  function paint() {
    if (!part) return;
    const t = leftText(left(part, (now() - part.t0) / 1000));
    if (part.late) say(t || part.text);
    else text('ldLeft', t);
  }
  function tick() {
    paint();
    if (!quiet) return;
    // a tab in the background or a computer that sleeps does not count as silence
    const t = now();
    quiet.gone += Math.min(t - quiet.last, 4 * TICK_MS) / 1000;
    quiet.last = t;
    if (quiet.gone < quiet.sec) return;
    const then = quiet.then;
    quiet = null;
    then();
  }
  function run(p) {
    part = Object.assign({ late: false, t0: now(), key: '', size: 0, sec: null, text: '' }, p);
    clearInterval(timer);
    timer = setInterval(tick, TICK_MS);
  }
  /** Ends the part that runs. Only a finished part says something about the pace. */
  function end(finished) {
    if (part && finished && part.key && part.size > 0) pace[part.key] = (now() - part.t0) / 1000 / part.size;
    part = null;
    quiet = null;
    clearInterval(timer);
    const b = box();
    if (b) {
      b.hidden = true;
      b.replaceChildren();
    }
    body.classList.remove('is-loading', 'is-late', 'is-late-off');
  }

  const line = (id, cls, v) => {
    const n = node(cls, v);
    if (id) n.id = id;
    return n;
  };
  /** A button of the panel. The panel goes first, so the app finds a page with no load. */
  function button(id, what, then) {
    const n = doc.createElement('button');
    n.id = id;
    n.type = 'button';
    n.className = 'dx-btn';
    n.textContent = what;
    n.addEventListener('click', () => {
      stop();
      then();
    });
    return n;
  }

  function ask(o) {
    end(false);
    const b = box();
    if (!b) return o.go(); // a page with no panel cannot ask
    const yes = button('ldYes', o.yes, o.go);
    b.replaceChildren(node('card ld-main', line('', 'ld-t', o.title), line('', 'ld-s ld-ask', o.text), node('ld-two', yes, button('ldNo', o.no, o.stop))));
    b.hidden = false;
    body.classList.add('is-loading');
    tell(o.title + '. ' + o.text);
    yes.focus();
  }

  function outline(o) {
    const b = box();
    if (!b) return;
    const bar = () => node('ov-tile ld-tile', doc.createElement('u'), doc.createElement('u'), doc.createElement('u'));
    const card = () => node('card ld-c', node('ld-wait'));
    const ring = node('ld-ring', node('ld-spin'), doc.createElement('b'));
    ring.id = 'ldRing';
    ring.setAttribute('aria-hidden', 'true');
    ring.lastChild.id = 'ldAt';
    const main = node('card ld-main', ring, line('', 'ld-t', o.title), line('ldStep', 'ld-s', ''), line('ldLeft', 'ld-s', ''), line('', 'ld-s', 'All of it runs on this device.'));
    if (o.stop) main.append(button('ldStop', 'Stop', o.stop));
    b.replaceChildren(node('ov-tiles ld-sk', bar(), bar(), bar(), bar(), bar()), main, node('ov-panels ld-sk', card(), card(), card()));
    b.hidden = false;
  }

  let steps = 0;
  function start(o) {
    end(false);
    steps = o.steps;
    outline(o);
    body.classList.add('is-loading');
    if (!body.classList.contains('has-data')) window.scrollTo(0, 0);
    run({ key: o.key, size: o.size });
    tell(o.title);
  }
  function step(at, what, sec) {
    if (!part || part.late) return;
    if (sec > 0) part.sec = sec;
    const ring = doc.getElementById('ldRing');
    if (ring) ring.style.setProperty('--ld-p', String((100 * at) / steps));
    text('ldAt', `${at} / ${steps}`);
    text('ldStep', `Step ${at} of ${steps}: ${what}`);
    paint();
  }
  function late(o) {
    end(!(part && part.late)); // a waiting part that starts again did not finish
    run(Object.assign({}, o, { late: true }));
    body.classList.add('is-late');
    paint();
    tell(o.text);
  }
  function done() {
    end(true);
    tell('Ready');
  }
  function fail(why) {
    const was = part && part.late;
    end(false);
    tell(why);
    if (!was) return;
    say(why);
    body.classList.add('is-late-off');
  }
  function stop() {
    end(false);
    tell('');
  }
  function watch(sec, then) {
    quiet = { sec, gone: 0, last: now(), then };
  }

  window.DexLoad = { ask, start, step, late, done, fail, stop, watch, left, need };
})();
