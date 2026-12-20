/*
 * event-response-night.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ONE NIGHT'S HEART RESPONSE — what the heart rate does around each breathing event that the CPAP scored
 * (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §2b). The landing page for the monitor's "Event response" click.
 *
 * WHAT IT READS. `*_EVE.edf` holds the scored events, `Tepna_CPAPCLOCK.json` the clock of the machine, and
 * `Polar_H10_*_RR.txt` one row for each heartbeat, with the host's stamp.
 *
 * THE STAMP OF AN EVENT IS ITS END. A ResMed annotation is written when the event is over, so an event lies in
 * [stamp − duration, stamp]. A window that starts at the stamp reads the recovery and calls it the event.
 *
 * THE CLOCK IS THE SHIPPED READER. `CpapDsp.clockAlignment` gives the shift from the card to the host. It has two
 * terms, the offset of the machine and the zone of the host; a reader with the offset alone is one hour off in
 * winter. A night whose shift is unknown gets no figure, because a response a minute late is no response.
 *
 * THE TWO COMPARISONS ARE FIXED HERE, and the same for each night:
 *   lead    mean heart rate in the 15 s before the start, minus that from 90 to 30 s before the start
 *   after   mean heart rate in the 15 s after the end, minus that in the 15 s before the start
 * The windows were chosen on the pooled profile of 80 archived nights of 2026, so they are not blind.
 *
 * CHANCE IS THE SAME NIGHT. The events keep their spacing and move round the record by 80 equal steps. The change
 * counts as resolved when at most 1 in 40 of those moves gives a change as far from their mean, in either
 * direction. Two comparisons at 1 in 40 each give 1 in 20 for the page.
 */
