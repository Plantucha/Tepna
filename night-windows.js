/*
 * night-windows.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * WHAT A SIGNAL DOES AROUND THE STRETCHES OF ONE NIGHT — the parts that each such night page shares
 * (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §2b and §3): the event response page, the mask leak page and
 * the breathing rate page.
 *
 * CHANCE IS THE SAME NIGHT. A page takes the stretches of one night, with their spacing and their lengths, and moves
 * the whole set round the record by SHIFTS equal steps. Each step gives the change that the signal shows at a place
 * where nothing was marked. A change counts as resolved when at most 1 in 40 of those steps goes as far from their
 * mean, in either direction.
 *
 * The rest is the drawing: the chart of a signal around a stretch, and the tables and tiles beside it. Each builder
 * that takes text from a file passes it through `esc`.
 */
(function (root) {
  'use strict';
  var SHIFTS = 80;
  var MIN_SHIFTS = 40; // below this no change could reach 1 in 40
  var ALPHA = 0.025;

  /* ── numbers ───────────────────────────────────────────────────────────────────────────────────── */
  function mean(a) {
    return a.length
      ? a.reduce(function (s, v) {
          return s + v;
        }, 0) / a.length
      : null;
  }
  function sorted(a) {
    return a.slice().sort(function (x, y) {
      return x - y;
    });
  }
  function quantile(a, q) {
    return a.length ? sorted(a)[Math.round(q * (a.length - 1))] : null;
  }
  function known(v) {
    return v !== null;
  }
  function has(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }
  function pick(k) {
    return function (o) {
      return o[k];
    };
  }
  // the mean of each bin over several profiles, where an empty bin of one profile does not count
  function meanProfile(profiles, bins) {
    return Array.from({ length: bins }, function (_, i) {
      return mean(profiles.map(pick(i)).filter(known));
    });
  }

  /* ── chance ────────────────────────────────────────────────────────────────────────────────────── */
  /* The same stretches at SHIFTS other places. `pass(shiftMs)` gives `{ n, … }`, and a place where under half of the
     `used` stretches have a signal, or under `least`, does not count. */
  function placements(spanMs, used, least, pass) {
    var moved = [];
    for (var k = 1; k <= SHIFTS; k++) {
      var m = pass((spanMs * k) / (SHIFTS + 1));
      if (m.n >= least && 2 * m.n >= used) moved.push(m);
    }
    return moved;
  }
  // why a night with too few of those places has no answer, with the minimum and the count
  function fewPlacements(count) {
    return 'The record is too short or too broken: ' + count + ' of ' + SHIFTS + ' other placements in this night count, and ' + MIN_SHIFTS + ' are the minimum.';
  }
  // a time moved round the record [t0, t0 + span)
  function wrap(t, t0, span) {
    return t0 + ((((t - t0) % span) + span) % span);
  }
  /* The observed change against the changes at the other places. `need` is the distance from the chance mean that a
     change has to exceed to be resolved, so a night that shows nothing says what it could have shown. */
  function against(value, moved) {
    var mid = mean(moved);
    var far = sorted(
      moved.map(function (v) {
        return Math.abs(v - mid);
      })
    ).reverse();
    var d = Math.abs(value - mid);
    var p =
      (1 +
        far.filter(function (x) {
          return x >= d;
        }).length) /
      (1 + far.length);
    return { value: value, chance: mid, p: p, resolved: p <= ALPHA, need: far[Math.floor(ALPHA * (1 + far.length)) - 1], shifts: far.length };
  }
  function band(profiles, bins, q) {
    return Array.from({ length: bins }, function (_, i) {
      return quantile(profiles.map(pick(i)).filter(known), q);
    });
  }

  /* ── text ──────────────────────────────────────────────────────────────────────────────────────── */
  function esc(x) {
    return String(x).replace(/[&<>"']/g, function (c) {
      return '&#' + c.charCodeAt(0) + ';';
    });
  }
  function two(n) {
    return (n < 10 ? '0' : '') + n;
  }
  function clock(tMs) {
    var d = new Date(tMs);
    return two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + ':' + two(d.getUTCSeconds());
  }
  function day(tMs) {
    return new Date(tMs).toISOString().slice(0, 10);
  }
  function signed(x, digits) {
    var t = Math.abs(x).toFixed(digits);
    return (Number(t) === 0 ? '' : x > 0 ? '+' : '−') + t;
  }
  function cell(v, f) {
    return v === null || v === undefined ? '—' : f(v);
  }
  // `cells` and `head` are HTML: the caller escapes what comes from a file
  function row(cells, tag) {
    var t = tag || 'td';
    return (
      '<tr>' +
      cells
        .map(function (c) {
          return '<' + t + '>' + c + '</' + t + '>';
        })
        .join('') +
      '</tr>'
    );
  }
  function table(head, rows) {
    return '<div class="nw-scroll"><table class="nw-table"><thead>' + row(head, 'th') + '</thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }
  function none(text) {
    return '<p class="fn-empty">' + esc(text) + '</p>';
  }
  function tile(badge, name, value, sub) {
    return (
      '<div class="fn-card nw-tile"><div class="nw-k">' + (badge ? badge + ' ' : '') + esc(name) + '</div><div class="nw-v">' + esc(value) + '</div><div class="nw-s">' + esc(sub) + '</div></div>'
    );
  }
  function badgeOf(grades) {
    return function (k) {
      return root.MetricRegistry ? root.MetricRegistry.badge(grades[k][0], grades[k][1]) : '';
    };
  }
  /* What the clock file of the CPAP machine said, from `CpapDsp.clockAlignment`. */
  function clockNote(c, badge) {
    if (!c) return '';
    if (c.shiftMs === null) return '<p class="nw-note">' + esc('Reason in the clock file: ' + c.reason) + '</p>';
    return (
      '<p class="nw-note">' +
      badge +
      ' ' +
      esc(
        'The clock of the CPAP machine was ' +
          Math.abs(c.offsetSec / 60).toFixed(1) +
          ' min ' +
          (c.offsetSec < 0 ? 'behind' : 'ahead') +
          (c.zoneShiftMin ? ', and it keeps a different time zone from the capture-host (' + c.zoneShiftMin + ' min)' : '') +
          '. Each time here is on the clock of the capture-host.'
      ) +
      '</p>'
    );
  }

  /* ── the chart ─────────────────────────────────────────────────────────────────────────────────── */
  /* A signal around a stretch, as one line over the band of the other places. Drawn at the width of its container, so
     that the labels keep their size on a phone. Each bin has the same width.
       o.own, o.lo, o.hi   one value for each bin, null where the signal is absent
       o.from, o.to        the bins of the stretch itself
       o.ticks             [bin, label] pairs · o.least  the smallest half range of the value axis · o.pad its margin
       o.label, o.aria, o.inside, o.line   texts of the page */
  function chart(o, width) {
    var W = Math.max(320, Math.min(1180, Math.round(width || 1180))),
      H = W < 700 ? 260 : 340,
      L = 52,
      R = 14,
      T = 26,
      B = 34;
    var bins = o.own.length;
    var vals = o.own.concat(o.lo, o.hi).filter(known);
    var lo = Math.min.apply(null, vals.concat(-o.least)) - o.pad,
      hi = Math.max.apply(null, vals.concat(o.least)) + o.pad;
    var w = (W - L - R) / bins;
    var x = function (i) {
      return L + w * i;
    };
    var y = function (v) {
      return T + ((H - T - B) * (hi - v)) / (hi - lo);
    };
    var h = ['<svg class="fn-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(o.aria) + '">'];
    h.push(
      '<rect x="' +
        x(o.from).toFixed(1) +
        '" y="' +
        T +
        '" width="' +
        (w * (o.to - o.from)).toFixed(1) +
        '" height="' +
        (H - T - B) +
        '" fill="#FFB84D" opacity=".14"><title>' +
        esc(o.inside) +
        '</title></rect>'
    );
    h.push('<text class="fn-tick" x="' + x((o.from + o.to) / 2).toFixed(1) + '" y="' + (T - 9) + '" text-anchor="middle">' + esc(o.label) + '</text>');
    var st = hi - lo > 16 ? 5 : hi - lo > 7 ? 2 : hi - lo > 2.5 ? 1 : 0.5;
    for (var n = Math.ceil(lo / st); n * st <= hi; n++) {
      var v = n * st,
        at = y(v).toFixed(1);
      h.push('<line class="' + (n === 0 ? 'fn-axis' : 'fn-grid') + '" x1="' + L + '" x2="' + (W - R) + '" y1="' + at + '" y2="' + at + '"/>');
      h.push('<text class="fn-tick" x="' + (L - 6) + '" y="' + (y(v) + 3.5).toFixed(1) + '" text-anchor="end">' + (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(v) + '</text>');
    }
    o.ticks.forEach(function (k) {
      h.push('<text class="fn-tick" x="' + x(k[0]).toFixed(1) + '" y="' + (H - 12) + '" text-anchor="' + (k[0] === 0 ? 'start' : k[0] === bins ? 'end' : 'middle') + '">' + esc(k[1]) + '</text>');
    });
    o.own.forEach(function (_, i) {
      if (o.lo[i] === null || o.hi[i] === null) return;
      h.push(
        '<rect x="' +
          x(i).toFixed(1) +
          '" y="' +
          y(o.hi[i]).toFixed(1) +
          '" width="' +
          w.toFixed(1) +
          '" height="' +
          (y(o.lo[i]) - y(o.hi[i])).toFixed(1) +
          '" fill="#9FB0C3" opacity=".22"><title>chance: 9 of 10 other placements lie in here</title></rect>'
      );
    });
    var d = '',
      on = false;
    o.own.forEach(function (val, i) {
      if (val !== null) d += (on ? 'L' : 'M') + (x(i) + w / 2).toFixed(1) + ' ' + y(val).toFixed(1);
      on = val !== null;
    });
    h.push('<path d="' + d + '" fill="none" stroke="#3DE0D0" stroke-width="2"><title>' + esc(o.line) + '</title></path></svg>');
    return h.join('');
  }

  /* ── the files of a page ───────────────────────────────────────────────────────────────────────── */
  /* Reads each file that `role(name)` names, in order. `take[role]` gets the content and the name: an `.edf` file as
     bytes, and each other file as text. A role whose function carries `pieces = true` gets the file itself, because a
     night of chest acceleration is too long for one string. A file that fails is named in the result and stops
     nothing. */
  function readAll(files, role, take, words) {
    var left = [],
      read = 0;
    var chain = Promise.resolve();
    files.forEach(function (f) {
      var k = role(f.name);
      if (!k) return;
      chain = chain
        .then(function () {
          return take[k].pieces ? f : /\.edf$/i.test(f.name) ? f.arrayBuffer() : f.text();
        })
        .then(function (body) {
          return take[k](body, f.name);
        })
        .then(function () {
          read++;
        })
        .catch(function (e) {
          left.push(words[k] + ' (' + (e && e.message) + ')');
        });
    });
    return chain.then(function () {
      return read + ' files read' + (left.length ? ' · not readable: ' + left.join(' · ') : '');
    });
  }
  /* The parts of one channel that hold no time gap → `{ parts: [{ sec, data }], reason }`, with `sec` from the header
     stamp. An `EDF+D` file lets time pass between two records and states the start of each record, so a new part starts
     where a record does not follow the one before it. A start that is absent, that goes back, or that is days away
     refuses the file: its samples have no time, and a guess would move each later one. The rules and the 72 h are those
     of `edfPlaceRecords` in EEGDex. */
  var SPAN_MAX = 72 * 3600; // s
  function partsOf(rec, ch) {
    if (rec.continuity !== 'D') return { parts: [{ sec: 0, data: ch.data }], reason: null };
    var on = rec.recordOnsets,
      dur = rec.recDurSec,
      per = ch.fs * dur,
      parts = [],
      from = 0;
    var bad = !Array.isArray(on) || !on.length || !(per > 0) || Math.round(per * on.length) !== ch.data.length || !on.every(Number.isFinite);
    for (var r = 1; !bad && r <= on.length; r++) {
      var step = r < on.length ? on[r] - on[r - 1] - dur : Infinity;
      if (step < -0.5 / ch.fs) bad = true;
      else if (step > 0.5 / ch.fs) {
        parts.push({ sec: on[from], data: ch.data.subarray(Math.round(from * per), Math.round(r * per)) });
        from = r;
      }
    }
    if (bad || on[on.length - 1] - on[0] + dur > SPAN_MAX) return { parts: [], reason: 'record-time-unreadable' };
    return { parts: parts, reason: null };
  }
  /* One channel of the night on the clock of the capture-host → `{ runs, clock, found, left }`. One run is one part of
     a file with no time gap, and `file` says which file it is from. A second copy of a file starts at the same stamp,
     and the longer copy counts. `found` counts the files that hold the channel, so a page can tell "no file" from "no
     clock". `left` counts the files that give no run, by reason. */
  function machineRuns(recs, companions, channel) {
    var seen = {},
      refused = [],
      out = { runs: [], clock: null, found: 0, left: {} };
    recs
      .map(function (rec) {
        return { rec: rec, ch: root.CpapDsp.chan(rec, channel) };
      })
      .filter(function (f) {
        return f.ch && f.ch.data.length;
      })
      .sort(function (x, y) {
        return y.ch.data.length - x.ch.data.length;
      })
      .forEach(function (f) {
        var t0 = f.rec.clock ? f.rec.clock.t0Ms : null,
          al = root.CpapDsp.clockAlignment(companions, t0);
        out.found++;
        if (!out.clock || out.clock.shiftMs === null) out.clock = al;
        if (seen[t0]) return;
        var got = al.shiftMs === null ? { parts: [], reason: 'no-cpap-clock' } : partsOf(f.rec, f.ch);
        if (got.reason) {
          refused.push({ t0: t0, reason: got.reason });
          return;
        }
        seen[t0] = true;
        got.parts.forEach(function (p) {
          out.runs.push({ t0: t0 + p.sec * 1000 + al.shiftMs, file: t0, ch: Object.assign({}, f.ch, { data: p.data }) });
        });
      });
    // a refused copy counts one time, and not at all when another copy of the same file gave its runs
    refused.forEach(function (x) {
      if (seen[x.t0]) return;
      if (x.t0 !== null) seen[x.t0] = true;
      leave(out.left, x.reason);
    });
    out.runs.sort(function (x, y) {
      return x.t0 - y.t0;
    });
    return out;
  }
  function leave(left, reason) {
    left[reason] = (has(left, reason) ? left[reason] : 0) + 1;
  }
  // the files of the machine that the figures do not hold, one line for each reason; `more` adds the reasons of a page
  var LEFT_OUT = {
    'no-cpap-clock': 'time on the clock of the capture-host not known',
    'record-time-unreadable': 'time gaps in the file, and the start of a record cannot be read'
  };
  function leftNote(left, badge, more) {
    return Object.keys(left)
      .map(function (k) {
        return '<p class="nw-note">' + badge + ' ' + esc('Files of the CPAP machine not in these figures: ' + left[k] + ' (' + (LEFT_OUT[k] || more[k]) + ')') + '</p>';
      })
      .join('');
  }
  // the name of the night in the head of a page; a result with no start time takes the name of the night before away
  function nightTag(doc, r, what) {
    doc.getElementById('nightTag').textContent = r.t0Ms === null ? 'no night loaded' : day(r.t0Ms) + ', ' + what + ' ' + clock(r.t0Ms) + ' to ' + clock(r.t1Ms);
  }
  // the clock file of the CPAP machine, or an error that `readAll` reports
  function clockFile(body, name) {
    var c = root.CpapDsp.parseClockCompanion(JSON.parse(body), name);
    if (!c) throw new Error('not a clock file');
    return c;
  }
  // a page has one file input; the monitor puts the files of a night into it
  function onFiles(run) {
    var input = typeof document !== 'undefined' && document.getElementById ? document.getElementById('fileInput') : null;
    if (!input) return;
    input.addEventListener('change', function (e) {
      var files = Array.from(e.target.files || []);
      if (files.length) run(document, files);
    });
  }

  var api = {
    ALPHA: ALPHA,
    SHIFTS: SHIFTS,
    MIN_SHIFTS: MIN_SHIFTS,
    mean: mean,
    quantile: quantile,
    known: known,
    has: has,
    pick: pick,
    meanProfile: meanProfile,
    placements: placements,
    fewPlacements: fewPlacements,
    wrap: wrap,
    against: against,
    band: band,
    esc: esc,
    clock: clock,
    day: day,
    signed: signed,
    cell: cell,
    row: row,
    table: table,
    none: none,
    tile: tile,
    badgeOf: badgeOf,
    clockNote: clockNote,
    chart: chart,
    readAll: readAll,
    machineRuns: machineRuns,
    leave: leave,
    leftNote: leftNote,
    nightTag: nightTag,
    clockFile: clockFile,
    onFiles: onFiles
  };
  root.NightWindows = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
