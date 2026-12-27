/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   integrator-longitudinal.js — CROSS-NODE LONGITUDINAL read + durable store.
   ────────────────────────────────────────────────────────────────────────
   Orthogonal to the same-night fusion layer. Consumes the standardized
   `ganglior.crossnight` v1.0 envelopes (CROSSNIGHT-ENVELOPE-SPEC.md) that ALL EIGHT
   nodes emit — OxyDex, PulseDex, ECGDex, PpgDex, CPAPDex and, since 2026-11-11,
   HRVDex, GlucoDex and MotionDex — i.e. exactly those with a `*-cross.js`
   (ENGINE-VERIFICATION-FINDINGS §1.7; this line used to claim "every node" while
   only five did, which is what sent a reader looking for an HRVDex envelope that
   did not then exist — it says eight now because eight files exist, and the
   `crossnight-adoption` gate asserts this sentence against `ls *-cross.js`).
   MotionDex was the last one. It held no multi-session series to fold — one file is
   one session — so `motiondex-app.js` gained the store that keeps each computed
   session and `motiondex-cross.js` folds the per-session node-export envelopes.
   SPEC §7 carries the per-node table.
   Persists each node's per-day metric summaries to IndexedDB,
   and date-joins them ACROSS nodes on the shared floating wall-clock to surface
   trends and cross-signal couplings no single node can see — e.g. "declining
   autonomic recovery tracks rising ODI-4 over three weeks."

   Durable by design: the store survives reload, so longitudinal history
   accumulates across sessions. NO network. Floating tMs; getUTC* only.

   Exposes window.IntegratorLong = { open, ingest, render, clear, hasData, state }.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';
  var D = global.IntegratorDSP; // reuse fmtDate/fmtDayShort/nodeColor

  // Synthetic-filter view CSS — injected from this external module (NOT the inline
  // .src.html <style>) so adding it leaves the bundle's coarse buildHash untouched
  // (buildHash only moves on inline-script/style shell edits), keeping the legacy
  // buildHash-stamped fusion fixtures green. manifestHash moves (module changed) →
  // BUILD-MANIFEST.json is updated to match on re-bundle.
  (function injectSynthCSS() {
    try {
      if (!global.document || global.document.getElementById('long-synth-css')) return;
      var css =
        '.long-actions{ margin-left:auto; display:flex; gap:8px; align-items:center; flex-wrap:wrap; }' +
        '.cov-grid td.cg-on.cg-synth{ background:transparent; border:1px dashed var(--c); opacity:.9; }' +
        '.cov-grid td.cg-on.cg-synth.cg-lq{ opacity:.4; }' +
        '.cov-grid td.cg-on.cg-wunk{ outline:1px dotted var(--text4); outline-offset:-2px; }' +
        ".ltc-synth{ display:inline-block; margin-left:6px; font-family:'IBM Plex Mono',monospace; font-size:8.5px; font-weight:700; letter-spacing:.04em; text-transform:uppercase; color:var(--text4); border:1px dashed rgba(255,255,255,.22); border-radius:5px; padding:0 5px; vertical-align:middle; }";
      var s = global.document.createElement('style');
      s.id = 'long-synth-css';
      s.textContent = css;
      (global.document.head || global.document.documentElement).appendChild(s);
    } catch {}
  })();
  var fmtDate = D
    ? D.fmtDate
    : function (ms) {
        var d = new Date(ms);
        function p(n) {
          return n < 10 ? '0' + n : '' + n;
        }
        return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
      };
  var nodeColor = D
    ? D.nodeColor
    : function () {
        return '#8C9DB3';
      };

  // ── IndexedDB store ────────────────────────────────────────────────────────
  var DB_NAME = 'ganglior_integrator',
    DB_VER = 1,
    STORE = 'summaries',
    DEFS = 'metricDefs';
  var _db = null,
    _rows = {},
    _defs = {},
    _meta = {}, // in-memory mirror (id→record)
    /* IC-1 F4 (Tern batch 205, report 246) — every reading a same-key write left out in THIS session.
       A reload clears it: the store keeps the row that stayed and its count (`dropped`), but not the
       start and file of the reading left out, so those are named only in the session that saw them. */
    _replaced = [];

  function _openDB() {
    return new Promise(function (res, rej) {
      if (!global.indexedDB) {
        rej(new Error('IndexedDB unavailable'));
        return;
      }
      var req = global.indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(DEFS)) db.createObjectStore(DEFS, { keyPath: 'id' });
      };
      req.onsuccess = function () {
        var db = req.result;
        /* An erase waits until each open connection closes, and this page holds one until it unloads.
           So the page lets go when an erase asks, in this tab or in another. Later rows stay in memory. */
        db.onversionchange = function () {
          db.close();
          if (_db === db) _db = null;
        };
        res(db);
      };
      req.onerror = function () {
        rej(req.error);
      };
    });
  }
  function _txAll(store) {
    return new Promise(function (res, rej) {
      var out = [],
        tx = _db.transaction(store, 'readonly'),
        os = tx.objectStore(store);
      var cur = os.openCursor();
      cur.onsuccess = function (e) {
        var c = e.target.result;
        if (c) {
          out.push(c.value);
          c.continue();
        } else res(out);
      };
      cur.onerror = function () {
        rej(cur.error);
      };
    });
  }
  function _put(store, recs) {
    return new Promise(function (res, rej) {
      if (!recs.length) {
        res();
        return;
      }
      var tx = _db.transaction(store, 'readwrite'),
        os = tx.objectStore(store);
      recs.forEach(function (r) {
        os.put(r);
      });
      tx.oncomplete = function () {
        res();
      };
      tx.onerror = function () {
        rej(tx.error);
      };
      // a full disk ends the write with an abort and no error event
      tx.onabort = function () {
        rej(tx.error);
      };
    });
  }
  function _clearStore(store) {
    return new Promise(function (res, rej) {
      var tx = _db.transaction(store, 'readwrite');
      tx.objectStore(store).clear();
      tx.oncomplete = function () {
        res();
      };
      tx.onerror = function () {
        rej(tx.error);
      };
    });
  }

  /* The rows and defs that `open()` reads from the store. Exposed so a test can hand it a row in the
     shape of an older version, which no import can write (AL-1). `defs` undefined keeps the defs. */
  function _loadRows(rows, defs) {
    _rows = {};
    (rows || []).forEach(function (x) {
      _rows[x.id] = x;
    });
    if (defs !== undefined) {
      _defs = {};
      (defs || []).forEach(function (x) {
        _defs[x.id] = x;
      });
    }
  }

  // load the persisted mirror on startup
  function open() {
    return _openDB()
      .then(function (db) {
        _db = db;
        return Promise.all([_txAll(STORE), _txAll(DEFS)]);
      })
      .then(function (r) {
        _loadRows(r[0], r[1]);
        return true;
      })
      .catch(function () {
        _db = null;
        return false;
      }); // degrade gracefully (private mode etc.)
  }

  /* One message line for one import. It says "being saved" until the write ends, and then what the store
     answered. `lines` returns the live message list, because the page replaces that list. */
  function sayStored(lines, head, saved, done) {
    var wait = head + ' (being saved).';
    lines().push(wait);
    return saved.then(function (r) {
      var list = lines();
      var at = list.indexOf(wait);
      if (at < 0) return; // the page cleared its messages
      list[at] = r.ok ? head + ' (persisted).' : head.replace(/^✓/, '⚠') + '. NOT saved, because ' + r.reason + '. The rows are in this page only, and a reload loses them.';
      done();
    });
  }

  // ── detect + ingest a ganglior.crossnight envelope from any loaded JSON ──────
  // Returns { count, nodes:[], rows:n } describing what was absorbed.
  function _findEnvelopes(json) {
    var out = [];
    if (!json || typeof json !== 'object') return out;
    function isEnv(o) {
      return o && o.schema && o.schema.name === 'ganglior.crossnight' && o.metrics && Array.isArray(o.series);
    }
    if (isEnv(json)) out.push(json);
    if (json.crossNight && isEnv(json.crossNight)) out.push(json.crossNight); // node multi-item wrapper
    // some wrappers nest under different keys — be tolerant
    ['crossnight', 'cross_night', 'longitudinal'].forEach(function (k) {
      if (json[k] && isEnv(json[k])) out.push(json[k]);
    });
    return out;
  }

  /* ∅ '' IS A DECLARED UNIT, AND NO UNIT IS null. A node writes `unit: ''` for a metric with no
     dimension, such as ln rMSSD. An envelope that named no unit got the same '', so its number read as
     dimensionless. The card now prints that the unit is not declared. */
  function _unitOf(m) {
    return typeof (m && m.unit) === 'string' ? m.unit : null;
  }
  /* E3 (Tern #29119) — A NUMBER GOES INTO A SERIES IN THE UNIT OF THE SERIES. One def held the unit for
     every row, so 100 mg/dL and 5.6 mmol/L stood in one trend under the last unit. The factor is for
     glucose alone, so it converts the values of GlucoDex and of no other node (glucodex-dsp.js
     MGDL_PER_MMOL). */
  var GLU_MGDL_PER_MMOL = 18.018;
  function _toUnit(node, v, from, to) {
    if (from === to) return v;
    if (node !== 'GlucoDex') return null;
    if (from === 'mg/dL' && to === 'mmol/L') return v / GLU_MGDL_PER_MMOL;
    if (from === 'mmol/L' && to === 'mg/dL') return v * GLU_MGDL_PER_MMOL;
    return null;
  }
  /* The value of one cell in the unit of its series, or null when its unit does not convert. A row
     stored before `units` states no unit of its own, and it reads as the series unit. `undefined` is
     that case; null is an envelope that declared no unit. */
  function _cellOf(r, mid) {
    var v = r.values && r.values[mid];
    if (typeof v !== 'number' || !isFinite(v)) return null;
    var u = r.units ? r.units[mid] : undefined;
    var def = _defs[r.node + '|' + mid];
    if (u === undefined || !def || def.unit == null) return v;
    return u === null ? null : _toUnit(r.node, v, u, def.unit);
  }
  /* How many cells of one metric stay out of its series, for each unit. */
  function unitsLeftOut(node, mid, includeSynthetic) {
    var by = {};
    _allRows(includeSynthetic).forEach(function (r) {
      if (r.node !== node || !r.values || typeof r.values[mid] !== 'number' || !isFinite(r.values[mid]) || _cellOf(r, mid) !== null) return;
      var u = r.units[mid] === null ? 'no unit declared' : r.units[mid] === '' ? 'no dimension' : r.units[mid];
      by[u] = (by[u] || 0) + 1; // absence-ok: a tally of cells per unit
    });
    return by;
  }
  /* The unit that most rows of the metric state. The name decides a tie, so the order in which the
     files load decides nothing. */
  function _settleUnit(node, mid) {
    var n = {};
    Object.keys(_rows).forEach(function (id) {
      var r = _rows[id];
      var u = r.node === node && r.units && r.values && r.values[mid] != null ? r.units[mid] : null;
      if (typeof u === 'string') n[u] = (n[u] || 0) + 1; // absence-ok: a tally of rows per unit
    });
    var best = Object.keys(n).sort(function (a, b) {
      return n[b] - n[a] || (a < b ? -1 : 1);
    });
    if (best.length) _defs[node + '|' + mid].unit = best[0];
  }
  function _isDate(d) {
    return typeof d === 'string' && _sortKey({ date: d }) != null;
  }
  function _unitText(def) {
    if (!def || def.unit == null) return ' (unit not declared)';
    return def.unit === '' ? '' : ' ' + _esc(def.unit);
  }
  /* XL-1 — the starts a stored row has seen. A row from before the field knows its own start only. */
  function _startsOf(r) {
    return Array.isArray(r.starts) ? r.starts : r.t0Ms != null ? [r.t0Ms] : [];
  }
  /* ∅ AL-1 (Tern #26018) — a row stored before XL-1 has no `dropped`, and the code of that time kept no
     count of the readings it replaced. Its count is NOT KNOWN, so it is null and never 0. */
  function _droppedOf(r) {
    return typeof r.dropped === 'number' ? r.dropped : null;
  }
  /* The nearest start less than a minute away, or -1. A node can repair the start it states. */
  var SAME_START_MS = 60000;
  function _sameStart(starts, t) {
    var at = -1;
    starts.forEach(function (x, i) {
      var d = Math.abs(x - t);
      if (d < SAME_START_MS && (at < 0 || d < Math.abs(starts[at] - t))) at = i;
    });
    return at;
  }
  /* "1 other recording", "3 other nights". The unit is the word of the block, or "reading". */
  function _unitIn(r, mid) {
    return r.units ? r.units[mid] : undefined;
  }
  function _keepEarlier(was, now) {
    var out = {};
    Object.keys(was.earlier || {}).forEach(function (m) {
      out[m] = was.earlier[m];
    });
    Object.keys(was.values || {}).forEach(function (m) {
      var v = was.values[m],
        next = now.values[m],
        u = _unitIn(was, m),
        nu = _unitIn(now, m);
      if (typeof v !== 'number' || !isFinite(v)) return;
      if (v === next && u === nu) return;
      if (typeof u === 'string' && typeof nu === 'string' && u !== nu) {
        // one value in two units differs by the rounding of each file
        var inNew = _toUnit(was.node, v, u, nu);
        if (inNew != null && Math.abs(inNew - next) <= 0.01 * Math.abs(next)) return;
      } else if (v === next) return;
      out[m] = { v: v, unit: u === undefined ? null : u, engineVersion: was.engineVersion || null };
    });
    if (Object.keys(out).length) now.earlier = out;
  }
  /* The value that a later count of the same night replaced, in the unit of the series, or null. */
  function _earlierOf(r, mid) {
    var e = r.earlier && r.earlier[mid];
    if (!e || typeof e.v !== 'number' || !isFinite(e.v)) return null;
    var def = _defs[r.node + '|' + mid];
    if (e.unit == null || !def || def.unit == null) return e.v;
    return _toUnit(r.node, e.v, e.unit, def.unit);
  }
  function _otherText(n, unit) {
    return n + ' other ' + (unit || 'reading') + (n === 1 ? '' : 's');
  }
  function ingest(json, filename) {
    var envs = _findEnvelopes(json);
    if (!envs.length) return { count: 0 };
    var rowRecs = [],
      collisions = [],
      rewritten = [], // rows of earlier imports that got their unit written into them
      defRecs = [],
      undated = 0,
      badDates = 0, // E3 — items whose date is not a calendar date
      clash = {}, // metrics that arrived with another unit than the store holds
      mine = [], // the rows of this import, kept or left out
      units = {},
      nodes = {};
    envs.forEach(function (env) {
      var node = (env.schema && env.schema.node) || 'Unknown';
      var win = env.window || {};
      var unit = typeof win.unit === 'string' && win.unit ? win.unit : null;
      units[unit || 'item'] = 1;
      var onDate = {}; // row id → the readings of THIS envelope on that date
      var eng = (env.schema && env.schema.engineVersion) || null;
      nodes[node] = 1;
      // metric defs (label/unit/goodDirection) — self-describing per the spec
      Object.keys(env.metrics || {}).forEach(function (mid) {
        var m = env.metrics[mid];
        var id = node + '|' + mid;
        var held = _defs[id] ? _defs[id].unit : null;
        var said = _unitOf(m);
        if (held != null && held !== said && !clash[id]) {
          clash[id] = { node: node, mid: mid };
          // the rows from before the `units` field were read in the unit held until now, so they keep it
          Object.keys(_rows).forEach(function (rid) {
            var r = _rows[rid];
            if (r.node !== node || !r.values || r.values[mid] == null || (r.units && r.units[mid] !== undefined)) return;
            r.units = r.units || {};
            r.units[mid] = held;
            rewritten.push(r);
          });
        }
        _defs[id] = {
          id: id,
          node: node,
          metric: mid,
          label: m.label || mid,
          unit: said == null ? held : said, // an envelope that states no unit does not erase one
          goodDirection: m.goodDirection === 'up' || m.goodDirection === 'down' ? m.goodDirection : null, // ∅ undeclared stays null
          /* IC-1 (Tern batch 229 F1) — a later envelope that STATES the tier fills a def that has
             none, and an envelope that omits it never erases a tier an earlier one gave. */
          evidence: m.evidence || (_defs[id] && _defs[id].evidence) || null,
          cite: m.cite || (_defs[id] && _defs[id].cite) || '',
          engineVersion: eng
        };
        defRecs.push(_defs[id]);
      });
      var rowUnits = {};
      Object.keys(env.metrics || {}).forEach(function (mid) {
        rowUnits[mid] = _unitOf(env.metrics[mid]);
      });
      // per-item rows → one persisted row per (node, date)
      (env.series || []).forEach(function (it) {
        if (it.t0Ms == null && it.date == null) {
          undated++; // XL-2 — no place on the axis (never fabricate), so the caller gets the count
          return;
        }
        /* ∅ THIS IS AN IMPORT BOUNDARY, AND A STAMP THAT IS NOT A NUMBER IS NOT A STAMP. The only
           gate above is `_findEnvelopes`, which tests `schema.name` and two shapes, so a foreign or
           hand-edited `ganglior.crossnight` file carries whatever `t0Ms` it likes. `!= null` passed
           a string or an object straight through to the store; `_sortKey` returns it unchanged and
           the comparator at `:416` does `a - b` on it, which answers NaN and leaves the series
           order undefined. Validated ONCE here, so the stored row and the date derived from it
           cannot disagree. A row left with no placeable stamp and no date is dropped below, which
           is what the line above already decided for an undated item. */
        var t0Ms = typeof it.t0Ms === 'number' && isFinite(it.t0Ms) ? it.t0Ms : null;
        if (it.date && !_isDate(it.date)) {
          badDates++;
          return;
        }
        var date = it.date || (t0Ms != null ? fmtDate(t0Ms) : null);
        if (!date) {
          undated++;
          return;
        }
        var id = node + '|' + date;
        var rec = {
          id: id,
          node: node,
          date: date,
          t0Ms: t0Ms,
          values: it.values || {},
          units: rowUnits, // E3 — the unit each value came in; null: the envelope declared none
          /* §∅ — an item whose coverage nobody measured arrives with the floor COEFFICIENT its
             node's fits applied and `weightAbsent:true` beside it, so the flag is what travels
             here; `seriesFor` hands `weight` on as `w`, and the node engines read a number. A
             weight MISSING outright is a different statement — a producer that does not weight at
             all — and this store used to read it as 1. That arm is unreachable for every producer
             in the repo (all nine publish a number), so the `null` only makes the field honest for
             a foreign envelope. `lowQuality` keeps the same three-valued read: `null` is unknown,
             not low. */
          weight: it.weight != null ? it.weight : null,
          weightAbsent: it.weightAbsent === true,
          /* XL-3 — `false`: the node declares no coverage weighting, so an absent weight says "no beat
             count stated" and not "coverage unknown". null: the envelope does not say, and a row
             stored before this field reads the same. */
          coverageWeighted: typeof win.coverageWeighted === 'boolean' ? win.coverageWeighted : null,
          unit: unit,
          /* Tern batch 77 A4 — a metric measured over part of the item (CPAPDex ODI over its
             oximetry hours) carries its own weight. `seriesFor` reads it before `weight`. */
          metricWeights: it.metricWeights && typeof it.metricWeights === 'object' ? it.metricWeights : null,
          metricWeightAbsent: Array.isArray(it.metricWeightAbsent) ? it.metricWeightAbsent : [],
          lowQuality: it.lowQuality == null ? null : !!it.lowQuality,
          synthetic: !!(env.schema && env.schema.synthetic),
          engineVersion: eng,
          ingestedAt: Date.now(),
          src: filename || null
        };
        // F7 (DEEP-AUDIT-V) — THE OVERWRITE WAS SILENT AND THE COUNT WAS A LIE. The key is
        // node|date, and date comes from the recording's START, so a 00:01 bedtime is keyed to the
        // NEXT date and lands on top of that night. Measured on 25 real nights per node: 50 rows
        // supplied, 49 stored, OxyDex 24 series against ECGDex 25, 2026-06-27 gone from OxyDex
        // entirely. One real night destroyed and the same-night cross-node pairing lost, while the
        // UI read "absorbed 25 (persisted)" — because the count was of rows SUPPLIED, not STORED.
        // The date convention needs a SCOPED post-midnight shift (a blanket noon anchor would
        // re-date ambulatory sessions) plus an IndexedDB re-key; that is deferred to the brief.
        // What lands here is what makes the loss visible instead of silent.
        /* XL-1 (Tern #19680) — ONE ROW FOR A DATE, AND THE ROW COUNTS THE READINGS IT DROPPED. A node
           whose unit is one reading gives two or more on one date. The key stays, because the couplings
           join on it. The reading with the later start stays, whatever the order. `starts` holds each
           start seen, so a second import of one file adds nothing. A reading with no start is counted
           inside its own envelope only: two files can state the same one, and nothing tells them apart.
           Two starts less than a minute apart are one reading, stated again: the last write wins (#20903).
           A generated row is not a reading of the day. A real row stays over it, in each order. */
        var _prev = _rows[id];
        var same = _prev && !!_prev.synthetic === rec.synthetic ? _prev : null;
        var starts = same ? _startsOf(same).slice() : [];
        var at = t0Ms == null ? -1 : _sameStart(starts, t0Ms);
        var isNew = t0Ms != null && at < 0;
        var again = at >= 0 && same.t0Ms === starts[at]; // the reading that holds the row, stated again
        if (isNew) starts.push(t0Ms);
        else if (at >= 0) starts[at] = t0Ms;
        if (!onDate[id]) onDate[id] = { starts: [], noStart: 0 };
        var here = onDate[id];
        if (t0Ms == null) here.noStart++;
        else {
          var h = _sameStart(here.starts, t0Ms);
          if (h < 0) here.starts.push(t0Ms);
          else here.starts[h] = t0Ms;
        }
        var stays;
        if (_prev && !same) stays = rec.synthetic;
        else stays = !!same && !again && same.t0Ms != null && (t0Ms == null || same.t0Ms > t0Ms);
        var keep = stays ? _prev : rec;
        var lost = stays ? rec : _prev;
        /* A loss is named when it is a new one: another start, a side with no start, or the other class. */
        if (lost && (!same || isNew || (lost.t0Ms == null) !== (keep.t0Ms == null))) {
          collisions.push({ id: id, node: node, date: date, unit: unit, keptT0Ms: keep.t0Ms, lostT0Ms: lost.t0Ms, lostSrc: lost.src || null, src: keep.src || null });
        }
        /* A NIGHT COUNTED AGAIN KEEPS ITS EARLIER VALUE (Tern #29243 part f). The store holds one row for a
           night, and a new count of the same reading replaced the first one with no notice. Two rows with no
           start are the same reading only when this envelope states one of them. */
        if (!stays && same && (again || (t0Ms == null && same.t0Ms == null && here.noStart === 1))) _keepEarlier(same, rec);
        if (same || !stays) {
          keep.starts = starts;
          /* An old row with no count joins a new one: a known count above 0 stays, else it stays null. */
          var prior = same ? _droppedOf(same) : 0;
          var seen = Math.max(starts.length - 1, here.starts.length + here.noStart - 1);
          if (prior === null) keep.dropped = seen > 0 ? seen : null;
          else keep.dropped = Math.max(prior, seen);
        }
        mine.push(rec);
        _rows[id] = keep;
        rowRecs.push(keep);
      });
    });
    Object.keys(clash).forEach(function (id) {
      _settleUnit(clash[id].node, clash[id].mid);
    });
    // write-through to IndexedDB; `saved` tells the caller how the write ended (the mirror already holds it)
    var saved = _db
      ? Promise.all([_put(STORE, rowRecs.concat(rewritten)), _put(DEFS, defRecs)]).then(
          function () {
            return { ok: true, reason: null };
          },
          function (e) {
            return { ok: false, reason: 'the browser store refused the write' + (e && e.name ? ' (' + e.name + ')' : '') };
          }
        )
      : Promise.resolve({ ok: false, reason: 'no browser store is open' });
    // `rows` counts the rows of this import that hold their date now, not what was handed in: a
    // reading that was left out is not absorbed. `supplied` keeps the number handed in, so a caller
    // can show both, and `collisions` names every new reading left out.
    var nStayed = mine.filter(function (r) {
      return _rows[r.id] === r;
    }).length;
    if (collisions.length && typeof console !== 'undefined' && console.warn) {
      console.warn('[longitudinal] ' + collisions.length + ' reading(s) left out by a same-key collision: the store holds one for each node and date (DEEP-AUDIT-V F7):', collisions);
    }
    collisions.forEach(function (c) {
      _replaced.push(c);
    });
    return {
      count: envs.length,
      nodes: Object.keys(nodes),
      rows: nStayed,
      supplied: rowRecs.length,
      undated: undated,
      badDates: badDates,
      saved: saved,
      units: Object.keys(units),
      collisions: collisions
    };
  }

  function clear() {
    _rows = {};
    _defs = {};
    _replaced = [];
    _meta = {};
    if (_db) {
      return Promise.all([_clearStore(STORE), _clearStore(DEFS)]);
    }
    return Promise.resolve();
  }
  function _deleteIds(store, ids) {
    return new Promise(function (res, rej) {
      if (!ids.length) {
        res();
        return;
      }
      var tx = _db.transaction(store, 'readwrite'),
        os = tx.objectStore(store);
      ids.forEach(function (id) {
        os.delete(id);
      });
      tx.oncomplete = function () {
        res();
      };
      tx.onerror = function () {
        rej(tx.error);
      };
    });
  }
  // Delete ONLY synthetic rows (schema.synthetic) — keeps real + pre-Round-I
  // (undefined `synthetic`) rows. Mirrors clear()'s sync-mirror + write-through shape.
  function clearSynthetic() {
    var ids = Object.keys(_rows).filter(function (id) {
      return !!_rows[id].synthetic;
    });
    ids.forEach(function (id) {
      delete _rows[id];
    }); // prune in-memory mirror (sync)
    if (_db) {
      return _deleteIds(STORE, ids);
    } // metricDefs left as-is (shared, harmless)
    return Promise.resolve();
  }
  function hasData() {
    return Object.keys(_rows).length > 0;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ANALYSIS — group, align by date across nodes, correlate
  // ════════════════════════════════════════════════════════════════════════
  // Pure, Node-CI-testable synthetic filter. `includeSynthetic` defaults to true
  // (only drops rows when explicitly false). A row with NO `synthetic` field is a
  // pre-Round-I real row → treated as real and always kept.
  function filterSynthetic(rows, includeSynthetic) {
    return includeSynthetic === false
      ? rows.filter(function (r) {
          return !r.synthetic;
        })
      : rows;
  }
  function countSynthetic() {
    var n = 0;
    Object.keys(_rows).forEach(function (id) {
      if (_rows[id].synthetic) n++;
    });
    return n;
  }
  function hasSynthetic() {
    return countSynthetic() > 0;
  }

  function _allRows(includeSynthetic) {
    var rows = Object.keys(_rows).map(function (k) {
      return _rows[k];
    });
    return filterSynthetic(rows, includeSynthetic);
  }
  function nodes(includeSynthetic) {
    var s = {};
    _allRows(includeSynthetic).forEach(function (r) {
      s[r.node] = 1;
    });
    return Object.keys(s).sort();
  }
  /* ∅ The strip orders its columns on the SAME key as the series, so an unplaceable date lands
     last in both. A plain string sort put `2026-13-45` after `2026-12-31` and before nothing, while
     the series read it as the start. One row answers for its date column: two rows sharing a date
     string share a civil day. A date no row can place keeps its column, and `_coverageGrid` marks
     it. */
  function datesSorted(includeSynthetic) {
    var s = {};
    _allRows(includeSynthetic).forEach(function (r) {
      if (!s[r.date] || (!_placed(s[r.date]) && _placed(r))) s[r.date] = r;
    });
    return Object.keys(s).sort(function (a, b) {
      return _byKey(s[a], s[b]);
    });
  }

  // every (node, metric) that has ≥1 value
  function metricKeys(includeSynthetic) {
    var s = {};
    _allRows(includeSynthetic).forEach(function (r) {
      Object.keys(r.values || {}).forEach(function (mid) {
        if (r.values[mid] != null) s[r.node + '|' + mid] = 1;
      });
    });
    return Object.keys(s);
  }
  // DSP-NITS-2026-07-03 §1: ONE sort key — t0Ms when present (`!= null`: 0 is the sanctioned
  // "undated → anchor at 0" value, never rerouted by truthiness), else Date.parse(date) for rows
  // with no t0Ms at all. The residual real-UTC-midnight vs floating-t0Ms skew is bounded to one
  // tz offset and only affects t0Ms-less rows — do NOT "fix" it by converting t0Ms to real-UTC
  // (that would break the floating-clock invariant, Clock Contract §1).
  function _sortKey(r) {
    // DEEP-AUDIT-III §1.4 — `Date.parse(r.date)` is banned by the Clock Contract §2.4 (regex +
    // Date.UTC, never a locale parse). It happened to be benign here because `date` is always a
    // fmtDate() 'YYYY-MM-DD' string, which the spec parses as UTC — but "benign today" is how a
    // footgun waits, and the house lint could not see this file at all until the scan was widened.
    // Parse the shape explicitly instead.
    if (r.t0Ms != null) return r.t0Ms;
    // The shape test stays here, so this key still accepts exactly the rows it accepted. The
    // INSTANT comes from clock.js, which range-validates the components (Clock Contract §2.7) —
    // the bare `Date.UTC` that stood here turned `2026-13-45` into 2027-02-14 and `2026-02-30`
    // into 2026-03-02, sorting a row by a date no capture ever had. `parseTimestamp` REQUIRES a
    // time component (a bare `YYYY-MM-DD` returns null), so a date-only field is anchored at
    // midnight explicitly, which is what the `Date.UTC(y, m, d)` here already meant.
    /* ∅ A STAMP THIS KEY CANNOT PLACE IS null, NEVER 0. A 0 key reads as 1970-01-01, so
       `2026-13-45` sorted ahead of every real night and became the series START, and the trend
       delta read its value as the first one. Every STORED row carries a date string (`ingest`
       drops an item with neither stamp), so the two arms below say one thing: no placeable
       instant. A caller sorts a null key LAST, and leaves such a row out of a delta. */
    var d = String(r.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
    var p = DexClock.parseTimestamp(d + ' 00:00:00');
    return p ? p.tMs : null;
  }
  /* One comparator for every ordering here, so the strip and the trend agree. An unplaceable row
     sorts last, and two of them keep the order they arrived in. */
  function _byKey(a, b) {
    var ka = _sortKey(a),
      kb = _sortKey(b);
    if (ka == null) return kb == null ? 0 : 1;
    if (kb == null) return -1;
    return ka - kb;
  }
  function _placed(r) {
    return _sortKey(r) != null;
  }
  /* XL-3 — an absent weight says "coverage unknown" only where the node weighs by coverage. */
  function _coverageUnknown(r) {
    return !!r.weightAbsent && r.coverageWeighted !== false;
  }
  function seriesFor(node, mid, includeSynthetic) {
    return _allRows(includeSynthetic)
      .filter(function (r) {
        /* ∅ A CELL THAT IS NOT A FINITE NUMBER IS NOT A VALUE. A foreign
           `ganglior.crossnight` carries whatever `values` it holds, and a string cell reached the
           trend arithmetic: the min/max read it, the spark drew NaN coordinates and the delta
           printed NaN. The cell is ABSENT here, and the count under the grid states it. */
        return r.node === node && _cellOf(r, mid) !== null;
      })
      .map(function (r) {
        /* §∅ — `weightAbsent` RIDES ALONG for the reason §9.3 gives one screen down: this
           projection is HAND-PICKED, so a field added to the stored row is invisible to every
           consumer until it is named here. Without it a consumer cannot tell the floor COEFFICIENT
           an unmeasured night was given from a coverage somebody measured at 5 %. */
        var own = r.metricWeights && typeof r.metricWeights[mid] === 'number';
        var ownAbsent = own && Array.isArray(r.metricWeightAbsent) && r.metricWeightAbsent.indexOf(mid) >= 0;
        return {
          date: r.date,
          t0Ms: r.t0Ms,
          v: _cellOf(r, mid),
          w: own ? r.metricWeights[mid] : r.weight,
          weightAbsent: own ? ownAbsent : _coverageUnknown(r),
          dropped: _droppedOf(r),
          earlier: _earlierOf(r, mid),
          unit: r.unit || null,
          lowQuality: r.lowQuality,
          synthetic: !!r.synthetic,
          /* MSX-14 (Shrike report 937) — the code that produced the value, or null when the envelope named none. */
          engineVersion: r.engineVersion || null
        };
      })
      .sort(_byKey);
  }
  /* MSX-14 (Shrike report 937, S1) — how many readings of ONE cell each engine version produced.
     The store bar names the versions of the whole store, so it cannot mark the cell where one node's
     code changed mid-series. `unstated` counts the readings whose envelope named no version: it is
     never folded into a named one, because the code behind them is unknown. */
  function _engineCounts(ser) {
    var by = {},
      order = [],
      unstated = 0;
    (ser || []).forEach(function (p) {
      var e = p.engineVersion;
      if (!e) {
        unstated++;
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(by, e)) {
        by[e] = 0;
        order.push(e);
      }
      by[e]++;
    });
    return {
      versions: order.map(function (e) {
        return { version: e, n: by[e] };
      }),
      unstated: unstated,
      n: (ser || []).length
    };
  }
  function _againChip(ser) {
    var again = ser.filter(function (p) {
      return p.earlier != null;
    });
    if (!again.length) return '';
    return (
      '<span class="ltc-offaxis" title="' +
      _esc(
        'A later file gave another value for the same recording. The line draws the later value. ' +
          again
            .map(function (p) {
              return p.date + ': ' + +p.earlier.toFixed(2) + ' before, ' + +p.v.toFixed(2) + ' now';
            })
            .join(' · ')
      ) +
      '">' +
      again.length +
      (again.length === 1 ? ' night' : ' nights') +
      ' counted again</span>'
    );
  }
  function _unitChip(by, def) {
    var us = Object.keys(by).sort();
    if (!us.length) return '';
    var n = us.reduce(function (s, u) {
      return s + by[u];
    }, 0);
    return (
      '<span class="ltc-offaxis ltc-unit" title="' +
      _esc(
        'The series is in ' +
          (def.unit || 'no unit') +
          '. These readings came in a unit that does not convert to it: ' +
          us
            .map(function (u) {
              return by[u] + ' in ' + u;
            })
            .join(', ')
      ) +
      '">' +
      n +
      ' in another unit left out</span>'
    );
  }
  /* The foot chip for those counts. One stated version over every reading draws nothing, because the
     cell then compares like with like. */
  function _engineChip(ser) {
    var c = _engineCounts(ser);
    if (!c.n || (c.versions.length === 1 && !c.unstated)) return '';
    var parts = c.versions.map(function (v) {
      return v.version + ': ' + v.n;
    });
    if (c.unstated) parts.push('no version stored: ' + c.unstated);
    var text = !c.versions.length ? 'engine version not stored' : c.versions.length === 1 ? 'engine version unknown for ' + c.unstated + ' of ' + c.n : c.versions.length + ' engine versions';
    return (
      '<span class="ltc-offaxis ltc-engine" title="' +
      _esc('Readings per engine version, of ' + c.n + ': ' + parts.join(' · ') + '. The line and the delta can include a change in the code.') +
      '">' +
      _esc(text) +
      '</span>'
    );
  }
  /* DEEP-AUDIT-II §8.4 — the footer rendered the RECORDING COUNT with a `d` (days) suffix, so a
     12-recording series spanning 90 days read "over 12d". Always in the alarming direction: the same
     delta compressed into a shorter apparent window looks like a steeper change.
     The series carries `t0Ms`, so the real span is computable — but only when EVERY item is dated.
     §9.4 flags the same hazard for `slopePerDay`: one undated item makes a per-day figure meaningless.
     So this reports the true span when it is knowable, and says what it actually has when it is not,
     rather than presenting a count as a duration. */
  function _spanLabel(ser) {
    var n = ser ? ser.length : 0;
    if (!n) return '0 recordings';
    var lo = Infinity,
      hi = -Infinity,
      dated = 0;
    for (var i = 0; i < n; i++) {
      var t = ser[i] && ser[i].t0Ms;
      if (typeof t === 'number' && isFinite(t)) {
        dated++;
        if (t < lo) lo = t;
        if (t > hi) hi = t;
      }
    }
    if (dated !== n || !(hi > lo)) return n + (n === 1 ? ' recording' : ' recordings'); // honest: no span to state
    var days = Math.round((hi - lo) / 86400000);
    return days + 'd (' + n + (n === 1 ? ' recording' : ' recordings') + ')';
  }
  /* IL-3 F2 (Tern batch 254) — the span of a set of DATE strings, in days, or null when no span is
     knowable. `_spanLabel` above answers the same question for a series that carries `t0Ms`; a
     coupling carries only its shared date strings. A count without a span reads the same for 4
     nights in a row and 4 nights over 12 weeks, so the card prints both. One unplaceable date
     leaves the whole span unstated, for the reason §8.4 gives: a partial span is not a span. */
  function _dateSpanDays(dates) {
    var n = dates ? dates.length : 0;
    if (!n) return null;
    var lo = Infinity,
      hi = -Infinity,
      dated = 0;
    for (var i = 0; i < n; i++) {
      var k = _sortKey({ date: dates[i] });
      if (k == null) continue;
      dated++;
      if (k < lo) lo = k;
      if (k > hi) hi = k;
    }
    if (dated !== n || !(hi > lo)) return null;
    return Math.round((hi - lo) / 86400000);
  }
  function defOf(node, mid) {
    return _defs[node + '|' + mid] || { label: mid, unit: null, goodDirection: null };
  }

  // evidence badge straight from the envelope's self-described evidence field
  // (System-Cohesion). Emits ONLY when evidence is present, so a node that does
  // not self-describe evidence stays unbadged rather than getting a misleading
  // default. Uses the shared MetricRegistry.badge — byte-identical to the nodes.
  /* IC-1 (Tern batch 229 F1) — a metric with no stated tier prints the words, never a disc and
     never a default grade. The Integrator bundle carries no node registry, so it cannot look the
     tier up, and a default `experimental` disc would be a fabricated grade (the registries rule the
     same way). */
  function evBadge(def) {
    try {
      if (def && def.evidence && global.MetricRegistry) return global.MetricRegistry.badge(def.evidence, def.cite);
      return '<span class="ev-none" title="The node did not state an evidence tier for this metric.">tier not stated</span>';
    } catch {
      return '';
    }
  }

  /* IL-3 O2 (Tern batch 254) — an empty list has no mean. A `0` here is a measured-looking value over
     a population of none, which is the absence bug CLAUDE.md asks a reviewer to flag. Both callers
     guard the length first (`_pearson` under 3, `_spark` under 2), so this answer reaches no surface
     today; it is the shape that matters when a third caller arrives. */
  function _mean(a) {
    var s = 0;
    if (!a || !a.length) return null;
    for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }
  function _pearson(xs, ys) {
    var n = xs.length;
    if (n < 3) return null;
    var mx = _mean(xs),
      my = _mean(ys),
      sxy = 0,
      sxx = 0,
      syy = 0;
    for (var i = 0; i < n; i++) {
      var dx = xs[i] - mx,
        dy = ys[i] - my;
      sxy += dx * dy;
      sxx += dx * dx;
      syy += dy * dy;
    }
    if (sxx === 0 || syy === 0) return null;
    return sxy / Math.sqrt(sxx * syy);
  }

  /* IL-2 F1 — shared nights where NEITHER side is floor-weighted or low-quality. A night can be both,
     so this is counted, never derived as `n` minus the two counts. */
  function _nMeasured(ma, mb, dts) {
    var k = 0;
    dts.forEach(function (d) {
      if (!ma[d].wa && !mb[d].wa && !ma[d].lq && !mb[d].lq) k++;
    });
    return k;
  }

  /* IC-1 F2 — two recordings that share a start DATE and start more than this far apart are two
     different nights. Twelve hours is half the day the key can span; it is a local choice, not a
     measured threshold. */
  var PAIR_SKEW_MAX_MS = 12 * 3600000;

  // cross-node metric couplings: for each pair of (nodeA·metricA, nodeB·metricB)
  // with nodeA≠nodeB, join on shared DATE and Pearson-correlate. Ranked by |r|.
  // EXPLORATORY (not multiple-comparison corrected) — surfaced as such.
  function crossCorrelations(minShared, includeSynthetic) {
    minShared = minShared || 4;
    var keys = metricKeys(includeSynthetic);
    // index per key: date→value
    var idx = {};
    keys.forEach(function (k) {
      var parts = k.split('|');
      var node = parts[0],
        mid = parts.slice(1).join('|');
      var map = {};
      seriesFor(node, mid, includeSynthetic).forEach(function (p) {
        /* IL-2 F1 — the weight facts stay beside the value. A floor-weighted night still carries a
           measured value, and only its weight is unknown, so the pair is annotated and never dropped. */
        map[p.date] = { v: p.v, wa: !!p.weightAbsent, lq: !!p.lowQuality, more: p.dropped > 0, t0: typeof p.t0Ms === 'number' && isFinite(p.t0Ms) ? p.t0Ms : null, syn: !!p.synthetic };
      });
      idx[k] = { node: node, mid: mid, map: map };
    });
    var out = [];
    /* MSX-14 (Shrike report 937, F2) — every cross-node pair tested, and why a pair left the list. */
    var pairs = { tested: 0, tooFew: 0, flat: 0, minShared: minShared };
    for (var i = 0; i < keys.length; i++) {
      for (var j = i + 1; j < keys.length; j++) {
        var A = idx[keys[i]],
          B = idx[keys[j]];
        if (A.node === B.node) continue; // cross-NODE only
        pairs.tested++;
        var xs = [],
          ys = [],
          dts = [],
          nFloor = 0,
          nLow = 0,
          nSyn = 0,
          nMore = 0,
          nSkewRefused = 0,
          skewMax = null,
          skewKnown = 0;
        for (var dt in A.map) {
          if (B.map[dt] != null) {
            /* IC-1 (Tern batch 205, report 246 F2) — the join is on the date string, and a date is the
               recording's START date. Two starts on one date can still be two different nights (a
               00:30 start and a 21:00 start). The skew is read from `t0Ms` and ANNOTATED. A pair
               whose starts are further apart than half a day is two nights, so it leaves the join
               and is counted. A pair where either start is unknown stays in, and says so. */
            var ta = A.map[dt].t0,
              tb = B.map[dt].t0;
            if (ta != null && tb != null) {
              var sk = Math.abs(ta - tb);
              if (sk > PAIR_SKEW_MAX_MS) {
                nSkewRefused++;
                continue;
              }
              skewKnown++;
              if (skewMax == null || sk > skewMax) skewMax = sk;
            }
            if (A.map[dt].syn || B.map[dt].syn) nSyn++;
            if (A.map[dt].more || B.map[dt].more) nMore++;
            xs.push(A.map[dt].v);
            ys.push(B.map[dt].v);
            dts.push(dt);
            if (A.map[dt].wa || B.map[dt].wa) nFloor++;
            if (A.map[dt].lq || B.map[dt].lq) nLow++;
          }
        }
        if (xs.length < minShared) {
          pairs.tooFew++;
          continue;
        }
        var r = _pearson(xs, ys);
        if (r == null) {
          pairs.flat++;
          continue;
        }
        var dA = defOf(A.node, A.mid),
          dB = defOf(B.node, B.mid);
        out.push({
          aNode: A.node,
          aMid: A.mid,
          aLabel: dA.label,
          aGood: dA.goodDirection,
          aEvidence: dA.evidence,
          aCite: dA.cite,
          bNode: B.node,
          bMid: B.mid,
          bLabel: dB.label,
          bGood: dB.goodDirection,
          bEvidence: dB.evidence,
          bCite: dB.cite,
          r: +r.toFixed(2),
          n: xs.length,
          nFloorWeighted: nFloor,
          nLowQuality: nLow,
          nMeasured: _nMeasured(A.map, B.map, dts),
          /* IC-1 F5 — shared days where a side is a generated (synthetic) row. */
          syntheticDays: nSyn,
          /* XL-1 — shared days where a side holds one reading of two or more. */
          droppedDays: nMore,
          /* IC-1 F2 — the widest start gap among the shared days with both starts known, in
             minutes, and how many days that covers. null when no shared day has both starts. */
          startSkewMaxMin: skewMax == null ? null : Math.round(skewMax / 60000),
          startSkewKnown: skewKnown,
          skewRefused: nSkewRefused,
          /* IL-3 F2 — the span the shared days cover, in days, or null when one of them carries no
             placeable date. A count alone reads the same for 4 nights in a row and 4 over 12 weeks. */
          spanDays: _dateSpanDays(dts),
          dates: dts
        });
      }
    }
    out.sort(function (a, b) {
      return Math.abs(b.r) - Math.abs(a.r);
    });
    out.forEach(function (c) {
      c.nCompared = out.length;
    });
    out.pairs = pairs; // beside the list, so every reader of the array is unchanged
    return out;
  }
  /* The population behind the couplings heading: the pairs tested, and the two ways one leaves. */
  function _pairsLine(p) {
    if (!p || !p.tested) return '';
    var left = [];
    if (p.tooFew) left.push(p.tooFew + ' share fewer than ' + p.minShared + ' dates');
    if (p.flat) left.push(p.flat + ' hold a side that does not vary');
    return '<p class="long-sub">' + p.tested + ' cross-node metric pair' + (p.tested === 1 ? '' : 's') + ' tested' + (left.length ? ' · ' + left.join(' · ') : '') + '.</p>';
  }

  function state(includeSynthetic) {
    return {
      nodes: nodes(includeSynthetic),
      dates: datesSorted(includeSynthetic),
      nRows: _allRows(includeSynthetic).length,
      metricKeys: metricKeys(includeSynthetic),
      engineVersions: _engineVersions(includeSynthetic),
      replaced: _replaced.length,
      replacedSources: _replaced
        .map(function (c) {
          return c.lostSrc;
        })
        .filter(function (v, i, a) {
          return v && a.indexOf(v) === i;
        })
    };
  }
  function _engineVersions(includeSynthetic) {
    var s = {};
    _allRows(includeSynthetic).forEach(function (r) {
      if (r.engineVersion) s[r.engineVersion] = 1;
    });
    return Object.keys(s);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  RENDER
  // ════════════════════════════════════════════════════════════════════════
  function _esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  /* IL-2 I1 — the delta is rounded ONCE, and the arrow and the sign read that rounded value. A raw
     delta of +0.003 used to draw "↑ +0" beside a value that printed unchanged. */
  function _deltaParts(first, last) {
    var d = +(last - first).toFixed(2);
    return { delta: d, dir: d === 0 ? '→' : d > 0 ? '↑' : '↓', sign: d > 0 ? '+' : '' };
  }

  /* IL-3 F1 (Tern batch 254) — the staleness of one metric, read on the VIEW'S AXIS.

     IL-2 F2 counted only the dates the node itself stored after its newest reading. A node that
     STOPPED WRITING stores no such date, so the count answered 0 and the chip stayed away: the
     metric read as current while the axis ran N nights past its last row. The two states need
     different words, because they are different facts about the node:
       nodeReturned true  — the node wrote again and that row holds no value for this metric;
       nodeReturned false — the node wrote nothing at all after that date.
     `basis` says which population the count ran over, so a caller that hands no axis still reads an
     honest number rather than an axis-shaped one. An unplaceable last reading answers null: there is
     no instant to count from, and 0 would claim the reading is current. */
  function _staleSince(nodeRows, lastPoint, axisDates) {
    var k = _sortKey(lastPoint);
    if (k == null) return null;
    var seenNode = {},
      nodeAfter = 0;
    (nodeRows || []).forEach(function (r) {
      if (_placed(r) && _sortKey(r) > k && !seenNode[r.date]) {
        seenNode[r.date] = 1;
        nodeAfter++;
      }
    });
    if (!axisDates || !axisDates.length) return { nights: nodeAfter, nodeReturned: nodeAfter > 0, basis: 'node-rows' };
    var seenAxis = {},
      axisAfter = 0;
    for (var i = 0; i < axisDates.length; i++) {
      var d = axisDates[i];
      if (seenAxis[d]) continue;
      var ka = _sortKey({ date: d });
      if (ka != null && ka > k) {
        seenAxis[d] = 1;
        axisAfter++;
      }
    }
    return { nights: axisAfter, nodeReturned: nodeAfter > 0, basis: 'axis' };
  }
  /* IL-2 F2 — the count of distinct placed dates AFTER the newest reading of this metric, among the
     rows its node stored. Kept as the node-rows projection of `_staleSince`, which every caller in
     this file now reads instead. */
  function _nightsSince(nodeRows, lastPoint) {
    var res = _staleSince(nodeRows, lastPoint);
    /* An unplaceable last reading has no instant to count from, so the answer is absent, not 0. */
    return res ? res.nights : null;
  }

  function _spark(vals, color, w, h, marks, breaks) {
    w = w || 130;
    h = h || 34;
    var n = vals.length;
    if (n < 2) return '';
    var mn = Math.min.apply(null, vals),
      mx = Math.max.apply(null, vals);
    if (mx === mn) mx = mn + 1;
    var P = 3,
      sx = function (i) {
        return P + (i / (n - 1)) * (w - 2 * P);
      },
      sy = function (v) {
        return h - P - ((v - mn) / (mx - mn)) * (h - 2 * P);
      };
    var d = vals
      .map(function (v, i) {
        /* IC-1 F1 — a gap of more than one night lifts the pen: `breaks[i]` is true when point i
           follows point i-1 by more than a night, so no line joins two readings a month apart. */
        return (i && !(breaks && breaks[i]) ? 'L' : 'M') + sx(i).toFixed(1) + ' ' + sy(v).toFixed(1);
      })
      .join(' ');
    var mean = _mean(vals);
    /* IL-2 F3 — a floor-weighted or low-quality night draws as a hollow point on the line. */
    var hollow = (marks || [])
      .map(function (m, i) {
        return m ? '<circle cx="' + sx(i).toFixed(1) + '" cy="' + sy(vals[i]).toFixed(1) + '" r="2" fill="none" stroke="' + color + '" stroke-width="1"/>' : '';
      })
      .join('');
    return (
      '<svg viewBox="0 0 ' +
      w +
      ' ' +
      h +
      '" preserveAspectRatio="none" style="width:100%;height:' +
      h +
      'px">' +
      '<line x1="' +
      P +
      '" y1="' +
      sy(mean).toFixed(1) +
      '" x2="' +
      (w - P) +
      '" y2="' +
      sy(mean).toFixed(1) +
      '" stroke="' +
      color +
      '" stroke-dasharray="3 3" opacity=".35"/>' +
      '<path d="' +
      d +
      '" fill="none" stroke="' +
      color +
      '" stroke-width="1.6" stroke-linejoin="round"/>' +
      hollow +
      '<circle cx="' +
      sx(n - 1).toFixed(1) +
      '" cy="' +
      sy(vals[n - 1]).toFixed(1) +
      '" r="2.4" fill="' +
      color +
      '"/></svg>'
    );
  }

  function _synthPrefKey() {
    return 'ganglior_long_includeSynth';
  }
  function _readSynthPref() {
    try {
      return localStorage.getItem(_synthPrefKey()) !== '0';
    } catch {
      return true;
    }
  } // default: show
  function _writeSynthPref(inc) {
    try {
      localStorage.setItem(_synthPrefKey(), inc ? '1' : '0');
    } catch {}
  }

  function render() {
    var host = document.getElementById('longBody');
    if (!host) return;
    var full = state(); // FULL store — drives the store-bar counts
    if (!full.nRows) {
      host.innerHTML =
        '<div class="long-empty">No longitudinal data yet. Load any node export that carries a <span class="mono">crossNight</span> block — a PpgDex / ECGDex / OxyDex / PulseDex multi-session export (≥2 recordings), or a bare <span class="mono">ganglior.crossnight</span> envelope. Summaries persist in this browser and accumulate across sessions.</div>';
      var sb0 = document.getElementById('longStoreBar');
      if (sb0) sb0.innerHTML = '';
      return;
    }
    var inc = _readSynthPref(); // synthetic visibility toggle (persisted)
    var nSyn = countSynthetic();
    var st = state(inc); // VIEW — respects the toggle (coverage/couplings/trends)

    // store status bar
    var sb = document.getElementById('longStoreBar');
    if (sb) {
      var engNote =
        full.engineVersions.length > 1
          ? ' · <span class="long-warn">⚠ mixed engineVersion ' + full.engineVersions.map(escapeHTML).join(', ') + ' — trends from different engines are not directly comparable</span>'
          : full.engineVersions[0]
            ? ' · engine ' + escapeHTML(full.engineVersions[0])
            : '';
      var repNote = full.replaced
        ? ' · <span class="long-warn">⚠ ' +
          full.replaced +
          ' reading(s) left out this session: one stays for each node and date' +
          (full.replacedSources.length ? ' (lost: ' + full.replacedSources.map(escapeHTML).join(', ') + ')' : '') +
          '</span>'
        : '';
      var synNote = nSyn ? ' · <b>' + nSyn + '</b> synthetic' + (inc ? '' : ' <span class="long-warn">hidden</span>') : '';
      var synCtl = nSyn
        ? '<button class="btn long-synth-toggle" id="longSynthToggle" title="Show/hide generated (synthetic) day-summaries in the views below. Real and synthetic rows for the same node|date collide by design: the real row stays.">' +
          (inc ? 'Hide synthetic' : 'Show synthetic') +
          '</button>' +
          '<button class="btn btn-destructive" id="longSynthClear" title="Delete only generated (synthetic) day-summaries; keeps real data.">Clear synthetic</button>'
        : '';
      sb.innerHTML =
        '<span class="long-store-ico">💾</span> <b>' +
        full.nRows +
        '</b> day-summaries persisted across <b>' +
        full.nodes.length +
        '</b> node' +
        (full.nodes.length === 1 ? '' : 's') +
        ' · <b>' +
        full.dates.length +
        '</b> distinct dates · survives reload' +
        synNote +
        repNote +
        engNote +
        '<span class="long-actions">' +
        synCtl +
        '<button class="btn btn-destructive" id="longClearBtn">Clear store</button></span>';
    }

    var html = '';

    // ── 1 · cross-node coverage strip (which nodes have data on which dates) ──
    html +=
      '<div class="section-block"><h3>Cross-node coverage</h3>' +
      '<p class="long-sub">Each node\'s recordings placed on one shared date axis. Where columns line up, the same day is seen by multiple signals</p>' +
      _coverageGrid(st, inc) +
      '</div>';

    // ── 2 · cross-node correlations (the payoff) ──
    var cors = crossCorrelations(4, inc);
    html += '<div class="section-block"><h3>Cross-signal couplings <span class="long-count">' + cors.length + '</span></h3>';
    html += _pairsLine(cors.pairs); // the pairs in the test stand above the grid: the largest of many r values is large by chance
    if (!cors.length) {
      html += '<div class="long-empty">Too few shared nights to compare two signals. Load ' + COUPLING_WORD_DAYS + ' or more nights that two nodes both recorded.</div>';
    } else {
      html +=
        '<p class="long-sub">Pearson <i>r</i> between metrics from <b>different nodes</b>, joined on shared dates. Exploratory, with the largest <i>r</i> first. A strength word needs ' +
        COUPLING_WORD_DAYS +
        " or more shared nights, and an <i>r</i> that chance does not reach in this number of pairs. Direction noted against each metric's healthy direction.</p>";
      /* IC-1 F3 — the count beside the heading is every coupling found, and the grid draws the 8
         strongest. Say so when the cap applies. */
      if (cors.length > 8) html += '<p class="long-sub">Showing the 8 strongest of ' + cors.length + ' couplings.</p>';
      html += '<div class="cor-grid">' + cors.slice(0, 8).map(_corCard).join('') + '</div>';
    }
    html += '</div>';

    // ── 3 · per-node metric trends (sparklines) ──
    html += '<div class="section-block"><h3>Per-node trends</h3><div class="long-trend-grid">';
    var sup = { one: 0, unplaced: 0, nonNumeric: 0, noValue: 0 };
    var withValue = {};
    st.nodes.forEach(function (node) {
      var mids = {};
      _allRows(inc).forEach(function (r) {
        if (r.node === node)
          Object.keys(r.values || {}).forEach(function (m) {
            if (r.values[m] != null) {
              mids[m] = 1;
              withValue[node + '|' + m] = 1;
            }
          });
      });
      Object.keys(mids).forEach(function (mid) {
        var ser = seriesFor(node, mid, inc);
        /* ∅ A TREND THIS VIEW CANNOT DRAW IS COUNTED, NEVER DROPPED IN SILENCE. Each `return`
           below had one shape before: the metric left the grid, and the reader counted the cells
           against the metric list to learn that. Three reasons reach here. `seriesFor` keeps
           finite numbers alone, so every cell of a string-valued metric is absent. A row the axis
           cannot place holds no position, so it joins no delta. One placed night states a value
           and no direction. `_trendSupLine` prints each count under the grid. */
        var placed = ser.filter(_placed);
        if (!ser.length) {
          sup.nonNumeric++;
          return;
        }
        if (!placed.length) {
          sup.unplaced++;
          return;
        }
        if (placed.length < 2) {
          sup.one++;
          return;
        }
        /* The delta reads PLACED rows alone, and the count of the rest rides the foot. */
        var offAxis = ser.length - placed.length;
        var def = defOf(node, mid),
          col = nodeColor(node);
        var vals = placed.map(function (p) {
          return p.v;
        });
        var first = vals[0],
          last = vals[vals.length - 1];
        var dp = _deltaParts(first, last);
        var marks = placed.map(function (p) {
          return !!(p.weightAbsent || p.lowQuality);
        });
        var nMarked = marks.filter(Boolean).length;
        /* Over ALL rows of the node: the reading that stays can have no value for this metric, and then
           its date is not on this card at all. */
        var nDropped = 0,
          nDropUnknown = 0;
        _allRows(inc).forEach(function (r) {
          if (r.node !== node) return;
          var d = _droppedOf(r);
          if (d === null) nDropUnknown++;
          else nDropped += d;
        });
        var breaks = placed.map(function (p, i) {
          return i > 0 && _sortKey(p) - _sortKey(placed[i - 1]) > 1.5 * 86400000;
        });
        var nBreaks = breaks.filter(Boolean).length;
        var lastP = placed[placed.length - 1];
        var stale = _staleSince(
          _allRows(inc).filter(function (r) {
            return r.node === node;
          }),
          lastP,
          st.dates
        );
        var synChip = placed.some(function (p) {
          return p.synthetic;
        })
          ? '<span class="ltc-synth" title="includes synthetic (generated) days">synthetic</span>'
          : '';
        html +=
          '<div class="long-trend-cell"><div class="ltc-head"><span class="ltc-node" style="color:' +
          col +
          '">' +
          _esc(node) +
          synChip +
          '</span><span class="ltc-metric">' +
          _esc(def.label) +
          evBadge(def) +
          '</span></div>' +
          _spark(vals, col, null, null, marks, breaks) +
          '<div class="ltc-foot"><span class="mono">' +
          +last.toFixed(2) +
          _unitText(def) +
          ' · ' +
          _esc(String(lastP.date)) +
          '</span><span class="mono ltc-dir">' +
          dp.dir +
          ' ' +
          dp.sign +
          dp.delta +
          ' over ' +
          _spanLabel(placed) +
          '</span>' +
          /* IL-3 F1 — the chip now counts the axis, and it names which absence it found. */
          (stale && stale.nights
            ? '<span class="ltc-stale" title="' +
              _esc(
                stale.nodeReturned
                  ? 'The node stored a newer date that holds no value for this metric. The count is the placed dates on the view axis after the last reading.'
                  : 'The node stored nothing after this date, and the view axis runs on. The count is the placed dates on the axis after the last reading.'
              ) +
              '">' +
              (stale.nodeReturned ? 'no reading in ' : 'node absent for ') +
              stale.nights +
              (stale.nights === 1 ? ' night' : ' nights') +
              '</span>'
            : '') +
          (nMarked
            ? '<span class="ltc-flag" title="' +
              _esc(nMarked + ' night(s) are floor-weighted (no measured weight) or low-quality; the line draws them as hollow points') +
              '">' +
              nMarked +
              ' floor-weighted/low-quality</span>'
            : '') +
          (nBreaks
            ? '<span class="ltc-offaxis" title="' + _esc('The line breaks where two readings are more than one night apart') + '">' + nBreaks + (nBreaks === 1 ? ' gap' : ' gaps') + '</span>'
            : '') +
          (offAxis
            ? '<span class="ltc-offaxis" title="' + _esc(offAxis + ' recording(s) carry a date the axis cannot place, so the delta leaves them out') + '">' + offAxis + ' off-axis</span>'
            : '') +
          _unitChip(unitsLeftOut(node, mid, inc), def) +
          (nDropped
            ? '<span class="ltc-offaxis" title="' +
              _esc(
                'The view holds one reading for each date, the one with the latest start. The count is over all dates of this node. A date is not on this card when the reading that stays has no value for this metric. A file that comes again with a start moved by a minute or more counts as another reading: clear the store and import again.'
              ) +
              '">' +
              _esc(_otherText(nDropped, lastP.unit)) +
              ' on the same dates left out</span>'
            : '') +
          (nDropUnknown
            ? '<span class="ltc-offaxis" title="' +
              _esc('These dates were stored before the view counted the readings it leaves out, so nobody knows whether a date held other readings. Clear the store and import again to count them.') +
              '">' +
              nDropUnknown +
              (nDropUnknown === 1 ? ' date' : ' dates') +
              ': readings left out not known</span>'
            : '') +
          _againChip(placed) +
          _engineChip(placed) +
          '</div></div>';
      });
    });
    /* IL-2 I2 — a metric a node DECLARED that holds no value on any stored date has no cell, so it is counted. */
    Object.keys(_defs).forEach(function (k) {
      if (!withValue[k] && st.nodes.indexOf(k.split('|')[0]) >= 0) sup.noValue++;
    });
    html += '</div>' + _trendSupLine(sup) + '</div>';

    host.innerHTML = html;
    var cb = document.getElementById('longClearBtn');
    if (cb)
      cb.addEventListener('click', function () {
        clear().then(function () {
          render();
        });
      });
    var tg = document.getElementById('longSynthToggle');
    if (tg)
      tg.addEventListener('click', function () {
        _writeSynthPref(!_readSynthPref());
        render();
      });
    var sc = document.getElementById('longSynthClear');
    if (sc)
      sc.addEventListener('click', function () {
        clearSynthetic().then(function () {
          render();
        });
      });
  }

  /* §∅ A CAPPED AXIS SAYS SO. `st.dates` is every stored date, and the store bar above counts them
     all; the strip can only draw so many columns. The cut used to be silent, so 90 stored dates drew
     60 columns with no marker and no reader could reconcile the two numbers. The cap stays, and it
     states itself. Pure, so tests/dex-tests.js pins its boundary: 60 is not a cut, 61 is. */
  function _covCap(dates) {
    var all = dates || [];
    var total = all.length;
    if (total <= 60) return { dates: all, total: total, note: '' };
    return { dates: all.slice(total - 60), total: total, note: 'showing the last 60 of ' + total + ' dates — older dates are outside the strip' };
  }

  /* ∅ The trend grid draws a cell per metric it CAN draw. This line names the rest, one clause
     per reason, so a reader never counts cells to find an absence. Pure, so tests/dex-tests.js pins
     each phrase. */
  function _trendSupLine(sup) {
    var parts = [];
    function phrase(n, tail) {
      return n + (n === 1 ? ' metric ' : ' metrics ') + tail;
    }
    if (sup.one) parts.push(phrase(sup.one, 'with one night, no trend'));
    if (sup.unplaced) parts.push(phrase(sup.unplaced, 'with no date the axis can place'));
    if (sup.nonNumeric) parts.push(phrase(sup.nonNumeric, 'with no numeric value'));
    if (sup.noValue) parts.push(phrase(sup.noValue, 'declared, with no value on any stored date'));
    if (!parts.length) return '';
    return '<p class="long-sub long-trend-sup">' + _esc(parts.join(' · ')) + '</p>';
  }

  function _coverageGrid(st, includeSynthetic) {
    var cap = _covCap(st.dates),
      dates = cap.dates,
      nodesL = st.nodes;
    var rows = _allRows(includeSynthetic);
    var has = {};
    var onAxis = {};
    rows.forEach(function (r) {
      has[r.node + '|' + r.date] = r;
      if (_placed(r)) onAxis[r.date] = 1;
    });
    var head =
      '<th class="cg-node-h"></th>' +
      dates
        .map(function (d) {
          /* ∅ A COLUMN THE AXIS CANNOT PLACE SAYS SO. `datesSorted` sorts such a date last and
             the trend delta skips its rows, so the reader who sees the column needs the reason
             beside it. The `?` carries the mark; the title names it. */
          var off = !onAxis[d];
          return (
            '<th class="cg-date-h' +
            (off ? ' cg-date-offaxis' : '') +
            '" title="' +
            _esc(off ? d + ' · not placeable on the time axis — left out of every trend' : d) +
            '"><span>' +
            _esc(d.slice(5)) +
            (off ? ' ?' : '') +
            '</span></th>'
          );
        })
        .join('');
    var body = nodesL
      .map(function (node) {
        var col = nodeColor(node);
        var cells = dates
          .map(function (d) {
            var r = has[node + '|' + d];
            if (!r) return '<td class="cg-cell"></td>';
            var lq = r.lowQuality ? ' cg-lq' : '';
            var sy = r.synthetic ? ' cg-synth' : '';
            var wu = _coverageUnknown(r) ? ' cg-wunk' : ''; // coverage nobody measured — stated, never shown as full
            return (
              '<td class="cg-cell cg-on' +
              lq +
              sy +
              wu +
              '" style="--c:' +
              col +
              '" title="' +
              _esc(
                node +
                  ' · ' +
                  d +
                  (r.lowQuality ? ' · low quality' : '') +
                  (_coverageUnknown(r) ? ' · coverage unknown' : '') +
                  (_droppedOf(r) === null ? ' · readings left out: not known' : _droppedOf(r) ? ' · ' + _otherText(_droppedOf(r), r.unit) + ' left out' : '') +
                  (r.earlier ? ' · counted again' : '') +
                  (r.synthetic ? ' · synthetic' : '')
              ) +
              '"></td>'
            );
          })
          .join('');
        return '<tr><td class="cg-node" style="color:' + col + '">' + _esc(node) + '</td>' + cells + '</tr>';
      })
      .join('');
    var capNote = cap.note ? '<p class="long-sub cg-note">' + _esc(cap.note) + '</p>' : '';
    return capNote + '<div class="cg-scroll"><table class="cov-grid"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  /* IC-1 F2 + F5 — what the pairing did, printed beside `n`. A reader sees the widest start gap
     and its day count, the days dropped as two different nights, and the days that hold a
     generated row. A fact that is zero or unknown prints nothing, and an unknown start gap is
     named when no shared day has both starts. */
  function _corPairFacts(c) {
    var out = '';
    if (c.startSkewMaxMin != null) {
      out +=
        '<span class="cor-n cor-q" title="The widest gap between the two recordings\' start times, over the ' +
        c.startSkewKnown +
        ' shared day(s) where both starts are known. The pairing joins on the start DATE.">starts up to ' +
        c.startSkewMaxMin +
        ' min apart (' +
        c.startSkewKnown +
        ' of ' +
        c.n +
        ' days)</span>';
    } else if (c.n) {
      out += '<span class="cor-n cor-q" title="No shared day carries both start times, so the start gap is not known.">start gap unknown</span>';
    }
    if (c.skewRefused) out += '<span class="cor-n cor-q">' + c.skewRefused + ' day(s) left out: starts over 12 h apart</span>';
    if (c.syntheticDays) out += '<span class="cor-n cor-q" title="A shared day holds a generated row, so part of this r comes from demo data.">' + c.syntheticDays + ' synthetic day(s)</span>';
    if (c.droppedDays)
      out +=
        '<span class="cor-n cor-q" title="On these days a side has two readings or more. The pair uses the one with the latest start.">' +
        c.droppedDays +
        ' day(s) with other readings left out</span>';
    return out;
  }

  /* WHY A COUPLING GETS NO STRENGTH WORD, or null when it gets one (Tern #29177, #19114). With four
     random days 40 % of the pairs reach |r| 0.6, and the card then said "Strong". The card shows the
     strongest of all pairs, so the test is on the largest of them:
       · fewer than COUPLING_WORD_DAYS shared days: no word. The number is a choice of this file.
       · "Strong" and "Moderate" also need an r that chance does not reach in any of the `nCompared`
         pairs: the two-sided Fisher z of r, times that count, is under 0.05. */
  var COUPLING_WORD_DAYS = 14; // Tern #29243 part e
  function _tail2(z) {
    // two-sided normal tail, Abramowitz and Stegun 26.2.17 (error under 1e-7)
    var t = 1 / (1 + 0.2316419 * z);
    return 2 * 0.3989422804014327 * Math.exp((-z * z) / 2) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  }
  function _noStrengthWord(c) {
    if (c.n == null) return 'the number of shared days is not known';
    if (c.n < COUPLING_WORD_DAYS) return c.n + ' shared nights are too few to compare (' + COUPLING_WORD_DAYS + ' or more)';
    var a = Math.abs(c.r);
    if (a < 0.4) return null;
    var tested = c.nCompared || 1;
    // r is rounded to two places, so 1.00 stands for 0.995 or more
    if (_tail2(Math.atanh(Math.min(a, 0.995)) * Math.sqrt(c.n - 3)) * tested < 0.05) return null;
    return 'chance alone can give an r of this size in ' + (tested === 1 ? 'one pair' : 'the largest of ' + tested + ' pairs') + ' over ' + c.n + ' days';
  }
  function _corCard(c) {
    var noWord = _noStrengthWord(c);
    var strong = Math.abs(c.r) >= 0.6,
      mod = Math.abs(c.r) >= 0.4;
    var accent = !mod || noWord ? '#8C9DB3' : c.r < 0 ? '#FF6B7A' : '#3DE0D0';
    var arrow = c.r > 0 ? 'co-vary together' : 'move oppositely';
    // physiological reading against good-direction
    var reading;
    if ((c.r >= 0.4 || c.r <= -0.4) && (c.aGood == null || c.bGood == null)) {
      reading = 'good direction not declared by the node — improving or worsening cannot be read';
    } else if (c.r >= 0.4) {
      reading = c.aGood === c.bGood ? 'rise and fall together — consistent direction' : 'one improving tracks the other worsening';
    } else if (c.r <= -0.4) {
      reading = c.aGood === c.bGood ? 'one rises as the other falls — divergent' : 'as one improves the other does too (inverse metrics)';
    } else reading = 'weak association';
    return (
      '<div class="cor-card" style="--c:' +
      accent +
      '">' +
      '<div class="cor-pair"><span class="cor-node" style="color:' +
      nodeColor(c.aNode) +
      '">' +
      _esc(c.aNode) +
      '</span> <b>' +
      _esc(c.aLabel) +
      evBadge({ evidence: c.aEvidence, cite: c.aCite }) +
      '</b>' +
      '<span class="cor-link">' +
      (c.r < 0 ? '⟷' : '⟺') +
      '</span>' +
      '<span class="cor-node" style="color:' +
      nodeColor(c.bNode) +
      '">' +
      _esc(c.bNode) +
      '</span> <b>' +
      _esc(c.bLabel) +
      evBadge({ evidence: c.bEvidence, cite: c.bCite }) +
      '</b></div>' +
      '<div class="cor-r"><span class="cor-rval">r = ' +
      (c.r > 0 ? '+' : '') +
      c.r +
      '</span><span class="cor-n" title="' +
      _esc(c.spanDays == null ? 'A shared day carries no placeable date, so the span these days cover is not stated.' : 'The shared days span ' + c.spanDays + ' day(s) end to end.') +
      '">' +
      c.n +
      ' shared days' +
      /* IL-3 F2 — the span beside the count, as the trend cell prints it. */
      (c.spanDays == null ? ' · span not stated' : ' over ' + c.spanDays + 'd') +
      '</span>' +
      (c.nMeasured != null
        ? '<span class="cor-n cor-q" title="Of the shared days: nights with neither side floor-weighted or low-quality, nights where a side has no measured weight (it took the floor), and nights where a side is low-quality.">' +
          c.nMeasured +
          ' measured · ' +
          c.nFloorWeighted +
          ' floor-weighted · ' +
          c.nLowQuality +
          ' low-quality</span>'
        : '') +
      _corPairFacts(c) +
      '</div>' +
      '<div class="cor-note">' +
      (noWord ? 'No strength word: ' + _esc(noWord) : (strong ? 'Strong' : mod ? 'Moderate' : 'Weak') + ' — metrics ' + arrow + '. ' + reading) +
      '.</div>' +
      '<span class="ev-corner">' +
      (global.MetricRegistry
        ? global.MetricRegistry.badge('experimental', 'Exploratory cross-night Pearson r — ranked by strength. The word takes the number of pairs into account, and r does not.')
        : '') +
      '</span></div>'
    );
  }

  global.IntegratorLong = {
    _noStrengthWord: _noStrengthWord,
    _corCard: _corCard, // ∅ pure, exposed so the undeclared-direction reading is gateable
    _defOf: defOf,
    _unitOf: _unitOf, // ∅ pure, exposed so an undeclared unit is told from a dimensionless one
    _unitText: _unitText,
    _covCap: _covCap, // §∅ — pure, exposed so the silent date cap is gateable
    _spanLabel: _spanLabel, // §8.4 — pure, exposed so the span/count distinction is gateable
    _sortKey: _sortKey, // §2.7 — pure, exposed so the out-of-range refusal is gateable
    _byKey: _byKey, // ∅ pure, exposed so the nulls-last order is gateable
    _deltaParts: _deltaParts, // IL-2 I1 — pure, exposed so the one-rounding arrow is gateable
    _engineCounts: _engineCounts, // MSX-14 — pure, exposed so the per-cell engine count is gateable
    _engineChip: _engineChip,
    _pairsLine: _pairsLine,
    _nightsSince: _nightsSince, // IL-2 F2 — pure, exposed so the stale-reading count is gateable
    _staleSince: _staleSince, // IL-3 F1 — pure, exposed so the axis-counted staleness is gateable
    _dateSpanDays: _dateSpanDays, // IL-3 F2 — pure, exposed so the unstated span is gateable
    _spark: _spark, // IL-2 F3 — pure, exposed so the hollow-point mark is gateable
    _trendSupLine: _trendSupLine, // ∅ pure, exposed so each stated absence is gateable
    _unitChip: _unitChip, // E3 — pure, exposed so the left-out unit is gateable
    unitsLeftOut: unitsLeftOut,
    _loadRows: _loadRows, // AL-1 — the load step of open(), exposed so an older stored row is gateable
    open: open,
    ingest: ingest,
    render: render,
    clear: clear,
    clearSynthetic: clearSynthetic,
    hasData: hasData,
    hasSynthetic: hasSynthetic,
    countSynthetic: countSynthetic,
    filterSynthetic: filterSynthetic,
    state: state,
    crossCorrelations: crossCorrelations,
    sayStored: sayStored,
    seriesFor: seriesFor
  };
})(window);
