/*
 * withings-blocks.js — Tepna vendor library: the Health Mate `start,duration,value` block grammar
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * ONE grammar, four adapters. A Withings Health Mate account export writes every
 * raw channel as the same three-column CSV — `start,duration,value` — where each
 * ROW is a block: one stamp, then two equal-length JSON arrays holding the
 * per-sample duration in seconds and the per-sample value. A sample's own time is
 * the block stamp plus the durations before it, so a block of 480 one-minute
 * samples is 8 h of signal on one line.
 *
 * The four Withings adapters (`adapters/withings-*.js`) differ ONLY in which file
 * they detect and what a value MEANS; the splitting, the de-duplication, the stamp
 * rule and the per-sample time axis are identical, so they live here once. This
 * module is a plain global (`WithingsBlocks`), DOM-free and loadable in node:vm,
 * and it registers nothing: it is named in `dex-coload.js` under `vendorLibs` and
 * every host realm that carries the adapters carries it.
 *
 * WHY A HAND-WRITTEN SPLITTER. The value arrays are quoted only when they hold a
 * comma, so one file carries both `"[60,60,60]"` and a bare `[120]` (measured on
 * the owner's export, `raw_tracker_sleep-state.csv`, 2026-11-29). A `line.split(',')`
 * shatters the quoted form and a `/,(?=\[)/` split shatters the bare one.
 *
 * §∅ ABSENCE IS NULL. A sample whose value is not a finite number is `null` with a
 * count beside it, never 0 — 0 is a legal code (`wake`) and a legal reading here.
 * A row whose stamp does not parse is DROPPED and counted; it is never anchored to
 * a neighbour's date, because an interpolated stamp is a fabricated one.
 *
 * THE DUPLICATE ROWS ARE THE VENDOR'S, NOT OURS. Every non-empty `raw_bed_*.csv`
 * in the owner's export holds each row exactly twice (measured 2026-11-29 over all
 * 27 `raw_bed_*` files: 10,251 unique rows of 20,502 in `raw_bed_sleep-state.csv`
 * and in `raw_bed_hr.csv`, 1,982 of 3,964 in `raw_bed_Chest Movement Rate.csv`, and
 * `maxmult` 2 in every one of them — never 3). The `raw_tracker_sleep-state.csv` and
 * `raw_spo2_auto_spo2.csv` files hold none. So `parseBlocks` de-duplicates EXACT
 * rows always and reports the count; a drop of 0 means the file carried none, and
 * the two facts stay distinguishable.
 *
 * ONE BLOCK EXPORTED TWICE IS ONE BLOCK. A later export can hold the same block with more
 * samples, and the exact-row rule does not see it. Blocks with one start instant and one UTC
 * offset are compared sample by sample. When the shorter is the start of the longer, the longer
 * stays and `overlapRows` counts the other. When a shared sample differs, no rule says which copy
 * is right, so both stay and `conflictRows` counts the later one. Blocks that overlap from
 * different starts are not compared.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  var HEADER = ['start', 'duration', 'value'];

  /* One CSV record → fields, honouring double quotes and the `""` escape. The grammar
     needs nothing more: the export quotes only the two array columns, and a stamp
     carries no comma. */
  function splitRecord(line) {
    var out = [],
      cur = '',
      q = false,
      i = 0;
    for (; i < line.length; i++) {
      var c = line.charAt(i);
      if (q) {
        if (c !== '"') cur += c;
        else if (line.charAt(i + 1) === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else if (c === '"') q = true;
      else if (c === ',') {
        out.push(cur);
        cur = '';
      } else cur += c;
    }
    out.push(cur);
    return out;
  }

  // A JSON array of numbers, or null when the text is not one (never [] — an absent
  // array and an empty one are different facts, and only the first is a malformed row).
  function numArray(text) {
    var s = String(text == null ? '' : text).trim();
    if (s.charAt(0) !== '[') return null;
    var v;
    try {
      v = JSON.parse(s);
    } catch {
      return null;
    }
    return Array.isArray(v) ? v : null;
  }

  function isHeader(fields) {
    if (!fields || fields.length < 3) return false;
    for (var i = 0; i < 3; i++) if (String(fields[i]).trim().toLowerCase().replace(/^﻿/, '') !== HEADER[i]) return false;
    return true;
  }

  /* Does this text look like the block grammar at all? The adapters' `detect` calls it on
     the head of the file, so it reads the header line only — cheap and side-effect-free. */
  function looksLikeBlocks(headText) {
    var first = String(headText == null ? '' : headText).split(/\r?\n/)[0] || '';
    return isHeader(splitRecord(first));
  }

  // Do two blocks from one start hold the same samples, as far as the shorter one goes?
  function sharedSamplesAgree(a, b) {
    var n = Math.min(a.dur.length, b.dur.length);
    for (var i = 0; i < n; i++) if (a.dur[i] !== b.dur[i] || a.val[i] !== b.val[i]) return false;
    return true;
  }

  /**
   * @typedef {{ok: boolean, reason: (string|null), tsMs: number[], vals: (number|null)[],
   *   durSec: (number|null)[], offsetMin: (number|null)[], t0Ms: (number|null),
   *   rowsRead: number, duplicates: number, overlapRows: number, overlapSamples: number, conflictRows: number, noStamp: number, malformed: number,
   *   samplesAbsent: number, samplesLost: number, rowsUncounted: number, offsetsSeen: (number|null)[]}} BlockParse
   */
  /**
   * Parse a whole `start,duration,value` export file into one flat per-sample series.
   *
   * @param {string} text the file
   * @param {{clock?: any}} [opts] `clock` overrides `root.DexClock` (the test realm hands it in)
   * @returns {BlockParse}
   */
  function parseBlocks(text, opts) {
    opts = opts || {};
    var CK = opts.clock || /** @type {any} */ (root).DexClock;
    var res = /** @type {BlockParse} */ ({
      ok: false,
      reason: null,
      tsMs: [],
      vals: [],
      durSec: [],
      offsetMin: [],
      t0Ms: null,
      rowsRead: 0,
      duplicates: 0,
      overlapRows: 0,
      overlapSamples: 0,
      conflictRows: 0,
      noStamp: 0,
      malformed: 0,
      samplesAbsent: 0,
      samplesLost: 0,
      rowsUncounted: 0,
      offsetsSeen: []
    });
    /* The one parser (CLAUDE.md §🔒.2). No fallback: without it a stamp would have to be
       read by `new Date(str)`, and the contract forbids that outright. */
    if (!(CK && typeof CK.parseTimestamp === 'function')) {
      res.reason = 'DexClock.parseTimestamp is not in this realm, and a Health Mate stamp is read by no other parser';
      return res;
    }
    var lines = String(text == null ? '' : text).split(/\r?\n/);
    if (!looksLikeBlocks(lines[0] || '')) {
      res.reason = 'the first line is not the Health Mate block header (start,duration,value)';
      return res;
    }
    var seen = Object.create(null),
      offs = Object.create(null),
      /** @type {{tMs: number, off: (number|null), dur: any[], val: any[]}[]} */
      blocks = [],
      /** @type {Object<string, number[]>} */
      byStart = Object.create(null),
      i,
      j;
    for (i = 1; i < lines.length; i++) {
      var line = lines[i];
      if (!line || !line.trim()) continue;
      res.rowsRead++;
      var f = splitRecord(line);
      if (f.length < 3) {
        res.malformed++;
        res.rowsUncounted++;
        continue;
      }
      var key = f[0] + '\u0000' + f[1] + '\u0000' + f[2];
      if (seen[key]) {
        res.duplicates++;
        continue;
      }
      seen[key] = 1;
      var dur = numArray(f[1]),
        val = numArray(f[2]);
      if (!dur || !val || dur.length !== val.length || !dur.length) {
        res.malformed++;
        // two arrays of different length pair no value with a duration, so the whole row is lost
        if (dur && val) res.samplesLost += Math.max(dur.length, val.length);
        else res.rowsUncounted++; // a cell that is no list has no sample count, and that is not 0
        continue;
      }
      var st = CK.parseTimestamp(String(f[0]).trim());
      if (!st || typeof st.tMs !== 'number' || !isFinite(st.tMs)) {
        res.noStamp++;
        continue;
      }
      var off = st.offsetMin === undefined ? null : st.offsetMin;
      offs[String(off)] = off;
      addBlock({ tMs: st.tMs, off: off, dur: dur, val: val });
    }
    /* Keep one copy of a block that the file holds at two lengths (see the head of this file). */
    function addBlock(b) {
      var key = b.tMs + '|' + b.off,
        at = byStart[key];
      if (!at) at = byStart[key] = [];
      for (var k = 0; k < at.length; k++) {
        var was = blocks[at[k]];
        if (!sharedSamplesAgree(was, b)) continue;
        res.overlapRows++;
        res.overlapSamples += Math.min(was.dur.length, b.dur.length);
        if (b.dur.length > was.dur.length) blocks[at[k]] = b;
        return;
      }
      if (at.length) res.conflictRows++;
      at.push(blocks.length);
      blocks.push(b);
    }
    for (i = 0; i < blocks.length; i++) {
      dur = blocks[i].dur;
      val = blocks[i].val;
      off = blocks[i].off;
      var t = blocks[i].tMs;
      for (j = 0; j < dur.length; j++) {
        var d = typeof dur[j] === 'number' && isFinite(dur[j]) && dur[j] >= 0 ? dur[j] : null;
        var v = typeof val[j] === 'number' && isFinite(val[j]) ? val[j] : null;
        if (v === null) res.samplesAbsent++;
        res.tsMs.push(t);
        res.vals.push(v);
        res.durSec.push(d);
        res.offsetMin.push(off);
        /* A block whose duration column is absent cannot place the samples after it. Stop the
           block rather than advance by a guessed step — the rest of the file is unaffected. */
        if (d === null) {
          res.malformed++;
          res.samplesLost += dur.length - j - 1;
          break;
        }
        t += d * 1000;
      }
    }
    /* Rows arrive newest-first in the export; the contract sorts on tMs (§🔒.1). Sorting the
       four parallel arrays through an index keeps a sample's value, duration and offset with
       its own stamp. */
    var idx = res.tsMs.map(function (_, k) {
      return k;
    });
    idx.sort(function (a, b) {
      return res.tsMs[a] - res.tsMs[b];
    });
    var pick = function (arr) {
      return idx.map(function (k) {
        return arr[k];
      });
    };
    res.tsMs = pick(res.tsMs);
    res.vals = pick(res.vals);
    res.durSec = pick(res.durSec);
    res.offsetMin = pick(res.offsetMin);
    res.offsetsSeen = Object.keys(offs).map(function (k) {
      return offs[k];
    });
    res.t0Ms = res.tsMs.length ? res.tsMs[0] : null;
    res.ok = res.tsMs.length > 0;
    if (!res.ok)
      res.reason =
        'no block row gave a stamped sample (' + res.rowsRead + ' rows read, ' + res.duplicates + ' exact duplicates, ' + res.noStamp + ' with no readable stamp, ' + res.malformed + ' malformed)';
    return res;
  }

  /* THE VENDOR'S STAGE CODES, VERIFIED AGAINST THE EXPORT'S OWN SUMMARY, NOT ASSUMED.
     `sleep.csv` carries `light (s)`, `deep (s)`, `rem (s)` and `awake (s)` per night. For the
     mat nights whose `from` stamp equals a raw block run's first stamp, the per-code second
     totals of `raw_bed_sleep-state.csv` equal those columns code for code — e.g. the night of
     2022-01-05 02:41 +01:00 gave code 1 = 311 min, code 2 = 88 min, code 3 = 175 min against
     `light 311 / deep 88 / rem 175` (measured 2026-11-29; 1,345 of 2,891 mat runs matched a
     summary row by stamp, and the matched triples agree). So 0 = awake, 1 = light, 2 = deep,
     3 = REM in this grammar. A code the table does not name is `null`, never a guess. */
  var CODE_STAGE = { 0: 'wake', 1: 'light', 2: 'deep', 3: 'rem' };

  /* THE WATCH READS AS SLEEP OR WAKE, AND THAT IS A FINDING AND NOT A SIMPLIFICATION.
     Over the 1,508 nights both devices recorded, the watch reported NO REM at all and a mean
     264 min of its own `deep` per night, against the mat's 61 min; minute agreement was 0.39
     and kappa 0.12 (fleet measurement, 2026-11-29). Its code 2 therefore does not name the
     same thing the mat's code 2 names, and nothing in this repo may show it as deep sleep.
     The watch's own codes survive on each sample as `vendorCode`, which is a number and not a
     stage name: a consumer that maps one back to `deep` is writing a new defect, not reading
     one of ours. */
  var CODE_WAKE_SLEEP = { 0: 'wake', 1: 'sleep', 2: 'sleep', 3: 'sleep' };

  var WithingsBlocks = {
    HEADER: HEADER.slice(),
    splitRecord: splitRecord,
    numArray: numArray,
    looksLikeBlocks: looksLikeBlocks,
    parseBlocks: parseBlocks,
    CODE_STAGE: CODE_STAGE,
    CODE_WAKE_SLEEP: CODE_WAKE_SLEEP,
    /**
     * The one sentence for rows that were not read whole, or null when each row was. The count
     * stayed in `rowsDropped` alone, and a user read a short night as the whole night.
     * @param {BlockParse} b
     * @returns {string|null}
     */
    lossNote: function (b) {
      if (!b.malformed) return null;
      var rows = function (n) {
        return n + ' malformed row' + (n === 1 ? '' : 's');
      };
      var counted = b.malformed - b.rowsUncounted,
        out = [];
      if (counted)
        out.push(
          rows(counted) +
            ' (a missing duration, or lists of different length) not read whole; ' +
            b.samplesLost +
            ' sample' +
            (b.samplesLost === 1 ? ' in them could not be placed in time and is' : 's in them could not be placed in time and are') +
            ' left out'
        );
      if (b.rowsUncounted) out.push(rows(b.rowsUncounted) + ' with no list to read; the number of samples in ' + (b.rowsUncounted === 1 ? 'it' : 'them') + ' is not known');
      return out.join('; ');
    },
    /**
     * The sentence for blocks that the file holds more than once from one start, or null.
     * @param {BlockParse} b
     * @returns {string|null}
     */
    overlapNote: function (b) {
      var out = [];
      if (b.overlapRows)
        out.push(
          'dropped ' +
            b.overlapRows +
            (b.overlapRows === 1 ? ' shorter copy of a block' : ' shorter copies of blocks') +
            ' that the file also holds at full length (' +
            b.overlapSamples +
            ' shared sample' +
            (b.overlapSamples === 1 ? '' : 's') +
            ')'
        );
      if (b.conflictRows)
        out.push(
          b.conflictRows +
            ' block' +
            (b.conflictRows === 1 ? ' starts' : 's start') +
            ' at the time of another block and hold' +
            (b.conflictRows === 1 ? 's' : '') +
            ' different samples; both copies are kept, so those minutes count twice'
        );
      return out.join('; ') || null;
    },
    /**
     * One vendor code → a canonical stage name under the named stage set, or null.
     * @param {number|null} code
     * @param {string} stageSet a `SignalSpec.sleepstage.stageSets` key
     * @returns {string|null}
     */
    stageOf: function (code, stageSet) {
      var table = stageSet === 'wake-sleep' ? CODE_WAKE_SLEEP : CODE_STAGE;
      var s = code === null || code === undefined ? undefined : table[code];
      return s === undefined ? null : s;
    }
  };

  /** @type {any} */ (root).WithingsBlocks = WithingsBlocks;
  if (typeof module !== 'undefined' && module.exports) module.exports = WithingsBlocks;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
