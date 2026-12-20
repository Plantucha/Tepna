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
  var MIN_EVENTS = 5;
  var RR_LO = 300;
  var RR_HI = 2000;
  // the beats of a window must add up to its length: less is a loss, more is a record that overlaps itself
  var FILL_LO = 0.7;
  var FILL_HI = 1.6;
  var SCORED = ['Central Apnea', 'Obstructive Apnea', 'Mixed Apnea', 'Apnea', 'Hypopnea', 'RERA'];

  var N = root.NightWindows;
  var mean = N.mean,
    has = N.has,
    pick = N.pick,
    esc = N.esc,
    clock = N.clock,
    cell = N.cell,
    row = N.row,
    table = N.table,
    none = N.none;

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
    var got = [];
    events.forEach(function (e) {
      var a = N.wrap(e.startMs + shift, s.t0, s.t1 - s.t0),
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
      profile: N.meanProfile(got.map(pick('p')), BINS.length)
    };
  }

  function against(value, moved) {
    var c = N.against(value, moved);
    return { bpm: c.value, chanceBpm: c.chance, p: c.p, resolved: c.resolved, needBpm: c.need, shifts: c.shifts };
  }

  /* ── the night ─────────────────────────────────────────────────────────────────────────────────── */
  function blank(reason, clock, events, s) {
    return {
      reason: reason,
      clock: clock,
      events: events,
      used: [],
      excluded: {},
      byClass: [],
      lead: null,
      after: null,
      profile: null,
      placements: null,
      t0Ms: s ? s.t0 : null,
      t1Ms: s ? s.t1 : null
    };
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
    var own = pass(s, out.used, 0);
    var moved = N.placements(s.t1 - s.t0, out.used.length, MIN_EVENTS, function (shift) {
      return pass(s, out.used, shift);
    });
    out.placements = moved.length;
    out.profile = {
      own: own.profile,
      lo: N.band(moved.map(pick('profile')), BINS.length, 0.05),
      hi: N.band(moved.map(pick('profile')), BINS.length, 0.95)
    };
    if (moved.length < N.MIN_SHIFTS) {
      out.reason = 'too-few-comparisons';
      return out;
    }
    out.lead = against(own.lead, moved.map(pick('lead')));
    out.after = against(own.after, moved.map(pick('after')));
    return out;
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
    var pass = best !== null && best <= N.ALPHA;
    var used = r.lead || few ? r.used.length : 0;
    return root.Verdict.make({
      gate: 'event-response-night',
      status: pass ? 'PASS' : r.lead ? 'FAIL' : few ? 'UNDERPOWERED' : 'NOT_RUN',
      scope: 'internal',
      population: { checked: used, eligible: r.events.length, excluded: r.events.length - used },
      criterion: { name: 'share_of_other_placements_that_go_as_far', threshold: N.ALPHA, unit: 'share', direction: 'lte' },
      result: r.lead ? { bestP: best, beforeStart: part(r.lead), beforeToAfter: part(r.after) } : null,
      evidence: ['event-response-night.js', 'event file, clock file and heartbeats of the night'],
      reason: pass ? null : r.lead ? 'no change of heart rate is above chance in this night' : why(r),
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
    'no-beats': 'There are no heartbeats from the chest strap in these files (Polar_H10_…_RR.txt).'
  };
  WHY['under-' + MIN_EVENTS + '-events'] = 'Fewer than ' + MIN_EVENTS + ' events have heartbeats around them, and a mean over so few says nothing about the night.';
  var EVENT_WHY = {
    'no-host-time': 'no host time',
    'no-duration': 'the card gives no length',
    'beats-do-not-fill-the-windows': 'the heartbeats have a gap here'
  };
  function why(r) {
    if (r.reason === 'too-few-comparisons') return N.fewPlacements(r.placements);
    if (r.reason === 'under-' + MIN_EVENTS + '-events') return WHY[r.reason] + ' This night has ' + r.used.length + '.';
    return WHY[r.reason];
  }
  var badge = N.badgeOf(EV);
  function signed(x) {
    return N.signed(x, 1);
  }
  function verdict(c) {
    return c.resolved
      ? 'more than chance: ' + Math.round(c.p * (c.shifts + 1) - 1) + ' of ' + c.shifts + ' other placements of these events go as far'
      : 'not more than chance: this night resolves a change of ' + c.needBpm.toFixed(1) + ' bpm or more';
  }
  function tiles(r) {
    var left = r.events.length - r.used.length;
    var html = N.tile(
      badge('event'),
      'Events used',
      r.used.length + ' of ' + r.events.length,
      left ? left + ' left out, with the reason in the list below' : 'each scored event has heartbeats around it'
    );
    if (!r.lead) return html + '<div class="fn-card nw-tile">' + none(why(r)) + '</div>';
    return (
      html +
      N.tile(badge('change'), 'In the 15 s before an event', signed(r.lead.bpm) + ' bpm', verdict(r.lead)) +
      N.tile(badge('change'), 'From before to after an event', signed(r.after.bpm) + ' bpm', verdict(r.after))
    );
  }
  function reading(r) {
    if (!r.lead) return '';
    var out = [];
    if (r.lead.resolved) out.push('The heart rate ' + (r.lead.bpm > 0 ? 'rises' : 'falls') + ' before an event starts.');
    if (r.after.resolved) out.push('After an event the heart rate is ' + (r.after.bpm > 0 ? 'higher' : 'lower') + ' than just before it.');
    if (!out.length) out.push('This night shows no change of heart rate that chance cannot give.');
    if (r.lead.resolved && r.lead.bpm > 0) out.push('A rise before an event can come from an arousal, a movement or a deep breath. The heart rate alone does not say which.');
    return '<p class="nw-note">' + esc(out.join(' ')) + '</p>';
  }

  // the bins before and after are 5 s, and the event is drawn in thirds of its own length
  function chart(r, width) {
    var from = REF_FROM / BIN,
      to = from + PARTS;
    return N.chart(
      {
        own: r.profile.own,
        lo: r.profile.lo,
        hi: r.profile.hi,
        from: from,
        to: to,
        ticks: [
          [0, '−90 s'],
          [6, '−60'],
          [12, '−30'],
          [to + 6, '+30'],
          [to + 12, '+60 s']
        ],
        least: 1,
        pad: 0.5,
        label: 'event',
        aria: 'Mean heart rate around the scored events, as a change from the level before them',
        inside: 'the event, in thirds of its length',
        line: 'mean over ' + r.used.length + ' events'
      },
      width
    );
  }

  function classTable(r) {
    return table(
      ['type', 'scored', 'used', badge('change') + ' before the start (bpm)', badge('change') + ' before to after (bpm)'],
      r.byClass.map(function (c) {
        var few = '<span class="nw-why">fewer than ' + MIN_EVENTS + '</span>';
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
            e.reason ? '<span class="nw-why">' + esc(EVENT_WHY[e.reason]) + '</span>' : ''
          ]);
        })
      ) + (r.events.length > ROWS ? none(r.events.length - ROWS + ' more events are not listed. The figures above use them.') : '')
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
    put('tiles', r.used.length ? tiles(r) : '<div class="fn-card">' + none(why(r)) + N.clockNote(r.clock, badge('event')) + '</div>');
    show('cChart', !!r.profile);
    show('cTypes', r.byClass.length > 0);
    show('cEvents', r.byClass.length > 0);
    if (r.t0Ms !== null) doc.getElementById('nightTag').textContent = N.day(r.t0Ms) + ', heartbeats ' + clock(r.t0Ms) + ' to ' + clock(r.t1Ms);
    if (r.byClass.length) {
      put('types', classTable(r));
      put('events', eventTable(r) + N.clockNote(r.clock, badge('event')));
    }
    if (!r.profile) return;
    put('reading', reading(r));
    put('chartBadge', badge('profile') + ' bpm, as a change from the level 90 to 30 s before the start of each event');
    put('chart', chart(r, doc.getElementById('chart').clientWidth));
  }

  function run(doc, files) {
    var recs = [],
      companions = [],
      beats = [];
    return N.readAll(
      files,
      classify,
      {
        events: function (body) {
          recs.push(root.CpapEdf.readEDF(body));
        },
        clock: function (body, name) {
          companions.push(N.clockFile(body, name));
        },
        beats: function (body) {
          beats = beats.concat(parseBeats(body).beats);
        }
      },
      { events: 'an event file', clock: 'the clock file', beats: 'a heartbeat file' }
    ).then(function (said) {
      var r = analyse(recs, companions, beats);
      render(doc, r);
      doc.getElementById('status').textContent = said;
      return r;
    });
  }
  N.onFiles(run);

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
