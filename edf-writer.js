/*
 * edf-writer.js — one raw stream in the browser → one EDF+D file
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * A PORT OF `capture-host/night_edf.py`, FOR THE EXPORT BAR. ECGDex and PpgDex already hold the
 * raw samples and the clock of every sample, so the "EDF" button writes the file here, in the page,
 * with no network and no capture host. The header layout, the TAL shape, the int16 scale rule and
 * the one-second record are the Python's, so a file from either writer reads the same in a
 * sleep-scoring tool.
 *
 * §∅ ABSENCE IS NULL. EDF+D ("discontinuous") gives every data record its own onset. A run of
 * signal ends at a sample with no clock, at a non-finite sample, at a step backwards, or at a step
 * longer than STEP_TOL sample periods. The next run starts a new record at its own onset, so a
 * dropout is a hole on the time axis and never a run of invented samples. A tail shorter than one
 * record is dropped and COUNTED, and the count goes into the file as an annotation.
 *
 * §🔒 The onset of each record is the floating wall-clock `tMs` of its first sample, read from the
 * caller's own clock function (`tAtMs`). The header date and time come from `getUTC*` (§5).
 *
 * DOM-free; loadable in node:vm.
 */
(function (global) {
  'use strict';

  var RECORD_S = 1; // one-second data records, as night_edf.py RECORD_S
  var STEP_TOL = 1.5; // a step longer than 1.5 sample periods is a gap, as night_edf.py STEP_TOL
  var MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

  /* One header field. Overlong or non-ASCII is an error, never a silent truncation. */
  function fit(value, width) {
    var s = String(value);
    if (!/^[\x20-\x7e]*$/.test(s)) throw new Error('EDF field ' + JSON.stringify(s) + ' is not printable ASCII');
    if (s.length > width) throw new Error('EDF field ' + JSON.stringify(s) + ' is longer than ' + width);
    return s + ' '.repeat(width - s.length);
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  /* (physical min, physical max, quantum) for int16. A span within 65 535 maps one to one. */
  function scale(lo, hi) {
    if (hi - lo < 65536) return [lo, lo + 65535, 1];
    return [lo, hi, (hi - lo) / 65535];
  }

  /* One TAL. The duration is optional; the label carries no TAL delimiter. */
  function tal(onsetS, durationS, label) {
    var dur = durationS == null ? '' : '\x15' + durationS.toFixed(4);
    var text = String(label || '').replace(/[\x00\x14\x15]/g, ' ');
    return '+' + onsetS.toFixed(4) + dur + '\x14' + text + '\x14\x00';
  }

  /* [first, end) index ranges of samples that form one continuous stretch of signal. */
  function splitRuns(n, tAtMs, fs, finiteAt) {
    var tolMs = (STEP_TOL * 1000) / fs;
    var runs = [];
    var start = -1;
    var prev = null;
    for (var i = 0; i < n; i++) {
      var t = tAtMs(i);
      var ok = typeof t === 'number' && isFinite(t) && finiteAt(i);
      var cont = ok && prev != null && t - prev > 0 && t - prev <= tolMs;
      if (start >= 0 && !cont) {
        runs.push([start, i]);
        start = -1;
      }
      if (ok && start < 0) start = i;
      prev = ok ? t : null;
    }
    if (start >= 0) runs.push([start, n]);
    return runs;
  }

  /* The first index and onset (ms) of every whole record, and the samples left out of a record. */
  function planRecords(runs, spr, tAtMs) {
    var starts = [];
    var onsets = [];
    var dropped = 0;
    for (var r = 0; r < runs.length; r++) {
      var a = runs[r][0];
      var b = runs[r][1];
      var whole = Math.floor((b - a) / spr);
      for (var k = 0; k < whole; k++) {
        starts.push(a + k * spr);
        onsets.push(tAtMs(a + k * spr));
      }
      dropped += b - a - whole * spr;
    }
    return { starts: starts, onsets: onsets, dropped: dropped };
  }

  /* Text → bytes. Every byte this writer emits is ASCII, which `fit` and `tal` enforce. */
  function ascii(s, out, at) {
    for (var i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i) & 0x7f;
    return at + s.length;
  }

  /*
   * opts = {
   *   channels: [{ label, dim, transducer, data }]  — data: integer samples, one value per index
   *   n: sample count of every channel
   *   fs: the measured rate (Hz); the record holds round(fs) samples
   *   tAtMs: (i) → floating wall-clock ms of sample i, or null when that sample has no clock
   *   kind: label prefix, e.g. 'ECG' or 'PPG'
   *   equipment: one token for the recording field, or 'X'
   *   notes: [string] — file-level annotations on the first record
   * }
   * → { ok: true, bytes, records, runs, dropped, absent, quanta, rate } | { ok: false, reason }
   */
  function build(opts) {
    var o = opts || {};
    var chans = o.channels || [];
    if (!chans.length) return { ok: false, reason: 'no-channels' };
    if (!(typeof o.fs === 'number' && isFinite(o.fs) && o.fs > 0)) return { ok: false, reason: 'no-rate' };
    if (typeof o.tAtMs !== 'function') return { ok: false, reason: 'no-clock' };
    var n = o.n;
    var rate = Math.round(o.fs);
    if (rate < 1) return { ok: false, reason: 'no-rate' };
    for (var c = 0; c < chans.length; c++) {
      if (!chans[c].data || chans[c].data.length < n) return { ok: false, reason: 'short-channel' };
    }
    var finiteAt = function (i) {
      for (var j = 0; j < chans.length; j++) if (!isFinite(chans[j].data[i])) return false;
      return true;
    };
    var runs = splitRuns(n, o.tAtMs, o.fs, finiteAt);
    var absent = n;
    for (var ri = 0; ri < runs.length; ri++) absent -= runs[ri][1] - runs[ri][0];
    var spr = rate * RECORD_S;
    var plan = planRecords(runs, spr, o.tAtMs);
    if (!plan.starts.length) return { ok: false, reason: 'no-whole-record' };

    var lo = [];
    var hi = [];
    for (c = 0; c < chans.length; c++) {
      var d = chans[c].data;
      var mn = Infinity;
      var mx = -Infinity;
      for (var s = 0; s < plan.starts.length; s++) {
        for (var k = 0; k < spr; k++) {
          var v = d[plan.starts[s] + k];
          if (v !== Math.round(v)) return { ok: false, reason: 'non-integer-samples' };
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
      }
      lo.push(mn);
      hi.push(mx);
    }
    var scales = lo.map(function (m, j) {
      return scale(m, hi[j]);
    });

    var t0 = Math.floor(plan.onsets[0] / 1000) * 1000;
    var when = new Date(t0);
    var notes = (o.notes || []).slice();
    if (absent) notes.push(absent + ' samples with no clock or no value are not in this file');
    if (plan.dropped) notes.push(plan.dropped + ' samples outside a whole record are not in this file');
    var tals = plan.onsets.map(function (on, j) {
      var head = tal((on - t0) / 1000, null, '');
      if (j === 0) for (var q = 0; q < notes.length; q++) head += tal((on - t0) / 1000, null, notes[q]);
      return head;
    });
    var annSpr = Math.ceil(
      tals.reduce(function (m, t) {
        return Math.max(m, t.length);
      }, 0) / 2
    );

    var kind = o.kind || 'SIG';
    var equip = o.equipment || 'X';
    var sigs = chans.map(function (ch, j) {
      return {
        label: (kind + ' ' + ch.label).slice(0, 16),
        transducer: ch.transducer || '',
        dim: ch.dim || '',
        pmin: scales[j][0],
        pmax: scales[j][1],
        dmin: -32768,
        dmax: 32767,
        spr: spr
      };
    });
    sigs.push({ label: 'EDF Annotations', transducer: '', dim: '', pmin: -1, pmax: 1, dmin: -32768, dmax: 32767, spr: annSpr });

    var rid = 'Startdate ' + pad2(when.getUTCDate()) + '-' + MONTHS[when.getUTCMonth()] + '-' + when.getUTCFullYear() + ' X X ' + equip;
    var hdr =
      fit(0, 8) +
      fit('X X X X', 80) +
      fit(rid, 80) +
      fit(pad2(when.getUTCDate()) + '.' + pad2(when.getUTCMonth() + 1) + '.' + pad2(when.getUTCFullYear() % 100), 8) +
      fit(pad2(when.getUTCHours()) + '.' + pad2(when.getUTCMinutes()) + '.' + pad2(when.getUTCSeconds()), 8) +
      fit(256 * (sigs.length + 1), 8) +
      fit('EDF+D', 44) +
      fit(plan.starts.length, 8) +
      fit(RECORD_S, 8) +
      fit(sigs.length, 4);
    var cols = [
      ['label', 16],
      ['transducer', 80],
      ['dim', 8],
      ['pmin', 8],
      ['pmax', 8],
      ['dmin', 8],
      ['dmax', 8],
      ['prefilter', 80],
      ['spr', 8],
      ['reserved', 32]
    ];
    for (var ci = 0; ci < cols.length; ci++) {
      for (var si = 0; si < sigs.length; si++) {
        var key = cols[ci][0];
        var val = key === 'prefilter' || key === 'reserved' ? '' : sigs[si][key];
        hdr += fit(val, cols[ci][1]);
      }
    }

    var recBytes = 2 * (chans.length * spr + annSpr);
    var bytes = new Uint8Array(hdr.length + plan.starts.length * recBytes);
    ascii(hdr, bytes, 0);
    var view = new DataView(bytes.buffer);
    var at = hdr.length;
    for (var r = 0; r < plan.starts.length; r++) {
      for (c = 0; c < chans.length; c++) {
        var dc = chans[c].data;
        var pmin = scales[c][0];
        var qn = scales[c][2];
        for (k = 0; k < spr; k++) {
          view.setInt16(at, Math.round((dc[plan.starts[r] + k] - pmin) / qn) - 32768, true);
          at += 2;
        }
      }
      var end = at + 2 * annSpr;
      ascii(tals[r], bytes, at); // the rest of the annotation slot stays 0x00
      at = end;
    }
    return {
      ok: true,
      bytes: bytes,
      records: plan.starts.length,
      runs: runs.length,
      dropped: plan.dropped,
      absent: absent,
      quanta: scales.map(function (x) {
        return x[2];
      }),
      rate: rate
    };
  }

  /* ECGDex's analysed recording → build() options. `r.tMsAt` is the DSP's gap-aware clock and is
     null-valued when the recording carries no stamp, so an undated file refuses as `no-clock`. */
  function ecgOptions(r) {
    var x = r || {};
    var data = x.int16;
    return {
      kind: 'ECG',
      equipment: 'X',
      fs: x.fs,
      n: data ? data.length : 0,
      tAtMs: typeof x.tMsAt === 'function' && x.t0Ms != null ? x.tMsAt : null,
      channels: data ? [{ label: 'ecg', dim: 'uV', transducer: 'ECG electrode', data: data }] : [],
      notes: ['rate ' + Math.round(x.fs) + ' Hz nominal, ' + x.fs + ' Hz measured', 'exported by ECGDex']
    };
  }

  /* PpgDex's parsed recording (before the settle cut) → build() options. `relSec` counts host
     seconds since `t0Ms`, so sample i sits at t0Ms + relSec[i] * 1000. The ambient lane rides along
     only when it covers every sample. */
  function ppgOptions(rec) {
    var x = rec || {};
    var ch = x.ch || [];
    var n = x.relSec ? x.relSec.length : 0;
    var relSec = x.relSec;
    var t0 = x.t0Ms;
    var chans = ch.map(function (d, j) {
      return { label: 'channel ' + j, dim: '', transducer: 'PPG photodiode', data: d };
    });
    if (x.amb && x.amb.length === n && n) chans.push({ label: 'ambient', dim: '', transducer: 'PPG photodiode', data: x.amb });
    return {
      kind: 'PPG',
      equipment: 'X',
      fs: x.fs,
      n: n,
      tAtMs:
        t0 != null && relSec
          ? function (i) {
              return t0 + relSec[i] * 1000;
            }
          : null,
      channels: chans,
      notes: ['rate ' + Math.round(x.fs) + ' Hz nominal, ' + x.fs + ' Hz measured', 'exported by PpgDex']
    };
  }

  /** @type {any} */ (global).DexEdf = {
    RECORD_S: RECORD_S,
    STEP_TOL: STEP_TOL,
    fit: fit,
    scale: scale,
    tal: tal,
    splitRuns: splitRuns,
    planRecords: planRecords,
    build: build,
    ecgOptions: ecgOptions,
    ppgOptions: ppgOptions
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
