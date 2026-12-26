/*
 * clock-agreement-night.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ONE NIGHT'S CLOCK AGREEMENT — the landing page for the monitor's "Clocks" click.
 *
 * Every fused report on the Nights page joins streams from devices that each keep their own time. This
 * page answers the question that comes before all of them: did the devices' clocks agree all night, and
 * where did one step? (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §2a, §2c)
 *
 * WHAT IT READS. `*_PMDARRIVAL.csv` holds one row for each radio packet: the capture host's stamp and the
 * device's own stamp for the same packet. That is the {device, host} pair `DexClock.hostAxis` is built
 * on, so the RATE here is that function's and never a second estimator (CLAUDE.md §🔒.7).
 * `Tepna_*_CLOCK.csv` says how far the host's own clock could be trusted while it was the reference.
 *
 * WHAT IT CANNOT SAY. A packet's host stamp includes the time the packet waited on the link. That delay
 * is constant for one connection and different for the next one, so a FIXED offset between two devices is
 * not readable from this record. Only a CHANGE of the offset is. The page prints changes and names that limit.
 */
(function (root) {
  'use strict';
  var MIN = 60000;
  /* A step is a level change between the five minutes before a point and the five minutes after it, with
     the stream's own steady rate taken out. The limit is about twice the largest level change (106 ms)
     that a steady night showed over seven archived nights of 2026-12. The Verity's motion stream made
     it: that stream sends few packets a minute, and each waits about 95 ms more or less on the link. */
  var STEP_MS = 200;
  var STEP_SIDE = 5; // one-minute bins on each side
  var NEAR_MS = STEP_SIDE * MIN; // how closely a step is placed
  var SILENCE_MS = 5000; // a packet gap this long can be a new connection, which has a new link delay
  var RESET_MS = 1000; // a device counter that runs back further than this has started again
  var PAIR_MIN_BINS = 2 * STEP_SIDE; // a start level and an end level, with no bin in both

  function fin(x) {
    return typeof x === 'number' && isFinite(x);
  }
  function median(a) {
    if (!a.length) return null;
    var s = a.slice().sort(function (x, y) {
      return x - y;
    });
    var h = s.length >> 1;
    return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
  }

  /* ── files ─────────────────────────────────────────────────────────────────────────────────────── */
  // The device comes from the file name's MODEL word. A serial is in that name too, and no page prints it.
  var KINDS = [
    { re: /Polar_H10_/, dev: 'h10', name: 'H10' },
    { re: /Polar_VeritySense_/, dev: 'verity', name: 'Verity' },
    { re: /Wellue_O2Ring/, dev: 'ring', name: 'O2Ring' },
    { re: /Muse_/, dev: 'muse', name: 'Muse' }
  ];
  function classify(name) {
    var base = String(name || '')
      .split('/')
      .pop();
    if (/^Tepna_\d{14}_CLOCK\.csv$/.test(base)) return { role: 'host' };
    if (!/_PMDARRIVAL\.csv$/.test(base)) return null;
    for (var i = 0; i < KINDS.length; i++) if (KINDS[i].re.test(base)) return { role: 'arrival', dev: KINDS[i].dev, name: KINDS[i].name };
    return { role: 'arrival', dev: 'other', name: 'another device' };
  }

  function columns(line) {
    var ix = {};
    String(line || '')
      .replace(/^\ufeff/, '')
      .trim()
      .split(';')
      .forEach(function (k, i) {
        ix[k] = i;
      });
    return ix;
  }

  /* One arrival file → its measurements, each cut where the device counter started again.
     A row with no device stamp is COUNTED and never placed: the ring's frames carry none. */
  function parseArrival(text) {
    var lines = String(text || '').split('\n');
    var ix = columns(lines[0]);
    if (ix['Phone timestamp'] == null || ix.meas == null || ix.last_sensor_ns == null) return { ok: false, reason: lines[0].trim() ? 'not-an-arrival-log' : 'empty-file', meas: [] };
    var by = {},
      order = [],
      bad = 0;
    for (var i = 1; i < lines.length; i++) {
      var ln = lines[i];
      if (!ln) continue;
      var c = ln.split(';');
      var m = c[ix.meas];
      var t = c.length > ix.last_sensor_ns ? root.DexClock.parseTimestamp(c[0]) : null;
      if (!t || !m) {
        bad++;
        continue;
      }
      var g = by[m];
      if (!g) {
        g = by[m] = { meas: m, rows: 0, unstamped: 0, segs: [], cur: null };
        order.push(g);
      }
      g.rows++;
      var ns = c[ix.last_sensor_ns].trim();
      if (!/^\d+$/.test(ns)) {
        g.unstamped++;
        continue;
      }
      var v = BigInt(ns);
      var s = g.cur;
      var d = s ? Number(v - s.ns0) / 1e6 : 0;
      if (!s || d < s.top - RESET_MS) {
        s = g.cur = { ns0: v, top: 0, host: [], dev: [] };
        g.segs.push(s);
        d = 0;
      }
      if (d > s.top) s.top = d;
      s.host.push(t.tMs);
      s.dev.push(d);
    }
    order.forEach(function (x) {
      delete x.cur;
    });
    return { ok: true, reason: order.length ? null : 'no-packets', meas: order, bad: bad };
  }

  /* ── one device clock against the host ─────────────────────────────────────────────────────────── */
  // one-minute medians of (host − device), keyed on the wall-clock minute so that devices share one grid
  function minuteBins(seg) {
    var h0 = seg.host[0];
    var out = [],
      cur = null;
    for (var i = 0; i < seg.host.length; i++) {
      var k = Math.floor(seg.host[i] / MIN);
      if (!cur || k > cur.k) {
        cur = { k: k, v: [], gap: 0 };
        out.push(cur);
      }
      if (i > 0) cur.gap = Math.max(cur.gap, seg.host[i] - seg.host[i - 1]);
      cur.v.push(seg.host[i] - h0 - seg.dev[i]);
    }
    return out.map(function (b) {
      return { k: b.k, tMs: b.k * MIN, ms: median(b.v), n: b.v.length, gapMs: b.gap };
    });
  }

  function level(bins, a, b) {
    return median(
      bins.slice(a, b).map(function (x) {
        return x.ms;
      })
    );
  }

  /* Every place where the level moved by STEP_MS or more, one entry for each run of flagged minutes.
     The steady rate is the MEDIAN of the stream's own level changes. The end-to-end rate would carry the
     step itself, and one 50 s step would then flag every other minute of the night. */
  function findSteps(bins) {
    var moves = [];
    for (var i = STEP_SIDE; i + STEP_SIDE <= bins.length; i++) {
      var across = bins[i + (STEP_SIDE >> 1)].tMs - bins[i - 1 - (STEP_SIDE >> 1)].tMs;
      moves.push({ bin: bins[i], across: across, ms: level(bins, i, i + STEP_SIDE) - level(bins, i - STEP_SIDE, i) });
    }
    var rate = median(
      moves.map(function (m) {
        return m.ms / m.across;
      })
    );
    var out = [],
      best = null;
    moves.forEach(function (m) {
      var ms = m.ms - rate * m.across;
      if (best && (Math.abs(ms) < STEP_MS || ms > 0 !== best.ms > 0)) best = null;
      if (Math.abs(ms) < STEP_MS) return;
      if (!best) {
        best = { tMs: null, ms: 0, gapMs: null };
        out.push(best);
      }
      if (Math.abs(ms) > Math.abs(best.ms)) {
        best.tMs = m.bin.tMs;
        best.ms = ms;
        best.gapMs = m.bin.gapMs;
      }
    });
    return out;
  }

  /* The longest stretch that no step touches, as [from, to) indices. A rate is a statement about one
     continuous clock, so a rate read across a step would be neither the rate nor the step. A step is
     placed to within its five-minute window, so that window is left out on both sides. */
  function longestStretch(seg, steps) {
    var best = [0, 0],
      from = 0,
      i = 0;
    function take(to) {
      if (to - from > best[1] - best[0]) best = [from, to];
    }
    steps.forEach(function (s) {
      while (i < seg.host.length && seg.host[i] < s.tMs - NEAR_MS) i++;
      take(i);
      while (i < seg.host.length && seg.host[i] < s.tMs + NEAR_MS) i++;
      from = i;
    });
    take(seg.host.length);
    return best;
  }

  function axisOf(seg, from, to) {
    var anchors = [];
    for (var i = from; i < to; i++) anchors.push({ devMs: seg.dev[i], hostMs: seg.host[i] - seg.host[0] });
    return root.DexClock.hostAxis(anchors);
  }
  // why this device column is not a clock that can be compared, or null when it is one
  function refusal(ax) {
    if (!ax.ok) return ax.reason;
    if (ax.deviceDrawn) return ax.drawnReason;
    return ax.independent ? null : ax.inertReason;
  }

  function stream(file, meas, seg, part, parts) {
    var last = seg.host.length - 1;
    var whole = axisOf(seg, 0, seg.host.length);
    var why = refusal(whole);
    var out = {
      dev: file.dev,
      name: file.name,
      meas: meas,
      part: part,
      parts: parts,
      t0Ms: seg.host[0],
      t1Ms: seg.host[last],
      n: seg.host.length,
      reason: why,
      // the axis's own reading of a DRAWN device column, or null when the axis gave none
      deviceDrawn: whole.deviceDrawn == null ? null : whole.deviceDrawn,
      bins: [],
      steps: [],
      ppm: null,
      ppmUncertainty: null,
      jitterMs: null,
      rateN: null,
      rateFromMs: null,
      rateToMs: null
    };
    if (why) return out;
    out.bins = minuteBins(seg);
    out.steps = findSteps(out.bins);
    var cut = longestStretch(seg, out.steps);
    var ax = axisOf(seg, cut[0], cut[1]);
    out.reason = refusal(ax);
    if (out.reason) return out;
    out.ppm = ax.ppm;
    out.ppmUncertainty = ax.stability ? ax.stability.ppmUncertainty : null;
    out.jitterMs = ax.stackJitterMs;
    out.rateN = cut[1] - cut[0];
    out.rateFromMs = seg.host[cut[0]];
    out.rateToMs = seg.host[cut[1] - 1];
    return out;
  }

  /* ── the host's own clock ──────────────────────────────────────────────────────────────────────── */
  function parseHostClock(text) {
    var lines = String(text || '').split('\n');
    var ix = columns(lines[0]);
    if (ix['Phone timestamp'] == null || ix.trust == null) return [];
    var rows = [];
    for (var i = 1; i < lines.length; i++) {
      var c = lines[i].trim().split(';');
      var t = c.length > ix.trust ? root.DexClock.parseTimestamp(c[0]) : null;
      if (!t) continue;
      var ab = ix.capture_absorbed_sec == null ? '' : c[ix.capture_absorbed_sec];
      rows.push({
        tMs: t.tMs,
        trust: c[ix.trust] || null,
        reason: (ix.reason != null && c[ix.reason]) || null,
        absorbedSec: ab != null && ab !== '' && fin(Number(ab)) ? Number(ab) : null
      });
    }
    return rows;
  }
  /* The host's record over [t0, t1]. The daemon writes a row about every two minutes, so a stretch with no
     row for ten is a stretch that nobody measured, and it is counted apart from a clock judged untrusted. */
  var HOST_GAP_MS = 10 * MIN;
  function hostSummary(rows, t0, t1) {
    var all = rows
      .filter(function (r) {
        return r.tMs >= t0 && r.tMs <= t1;
      })
      .sort(function (x, y) {
        return x.tMs - y.tMs;
      });
    if (!all.length)
      return { n: 0, reason: rows.length ? 'no-row-in-this-night' : 'no-host-clock-log', good: null, bad: [], unread: [], absorbedSec: null, absorbedReason: 'no-reading', absorbedReadings: [] };
    var bad = [],
      unread = [],
      good = 0,
      at = t0,
      ab = [];
    all.forEach(function (r) {
      if (r.tMs - at > HOST_GAP_MS) unread.push({ fromMs: at, toMs: r.tMs });
      at = r.tMs;
      if (r.absorbedSec != null) ab.push(r.absorbedSec);
      if (r.trust === 'disciplined') good++;
      else bad.push({ tMs: r.tMs, trust: r.trust, reason: r.reason });
    });
    if (t1 - at > HOST_GAP_MS) unread.push({ fromMs: at, toMs: t1 });
    return {
      n: all.length,
      reason: null,
      good: good,
      bad: bad,
      unread: unread,
      /* A STEP IS A CHANGE, SO IT NEEDS TWO READINGS. `capture_absorbed_sec` is the signed host offset of
         one row, so the step is the spread of those offsets. With one reading the spread is 0 by
         arithmetic, and the page then said that the capture took up no host step. That sentence came
         from no measurement, so one reading gives null with its reason. */
      absorbedSec: ab.length > 1 ? Math.max.apply(null, ab) - Math.min.apply(null, ab) : null,
      absorbedReason: ab.length > 1 ? null : ab.length ? 'one-reading' : 'no-reading',
      absorbedReadings: ab
    };
  }

  /* ── the night ─────────────────────────────────────────────────────────────────────────────────── */
  function near(a, b) {
    return Math.abs(a.tMs - b.tMs) <= NEAR_MS && a.ms > 0 === b.ms > 0;
  }
  function covers(s, tMs) {
    return !s.reason && s.t0Ms <= tMs - NEAR_MS && s.t1Ms >= tMs + NEAR_MS;
  }
  function shows(s, x) {
    return s.steps.some(function (y) {
      return near(x, y);
    });
  }
  /* WHOSE STEP IS IT. One device clock stamps every stream of that device, so a step in the clock is in all
     of them; a step in one stream alone is late delivery. The streams of one device also share one radio
     link, so a step in all of them is the clock or the link, and the page says both. A step that two
     devices show at once, in the same direction, is the one clock they share: the host's. */
  function judgeSteps(streams) {
    var found = [];
    streams.forEach(function (s) {
      s.steps.forEach(function (x) {
        var twins = streams.filter(function (o) {
          return o !== s && o.dev === s.dev && o.meas !== s.meas && (covers(o, x.tMs) || shows(o, x));
        });
        var agree = twins.filter(function (o) {
          return shows(o, x);
        });
        found.push({
          dev: s.dev,
          name: s.name,
          meas: s.meas,
          tMs: x.tMs,
          ms: x.ms,
          gapMs: x.gapMs,
          twins: twins.length,
          agree: agree.length,
          kind: !twins.length ? 'single-stream' : agree.length === twins.length ? 'device' : 'one-stream'
        });
      });
    });
    // one line for each device step: its other streams repeat it
    var out = [];
    found
      .sort(function (x, y) {
        return x.tMs - y.tMs;
      })
      .forEach(function (x) {
        if (
          x.kind === 'device' &&
          out.some(function (o) {
            return o.dev === x.dev && o.kind === 'device' && near(o, x);
          })
        )
          return;
        out.push(x);
      });
    out.forEach(function (x) {
      x.host =
        x.kind !== 'one-stream' &&
        out.some(function (o) {
          return o.dev !== x.dev && o.kind !== 'one-stream' && near(o, x);
        });
    });
    out.forEach(function (x) {
      if (x.host) x.kind = 'host';
      else if (x.kind !== 'one-stream' && x.gapMs >= SILENCE_MS) x.kind = 'reconnect';
      delete x.host;
    });
    return out;
  }

  // how far the offset between two streams moved over the minutes that both have
  function pair(a, b) {
    var at = {};
    b.bins.forEach(function (x) {
      at[x.k] = x.ms;
    });
    var d = [];
    a.bins.forEach(function (x) {
      if (at[x.k] != null) d.push({ k: x.k, ms: x.ms - at[x.k] });
    });
    var out = { a: a.name, b: b.name, aMeas: a.meas, bMeas: b.meas, minutes: d.length, changeMs: null, rangeMs: null, reason: null };
    if (d.length < PAIR_MIN_BINS) {
      out.reason = d.length ? 'under-' + PAIR_MIN_BINS + '-shared-minutes' : 'never-recorded-together';
      return out;
    }
    var lv = [];
    for (var i = 0; i + STEP_SIDE <= d.length; i++) lv.push(level(d, i, i + STEP_SIDE));
    out.changeMs = lv[lv.length - 1] - lv[0];
    out.rangeMs =
      lv.reduce(function (m, v) {
        return Math.max(m, v);
      }) -
      lv.reduce(function (m, v) {
        return Math.min(m, v);
      });
    return out;
  }

  // the stream that speaks for a device: the steadiest of those that cover most of its longest one
  function speaker(list) {
    var top = Math.max.apply(
      null,
      list.map(function (s) {
        return s.t1Ms - s.t0Ms;
      })
    );
    return list
      .filter(function (s) {
        return s.t1Ms - s.t0Ms >= 0.9 * top;
      })
      .sort(function (x, y) {
        return x.jitterMs - y.jitterMs;
      })[0];
  }

  function streamsOf(file, parsed) {
    var out = [];
    parsed.meas.forEach(function (m) {
      m.segs.forEach(function (g, i) {
        out.push(stream(file, m.meas, g, i + 1, m.segs.length));
      });
    });
    return out;
  }

  function analyse(streams, hostRows) {
    var used = streams.filter(function (s) {
      return !s.reason;
    });
    var by = {},
      order = [];
    used.forEach(function (s) {
      if (!by[s.dev]) {
        by[s.dev] = [];
        order.push(s.dev);
      }
      by[s.dev].push(s);
    });
    var lead = order.map(function (k) {
      return speaker(by[k]);
    });
    var pairs = [],
      controls = [];
    lead.forEach(function (a, i) {
      lead.slice(i + 1).forEach(function (b) {
        pairs.push(pair(a, b));
      });
      // two streams of ONE device share one clock, so what moves between them is the floor of this method
      by[a.dev].forEach(function (o) {
        if (o.meas === a.meas) return;
        var c = pair(a, o);
        if (!c.reason) controls.push(c);
      });
    });
    var t0 = null,
      t1 = null;
    used.forEach(function (s) {
      if (t0 == null || s.t0Ms < t0) t0 = s.t0Ms;
      if (t1 == null || s.t1Ms > t1) t1 = s.t1Ms;
    });
    return {
      streams: streams,
      lead: lead,
      steps: judgeSteps(used),
      pairs: pairs,
      controls: controls,
      t0Ms: t0,
      t1Ms: t1,
      host: t0 == null ? null : hostSummary(hostRows, t0, t1),
      reason: used.length ? null : streams.length ? 'no-device-clock-in-these-files' : 'no-packet-arrival-log'
    };
  }

  /* ── the page ──────────────────────────────────────────────────────────────────────────────────── */
  var EV = {
    rate: ['measured', 'DexClock.hostAxis over this stream’s packet stamps: the running-median rate of the device clock against the host clock'],
    jitter: ['measured', 'half the interquartile range of what the running median removed — a lower bound on the link’s delivery jitter'],
    shift: ['measured', 'one-minute medians of (host stamp − device stamp), as change from the first shared minutes'],
    step: ['emerging', 'a level change of ' + STEP_MS + ' ms or more between five-minute medians — the limit was set on seven archived nights, and no outside clock has checked it'],
    cause: ['heuristic', 'whose step it is: read from which streams moved together, never measured directly'],
    host: ['measured', 'the capture host’s own chrony state, one row about every two minutes']
  };
  var CAUSE = {
    host: 'The host clock. More than one device moved at the same time, in the same direction.',
    reconnect: 'A new connection. The packets stopped first, and a new connection has a new link delay.',
    device: 'This device. All its streams moved, so its clock stepped or its link began to hold packets.',
    'single-stream': 'This device has one stream, so its clock and its link cannot be told apart.',
    'one-stream': 'Not the clock. The other streams of this device did not move, so this one was delivered late.'
  };
  var STREAM_NAME = { ecg: 'ECG', acc: 'motion', ppg: 'optical', ppi: 'beat intervals', gyro: 'gyroscope', mag: 'magnetometer', MUSE_FRAME: 'all sensors', OXYLIVE_DURATION_S: 'seconds counter' };
  function esc(x) {
    return String(x).replace(/[&<>"']/g, function (c) {
      return '&#' + c.charCodeAt(0) + ';';
    });
  }
  function badge(k) {
    return root.MetricRegistry ? root.MetricRegistry.badge(EV[k][0], EV[k][1]) : '';
  }
  function two(n) {
    return (n < 10 ? '0' : '') + n;
  }
  function clock(tMs) {
    var d = new Date(tMs);
    return two(d.getUTCHours()) + ':' + two(d.getUTCMinutes());
  }
  function day(tMs) {
    return new Date(tMs).toISOString().slice(0, 10);
  }
  function signed(x, d) {
    return (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
  }
  function len(ms) {
    return ms >= 60 * MIN ? (ms / (60 * MIN)).toFixed(1) + ' h' : Math.round(ms / MIN) + ' min';
  }
  function moved(ms) {
    return Math.abs(ms) >= 1000 ? signed(ms / 1000, 1) + ' s' : signed(ms, 0) + ' ms';
  }
  function streamName(m) {
    return STREAM_NAME[m] || m;
  }
  function row(cells, tag) {
    return (
      '<tr>' +
      cells
        .map(function (c) {
          return '<' + (tag || 'td') + '>' + c + '</' + (tag || 'td') + '>';
        })
        .join('') +
      '</tr>'
    );
  }
  function table(head, rows) {
    return '<div class="ca-scroll"><table class="ca-table"><thead>' + row(head, 'th') + '</thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }
  function none(text) {
    return '<p class="fn-empty">' + esc(text) + '</p>';
  }

  function headline(r) {
    var clockSteps = r.steps.filter(function (s) {
      return s.kind !== 'one-stream';
    });
    var top = null;
    r.pairs.forEach(function (p) {
      if (p.rangeMs != null && (!top || p.rangeMs > top.rangeMs)) top = p;
    });
    var stepped =
      !!top &&
      clockSteps.some(function (s) {
        return s.name === top.a || s.name === top.b;
      });
    var tiles = [];
    tiles.push([
      'Steps in the night',
      String(clockSteps.length),
      clockSteps.length
        ? clockSteps
            .map(function (s) {
              return s.name + ' ' + clock(s.tMs);
            })
            .join(' · ')
        : 'no level change of ' + STEP_MS + ' ms or more',
      'step'
    ]);
    tiles.push(
      top
        ? [
            'Largest shift between two devices',
            moved(top.rangeMs).replace('+', ''),
            top.a + ' and ' + top.b + ', over ' + len(top.minutes * MIN) + ' together' + (stepped ? ' · a step is in it' : ''),
            'shift'
          ]
        : ['Largest shift between two devices', '—', r.lead.length < 2 ? 'fewer than two devices have a clock here' : 'no two devices have enough shared time', null]
    );
    var h = r.host;
    tiles.push(
      h && h.n
        ? ['Host clock trusted', h.good + ' of ' + h.n, 'readings' + (h.unread.length ? ' · ' + h.unread.length + ' stretch(es) with no reading' : ' · no gap over ten minutes'), 'host']
        : ['Host clock trusted', '—', h && h.reason === 'no-row-in-this-night' ? 'the host clock log has no row in this night' : 'no host clock log in these files', null]
    );
    return tiles
      .map(function (t) {
        return (
          '<div class="fn-card ca-tile"><div class="ca-k">' +
          (t[3] ? badge(t[3]) + ' ' : '') +
          esc(t[0]) +
          '</div><div class="ca-v">' +
          esc(t[1]) +
          '</div><div class="ca-s">' +
          esc(t[2]) +
          '</div></div>'
        );
      })
      .join('');
  }

  function stepTable(r) {
    if (!r.steps.length) return none('No stream moved by ' + STEP_MS + ' ms or more. The first and the last five minutes of each stream are not examined.');
    return table(
      ['time', 'device', 'stream', badge('step') + ' moved', badge('cause') + ' whose step'],
      r.steps.map(function (s) {
        return row([clock(s.tMs), esc(s.name), esc(streamName(s.meas)), moved(s.ms), '<span class="ca-why">' + esc(CAUSE[s.kind]) + '</span>']);
      })
    );
  }
  function pairRow(p) {
    var who = p.a === p.b ? esc(p.a) + ' ' + esc(streamName(p.aMeas)) + ' · ' + esc(streamName(p.bMeas)) : esc(p.a) + ' · ' + esc(p.b);
    if (p.reason)
      return row([who, p.minutes ? p.minutes + ' min' : '—', '—', '<span class="ca-why">' + (p.minutes ? 'fewer than ' + PAIR_MIN_BINS + ' shared minutes' : 'never recorded together') + '</span>']);
    return row([who, len(p.minutes * MIN), moved(p.changeMs), moved(p.rangeMs).replace('+', '')]);
  }
  function pairTable(r) {
    if (!r.pairs.length) return none('Fewer than two devices have a clock in these files, so there is no pair to compare.');
    var head = ['pair', 'together', badge('shift') + ' start to end', badge('shift') + ' widest'];
    return (
      table(head, r.pairs.map(pairRow)) +
      (r.controls.length
        ? '<p class="ca-note">Control: two streams of ONE device share one clock. What moves between them is the link, and it is the smallest shift this page can resolve.</p>' +
          table(head, r.controls.map(pairRow))
        : '<p class="ca-note">No device here has two streams, so the smallest shift this page can resolve is not measured for this night.</p>')
    );
  }
  function streamTable(r) {
    var good = [],
      refused = {},
      order = [];
    r.streams.forEach(function (s) {
      if (!s.reason) {
        good.push(s);
        return;
      }
      var k = s.name + '|' + s.meas + '|' + s.reason;
      if (!refused[k]) {
        refused[k] = { s: s, n: 0, ms: 0 };
        order.push(refused[k]);
      }
      refused[k].n++;
      refused[k].ms += s.t1Ms - s.t0Ms;
    });
    good.sort(function (a, b) {
      return a.name < b.name ? -1 : a.name > b.name ? 1 : a.t0Ms - b.t0Ms;
    });
    var html = good.length
      ? table(
          ['device', 'stream', 'from', 'to', 'packets', badge('rate') + ' rate (ppm)', badge('jitter') + ' link jitter', 'rate read over'],
          good.map(function (s) {
            return row([
              esc(s.name),
              esc(streamName(s.meas)),
              clock(s.t0Ms),
              clock(s.t1Ms),
              String(s.n),
              signed(s.ppm, 1) + (fin(s.ppmUncertainty) ? ' ± ' + s.ppmUncertainty.toFixed(1) : ' <span class="ca-why">(error not measured)</span>') + (s.ppm < 0 ? ' fast' : s.ppm > 0 ? ' slow' : ''),
              s.jitterMs.toFixed(0) + ' ms',
              len(s.rateToMs - s.rateFromMs) + ', ' + s.rateN + ' packets'
            ]);
          })
        )
      : none('No stream in these files has a device clock that can be compared.');
    if (order.length)
      html +=
        '<p class="ca-note">Not a clock, so not compared:</p>' +
        table(
          ['device', 'stream', 'recorded', 'why'],
          order.map(function (o) {
            return row([esc(o.s.name), esc(streamName(o.s.meas)), len(o.ms), '<span class="ca-why">' + esc(o.s.reason) + '</span>']);
          })
        );
    return html;
  }
  function hostTable(r) {
    var h = r.host;
    if (!h.n)
      return none(
        h.reason === 'no-row-in-this-night'
          ? 'The host clock log in these files has no row between ' + clock(r.t0Ms) + ' and ' + clock(r.t1Ms) + '.'
          : 'No host clock log (Tepna_…_CLOCK.csv) in these files. The host’s own clock is the reference here, and nothing in this set says how good it was.'
      );
    var html = '<p class="ca-note">' + badge('host') + ' ' + h.good + ' of ' + h.n + ' readings say that the host clock was disciplined by its time source.';
    html +=
      h.absorbedSec == null
        ? h.absorbedReason === 'one-reading'
          ? ' One reading in this night gives the host offset (' +
            h.absorbedReadings[0].toFixed(1) +
            ' s). A step is a change between two readings, so the log does not say whether the capture took up a host step.'
          : ' The log does not say whether the capture took up a host step.'
        : h.absorbedSec
          ? ' The capture took up ' + h.absorbedSec.toFixed(1) + ' s of host steps in this night.'
          : ' The capture took up no host step.';
    html += '</p>';
    if (h.bad.length)
      html += table(
        ['time', 'state', 'reason'],
        h.bad.slice(0, 40).map(function (b) {
          return row([clock(b.tMs), esc(b.trust || 'not stated'), '<span class="ca-why">' + esc(b.reason || 'not stated') + '</span>']);
        })
      );
    if (h.bad.length > 40) html += none(h.bad.length - 40 + ' more readings are not listed.');
    if (h.unread.length)
      html += none(
        'No reading: ' +
          h.unread
            .map(function (u) {
              return clock(u.fromMs) + '–' + clock(u.toMs);
            })
            .join(' · ') +
          '. The host clock was not measured there.'
      );
    return html;
  }

  var COL = { h10: '#3DE0D0', verity: '#B98AFF', ring: '#FFB84D', muse: '#7FD8FF', other: '#9FB0C3' };
  function niceStep(span, want) {
    var raw = span / want,
      p = Math.pow(10, Math.floor(Math.log10(raw)));
    var f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  }
  /* One line for each recording of each device's speaking stream: how far its stamps moved against the
     host since that recording began. A straight slope is a steady rate. A jump is a step. A minute with no
     packet breaks the line, and nothing is drawn across it. */
  /* Drawn at the width of its container, so that the labels keep their size on a phone. */
  function chart(r, width) {
    var W = Math.max(320, Math.min(1180, Math.round(width || 1180))),
      H = W < 700 ? 280 : 360,
      L = 64,
      R = 92,
      T = 14,
      B = 30;
    var lines = r.streams.filter(function (s) {
      return (
        !s.reason &&
        r.lead.some(function (l) {
          return l.dev === s.dev && l.meas === s.meas;
        })
      );
    });
    var lo = 0,
      hi = 0;
    lines.forEach(function (s) {
      s.bins.forEach(function (b) {
        var v = b.ms - s.bins[0].ms;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      });
    });
    var pad = Math.max(50, (hi - lo) * 0.06);
    lo -= pad;
    hi += pad;
    var x = function (t) {
      return L + ((W - L - R) * (t - r.t0Ms)) / (r.t1Ms - r.t0Ms);
    };
    var y = function (v) {
      return T + ((H - T - B) * (hi - v)) / (hi - lo);
    };
    var o = ['<svg class="fn-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Change of host stamp minus device stamp through the night, one line for each device">'];
    var st = niceStep(hi - lo, 6);
    for (var v = Math.ceil(lo / st) * st; v <= hi; v += st)
      o.push(
        '<line class="' +
          (Math.abs(v) < st / 1e6 ? 'fn-axis' : 'fn-grid') +
          '" x1="' +
          L +
          '" x2="' +
          (W - R) +
          '" y1="' +
          y(v).toFixed(1) +
          '" y2="' +
          y(v).toFixed(1) +
          '"/><text class="fn-tick" x="' +
          (L - 6) +
          '" y="' +
          (y(v) + 3.5).toFixed(1) +
          '" text-anchor="end">' +
          esc(moved(Math.abs(v) < st / 1e6 ? 0 : v)) +
          '</text>'
      );
    var hrs = (r.t1Ms - r.t0Ms) / (60 * MIN),
      ev = (hrs > 12 ? 2 : hrs > 2 ? 1 : 0.25) * 60 * MIN;
    while (((W - L - R) * ev) / (r.t1Ms - r.t0Ms) < 40) ev *= 2;
    for (var t = Math.ceil(r.t0Ms / ev) * ev; t <= r.t1Ms; t += ev) o.push('<text class="fn-tick" x="' + x(t).toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle">' + clock(t) + '</text>');
    ((r.host && r.host.bad) || []).forEach(function (b) {
      o.push(
        '<rect x="' +
          (x(b.tMs) - 1.5).toFixed(1) +
          '" y="' +
          T +
          '" width="3" height="' +
          (H - T - B) +
          '" fill="#ff6b6b" opacity=".25"><title>' +
          esc(clock(b.tMs) + ' host clock: ' + (b.trust || 'not stated')) +
          '</title></rect>'
      );
    });
    r.steps.forEach(function (s) {
      if (s.kind === 'one-stream') return;
      o.push(
        '<line x1="' +
          x(s.tMs).toFixed(1) +
          '" x2="' +
          x(s.tMs).toFixed(1) +
          '" y1="' +
          T +
          '" y2="' +
          (H - B) +
          '" stroke="' +
          COL[s.dev] +
          '" stroke-dasharray="3 3"><title>' +
          esc(s.name + ' ' + moved(s.ms) + ' at ' + clock(s.tMs)) +
          '</title></line>'
      );
    });
    var ends = [];
    lines.forEach(function (s) {
      var d = '',
        k = null;
      s.bins.forEach(function (b) {
        d += (k != null && b.k === k + 1 ? 'L' : 'M') + x(Math.max(b.tMs, s.t0Ms)).toFixed(1) + ' ' + y(b.ms - s.bins[0].ms).toFixed(1);
        k = b.k;
      });
      o.push('<path d="' + d + '" fill="none" stroke="' + COL[s.dev] + '" stroke-width="1.6"><title>' + esc(s.name + ' ' + streamName(s.meas)) + '</title></path>');
      var z = s.bins[s.bins.length - 1];
      ends.push({ x: x(z.tMs) + 6, y: y(z.ms - s.bins[0].ms), name: s.name, col: COL[s.dev] });
    });
    ends.sort(function (a, b) {
      return a.y - b.y;
    });
    ends.forEach(function (e, i) {
      for (var j = 0; j < i; j++) if (Math.abs(ends[j].x - e.x) < 60 && e.y - ends[j].y < 13) e.y = ends[j].y + 13;
      o.push('<text x="' + e.x.toFixed(1) + '" y="' + (e.y + 4).toFixed(1) + '" fill="' + e.col + '" font-size="12" font-weight="600">' + esc(e.name) + '</text>');
    });
    o.push('</svg>');
    return o.join('');
  }

  var REASON = {
    'no-packet-arrival-log': 'None of these files is a packet arrival log (…_PMDARRIVAL.csv), or every one of them is empty.',
    'no-device-clock-in-these-files': 'These files hold packets, but no device in them has a clock that can be compared with the host.'
  };
  function render(doc, r) {
    var put = function (id, html) {
      doc.getElementById(id).innerHTML = html;
    };
    var main = doc.getElementById('result');
    main.hidden = false;
    var ok = !r.reason;
    put('tiles', ok ? headline(r) : '<div class="fn-card">' + none(REASON[r.reason]) + '</div>');
    ['cChart', 'cSteps', 'cPairs', 'cHost'].forEach(function (id) {
      doc.getElementById(id).hidden = !ok;
    });
    doc.getElementById('cStreams').hidden = !r.streams.length;
    put('streams', streamTable(r));
    // a refusal takes the name of the night before away
    doc.getElementById('nightTag').textContent = ok ? day(r.t0Ms) + ' ' + clock(r.t0Ms) + ' to ' + clock(r.t1Ms) : 'no night loaded';
    if (!ok) return;
    put('chartBadge', badge('shift') + ' host stamp − device stamp, one-minute medians, from the start of each recording');
    put('chart', chart(r, doc.getElementById('chart').clientWidth));
    put('steps', stepTable(r));
    put('pairs', pairTable(r));
    put('host', hostTable(r));
  }

  /* One file at a time, with a turn of the event loop between them, so that the status line moves: the
     headband writes over a million packets a night. */
  function run(doc, files) {
    var list = files
      .map(function (f) {
        return { f: f, c: classify(f.name) };
      })
      .filter(function (x) {
        return x.c;
      });
    var say = function (t) {
      doc.getElementById('status').textContent = t;
    };
    var streams = [],
      host = [],
      skipped = {},
      nSkipped = 0;
    function skip(why) {
      skipped[why] = (skipped[why] || 0) + 1; // absence-ok: a tally of skipped files starts at a legal zero
      nSkipped++;
    }
    var chain = Promise.resolve();
    list.forEach(function (x, i) {
      chain = chain.then(function () {
        say('reading ' + (i + 1) + ' of ' + list.length + (x.c.name ? ' · ' + x.c.name : ' · host clock'));
        return new Promise(function (done) {
          setTimeout(done, 0);
        })
          .then(function () {
            return x.f.text();
          })
          .then(function (text) {
            if (x.c.role === 'host') {
              host = host.concat(parseHostClock(text));
              return;
            }
            var p = parseArrival(text);
            if (!p.ok) skip(x.c.name + (p.reason === 'empty-file' ? ', empty' : ', not a packet arrival log'));
            streams = streams.concat(streamsOf(x.c, p));
          })
          .catch(function (e) {
            skip((x.c.name || 'host clock') + ', not readable (' + (e && e.message) + ')');
          });
      });
    });
    return chain.then(function () {
      var r = analyse(streams, host);
      render(doc, r);
      var why = Object.keys(skipped).map(function (k) {
        return skipped[k] + ' × ' + k;
      });
      var other = files.length - list.length;
      say(list.length - nSkipped + ' files read' + (why.length ? ' · left out: ' + why.join(' · ') : '') + (other ? ' · ' + other + ' of another kind' : ''));
      return r;
    });
  }

  if (typeof document !== 'undefined' && document.getElementById && document.getElementById('fileInput')) {
    document.getElementById('fileInput').addEventListener('change', function (e) {
      var files = Array.from(e.target.files || []);
      if (files.length) run(document, files);
    });
  }

  var api = {
    STEP_MS: STEP_MS,
    classify: classify,
    parseArrival: parseArrival,
    parseHostClock: parseHostClock,
    hostSummary: hostSummary,
    hostTable: hostTable,
    minuteBins: minuteBins,
    findSteps: findSteps,
    stream: stream,
    streamsOf: streamsOf,
    judgeSteps: judgeSteps,
    pair: pair,
    analyse: analyse,
    chart: chart,
    render: render,
    run: run
  };
  root.ClockAgreementNight = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
