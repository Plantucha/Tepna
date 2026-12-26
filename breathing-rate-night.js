/*
 * breathing-rate-night.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * DOES THE BODY SIGNAL BREATHE WITH THE MACHINE? — one night (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §2a).
 *
 * The chest strap stores the acceleration of the chest, and `MOTIONDSP.respiratoryRate` turns it into one breathing
 * rate per 60 s, every 30 s. The CPAP machine stores the airflow, and each breath starts where that flow turns
 * positive (`RespAccAnalysis.detectBreaths`). This page gives both the same 60 s and compares them.
 *
 * TWO MORE LEGS stand beside the strap, each with its own windows count, chance comparison and verdict:
 *  · ECG: breathing moves the heart against the electrodes, so the height of the R peak rises and falls with it. The
 *    page takes the height of each clean beat and `ECGDSP.lombScargle` finds the breathing peak of that series. The
 *    whole-record rate of ECGDex (`edrResp`) refuses below 60 beats, so a slow heart would give no rate in 60 s.
 *  · Pulse: breathing also moves the time between two beats. `PPGDSP.lombScargle` finds its breathing peak in the
 *    pulse intervals, which is the breathing rate of PpgDex.
 * Both spectra search from 9 to 24 breaths a minute, so a sleeper outside that range gives no peak or a wrong one.
 * A leg uses the window of the strap where the strap has one, and else the same place on a grid from the mask-on time.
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
  var RESYNC = 60000; // ms: a larger step of the device counter is its own, as in the parsers
  var COVER = 0.8; // part of a window that clean beats must cover, as in `tools/combinator.mjs`

  var N = root.NightWindows,
    A = root.RespAccAnalysis,
    M = root.MOTIONDSP,
    E = root.ECGDSP,
    P = root.PPGDSP;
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
    if (/^Polar_(H10_.*_ECG|VeritySense_.*_PPG)RUNS\.txt$/.test(base)) return 'blanks';
    if (/^Polar_H10_.*_ECGSEAMS\.txt$/.test(base)) return 'ecgSeams';
    if (/^Polar_VeritySense_.*_PPGSEAMS\.txt$/.test(base)) return 'ppgSeams';
    if (/^Polar_H10_.*_ECG\.txt$/.test(base)) return 'ecg';
    if (/^Polar_VeritySense_.*_PPG\.txt$/.test(base)) return 'ppg';
    return null;
  }
  // the validity files come first, because the rows of a signal file need the blank spans beside it
  var ORDER = ['flow', 'clock', 'blanks', 'seams', 'ecgSeams', 'ppgSeams', 'chest', 'ecg', 'ppg'];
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
     the averages. A row inside a blank span does not count, and a gap ends an average, so the hole stays a hole. */
  function thinner() {
    var size = null,
      step = null,
      out = [],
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
        return out;
      }
    };
  }
  /* DID THE HOST CLOCK OF THIS FILE LOSE MORE THAN `BACK`? `add(text)` takes whole lines, and a file can come in pieces.
     A SEAMS file answers only for the capture host: Polar Sensor Logger writes none. Two tests, and one is enough:
      · A stamp sorts before the stamp above it, by more than BACK. The stamps are ISO text, so only a stamp that sorts
        before needs a parse. Two steps of 3 s pass this test, and so does a step that a gap covers.
      · The host time minus the device time falls by more than BACK, and that difference keeps each step. A late packet
        only raises it, so the least of each minute stands for the clock. A minute that falls more than BACK below an
        earlier one marks the file. One row for each second of the host is enough, because a step stays in it. A
        delivery that stays late by more than BACK for a full minute and then recovers marks the file too.
     The device counter can also jump, as when the H10 gets the real time. A step above the resync limit of the parsers
     starts the second test again. A file whose header names no device time has the first test only. */
  function hostWatch() {
    var last = '',
      second = '',
      column = -1,
      back = false,
      was = null, // the last row that gave a difference
      minute = null, // { from, least } of the present minute
      level = -Infinity; // the highest of the minutes before it
    function parse(stamp) {
      var t = root.DexClock.parseTimestamp(stamp);
      return t ? t.tMs : null;
    }
    function compare(host, cells) {
      var raw = String(cells[column] || '').trim(),
        dev = Number(raw) / 1e6;
      if (host === null || !raw || !isFinite(dev)) return;
      if (was && (dev < was.dev || Math.abs(dev - was.dev - (host - was.host)) > RESYNC)) {
        minute = null;
        level = -Infinity;
      }
      was = { dev: dev, host: host };
      if (minute && dev - minute.from >= WIN) {
        level = Math.max(level, minute.least);
        minute = null;
      }
      if (!minute) minute = { from: dev, least: Infinity };
      minute.least = Math.min(minute.least, host - dev);
      if (minute.least < level - BACK) back = true;
    }
    return {
      add: function (text) {
        for (var at = 0; at < text.length && !back; ) {
          var end = text.indexOf('\n', at),
            stop = text.indexOf(';', at);
          if (end < 0) end = text.length;
          var c = text.charCodeAt(at);
          if (stop > at && stop < end && c >= 48 && c <= 57) {
            var stamp = text.slice(at, stop);
            if (stamp < last) {
              var now = parse(stamp),
                then = parse(last);
              if (now !== null && then !== null && now < then - BACK) back = true;
            }
            last = stamp;
            if (column > 0 && stamp.slice(0, 19) !== second) {
              second = stamp.slice(0, 19);
              compare(parse(stamp), text.slice(at, end).split(';'));
            }
          } else if (stop > at && stop < end) {
            column = text
              .slice(at, end)
              .split(';')
              .findIndex(function (name) {
                return /^\s*sensor timestamp \[ns\]\s*$/i.test(name);
              });
          }
          at = end + 1;
        }
      },
      back: function () {
        return back;
      }
    };
  }
  /* One strap file, piece by piece → `{ rows, back }` or a promise of it, with `back` from `hostWatch`. A piece ends at the end of a line. */
  function readChest(file, blanks, size) {
    var thin = thinner(),
      watch = hostWatch(),
      step = size || PIECE,
      head = '',
      rest = '';
    function add(text) {
      watch.add(text);
      thin.add(M.parseSensorXYZ(text, { runsText: blanks }));
    }
    function piece(at) {
      if (at >= file.size) {
        if (rest) add(head + rest);
        return { rows: thin.end(), back: watch.back() };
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
          if (cut > head.length) add(all.slice(0, cut));
          return piece(at + step);
        });
    }
    return piece(0);
  }

  /* ── the beats ─────────────────────────────────────────────────────────────────────────────────── */
  /* The beats of one recording → `{ t, nn, v, gone, back }`: the host time, the interval, the value that breathing moves, and
     a mark on each beat that covers nothing. Those are the intervals that the engine replaced, and the intervals that do
     not match their own time step, because a removed beat or a gap is inside them. `back` says that the host clock
     stepped back in the file. `null` when no beat was found. */
  function beatRun(t0Ms, tt, nn, v, replaced, back) {
    var out = { t: [], nn: [], v: [], gone: [], back: back };
    for (var i = 0; i < tt.length; i++) {
      var step = i ? (tt[i] - tt[i - 1]) * 1000 : nn[i];
      out.t.push(t0Ms + tt[i] * 1000);
      out.nn.push(nn[i]);
      out.v.push(v[i]);
      out.gone.push(!N.known(nn[i]) || !N.known(v[i]) || step >= 1.5 * nn[i] || !!(replaced && replaced[i]));
    }
    return out;
  }
  function goesBack(text) {
    var watch = hostWatch();
    watch.add(text);
    return watch.back();
  }
  function parsed(rec, signal) {
    if (!rec || !rec[signal] || !N.known(rec.t0Ms)) throw new Error('no samples with a time');
    return rec;
  }
  // the R-peak height of each kept beat: `analyze` gives a sample for each beat, and the kept beats are some of those
  function ecgBeats(text, blanks) {
    var rec = parsed(E.parseECG(text, { runsText: blanks }), 'int16'),
      a = E.analyze(rec),
      k = 0;
    if (!a || !a.tt || !a.nn) return null;
    var idx = Array.from(a.tt, function (t) {
      while (k < a.timesSec.length && a.timesSec[k] < t - 1e-6) k++;
      return k === a.timesSec.length || Math.abs(a.timesSec[k] - t) > 1e-6 ? null : a.refIdx[k];
    });
    var high = E.beatHeights(rec.int16, idx, rec.fs);
    /* An interval that spans a hole in the rows is the hole itself, so `beatRun` cannot see it by its time step, and its
       length counted as cover (Tern #22613). The engine marks such an interval in `nnSpansGap`, and it covers nothing. */
    var lost = Array.from(a.nn, function (_, i) {
      return !!(a.nnCorrected && a.nnCorrected[i]) || !!(a.nnSpansGap && a.nnSpansGap[i]);
    });
    return beatRun(rec.t0Ms, a.tt, a.nn, high, lost, goesBack(text));
  }
  function ppgBeats(text, blanks) {
    var rec = parsed(P.parsePPG(text, { runsText: blanks }), 'ch'),
      a = P.analyze(rec);
    if (!a || !a.tt || !a.nn) return null;
    return beatRun(
      rec.t0Ms,
      a.tt,
      a.nn,
      a.nn,
      Array.from(a.ppiClean || [], function (c) {
        return !c;
      }),
      goesBack(text)
    );
  }
  // the first beat at or after `t`
  function firstAt(list, t) {
    var lo = 0,
      hi = list.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (list[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  /* The breathing rate of the window [a, a + WIN) → `{ on, rate }`. The recording with the most clean beats in the window
     counts, and `on` is false where those beats cover too little of it. */
  function beatRate(runs, a, spectrum) {
    var best = null;
    runs.forEach(function (r) {
      var o = { cover: 0, t: [], v: [] };
      for (var i = firstAt(r.t, a); i < r.t.length && r.t[i] < a + WIN; i++) {
        if (r.gone[i]) continue;
        o.cover += r.nn[i] / WIN;
        o.t.push((r.t[i] - a) / 1000);
        o.v.push(r.v[i]);
      }
      if (!best || o.cover > best.cover) best = o;
    });
    if (!best || best.cover < COVER) return { on: false, rate: null };
    var got = spectrum(best.t, best.v);
    return { on: true, rate: got && N.known(got.respRate) ? got.respRate : null };
  }
  var SPECTRUM = {
    ecg: function (t, v) {
      return E.lombScargle(v, t);
    },
    ppg: function (t, v) {
      return P.lombScargle(t, v);
    }
  };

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
  // the mean distance of a leg from the flow, with the leg moved `by` windows round the night
  function apart(w, key, by) {
    var n = w.length,
      d = [];
    for (var i = 0; i < n; i++) {
      var s = w[N.wrap(i - by, 0, n)];
      if (w[i] && s && w[i].flow !== null && s[key] !== null) d.push(Math.abs(s[key] - w[i].flow));
    }
    return { n: d.length, by: mean(d) };
  }
  // one leg with no answer yet; `reason` stays null while nothing refuses it
  function newLeg(key, reason) {
    return { key: key, reason: reason, windows: [], used: [], eligible: 0, excluded: {}, placements: null, agree: null, flowSelf: null, change: null, t0Ms: null, t1Ms: null, clock: null };
  }
  // the counts, the agreement and the chance comparison of a leg that has its windows; `empty` names a leg with none
  function settle(leg, empty) {
    var key = leg.key;
    leg.windows.forEach(function (w) {
      var r = w.flow === null ? 'the-flow-holds-too-few-breaths' : !w.on ? LEG[key].off : w[key] === null ? LEG[key].mute : null;
      if (r) leg.excluded[r] = has(leg.excluded, r) ? leg.excluded[r] + 1 : 1;
      else leg.used.push(w);
    });
    leg.eligible = leg.windows.length;
    if (!leg.eligible) leg.reason = empty;
    else if (leg.used.length < MIN_WINDOWS) leg.reason = 'too-few-windows';
    if (leg.reason) return leg;
    var flow = leg.used.map(pick('flow'));
    leg.agree = A.agreement(leg.used.map(pick(key)), flow);
    leg.flowSelf = A.agreement(leg.used.map(pick('count')), flow);
    var grid = new Array(leg.windows[leg.windows.length - 1].k + 1).fill(null);
    leg.windows.forEach(function (w) {
      grid[w.k] = w;
    });
    var moved = N.placements(grid.length, leg.used.length, MIN_WINDOWS, function (shift) {
      return apart(grid, key, Math.round(shift));
    });
    leg.placements = moved.length;
    if (moved.length < N.MIN_SHIFTS) leg.reason = 'too-few-comparisons';
    else leg.change = N.against(leg.agree.mae, moved.map(pick('by')));
    return leg;
  }
  function strapLeg(leg, runs, chest, seams) {
    if (!chest.length) leg.reason = 'no-signal-file';
    else if (seams || chest.some(pick('back'))) leg.reason = 'clock-seam';
    if (leg.reason) return leg;
    var seen = {},
      why = null;
    chest.forEach(function (c) {
      var est = c.rows.length ? M.respiratoryRate(c.rows, c.rows[0].tMs, 'mg') : { reason: 'too-few-chest-rows', series: [] };
      why = why || est.reason || null;
      (est.series || []).forEach(function (s) {
        var f = flowRate(runs, s.tMs);
        if (!f) return;
        var k = Math.round((s.tMs - leg.t0Ms) / HOP);
        if (seen[k] && seen[k].strap !== null) return;
        seen[k] = { k: k, tMs: s.tMs, strap: s.brpm, flow: f.rate, count: f.count, on: s.covered };
      });
    });
    leg.windows = Object.keys(seen)
      .map(function (k) {
        return seen[k];
      })
      .sort(function (x, y) {
        return x.k - y.k;
      });
    return settle(leg, why === 'no-respiratory-effort' ? 'strap-still' : 'no-shared-time');
  }
  // did a recording find a beat in the window from `a`? A beat that is not clean counts, because the sensor recorded
  function beatIn(runs, a) {
    return runs.some(function (r) {
      var i = firstAt(r.t, a);
      return i < r.t.length && r.t[i] < a + WIN;
    });
  }
  /* A leg that comes from beats. `got` is `{ files, runs, seams }`: the files read, the beats of each, the clock steps.
     Its windows are the windows of the strap, and the grid fills each place where the strap has none. */
  function beatLeg(leg, runs, got, strap) {
    if (!got || !got.files) leg.reason = 'no-signal-file';
    else if (got.seams || got.runs.some(pick('back'))) leg.reason = 'clock-seam';
    if (leg.reason) return leg;
    var at = {},
      shared = false;
    strap.windows.forEach(function (w) {
      at[w.k] = w.tMs;
    });
    for (var k = 0; leg.t0Ms + k * HOP + WIN <= leg.t1Ms + HOP; k++) {
      var tMs = has(at, k) ? at[k] : leg.t0Ms + k * HOP,
        f = flowRate(runs, tMs);
      if (!f) continue;
      var b = beatRate(got.runs, tMs, SPECTRUM[leg.key]),
        w = { k: k, tMs: tMs, flow: f.rate, count: f.count, on: b.on };
      w[leg.key] = b.rate;
      shared = shared || beatIn(got.runs, tMs);
      leg.windows.push(w);
    }
    if (!shared) leg.windows = [];
    return settle(leg, got.runs.length ? 'no-shared-time' : 'no-beats');
  }
  /* The strap leg, with the two others in `.beside`. A night with no flow or no clock refuses all three. */
  function analyse(recs, companions, chest, seams, beats) {
    var got = N.machineRuns(recs, companions, 'Flow'),
      none = !got.found ? 'no-flow-file' : got.runs.length ? null : got.left['record-time-unreadable'] ? 'record-time-unreadable' : 'no-cpap-clock',
      runs = none ? [] : breathsOf(got.runs);
    var legs = Object.keys(LEG).map(function (key) {
      var leg = newLeg(key, none);
      leg.clock = got.clock;
      leg.left = got.left;
      if (none) return leg;
      leg.t0Ms = runs[0].from;
      leg.t1Ms = Math.max.apply(null, runs.map(pick('to')));
      return leg;
    });
    var strap = legs[0];
    if (!none) {
      strapLeg(strap, runs, chest, seams);
      legs.slice(1).forEach(function (leg) {
        beatLeg(leg, runs, (beats || {})[leg.key], strap);
      });
    }
    strap.beside = legs.slice(1);
    return strap;
  }
  // closer than the other placements, and not farther
  function follows(r) {
    return !!r.change && r.change.resolved && r.change.value < r.change.chance;
  }

  /* One verdict for each leg (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §3). Both halves must hold: the leg follows the
     flow, and its mean distance is at most LIMIT. A leg that lacks an input examined nothing. */
  function verdictOf(r) {
    var few = r.reason === 'too-few-windows' || r.reason === 'too-few-comparisons';
    var c = r.change,
      leg = LEG[r.key],
      pass = follows(r) && r.agree.mae <= LIMIT;
    var used = c || few ? r.used.length : 0;
    return root.Verdict.make({
      gate: leg.gate,
      status: pass ? 'PASS' : c ? 'FAIL' : few ? 'UNDERPOWERED' : 'NOT_RUN',
      scope: 'internal',
      population: { checked: used, eligible: r.eligible, excluded: r.eligible - used },
      criterion: { name: leg.criterion, threshold: LIMIT, unit: 'br/min', direction: 'lte' },
      result: c ? { meanAbsDiff: r.agree.mae, bias: r.agree.bias, halfWidth95: r.agree.loa, chance: c.chance, p: c.p, pLimit: N.ALPHA, placements: c.shifts } : null,
      evidence: ['breathing-rate-night.js', 'flow files, clock file and ' + leg.input + ' of the night'],
      reason: pass ? null : c ? (follows(r) ? 'the mean difference is above the limit' : 'the ' + leg.name + ' does not follow the flow more closely than chance in this night') : why(r),
      producedBy: { tool: 'breathing-rate-night.js', commit: null, commitReason: 'a page in a browser has no checkout' }
    });
  }

  /* ── the page ──────────────────────────────────────────────────────────────────────────────────── */
  var EV = {
    flow: ['validated', 'breathing rate from the airflow that the CPAP machine stored 25 times a second: 60 s over the middle length of its breaths'],
    strap: ['emerging', 'breathing rate from the movement of the chest, by the estimator of MotionDex'],
    ecg: ['experimental', 'breathing rate from the height of the R peaks in 60 s. The study against two effort belts read whole records, not 60 s'],
    ppg: ['experimental', 'breathing rate from the time between pulse beats in 60 s, by the estimator of PpgDex'],
    apart: ['experimental', 'the sensor less the flow in the same 60 s, judged against the same sensor moved round the same night']
  };
  /* The three legs. `id` ends the element ids of the leg, `off` and `mute` name the windows that do not count, and `file`
     is what a night without the leg lacks. */
  var LEG = {
    strap: {
      id: '',
      name: 'strap',
      title: 'Strap',
      off: 'the-strap-did-not-record',
      mute: 'the-strap-gives-no-rate',
      gate: 'breathing-rate-night',
      criterion: 'mean_absolute_difference_of_a_strap_that_follows_the_flow',
      input: 'chest acceleration',
      file: 'There is no chest acceleration from the H10 strap in these files (Polar_H10_…_ACC.txt).'
    },
    ecg: {
      id: 'Ecg',
      name: 'ECG',
      title: 'ECG',
      off: 'the-ecg-holds-too-few-clean-beats',
      mute: 'the-ecg-gives-no-rate',
      gate: 'breathing-rate-night-ecg',
      criterion: 'mean_absolute_difference_of_an_ecg_rate_that_follows_the_flow',
      input: 'chest ECG',
      file: 'There is no ECG from the H10 strap in these files (Polar_H10_…_ECG.txt).'
    },
    ppg: {
      id: 'Ppg',
      name: 'pulse',
      title: 'Pulse',
      off: 'the-pulse-holds-too-few-clean-beats',
      mute: 'the-pulse-gives-no-rate',
      gate: 'breathing-rate-night-ppg',
      criterion: 'mean_absolute_difference_of_a_pulse_rate_that_follows_the_flow',
      input: 'optical pulse',
      file: 'There is no optical pulse from the Verity Sense in these files (Polar_VeritySense_…_PPG.txt).'
    }
  };
  var TIMELESS = 'The flow file has time gaps, and the start of a record in it cannot be read, so its samples have no time.';
  function why(r) {
    var it = 'the ' + LEG[r.key].name;
    if (r.reason === 'too-few-comparisons') return N.fewPlacements(r.placements);
    return {
      'no-flow-file': 'None of these files holds the airflow of the CPAP card (…_BRP.edf).',
      'no-cpap-clock': 'The clock of the CPAP machine is not known for this night, so the flow cannot be placed on the time of ' + it + '.',
      'record-time-unreadable': TIMELESS,
      'no-signal-file': LEG[r.key].file,
      'clock-seam': 'A clock stepped during the recording of ' + it + ', so one shift does not fit the whole night.',
      'strap-still': 'The strap shows no breathing movement at all in this recording.',
      'no-beats': 'The recording of ' + it + ' holds no heartbeat that this page can read.',
      'no-shared-time': 'The CPAP machine and ' + it + ' did not record at the same time.',
      'too-few-windows': 'An answer needs at least ' + MIN_WINDOWS + ' windows where both give a rate, which is one hour. This night has ' + r.used.length + '.'
    }[r.reason];
  }
  var LEFT = {
    'the-flow-holds-too-few-breaths': 'the flow holds under ' + BREATHS + ' breaths',
    'the-strap-did-not-record': 'the strap did not record',
    'the-strap-gives-no-rate': 'the strap gives no clear rate',
    'the-ecg-holds-too-few-clean-beats': 'the ECG has clean beats in under 80 % of the window',
    'the-ecg-gives-no-rate': 'the ECG gives no clear rate',
    'the-pulse-holds-too-few-clean-beats': 'the pulse has clean beats in under 80 % of the window',
    'the-pulse-gives-no-rate': 'the pulse gives no clear rate'
  };
  var badge = N.badgeOf(EV);
  function one(v) {
    return v.toFixed(1);
  }
  function tiles(r) {
    var leg = LEG[r.key];
    var left = Object.keys(r.excluded).map(function (k) {
      return r.excluded[k] + ': ' + LEFT[k];
    });
    var html =
      N.tile(badge(r.key), 'Windows compared', r.used.length + ' of ' + r.eligible, left.length ? left.join(' · ') : 'each window of 60 s has both rates') +
      N.tile(badge('flow'), 'Flow, typical minute', one(median(r.used.map(pick('flow')))) + ' br/min', leg.name + ': ' + one(median(r.used.map(pick(r.key)))) + ' br/min in the same windows');
    if (!r.change) return html + '<div class="fn-card nw-tile">' + none(why(r)) + '</div>';
    var a = r.agree;
    return (
      html +
      N.tile(
        badge('apart'),
        leg.title + ' against flow',
        a.mae.toFixed(2) + ' br/min apart',
        (follows(r) ? 'closer than chance: ' : 'not closer than chance: ') + 'the ' + leg.name + ' at other times of this night is ' + r.change.chance.toFixed(2) + ' apart'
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
    var it = 'the ' + LEG[r.key].name;
    return (
      '<p class="nw-note">' +
      esc(
        !follows(r)
          ? 'In this night ' + it + ' does not follow the changes of the flow more closely than chance. A close mean alone proves nothing, because a sleeper breathes at a nearly constant rate.'
          : r.agree.mae <= LIMIT
            ? 'In this night ' + it + ' follows the breathing that the CPAP machine measured, and it is close enough to stand in for it over a night. A single minute can still be wrong.'
            : 'In this night ' + it + ' follows the changes of the flow, but it is more than ' + LIMIT + ' br/min away on average, so it cannot stand in for the flow in this night.'
      ) +
      '</p>'
    );
  }
  var PAINT = { flow: '#F2B84B', strap: '#3DE0D0', ecg: '#8FB4FF', ppg: '#B98AFF' };
  /* Both rates over the night. A window without a rate breaks the line. */
  function chart(r, width) {
    var W = Math.max(320, Math.min(1180, Math.round(width || 1180))),
      H = W < 700 ? 240 : 320,
      L = 40,
      T = 12,
      B = 28;
    var all = r.windows
      .map(pick('flow'))
      .concat(r.windows.map(pick(r.key)))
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
    var h = ['<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Breathing rate over the night from the CPAP flow and from the ' + LEG[r.key].name + '">'];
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
    ['flow', r.key].forEach(function (k) {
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
  function legend(r) {
    function key(k, name) {
      return '<span><svg width="18" height="8" aria-hidden="true"><path d="M1 4H17" stroke="' + PAINT[k] + '" stroke-width="2"/></svg> ' + badge(k) + ' ' + esc(name) + '</span>';
    }
    return key('flow', 'CPAP flow') + ' · ' + key(r.key, { strap: 'chest strap', ecg: 'ECG, height of the R peaks', ppg: 'pulse, time between beats' }[r.key]) + ' (breaths per minute)';
  }
  function hourTable(r) {
    var hours = {};
    r.used.forEach(function (w) {
      var h = Math.floor(w.tMs / 3600000);
      if (!has(hours, h)) hours[h] = [];
      hours[h].push(w);
    });
    return N.table(
      ['hour from', 'windows', badge('flow') + ' flow (br/min)', badge(r.key) + ' ' + LEG[r.key].name + ' (br/min)', badge('apart') + ' apart (br/min)'],
      Object.keys(hours).map(function (h) {
        var w = hours[h];
        return row([
          clock(h * 3600000).slice(0, 5),
          w.length,
          cell(median(w.map(pick('flow'))), one),
          cell(median(w.map(pick(r.key))), one),
          cell(
            mean(
              w.map(function (o) {
                return Math.abs(o[r.key] - o.flow);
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
  // `note` is the markup below the tiles
  function renderLeg(doc, r, note) {
    var id = LEG[r.key].id;
    var put = function (name, html) {
      doc.getElementById(name + id).innerHTML = html;
    };
    var show = function (name, on) {
      doc.getElementById(name + id).hidden = !on;
    };
    var some = r.used.length > 0;
    doc.getElementById('verdict' + id).textContent = JSON.stringify(verdictOf(r), null, 1);
    put('tiles', (some ? tiles(r) : '<div class="fn-card">' + none(why(r)) + N.clockNote(r.clock, badge('flow')) + '</div>') + note);
    show('cChart', some);
    show('cHours', some);
    if (!some) return;
    put('chartBadge', legend(r));
    put('chart', chart(r, doc.getElementById('chart' + id).clientWidth));
    put('reading', reading(r));
    put('hours', hourTable(r) + N.clockNote(r.clock, badge('flow')));
  }
  function render(doc, r) {
    doc.getElementById('result').hidden = false;
    N.nightTag(doc, r, 'mask on');
    // the three legs read the same flow files, so one note; when no file gave a run, the reason of the night says why
    var left = r.t0Ms === null ? '' : N.leftNote(r.left, badge('flow'));
    [r].concat(r.beside).forEach(function (leg) {
      renderLeg(doc, leg, leg === r && left ? '<div class="fn-card nw-tile">' + left + '</div>' : '');
    });
  }

  function run(doc, files) {
    var recs = [],
      companions = [],
      blanks = {},
      chest = [],
      seams = 0,
      beats = { ecg: { files: 0, runs: [], seams: 0 }, ppg: { files: 0, runs: [], seams: 0 } };
    function strap(file, name) {
      return Promise.resolve(readChest(file, blanks[name])).then(function (c) {
        chest.push(c);
      });
    }
    strap.pieces = true;
    function beatsWith(key, read) {
      return function (body, name) {
        var got = read(body, blanks[name]);
        beats[key].files++;
        if (got) beats[key].runs.push(got);
      };
    }
    function steps(key) {
      return function (body) {
        beats[key].seams += seamCount(body);
      };
    }
    doc.getElementById('status').textContent = 'reading, the signal files take some time …';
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
        ecgSeams: steps('ecg'),
        ppgSeams: steps('ppg'),
        chest: strap,
        ecg: beatsWith('ecg', ecgBeats),
        ppg: beatsWith('ppg', ppgBeats)
      },
      {
        flow: 'a flow file',
        clock: 'the clock file',
        blanks: 'a file of blank spans',
        seams: 'a file of clock steps',
        ecgSeams: 'a file of clock steps',
        ppgSeams: 'a file of clock steps',
        chest: 'a strap file',
        ecg: 'an ECG file',
        ppg: 'a pulse file'
      }
    ).then(function (status) {
      var r = analyse(recs, companions, chest, seams, beats);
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
    ecgBeats: ecgBeats,
    ppgBeats: ppgBeats,
    beatRate: beatRate,
    analyse: analyse,
    verdictOf: verdictOf,
    render: render,
    run: run
  };
  root.BreathingRateNight = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  N.onFiles(run);
})(typeof self !== 'undefined' ? self : globalThis);
