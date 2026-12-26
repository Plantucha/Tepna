/*
 * mask-leak-night.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * THIS NIGHT'S MASK LEAKS AND THE OXYGEN — briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §2b, one night at a time.
 *
 * The CPAP machine stores the mask leak every 2 s. The ring stores SpO2 each second. A stretch is a leak above the
 * large-leak limit of CPAPDex (24 L/min) for at least 60 s; two of them join across a gap under 10 s. For each stretch
 * the page takes the mean SpO2 inside it less the mean SpO2 in the 5 min on each side of it.
 *
 * THREE FACTS SHAPE THE WINDOWS:
 *  · The finger follows the lung late, so both windows of a stretch start 20 s after the leak itself.
 *  · A second counts only while the machine recorded. With the mask off the person is often awake.
 *  · The 5 min beside a stretch can hold another one. Those seconds do not count as "beside".
 *
 * THE CLOCK OF THE CPAP HAS TWO TERMS, the measured offset and the time zone of the host. The shipped reader
 * `CpapDsp.clockAlignment` gives both as one shift. A night without it gets a refusal, because an unknown clock would
 * give a flat answer that reads as "the leak did nothing".
 *
 * Chance, the chart and the tables come from `night-windows.js`.
 */
(function (root) {
  'use strict';
  var LIMIT = 24; // L/min, the large-leak limit of CPAPDex
  var LONG = 60; // s
  var JOIN = 10; // s
  var DELAY = 20; // s from the lung to the finger
  var BESIDE = 300; // s on each side of a stretch
  var BESIDE_MIN = 60; // s of SpO2 that the two sides must hold together
  var COVER = 0.6; // the share of a stretch that must hold SpO2
  var BIN = 30; // s
  var PARTS = 3; // the stretch itself is drawn in thirds, because stretches differ in length
  var MIN_STRETCHES = 3;
  var MIN_MINUTES = 10;
  var SPO2_LO = 50;
  var SPO2_HI = 100;

  var N = root.NightWindows;
  var mean = N.mean,
    has = N.has,
    pick = N.pick,
    esc = N.esc,
    clock = N.clock,
    cell = N.cell,
    row = N.row,
    none = N.none;

  /* ── files ─────────────────────────────────────────────────────────────────────────────────────── */
  function classify(name) {
    var base = String(name || '')
      .split('/')
      .pop();
    if (/_PLD\.edf$/i.test(base)) return 'leak';
    if (/^Tepna_CPAPCLOCK\.json$/.test(base)) return 'clock';
    if (/^Wellue_O2Ring-S_.*_SPO2\.csv$/.test(base)) return 'oxygen';
    return null;
  }
  /* One ring file → the seconds that hold a valid SpO2. The ring writes no row while the finger is out, and a value
     outside 50 to 100 is its code for "no reading". */
  function parseOxygen(text) {
    var out = [];
    String(text || '')
      .split('\n')
      .forEach(function (ln) {
        var c = ln.split(',');
        if (c.length < 2 || c[1].trim() === '') return;
        var t = root.DexClock.parseTimestamp(c[0], { preferDMY: true }),
          v = Number(c[1]);
        if (t && v >= SPO2_LO && v <= SPO2_HI) out.push({ tMs: t.tMs, v: v });
      });
    return out;
  }

  /* The leak of the night in L/min on the clock of the capture-host → `{ runs, clock, reason }`. */
  function leakRuns(recs, companions) {
    var got = N.machineRuns(recs, companions, 'Leak'),
      files = {},
      runs = [];
    got.runs.forEach(function (r) {
      var lpm = r.ch.fs ? root.CpapDsp.leakToLpm(r.ch) : null;
      var f = has(files, r.file) ? files[r.file] : (files[r.file] = { runs: [], unit: true, some: false });
      if (lpm === null) f.unit = false;
      else {
        f.some = f.some || lpm.some(Number.isFinite);
        f.runs.push({ t0: r.t0, step: 1 / r.ch.fs, lpm: lpm });
      }
    });
    // a file with no unit, or with no sample that is a number, measured no leak: it is not a file with no high leak
    Object.keys(files).forEach(function (k) {
      var f = files[k];
      if (!f.unit) N.leave(got.left, 'no-leak-unit');
      else if (!f.some) N.leave(got.left, 'no-leak-sample');
      else runs = runs.concat(f.runs);
    });
    runs.sort(function (x, y) {
      return x.t0 - y.t0;
    });
    // with no run at all, the reason is the one of the file that came nearest to an answer
    var reason = ['no-leak-sample', 'no-leak-unit', 'record-time-unreadable', 'no-cpap-clock'].find(function (k) {
      return has(got.left, k);
    });
    return { runs: runs, clock: got.clock, left: got.left, reason: runs.length ? null : reason || 'no-leak-file' };
  }
  // one run → its stretches, in seconds from the start of the run; an absent sample ends a stretch
  function stretchesOf(run) {
    var out = [],
      from = null,
      last = null,
      top = null;
    function end() {
      if (from !== null && (last - from + 1) * run.step >= LONG) out.push({ from: from * run.step, to: (last + 1) * run.step, top: top });
      from = null;
      top = null;
    }
    for (var i = 0; i < run.lpm.length; i++) {
      var v = run.lpm[i];
      if (!(v >= 0)) end();
      else if (v > LIMIT) {
        if (from !== null && (i - last - 1) * run.step >= JOIN) end();
        if (from === null) from = i;
        top = top === null ? v : Math.max(top, v);
        last = i;
      }
    }
    end();
    return out;
  }

  /* The night on one axis of whole seconds: SpO2 where the machine recorded and the ring read, else null. */
  function nightOf(runs, oxygen) {
    var t0 = Math.floor(runs[0].t0 / 1000),
      t1 = t0;
    runs.forEach(function (r) {
      t1 = Math.max(t1, Math.ceil(r.t0 / 1000 + r.lpm.length * r.step));
    });
    var s = { t0: t0, span: t1 - t0, on: new Uint8Array(t1 - t0), spo2: new Array(t1 - t0).fill(null), stretches: [], leakSec: 0 };
    runs.forEach(function (r) {
      var base = r.t0 / 1000 - t0;
      for (var i = 0; i < r.lpm.length; i++) {
        if (!(r.lpm[i] >= 0)) continue;
        s.leakSec += r.step;
        for (var k = Math.floor(base + i * r.step); k < base + (i + 1) * r.step; k++) s.on[k] = 1;
      }
      stretchesOf(r).forEach(function (x) {
        s.stretches.push({ from: Math.round(base + x.from), to: Math.round(base + x.to), top: x.top });
      });
    });
    oxygen.forEach(function (o) {
      var k = Math.floor(o.tMs / 1000) - t0;
      if (k >= 0 && k < s.span && s.on[k]) s.spo2[k] = o.v;
    });
    s.stretches.sort(function (x, y) {
      return x.from - y.from;
    });
    s.high = new Uint8Array(s.span);
    s.stretches.forEach(function (x) {
      s.high.fill(1, Math.max(0, x.from), x.to);
    });
    return s;
  }

  /* ── one stretch ───────────────────────────────────────────────────────────────────────────────── */
  /* The SpO2 values of the seconds [a, b). With `moved` set, a second that a stretch covers does not count; `moved` is
     the shift of the whole set, so a moved stretch sees the set that moved with it. */
  function values(s, a, b, moved) {
    var out = [];
    for (var i = Math.max(0, a); i < Math.min(s.span, b); i++) {
      if (s.spo2[i] === null) continue;
      if (moved !== undefined && s.high[N.wrap(i - moved, 0, s.span)]) continue;
      out.push(s.spo2[i]);
    }
    return out;
  }
  function besides(s, a, b, moved) {
    return values(s, a + DELAY - BESIDE, a + DELAY, moved).concat(values(s, b + DELAY, b + DELAY + BESIDE, moved));
  }
  // why `around` gives nothing for a stretch: the SpO2 in it, the SpO2 beside it, or other leaks that take that time
  function lacks(s, a, b) {
    if (values(s, a + DELAY, b + DELAY).length < COVER * (b - a)) return 'too-little-oxygen-inside';
    return besides(s, a, b).length < BESIDE_MIN ? 'too-little-oxygen-beside' : 'other-leaks-beside';
  }
  function around(s, a, b, moved) {
    var inside = values(s, a + DELAY, b + DELAY),
      beside = besides(s, a, b, moved);
    if (inside.length < COVER * (b - a) || beside.length < BESIDE_MIN) return null;
    return { inside: mean(inside), beside: mean(beside), by: mean(inside) - mean(beside), sec: inside.length, low: Math.min.apply(null, inside) };
  }
  var SIDE = BESIDE / BIN;
  // the profile keeps the time of the leak, so that the reader sees the delay of the finger
  function profile(s, a, b, moved, level) {
    var out = [],
      k;
    for (k = -SIDE; k < 0; k++) out.push(values(s, a + k * BIN, a + (k + 1) * BIN, moved));
    for (k = 0; k < PARTS; k++) out.push(values(s, Math.round(a + ((b - a) * k) / PARTS), Math.round(a + ((b - a) * (k + 1)) / PARTS)));
    for (k = 0; k < SIDE; k++) out.push(values(s, b + k * BIN, b + (k + 1) * BIN, moved));
    return out.map(function (v) {
      return v.length ? mean(v) - level : null;
    });
  }
  // every stretch at one shift round the record → the mean change and the mean profile
  function pass(s, used, shift) {
    var got = [];
    used.forEach(function (x) {
      var a = N.wrap(x.from + shift, 0, s.span),
        b = a + x.to - x.from;
      var r = around(s, a, b, shift);
      if (r) got.push({ by: r.by, p: profile(s, a, b, shift, r.beside) });
    });
    return { n: got.length, by: mean(got.map(pick('by'))), profile: N.meanProfile(got.map(pick('p')), 2 * SIDE + PARTS) };
  }

  /* ── the night ─────────────────────────────────────────────────────────────────────────────────── */
  function analyse(recs, companions, oxygen) {
    var got = leakRuns(recs, companions);
    var out = {
      reason: got.reason,
      clock: got.clock,
      left: got.left,
      stretches: [],
      used: [],
      excluded: {},
      placements: null,
      leakSec: null,
      highSec: null,
      usedSec: null,
      change: null,
      profile: null,
      t0Ms: null,
      t1Ms: null
    };
    if (out.reason) return out;
    var s = nightOf(got.runs, oxygen);
    out.t0Ms = s.t0 * 1000;
    out.t1Ms = (s.t0 + s.span) * 1000;
    out.leakSec = s.leakSec;
    out.stretches = s.stretches;
    out.highSec = s.stretches.reduce(function (n, x) {
      return n + x.to - x.from;
    }, 0);
    if (!s.stretches.length) out.reason = 'no-long-leak';
    else if (!oxygen.length) out.reason = 'no-oxygen';
    s.stretches.forEach(function (x) {
      x.startMs = (s.t0 + x.from) * 1000;
      var r = around(s, x.from, x.to, 0);
      if (r) Object.assign(x, r);
      else {
        x.reason = lacks(s, x.from, x.to);
        N.leave(out.excluded, x.reason);
      }
    });
    if (out.reason) return out;
    out.used = s.stretches.filter(function (x) {
      return !x.reason;
    });
    out.usedSec = out.used.reduce(function (n, x) {
      return n + x.sec;
    }, 0);
    if (out.used.length < MIN_STRETCHES || out.usedSec < MIN_MINUTES * 60) {
      out.reason = 'too-little-leak-with-oxygen';
      return out;
    }
    var own = pass(s, out.used, 0);
    var moved = N.placements(s.span, out.used.length, MIN_STRETCHES, function (shift) {
      return pass(s, out.used, Math.round(shift));
    });
    var bins = own.profile.length;
    out.placements = moved.length;
    out.profile = { own: own.profile, lo: N.band(moved.map(pick('profile')), bins, 0.05), hi: N.band(moved.map(pick('profile')), bins, 0.95) };
    if (moved.length < N.MIN_SHIFTS) out.reason = 'too-few-comparisons';
    else out.change = N.against(own.by, moved.map(pick('by')));
    return out;
  }

  /* One verdict for the night (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §3). A night that lacks an input examined
     nothing, and a night with too little leak or too few placements could not have answered. */
  function verdictOf(r) {
    var few = r.reason === 'too-little-leak-with-oxygen' || r.reason === 'too-few-comparisons';
    var c = r.change,
      pass = !!c && c.resolved;
    var used = c || few ? r.used.length : 0;
    return root.Verdict.make({
      gate: 'mask-leak-night',
      status: pass ? 'PASS' : c ? 'FAIL' : few ? 'UNDERPOWERED' : 'NOT_RUN',
      scope: 'internal',
      population: { checked: used, eligible: r.stretches.length, excluded: r.stretches.length - used },
      criterion: { name: 'share_of_other_placements_that_go_as_far', threshold: N.ALPHA, unit: 'share', direction: 'lte' },
      result: c ? { p: c.p, spo2Points: c.value, needPoints: c.need, placements: c.shifts, minutesUsed: r.usedSec / 60 } : null,
      evidence: ['mask-leak-night.js', 'leak files, clock file and ring SpO2 of the night'],
      reason: pass ? null : c ? 'no change of SpO2 is above chance in this night' : why(r),
      producedBy: { tool: 'mask-leak-night.js', commit: null, commitReason: 'a page in a browser has no checkout' }
    });
  }

  /* ── the page ──────────────────────────────────────────────────────────────────────────────────── */
  var EV = {
    leak: ['measured', 'the mask leak that the CPAP machine stored every 2 s, moved to the host clock with the measured offset of the machine'],
    oxygen: ['measured', 'SpO2 as the ring gave it each second'],
    change: ['experimental', 'mean SpO2 inside the stretches less the 5 min on each side, judged against the same stretches moved round the same night']
  };
  var WHY = {
    'no-leak-file': 'None of these files holds the mask leak of the CPAP card (…_PLD.edf).',
    'no-cpap-clock': 'The clock of the CPAP machine is not known for this night, so a leak cannot be placed on the SpO2.',
    'no-leak-unit': 'The card does not state the unit of the leak, so the limit in L/min cannot be applied.',
    'no-leak-sample': 'The leak channel of the card holds no sample that is a number, so the leak was not measured.',
    'record-time-unreadable': 'The leak file has time gaps, and the start of a record in it cannot be read, so its samples have no time.',
    'no-long-leak': 'The leak did not stay above ' + LIMIT + ' L/min for ' + LONG + ' s at any time in this night, so there is nothing to look at.',
    'no-oxygen': 'There is no SpO2 from the ring in these files (Wellue_O2Ring-S_…_SPO2.csv).',
    'too-little-leak-with-oxygen': 'An answer needs at least ' + MIN_STRETCHES + ' stretches of high leak that the ring covers, and ' + MIN_MINUTES + ' min of them together.'
  };
  // why a file of the machine is not in the figures, beside the reasons of `night-windows.js`
  var LEFT_OUT = { 'no-leak-unit': 'leak channel with no unit', 'no-leak-sample': 'leak channel with no sample that is a number' };
  // why one stretch has no figure
  var STRETCH_WHY = {
    'too-little-oxygen-inside': 'too little SpO₂ in this stretch',
    'too-little-oxygen-beside': 'too little SpO₂ beside this stretch',
    'other-leaks-beside': 'other high leaks take the time beside this stretch'
  };
  function why(r) {
    if (r.reason === 'too-few-comparisons') return N.fewPlacements(r.placements);
    if (r.reason === 'too-little-leak-with-oxygen') return WHY[r.reason] + ' This night has ' + r.used.length + ', and ' + minutes(r.usedSec) + '.';
    return WHY[r.reason];
  }
  var badge = N.badgeOf(EV);
  function points(x) {
    return N.signed(x, 2) + ' points';
  }
  function minutes(sec) {
    return (sec / 60).toFixed(sec < 600 ? 1 : 0) + ' min';
  }
  function tiles(r) {
    var left = r.stretches.length - r.used.length,
      c = r.change;
    var html =
      N.tile(badge('leak'), 'High leak', minutes(r.highSec), r.stretches.length + ' stretches above ' + LIMIT + ' L/min, in ' + (r.leakSec / 3600).toFixed(1) + ' h with the mask on') +
      N.tile(
        badge('oxygen'),
        'Stretches used',
        r.used.length + ' of ' + r.stretches.length,
        left ? left + ' left out, with the reason in the list below' : 'each has SpO₂ for at least ' + 100 * COVER + ' % of its length, and for ' + BESIDE_MIN + ' s or more beside it'
      );
    if (!c) return html + '<div class="fn-card nw-tile">' + none(why(r)) + '</div>';
    return (
      html +
      N.tile(
        badge('change'),
        'SpO₂ during high leak',
        points(c.value),
        c.resolved
          ? 'more than chance: ' + Math.round(c.p * (c.shifts + 1) - 1) + ' of ' + c.shifts + ' other placements of these stretches go as far'
          : 'not more than chance: this night resolves a change of ' + c.need.toFixed(2) + ' points or more'
      )
    );
  }
  function reading(r) {
    if (!r.change) return '';
    var c = r.change;
    return (
      '<p class="nw-note">' +
      esc(
        !c.resolved
          ? 'This night shows no change of SpO₂ during high leak that chance cannot give.'
          : c.value < 0
            ? 'SpO₂ is lower during high leak than beside it. A leak can lower the pressure in the mask. A change of posture or an arousal can also cause the leak and the fall together.'
            : 'SpO₂ is higher during high leak than beside it. An arousal can open the airway and move the mask, and that gives both together. These two signals alone do not say which came first.'
      ) +
      '</p>'
    );
  }
  function chart(r, width) {
    return N.chart(
      {
        own: r.profile.own,
        lo: r.profile.lo,
        hi: r.profile.hi,
        from: SIDE,
        to: SIDE + PARTS,
        ticks: [
          [0, '−5 min'],
          [4, '−3'],
          [8, '−1'],
          [SIDE + PARTS + 2, '+1'],
          [SIDE + PARTS + 6, '+3'],
          [SIDE + PARTS + 10, '+5 min']
        ],
        least: 0.5,
        pad: 0.2,
        label: 'high leak',
        aria: 'Mean SpO2 around the stretches of high leak, as a change from the level beside them',
        inside: 'the stretch, in thirds of its length',
        line: 'mean over ' + r.used.length + ' stretches'
      },
      width
    );
  }
  var ROWS = 60;
  function stretchTable(r) {
    var one = function (v) {
      return v.toFixed(1);
    };
    return (
      N.table(
        [
          'start',
          badge('leak') + ' length',
          badge('leak') + ' highest leak (L/min)',
          badge('oxygen') + ' SpO₂ beside (%)',
          badge('oxygen') + ' SpO₂ during (%)',
          badge('oxygen') + ' lowest during (%)',
          badge('change') + ' change (points)',
          ''
        ],
        r.stretches.slice(0, ROWS).map(function (x) {
          return row([
            clock(x.startMs),
            minutes(x.to - x.from),
            x.top.toFixed(0),
            cell(x.beside, one),
            cell(x.inside, one),
            cell(x.low, function (v) {
              return v.toFixed(0);
            }),
            cell(x.by, function (v) {
              return N.signed(v, 1);
            }),
            x.reason ? '<span class="nw-why">' + esc(STRETCH_WHY[x.reason]) + '</span>' : ''
          ]);
        })
      ) + (r.stretches.length > ROWS ? none(r.stretches.length - ROWS + ' more stretches are not listed. The figures above use them.') : '')
    );
  }
  function render(doc, r) {
    var put = function (id, html) {
      doc.getElementById(id).innerHTML = html;
    };
    var show = function (id, on) {
      doc.getElementById(id).hidden = !on;
    };
    show('result', true);
    doc.getElementById('verdict').textContent = JSON.stringify(verdictOf(r), null, 1);
    // when no file gave a run, the reason of the night already says why
    var left = r.t0Ms === null ? '' : N.leftNote(r.left, badge('leak'), LEFT_OUT);
    put(
      'tiles',
      r.used.length ? tiles(r) + (left ? '<div class="fn-card nw-tile">' + left + '</div>' : '') : '<div class="fn-card">' + none(why(r)) + left + N.clockNote(r.clock, badge('leak')) + '</div>'
    );
    show('cChart', !!r.profile);
    show('cStretches', r.stretches.length > 0);
    N.nightTag(doc, r, 'mask on');
    if (r.stretches.length) put('stretches', stretchTable(r) + N.clockNote(r.clock, badge('leak')));
    if (!r.profile) return;
    put('chartBadge', badge('change') + ' Change from the SpO₂ in the 5 min on each side of a stretch');
    put('chart', chart(r, doc.getElementById('chart').clientWidth));
    put('reading', reading(r));
  }

  function run(doc, files) {
    var recs = [],
      companions = [],
      oxygen = [];
    return N.readAll(
      files,
      classify,
      {
        leak: function (body) {
          recs.push(root.CpapEdf.readEDF(body));
        },
        clock: function (body, name) {
          companions.push(N.clockFile(body, name));
        },
        oxygen: function (body) {
          oxygen = oxygen.concat(parseOxygen(body));
        }
      },
      { leak: 'a leak file', clock: 'the clock file', oxygen: 'a ring file' }
    ).then(function (said) {
      var r = analyse(recs, companions, oxygen);
      render(doc, r);
      doc.getElementById('status').textContent = said;
      return r;
    });
  }
  N.onFiles(run);

  var api = {
    LIMIT: LIMIT,
    classify: classify,
    parseOxygen: parseOxygen,
    leakRuns: leakRuns,
    stretchesOf: stretchesOf,
    analyse: analyse,
    verdictOf: verdictOf,
    render: render,
    run: run
  };
  root.MaskLeakNight = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
