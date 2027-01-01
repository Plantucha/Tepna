/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * integrator-report.js — the one-page night report (a print page)
 *
 * PURE, except `print()`. The page REPEATS numbers of the loaded node exports and calculates no
 * result. A display range, a pixel place and a rounded decimal are not results.
 *
 *   pick(envelope, rec)  the few fields that the page needs, taken at load. A record keeps no
 *                        timeseries (integrator-dsp.js P9), so the page must take them there.
 *   nights(recs)         groups the records into nights by shared time.
 *   html(night, badge)   one A4 page as text.
 *
 * ∅ ABSENCE. A value that the export does not hold is a dash, and "Not on this page" names it. A
 * sensor with no export gives a named reason. A stretch with no sample is hatched, and a line never
 * crosses it. Nothing here writes a 0 for an absent value.
 * ════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  var MIN = 60000,
    HOUR = 3600000,
    DAY = 24 * HOUR;
  var W = 1000,
    L = 132,
    R = 10,
    PW = W - L - R;

  /* The grade of each number is the grade of its node registry. This page carries no node registry, so
     the grades are a copy, and the suite compares each row with the registry that `reg` names. */
  var GRADES = {
    meanSpo2: { reg: 'OXY', id: 'meanSpo2', evidence: 'measured' },
    minSpo2: { reg: 'OXY', id: 'minSpo2', evidence: 'measured' },
    t90: { reg: 'OXY', id: 't90', evidence: 'validated' },
    odi4: { reg: 'OXY', id: 'odi4', evidence: 'validated' },
    residualAHI: { reg: 'CPAP', id: 'residualAHI', evidence: 'measured' },
    obstructive: { reg: 'CPAP', id: 'obstructiveIndex', evidence: 'measured' },
    central: { reg: 'CPAP', id: 'centralIndex', evidence: 'measured' },
    hypopnea: { reg: 'CPAP', id: 'hypopneaIndex', evidence: 'measured' },
    usage: { reg: 'CPAP', id: 'usageHours', evidence: 'measured' },
    pressure: { reg: 'CPAP', id: 'medianPressure', evidence: 'measured' },
    leak: { reg: 'CPAP', id: 'p95Leak', evidence: 'measured' },
    largeLeak: { reg: 'CPAP', id: 'largeLeakPct', evidence: 'validated' },
    maskResp: { reg: 'CPAP', id: 'respRateMedian', evidence: 'measured' },
    ecgHr: { reg: 'ECG', id: 'hr', evidence: 'measured' },
    ecgRmssd: { reg: 'ECG', id: 'rmssd', evidence: 'validated' },
    ecgSdnn: { reg: 'ECG', id: 'sdnn', evidence: 'validated' },
    ecgUsable: { reg: 'ECG', id: 'analyzable', evidence: 'measured' },
    ecgResp: { reg: 'ECG', id: 'respRate', evidence: 'emerging' },
    stages: { reg: 'ECG', id: 'stageNet', evidence: 'experimental' },
    ppgHr: { reg: 'PPG', id: 'hr', evidence: 'measured' },
    ppgRmssd: { reg: 'PPG', id: 'rmssd', evidence: 'validated' },
    ppgUsable: { reg: 'PPG', id: 'analyzable', evidence: 'measured' },
    activity: { reg: 'MOTION', id: 'activityCounts', evidence: 'measured' },
    motionResp: { reg: 'MOTION', id: 'respRate', evidence: 'emerging' }
  };
  var NODES = ['OxyDex', 'ECGDex', 'CPAPDex', 'PpgDex', 'MotionDex'];
  var EXTRA = ['EEGDex', 'GlucoDex'];
  var CLASSES = [
    ['obstructive', 'OA', '#b3261e'],
    ['central', 'CA', '#6a3fb5'],
    ['hypopnea', 'H', '#c26a00']
  ];
  var STAGES = [
    ['Wake', '#8b939e'],
    ['REM', '#9a63c9'],
    ['Light', '#8f9fd0'],
    ['Deep', '#3a3f94']
  ];
  /* The plain words of the reason codes that the two exports write for a value of this page. The words
     are the words of the node page in short, and the suite compares the codes with each producer. A code
     that is not here prints as it is. */
  var REASONS = {
    'no-eve-lane': 'the recording has no event channel',
    'event-file-no-record': 'the event file stopped before its first record',
    'no-usage-hours': 'no mask time was measured',
    'mixed-absences': 'the sessions of the night gave different reasons',
    unstated: 'the export gives no reason',
    'no-respiratory-effort': 'no breathing movement was found',
    'no-periodicity': 'no regular breathing was found',
    'slower-period': 'the chest movement repeats too slowly',
    'low-confidence': 'the app was not sure of a rate',
    'untrusted-beats': 'most beats were replaced or removed',
    'too-few-beats': 'the ECG holds too few beats',
    'too-few-chest-rows': 'the chest recording has too few rows',
    'chest-stamps-absent': 'too few chest rows have a time',
    'chest-stamps-not-increasing': 'the chest times do not go forward',
    'chest-rate-too-low': 'the chest recording has fewer than 4 rows in each second',
    'span-shorter-than-window': 'the chest recording is shorter than one minute',
    'no-recorded-window': 'no minute of the chest recording is complete enough',
    'no-windows': 'the chest recording has no complete window',
    'counter-lost-time': 'the sensor counter lost part of the recording',
    'duration-unknown': 'the length of the chest recording is not known',
    'unit-unknown': 'the unit of the chest recording is not known'
  };
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* The strict test. An export is made outside this page, so a text or a boolean in place of a number
     is an input shape, and it reads as absent. */
  function fin(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  function obj(v) {
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  }
  function reason(code) {
    return Object.prototype.hasOwnProperty.call(REASONS, code) ? REASONS[code] : clause(code, 90);
  }
  /* A long reason ends at a clause, and never inside a word or inside brackets. A text with no clause
     end in the first `max` characters ends at a word, and three dots show the cut. */
  function clause(text, max) {
    var t = String(text).replace(/\s+/g, ' ').trim();
    if (t.length > max) {
      var end = 0,
        word = 0,
        m,
        re = /[.;](?= )| [—→·](?= )|,(?= (?:so|and|but|because) )| /g;
      while ((m = re.exec(t)) && m.index <= max) {
        var head = t.slice(0, m.index);
        if (head.split('(').length !== head.split(')').length) continue;
        if (m[0] === ' ') word = m.index;
        else end = m.index;
      }
      t = end ? t.slice(0, end) : t.slice(0, word || max) + '…';
    }
    return t.replace(/[.\s]+$/, '');
  }
  function p2(x) {
    return (x < 10 ? '0' : '') + x;
  }
  function clk(t) {
    var d = new Date(t);
    return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes());
  }
  function day(t) {
    var d = new Date(t);
    return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  }
  function isoDay(t) {
    return new Date(t).toISOString().slice(0, 10);
  }

  /* ── what the page keeps of an export ───────────────────────────────── */
  function rows(list, key) {
    if (!Array.isArray(list)) return null;
    var out = [];
    list.forEach(function (r) {
      if (!r || fin(r.tMs) == null) return;
      out.push({ tMs: r.tMs, v: fin(r[key]) });
    });
    out.sort(function (a, b) {
      return a.tMs - b.tMs;
    });
    return out.length ? out : null;
  }
  // The usual time between two rows, for an export that does not state it. One row has none.
  function spacing(list) {
    var d = (list || [])
      .slice(1)
      .map(function (r, i) {
        return r.tMs - list[i].tMs;
      })
      .sort(function (a, b) {
        return a - b;
      });
    return d.length ? d[Math.floor(d.length / 2)] : 0;
  }
  function pick(env, rec) {
    if (!rec || NODES.indexOf(rec.node) < 0) return null;
    var e = obj(env),
      ts = obj(e.timeseries),
      n = {},
      s = {},
      why = {},
      t0 = fin(rec.t0Ms),
      site = null;
    if (rec.node === 'OxyDex') {
      // The numbers are on the night, and the series is on the envelope of a one-night export.
      var night = obj(rec.raw),
        st = obj(night.stats),
        od = obj(night.odi4),
        sp = obj(ts.spo2);
      n = { meanSpo2: fin(st.meanSpo2), minSpo2: fin(st.minSpo2), t90: fin(st.t90pct), odi4: fin(od.rate), odi4Count: fin(od.count) };
      if (Array.isArray(sp.values) && sp.values.length && fin(sp.hz) > 0 && t0 != null) s.spo2 = { hz: sp.hz, values: sp.values.map(fin) };
    } else if (rec.node === 'ECGDex' || rec.node === 'PpgDex') {
      var h = obj(e.hrv),
        tm = obj(h.time);
      n = { hr: fin(tm.hr), rmssd: fin(tm.rmssd), sdnn: fin(tm.sdnn), usable: fin(obj(e.quality).analyzablePct), resp: fin(obj(h.frequency).respRate) };
      /* The window of SDNN and rMSSD. ECGDex writes the middle of the 5-minute windows for a night and the
         whole record for a short one, and the value of the whole record stands beside it. PpgDex names it. */
      if (rec.node === 'ECGDex') {
        var whole = fin(tm.wholeRecordSDNN);
        n.hrvWindow = n.sdnn == null || whole == null ? null : n.sdnn === whole ? 'whole record' : 'middle of the 5-minute windows';
      } else n.hrvWindow = tm.window === 'wholeRecord' ? 'whole record' : null;
      if (n.hr == null && typeof tm.hrReason === 'string') why.hr = tm.hrReason;
      // The export itself marks a doubtful HRV. The page repeats the mark with the number.
      if (tm.lowConfidence === true) why.low = typeof tm.lowConfidenceReason === 'string' ? tm.lowConfidenceReason : '';
      s.hr = rows(ts.epochs, 'hr');
      s.rmssd = rows(ts.epochs, 'rmssd');
      if (rec.node === 'ECGDex') {
        var r0 = fin(obj(e.recording).startEpochMs);
        if (Array.isArray(ts.sleepStages) && r0 != null)
          s.stages = ts.sleepStages
            .filter(function (q) {
              return q && fin(q.tMin) != null;
            })
            .map(function (q) {
              return { tMs: r0 + q.tMin * MIN, v: typeof q.stage === 'string' ? q.stage : null };
            });
        if (!s.stages || !s.stages.length) s.stages = null;
      } else {
        site = obj(e.recording).site;
        site = site === 'wrist' || site === 'finger' ? site : null;
      }
    } else if (rec.node === 'CPAPDex') {
      var m = obj(e.metrics);
      n = {
        residualAHI: fin(m.residualAHI),
        obstructive: fin(m.obstructiveIndex),
        central: fin(m.centralIndex),
        hypopnea: fin(m.hypopneaIndex),
        usage: fin(m.usageHours),
        pressure: fin(m.medianPressure),
        leak: fin(m.p95Leak),
        largeLeak: fin(m.largeLeakPct),
        resp: fin(m.respRateMedian)
      };
      if (typeof m.residualAHIReason === 'string') why.residualAHI = m.residualAHIReason;
      s.resp = rows(ts.respRate, 'brpm');
      /* An empty lane says that the device scored nothing. Without a scored index no one looked, so the
         lane is absent and not empty. */
      if (n.residualAHI != null) {
        var scored = function (list) {
          return (Array.isArray(list) ? list : []).filter(function (q) {
            return q && q.meta && (q.meta.source == null || q.meta.source === 'device-scored') && typeof q.meta.class === 'string';
          });
        };
        var own = scored(rec.events);
        s.events = own
          .filter(function (q) {
            return fin(q.tMs) != null;
          })
          .map(function (q) {
            return { tMs: q.tMs, cls: q.meta.class.toLowerCase() };
          });
        // The loader leaves out an event with no time, so the count comes from the export.
        s.untimed = Math.max(own.length, scored(e.ganglior_events).length) - s.events.length;
      }
      var ses = obj(e.recording).sessions;
      if (Array.isArray(ses))
        s.mask = ses
          .filter(function (q) {
            return q && fin(q.startEpochMs) != null && fin(q.durMin) > 0;
          })
          .map(function (q) {
            return [q.startEpochMs, q.startEpochMs + q.durMin * MIN];
          })
          .sort(function (a, b) {
            return a[0] - b[0];
          });
    } else {
      var mo = obj(e.motion);
      n = { resp: fin(mo.respRateBrpm) };
      if (typeof mo.respRateReason === 'string') why.resp = mo.respRateReason;
      s.activity = rows(mo.activitySeries, 'count');
      s.activitySec = fin(mo.activityCadenceSec) > 0 ? mo.activityCadenceSec : null;
      s.activityStep = s.activitySec != null ? s.activitySec * 1000 : spacing(s.activity);
    }
    return { n: n, s: s, why: why, site: site };
  }

  /* ── the envelope that gave a record ────────────────────────────────────
     A wrapper holds several envelopes. The start of a record is the start of its own envelope, and two
     envelopes with one start cannot be told apart, so then the record gets no value and a reason of its
     own: the export holds the values, and the page cannot tell which ones are of this record. */
  function attach(json, recs) {
    var list = [json];
    ['nights', 'recordings', 'sessions'].forEach(function (k) {
      if (json && !Array.isArray(json) && Array.isArray(json[k]) && json.schema && (json.schema.multiNight || json.schema.multiRecording || json.schema.multiSession)) list = json[k];
    });
    (recs || []).forEach(function (r) {
      var env = null,
        lost = false;
      if (r.node === 'OxyDex') env = recs.length === 1 && !Array.isArray(json) ? json : null;
      else if (list.length === 1) env = list[0];
      else {
        var hit = list.filter(function (e) {
          return r.t0Ms != null && obj(obj(e).recording).startEpochMs === r.t0Ms;
        });
        if (hit.length === 1) env = hit[0];
        else lost = true;
      }
      r.report = pick(env, r);
      if (r.report) r.report.lost = lost;
    });
  }

  /* ── nights ─────────────────────────────────────────────────────────── */
  function span(r) {
    var a = fin(r.t0Ms),
      b = fin(r.endMs);
    return a != null && b != null && b > a ? [a, b] : null;
  }
  function nights(recs) {
    var out = [];
    (recs || [])
      .filter(function (r) {
        var w = span(r);
        return r.report && w && w[1] - w[0] <= DAY;
      })
      .sort(function (a, b) {
        return a.t0Ms - b.t0Ms || (a.node < b.node ? -1 : 1);
      })
      .forEach(function (r) {
        var g = out[out.length - 1],
          w = span(r);
        // Recordings that share time are one night. A night does not grow past one day.
        if (g && w[0] < g.t1 && Math.max(g.t1, w[1]) - g.t0 <= DAY) {
          g.recs.push(r);
          g.t1 = Math.max(g.t1, w[1]);
        } else out.push({ t0: w[0], t1: w[1], recs: [r] });
      });
    out.forEach(function (g) {
      g.by = {};
      g.more = [];
      g.recs.forEach(function (r) {
        var k = g.by[r.node];
        if (!k) g.by[r.node] = r;
        else if (r.endMs - r.t0Ms > k.endMs - k.t0Ms) {
          g.more.push(k);
          g.by[r.node] = r;
        } else g.more.push(r);
      });
      g.label = isoDay(g.t0) + ' ' + clk(g.t0);
      // A node of another page part, or one that cannot be placed, still gets its reason.
      g.loaded = {};
      g.unplaced = [];
      (recs || []).forEach(function (r) {
        var w = span(r);
        if (w && w[0] < g.t1 && w[1] > g.t0) g.loaded[r.node] = true;
        else if (!w && NODES.concat(EXTRA).indexOf(r.node) >= 0) g.unplaced.push(r.node);
        if (w && w[1] - w[0] > DAY && NODES.indexOf(r.node) >= 0 && w[0] < g.t1 && w[1] > g.t0) g.long = (g.long || []).concat(r.node);
      });
    });
    return out;
  }

  /* ── the page ───────────────────────────────────────────────────────── */
  function html(g, badge, others) {
    var t0 = g.t0,
      t1 = g.t1,
      absent = [],
      noValue = [];
    function get(node) {
      return g.by[node] || null;
    }
    function rep(node) {
      return (g.by[node] && g.by[node].report) || null;
    }
    function noSensor(node) {
      if (g.long && g.long.indexOf(node) >= 0) return 'The ' + node + ' recording is longer than one day.';
      if (g.unplaced.indexOf(node) >= 0) return 'The ' + node + ' export has no start or no length.';
      return 'No ' + node + ' export is loaded for this night.';
    }
    // The reason of a loaded export: the page cannot tell its recordings apart, or it does not hold the part.
    function noPart(node, words) {
      return rep(node).lost ? 'The file holds more than one ' + node + ' recording, and the page cannot tell which one this is.' : words;
    }
    function x(t) {
      return L + ((Math.min(t1, Math.max(t0, t)) - t0) / (t1 - t0)) * PW;
    }
    function disc(key) {
      return badge(GRADES[key].evidence);
    }
    function ev(key) {
      return '<span class="nr-tier">' + disc(key) + '<i>' + GRADES[key].evidence + '</i></span>';
    }
    function num(v, unit, dec) {
      if (v == null) return '<b class="nr-none">—</b>';
      return '<b>' + (dec == null ? v : v.toFixed(dec)) + '</b>' + (unit ? ' <u>' + unit + '</u>' : '');
    }
    function val(node, key, name) {
      var r = rep(node);
      if (!r) return null;
      var v = r.n[key];
      if (v == null && !r.lost) noValue.push(name + (r.why[key] ? ' (' + reason(r.why[key]) + ')' : ''));
      return v;
    }

    // The export itself marks a doubtful HRV, and the mark stands at the number.
    function doubt(node, key) {
      return (key === 'rmssd' || key === 'sdnn') && rep(node).why.low != null;
    }

    // The time that an HRV value covers. A file that does not give it says so.
    function hrvWin(node) {
      return rep(node).n.hrvWindow || 'window not stated';
    }

    /* ── cards ── */
    function card(name, node, key, grade, unit, dec, src) {
      var v = val(node, key, name),
        under = !rep(node) ? 'No ' + node + ' export' : v == null ? 'No value in the export' : src + (key === 'rmssd' ? ', ' + hrvWin(node) : '') + (doubt(node, key) ? ', low confidence' : '');
      if (rep(node) && rep(node).lost) under = 'Recording not clear';
      return '<div class="nr-card"><h3>' + name + '</h3><div class="nr-big">' + num(v, unit, dec) + '</div><p>' + under + '</p>' + ev(grade) + '</div>';
    }
    var cards =
      card('Mean SpO₂', 'OxyDex', 'meanSpo2', 'meanSpo2', '%', 1, 'Oximeter') +
      card('ODI-4', 'OxyDex', 'odi4', 'odi4', '/h', 1, 'Oximeter') +
      card('Residual AHI', 'CPAPDex', 'residualAHI', 'residualAHI', '/h', 1, 'Scored by the CPAP') +
      card('Mask use', 'CPAPDex', 'usage', 'usage', 'h', 2, 'CPAP device') +
      card('Heart rate', 'ECGDex', 'hr', 'ecgHr', 'bpm', 1, 'Chest ECG') +
      card('rMSSD', 'ECGDex', 'rmssd', 'ecgRmssd', 'ms', 1, 'Chest ECG');

    /* ── lanes ── */
    var y = 7,
      out = '';
    function text(X, Y, cls, s, anchor) {
      out += '<text x="' + X.toFixed(1) + '" y="' + Y.toFixed(1) + '" class="' + cls + '"' + (anchor ? ' text-anchor="' + anchor + '"' : '') + '>' + esc(s) + '</text>';
    }
    function rule(Y) {
      out += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y.toFixed(1) + '" y2="' + Y.toFixed(1) + '" class="nr-gr"/>';
    }
    function bar(X, Y, w, h, fill) {
      out += '<rect x="' + X.toFixed(1) + '" y="' + Y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" fill="' + fill + '"/>';
    }
    function lane(h, title, sub, grade, draw) {
      text(0, y + 13, 'nr-lt', title);
      var two = [].concat(sub);
      two.forEach(function (s, i) {
        text(0, y + 27 + i * 12, 'nr-ls', s);
      });
      out += '<foreignObject x="0" y="' + (y + 19 + two.length * 12) + '" width="124" height="16"><div xmlns="http://www.w3.org/1999/xhtml">' + ev(grade) + '</div></foreignObject>';
      draw(y, h);
      y += h + 15;
    }
    // An absent lane keeps its place and its reason, and it takes one line of the page.
    function noLane(title, why) {
      text(0, y + 13, 'nr-lt', title);
      text(L, y + 13, 'nr-ab', why);
      y += 26;
    }
    function axis(lo, hi, marks, y0, h) {
      marks.forEach(function (v) {
        var Y = y0 + h - ((v - lo) / (hi - lo)) * h;
        rule(Y);
        text(L - 5, Y + 3.5, 'nr-ax', v, 'end');
      });
    }
    function hatch(a, b, y0, h) {
      if (b > t0 && a < t1 && b > a) bar(x(a), y0, Math.max(1.5, x(b) - x(a)), h, 'url(#nrHatch)');
    }
    /* The stretches of the night with no value: before the first row, a null row, a missing row, and
       after the last row. `step` is the length of one row. */
    function holes(list, step) {
      var res = [],
        end = t0;
      list.forEach(function (r) {
        if (r.v == null) return;
        if (r.tMs - end > step * 0.5) res.push([end, r.tMs]);
        end = Math.max(end, r.tMs + step);
      });
      if (t1 - end > step * 0.5) res.push([end, t1]);
      return res;
    }
    function range(lists, lo, hi, by) {
      lists.forEach(function (list) {
        (list || []).forEach(function (r) {
          if (r.v == null) return;
          while (r.v < lo) lo -= by;
          while (r.v > hi) hi += by;
        });
      });
      return [Math.max(0, lo), hi];
    }
    function line(list, step, lo, hi, y0, h, colour, dash) {
      var d = '',
        last = null,
        dots = '';
      list.forEach(function (r, i) {
        if (r.v == null) {
          last = null;
          return;
        }
        var join = last != null && r.tMs - last <= step * 1.5,
          nx = list[i + 1],
          alone = !join && !(nx && nx.v != null && nx.tMs - r.tMs <= step * 1.5);
        var X = x(r.tMs).toFixed(1),
          Y = (y0 + h - ((r.v - lo) / (hi - lo)) * h).toFixed(1);
        // A value between two holes has no line, so it is a dot.
        if (alone) dots += '<circle cx="' + X + '" cy="' + Y + '" r="1.6" fill="' + colour + '"/>';
        else d += (join ? 'L' : 'M') + X + ' ' + Y;
        last = r.tMs;
      });
      out += '<path d="' + d + '" fill="none" stroke="' + colour + '" stroke-width="1.6"' + (dash ? ' stroke-dasharray="5 3"' : '') + '/>' + dots;
    }
    function any(list) {
      return !!(
        list &&
        list.some(function (r) {
          return r.v != null;
        })
      );
    }
    var OX = rep('OxyDex'),
      EC = rep('ECGDex'),
      CP = rep('CPAPDex'),
      PP = rep('PpgDex'),
      MO = rep('MotionDex');
    var pulse = PP && PP.site === 'wrist' ? 'Wrist' : PP && PP.site === 'finger' ? 'Finger' : 'Optical pulse';

    var sp = OX && OX.s.spo2;
    if (!OX) noLane('SpO₂, %', noSensor('OxyDex'));
    else if (!sp) noLane('SpO₂, %', 'This OxyDex export holds no SpO₂ series. A one-night export of OxyDex holds it.');
    else
      lane(118, 'SpO₂, %', sp.hz === 1 ? 'each second' : 'each sample', 'meanSpo2', function (y0, h) {
        var o0 = get('OxyDex').t0Ms,
          stepMs = 1000 / sp.hz,
          perCol = (t1 - t0) / PW,
          end = t0,
          lo = 84;
        // A hole is longer than one sample and longer than one column. Shorter ones cannot be seen here.
        function gap(to) {
          if (to - end > Math.max(stepMs / 2, perCol)) hatch(end, to, y0, h);
        }
        sp.values.forEach(function (v, i) {
          if (v == null) return;
          while (v < lo) lo -= 5;
          gap(o0 + i * stepMs);
          end = Math.max(end, o0 + (i + 1) * stepMs);
        });
        gap(t1);
        var marks = [];
        for (var k = 100; k >= lo; k -= 5) marks.push(k);
        axis(lo, 100, marks, y0, h);
        // One column of the drawing shows the lowest and the highest sample in it, and no average.
        var d = '';
        for (var c = 0; c < PW; c++) {
          var a = Math.max(0, Math.ceil((t0 + c * perCol - o0) / stepMs)),
            b = Math.min(sp.values.length, Math.ceil((t0 + (c + 1) * perCol - o0) / stepMs)),
            min = null,
            max = null;
          for (var i = a; i < b; i++) {
            var v = sp.values[i];
            if (v == null) continue;
            if (min == null || v < min) min = v;
            if (max == null || v > max) max = v;
          }
          if (min == null) continue;
          var top = y0 + h - ((max - lo) / (100 - lo)) * h,
            low = y0 + h - ((min - lo) / (100 - lo)) * h;
          d += 'M' + (L + c + 0.5) + ' ' + top.toFixed(1) + 'V' + (low + 1.4).toFixed(1);
        }
        // In a short recording one sample is wider than one column, and the mark is as wide as the sample.
        out += '<path d="' + d + '" stroke="#1f63a8" stroke-width="' + Math.max(1.1, stepMs / perCol + 0.1).toFixed(1) + '" fill="none"/>';
      });

    var eHr = EC && any(EC.s.hr) ? EC.s.hr : null,
      pHr = PP && any(PP.s.hr) ? PP.s.hr : null;
    if (!eHr && !pHr) {
      var blind = [EC && 'ECGDex', PP && 'PpgDex'].filter(function (k) {
        return k && rep(k).lost;
      })[0];
      noLane('Heart rate, bpm', blind ? noPart(blind) : EC || PP ? 'The loaded ECGDex and PpgDex exports hold no heart rate series.' : 'No ECGDex or PpgDex export is loaded for this night.');
    } else
      lane(92, 'Heart rate, bpm', 'five-minute means', eHr ? 'ecgHr' : 'ppgHr', function (y0, h) {
        var q = range([eHr, pHr], 45, 75, 15),
          marks = [];
        for (var k = q[0]; k <= q[1]; k += 15) marks.push(k);
        axis(q[0], q[1], marks, y0, h);
        // Two sources share this lane. A hole of one source is a named strip and covers no line of the other.
        [
          [eHr, 'no usable chest ECG', y0 + 3],
          [pHr, 'no usable ' + pulse.toLowerCase() + ' signal', y0 + h - 14]
        ].forEach(function (z) {
          if (!z[0]) return;
          holes(z[0], 5 * MIN).forEach(function (s) {
            // A short edge of the night gets its strip and no words.
            hatch(s[0], s[1], z[2], 11);
            if (s[1] - s[0] < 8 * MIN) return;
            var right = x(s[1]) > W - R - 130;
            text(right ? x(s[0]) - 4 : x(s[1]) + 4, z[2] + 9.5, 'nr-ax', z[1], right ? 'end' : null);
          });
        });
        if (pHr) line(pHr, 5 * MIN, q[0], q[1], y0, h, '#b35c00', true);
        if (eHr) line(eHr, 5 * MIN, q[0], q[1], y0, h, '#0b7d72');
      });
    if (eHr && !pHr) absent.push([pulse + ' heart rate', PP ? noPart('PpgDex', 'The PpgDex export holds no heart rate series.') : noSensor('PpgDex')]);
    if (pHr && !eHr) absent.push(['Chest heart rate', EC ? noPart('ECGDex', 'The ECGDex export holds no heart rate series.') : noSensor('ECGDex')]);

    function plain(title, sub, grade, list, step, lo, hi, by, colour) {
      lane(66, title, sub, grade, function (y0, h) {
        var q = range([list], lo, hi, by);
        axis(q[0], q[1], [q[0], (q[0] + q[1]) / 2, q[1]], y0, h);
        holes(list, step).forEach(function (s) {
          hatch(s[0], s[1], y0, h);
        });
        line(list, step, q[0], q[1], y0, h, colour);
      });
    }
    if (EC && any(EC.s.rmssd)) plain('rMSSD, ms', 'chest ECG', 'ecgRmssd', EC.s.rmssd, 5 * MIN, 0, 60, 20, '#0b7d72');
    else noLane('rMSSD, ms', EC ? noPart('ECGDex', 'The ECGDex export holds no rMSSD series.') : noSensor('ECGDex'));
    if (CP && any(CP.s.resp)) plain('Breathing, /min', 'mask, each minute', 'maskResp', CP.s.resp, MIN, 10, 20, 2, '#44546a');
    else noLane('Breathing, /min', CP ? noPart('CPAPDex', 'The CPAPDex export holds no breathing rate series.') : noSensor('CPAPDex'));

    if (!CP) noLane('Mask events', noSensor('CPAPDex'));
    else if (!CP.s.events) noLane('Mask events', noPart('CPAPDex', 'The CPAPDex export holds no scored index, so an empty lane would mean nothing here.'));
    else if (!CP.s.events.length && CP.n.residualAHI > 0) noLane('Mask events', 'The CPAPDex export holds the scored index, and it holds no event times.');
    else
      lane(48, 'Mask events', 'scored by the device', 'residualAHI', function (y0) {
        var own = CP.s.mask && CP.s.mask.length ? CP.s.mask : [[get('CPAPDex').t0Ms, get('CPAPDex').endMs]],
          end = t0;
        own.concat([[t1, t1]]).forEach(function (s) {
          hatch(end, s[0], y0, 48);
          end = Math.max(end, s[1]);
        });
        CLASSES.forEach(function (c, i) {
          var Y = y0 + i * 16;
          text(L - 5, Y + 11, 'nr-ax', c[1], 'end');
          rule(Y + 15);
          CP.s.events.forEach(function (e) {
            if (e.cls === c[0] && e.tMs >= t0 && e.tMs <= t1) bar(x(e.tMs), Y + 2, 2, 12, c[2]);
          });
        });
      });
    if (CP && CP.s.events) {
      var out1 = CP.s.events.filter(function (e) {
        return e.tMs < t0 || e.tMs > t1;
      }).length;
      if (CP.s.untimed > 0)
        absent.push([
          'Events with no time',
          CP.s.untimed + ' scored event' + (CP.s.untimed === 1 ? ' has' : 's have') + ' no usable time, so the lane does not show ' + (CP.s.untimed === 1 ? 'it.' : 'them.')
        ]);
      if (out1)
        absent.push(['Events outside', out1 + ' scored event' + (out1 === 1 ? ' is' : 's are') + ' outside the time of this page, so the lane does not show ' + (out1 === 1 ? 'it.' : 'them.')]);
      var other = CP.s.events.filter(function (e) {
        return !CLASSES.some(function (c) {
          return c[0] === e.cls;
        });
      }).length;
      if (other) absent.push(['Other mask events', other + ' scored event' + (other === 1 ? ' has' : 's have') + ' another class, and the lane has no row for ' + (other === 1 ? 'it.' : 'them.')]);
    }

    if (EC && any(EC.s.stages))
      lane(56, 'Sleep stage', ['estimate from', 'heart rate'], 'stages', function (y0) {
        holes(EC.s.stages, 5 * MIN).forEach(function (s) {
          hatch(s[0], s[1], y0, 56);
        });
        STAGES.forEach(function (k, i) {
          var Y = y0 + i * 14;
          text(L - 5, Y + 10, 'nr-ax', k[0], 'end');
          rule(Y + 13);
          EC.s.stages.forEach(function (s) {
            if (s.v === k[0] && s.tMs < t1) bar(x(s.tMs), Y + 2, x(s.tMs + 5 * MIN) - x(s.tMs) + 0.3, 10, k[1]);
          });
        });
      });
    else noLane('Sleep stage', EC ? noPart('ECGDex', 'The ECGDex export holds no sleep stages.') : noSensor('ECGDex'));

    var odd = ((EC && EC.s.stages) || []).filter(function (s) {
      return (
        s.v != null &&
        !STAGES.some(function (k) {
          return k[0] === s.v;
        })
      );
    }).length;
    if (odd)
      absent.push(['Other stages', odd + (odd === 1 ? ' part of the night has' : ' parts of the night have') + ' another stage name, and the lane has no row for ' + (odd === 1 ? 'it.' : 'them.')]);

    if (MO && any(MO.s.activity))
      lane(46, 'Movement', MO.s.activitySec != null ? MO.s.activitySec + ' s counts' : 'counts', 'activity', function (y0, h) {
        var top = 1;
        MO.s.activity.forEach(function (a) {
          if (a.v > top) top = a.v;
        });
        holes(MO.s.activity, MO.s.activityStep).forEach(function (s) {
          hatch(s[0], s[1], y0, h);
        });
        text(L - 5, y0 + 8, 'nr-ax', top, 'end');
        text(L - 5, y0 + h + 3, 'nr-ax', 0, 'end');
        rule(y0 + h);
        MO.s.activity.forEach(function (a) {
          if (a.v > 0 && a.tMs >= t0 && a.tMs <= t1) bar(x(a.tMs), y0 + h - (a.v / top) * h, 1.2, (a.v / top) * h, '#5b6470');
        });
      });
    else noLane('Movement', MO ? noPart('MotionDex', 'The MotionDex export holds no movement series.') : noSensor('MotionDex'));

    var grid = '',
      every = t1 - t0 > 14 * HOUR ? 2 * HOUR : t1 - t0 < 2 * HOUR ? HOUR / 4 : HOUR;
    for (var t = Math.ceil(t0 / every) * every; t < t1; t += every) {
      var X = x(t).toFixed(1);
      grid += '<line x1="' + X + '" x2="' + X + '" y1="0" y2="' + (y - 6) + '" class="nr-gv"/><text x="' + X + '" y="' + (y + 9) + '" class="nr-ax" text-anchor="middle">' + clk(t) + '</text>';
    }
    var svg =
      '<svg viewBox="0 0 ' +
      W +
      ' ' +
      (y + 14) +
      '" role="img" aria-label="The night on one time axis"><defs><pattern id="nrHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#f1f3f6"/><line x1="0" x2="0" y1="0" y2="6" stroke="#98a2b0" stroke-width="1.6"/></pattern></defs>' +
      grid +
      out +
      '</svg>';

    /* ── dense numbers ── */
    function row(name, node, key, grade, unit, label) {
      if (!rep(node)) return '';
      var v = val(node, key, label || name);
      return (
        '<tr><th>' +
        name +
        (v != null && (key === 'rmssd' || key === 'sdnn') ? ' <small>' + hrvWin(node) + '</small>' : '') +
        '</th><td>' +
        num(v, unit) +
        (v != null && doubt(node, key) ? '<em>low confidence</em>' : '') +
        '</td><td>' +
        ev(grade) +
        '</td></tr>'
      );
    }
    function tab(head, sub, list, none) {
      var body = list.join('');
      return '<div class="nr-tab"><h3>' + head + ' <small>' + sub + '</small></h3>' + (body ? '<table>' + body + '</table>' : '<p>' + none + '</p>') + '</div>';
    }
    var dense =
      tab(
        'Oxygen',
        'oximeter',
        [row('Lowest SpO₂', 'OxyDex', 'minSpo2', 'minSpo2', '%'), row('Time below 90 %', 'OxyDex', 't90', 't90', '%'), row('Count of 4 % falls', 'OxyDex', 'odi4Count', 'odi4', '')],
        noSensor('OxyDex')
      ) +
      tab(
        'Mask',
        'CPAP device',
        [
          row('Obstructive', 'CPAPDex', 'obstructive', 'obstructive', '/h', 'Obstructive index'),
          row('Central', 'CPAPDex', 'central', 'central', '/h', 'Central index'),
          row('Hypopnea', 'CPAPDex', 'hypopnea', 'hypopnea', '/h', 'Hypopnea index'),
          row('Pressure, median', 'CPAPDex', 'pressure', 'pressure', 'cmH₂O', 'Pressure'),
          row('Leak, 95th pct.', 'CPAPDex', 'leak', 'leak', 'L/min', 'Leak'),
          row('Large-leak time', 'CPAPDex', 'largeLeak', 'largeLeak', '%')
        ],
        noSensor('CPAPDex')
      ) +
      tab(
        'Heart',
        PP ? 'chest ECG and ' + pulse.toLowerCase() : 'chest ECG',
        [
          row('SDNN, ECG', 'ECGDex', 'sdnn', 'ecgSdnn', 'ms'),
          row('Usable ECG', 'ECGDex', 'usable', 'ecgUsable', '%'),
          row('Heart rate, ' + (PP && PP.site ? PP.site : 'pulse'), 'PpgDex', 'hr', 'ppgHr', 'bpm'),
          row('rMSSD, ' + (PP && PP.site ? PP.site : 'pulse'), 'PpgDex', 'rmssd', 'ppgRmssd', 'ms'),
          row('Usable ' + (PP && PP.site ? PP.site : 'pulse'), 'PpgDex', 'usable', 'ppgUsable', '%')
        ],
        'No ECGDex or PpgDex export is loaded for this night.'
      ) +
      tab(
        'Breathing',
        'rate of each source',
        [
          row('Mask flow', 'CPAPDex', 'resp', 'maskResp', '/min', 'Breathing rate of the mask'),
          row('ECG', 'ECGDex', 'resp', 'ecgResp', '/min', 'Breathing rate of the ECG'),
          row('Motion', 'MotionDex', 'resp', 'motionResp', '/min', 'Breathing rate of the motion sensor')
        ],
        'No export with a breathing rate is loaded for this night.'
      );

    /* ── not on this page ── */
    var still = ['MotionDex', 'ECGDex'].filter(function (k) {
      return (g.long && g.long.indexOf(k) >= 0) || g.unplaced.indexOf(k) >= 0;
    })[0];
    absent.unshift([
      'Body position',
      EC || MO ? 'The direction of the chest strap is not confirmed yet, so its position is not shown.' : still ? noSensor(still) : 'No ECGDex or MotionDex export is loaded for this night.'
    ]);
    EXTRA.forEach(function (node) {
      absent.push([node === 'EEGDex' ? 'Brain waves' : 'Glucose', g.loaded[node] ? 'The ' + node + ' export is loaded, and this page has no part for it.' : noSensor(node)]);
    });
    if (noValue.length) absent.push(['No value', 'The loaded exports hold no value for: ' + noValue.join(', ') + '.']);
    if (g.more.length)
      absent.push([
        'More recordings',
        'The page shows the longest recording of each app. It leaves out: ' +
          g.more
            .map(function (r) {
              return r.node + ' ' + clk(r.t0Ms) + ' to ' + clk(r.endMs);
            })
            .slice(0, 6)
            .join(', ') +
          (g.more.length > 6 ? ' and ' + (g.more.length - 6) + ' more' : '') +
          '.'
      ]);
    if (others && others.length)
      absent.push(['Other nights', 'Also loaded: ' + others.slice(0, 6).join(', ') + (others.length > 6 ? ' and ' + (others.length - 6) + ' more' : '') + '. Each night has its own page.']);

    /* ── summary ── */
    function q(grade, v, unit) {
      return '<span class="nr-q">' + disc(grade) + '<b>' + v + '</b>' + (unit ? ' ' + unit : '') + '</span>';
    }
    var sum = [];
    function say(head, parts) {
      parts = parts.filter(Boolean);
      if (parts.length) sum.push([head, parts.join(' ')]);
    }
    if (OX)
      say('Oxygen', [
        OX.n.meanSpo2 != null && 'Mean SpO₂ is ' + q('meanSpo2', OX.n.meanSpo2.toFixed(1), '%') + '.',
        OX.n.minSpo2 != null && 'The lowest value is ' + q('minSpo2', OX.n.minSpo2, '%') + '.',
        OX.n.odi4Count != null && 'The oximeter data hold ' + q('odi4', OX.n.odi4Count) + (OX.n.odi4Count === 1 ? ' fall' : ' falls') + ' of 4 % or more.'
      ]);
    if (CP)
      say('Breathing events', [
        CP.n.usage != null && 'The mask was in use for ' + q('usage', CP.n.usage.toFixed(2), 'h') + '.',
        CP.n.residualAHI != null && 'The device scored ' + q('residualAHI', CP.n.residualAHI.toFixed(1)) + ' events per hour.'
      ]);
    if (EC)
      say('Heart', [
        EC.n.hr != null && 'From the chest ECG, heart rate is ' + q('ecgHr', EC.n.hr.toFixed(1), 'bpm') + '.',
        EC.n.rmssd != null && 'rMSSD is ' + q('ecgRmssd', EC.n.rmssd.toFixed(1), 'ms') + ' (' + hrvWin('ECGDex') + ').'
      ]);
    if (EC && any(EC.s.stages)) say('Sleep', ['The stages are ' + disc('stages') + ' experimental. They come from heart rate alone, and this page does not compare them with brain waves.']);
    var low = [
      ['ECGDex', EC],
      ['PpgDex', PP]
    ]
      .filter(function (z) {
        return z[1] && z[1].why.low != null && (z[1].n.rmssd != null || z[1].n.sdnn != null);
      })
      .map(function (z) {
        return 'The ' + z[0] + ' export marks its heart rate variability as low confidence' + (z[1].why.low ? ': ' + esc(clause(z[1].why.low, 110)) : '') + '.';
      });
    say('Low confidence', low);
    sum.push([
      'Limits',
      'This page repeats numbers from the loaded exports. Each sensor keeps its own clock. Thus the times of two lanes can differ. The page does not show which event came first. The page makes no diagnosis.'
    ]);

    var days = Math.floor(t1 / DAY) - Math.floor(t0 / DAY);
    return (
      '<article class="nr"><header><h1>Night report</h1><p>' +
      day(t0) +
      ', ' +
      clk(t0) +
      ' to ' +
      clk(t1) +
      (days ? ' next day' : '') +
      ', local time</p></header><section class="nr-cards">' +
      cards +
      '</section><section class="nr-lanes"><h2>The night on one time axis</h2>' +
      svg +
      '<p class="nr-key">' +
      (eHr ? '<span><s></s>Chest ECG</span>' : '') +
      (pHr ? '<span><s class="nr-k2"></s>' + pulse + '</span>' : '') +
      (out.indexOf('#nrHatch') >= 0 ? '<span><s class="nr-k3"></s>No usable data</span>' : '') +
      (out.indexOf('>OA</text>') >= 0 ? '<span>OA obstructive apnea</span><span>CA central apnea</span><span>H hypopnea</span>' : '') +
      '</p></section><section class="nr-dense">' +
      dense +
      '</section><section class="nr-abs"><h2>Not on this page</h2>' +
      absent
        .map(function (a) {
          return '<div><b>' + esc(a[0]) + '</b><span>' + esc(a[1]) + '</span></div>';
        })
        .join('') +
      '</section><section class="nr-sum"><h2>Summary</h2>' +
      sum
        .map(function (a) {
          return '<div><b>' + a[0] + '</b><span>' + a[1] + '</span></div>';
        })
        .join('') +
      '</section><footer>Tepna Integrator. For personal self-quantification, not a medical device.</footer></article>'
    );
  }

  /* The sheet of this report alone. `print()` adds it and `afterprint` removes it, so the margins of the
     other print view stay as they are. A NAMED page does not do this: Chrome starts a second page at the
     first <svg>. `color-scheme` is dark on the root, and a dark root paints the page margins black. */
  var PAGE_CSS = '@page{size:A4 portrait;margin:9mm 10mm}@media print{html{color-scheme:light!important;background:#fff!important}body::before,body::after{display:none!important}}';
  var CSS =
    '#nightReport{display:none}' +
    '@media print{body.nr-print>*:not(#nightReport){display:none!important}body.nr-print #nightReport{display:block!important}body.nr-print{margin:0!important;padding:0!important;min-height:0!important}}' +
    '.nr{--ev-ink:#3d4a5c;width:190mm;margin:0 auto;font:9px/1.35 system-ui,sans-serif;color:#121820;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact;break-inside:avoid}' +
    '.nr *{box-sizing:border-box;margin:0}.nr header{margin-bottom:7px}.nr h1{font-size:20px;line-height:1.15;color:#121820}.nr header p{font-size:11px;color:#46515f}' +
    '.nr h2{font-size:11px;margin-bottom:4px;color:#121820}.nr h3{font-size:9.5px;font-weight:650;color:#121820}.nr h3 small{font-weight:400;color:#5a6675;font-size:8.5px}' +
    '.nr-cards{display:grid;grid-template-columns:repeat(6,1fr);border:1px solid #c6cdd6;border-radius:6px;margin-bottom:8px}.nr-card{padding:6px 9px 7px}.nr-card+.nr-card{border-left:1px solid #dde2e8}' +
    '.nr-big b{font-size:23px;line-height:1.2;font-variant-numeric:tabular-nums;letter-spacing:-.02em}.nr-big u{text-decoration:none;font-size:10px;color:#46515f}.nr-card p{color:#5a6675;font-size:8.5px;margin-bottom:3px}.nr .nr-none{color:#7a8593;font-weight:400}' +
    '.nr-tier{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}.nr-tier i{font-style:normal;font-size:8.5px;color:#46515f}.nr-tier .ev{width:8px!important;height:8px!important;margin:0!important;position:static!important;opacity:1!important}.nr-tier .ev-measured{border-width:1.5px!important}' +
    '.nr-lanes svg{overflow:visible;width:100%;display:block}.nr-lt{font-size:12px;font-weight:650;fill:#121820}.nr-ls{font-size:10.5px;fill:#5a6675}.nr-ab{font-size:11px;fill:#46515f}.nr-lanes svg .nr-tier{padding-left:1px}.nr-lanes svg .nr-tier i{font-size:10.5px}.nr-lanes svg .nr-tier .ev{width:9px!important;height:9px!important}.nr-ax{font-size:10px;fill:#5a6675}.nr-gr{stroke:#dde2e8}.nr-gv{stroke:#e8ebef}.nr foreignObject{overflow:visible}' +
    '.nr-key{display:flex;gap:14px;color:#46515f;font-size:8.5px;margin:2px 0 8px!important}.nr-key s{display:inline-block;width:16px;height:0;border-top:2px solid #0b7d72;vertical-align:middle;margin-right:4px}.nr-key .nr-k2{border-top:2px dashed #b35c00}.nr-key .nr-k3{height:8px;border:0;background:repeating-linear-gradient(135deg,#98a2b0 0 1px,#f1f3f6 1px 4px)}' +
    '.nr-dense{display:grid;grid-template-columns:1fr 1.15fr 1.15fr 1fr;gap:14px;border-top:1px solid #c6cdd6;padding-top:6px;margin-bottom:7px}.nr table{width:100%;border-collapse:collapse}.nr th{font-weight:400;text-align:left}.nr th small{display:block;font-size:7.5px;color:#5a6675;white-space:normal}.nr td,.nr th{padding:2px 0;white-space:nowrap;vertical-align:middle;border:0;border-bottom:1px solid #eceff2;font-size:8.5px;color:#121820;background:none;text-transform:none;letter-spacing:0;font-family:inherit}.nr th{padding-right:6px}.nr tr:last-child>*{border-bottom:0}.nr td:nth-child(2){text-align:right;padding-right:7px;font-variant-numeric:tabular-nums}.nr td em{display:block;font-style:normal;font-size:8px;line-height:1.1;color:#8a4b00}.nr td:last-child{width:58px}.nr td .nr-tier{display:flex}.nr td u{text-decoration:none;color:#5a6675}.nr-tab .nr-tier i{font-size:8px}.nr-tab p{color:#46515f}' +
    '.nr-abs,.nr-sum{border-top:1px solid #c6cdd6;padding-top:6px}.nr-abs{margin-bottom:7px}.nr-abs div,.nr-sum div{display:grid;grid-template-columns:96px 1fr}.nr-sum div{font-size:9.5px;padding:2px 0}.nr-sum .ev{width:7px!important;height:7px!important;margin:0 3px 0 1px!important;opacity:1!important}.nr-sum .ev-measured{border-width:1.2px!important}.nr-q{white-space:nowrap}' +
    '.nr footer{margin-top:6px;color:#5a6675;font-size:8.5px}';

  /* ── print ──────────────────────────────────────────────────────────── */
  /* A4 less the two margins of 9 mm is 1054 px. The system font is not the same on each computer, so the
     fullest page can be higher than that. Then the page gets smaller, and it stays one page. */
  var PAGE_PX = 1054;
  function fit(height) {
    return height > PAGE_PX - 4 ? Math.floor(((PAGE_PX - 4) / height) * 1000) / 1000 : 1;
  }
  function print(night, others) {
    var doc = root.document,
      host = doc.getElementById('nightReport');
    if (!host) {
      var st = doc.createElement('style');
      st.textContent = CSS;
      doc.head.appendChild(st);
      host = doc.createElement('div');
      host.id = 'nightReport';
      doc.body.appendChild(host);
    }
    host.innerHTML = html(night, root.MetricRegistry.badge, others);
    // The report is hidden on the screen, so it is laid out out of sight for the measurement.
    host.style.cssText = 'display:block;position:absolute;left:0;top:0;visibility:hidden';
    var zoom = fit(host.firstChild.getBoundingClientRect().height);
    host.style.cssText = '';
    if (zoom < 1) host.firstChild.style.zoom = zoom;
    var page = doc.getElementById('nightReportPage');
    if (!page) {
      page = doc.createElement('style');
      page.id = 'nightReportPage';
      page.textContent = PAGE_CSS;
      doc.head.appendChild(page);
    }
    doc.body.classList.add('nr-print');
    function done() {
      doc.body.classList.remove('nr-print');
      page.remove();
      root.removeEventListener('afterprint', done);
    }
    root.addEventListener('afterprint', done);
    root.print();
  }

  root.IntegratorReport = { GRADES: GRADES, REASONS: REASONS, clause: clause, CSS: CSS, PAGE_CSS: PAGE_CSS, attach: attach, nights: nights, html: html, fit: fit, print: print };
})(typeof window !== 'undefined' ? window : globalThis);
