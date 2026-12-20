/*
 * resp-acc-analysis.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * Figure/table-generating apparatus for three papers:
 *   · papers/cpap-flow-reference.html   — CPAP flow as a home reference standard
 *   · papers/acc-respiratory-rate.html  — respiratory rate from a Polar H10 chest ACC
 *   · papers/effort-typing-null.html    — effort does not type apneas under CPAP
 *
 * THE METHOD
 *   1. REFERENCE. ResMed `*_BRP.edf` `Flow.40ms` (25 Hz, L/s) → inspiratory onsets by
 *      positive-going zero crossings of leak/drift-corrected flow (2nd-order HP 0.05 Hz,
 *      4th-order LP 3 Hz, zero-phase, 1.0 s refractory). Per-epoch rate = 60/median(period)
 *      over a 60 s window with >=4 breaths.
 *   2. VALIDATE THE REFERENCE FIRST. Two independent flow-derived estimators —
 *      60/median(period) vs a plain breath count — are compared to each other. Their
 *      disagreement IS the reference's noise floor (~0.70 br/min on this corpus). No
 *      algorithm scored below it is honestly "better"; it is overfitting or an easier subset.
 *   3. CLOCK. The wearable and the CPAP share no clock. The offset is recovered by
 *      cross-correlating the band-passed ACC against band-passed flow over +/-90 min at 1 s,
 *      three chunks voting. Offsets are then fitted across nights as a LINEAR DRIFT, and each
 *      night's lock is validated against that model — NOT against correlation magnitude. On
 *      this corpus four nights with |r| < 0.25 landed within 3.2 s of prediction; a
 *      correlation gate would have discarded them, non-randomly.
 *   4. ESTIMATOR. Runs the SHIPPED `MOTIONDSP.respiratoryRate` — not a reimplementation, so
 *      this tool regenerates the papers' numbers from the code that actually ships.
 *   5. STATS. Bias/MAE/RMSE/95% LoA/within-2-3 br/min/Pearson r, the error-vs-coverage curve,
 *      and night-level bootstrap CIs. The bias constant is applied LEAVE-ONE-NIGHT-OUT so no
 *      reported figure is fitted on its own test data.
 *
 * 100% local. Nothing is uploaded. Unbundled analysis surface — touches neither gate.
 */