(function (root) {
  'use strict';
  var SEC = 1000;
  var LEAD = 15 * SEC;
  var AFTER = 15 * SEC;
  var REF_FROM = 90 * SEC;
  var REF_TO = 30 * SEC;
  var BIN = 5 * SEC;
  var TAIL = 60 * SEC;
  var PARTS = 3; // the event itself is drawn in thirds, because events differ in length
  var SHIFTS = 80;
  var MIN_SHIFTS = 40; // below this no change could reach 1 in 40
  var ALPHA = 0.025;
  var MIN_EVENTS = 5;
  var RR_LO = 300;
  var RR_HI = 2000;
  // the beats of a window must add up to its length: less is a loss, more is a record that overlaps itself
  var FILL_LO = 0.7;
  var FILL_HI = 1.6;
  var SCORED = ['Central Apnea', 'Obstructive Apnea', 'Mixed Apnea', 'Apnea', 'Hypopnea', 'RERA'];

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

  /* ── files ─────────────────────────────────────────────────────────────────────────────────────── */
  function classify(name) {
    var base = String(name || '')
      .split('/')
      .pop();
    if (/_EVE\.edf$/i.test(base)) return 'events';
    if (/^Tepna_CPAPCLOCK\.json$/.test(base)) return 'clock';
    if (/^Polar_H10_.*_RR\.txt$/.test(base)) return 'beats';
    return null;
  }

  /* One RR file → beats. The strap sends one to several beats in a packet, and each row of it has the stamp of the
     packet. The last beat of a packet is at the stamp, and each earlier one is an interval before the next. */
  function parseBeats(text) {
    var out = [],
      pack = [],
      at = null,
      bad = 0;
    function flush() {
      var t = at;
      for (var i = pack.length - 1; i >= 0; i--) {
        if (pack[i] >= RR_LO && pack[i] <= RR_HI) out.push({ tMs: t, rr: pack[i] });
        else bad++;
        t -= pack[i];
      }
      pack = [];
    }
    String(text || '')
      .split('\n')
      .forEach(function (ln) {
        var c = ln.trim().split(';');
        var t = c.length > 1 && /^\d+(\.\d+)?$/.test(c[1]) ? root.DexClock.parseTimestamp(c[0]) : null;
        if (!t) return;
        if (at !== t.tMs) {
          flush();
          at = t.tMs;
        }
        pack.push(Number(c[1]));
      });
    flush();
    return { beats: out, outOfRange: bad };
  }

  // the beats of every file as one series with running sums, so that a window costs two searches
  function series(beats) {
    var b = beats.slice().sort(function (x, y) {
      return x.tMs - y.tMs;
    });
    var t = new Float64Array(b.length),
      rr = new Float64Array(b.length),
      sum = new Float64Array(b.length + 1);
    b.forEach(function (x, i) {
      t[i] = x.tMs;
      rr[i] = x.rr;
      sum[i + 1] = sum[i] + x.rr;
    });
    return { t: t, rr: rr, sum: sum, n: b.length, t0: b.length ? t[0] : null, t1: b.length ? t[b.length - 1] : null };
  }
  function first(t, v) {
    var lo = 0,
      hi = t.length;
    while (lo < hi) {
      var m = (lo + hi) >> 1;
      if (t[m] < v) lo = m + 1;
      else hi = m;
    }
    return lo;
  }
  /* Mean heart rate over [a, b), or null when the beats do not fill it. An interval that crosses an edge counts with
     the part of it that lies inside: in 15 s one whole interval is a fifteenth of the window, and it belongs to the
     heart rate on the other side of the edge. */
  function rate(s, a, b) {
    var i = first(s.t, a),
      j = first(s.t, b);
    var ms = s.sum[j] - s.sum[i],
      n = j - i,
      part;
    if (n > 0) {
      part = Math.max(0, s.rr[i] - (s.t[i] - a));
      ms -= part;
      n -= part / s.rr[i];
    }
    if (j < s.n) {
      part = Math.max(0, b - Math.max(a, s.t[j] - s.rr[j]));
      ms += part;
      n += part / s.rr[j];
    }
    var fill = ms / (b - a);
    return fill < FILL_LO || fill > FILL_HI ? null : (60000 * n) / ms;
  }

  /* The scored events of one EDF, on the host clock. */
  function eventsOf(rec, companions) {
    var start = rec.clock ? rec.clock.t0Ms : null;
    var al = root.CpapDsp.clockAlignment(companions, start);
    var out = [];
    (rec.annotations || []).forEach(function (a) {
      if (SCORED.indexOf(a.class) < 0) return;
      var e = { cls: a.class, endMs: null, startMs: null, durSec: a.durSec > 0 ? a.durSec : null, reason: null };
      if (al.shiftMs === null || a.tMs == null) e.reason = 'no-host-time';
      else {
        e.endMs = a.tMs + al.shiftMs;
        if (e.durSec === null) e.reason = 'no-duration';
        else e.startMs = e.endMs - e.durSec * SEC;
      }
      out.push(e);
    });
    return { events: out, clock: al };
  }

  /* ── one event ─────────────────────────────────────────────────────────────────────────────────── */
  function around(s, a, b) {
    var ref = rate(s, a - REF_FROM, a - REF_TO),
      lead = rate(s, a - LEAD, a),
      after = rate(s, b, b + AFTER);
    return ref === null || lead === null || after === null ? null : { ref: ref, lead: lead, after: after, leadBy: lead - ref, afterBy: after - lead };
  }
  var BINS = (function () {
    var out = [],
      k;
    for (k = -REF_FROM; k < 0; k += BIN) out.push({ phase: 'before', from: k, to: k + BIN });
    for (k = 0; k < PARTS; k++) out.push({ phase: 'event', from: k / PARTS, to: (k + 1) / PARTS });
    for (k = 0; k < TAIL; k += BIN) out.push({ phase: 'after', from: k, to: k + BIN });
    return out;
  })();
  function profile(s, a, b, ref) {
    return BINS.map(function (x) {
      var v = x.phase === 'before' ? rate(s, a + x.from, a + x.to) : x.phase === 'after' ? rate(s, b + x.from, b + x.to) : rate(s, a + (b - a) * x.from, a + (b - a) * x.to);
      return v === null ? null : v - ref;
    });
  }

  // every event at one shift round the record → the two mean changes and the mean profile
  function pass(s, events, shift) {
    var span = s.t1 - s.t0;
    var got = [];
    events.forEach(function (e) {
      var a = s.t0 + ((((e.startMs - s.t0 + shift) % span) + span) % span),
        b = a + (e.endMs - e.startMs);
      var r = around(s, a, b);
      if (r) got.push({ r: r, p: profile(s, a, b, r.ref) });
    });
    return {
      n: got.length,
      lead: mean(
        got.map(function (g) {
          return g.r.leadBy;
        })
      ),
      after: mean(
        got.map(function (g) {
          return g.r.afterBy;
        })
      ),
      profile: BINS.map(function (_, i) {
        return mean(
          got
            .map(function (g) {
              return g.p[i];
            })
            .filter(known)
        );
      })
    };
  }

  /* The observed change against the same events moved round the record. `needBpm` is the distance from the chance
     mean that a change has to exceed to be resolved, so a night that shows nothing says what it could have shown. */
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
    return { bpm: value, chanceBpm: mid, p: p, resolved: p <= ALPHA, needBpm: far[Math.floor(ALPHA * (1 + far.length)) - 1], shifts: far.length };
  }

  /* ── the night ─────────────────────────────────────────────────────────────────────────────────── */
  function blank(reason, clock, events, s) {
    return { reason: reason, clock: clock, events: events, used: [], excluded: {}, byClass: [], lead: null, after: null, profile: null, t0Ms: s ? s.t0 : null, t1Ms: s ? s.t1 : null };
  }
  function analyse(recs, companions, beats) {
    var seen = {},
      events = [],
      clock = null;
    recs.forEach(function (rec) {
      var got = eventsOf(rec, companions);
      if (got.events.length && (!clock || clock.shiftMs === null)) clock = got.clock;
      got.events.forEach(function (e) {
        var k = e.cls + '|' + e.endMs;
        if (e.endMs !== null && seen[k]) return; // the same event from a second copy of the card
        seen[k] = true;
        events.push(e);
      });
    });
    events.sort(function (x, y) {
      return x.endMs - y.endMs;
    });
    var s = series(beats);
    if (!recs.length) return blank('no-event-file', null, events, s);
    if (!events.length) return blank('no-scored-event', null, events, s);
    if (clock.shiftMs === null) return blank('no-cpap-clock', clock, events, s);
    if (s.n < 2) return blank('no-beats', clock, events, s);
    events.forEach(function (e) {
      if (e.reason) return;
      var r = around(s, e.startMs, e.endMs);
      if (r) Object.assign(e, r);
      else e.reason = 'beats-do-not-fill-the-windows';
    });
    var out = blank(null, clock, events, s);
    out.used = events.filter(function (e) {
      return !e.reason;
    });
    events.forEach(function (e) {
      if (e.reason) out.excluded[e.reason] = has(out.excluded, e.reason) ? out.excluded[e.reason] + 1 : 1;
    });
    SCORED.forEach(function (c) {
      var all = events.filter(function (e) {
        return e.cls === c;
      });
      var ok = all.filter(function (e) {
        return !e.reason;
      });
      if (all.length)
        out.byClass.push({
          cls: c,
          scored: all.length,
          used: ok.length,
          leadBpm: ok.length < MIN_EVENTS ? null : mean(ok.map(pick('leadBy'))),
          afterBpm: ok.length < MIN_EVENTS ? null : mean(ok.map(pick('afterBy')))
        });
    });
    if (out.used.length < MIN_EVENTS) {
      out.reason = 'under-' + MIN_EVENTS + '-events';
      return out;
    }
    var own = pass(s, out.used, 0),
      moved = [];
    for (var k = 1; k <= SHIFTS; k++) {
      var m = pass(s, out.used, ((s.t1 - s.t0) * k) / (SHIFTS + 1));
      if (m.n >= MIN_EVENTS && 2 * m.n >= out.used.length) moved.push(m);
    }
    out.profile = {
      own: own.profile,
      lo: band(moved, 0.05),
      hi: band(moved, 0.95)
    };
    if (moved.length < MIN_SHIFTS) {
      out.reason = 'too-few-comparisons';
      return out;
    }
    out.lead = against(own.lead, moved.map(pick('lead')));
    out.after = against(own.after, moved.map(pick('after')));
    return out;
  }
  function has(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }
  function pick(k) {
    return function (o) {
      return o[k];
    };
  }
  function band(moved, q) {
    return BINS.map(function (_, i) {
      return quantile(
        moved
          .map(function (m) {
            return m.profile[i];
          })
          .filter(known),
        q
      );
    });
  }

  /* One verdict for the night (briefs/FUSION-REPORTS-2026-10-11-BRIEF.md §3), so that a report across nights can read
     it. The criterion is the one above: at most 1 in 40 placements go as far. A night that lacks an input examined
     nothing, and a night with too few events or placements could not have answered. */
  function verdictOf(r) {
    var part = function (c) {
      return { bpm: c.bpm, p: c.p, resolved: c.resolved, needBpm: c.needBpm, placements: c.shifts };
    };
    var few = r.reason === 'under-' + MIN_EVENTS + '-events' || r.reason === 'too-few-comparisons';
    var best = r.lead ? Math.min(r.lead.p, r.after.p) : null;
    var pass = best !== null && best <= ALPHA;
    var used = r.lead || few ? r.used.length : 0;
    return root.Verdict.make({
      gate: 'event-response-night',
      status: pass ? 'PASS' : r.lead ? 'FAIL' : few ? 'UNDERPOWERED' : 'NOT_RUN',
      scope: 'internal',
      population: { checked: used, eligible: r.events.length, excluded: r.events.length - used },
      criterion: { name: 'share_of_other_placements_that_go_as_far', threshold: ALPHA, unit: 'share', direction: 'lte' },
      result: r.lead ? { bestP: best, beforeStart: part(r.lead), beforeToAfter: part(r.after) } : null,
      evidence: ['event-response-night.js', 'event file, clock file and heartbeats of the night'],
      reason: pass ? null : r.lead ? 'no change of heart rate is above chance in this night' : WHY[r.reason],
      producedBy: { tool: 'event-response-night.js', commit: null, commitReason: 'a page in a browser has no checkout' }
    });
  }

  /* ── the page ──────────────────────────────────────────────────────────────────────────────────── */
  var EV = {
    rate: ['measured', 'mean heart rate from the beat intervals of the chest strap, over a window that the beats fill'],
    change: ['experimental', 'mean change over the scored events of this night, judged against the same events moved round the same night'],
    profile: ['experimental', 'mean heart rate around the events, as a change from 90 to 30 s before each start'],
    event: ['measured', 'the event as the CPAP scored it, moved to the host clock with the measured offset of the machine']
  };
  var WHY = {
    'no-event-file': 'None of these files is an event file of the CPAP card (…_EVE.edf).',
    'no-scored-event': 'The CPAP scored no breathing event in this night, so there is nothing to look at.',
    'no-cpap-clock': 'The clock of the CPAP machine is not known for this night, so an event cannot be placed on the heartbeats.',
    'no-beats': 'There are no heartbeats from the chest strap in these files (Polar_H10_…_RR.txt).',
    'too-few-comparisons': 'The record is too short or too broken to compare the events with other times of this night.'
  };
  WHY['under-' + MIN_EVENTS + '-events'] = 'Fewer than ' + MIN_EVENTS + ' events have heartbeats around them, and a mean over so few says nothing about the night.';
  var EVENT_WHY = {
    'no-host-time': 'no host time',
    'no-duration': 'the card gives no length',
    'beats-do-not-fill-the-windows': 'the heartbeats have a gap here'
  };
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
    return two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + ':' + two(d.getUTCSeconds());
  }
  function day(tMs) {
    return new Date(tMs).toISOString().slice(0, 10);
  }
  function signed(x) {
    var t = Math.abs(x).toFixed(1);
    return (t === '0.0' ? '' : x > 0 ? '+' : '−') + t;
  }
  function cell(v, f) {
    return v === null || v === undefined ? '—' : f(v);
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
    return '<div class="er-scroll"><table class="er-table"><thead>' + row(head, 'th') + '</thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }
  function none(text) {
    return '<p class="fn-empty">' + esc(text) + '</p>';
  }
  function tile(k, name, value, sub) {
    return '<div class="fn-card er-tile"><div class="er-k">' + (k ? badge(k) + ' ' : '') + esc(name) + '</div><div class="er-v">' + esc(value) + '</div><div class="er-s">' + esc(sub) + '</div></div>';
  }
  function verdict(c) {
    return c.resolved
      ? 'more than chance: ' + Math.round(c.p * (c.shifts + 1) - 1) + ' of ' + c.shifts + ' other placements of these events go as far'
      : 'not more than chance: this night resolves a change of ' + c.needBpm.toFixed(1) + ' bpm or more';
  }
  function tiles(r) {
    var left = r.events.length - r.used.length;
    var html = tile('event', 'Events used', r.used.length + ' of ' + r.events.length, left ? left + ' left out, with the reason in the list below' : 'each scored event has heartbeats around it');
    if (!r.lead) return html + '<div class="fn-card er-tile">' + none(WHY[r.reason]) + '</div>';
    return (
      html +
      tile('change', 'In the 15 s before an event', signed(r.lead.bpm) + ' bpm', verdict(r.lead)) +
      tile('change', 'From before to after an event', signed(r.after.bpm) + ' bpm', verdict(r.after))
    );
  }
  function reading(r) {
    if (!r.lead) return '';
    var out = [];
    if (r.lead.resolved) out.push('The heart rate ' + (r.lead.bpm > 0 ? 'rises' : 'falls') + ' before an event starts.');
    if (r.after.resolved) out.push('After an event the heart rate is ' + (r.after.bpm > 0 ? 'higher' : 'lower') + ' than just before it.');
    if (!out.length) out.push('This night shows no change of heart rate that chance cannot give.');
    if (r.lead.resolved && r.lead.bpm > 0) out.push('A rise before an event can come from an arousal, a movement or a deep breath. The heart rate alone does not say which.');
    return '<p class="er-note">' + esc(out.join(' ')) + '</p>';
  }

  /* Drawn at the width of its container, so that the labels keep their size on a phone. Each bin has the same
     width. The bins before and after are 5 s, and the event is drawn in thirds of its own length. */
  function chart(r, width) {
    var W = Math.max(320, Math.min(1180, Math.round(width || 1180))),
      H = W < 700 ? 260 : 340,
      L = 52,
      R = 14,
      T = 26,
      B = 34;
    var p = r.profile;
    var vals = p.own.concat(p.lo, p.hi).filter(known);
    var lo = Math.min.apply(null, vals.concat(-1)) - 0.5,
      hi = Math.max.apply(null, vals.concat(1)) + 0.5;
    var w = (W - L - R) / BINS.length;
    var x = function (i) {
      return L + w * i;
    };
    var y = function (v) {
      return T + ((H - T - B) * (hi - v)) / (hi - lo);
    };
    var i0 = REF_FROM / BIN,
      i1 = i0 + PARTS;
    var o = ['<svg class="fn-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Mean heart rate around the scored events, as a change from the level before them">'];
    o.push(
      '<rect x="' +
        x(i0).toFixed(1) +
        '" y="' +
        T +
        '" width="' +
        (w * PARTS).toFixed(1) +
        '" height="' +
        (H - T - B) +
        '" fill="#FFB84D" opacity=".14"><title>the event, in thirds of its length</title></rect>'
    );
    o.push('<text class="fn-tick" x="' + x(i0 + PARTS / 2).toFixed(1) + '" y="' + (T - 9) + '" text-anchor="middle">event</text>');
    var st = hi - lo > 16 ? 5 : hi - lo > 7 ? 2 : 1;
    for (var v = Math.ceil(lo / st) * st; v <= hi; v += st)
      o.push(
        '<line class="' +
          (v === 0 ? 'fn-axis' : 'fn-grid') +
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
          (v > 0 ? '+' : v < 0 ? '−' : '') +
          Math.abs(v) +
          '</text>'
      );
    [
      [0, '−90 s'],
      [6, '−60'],
      [12, '−30'],
      [i1 + 6, '+30'],
      [i1 + 12, '+60 s']
    ].forEach(function (k) {
      o.push('<text class="fn-tick" x="' + x(k[0]).toFixed(1) + '" y="' + (H - 12) + '" text-anchor="' + (k[0] === 0 ? 'start' : k[0] === BINS.length ? 'end' : 'middle') + '">' + k[1] + '</text>');
    });
    BINS.forEach(function (_, i) {
      if (p.lo[i] === null || p.hi[i] === null) return;
      o.push(
        '<rect x="' +
          x(i).toFixed(1) +
          '" y="' +
          y(p.hi[i]).toFixed(1) +
          '" width="' +
          w.toFixed(1) +
          '" height="' +
          (y(p.lo[i]) - y(p.hi[i])).toFixed(1) +
          '" fill="#9FB0C3" opacity=".22"><title>chance: 9 of 10 other placements lie in here</title></rect>'
      );
    });
    var d = '',
      on = false;
    p.own.forEach(function (val, i) {
      if (val !== null) d += (on ? 'L' : 'M') + (x(i) + w / 2).toFixed(1) + ' ' + y(val).toFixed(1);
      on = val !== null;
    });
    o.push('<path d="' + d + '" fill="none" stroke="#3DE0D0" stroke-width="2"><title>mean over ' + r.used.length + ' events</title></path></svg>');
    return o.join('');
  }

  function classTable(r) {
    return table(
      ['type', 'scored', 'used', badge('change') + ' before the start (bpm)', badge('change') + ' before to after (bpm)'],
      r.byClass.map(function (c) {
        var few = '<span class="er-why">fewer than ' + MIN_EVENTS + '</span>';
        return row([esc(c.cls), String(c.scored), String(c.used), c.leadBpm === null ? few : signed(c.leadBpm), c.afterBpm === null ? few : signed(c.afterBpm)]);
      })
    );
  }
  var ROWS = 60;
  function eventTable(r) {
    var f = function (v) {
      return v.toFixed(0);
    };
    return (
      table(
        ['start', 'type', badge('event') + ' length', badge('rate') + ' 90–30 s before (bpm)', badge('rate') + ' 15 s before (bpm)', badge('rate') + ' 15 s after (bpm)', ''],
        r.events.slice(0, ROWS).map(function (e) {
          return row([
            cell(e.startMs, clock),
            esc(e.cls),
            cell(e.durSec, function (v) {
              return v.toFixed(0) + ' s';
            }),
            cell(e.ref, f),
            cell(e.lead, f),
            cell(e.after, f),
            e.reason ? '<span class="er-why">' + esc(EVENT_WHY[e.reason]) + '</span>' : ''
          ]);
        })
      ) + (r.events.length > ROWS ? none(r.events.length - ROWS + ' more events are not listed. The figures above use them.') : '')
    );
  }
  function clockNote(c) {
    if (!c) return '';
    if (c.shiftMs === null) return '<p class="er-note">' + esc('Reason in the clock file: ' + c.reason) + '</p>';
    var min = Math.abs(c.offsetSec / 60).toFixed(1);
    return (
      '<p class="er-note">' +
      badge('event') +
      ' ' +
      esc(
        'The clock of the CPAP machine was ' +
          min +
          ' min ' +
          (c.offsetSec < 0 ? 'behind' : 'ahead') +
          (c.zoneShiftMin ? ', and it keeps a different time zone from the capture-host (' + c.zoneShiftMin + ' min)' : '') +
          '. Each time here is on the clock of the capture-host.'
      ) +
      '</p>'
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
    put('tiles', r.used.length ? tiles(r) : '<div class="fn-card">' + none(WHY[r.reason]) + clockNote(r.clock) + '</div>');
    show('cChart', !!r.profile);
    show('cTypes', r.byClass.length > 0);
    show('cEvents', r.byClass.length > 0);
    if (r.t0Ms !== null) doc.getElementById('nightTag').textContent = day(r.t0Ms) + ', heartbeats ' + clock(r.t0Ms) + ' to ' + clock(r.t1Ms);
    if (r.byClass.length) {
      put('types', classTable(r));
      put('events', eventTable(r) + clockNote(r.clock));
    }
    if (!r.profile) return;
    put('reading', reading(r));
    put('chartBadge', badge('profile') + ' bpm, as a change from the level 90 to 30 s before the start of each event');
    put('chart', chart(r, doc.getElementById('chart').clientWidth));
  }

  function run(doc, files) {
    var say = function (t) {
      doc.getElementById('status').textContent = t;
    };
    var recs = [],
      companions = [],
      beats = [],
      left = [],
      read = 0;
    var chain = Promise.resolve();
    files.forEach(function (f) {
      var role = classify(f.name);
      if (!role) return;
      chain = chain
        .then(function () {
          return role === 'events' ? f.arrayBuffer() : f.text();
        })
        .then(function (body) {
          if (role === 'beats') beats = beats.concat(parseBeats(body).beats);
          else if (role === 'events') recs.push(root.CpapEdf.readEDF(body));
          else {
            var c = root.CpapDsp.parseClockCompanion(JSON.parse(body), f.name);
            if (!c) throw new Error('not a clock file');
            companions.push(c);
          }
          read++;
        })
        .catch(function (e) {
          left.push({ events: 'an event file', clock: 'the clock file', beats: 'a heartbeat file' }[role] + ' (' + (e && e.message) + ')');
        });
    });
    return chain.then(function () {
      var r = analyse(recs, companions, beats);
      render(doc, r);
      say(read + ' files read' + (left.length ? ' · not readable: ' + left.join(' · ') : ''));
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
    MIN_EVENTS: MIN_EVENTS,
    classify: classify,
    parseBeats: parseBeats,
    series: series,
    rate: rate,
    eventsOf: eventsOf,
    against: against,
    analyse: analyse,
    verdictOf: verdictOf,
    chart: chart,
    render: render,
    run: run
  };
  root.EventResponseNight = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
