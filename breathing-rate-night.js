/*
 * breathing-rate-night.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * DOES THE CHEST STRAP BREATHE WITH THE MACHINE? — one night (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §2a).
 *
 * The chest strap stores the acceleration of the chest, and `MOTIONDSP.respiratoryRate` turns it into one breathing
 * rate per 60 s, every 30 s. The CPAP machine stores the airflow, and each breath starts where that flow turns
 * positive (`RespAccAnalysis.detectBreaths`). This page gives both the same 60 s and compares them.
 *
 * FOUR FACTS SHAPE THE ANSWER:
 *  · A sleeper breathes at a nearly constant rate, so a fixed number is also close. The strap has to come closer to the
 *    flow of its own minute than to the flow of other minutes of the same night. `night-windows.js` moves the strap
 *    round the night for that.
 *  · Both signals go on the clock of the capture-host. The strap has the host stamp of each row, and the machine gets
 *    its shift from `CpapDsp.clockAlignment`. A night without that shift gets a refusal.
 *  · The strap writes 200 rows a second, about 400 MB in a night, and one string cannot hold the longest file. The
 *    page reads a file in pieces and averages the rows to about 25 a second, the rate that the estimator met first.
 *  · A window counts only while the machine recorded through all of it and the strap gave a rate. The strap may say
 *    "no rate", and the page counts those windows.
 */
