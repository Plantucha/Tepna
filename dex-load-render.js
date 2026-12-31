/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * DEX LOAD — window.DexLoad, one for all apps, and it names none of them. Its style is `dex-load.css`.
 *
 * A load has two parts. In the first one no figure is ready, and the page shows an outline with a ring. In the
 * second one the first figures stand on the page, and each part that still waits turns a ring of its own.
 *
 *   ask({ title, text, yes, no, go, stop })   a question before a very large load: two buttons, and nothing runs
 *   start({ title, steps, key, size, stop, since })  the outline, the ring and `body.is-loading`. `since` is the
 *                                        moment the work began, for a panel that is drawn again. With `stop`, a button
 *                                        ends the load: the panel goes first, then the app is called
 *   step(at, text, sec)                  the step that runs now, and the seconds of the whole load if the app knows
 *   facts(lines)                         what is known already, as lines of text under the ring
 *   late({ text, key, size, sec })       the first figures are ready: `body.is-late` and a ring on each `[data-late]`
 *   done()                               all of it is ready
 *   fail(text)                           the reason stands in the place of each ring, until the next load
 *   stop()                               the load is gone: a refused file, or Clear. A question goes with it
 *   watch(sec, then)                     calls `then` one time after `sec` seconds with no new call of `watch`
 *
 * FOR AN APP THAT DOES ITS WORK IN ONE PIECE, in less than a second for a usual file:
 *   large({ mb, limit, sec, go, stop })  calls `go`, and asks first when `mb` is above `limit`. `sec` is what the app
 *                                        measured for this amount. `more` takes the place of the last sentence
 *   quick(at, text, o, sec)              the step that runs now. It opens the panel with `start(o)` when none is open,
 *                                        and `o.steps` can grow during the load
 *   soon(then)                           calls `then` when the panel stands on the screen
 *   over(good)                           `done` or `stop`. A question that waits stays through these three calls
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

  /** How full the ring is. With a pace it follows the time and stops short of full; without one it follows the steps. */
  function fill(p, goneSec) {
    const all = need(p);
    return Math.round(all == null ? (100 * (p.at - 0.5)) / steps : Math.min(97, (100 * goneSec) / all));
  }
  function paint() {
    if (!part) return;
    const gone = (now() - part.t0) / 1000,
      t = leftText(left(part, gone));
    if (part.late) {
      say(t || part.text);
      return;
    }
    text('ldLeft', t);
    const ring = doc.getElementById('ldRing');
    if (ring && part.at) ring.style.setProperty('--ld-p', String(fill(part, gone)));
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
    const main = node(
      'card ld-main',
      ring,
      line('', 'ld-t', o.title),
      line('ldStep', 'ld-s', ''),
      line('ldLeft', 'ld-s', ''),
      line('ldFacts', 'ld-s ld-facts', ''),
      line('', 'ld-s', 'All of it runs on this device.')
    );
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
    run(Object.assign({ key: o.key, size: o.size }, o.since > 0 ? { t0: o.since } : null));
    tell(o.title);
  }
  function step(at, what, sec) {
    if (!part || part.late) return;
    if (sec > 0) part.sec = sec;
    part.at = at;
    text('ldAt', `${at} / ${steps}`);
    text('ldStep', `Step ${at} of ${steps}: ${what}`);
    paint();
  }
  function facts(lines) {
    const n = doc.getElementById('ldFacts');
    if (n) n.replaceChildren(...lines.map((v) => line('', '', v)));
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
    const q = { sec, gone: 0, last: now(), then };
    if (under) under.quiet = q;
    else quiet = q;
  }

  let asks = null; // the large files that wait for an answer
  let under = null; // the load that runs behind the question: { at, what, o, sec, quiet }
  let shown = null; // the last step of `quick`, in the same form
  function large(o) {
    if (!(o.mb > o.limit)) return o.go();
    const was = asks;
    if (part && shown) under = Object.assign(shown, { quiet, since: part.t0 });
    const end = (then) => () => {
      const u = under;
      asks = under = null;
      then();
      if (!u || part || waits()) return;
      // the load behind the question gets its ring and its limit of silence back
      quick(u.at, u.what, Object.assign({}, u.o, { since: u.since }), u.sec);
      if (u.quiet) watch(u.quiet.sec, u.quiet.then);
    };
    asks = o;
    ask({
      title: 'These files are very large',
      text: `They hold ${Math.round(o.mb)} MB. The work can need more than ${Math.round(o.sec)} seconds and much memory. ${o.more || 'The page gives no answer while it works.'}`,
      yes: 'Read the files',
      no: 'Do not read them',
      go: end(o.go),
      stop: end(o.stop)
    });
    if (was) was.stop(); // the second question takes the place of the first, and the first files are named
  }
  const waits = () => !!doc.getElementById('ldYes');
  function quick(at, what, o, sec) {
    if (waits()) {
      // a load that began behind the question waits for its ring too
      if (!under) under = { quiet: null, since: o.since > 0 ? o.since : now() };
      Object.assign(under, { at, what, o, sec });
      return;
    }
    if (!part) start(o);
    steps = o.steps;
    if (o.size > 0) part.size = o.size; // a file that joins makes the load larger
    shown = { at, what, o, sec };
    step(at, what, sec);
  }
  /** The app drops all of its work. The load behind a question goes too, so no answer brings its ring back. */
  function clear() {
    under = asks = shown = null;
    stop();
  }
  function over(good) {
    under = null;
    if (waits()) return;
    if (good) done();
    else stop();
  }
  /* Work in one piece stops the page, so a panel that is not painted before it never shows. A hidden page paints
     nothing, and the second timer then does the call. */
  function soon(then) {
    let went = false;
    const go = () => {
      if (!went) then();
      went = true;
    };
    requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 200);
  }

  window.DexLoad = { large, quick, soon, over, ask, start, step, facts, late, done, fail, stop: clear, watch, left, need };
})();
