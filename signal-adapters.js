/*
 * signal-adapters.js — Tepna vendor-adapter registry (CORE, the fourth layer)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * One signal, one math, many vendors. An adapter normalizes ONE vendor format
 * → one SignalFrame; DSP only ever sees a SignalFrame of its declared type
 * (brief §2.4). A registered adapter is { id, signalType, vendor, device?,
 * detect, parse }:
 *   · detect(file, headText) → CONFIDENCE 0..1 (cheap, side-effect-free,
 *     filename + header signature). NOT a boolean — the unifier routes a file
 *     to the highest-confidence adapter and surfaces ties for the user instead
 *     of guessing silently.
 *   · parse(text, ctx) → SignalFrame — REFERENCES an existing pure node parser
 *     (never copies it) and wraps the result via SignalFrame.toSignalFrame.
 *
 * The registry is DOM-free + loadable in node:vm. Adapters self-register at
 * load by calling registerAdapter. NB the bare-global parsers (parseRRInput
 * etc.) collide if two such DSPs co-load on one page; the unifier loads each in
 * ISOLATION and passes the isolated parser into parse() via ctx.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  /** @type {AdapterSpec[]} */
  var _ADAPTERS = []; // registration order
  /** @type {Object<string, AdapterSpec>} */
  var _BY_ID = {};

  /**
   * Register (or idempotently replace) a vendor adapter.
   * @param {AdapterSpec} spec
   * @returns {AdapterSpec}
   */
  function registerAdapter(spec) {
    if (!spec || !spec.id) throw new Error('registerAdapter: id required');
    if (!spec.signalType) throw new Error('registerAdapter: signalType required (' + spec.id + ')');
    if (typeof spec.detect !== 'function') throw new Error('registerAdapter: detect() required (' + spec.id + ')');
    if (typeof spec.parse !== 'function') throw new Error('registerAdapter: parse() required (' + spec.id + ')');
    if (_BY_ID[spec.id]) {
      // idempotent re-register (re-load of an adapter file) replaces in place
      var i = _ADAPTERS.indexOf(_BY_ID[spec.id]);
      if (i >= 0) _ADAPTERS.splice(i, 1, spec);
    } else {
      _ADAPTERS.push(spec);
    }
    _BY_ID[spec.id] = spec;
    return spec;
  }

  function list() {
    return _ADAPTERS.slice();
  }
  function byId(id) {
    return _BY_ID[id] || null;
  }
  function bySignal(type) {
    return _ADAPTERS.filter(function (a) {
      return a.signalType === type;
    });
  }

  // Run every registered detect() over (file, headText); return matches sorted
  // by confidence desc. file may be a real File or any { name } stub; headText is
  // a short prefix of the file's text (header signature). Never throws on a bad
  // detector — a thrown detect is treated as confidence 0.
  /**
   * Run every registered detect() over (file, headText); matches sorted by
   * confidence desc. Never throws on a bad detector (treated as confidence 0).
   * @param {{ name?: string }} file
   * @param {string} [headText]
   * @returns {DetectMatch[]}
   */
  function detectAdapters(file, headText) {
    var out = [];
    for (var i = 0; i < _ADAPTERS.length; i++) {
      var a = _ADAPTERS[i],
        c = 0;
      try {
        c = +a.detect(file || {}, headText || '') || 0;
      } catch {
        c = 0;
      }
      if (c > 0) out.push({ id: a.id, adapter: a, signalType: a.signalType, vendor: typeof a.vendorOf === 'function' ? a.vendorOf(file || {}) : a.vendor, confidence: Math.max(0, Math.min(1, c)) });
    }
    out.sort(function (x, y) {
      return y.confidence - x.confidence;
    });
    return out;
  }

  /* A TEPNA EXPORT IS NOT A VENDOR FILE. Each adapter reads rows of text, and a few of them claim a
     file by its name alone: `/glucodex/i` at 0.90, `/oxydex|o2ring/i` at 0.95. An export of our own
     node carries that name, so the host printed "Abbott / Dexcom" above it. The head of the file
     declares more than its name does: no adapter reads JSON, and four fixed lines open the summary
     tables that our nodes write: `Metric,Value,Unit,Normal Range`, `Date,Recorded h,Mask-on h`,
     `Date,CV%,Stress,Energy,SDNN,rMSSD,ln(rMSSD)` and `OxyDex Night Summary`. Such a file has no vendor, and the route says why. */
  function notVendorFile(headText, name) {
    var h = String(headText || '').replace(/^[\s\uFEFF]+/, '');
    if (/^[{[]\s*(?:["{[\]}]|$)/.test(h)) return 'json-text';
    /* A JSON list can also open with a number or a literal. A list of RR values in a CSV file opens in the
       same way, and an adapter reads it, so this form counts only when the file name ends in `.json`. The
       value must be whole: a comma, a last bracket or the end of the text comes after it. */
    if (/\.json$/i.test(String(name || '')) && /^\[\s*(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)\s*(?:,|\]?\s*$)/.test(h)) return 'json-text';
    /* The head wins over the name here, whatever the name is: no adapter reads one of these lines. The
       second spelling of each is what a spreadsheet writes when it saves the table again. `Normal Range`
       is part of the rule, because `Metric,Value,Unit` alone is a common start of a table. */
    if (/^"?Metric"?[,;]"?Value"?[,;]"?Unit"?[,;]"?Normal Range"?[,;]/.test(h)) return 'tepna-summary-table';
    if (/^"?Date"?[,;]"?Recorded h"?[,;]"?Mask-on h"?[,;]/.test(h)) return 'tepna-summary-table';
    /* The table of HRVDex holds the names of an HRV summary, and a Welltory file has most of them too.
       The ORDER is ours: a Welltory file opens with `Date,Time` and has no `CV%`. So the rule reads the
       first seven cells, and it says nothing about a file that holds the same names in a different order.
       The Welltory adapter could read this table, and it gave each row the time 00:00: the table holds a
       date and no time. */
    if (/^"?Date"?[,;]"?CV%"?[,;]"?Stress"?[,;]"?Energy"?[,;]"?SDNN"?[,;]"?rMSSD"?[,;]"?ln\(rMSSD\)"?[,;]/.test(h)) return 'tepna-summary-table';
    if (/^"?OxyDex Night Summary"?[,;]*[ \t]*(?:[\r\n]|$)/.test(h)) return 'tepna-summary-table';
    return null;
  }

  // The single best route for a file, with the runner-up so callers can flag
  // ambiguity (close confidences) instead of silently picking.
  /**
   * The single best route for a file, with the runner-up so callers can flag
   * ambiguity instead of silently picking.
   * @param {{ name?: string }} file
   * @param {string} [headText]
   * @returns {RouteResult}
   */
  function route(file, headText) {
    var not = notVendorFile(headText, file && file.name);
    if (not) return { best: null, candidates: [], ambiguous: false, unknown: true, reason: not };
    var d = detectAdapters(file, headText);
    if (!d.length) return { best: null, candidates: [], ambiguous: false, unknown: true };
    var best = d[0],
      runnerUp = d[1] || null;
    /* THE TEST IS ON THE DECLARED DIFFERENCE, NOT ON ITS BINARY RESIDUE. Each detector declares a
       confidence with two decimals, and 0.95 - 0.8 is 0.1499999999999999 in a double, so a pair
       exactly 0.15 apart read as closer than 0.15 while 0.9 - 0.75 did not. The difference is
       rounded to six decimals before the test; a pair that is truly closer than 0.15 stays
       ambiguous. */
    var ambiguous = !!(runnerUp && Math.round((best.confidence - runnerUp.confidence) * 1e6) / 1e6 < 0.15);
    return { best: best, candidates: d, runnerUp: runnerUp, ambiguous: ambiguous, unknown: false };
  }

  /* RA-3 (Tern #26699) — a file that names or declares another stream is not an RR file, for each RR
     vendor. A device folder holds every stream side by side, so the vendor name alone says nothing on
     which stream a file holds. `polar-rr` had this veto alone (DEEP-AUDIT-2026-07-11 §2). */
  /** @param {string} name @param {string} head @returns {boolean} */
  function isForeignToRR(name, head) {
    return /_(ACC|MAGN?|GYRO?|PPG|ECG)\b/i.test(name) || /\[\s*(mg|g|dps|uv|µv|nt|gauss)\s*\]/i.test(head);
  }

  /* RA-2 (Tern #26699) — the day order that the preference decided. The file is parsed once more with
     the other preference. A file that proves its own order, or whose stamps read the same in both
     orders, gives equal stamps and no warning. */
  /** @param {(text: string, opts: Object) => any} parse @param {string} text @param {any} raw @returns {string|null} */
  function dayOrderWarning(parse, text, raw) {
    if (!raw || !Array.isArray(raw.tsMs) || !/\d{1,2}\/\d{1,2}\/\d{4}/.test(text)) return null;
    var other = parse(text, { preferDMY: true });
    var ts = other && Array.isArray(other.tsMs) ? other.tsMs : [];
    for (var i = 0; i < raw.tsMs.length; i++) {
      if (!Object.is(raw.tsMs[i], ts[i])) return 'no row proves the order of day and month; the file is read with the month first, so the date can be wrong';
    }
    return null;
  }

  /* The parser counts the beats whose stamp it cannot read (#28148). The frame said nothing, so a file
     with no readable clock looked like a file that never had one. `null` is a parser that saw no
     stamp column, and that gives no warning. */
  /** @param {any} raw the result of `parseRRInput` @returns {string|null} */
  function absentStampWarning(raw) {
    var n = raw && raw.nStampAbsent,
      all = raw && Array.isArray(raw.vals) ? raw.vals.length : 0;
    if (typeof n !== 'number' || !(n > 0)) return null;
    var line = typeof raw.stampAbsentLine === 'number' ? ' (the first is on line ' + raw.stampAbsentLine + ')' : '';
    return n + ' of ' + all + ' intervals have no readable time stamp' + line + (n >= all ? '; the start time of the recording is not known' : '');
  }

  function runAdapter(adapter, text, ctx) {
    if (!adapter || typeof adapter.parse !== 'function') return null;
    return adapter.parse(text, ctx || {});
  }

  function reset() {
    _ADAPTERS.length = 0;
    _BY_ID = {};
  } // tests only

  var SignalAdapters = {
    registerAdapter: registerAdapter,
    detectAdapters: detectAdapters,
    route: route,
    runAdapter: runAdapter,
    isForeignToRR: isForeignToRR,
    dayOrderWarning: dayOrderWarning,
    absentStampWarning: absentStampWarning,
    list: list,
    byId: byId,
    bySignal: bySignal,
    reset: reset
  };
  root.SignalAdapters = SignalAdapters;
  if (typeof module !== 'undefined' && module.exports) module.exports = SignalAdapters;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : /** @type {any} */ (this));