(function (root) {
  'use strict';
  var WIN = 60000; // ms, the window of the estimator
  var HOP = 30000; // ms, its step
  var BREATHS = 4; // breaths that a window of flow must hold, as in `RespAccAnalysis.referenceEpochs`
  var LIMIT = 2; // br/min: the mean difference up to which the strap can stand in for the flow
  var MIN_WINDOWS = 120; // one hour
  var THIN_MS = 40; // ms between two averaged rows
  var PIECE = 16 << 20; // bytes
  var BACK = 5000; // ms that a host stamp may step back before the night has two clocks

  var N = root.NightWindows,
    A = root.RespAccAnalysis,
    M = root.MOTIONDSP;
  var mean = N.mean,
    median = A.median,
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
    if (/_BRP\.edf$/i.test(base)) return 'flow';
    if (/^Tepna_CPAPCLOCK\.json$/.test(base)) return 'clock';
    if (/^Polar_H10_.*_ACCRUNS\.txt$/.test(base)) return 'blanks';
    if (/^Polar_H10_.*_ACCSEAMS\.txt$/.test(base)) return 'seams';
    if (/^Polar_H10_.*_ACC\.txt$/.test(base)) return 'chest';
    return null;
  }
  // the validity files come first, because the rows of a strap file need the blank spans beside it
  var ORDER = ['flow', 'clock', 'blanks', 'seams', 'chest'];
  function inOrder(files) {
    return files.slice().sort(function (x, y) {
      return ORDER.indexOf(classify(x.name)) - ORDER.indexOf(classify(y.name));
    });
  }
  // a seam file holds one row per step of a clock, below a header and comments
  function seamCount(text) {
    return String(text || '')
      .split('\n')
      .filter(function (ln) {
        return /^\d{4}-/.test(ln);
      }).length;
  }

  /* Averages the rows of one strap file. `add(rows)` takes the parsed rows of one piece, and `end()` gives
     `{ rows, back }`. A row inside a blank span does not count, and a gap ends an average, so the hole stays a hole. */
  function thinner() {
    var size = null,
      step = null,
      out = [],
      back = false,
      g = null,
      last = null;
    function close() {
      if (g && (!out.length || g.t / g.n > out[out.length - 1].tMs)) out.push({ tMs: g.t / g.n, x: g.x / g.n, y: g.y / g.n, z: g.z / g.n });
      g = null;
    }
    function add(rows) {
      var spans = (rows._blankSpans || []).slice().sort(function (p, q) {
          return p.t0Ms - q.t0Ms;
        }),
        s = 0,
        until = -Infinity;
      if (size === null) {
        // the mean spacing of the first rows, with each hole left out: one hole would pass for a slow sensor
        var d = [];
        for (var i = 1; i < Math.min(rows.length, 4000); i++) {
          var gap = rows[i].tMs !== null && rows[i - 1].tMs !== null ? rows[i].tMs - rows[i - 1].tMs : null;
          if (gap !== null && gap >= 0 && gap <= 1000) d.push(gap);
        }
        step = d.length ? mean(d) : THIN_MS;
        size = Math.max(1, Math.round(THIN_MS / Math.max(step, 1)));
      }
      rows.forEach(function (r) {
        if (r.tMs === null) return;
        if (last !== null && r.tMs < last - BACK) back = true;
        while (s < spans.length && spans[s].t0Ms <= r.tMs) until = Math.max(until, spans[s++].t1Ms);
        if (g && (g.n === size || r.tMs - last > 4 * step)) close();
        last = r.tMs;
        if (r.tMs <= until) return close();
        if (!g) g = { n: 0, t: 0, x: 0, y: 0, z: 0 };
        g.n++;
        g.t += r.tMs;
        g.x += r.x;
        g.y += r.y;
        g.z += r.z;
      });
    }
    return {
      add: add,
      end: function () {
        close();
        return { rows: out, back: back };
      }
    };
  }
  /* One strap file, piece by piece → `thinner().end()` or a promise of it. A piece ends at the end of a line. */
  function readChest(file, blanks, size) {
    var thin = thinner(),
      step = size || PIECE,
      head = '',
      rest = '';
    function piece(at) {
      if (at >= file.size) {
        if (rest) thin.add(M.parseSensorXYZ(head + rest, { runsText: blanks }));
        return thin.end();
      }
      return file
        .slice(at, at + step)
        .text()
        .then(function (text) {
          var all = rest + text;
          if (!head) head = all.slice(0, all.indexOf('\n') + 1);
          else all = head + all;
          var cut = all.lastIndexOf('\n') + 1;
          rest = all.slice(cut);
          if (cut > head.length) thin.add(M.parseSensorXYZ(all.slice(0, cut), { runsText: blanks }));
          return piece(at + step);
        });
    }
    return piece(0);
  }

  /* ── the two rates ─────────────────────────────────────────────────────────────────────────────── */
  // the breaths of each run of flow, as host times
  function breathsOf(runs) {
    return runs.map(function (r) {
      return {
        from: r.t0,
        to: r.t0 + (r.ch.data.length / r.ch.fs) * 1000,
        on: A.detectBreaths(r.ch.data, r.ch.fs).map(function (sec) {
          return r.t0 + sec * 1000;
        }),
        at: 0
      };
    });
  }
  /* The flow of the window [a, a + WIN) → `{ rate, count }` from the middle breath and from the number of breaths, or
     null where the machine did not record all of it. Windows come in order of time, so each run remembers its place. */
  function flowRate(runs, a) {
    var r = runs.find(function (x) {
      return x.from <= a && x.to >= a + WIN;
    });
    if (!r) return null;
    while (r.at > 0 && r.on[r.at - 1] > a - WIN) r.at--;
    while (r.at < r.on.length && r.on[r.at] <= a - WIN) r.at++;
    var per = [];
    for (var i = r.at + 1; i < r.on.length; i++) {
      var mid = (r.on[i] + r.on[i - 1]) / 2;
      if (mid >= a + WIN) break;
      if (mid >= a) per.push((r.on[i] - r.on[i - 1]) / 1000);
    }
    return per.length < BREATHS ? { rate: null, count: null } : { rate: 60 / median(per), count: (per.length * 60000) / WIN };
  }

  /* ── the night ─────────────────────────────────────────────────────────────────────────────────── */
  // the mean distance of the strap from the flow, with the strap moved `by` windows round the night
  function apart(w, by) {
    var n = w.length,
      d = [];
    for (var i = 0; i < n; i++) {
      var s = w[N.wrap(i - by, 0, n)];
      if (w[i] && s && w[i].flow !== null && s.strap !== null) d.push(Math.abs(s.strap - w[i].flow));
    }
    return { n: d.length, by: mean(d) };
  }
  function analyse(recs, companions, chest, seams) {
    var got = N.machineRuns(recs, companions, 'Flow');
    var out = {
      reason: !got.found ? 'no-flow-file' : !got.runs.length ? 'no-cpap-clock' : !chest.length ? 'no-strap-file' : null,
      clock: got.clock,
      windows: [],
      used: [],
      eligible: 0,
      excluded: {},
      placements: null,
      agree: null,
      flowSelf: null,
      change: null,
      t0Ms: null,
      t1Ms: null
    };
    if (out.reason) return out;
    if (seams || chest.some(pick('back'))) {
      out.reason = 'clock-seam';
      return out;
    }
    var runs = breathsOf(got.runs),
      seen = {},
      why = null;
    out.t0Ms = runs[0].from;
    out.t1Ms = Math.max.apply(null, runs.map(pick('to')));
    chest.forEach(function (c) {
      var est = c.rows.length ? M.respiratoryRate(c.rows, c.rows[0].tMs, 'mg') : { reason: 'too-few-chest-rows', series: [] };
      why = why || est.reason || null;
      (est.series || []).forEach(function (s) {
        var f = flowRate(runs, s.tMs);
        if (!f) return;
        var k = Math.round((s.tMs - out.t0Ms) / HOP);
        if (seen[k] && seen[k].strap !== null) return;
        seen[k] = { k: k, tMs: s.tMs, strap: s.brpm, flow: f.rate, count: f.count, on: s.covered };
      });
    });
    out.windows = Object.keys(seen)
      .map(function (k) {
        return seen[k];
      })
      .sort(function (x, y) {
        return x.k - y.k;
      });
    out.windows.forEach(function (w) {
      var r = w.flow === null ? 'the-flow-holds-too-few-breaths' : !w.on ? 'the-strap-did-not-record' : w.strap === null ? 'the-strap-gives-no-rate' : null;
      if (r) out.excluded[r] = has(out.excluded, r) ? out.excluded[r] + 1 : 1;
      else out.used.push(w);
    });
    out.eligible = out.windows.length;
    if (!out.eligible) out.reason = why === 'no-respiratory-effort' ? 'strap-still' : 'no-shared-time';
    else if (out.used.length < MIN_WINDOWS) out.reason = 'too-few-windows';
    if (out.reason) return out;
    var flow = out.used.map(pick('flow'));
    out.agree = A.agreement(out.used.map(pick('strap')), flow);
    out.flowSelf = A.agreement(out.used.map(pick('count')), flow);
    var grid = new Array(out.windows[out.windows.length - 1].k + 1).fill(null);
    out.windows.forEach(function (w) {
      grid[w.k] = w;
    });
    var moved = N.placements(grid.length, out.used.length, MIN_WINDOWS, function (shift) {
      return apart(grid, Math.round(shift));
    });
    out.placements = moved.length;
    if (moved.length < N.MIN_SHIFTS) out.reason = 'too-few-comparisons';
    else out.change = N.against(out.agree.mae, moved.map(pick('by')));
    return out;
  }
  // closer than the other placements, and not farther
  function follows(r) {
    return !!r.change && r.change.resolved && r.change.value < r.change.chance;
  }

  /* One verdict for the night (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §3). Both halves must hold: the strap follows
     the flow, and its mean distance is at most LIMIT. A night that lacks an input examined nothing. */
  function verdictOf(r) {
    var few = r.reason === 'too-few-windows' || r.reason === 'too-few-comparisons';
    var c = r.change,
      pass = follows(r) && r.agree.mae <= LIMIT;
    var used = c || few ? r.used.length : 0;
    return root.Verdict.make({
      gate: 'breathing-rate-night',
      status: pass ? 'PASS' : c ? 'FAIL' : few ? 'UNDERPOWERED' : 'NOT_RUN',
      scope: 'internal',
      population: { checked: used, eligible: r.eligible, excluded: r.eligible - used },
      criterion: { name: 'mean_absolute_difference_of_a_strap_that_follows_the_flow', threshold: LIMIT, unit: 'br/min', direction: 'lte' },
      result: c ? { meanAbsDiff: r.agree.mae, bias: r.agree.bias, halfWidth95: r.agree.loa, chance: c.chance, p: c.p, pLimit: N.ALPHA, placements: c.shifts } : null,
      evidence: ['breathing-rate-night.js', 'flow files, clock file and chest acceleration of the night'],
      reason: pass ? null : c ? (follows(r) ? 'the mean difference is above the limit' : 'the strap does not follow the flow more closely than chance in this night') : why(r),
      producedBy: { tool: 'breathing-rate-night.js', commit: null, commitReason: 'a page in a browser has no checkout' }
    });
  }

  /* ── the page ──────────────────────────────────────────────────────────────────────────────────── */
  var EV = {
    flow: ['validated', 'breathing rate from the airflow that the CPAP machine stored 25 times a second: 60 s over the middle length of its breaths'],
    strap: ['emerging', 'breathing rate from the movement of the chest, by the estimator of MotionDex'],
    apart: ['experimental', 'strap less flow in the same 60 s, judged against the same strap moved round the same night']
  };
  var WHY = {
    'no-flow-file': 'None of these files holds the airflow of the CPAP card (…_BRP.edf).',
    'no-cpap-clock': 'The clock of the CPAP machine is not known for this night, so the flow cannot be placed on the time of the strap.',
    'no-strap-file': 'There is no chest acceleration from the H10 strap in these files (Polar_H10_…_ACC.txt).',
    'clock-seam': 'A clock stepped during the strap recording, so one shift does not fit the whole night.',
    'strap-still': 'The strap shows no breathing movement at all in this recording.',
    'no-shared-time': 'The strap and the CPAP machine did not record at the same time.',
    'too-few-windows': 'An answer needs at least ' + MIN_WINDOWS + ' windows where both give a rate, which is one hour.'
  };
  function why(r) {
    if (r.reason === 'too-few-comparisons') return N.fewPlacements(r.placements);
    if (r.reason === 'too-few-windows') return WHY[r.reason] + ' This night has ' + r.used.length + '.';
    return WHY[r.reason];
  }
  var LEFT = {
    'the-flow-holds-too-few-breaths': 'the flow holds under ' + BREATHS + ' breaths',
    'the-strap-did-not-record': 'the strap did not record',
    'the-strap-gives-no-rate': 'the strap gives no clear rate'
  };
  var badge = N.badgeOf(EV);
  function one(v) {
    return v.toFixed(1);
  }
  function tiles(r) {
    var left = Object.keys(r.excluded).map(function (k) {
      return r.excluded[k] + ': ' + LEFT[k];
    });
    var html =
      N.tile(badge('strap'), 'Windows compared', r.used.length + ' of ' + r.eligible, left.length ? left.join(' · ') : 'each window of 60 s has both rates') +
      N.tile(badge('flow'), 'Flow, typical minute', one(median(r.used.map(pick('flow')))) + ' br/min', 'strap: ' + one(median(r.used.map(pick('strap')))) + ' br/min in the same windows');
    if (!r.change) return html + '<div class="fn-card nw-tile">' + none(why(r)) + '</div>';
    var a = r.agree;
    return (
      html +
      N.tile(
        badge('apart'),
        'Strap against flow',
        a.mae.toFixed(2) + ' br/min apart',
        (follows(r) ? 'closer than chance: ' : 'not closer than chance: ') + 'the strap at other times of this night is ' + r.change.chance.toFixed(2) + ' apart'
      ) +
      N.tile(
        badge('apart'),
        'Difference in 95 % of windows',
        N.signed(a.bias - a.loa, 1) + ' to ' + N.signed(a.bias + a.loa, 1),
        'mean ' + N.signed(a.bias, 2) + ' br/min · two ways to count the flow are ' + r.flowSelf.mae.toFixed(2) + ' apart'
      )
    );
  }
  function reading(r) {
    if (!r.change) return '';
    return (
      '<p class="nw-note">' +
      esc(
        !follows(r)
          ? 'In this night the strap does not follow the changes of the flow more closely than chance. A close mean alone proves nothing, because a sleeper breathes at a nearly constant rate.'
          : r.agree.mae <= LIMIT
            ? 'The strap follows the breathing that the CPAP machine measured, and it is close enough to stand in for it over a night. A single minute can still be wrong.'
            : 'The strap follows the changes of the flow, but it is more than ' + LIMIT + ' br/min away on average, so it cannot stand in for the flow in this night.'
      ) +
      '</p>'
    );
  }
  var PAINT = { flow: '#F2B84B', strap: '#3DE0D0' };
  /* Both rates over the night. A window without a rate breaks the line. */
  function chart(r, width) {
    var W = Math.max(320, Math.min(1180, Math.round(width || 1180))),
      H = W < 700 ? 240 : 320,
      L = 40,
      T = 12,
      B = 28;
    var all = r.windows
      .map(pick('flow'))
      .concat(r.windows.map(pick('strap')))
      .filter(N.known);
    var lo = Math.floor(Math.min.apply(null, all) / 2) * 2,
      hi = Math.ceil(Math.max.apply(null, all) / 2) * 2;
    if (hi === lo) hi += 2;
    var t0 = r.windows[0].tMs,
      t1 = r.windows[r.windows.length - 1].tMs + WIN;
    function x(t) {
      return L + ((W - L - 8) * (t - t0)) / (t1 - t0);
    }
    function y(v) {
      return T + ((H - T - B) * (hi - v)) / (hi - lo);
    }
    var h = ['<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Breathing rate over the night from the CPAP flow and from the chest strap">'];
    function text(px, py, anchor, s) {
      h.push('<text x="' + px.toFixed(1) + '" y="' + py.toFixed(1) + '" text-anchor="' + anchor + '" font-size="11" fill="#9FB0C3">' + esc(s) + '</text>');
    }
    function rule(x1, y1, x2, y2) {
      h.push('<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="#9FB0C3" stroke-opacity=".18"/>');
    }
    var by = hi - lo > 16 ? 4 : 2;
    for (var v = lo; v <= hi; v += by) {
      rule(L, y(v), W - 8, y(v));
      text(L - 6, y(v) + 4, 'end', String(v));
    }
    var hour = 3600000,
      each = (t1 - t0) / hour > 6 && W < 700 ? 2 : 1;
    for (var t = Math.ceil(t0 / hour) * hour; t < t1; t += each * hour) {
      rule(x(t), T, x(t), H - B);
      text(x(t), H - 10, 'middle', clock(t).slice(0, 5));
    }
    ['flow', 'strap'].forEach(function (k) {
      var d = '',
        prev = null;
      r.windows.forEach(function (w) {
        if (w[k] === null) return;
        d += (prev !== null && w.k - prev === 1 ? 'L' : 'M') + x(w.tMs + WIN / 2).toFixed(1) + ' ' + y(w[k]).toFixed(1);
        prev = w.k;
      });
      h.push('<path d="' + d + '" fill="none" stroke="' + PAINT[k] + '" stroke-width="1.5" stroke-linecap="round"/>');
    });
    h.push('</svg>');
    return h.join('');
  }
  function legend() {
    function key(k, name) {
      return '<span><svg width="18" height="8" aria-hidden="true"><path d="M1 4H17" stroke="' + PAINT[k] + '" stroke-width="2"/></svg> ' + badge(k) + ' ' + esc(name) + '</span>';
    }
    return key('flow', 'CPAP flow') + ' · ' + key('strap', 'chest strap') + ' (breaths per minute)';
  }
  function hourTable(r) {
    var hours = {};
    r.used.forEach(function (w) {
      var h = Math.floor(w.tMs / 3600000);
      if (!has(hours, h)) hours[h] = [];
      hours[h].push(w);
    });
    return N.table(
      ['hour from', 'windows', badge('flow') + ' flow (br/min)', badge('strap') + ' strap (br/min)', badge('apart') + ' apart (br/min)'],
      Object.keys(hours).map(function (h) {
        var w = hours[h];
        return row([
          clock(h * 3600000).slice(0, 5),
          w.length,
          cell(median(w.map(pick('flow'))), one),
          cell(median(w.map(pick('strap'))), one),
          cell(
            mean(
              w.map(function (o) {
                return Math.abs(o.strap - o.flow);
              })
            ),
            function (v) {
              return v.toFixed(2);
            }
          )
        ]);
      })
    );
  }
  function render(doc, r) {
    var put = function (id, html) {
      doc.getElementById(id).innerHTML = html;
    };
    var show = function (id, on) {
      doc.getElementById(id).hidden = !on;
    };
    var some = r.used.length > 0;
    show('result', true);
    doc.getElementById('verdict').textContent = JSON.stringify(verdictOf(r), null, 1);
    put('tiles', some ? tiles(r) : '<div class="fn-card">' + none(why(r)) + N.clockNote(r.clock, badge('flow')) + '</div>');
    show('cChart', some);
    show('cHours', some);
    if (r.t0Ms !== null) doc.getElementById('nightTag').textContent = N.day(r.t0Ms) + ', mask on ' + clock(r.t0Ms) + ' to ' + clock(r.t1Ms);
    if (!some) return;
    put('chartBadge', legend());
    put('chart', chart(r, doc.getElementById('chart').clientWidth));
    put('reading', reading(r));
    put('hours', hourTable(r) + N.clockNote(r.clock, badge('flow')));
  }

  function run(doc, files) {
    var recs = [],
      companions = [],
      blanks = {},
      chest = [],
      seams = 0;
    function strap(file, name) {
      return Promise.resolve(readChest(file, blanks[name])).then(function (c) {
        chest.push(c);
      });
    }
    strap.pieces = true;
    doc.getElementById('status').textContent = 'reading, the strap file takes some time …';
    return N.readAll(
      inOrder(files),
      classify,
      {
        flow: function (body) {
          recs.push(root.CpapEdf.readEDF(body));
        },
        clock: function (body, name) {
          companions.push(N.clockFile(body, name));
        },
        blanks: function (body, name) {
          blanks[name.replace(/RUNS\.txt$/, '.txt')] = body;
        },
        seams: function (body) {
          seams += seamCount(body);
        },
        chest: strap
      },
      { flow: 'a flow file', clock: 'the clock file', blanks: 'a file of blank spans', seams: 'a file of clock steps', chest: 'a strap file' }
    ).then(function (status) {
      var r = analyse(recs, companions, chest, seams);
      render(doc, r);
      doc.getElementById('status').textContent = status;
      return r;
    });
  }

  var api = {
    LIMIT: LIMIT,
    MIN_WINDOWS: MIN_WINDOWS,
    classify: classify,
    inOrder: inOrder,
    seamCount: seamCount,
    thinner: thinner,
    readChest: readChest,
    flowRate: flowRate,
    analyse: analyse,
    verdictOf: verdictOf,
    render: render,
    run: run
  };
  root.BreathingRateNight = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  N.onFiles(run);
})(typeof self !== 'undefined' ? self : globalThis);