(function (global) {
  'use strict';

  var FS_REF = 25; // Hz — ResMed Flow.40ms
  var EPOCH = 30,
    WIN = 60; // s — scoring grid (matches the estimator's hop/window)
  var FSC = 5; // Hz — common grid for clock cross-correlation

  // ─────────────────────────── EDF / EDF+ ────────────────────────────────
  function s8(buf, off, len) {
    var s = '';
    for (var i = 0; i < len; i++) s += String.fromCharCode(buf[off + i]);
    return s.replace(/\0/g, ' ').trim();
  }

  /* ─────────────────────────── CLOCK (Clock Contract §2.7) ───────────────────────────────────
     `Date.UTC` SILENTLY ROLLS an out-of-range component onto a WRONG instant: month 13 lands in
     the next year, Feb 30 lands on Mar 2, minute 99 moves the hour and leaves the date alone. So
     every component is range-checked and the date is round-tripped BEFORE the instant is built,
     and an impossible stamp answers `null` — never a rolled number, never `NaN` (§∅).

     The order is load-bearing, and is `clock.js:_ckMk`'s own: the DATE round-trip, then the ISO
     `24:00:00` end-of-day escape, then the TIME range. The escape must sit ABOVE the range check
     because a bare `h > 23` guard would reject `24:00:00`, the one overflow the Contract names as
     legal. And the round-trip cannot stand in for the range check: minute 99 rolls the HOUR and
     leaves the date alone, so `getUTCDate()` still matches and only the explicit bound refuses it. */
  function mkTMs(Y, M, D, h, mi, se, ms) {
    /* An OMITTED seconds/ms field is second 0 — a stamp that writes `HH:MM` means the top of the
       minute, so this zero is a legal value and not a stand-in for an unmeasured one. `se || 0` is
       the wrong spelling of it twice over: it would also fold `NaN` to 0, and the `isFinite` guard
       below runs after, so a garbage seconds field would have been accepted AS second 0 (§∅). */
    if (se === undefined || se === null) se = 0;
    if (ms === undefined || ms === null) ms = 0;
    if (!(isFinite(Y) && isFinite(M) && isFinite(D) && isFinite(h) && isFinite(mi) && isFinite(se) && isFinite(ms))) return null;
    var day0 = Date.UTC(Y, M - 1, D),
      dd = new Date(day0);
    if (dd.getUTCFullYear() !== Y || dd.getUTCMonth() !== M - 1 || dd.getUTCDate() !== D) return null;
    if (h === 24 && mi === 0 && se === 0 && ms === 0) return day0 + 86400000;
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || se < 0 || se > 59 || ms < 0 || ms > 999) return null;
    return Date.UTC(Y, M - 1, D, h, mi, se, ms);
  }

  /* EDF header clock → floating wall-clock ms, or `null` when the header does not carry one.
     `startdate` is `dd.mm.yy` and `starttime` is `hh.mm.ss`; EDF carries no zone, so `offsetMin`
     is `null` by construction and this answers the bare floating instant (§1).

     Single-sourced for `readEDF` and `readAnnotations`. The two headers are the same field pair,
     and each used to carry its own copy of an unchecked `Date.UTC` over `split('.')` + `parseInt`
     — so a blank `startdate` published `NaN` as a session anchor, and `30.02.26` published Mar 2.
     `startMs` anchors every absolute event time this page reports and the x-axis of the published
     clock-drift fit, so a rolled header moves a whole night and biases the slope.

     The field widths are read as `\d{1,2}` rather than the spec's fixed `\d{2}` so that no header
     the old `parseInt` path accepted is newly refused; `mkTMs` refuses the impossible values.
     Year clipping (yy 85..99 ⇒ 19xx, else 20xx) is the EDF spec's own window, not a Clock rule.
     CPAPDex reads the same pair through its own `CpapEdf.parseEdfClock`, which is deliberately a
     separate copy (see the note at `cpapdex-dsp.js:21`); this is the analysis lane's. */
  function edfHeaderMs(startdate, starttime) {
    var d = /^(\d{1,2})\.(\d{1,2})\.(\d{1,2})$/.exec(String(startdate == null ? '' : startdate).trim());
    var t = /^(\d{1,2})\.(\d{1,2})\.(\d{1,2})$/.exec(String(starttime == null ? '' : starttime).trim());
    if (!d || !t) return null;
    var yy = +d[3];
    return mkTMs(yy >= 85 ? 1900 + yy : 2000 + yy, +d[2], +d[1], +t[1], +t[2], +t[3], 0);
  }

  /* Minimal EDF reader — enough for ResMed BRP/PLD/SA2. Returns physical-scaled signals. */
  function readEDF(bytes, wanted) {
    var nbytesHdr = parseInt(s8(bytes, 184, 8), 10);
    var nrec = parseInt(s8(bytes, 236, 8), 10);
    var recdur = parseFloat(s8(bytes, 244, 8));
    var ns = parseInt(s8(bytes, 252, 4), 10);
    if (!isFinite(ns) || ns <= 0 || !isFinite(nrec)) return null;
    // Clock Contract §1/§2.7 — floating wall-clock ms from the components as written, range-checked.
    // `null` when the header carries no readable start; the reason travels with it (§∅).
    var startMs = edfHeaderMs(s8(bytes, 168, 8), s8(bytes, 176, 8));
    var p = 256;
    function take(n) {
      var out = [];
      for (var i = 0; i < ns; i++) out.push(s8(bytes, p + i * n, n));
      p += n * ns;
      return out;
    }
    var labels = take(16);
    take(80);
    var units = take(8);
    var pmin = take(8).map(parseFloat);
    var pmax = take(8).map(parseFloat);
    var dmin = take(8).map(parseFloat);
    var dmax = take(8).map(parseFloat);
    take(80);
    var nsamp = take(8).map(function (v) {
      return parseInt(v, 10);
    });
    var recLen = nsamp.reduce(function (a, b) {
      return a + b;
    }, 0);
    var avail = Math.floor((bytes.length - nbytesHdr) / (recLen * 2));
    if (avail < nrec) nrec = avail; // truncated file — keep whole records only
    var dv = new DataView(bytes.buffer, bytes.byteOffset + nbytesHdr);
    var out = {};
    var uncalibrated = [];
    for (var si = 0; si < ns; si++) {
      if (wanted && wanted.indexOf(labels[si]) < 0) continue;
      /* §∅ — the header's digital and physical ranges ARE the calibration. `dmax - dmin || 1` read an
         unreadable or zero-width range as one count, and published raw counts under a physical unit. */
      if (!(isFinite(pmin[si]) && isFinite(pmax[si]) && isFinite(dmin[si]) && isFinite(dmax[si])) || dmax[si] === dmin[si] || pmax[si] === pmin[si]) {
        uncalibrated.push(labels[si]);
        continue;
      }
      var n = nsamp[si],
        off = 0,
        k;
      for (k = 0; k < si; k++) off += nsamp[k];
      var arr = new Float64Array(nrec * n);
      var span = dmax[si] - dmin[si];
      var gain = (pmax[si] - pmin[si]) / span;
      for (var r = 0; r < nrec; r++) {
        var base = (r * recLen + off) * 2;
        for (k = 0; k < n; k++) arr[r * n + k] = (dv.getInt16(base + k * 2, true) - dmin[si]) * gain + pmin[si];
      }
      out[labels[si]] = { fs: n / recdur, data: arr, unit: units[si] };
    }
    return { startMs: startMs, startMsReason: startMs == null ? 'edf-header-unreadable' : null, durSec: nrec * recdur, signals: out, labels: labels, uncalibrated: uncalibrated };
  }

  /* EDF+ annotation (TAL) parse — the `*_EVE.edf` scored-event list. A plain EDF reader
     divides by a zero record duration and throws, so this is deliberately separate. */
  function readAnnotations(bytes) {
    var nbytesHdr = parseInt(s8(bytes, 184, 8), 10);
    // Same header pair as readEDF, through the same validator — not a second copy (§2.7).
    var startMs = edfHeaderMs(s8(bytes, 168, 8), s8(bytes, 176, 8));
    var txt = '';
    for (var i = nbytesHdr; i < bytes.length; i++) txt += String.fromCharCode(bytes[i]);
    var ev = [],
      re = /([+-]\d+(?:\.\d+)?)(?:\x15(\d+(?:\.\d+)?))?\x14([^\x14\x00]*)/g,
      m;
    while ((m = re.exec(txt)) !== null) {
      var lab = (m[3] || '').trim();
      if (!lab) continue;
      ev.push({ onsetSec: parseFloat(m[1]), durSec: m[2] ? parseFloat(m[2]) : 0, label: lab });
    }
    return { startMs: startMs, startMsReason: startMs == null ? 'edf-header-unreadable' : null, events: ev };
  }

  // ───────────────────────── filters (zero-phase) ─────────────────────────
  function butterSOS(order, fc, fs, type) {
    var w = Math.tan((Math.PI * fc) / fs),
      sos = [],
      k;
    for (k = 0; k < order >> 1; k++) {
      var th = (Math.PI * (2 * k + 1)) / (2 * order);
      var sinT = 2 * Math.sin(th) || 1e-9;
      var al = w * sinT,
        d = 1 + al + w * w,
        b0,
        b1,
        b2;
      if (type === 'low') {
        b0 = (w * w) / d;
        b1 = 2 * b0;
        b2 = b0;
      } else {
        b0 = 1 / d;
        b1 = -2 * b0;
        b2 = b0;
      }
      sos.push([b0, b1, b2, 1, (2 * (w * w - 1)) / d, (1 - al + w * w) / d]);
    }
    return sos;
  }
  function sosfilt(x, sos) {
    var n = x.length,
      out = new Float64Array(n),
      i,
      s;
    for (i = 0; i < n; i++) out[i] = x[i];
    for (s = 0; s < sos.length; s++) {
      var b0 = sos[s][0],
        b1 = sos[s][1],
        b2 = sos[s][2],
        a1 = sos[s][4],
        a2 = sos[s][5];
      var z1 = 0,
        z2 = 0;
      for (i = 0; i < n; i++) {
        var xi = out[i],
          y = b0 * xi + z1;
        z1 = b1 * xi - a1 * y + z2;
        z2 = b2 * xi - a2 * y;
        out[i] = y;
      }
    }
    return out;
  }
  function rev(a) {
    var n = a.length,
      o = new Float64Array(n);
    for (var i = 0; i < n; i++) o[i] = a[n - 1 - i];
    return o;
  }
  function filtfilt(x, sos) {
    if (x.length < 8) return Float64Array.from(x);
    return rev(sosfilt(rev(sosfilt(x, sos)), sos));
  }

  // ───────────────────── reference: breaths from CPAP flow ─────────────────
  function detectBreaths(flow, fs) {
    var f = filtfilt(filtfilt(flow, butterSOS(2, 0.05, fs, 'high')), butterSOS(4, 3.0, fs, 'low'));
    var on = [],
      last = -1e9;
    for (var i = 1; i < f.length; i++) {
      if (f[i - 1] <= 0 && f[i] > 0) {
        var t = i / fs;
        if (t - last >= 1.0) {
          on.push(t);
          last = t;
        }
      }
    }
    return on;
  }

  function median(a) {
    if (!a.length) return NaN;
    var b = Array.prototype.slice.call(a).sort(function (x, y) {
      return x - y;
    });
    var m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }

  /* Per-epoch reference rate by BOTH estimators. Their disagreement is the noise floor. */
  function referenceEpochs(flow, fs, epoch, win) {
    var on = detectBreaths(flow, fs);
    var per = [],
      mid = [],
      i;
    for (i = 1; i < on.length; i++) {
      per.push(on[i] - on[i - 1]);
      mid.push((on[i] + on[i - 1]) / 2);
    }
    var dur = flow.length / fs,
      nE = Math.floor(dur / epoch);
    var t = [],
      rrMed = [],
      rrCnt = [];
    for (var e = 0; e < nE; e++) {
      var c = (e + 0.5) * epoch,
        a = c - win / 2,
        b = c + win / 2;
      var sel = [];
      for (i = 0; i < mid.length; i++) if (mid[i] >= a && mid[i] < b) sel.push(per[i]);
      t.push(e * epoch);
      if (sel.length >= 4) {
        rrMed.push(60 / median(sel));
        rrCnt.push(sel.length * (60 / win));
      } else {
        rrMed.push(NaN);
        rrCnt.push(NaN);
      }
    }
    return { t: t, rrMedian: rrMed, rrCount: rrCnt, nBreaths: on.length, periods: per };
  }

  /* ───────────────────────── clock: offset + drift ─────────────────────────
     Resample onto an EXACT FSC grid by interpolation — do NOT decimate by an integer
     factor. The CPAP flow is exactly 25 Hz (q=5 → exactly 5 Hz) but the Polar ACC runs
     ~25.35 Hz, so integer decimation would leave it at 5.07 Hz. Over a 22-minute
     correlation chunk that 1.4% rate error accumulates ~18 s of skew, which smears the
     correlation peak and moves the recovered offset by tens of minutes. Measured while
     porting this tool: integer decimation returned locks of −3296/−4718/−4238 s on three
     nights whose true, drift-consistent offsets are −2362/−2365/−2353 s. */
  function toGrid(x, fsIn) {
    var f = filtfilt(x, butterSOS(6, 0.8 * (FSC / 2), fsIn, 'low'));
    var dur = (f.length - 1) / fsIn;
    var n = Math.floor(dur * FSC) + 1;
    var o = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      var pos = (i / FSC) * fsIn,
        j = Math.floor(pos),
        u = pos - j;
      if (j >= f.length - 1) {
        o[i] = f[f.length - 1];
        continue;
      }
      o[i] = f[j] * (1 - u) + f[j + 1] * u;
    }
    return o;
  }

  /* §∅ · A SAMPLE SITS WHERE ITS OWN CLOCK PUTS IT, NEVER WHERE THE ARRAY PUTS IT.
     `toGrid` above reads `index / fsIn` for a sample's time, which holds only while every sample
     is present. A BLE dropout REMOVES rows, so the gap closes up: every later sample moves earlier
     by the whole absent span, and the interpolation runs straight across the join. Nothing counted
     the absence, and `nativeHz` cannot see it either — a median inter-sample interval survives one
     dropout untouched (the note above says so of a count-over-duration rate, and the median shares
     the blindness). The displacement is the SUM of every gap before the chunk, and this file
     measured what a drift of that size does: ~18 s of skew over a 22-minute chunk flattens the
     correlation peak and moves the recovered offset by tens of minutes.

     `toGridAt` places each grid point by the row axis instead, and it names what it could not
     place. A grid point whose bracketing samples sit more than `GRID_GAP_PERIODS` native periods
     apart is INSIDE a dropout: the interpolation still writes a finite number there, because the
     zero-phase filters below cannot carry a NaN, and the mask states that no consumer may read it.
     Owner ruling 2026-09-17: a dropout annotates with its coverage, and only a discontinuity
     refuses. */
  var GRID_GAP_PERIODS = 3; // native sample periods one interpolation may bridge
  var GRID_SMEAR_SEC = 8; // a filled grid point reaches this far through the 0.13 Hz band-pass

  /* The row axis, in seconds from the first row. The Polar sensor nanosecond counter is the
     axis when the stream carries one; the phone millisecond stamp is the fallback, quantised but
     real. An axis that is not finite and non-decreasing over every row places nothing, and this
     function answers `null` rather than guessing which rows moved. */
  function rowTimeSec(rows) {
    var cand = [
      { key: 'relNs', per: 1e9 },
      { key: 'tMs', per: 1e3 }
    ];
    var n = rows ? rows.length : 0;
    if (n < 2) return null;
    for (var c = 0; c < cand.length; c++) {
      var k = cand[c].key,
        base = rows[0] ? rows[0][k] : null;
      if (base == null || !isFinite(Number(base))) continue;
      var t = new Float64Array(n),
        ok = true;
      for (var i = 0; i < n; i++) {
        var v = rows[i] ? rows[i][k] : null;
        t[i] = v == null ? NaN : Number(v - base) / cand[c].per;
        if (!isFinite(t[i]) || (i && t[i] < t[i - 1])) {
          ok = false;
          break;
        }
      }
      if (ok) return { t: t, source: k };
    }
    return null;
  }

  function toGridAt(x, tSec, fsIn) {
    var f = filtfilt(x, butterSOS(6, 0.8 * (FSC / 2), fsIn, 'low'));
    var m = Math.min(f.length, tSec.length);
    var dur = tSec[m - 1] - tSec[0];
    var n = Math.max(1, Math.floor(dur * FSC) + 1);
    var o = new Float64Array(n),
      absent = new Uint8Array(n);
    var maxGap = GRID_GAP_PERIODS / fsIn;
    var j = 0;
    for (var i = 0; i < n; i++) {
      var tt = tSec[0] + i / FSC;
      while (j < m - 2 && tSec[j + 1] <= tt) j++;
      var a = tSec[j],
        b = tSec[j + 1],
        span = b - a;
      var u = span > 0 ? (tt - a) / span : 0;
      if (u < 0) u = 0;
      if (u > 1) u = 1;
      o[i] = f[j] * (1 - u) + f[j + 1] * u;
      if (span > maxGap) absent[i] = 1;
    }
    return { grid: o, absent: absent };
  }

  /* A filled grid point smears through a zero-phase band-pass, so the mask grows by the reach of
     the widest filter the channel passes through. */
  function dilateMask(mask, w) {
    var n = mask.length,
      o = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      if (!mask[i]) continue;
      var lo = Math.max(0, i - w),
        hi = Math.min(n - 1, i + w);
      for (var j = lo; j <= hi; j++) o[j] = 1;
    }
    return o;
  }
  /* Native sample rate — from the Polar SENSOR NANOSECOND counter (`relNs`) when present,
     falling back to the phone millisecond stamp only if it is not.

     This is not a micro-optimisation. The phone stamp is quantised to whole milliseconds, so
     on a 25.34 Hz stream (true spacing 39.47 ms) the median inter-sample interval reads 39 ms
     → 25.64 Hz, a **1.2% rate error**. Cross-correlating a 25-minute chunk against the CPAP
     flow then accumulates ~18 s of skew, which flattens the correlation peak and moves the
     recovered clock offset by tens of minutes. Measured while porting this tool: with the
     tMs-derived rate the locks came back −1592/−3379/+4852 s on three nights whose true,
     drift-consistent offsets are −2362/−2365/−2353 s.

     Never derive the rate from count ÷ duration either — that silently absorbs every dropout. */
  function nativeHz(rows) {
    var d = [],
      i,
      n = Math.min(rows.length, 4000);
    if (rows[0] && rows[0].relNs != null) {
      for (i = 1; i < n; i++) {
        var dn = Number(rows[i].relNs - rows[i - 1].relNs);
        if (dn > 0) d.push(dn);
      }
      if (d.length) return 1e9 / median(d);
    }
    for (i = 1; i < n; i++) {
      var dt = rows[i].tMs - rows[i - 1].tMs;
      if (dt > 0) d.push(dt);
    }
    if (!d.length) return NaN;
    return 1000 / median(d);
  }

  /* Project the three band-passed axes onto their dominant direction (power iteration on
     the 3x3 covariance). Matches the reference implementation's PC1 — a single fixed axis
     under-reads the lock because the respiratory component is spread across axes. */
  function dominantProjection(ch) {
    var n = ch[0].length,
      i,
      a,
      b;
    var mu = [0, 0, 0];
    for (a = 0; a < 3; a++) {
      for (i = 0; i < n; i++) mu[a] += ch[a][i];
      mu[a] /= n;
    }
    var C = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ];
    for (i = 0; i < n; i++) {
      for (a = 0; a < 3; a++) for (b = 0; b < 3; b++) C[a][b] += (ch[a][i] - mu[a]) * (ch[b][i] - mu[b]);
    }
    for (a = 0; a < 3; a++) for (b = 0; b < 3; b++) C[a][b] /= Math.max(1, n - 1);
    var v = [1, 1, 1];
    for (var it = 0; it < 60; it++) {
      var w = [0, 0, 0];
      for (a = 0; a < 3; a++) for (b = 0; b < 3; b++) w[a] += C[a][b] * v[b];
      var nn = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
      if (nn < 1e-18) break;
      v = [w[0] / nn, w[1] / nn, w[2] / nn];
    }
    var out = new Float64Array(n);
    for (i = 0; i < n; i++) out[i] = (ch[0][i] - mu[0]) * v[0] + (ch[1][i] - mu[1]) * v[1] + (ch[2][i] - mu[2]) * v[2];
    return out;
  }

  /* THE respiratory channel for clock recovery:each axis onto the exact FSC grid, band-passed
     0.13-0.50 Hz zero-phase, then projected onto the dominant direction. One function so the
     tool and any caller cannot disagree about filter order or double-filtering. */
  function respChannel(rows) {
    var hz = nativeHz(rows);
    if (!isFinite(hz) || hz <= 0) return null;
    /* The axis, not the index. `rowTimeSec` answers `null` when no row axis places these samples,
       and this function refuses with it: an index grid over a stream with dropouts is the defect
       above, so there is nothing to fall back to. `RespAccAnalysis.rowTimeSec` is exported so a
       caller can name which of the two refusals it hit. */
    var ax = rowTimeSec(rows);
    if (!ax) return null;
    var lo = butterSOS(4, 0.5, FSC, 'low'),
      hi = butterSOS(4, 0.13, FSC, 'high');
    var keys = ['x', 'y', 'z'],
      ch = [],
      raw = null;
    for (var a = 0; a < 3; a++) {
      var v = new Float64Array(rows.length);
      for (var i = 0; i < rows.length; i++) v[i] = rows[i][keys[a]];
      var g = toGridAt(v, ax.t, hz);
      raw = g.absent;
      ch.push(filtfilt(filtfilt(g.grid, lo), hi));
    }
    var mask = dilateMask(raw, Math.round(GRID_SMEAR_SEC * FSC));
    var nAbs = 0;
    for (var q = 0; q < mask.length; q++) if (mask[q]) nAbs++;
    /* `dominantProjection` reads the covariance over the whole grid, filled points included. The
       direction is a shape over hours, and a night whose cover sits under the caller's floor is
       refused by the caller before it reads the channel at all. */
    return {
      channel: dominantProjection(ch),
      hz: hz,
      placedBy: ax.source,
      absent: mask,
      absentSec: nAbs / FSC,
      coveredFrac: mask.length ? (mask.length - nAbs) / mask.length : 0
    };
  }
  function flowChannel(flow, fsIn) {
    return filtfilt(filtfilt(toGrid(flow, fsIn), butterSOS(4, 0.5, FSC, 'low')), butterSOS(4, 0.13, FSC, 'high'));
  }

  /* `absent` is optional and marks the grid points no sample placed (see `toGridAt`). The mean and
     the deviation read the measured points only, and a masked point leaves as 0 — the value a
     z-scored series contributes nothing at. Called without a mask the arithmetic is unchanged. */
  function zscore(x, i0, n, absent) {
    var mu = 0,
      i,
      m = 0;
    for (i = 0; i < n; i++) {
      if (absent && absent[i0 + i]) continue;
      mu += x[i0 + i];
      m++;
    }
    if (m < 2) return null;
    mu /= m;
    var sd = 0;
    for (i = 0; i < n; i++) {
      if (absent && absent[i0 + i]) continue;
      var v = x[i0 + i] - mu;
      sd += v * v;
    }
    sd = Math.sqrt(sd / m);
    if (sd < 1e-12) return null;
    var o = new Float64Array(n);
    for (i = 0; i < n; i++) o[i] = absent && absent[i0 + i] ? 0 : (x[i0 + i] - mu) / sd;
    return o;
  }

  /* Cross-correlate a band-passed ACC channel against band-passed flow. Returns the lag (s)
     to ADD to ACC-relative time to reach CPAP-session time, plus the peak |r| and a sharpness
     ratio (peak / p95) — a true lock is a narrow spike, a spurious one a broad ridge. */
  function recoverOffset(accCh, accT0Sec, flowGrid, searchMin, chunkMin, opts) {
    // INPUT CONTRACT: accCh and flowGrid are ALREADY band-passed onto the FSC grid (use
    // respChannel / flowChannel). Filtering here as well silently double-filters the ACC to
    // an effective 16th order and degrades the lock — measured while porting this tool.
    /* §∅ — `opts.absent` is `respChannel`'s mask over the ACC grid: the points a dropout left
       unplaced. Each correlation reads the measured points only, and a chunk that leans on the
       mask past `maxAbsentShare` leaves the vote rather than correlating a filled curve. The
       count of chunks that left rides out on the winning vote, so a lock over a holed night
       states how much of its own evidence it never had. */
    var acc = accCh;
    var absent = (opts && opts.absent) || null;
    var maxAbsentShare = opts && opts.maxAbsentShare != null ? opts.maxAbsentShare : 0.1;
    var nCh = Math.round(chunkMin * 60 * FSC);
    var votes = [];
    var nChunksAbsent = 0;
    var fracs = [0.25, 0.45, 0.65];
    for (var fi = 0; fi < fracs.length; fi++) {
      var st = Math.floor(acc.length * fracs[fi]);
      if (st + nCh > acc.length) continue;
      var nAbs = 0,
        q;
      if (absent) for (q = 0; q < nCh; q++) if (absent[st + q]) nAbs++;
      if (nAbs > maxAbsentShare * nCh) {
        nChunksAbsent++;
        continue;
      }
      var a = zscore(acc, st, nCh, absent);
      if (!a) continue;
      var base = accT0Sec + st / FSC;
      var best = { r: 0, off: null },
        all = [];
      for (var off = -searchMin * 60; off <= searchMin * 60; off += 1) {
        var i0 = Math.round((base + off) * FSC);
        if (i0 < 0 || i0 + nCh > flowGrid.length) continue;
        var b = zscore(flowGrid, i0, nCh);
        if (!b) continue;
        var dot = 0,
          nv = 0;
        for (var k = 0; k < nCh; k++) {
          if (absent && absent[st + k]) continue;
          dot += a[k] * b[k];
          nv++;
        }
        if (nv < 2) continue;
        var r = Math.abs(dot / nv);
        all.push(r);
        if (r > best.r) {
          best.r = r;
          best.off = off;
        }
      }
      if (best.off !== null && all.length > 20) {
        all.sort(function (x, y) {
          return x - y;
        });
        var p95 = all[Math.floor(0.95 * all.length)] || 1e-9;
        votes.push({ off: best.off, r: best.r, sharp: best.r / p95, absentShare: nCh ? nAbs / nCh : 0 });
      }
    }
    if (!votes.length) return null;
    votes.sort(function (x, y) {
      return y.r - x.r;
    });
    var top = votes[0];
    top.chunks = votes.length;
    top.chunksLeftForAbsence = nChunksAbsent;
    return top;
  }

  /* One value throughout? Asked of the VALUES: a weighted mean of equal numbers can land one ulp off
     them, and a sum of squares of 1e-31 passes `> 0` and divides into a slope of 1e16. */
  function allSame(v) {
    for (var i = 1; i < v.length; i++) if (v[i] !== v[0]) return false;
    return true;
  }

  /* Weighted least-squares drift fit across nights. Validity is |recovered - predicted| < tol,
     NOT |r| > threshold — see the method note at the top of this file. */
  function fitDrift(nights, minR) {
    var X = [],
      Y = [],
      W = [];
    for (var i = 0; i < nights.length; i++) {
      var n = nights[i];
      if (!n.lock || n.lock.r < minR) continue;
      X.push(n.dayNum);
      Y.push(n.lock.off);
      W.push(n.lock.r);
    }
    if (X.length < 3) return null;
    // §∅ — every locked night on one day: no drift RATE is identifiable, so there is no drift model.
    if (allSame(X)) return null;
    var x0 = 0,
      sw = 0,
      i2;
    for (i2 = 0; i2 < X.length; i2++) {
      x0 += X[i2] * W[i2];
      sw += W[i2];
    }
    x0 /= sw;
    var sxx = 0,
      sxy = 0,
      sy = 0;
    for (i2 = 0; i2 < X.length; i2++) {
      var dx = X[i2] - x0;
      sxx += W[i2] * dx * dx;
      sxy += W[i2] * dx * Y[i2];
      sy += W[i2] * Y[i2];
    }
    var slope = sxy / sxx,
      intercept = sy / sw;
    var resid = [];
    for (i2 = 0; i2 < X.length; i2++) resid.push(Y[i2] - (slope * (X[i2] - x0) + intercept));
    var mu = 0;
    for (i2 = 0; i2 < resid.length; i2++) mu += resid[i2];
    mu /= resid.length;
    var sd = 0,
      mx = 0;
    for (i2 = 0; i2 < resid.length; i2++) {
      sd += (resid[i2] - mu) * (resid[i2] - mu);
      mx = Math.max(mx, Math.abs(resid[i2]));
    }
    return {
      slopePerDay: slope,
      x0: x0,
      intercept: intercept,
      residSD: Math.sqrt(sd / Math.max(1, resid.length - 1)),
      residMax: mx,
      n: X.length,
      predict: function (dayNum) {
        return slope * (dayNum - x0) + intercept;
      }
    };
  }

  // ─────────────────────────────── statistics ──────────────────────────────
  function agreement(pred, ref) {
    var d = [],
      i;
    for (i = 0; i < pred.length; i++) {
      if (isFinite(num(pred[i])) && isFinite(num(ref[i]))) d.push(num(pred[i]) - num(ref[i]));
    }
    if (d.length < 10) return null;
    var n = d.length,
      sum = 0;
    for (i = 0; i < n; i++) sum += d[i];
    var bias = sum / n,
      ss = 0,
      abs = 0,
      w1 = 0,
      w2 = 0,
      w3 = 0;
    for (i = 0; i < n; i++) {
      ss += (d[i] - bias) * (d[i] - bias);
      abs += Math.abs(d[i]);
      if (Math.abs(d[i]) <= 1) w1++;
      if (Math.abs(d[i]) <= 2) w2++;
      if (Math.abs(d[i]) <= 3) w3++;
    }
    var sd = Math.sqrt(ss / Math.max(1, n - 1));
    var rmse = 0;
    for (i = 0; i < n; i++) rmse += d[i] * d[i];
    return {
      n: n,
      bias: bias,
      mae: abs / n,
      rmse: Math.sqrt(rmse / n),
      loa: 1.96 * sd,
      within1: w1 / n,
      within2: w2 / n,
      within3: w3 / n
    };
  }

  function pearson(a, b) {
    var xs = [],
      ys = [],
      i;
    for (i = 0; i < a.length; i++) {
      if (isFinite(num(a[i])) && isFinite(num(b[i]))) {
        xs.push(num(a[i]));
        ys.push(num(b[i]));
      }
    }
    if (xs.length < 4) return NaN;
    var mx = 0,
      my = 0,
      n = xs.length;
    for (i = 0; i < n; i++) {
      mx += xs[i];
      my += ys[i];
    }
    mx /= n;
    my /= n;
    var sxy = 0,
      sxx = 0,
      syy = 0;
    for (i = 0; i < n; i++) {
      var dx = xs[i] - mx,
        dy = ys[i] - my;
      sxy += dx * dy;
      sxx += dx * dx;
      syy += dy * dy;
    }
    return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
  }

  /* Night-level bootstrap CI — resample NIGHTS, not epochs, so the CI reflects
     between-night variability rather than pretending 19k epochs are independent. */
  function bootstrapCI(perNight, stat, iters, seed) {
    var s = seed || 12345;
    function rnd() {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    }
    var vals = [],
      K = perNight.length;
    for (var it = 0; it < (iters || 2000); it++) {
      var pool = [];
      for (var k = 0; k < K; k++) pool.push(perNight[Math.floor(rnd() * K)]);
      var v = stat(pool);
      if (isFinite(num(v))) vals.push(num(v));
    }
    if (vals.length < 20) return null;
    vals.sort(function (x, y) {
      return x - y;
    });
    return [vals[Math.floor(0.025 * vals.length)], vals[Math.floor(0.975 * vals.length)]];
  }

  /* Leave-one-night-out bias correction — the reported error is never fitted on its own
     test night. This is what makes the papers' MAE honest rather than self-referential. */
  /* §∅ — a night with no usable pair in ANY other night has no leave-one-out bias. It leaves the
     population, named in `refused`: a bias of 0 would score it UNcorrected beside corrected nights. */
  function looBias(perNight) {
    var out = [],
      refused = [];
    for (var i = 0; i < perNight.length; i++) {
      var pool = [];
      for (var j = 0; j < perNight.length; j++) {
        if (j === i) continue;
        for (var k = 0; k < perNight[j].pred.length; k++) {
          var p = num(perNight[j].pred[k]),
            r = num(perNight[j].ref[k]);
          if (isFinite(p) && isFinite(r)) pool.push(p - r);
        }
      }
      if (!pool.length) {
        refused.push({ name: perNight[i].name, reason: 'no-other-night-to-calibrate-on' });
        continue;
      }
      var b = median(pool);
      var pred2 = [];
      for (var m = 0; m < perNight[i].pred.length; m++) pred2.push(num(perNight[i].pred[m]) - b); // §∅: `null - b` is -b, a rate nobody measured
      out.push({ name: perNight[i].name, pred: pred2, ref: perNight[i].ref, conf: perNight[i].conf, bias: b });
    }
    out.refused = refused;
    return out;
  }

  /* §∅ · THE SELECTOR VALIDATES THE FIELD IT RANKS ON. An epoch whose node published no
     confidence gave `c === undefined`, `b.c - a.c` read NaN, and the comparator answered 0 for
     every pair — so the sort left the array in INSERTION order. The row then published
     `confMin: undefined` beside an "error at the top N % of coverage" that was the first N % of
     the file. An epoch with no confidence cannot be ranked: it leaves the population, and the
     count of what left rides on every row. */
  function coverageCurve(perNight, fracs) {
    var all = [],
      nUnranked = 0;
    for (var i = 0; i < perNight.length; i++) {
      var cf = perNight[i].conf || [];
      for (var k = 0; k < perNight[i].pred.length; k++) {
        var p = num(perNight[i].pred[k]),
          r = num(perNight[i].ref[k]),
          c = num(cf[k]);
        if (!isFinite(p) || !isFinite(r)) continue;
        if (!isFinite(c)) {
          nUnranked++;
          continue;
        }
        all.push({ d: p - r, c: c, p: p, r: r });
      }
    }
    all.sort(function (a, b) {
      return b.c - a.c;
    });
    var rows = [];
    rows.unrankedEpochs = nUnranked;
    for (var f = 0; f < fracs.length; f++) {
      var keep = Math.min(all.length, Math.max(10, Math.floor(fracs[f] * all.length)));
      var sub = all.slice(0, keep);
      var pred = sub.map(function (x) {
          return x.p;
        }),
        ref = sub.map(function (x) {
          return x.r;
        });
      var ag = agreement(pred, ref);
      if (ag)
        rows.push({
          coverage: keep / all.length,
          confMin: sub[keep - 1].c,
          mae: ag.mae,
          rmse: ag.rmse,
          loa: ag.loa,
          within2: ag.within2,
          r: pearson(pred, ref),
          unrankedEpochs: nUnranked
        });
    }
    return rows;
  }

  /* THE SESSION STAMP, IN BOTH LAYOUTS THE FLEET ACTUALLY WRITES.
     Polar Sensor Logger (phone) writes `_YYYYMMDD_HHMMSS_ACC.txt`; the capture host writes the SAME
     BYTES under `_YYYYMMDDHHMMSS_ACC.txt` — one 14-digit run, no separator (CAPTURE-HOST-INTEGRATOR-
     FOLD §1; `tools/trio-batch.mjs` has carried both as RE_POLAR / RE_POLAR_CH all along).

     Only the phone form was matched, so **every box-captured night was invisible to this apparatus** —
     and invisible is the precise word. The file passed the `Polar_H10 … _ACC.txt` filter, then fell out
     of the grouping loop on a bare `continue`: not skipped-with-a-reason, not counted, not logged. A
     drop of nothing but box nights reported "no ACC+BRP night pairs found" and said nothing about why.
     MOTIONDEX-RESPIRATORY-RATE §4a recorded the symptom; this is the fix.

     It lives HERE, in the pure module, rather than beside its caller in `resp-acc-analysis-app.js`
     where the defect was, for one reason: this file is loaded by BOTH test runners and the app layer is
     loaded by neither. A parser that decides which nights a paper is allowed to see must be gateable.

     Returns `{ day: 'YYYYMMDD', hhmmss: 'HHMMSS' }`, or null when neither layout matches. */
  function sessionStamp(name) {
    var s = String(name || '');
    var m = /_(\d{8})_(\d{6})_ACC\.txt$/i.exec(s);
    if (m) return { day: m[1], hhmmss: m[2] };
    m = /_(\d{8})(\d{6})_ACC\.txt$/i.exec(s); // capture-host: one 14-digit run, no separator
    return m ? { day: m[1], hhmmss: m[2] } : null;
  }

  /* The session stamp AS AN INSTANT, plus the CPAP night folder it belongs to.

     `sessionStamp` above answers the SHAPE question — did either filename layout match — and it
     matches DIGITS, not a calendar: `…_20260230_990000_ACC.txt` and `…_20261332_250000_ACC.txt`
     both satisfy it. This is the function that decides whether those digits name a real moment.
     It lives here, beside it, for the same reason `sessionStamp` does: a parser that decides which
     nights a paper may see must be gateable, and no test runner loads the app layer.

     Returns `null` both for an unmatched layout and for an impossible calendar. The caller asks
     `sessionStamp` first and so reports the two as different kinds of absence — an impossible
     stamp is named, never rolled onto a wrong night (§2.7, §∅). `RESIDUE.md:770` (fixed #3826)
     closed twelve digit-slice `Date.UTC` parsers for this rule; this shape escaped that census
     because the `Date.UTC` sat one file away from the regex.

     `key` folds a session that starts before noon onto the PREVIOUS day, because that is the CPAP
     night folder it belongs to; it selects which `_BRP.edf` the night is paired with. `dayNum` is
     the x-axis of the published clock-drift fit, so a rolled date here would move a point by a
     whole day and bias the slope every other figure is validated against. */
  function sessionStampMs(name) {
    var st = sessionStamp(name);
    if (!st) return null;
    var Y = +st.day.slice(0, 4),
      M = +st.day.slice(4, 6),
      D = +st.day.slice(6, 8),
      hh = +st.hhmmss.slice(0, 2),
      mi = +st.hhmmss.slice(2, 4),
      se = +st.hhmmss.slice(4, 6);
    var tMs = mkTMs(Y, M, D, hh, mi, se, 0);
    if (tMs == null) return null;
    var day0 = Date.UTC(Y, M - 1, D);
    // the previous civil day by SUBTRACTION, not by `Date.UTC(Y, M - 1, D - 1)`: a deliberate
    // overflow reads like the accidental one §2.7 is about, and day 0 would survive no round-trip.
    var kd = new Date(hh < 12 ? day0 - 86400000 : day0);
    var p2 = function (x) {
      return (x < 10 ? '0' : '') + x;
    };
    return {
      day: st.day,
      hhmmss: st.hhmmss,
      tMs: tMs,
      key: '' + kd.getUTCFullYear() + p2(kd.getUTCMonth() + 1) + p2(kd.getUTCDate()),
      dayNum: day0 / 86400000
    };
  }

  /* BLAND–ALTMAN — the agreement figure the three papers need, as NUMBERS.
     `agreement()` already publishes bias / loa / rmse; this returns the per-epoch geometry a plot is
     drawn from, so the figure and the table cannot disagree about what they show. Kept pure and here
     (not in the drawing layer) for the same reason as `sessionStamp`: a published figure's arithmetic
     must be gateable, and no test runner loads the app layer.

     Convention, stated because both appear in the literature: `diff = pred − ref` (so a POSITIVE bias
     means the estimator over-reads), `mean = (pred + ref) / 2` on the x-axis, and the limits of
     agreement are bias ± 1.96·SD of the differences, using the SAMPLE SD (n−1). Non-finite pairs are
     dropped, not zero-filled. Fewer than two usable pairs ⇒ null: one pair has no SD, and a limit of
     agreement computed from it would be a fabricated interval. */
  /* `+null === 0` AND `isFinite(0) === true`. The original guard here was `var p = +pred[i]; if
     (!isFinite(p)) continue;`, which therefore admitted `null`, `''` and `[]` as a measured
     **0 br/min** — an apnoeic epoch invented out of a missing one, in the exact place the code was
     trying to reject missing data. `undefined` and `NaN` were caught, so it read as a working filter.
     It has not bitten the shipped figure only because the pool it is handed upstream is already
     cleaned; that is luck, not a guard. Verified on this corpus: 73 null epochs, which as zeros move
     the bias from -0.419 to -0.772 and the limits of agreement from +4.17/-5.00 to +6.10/-7.64.
     `num()` maps anything that is not a real number (or a numeric string) to NaN, so the finiteness
     test means what it says. */
  function num(v) {
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && v.trim() !== '') return +v;
    return NaN;
  }

  function blandAltman(pred, ref) {
    if (!pred || !ref) return null;
    var n = Math.min(pred.length, ref.length),
      pts = [],
      d = [];
    for (var i = 0; i < n; i++) {
      var p = num(pred[i]),
        r = num(ref[i]);
      if (!isFinite(p) || !isFinite(r)) continue;
      pts.push({ mean: (p + r) / 2, diff: p - r });
      d.push(p - r);
    }
    if (d.length < 2) return null;
    var sum = 0;
    for (i = 0; i < d.length; i++) sum += d[i];
    var bias = sum / d.length,
      ss = 0;
    for (i = 0; i < d.length; i++) ss += (d[i] - bias) * (d[i] - bias);
    var sd = Math.sqrt(ss / (d.length - 1)); // sample SD — these are a sample of nights, not the population
    return {
      points: pts,
      n: d.length,
      bias: bias,
      sd: sd,
      upper: bias + 1.96 * sd,
      lower: bias - 1.96 * sd,
      prop: proportionalBias(pts)
    };
  }

  /* PROPORTIONAL BIAS — the flat bias ± 1.96·SD above is only valid while the difference does NOT
     depend on the magnitude, and on this corpus it does, hard.

     Measured on the 7-night ACC↔CPAP set (3665 epochs): the regression of difference on mean has
     slope −0.891 (t = −49.4), so the fitted bias runs from +5.41 br/min at a mean of 10 to −7.07 at
     24 — a swing wider than the entire ±4.6 br/min limits of agreement it was being reported inside.
     Drawing two horizontal lines across that is not a summary of the data, it is a different dataset.
     Bland & Altman say so themselves (Stat Methods Med Res 1999;8:135-160, §3.2 and §5.3): when the
     difference varies with the magnitude, regress the difference on the mean and take the limits about
     the REGRESSION LINE, not about a single mean.

     Two regressions, both published, because the second decides which form of the first is honest:
       · difference on mean          → the tilt itself (slope, intercept, t)
       · |residual| on mean          → whether the SCATTER also grows with magnitude (§5.3)
     If the scatter is flat, the limits are `fit ± 1.96·residSd`. If it grows, §5.3's form is
     `fit ± 2.46·(fitted mean absolute residual)`, where 2.46 = 1.96·sqrt(π/2) converts a mean absolute
     deviation into an SD under normality. `bandAt()` picks between them on the heteroscedasticity t,
     and PUBLISHES which it used — a limit whose construction the reader cannot see is not a limit.

     Note what this does NOT do: it does not say the estimator is at fault. A negative slope arises
     both from an estimator that compresses the range and from a reference noisier than the estimate,
     and the two are not separable from this plot alone. It reports the geometry; the attribution needs
     the reference's own noise floor beside it. */
  function proportionalBias(pts) {
    var n = pts.length;
    if (n < 3) return null; // 2 points fit a line exactly; its slope is not a measurement
    var means = pts.map(function (p) {
      return p.mean;
    });
    var noTilt = allSame(
      pts.map(function (p) {
        return p.diff;
      })
    );
    if (allSame(means)) return null;
    var i,
      sm = 0,
      sd_ = 0;
    for (i = 0; i < n; i++) {
      sm += pts[i].mean;
      sd_ += pts[i].diff;
    }
    var mm = sm / n,
      md = sd_ / n,
      sxx = 0,
      sxy = 0,
      syy = 0;
    for (i = 0; i < n; i++) {
      var dx = pts[i].mean - mm,
        dy = pts[i].diff - md;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }
    if (!(sxx > 0)) return null; // every epoch at one magnitude — no slope is identifiable
    var slope = sxy / sxx,
      intercept = md - slope * mm,
      r = syy > 0 && !noTilt ? sxy / Math.sqrt(sxx * syy) : null; // no spread in the differences — undefined, not 0
    var rss = 0,
      absr = [],
      j;
    for (i = 0; i < n; i++) {
      var res = pts[i].diff - (slope * pts[i].mean + intercept);
      rss += res * res;
      absr.push(Math.abs(res));
    }
    var residSd = Math.sqrt(rss / (n - 2)),
      se = residSd / Math.sqrt(sxx),
      t = se > 0 && !noTilt ? slope / se : null;
    // §5.3 — does the SCATTER grow with magnitude? Regress |residual| on mean.
    var sa = 0;
    for (j = 0; j < n; j++) sa += absr[j];
    var ma = sa / n,
      hxy = 0,
      hss = 0;
    for (j = 0; j < n; j++) hxy += (pts[j].mean - mm) * (absr[j] - ma);
    var hSlope = hxy / sxx,
      hIntercept = ma - hSlope * mm;
    for (j = 0; j < n; j++) {
      var hres = absr[j] - (hSlope * pts[j].mean + hIntercept);
      hss += hres * hres;
    }
    var hSe = Math.sqrt(hss / (n - 2)) / Math.sqrt(sxx),
      hT = hSe > 0 && !noTilt ? hSlope / hSe : null;
    /* THE §5.3 VARYING BAND IS ONLY USABLE WHILE ITS OWN FITTED LINE STAYS POSITIVE, AND HERE IT DOES
       NOT. A significant heteroscedasticity t is not sufficient: `c + e·m` is a straight line fitted to
       |residual|, and nothing constrains it to be positive over the observed range. On this corpus
       t = 45.8 — overwhelmingly "significant" — yet the fitted mean-absolute-residual crosses zero
       around 11 br/min, so the band computed from it is ZERO WIDTH at a mean of 10 and ±12.2 at 24.
       Reported as limits of agreement, that would claim perfect agreement at low rates: a fabricated
       interval, and a worse lie than the flat band it replaces.
       So the varying form is used only when its fitted line is strictly positive across the observed
       means, and the REASON is published either way. Refusing to draw a band we cannot justify is the
       same rule as returning null rather than a `new Date()`. */
    var lowM = pts[0].mean,
      highM = pts[0].mean;
    for (j = 1; j < n; j++) {
      if (pts[j].mean < lowM) lowM = pts[j].mean;
      if (pts[j].mean > highM) highM = pts[j].mean;
    }
    var edgeLo = hSlope * lowM + hIntercept,
      edgeHi = hSlope * highM + hIntercept,
      positive = edgeLo > 0 && edgeHi > 0,
      varying = hT != null && Math.abs(hT) > 2 && positive,
      bandForm =
        hT == null
          ? 'constant · whether the scatter varies with magnitude is not determined'
          : Math.abs(hT) <= 2
            ? 'constant · scatter does not vary with magnitude'
            : positive
              ? 'varying · Bland–Altman 1999 §5.3'
              : 'constant · §5.3 refused, its fitted |residual| line is not positive over the observed range';
    return {
      slope: slope,
      intercept: intercept,
      r: r,
      t: t,
      residSd: residSd,
      het: { slope: hSlope, intercept: hIntercept, t: hT },
      varying: varying,
      bandForm: bandForm,
      hetEdges: { lo: edgeLo, hi: edgeHi },
      // 1.96·sqrt(pi/2) — mean absolute deviation to SD under normality (Bland & Altman 1999 §5.3)
      K: 2.46,
      bandAt: function (m) {
        var fit = slope * m + intercept,
          half = varying ? 2.46 * (hSlope * m + hIntercept) : 1.96 * residSd;
        return { fit: fit, upper: fit + half, lower: fit - half, varying: varying, form: bandForm };
      }
    };
  }

  /* STRUCTURAL EXCLUSION — an epoch the estimator CANNOT represent is not a disagreement.
     `motiondex-dsp.js` searches RR_F_LO..RR_F_HI = 0.1..0.6 Hz, i.e. 6..36 br/min. A reference epoch
     outside that band cannot be matched at any accuracy, so scoring it measures the search band and
     not the estimator. This corpus has 16 such epochs, the reference reaching 45.5 br/min against an
     estimate that never exceeds 21.3 — sustained 45 br/min over a 30 s epoch is a CPAP flow artefact
     (leak, cough, arousal), not respiration.

     The exclusion is STRUCTURAL and needs no clinical threshold: it is the estimator's own declared
     band, read from its own constants. It is counted and returned, never silently dropped — and the
     caller is expected to publish both figures, because "we removed the inconvenient points" and "we
     removed the points our method does not claim to cover" look identical in a result table and are
     not the same act. */
  function refInBand(pred, ref, loBrpm, hiBrpm) {
    /* `isFinite(Infinity) === false`, so an earlier draft's `isFinite(hiBrpm) ? hiBrpm : 36` turned an
       explicit "no upper bound" into the 6..36 default and reported an uncapped figure computed on a
       capped set — the sensitivity row for cap=Infinity came back n=3651 instead of 3665. A bound of
       ±Infinity is a MEANINGFUL argument here (it is how the caller asks for no filtering at all), so
       the test must be "did you give me a number", not "is that number finite". */
    var lo = typeof loBrpm === 'number' && !isNaN(loBrpm) ? loBrpm : 6,
      hi = typeof hiBrpm === 'number' && !isNaN(hiBrpm) ? hiBrpm : 36,
      kp = [],
      kr = [],
      dropped = 0,
      nonFinite = 0,
      n = Math.min((pred || []).length, (ref || []).length);
    for (var i = 0; i < n; i++) {
      var p = num(pred[i]),
        r = num(ref[i]);
      if (!isFinite(p) || !isFinite(r)) {
        nonFinite++;
        continue;
      }
      if (r < lo || r > hi) {
        dropped++;
        continue;
      }
      kp.push(p);
      kr.push(r);
    }
    return { pred: kp, ref: kr, dropped: dropped, nonFinite: nonFinite, lo: lo, hi: hi, n: kp.length };
  }

  /* SENSITIVITY, NOT A CHOSEN CUTOFF. On this corpus 40 epochs (1.1 %) with a reference above
     25 br/min move r from +0.420 to +0.709 and the proportional slope from −0.891 to −0.332. A single
     headline computed at one cap hides that entirely — and picking the cap that flatters the result is
     exactly the tuning the guardrails forbid. So report the curve and let the reader see the
     dependence. Caps are applied to the REFERENCE only; the estimate is never filtered, since
     filtering the thing under test is how a method is made to look good. */
  function agreementSensitivity(pred, ref, caps) {
    var out = [],
      list = caps && caps.length ? caps : [Infinity, 36, 30, 25];
    for (var c = 0; c < list.length; c++) {
      var cap = list[c],
        b = refInBand(pred, ref, -Infinity, cap),
        ba = blandAltman(b.pred, b.ref);
      if (!ba) continue;
      var n = b.n,
        i,
        sp = 0,
        sr = 0;
      for (i = 0; i < n; i++) {
        sp += b.pred[i];
        sr += b.ref[i];
      }
      var mp = sp / n,
        mr = sr / n,
        vp = 0,
        vr = 0,
        cv = 0,
        ae = 0;
      for (i = 0; i < n; i++) {
        var dp = b.pred[i] - mp,
          dr = b.ref[i] - mr;
        vp += dp * dp;
        vr += dr * dr;
        cv += dp * dr;
        ae += Math.abs(b.pred[i] - b.ref[i]);
      }
      out.push({
        cap: cap,
        n: n,
        dropped: b.dropped,
        // §∅ — no variance leaves r undefined, and a refused fit leaves no slope; 0 would claim a result
        r: vp > 0 && vr > 0 ? cv / Math.sqrt(vp * vr) : null,
        sdPred: Math.sqrt(vp / (n - 1)),
        sdRef: Math.sqrt(vr / (n - 1)),
        mae: ae / n,
        slope: ba.prop ? ba.prop.slope : null
      });
    }
    return out;
  }

  /* THE BASELINE A HEADLINE MUST BEAT. `MAE 0.95 br/min` reads like precision; on this corpus a
     CONSTANT 16.3 br/min scores 1.39, so the estimator's whole skill over guessing is 31 % of MAE and
     9 % of RMSE (2.377 vs 2.605). Publishing the MAE without this beside it lets a reader credit the
     spectral machinery for the fact that people mostly breathe at about 16. The constant is the
     reference's own median, which is the strongest trivial predictor available and therefore the
     honest one to lose to. */
  function trivialBaseline(pred, ref) {
    var b = refInBand(pred, ref, -Infinity, Infinity),
      n = b.n;
    if (!n) return null;
    var srt = b.ref.slice().sort(function (x, y) {
        return x - y;
      }),
      med = n % 2 ? srt[(n - 1) / 2] : (srt[n / 2 - 1] + srt[n / 2]) / 2;
    var ae = 0,
      se = 0,
      bae = 0,
      bse = 0;
    for (var i = 0; i < n; i++) {
      var e = b.pred[i] - b.ref[i],
        g = med - b.ref[i];
      ae += Math.abs(e);
      se += e * e;
      bae += Math.abs(g);
      bse += g * g;
    }
    var mae = ae / n,
      rmse = Math.sqrt(se / n),
      cMae = bae / n,
      cRmse = Math.sqrt(bse / n);
    return {
      n: n,
      constant: med,
      mae: mae,
      rmse: rmse,
      constMae: cMae,
      constRmse: cRmse,
      skillMae: cMae > 0 ? (cMae - mae) / cMae : null, // a constant with no error leaves no skill to measure
      skillRmse: cRmse > 0 ? (cRmse - rmse) / cRmse : null
    };
  }

  /* The two agreement captions, built here so a leg can read the words. A null is named, because
     `Math.abs(null).toFixed(2)` prints a confident "0.00". One minus glyph, never a hyphen. */
  function figText(v, digits) {
    if (v == null || !isFinite(v)) return 'not identifiable';
    return (v < 0 ? '\u2212' : '') + Math.abs(v).toFixed(digits);
  }
  function proportionalCaption(pb) {
    return 'proportional bias: slope ' + figText(pb.slope, 2) + ' br/min per br/min (t ' + figText(pb.t, 2) + ', r ' + figText(pb.r, 2) + ') \u2014 limits follow the fit';
  }
  /* Is this night on the drift model? `null` when there is no model to compare with (§∅): "off-model"
     is a finding about the night, and no comparison was made. */
  function onDriftModel(off, pred, tolSec) {
    if (pred == null || !isFinite(pred) || off == null || !isFinite(off)) return null;
    return Math.abs(off - pred) < tolSec;
  }
  function driftPlotCaption(pts) {
    var on = 0,
      off = 0,
      untested = 0;
    for (var i = 0; i < pts.length; i++) {
      if (pts[i].onModel == null) untested++;
      else if (pts[i].onModel) on++;
      else off++;
    }
    if (untested === pts.length) return 'no drift model \u00b7 ' + untested + ' locked night(s) not compared';
    return on + ' on-model (|\u0394| < 5 s) \u00b7 ' + off + ' off-model, clamped to the axis' + (untested ? ' \u00b7 ' + untested + ' not compared' : '');
  }
  function sensitivityCaption(sens) {
    var s0 = sens[0],
      sN = sens[sens.length - 1];
    return (
      'reference cap ' +
      sN.cap +
      ' br/min drops ' +
      sN.dropped +
      ' epoch(s) (' +
      ((100 * sN.dropped) / (s0.n || 1)).toFixed(1) +
      '%) and moves r ' +
      figText(s0.r, 3) +
      ' \u2192 ' +
      figText(sN.r, 3) +
      ', slope ' +
      figText(s0.slope, 2) +
      ' \u2192 ' +
      figText(sN.slope, 2)
    );
  }
  function skillCaption(base) {
    var pct = function (v) {
      return v == null ? 'not measurable (the constant has no error)' : figText(100 * v, 0) + '%';
    };
    return (
      'a CONSTANT ' +
      base.constant.toFixed(1) +
      ' br/min scores MAE ' +
      base.constMae.toFixed(2) +
      ' vs the estimator\u2019s ' +
      base.mae.toFixed(2) +
      ' \u2014 skill over guessing ' +
      pct(base.skillMae) +
      ' MAE, ' +
      pct(base.skillRmse) +
      ' RMSE'
    );
  }

  global.RespAccAnalysis = {
    sensitivityCaption: sensitivityCaption,
    skillCaption: skillCaption,
    sessionStamp: sessionStamp,
    sessionStampMs: sessionStampMs,
    mkTMs: mkTMs,
    edfHeaderMs: edfHeaderMs,
    num: num,
    blandAltman: blandAltman,
    proportionalBias: proportionalBias,
    refInBand: refInBand,
    agreementSensitivity: agreementSensitivity,
    trivialBaseline: trivialBaseline,
    readEDF: readEDF,
    readAnnotations: readAnnotations,
    detectBreaths: detectBreaths,
    referenceEpochs: referenceEpochs,
    recoverOffset: recoverOffset,
    fitDrift: fitDrift,
    toGrid: toGrid,
    toGridAt: toGridAt,
    rowTimeSec: rowTimeSec,
    nativeHz: nativeHz,
    respChannel: respChannel,
    flowChannel: flowChannel,
    dominantProjection: dominantProjection,
    agreement: agreement,
    pearson: pearson,
    bootstrapCI: bootstrapCI,
    looBias: looBias,
    proportionalCaption: proportionalCaption,
    onDriftModel: onDriftModel,
    driftPlotCaption: driftPlotCaption,
    coverageCurve: coverageCurve,
    median: median,
    butterSOS: butterSOS,
    filtfilt: filtfilt,
    _const: { FS_REF: FS_REF, EPOCH: EPOCH, WIN: WIN, FSC: FSC, GRID_GAP_PERIODS: GRID_GAP_PERIODS, GRID_SMEAR_SEC: GRID_SMEAR_SEC }
  };
})(typeof window !== 'undefined' ? window : this);
