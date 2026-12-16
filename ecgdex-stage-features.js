/*
 * ecgdex-stage-features.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * ECGDex — the feature blocks of the stage formula. `window.ECGFEAT`.
 *
 * ── A PORT, NOT A DESIGN ─────────────────────────────────────────────────────
 * A beat series and a chest effort series in, 357 columns per 30 s epoch out, in
 * the order of the `names` that `ecgLineInputs` returns. The arithmetic is a port
 * of the code that FIT the coefficients a separate model file holds, so every
 * column here must reproduce the number the fit saw. This file therefore invents
 * nothing: a change to any constant or to any order of operations below makes
 * those coefficients describe a different quantity, and that is a silent error
 * rather than a failing test.
 *
 * THE SOURCE IS NOT IN THIS REPOSITORY, so this file carries no `@port-from`
 * declaration and `tools/port-parity.mjs` reads nothing about it. The pin is the
 * committed vector instead: `tests/vectors/ecgdex-stage-features.json` holds the
 * fitting code's own output over a seeded synthetic night, and the parity group
 * in `tests/dex-tests.js` holds all 57,120 cells against it. 272 of the 357
 * columns match cell for cell within 1e-6 relative and are absent in exactly
 * the 494 places the file is absent. The 85 windowed effort columns carry ONE
 * declared exception: the vector holds them under the old window rule, which
 * filled an absent sample with a 0, so on a night with absent belt they differ
 * by the 392 cells the current rule refuses and by the re-normalisation those
 * refusals move. The group holds them to the one affine map that is allowed.
 * Regenerating that vector from this port would compare the port with itself.
 *
 * ── WHAT THIS FILE IS NOT ────────────────────────────────────────────────────
 * It is not the stager. `ecgdex-stager.js` holds the built-in network, which is
 * the stage answer of ECGDex since 2026-12-10. This file makes the feature blocks
 * that the network reads. It reads no label, decides no stage, and surfaces no
 * number.
 *
 * ── FIVE COLUMNS ARE NEVER MEASURED, ON PURPOSE ──────────────────────────────
 * `resp.coh.nn@300s` and its four context columns (341 to 345) are absent on
 * every night. The fit's effort cache was built WITHOUT the beat series, so that
 * coupling column was absent on every night the coefficients were fitted on.
 * `ecgLineInputs` reproduces it by handing the effort block no beats. Computing
 * the coupling here would feed the formula a value it never saw, which no test
 * downstream could see.
 *
 * ── TWO `time_of_night` COLUMNS, 260 AND 356 ─────────────────────────────────
 * Both are the epoch index divided by the number of epochs, so column 356
 * repeats column 260. That is how the fit read two caches side by side, and the
 * model holds a coefficient for each. The repeat is load-bearing, not a defect.
 *
 * ── EVERY COLUMN IS FREE OF THE SIGNAL'S UNIT ────────────────────────────────
 * Each block column is scaled by the NIGHT's own median and quartile range, and
 * the context columns reach 30 epochs to each side. So the blocks need the whole
 * night, and the unit of a series never reaches a column. A night multiplied by
 * any constant gives the same row.
 *
 * ── ABSENCE (§∅) ─────────────────────────────────────────────────────────────
 * NaN is "not measured" throughout, and it is the ONE absent value this layer
 * speaks: a night without the beat series carries NaN in columns 0 to 259, and a
 * night without the effort series carries NaN in columns 261 to 355 — never a 0.
 * A measured 0 is a legal value in every one of these columns, so the tests read
 * finiteness and never truthiness. The conversion of NaN to the suite's `null`
 * happens one layer out, where the contract is JSON.
 *
 * ── ONE ABSENT SAMPLE REFUSES THE EFFORT WINDOW ───────────────────────────
 * An effort window is published only when every sample in it was measured. The
 * block used to accept a window of at least half real samples and turn each
 * absent sample into a 0 before the periodogram, which reads as a flat belt and
 * not an absent one (row
 * `2026-12-06-ecgdex-effort-block-fills-absent-samples-with-zero`). The share a
 * refused window held rides out beside the columns, in the `coverage` field of
 * `respExtract`, `nightFeatures` and `ecgLineInputs`: `finFrac` for a published
 * window and `absentFrac` for a refused one. An epoch the block never windowed
 * keeps NaN in both, because it measured no share at all.
 */

(function (root) {
  'use strict';

  const EPOCH_S = 30;

  /* ── small numeric helpers (NaN-aware: a NaN is a missing value, never a number) ─────────────────── */
  const finite = (a) => a.filter(Number.isFinite);

  function mean(a) {
    let s = 0;
    for (const v of a) s += v;
    return a.length ? s / a.length : NaN;
  }

  function std(a) {
    if (a.length < 2) return NaN;
    const m = mean(a);
    let s = 0;
    for (const v of a) s += (v - m) ** 2;
    return Math.sqrt(s / a.length);
  }

  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    const p = (sorted.length - 1) * q,
      i = Math.floor(p);
    return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (p - i);
  }

  function slope(a) {
    const n = a.length;
    if (n < 3) return NaN;
    let sx = 0,
      sy = 0,
      sxy = 0,
      sxx = 0;
    for (let i = 0; i < n; i++) {
      sx += i;
      sy += a[i];
      sxy += i * a[i];
      sxx += i * i;
    }
    return (n * sxy - sx * sy) / (n * sxx - sx * sx);
  }

  /* ── beat-series helpers for the ecg-hrv block (v28e) ──────────────────────────────────────────── */
  const ECG_SCALES = [30, 75, 150];

  // half-windows (s): 1, 2.5, 5 min — 2.5 min is the shortest LF window (Task Force 1996)

  /* A beat-timed value series (`bt` s, `bv`) linearly interpolated onto a 2 Hz grid over [a, b). Null when under 64
   samples would carry a value. Gaps between usable beats are bridged: coverage already gates the window. */
  function resample2Hz(bt, bv, a, b) {
    if (bt.length < 2) return null;
    const m = Math.floor((b - a) * 2),
      out = [];
    let j = 0;
    for (let k = 0; k < m; k++) {
      const x = a + k / 2;
      if (x < bt[0] || x > bt[bt.length - 1]) continue;
      while (j < bt.length - 2 && bt[j + 1] < x) j++;
      const f = (x - bt[j]) / (bt[j + 1] - bt[j] || 1),
        v = bv[j] + f * (bv[j + 1] - bv[j]);
      if (Number.isFinite(v)) out.push(v);
    }
    return out.length >= 64 ? Float64Array.from(out) : null;
  }

  function hannDetrended(a) {
    const n = a.length,
      b = slope(a),
      m0 = mean(a) - (b * (n - 1)) / 2,
      x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = (a[i] - (m0 + b * i)) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
    return x;
  }

  // one cos/sin table per length: cos(2πki/n) = C[(k·i) mod n], exact, and ~40× cheaper than a trig call per term
  const _trig = new Map();

  function trig(n) {
    let T = _trig.get(n);
    if (!T) {
      T = { c: new Float64Array(n), s: new Float64Array(n) };
      for (let j = 0; j < n; j++) {
        T.c[j] = Math.cos((2 * Math.PI * j) / n);
        T.s[j] = Math.sin((2 * Math.PI * j) / n);
      }
      _trig.set(n, T);
    }
    return T;
  }

  function dftBin(x, k) {
    const n = x.length,
      T = trig(n);
    let re = 0,
      im = 0,
      j = 0;
    for (let i = 0; i < n; i++) {
      re += x[i] * T.c[j];
      im -= x[i] * T.s[j];
      j += k;
      if (j >= n) j -= n;
    }
    return [re, im];
  }

  /* bandPower's estimate (detrend + Hann, log power over the band's bins) on the table DFT. Band edges in cycles per
   sample, as bandPower takes them. */
  function bandPowerT(a, lo, hi) {
    const n = a.length;
    if (n < 64) return NaN;
    const x = hannDetrended(a);
    let p = 0;
    for (let k = Math.ceil(lo * n); k < hi * n && k <= n / 2; k++) {
      const [re, im] = dftBin(x, k);
      p += re * re + im * im;
    }
    return Math.log(p + 1e-6);
  }

  /* The frequency (Hz) of the largest spectral bin of a 2 Hz series inside [lo, hi] Hz: respiratory rate from HRV or EDR. */
  function peakHz(a, lo, hi) {
    const n = a.length,
      x = hannDetrended(a);
    let best = -1,
      bk = -1;
    for (let k = Math.ceil((lo / 2) * n); k <= Math.floor((hi / 2) * n) && k <= n / 2; k++) {
      const [re, im] = dftBin(x, k),
        p = re * re + im * im;
      if (p > best) {
        best = p;
        bk = k;
      }
    }
    return bk < 0 ? NaN : (bk / n) * 2;
  }

  /* Magnitude-squared coherence of two 2 Hz series, Welch 64 s segments at 50 % overlap, averaged over [lo, hi] Hz.
   The high-frequency cardiopulmonary coupling of Thomas et al. 2005 (Sleep 28:1151): NN against ECG-derived respiration. */
  function coherence(x, y, lo, hi) {
    const L = 128,
      n = Math.min(x.length, y.length);
    if (n < 2 * L) return NaN; // under 3 segments, coherence is 1 by construction
    const k0 = Math.ceil((lo / 2) * L),
      k1 = Math.floor((hi / 2) * L),
      sxx = new Float64Array(k1 + 1),
      syy = new Float64Array(k1 + 1),
      sre = new Float64Array(k1 + 1),
      sim = new Float64Array(k1 + 1);
    for (let s0 = 0; s0 + L <= n; s0 += L / 2) {
      const xs = hannDetrended(x.subarray(s0, s0 + L)),
        ys = hannDetrended(y.subarray(s0, s0 + L));
      for (let k = k0; k <= k1; k++) {
        const [a, b] = dftBin(xs, k),
          [c, d] = dftBin(ys, k);
        sxx[k] += a * a + b * b;
        syy[k] += c * c + d * d;
        sre[k] += a * c + b * d;
        sim[k] += b * c - a * d;
      }
    }
    let acc = 0,
      m = 0;
    for (let k = k0; k <= k1; k++) {
      const den = sxx[k] * syy[k];
      if (den > 0) {
        acc += (sre[k] * sre[k] + sim[k] * sim[k]) / den;
        m++;
      }
    }
    return m ? acc / m : NaN;
  }

  /* Short-term detrended fluctuation exponent α1 over box sizes 4–16 beats (Peng 1995). Under 50 beats: NaN. */
  function dfaAlpha1(nn) {
    const N = nn.length;
    if (N < 50) return NaN;
    const mu = mean(nn),
      y = new Float64Array(N);
    let acc = 0;
    for (let i = 0; i < N; i++) y[i] = acc += nn[i] - mu;
    const lx = [],
      ly = [];
    for (let s = 4; s <= 16; s++) {
      const boxes = Math.floor(N / s);
      let f = 0;
      for (let bx = 0; bx < boxes; bx++) {
        const seg = y.subarray(bx * s, bx * s + s),
          b = slope(seg),
          m0 = mean(seg) - (b * (s - 1)) / 2;
        for (let i = 0; i < s; i++) f += (seg[i] - (m0 + b * i)) ** 2;
      }
      lx.push(Math.log(s));
      ly.push(Math.log(Math.sqrt(f / (boxes * s)) + 1e-9));
    }
    const mx = mean(lx),
      my = mean(ly);
    let num = 0,
      den = 0;
    for (let i = 0; i < lx.length; i++) {
      num += (lx[i] - mx) * (ly[i] - my);
      den += (lx[i] - mx) ** 2;
    }
    return num / den;
  }

  /* The ecg-hrv columns (v28e), memoised per beat series so ecg-delta reads them without a second pass. */
  const _hrvMemo = new WeakMap();

  const ECG_DELTA_BASES = ['meanNN@60s', 'lnrmssd@60s', 'lnHF@150s', 'lnLF-HF@150s', 'dfa.a1@300s'];

  function ecgHrv(night) {
    const s = night.signals.ecg;
    if (!s) return null;
    const n = night.nEpochs,
      names = [],
      cols = [];
    const add = (nm) => {
      names.push('ecg.' + nm);
      const c = new Float64Array(n).fill(NaN);
      cols.push(c);
      return c;
    };
    const t = s.t || new Float64Array(0),
      nn = s.nn || new Float64Array(0),
      ok = s.ok || new Uint8Array(0),
      amp = s.amp || new Float64Array(0);
    for (const h of ECG_SCALES) {
      const w = 2 * h,
        spec = h >= 75;
      const c = {
        cov: add(`coverage@${w}s`),
        mnn: add(`meanNN@${w}s`),
        sdnn: add(`sdnn@${w}s`),
        rmssd: add(`lnrmssd@${w}s`),
        pnn: add(`pnn50@${w}s`),
        ...(spec
          ? {
              lf: add(`lnLF@${w}s`),
              hf: add(`lnHF@${w}s`),
              lfhf: add(`lnLF-HF@${w}s`),
              hfpk: add(`hfPeakHz@${w}s`),
              edr: add(`edr.lnpow.1-.5Hz@${w}s`),
              edrpk: add(`edr.peakHz@${w}s`),
              coh: add(`cpc.hfCoh@${w}s`)
            }
          : {}),
        ...(h === 150 ? { vlf: add(`lnVLF@${w}s`), dfa: add(`dfa.a1@${w}s`) } : {})
      };
      let lo = 0;
      for (let i = 0; i < n; i++) {
        const ctr = i * EPOCH_S + EPOCH_S / 2,
          a = ctr - h,
          b = ctr + h;
        while (lo < t.length && t[lo] < a) lo++;
        const bt = [],
          bn = [],
          ba = [];
        let covered = 0;
        for (let j = lo; j < t.length && t[j] < b; j++) {
          if (!ok[j] || !(nn[j] >= 300 && nn[j] <= 2000)) continue;
          bt.push(t[j]);
          bn.push(nn[j]);
          ba.push(amp[j]);
          covered += nn[j] / 1000;
        }
        c.cov[i] = Math.min(1, covered / w);
        if (covered < h || bn.length < 8) continue; // under half the window measured: not a value
        c.mnn[i] = mean(bn);
        c.sdnn[i] = std(bn);
        let ss = 0,
          m = 0,
          p50 = 0;
        for (let j = 1; j < bn.length; j++) {
          if (bt[j] - bt[j - 1] > 2.5) continue; // successive only across a real neighbour, not a dropped stretch
          const d = bn[j] - bn[j - 1];
          ss += d * d;
          m++;
          if (Math.abs(d) > 50) p50++;
        }
        if (m) {
          c.rmssd[i] = Math.log(Math.sqrt(ss / m) + 1e-3);
          c.pnn[i] = p50 / m;
        }
        if (!spec) continue;
        const tach = resample2Hz(bt, bn, a, b),
          ra = resample2Hz(bt, ba, a, b);
        if (!tach) continue;
        // bandPower works in cycles per SAMPLE: a 2 Hz series halves every band edge
        c.lf[i] = bandPowerT(tach, 0.04 / 2, 0.15 / 2);
        c.hf[i] = bandPowerT(tach, 0.15 / 2, 0.4 / 2);
        c.lfhf[i] = c.lf[i] - c.hf[i];
        c.hfpk[i] = peakHz(tach, 0.1, 0.5);
        if (ra) {
          c.edr[i] = bandPowerT(ra, 0.1 / 2, 0.5 / 2);
          c.edrpk[i] = peakHz(ra, 0.1, 0.5);
          c.coh[i] = coherence(tach, ra, 0.1, 0.4);
        }
        if (h === 150) {
          c.vlf[i] = bandPowerT(tach, 0.0033 / 2, 0.04 / 2);
          c.dfa[i] = dfaAlpha1(bn);
        }
      }
    }
    return { names, cols };
  }

  function finFrac(w) {
    let k = 0;
    for (const v of w) if (Number.isFinite(v)) k++;
    return w.length ? k / w.length : NaN;
  }

  function meanFin(w) {
    let s = 0,
      k = 0;
    for (const v of w)
      if (Number.isFinite(v)) {
        s += v;
        k++;
      }
    return k ? s / k : NaN;
  }

  /* autocorrelation at `lag` over the pairs where both samples were measured */
  function acfLag(w, lag) {
    const m = meanFin(w);
    let num = 0,
      den = 0,
      q = 0;
    for (let i = 0; i < w.length; i++) if (Number.isFinite(w[i])) den += (w[i] - m) ** 2;
    for (let i = lag; i < w.length; i++)
      if (Number.isFinite(w[i]) && Number.isFinite(w[i - lag])) {
        num += (w[i] - m) * (w[i - lag] - m);
        q++;
      }
    return den > 0 && q > w.length / 2 ? num / den : NaN;
  }

  /* ── resp + posture: BREATHING and BODY POSITION (v35, brief §35) ───────────────────────────────────
   `resp` takes ANY effort-like series (PSG thorax belt 10–32 Hz, airflow, a chest accelerometer's breathing projection,
   CPAP mask flow): it is decimated to 2 Hz, high-passed (10 s running mean removed) and z-scored per night, so units
   never matter; only breath timing, regularity and relative amplitude survive. Windows 2.5 and 5 min as for ECG.
   Coupling with the heart uses night.signals.ecg (the beat series buildOne attaches when an ECG block is requested).
   `posture` takes a position series: a PSG position CODE (kind 'code': any change is a turn) or an accelerometer
   ANGLE in degrees (kind 'angle': a change > 30° within 5 s is a turn). Absent input → NaN columns, never zeros. */
  function to2Hz(s, fs) {
    const step = fs / 2,
      n = Math.floor(s.length / step),
      out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let a = 0,
        q = 0;
      const lo = Math.floor(i * step),
        hi = Math.floor((i + 1) * step);
      for (let j = lo; j < hi; j++)
        if (Number.isFinite(s[j])) {
          a += s[j];
          q++;
        }
      out[i] = q >= (hi - lo) / 2 ? a / q : NaN;
    }
    return out;
  }

  function runningMean(x, w) {
    const n = x.length,
      out = new Float64Array(n),
      h = Math.floor(w / 2);
    let s = 0,
      q = 0;
    const fin = (v) => Number.isFinite(v);
    for (let i = 0; i < Math.min(n, h); i++)
      if (fin(x[i])) {
        s += x[i];
        q++;
      }
    for (let i = 0; i < n; i++) {
      const add = i + h,
        drop = i - h - 1;
      if (add < n && fin(x[add])) {
        s += x[add];
        q++;
      }
      if (drop >= 0 && fin(x[drop])) {
        s -= x[drop];
        q--;
      }
      out[i] = q ? s / q : NaN;
    }
    return out;
  }

  /* breaths on a 2 Hz band-passed signal: upward zero crossings at least 1.5 s apart → interval (s) and amplitude (z) */
  function breaths(w) {
    const t = [],
      amp = [];
    let last = -Infinity,
      pk = -Infinity,
      tr = Infinity;
    for (let i = 1; i < w.length; i++) {
      if (!Number.isFinite(w[i]) || !Number.isFinite(w[i - 1])) continue;
      pk = Math.max(pk, w[i]);
      tr = Math.min(tr, w[i]);
      if (w[i - 1] < 0 && w[i] >= 0 && i - last >= 3) {
        if (last > -Infinity) {
          t.push((i - last) / 2);
          amp.push(pk - tr);
        }
        last = i;
        pk = w[i];
        tr = w[i];
      }
    }
    return { t, amp };
  }

  const cv = (a) => (a.length >= 4 && mean(a) > 0 ? std(a) / mean(a) : NaN);

  /* The two effort window half-widths, in seconds: 150 s and 300 s of signal per epoch. */
  const RESP_WINS = [75, 150];
  const DROP_WIN_S = 600; // the amplitude-drop window, 10 min

  function respExtract(night) {
    const s = night.signals.resp;
    if (!s || !s.data) return null;
    const n = night.nEpochs,
      names = [],
      cols = [],
      add = (nm) => {
        names.push('resp.' + nm);
        const c = new Float64Array(n).fill(NaN);
        cols.push(c);
        return c;
      },
      H = {};
    for (const h of RESP_WINS) {
      const w = 2 * h;
      H[h] = {
        rate: add(`rate@${w}s`),
        bp: add(`lnpow.1-.5Hz@${w}s`),
        pkr: add(`pkratio@${w}s`),
        sent: add(`spent@${w}s`),
        ticv: add(`ti.cv@${w}s`),
        acv: add(`amp.cv@${w}s`),
        tirate: add(`ti.rate@${w}s`),
        lag1: add(`ti.lag1ac@${w}s`),
        coh: h === 150 ? add(`coh.nn@${w}s`) : null
      };
    }
    const ev = add('drops@10m'),
      frac = add('drop.frac@10m');
    /* Built before the two refusals below, so a present but unusable series answers an all-NaN share
       rather than no record at all. A share of 0 would read as a window of pure fill (§∅).
       `finFrac` holds the share of a window the block PUBLISHED, and `absentFrac` the share of a
       window the block refused because a sample in it was not measured. */
    const coverage = { winS: RESP_WINS.map((h) => 2 * h).concat([DROP_WIN_S]), finFrac: {}, absentFrac: {} };
    for (const w of coverage.winS) {
      coverage.finFrac[w] = new Float64Array(n).fill(NaN);
      coverage.absentFrac[w] = new Float64Array(n).fill(NaN);
    }
    if (s.data.length < s.fs * 600) return { names, cols, coverage }; // present but too short: NaN columns, never zeros
    const x2 = to2Hz(s.data, s.fs),
      base = runningMean(x2, 20), // 10 s: removes posture drift and belt wander
      hp = Float64Array.from(x2, (v, i) => v - base[i]),
      f = finite(Array.from(hp)).sort((a, b) => a - b);
    if (f.length < 1200) return { names, cols, coverage };
    const med = quantile(f, 0.5),
      iqr = quantile(f, 0.75) - quantile(f, 0.25) || 1,
      z = Float64Array.from(hp, (v) => (Number.isFinite(v) ? (v - med) / iqr : NaN)),
      sm = runningMean(z, 2); // 1 s smoothing before breath detection
    const beats = night.signals.ecg; // { t, nn, ok, amp } when an ECG block was requested
    for (const h of RESP_WINS) {
      const { rate, bp, pkr, sent, ticv, acv, tirate, lag1, coh } = H[h];
      const covF = coverage.finFrac[2 * h],
        covA = coverage.absentFrac[2 * h];
      for (let i = 0; i < n; i++) {
        const c = i * EPOCH_S + EPOCH_S / 2,
          a = Math.max(0, (c - h) * 2),
          b = Math.min(z.length, (c + h) * 2),
          seg = z.subarray(a, b);
        const fin = finFrac(seg);
        if (b - a < 4 * h) continue; // the window itself runs off the end of the series
        /* §∅ — ONE ABSENT SAMPLE REFUSES THE WINDOW. The block used to accept a window that was half
           absent and replace each absent sample with a 0, which reads as a flat belt and not an
           absent one. The share of a refused window rides out on `absentFrac`, so a reader sees how
           much of it was real rather than only that it is gone (row
           `2026-12-06-ecgdex-effort-block-fills-absent-samples-with-zero`). */
        if (fin < 1) {
          covA[i] = fin;
          continue;
        }
        covF[i] = fin; // the share of this window that was real signal: 1, by the refusal above
        const segF = Float64Array.from(seg); // a copy, because a helper below may detrend in place
        bp[i] = bandPowerT(segF, 0.1 / 2, 0.5 / 2);
        const pk = peakHz(segF, 0.1, 0.5);
        rate[i] = pk * 60;
        // spectral entropy and peak share over 0.05–1 Hz
        const P = periodogram2(segF),
          N = segF.length;
        let tot = 0,
          best = 0,
          H = 0;
        const k0 = Math.ceil((0.05 / 2) * N),
          k1 = Math.min(P.length - 1, Math.floor((1.0 / 2) * N));
        for (let k = k0; k <= k1; k++) {
          tot += P[k];
          if (P[k] > best) best = P[k];
        }
        if (tot > 0) {
          for (let k = k0; k <= k1; k++) if (P[k] > 0) H -= (P[k] / tot) * Math.log(P[k] / tot);
          sent[i] = H / Math.log(k1 - k0 + 1);
          pkr[i] = best / tot;
        }
        const br = breaths(sm.subarray(a, b));
        if (br.t.length >= 6) {
          ticv[i] = cv(br.t);
          acv[i] = cv(br.amp);
          tirate[i] = 60 / mean(br.t);
          lag1[i] = acfLag(Float64Array.from(br.t), 1);
        }
        if (coh && beats) {
          const tach = resample2Hz(Array.from(beats.t), Array.from(beats.nn), c - h, c + h);
          if (tach && tach.length === segF.length) coh[i] = coherence(tach, segF, 0.1, 0.4);
        }
      }
    }
    // amplitude-drop events: ≥ 10 s with the 10 s envelope under half the 10-min median envelope (apnoea/hypopnoea-like)
    const env = runningMean(
      Float64Array.from(z, (v) => Math.abs(v)),
      20
    );
    const dropF = coverage.finFrac[DROP_WIN_S],
      dropA = coverage.absentFrac[DROP_WIN_S];
    for (let i = 0; i < n; i++) {
      const c = i * EPOCH_S + EPOCH_S / 2,
        a = Math.max(0, (c - DROP_WIN_S / 2) * 2),
        b = Math.min(env.length, (c + DROP_WIN_S / 2) * 2),
        seg = env.subarray(a, b);
      /* §∅ — ONE ABSENT SAMPLE REFUSES THE DROP WINDOW, as it refuses an effort window. The loop
         used to publish a window that was half real and count each absent sample as not low, so
         `drop.frac@10m` shrank by the absent share. The share reads off the series `z` and not off
         `env`, because the running mean bridges a short gap with the samples around it (Shrike
         2026-12-05 F1). */
      const fin = finFrac(z.subarray(a, b));
      if (!(fin >= 1)) {
        if (Number.isFinite(fin)) dropA[i] = fin;
        continue;
      }
      dropF[i] = fin;
      const fe = finite(Array.from(seg)).sort((p, q) => p - q);
      const thr = 0.5 * quantile(fe, 0.5);
      let run = 0,
        cnt = 0,
        low = 0;
      for (let j = 0; j < seg.length; j++) {
        const isLow = Number.isFinite(seg[j]) && seg[j] < thr;
        if (isLow) {
          run++;
          low++;
          if (run === 20) cnt++;
        } else run = 0;
      }
      ev[i] = cnt;
      frac[i] = low / seg.length;
    }
    return { names, cols, coverage };
  }

  /* One row per effort window, and a last row for the 10-min drop window: how many epochs it measured, and how much real signal those windows held.
   An absent record answers null, and a window that measured nothing answers null for each share. A block
   that never ran measured no share, so neither case may read as a 0 (§∅). `epochsWithFill` reads 0 on
   every night the rule above windows, because a window with one absent sample is refused and never
   filled. `epochsRefusedAbsent` counts those refusals, and answers null when the block windowed
   nothing at all. */
  function respCoverageSummary(cov) {
    if (!cov || !cov.finFrac || !cov.winS) return null;
    const out = [];
    for (const w of cov.winS) {
      const a = cov.finFrac[w],
        v = a ? finite(Array.from(a)).sort((p, q) => p - q) : [];
      const ab = cov.absentFrac ? cov.absentFrac[w] : null,
        r = ab ? finite(Array.from(ab)).sort((p, q) => p - q) : [];
      let filled = 0;
      for (const x of v) if (x < 1) filled++;
      out.push({
        windowS: w,
        epochsMeasured: v.length,
        epochsWithFill: v.length ? filled : null,
        minFinFrac: v.length ? v[0] : null,
        medianFinFrac: v.length ? quantile(v, 0.5) : null,
        epochsRefusedAbsent: ab && (v.length || r.length) ? r.length : null,
        maxRefusedFinFrac: r.length ? r[r.length - 1] : null
      });
    }
    return out;
  }

  function periodogram2(a) {
    const n = a.length,
      x = hannDetrended(a),
      P = new Float64Array(Math.floor(n / 2) + 1);
    for (let k = 1; k < P.length; k++) {
      const [re, im] = dftBin(x, k);
      P[k] = re * re + im * im;
    }
    return P;
  }

  const BLOCKS = {
    'ecg-hrv': {
      /* v28e (brief §25): the BEAT series an ECG node already produces — ECGDSP.analyze's corrected NN, per-beat SQI and
       R amplitude — so ECGDex's runtime feeds this block the same input the lab trains on. Input:
       `night.signals.ecg = { t, nn, ok, amp }` (beat time s · NN ms · 1 = usable beat · R amplitude, any unit).
       A window under half covered by usable NN is NaN, never a number (§∅). */
      implemented: true,
      input: 'ecg',
      extract(night) {
        const s = night.signals.ecg;
        if (s && _hrvMemo.has(s)) return _hrvMemo.get(s);
        const r = ecgHrv(night);
        if (s) _hrvMemo.set(s, r);
        return r;
      }
    },
    'ecg-delta': {
      /* v28d (brief §26): CHANGE over time, which the context layer only gives as one centred ±30-epoch difference.
       (1) epoch-to-epoch differences of five ecg-hrv series, backward, forward and against the previous 5 min (causal),
       so a formula fit sees a change directly; (2) beat-level within the 30 s epoch: min/max NN and HR surges against
       the previous 60 s baseline, the cardiac acceleration that marks an arousal (Sforza 2000). Same input as ecg-hrv. */
      implemented: true,
      input: 'ecg',
      extract(night) {
        const s = night.signals.ecg;
        if (!s) return null;
        const hrv = BLOCKS['ecg-hrv'].extract(night),
          n = night.nEpochs,
          names = [],
          cols = [];
        const add = (nm) => {
          names.push('ecgd.' + nm);
          const c = new Float64Array(n).fill(NaN);
          cols.push(c);
          return c;
        };
        for (const base of ECG_DELTA_BASES) {
          const x = hrv.cols[hrv.names.indexOf('ecg.' + base)],
            d1b = add(`d1b.${base}`),
            d1f = add(`d1f.${base}`),
            dp = add(`dprev10.${base}`);
          for (let i = 0; i < n; i++) {
            if (!Number.isFinite(x[i])) continue;
            if (i > 0 && Number.isFinite(x[i - 1])) d1b[i] = x[i] - x[i - 1];
            if (i < n - 1 && Number.isFinite(x[i + 1])) d1f[i] = x[i + 1] - x[i];
            let sm = 0,
              q = 0;
            for (let t = Math.max(0, i - 10); t < i; t++)
              if (Number.isFinite(x[t])) {
                sm += x[t];
                q++;
              }
            if (q >= 5) dp[i] = x[i] - sm / q;
          }
        }
        const mn = add('minNN@30s'),
          mx = add('maxNN@30s'),
          rg = add('lnRange@30s'),
          up = add('surge.bpm'),
          dn = add('drop.bpm'),
          fr = add('surge10.frac');
        const t = s.t || new Float64Array(0),
          nn = s.nn || new Float64Array(0),
          ok = s.ok || new Uint8Array(0);
        // usable beats only, then a 3-beat mean HR and a trailing 60 s median baseline per beat
        const bt = [],
          hr = [];
        for (let j = 0; j < t.length; j++) if (ok[j] && nn[j] >= 300 && nn[j] <= 2000) bt.push(t[j]), hr.push(60000 / nn[j]);
        const hr3 = hr.map((_, j) => (j >= 2 && bt[j] - bt[j - 2] < 5 ? (hr[j] + hr[j - 1] + hr[j - 2]) / 3 : NaN));
        let lo = 0,
          bl = 0;
        for (let i = 0; i < n; i++) {
          const a = i * EPOCH_S,
            b = a + EPOCH_S;
          while (lo < bt.length && bt[lo] < a) lo++;
          while (bl < bt.length && bt[bl] < a - 60) bl++;
          const base = hr.slice(bl, lo).sort((u, v) => u - v),
            med = base.length >= 20 ? quantile(base, 0.5) : NaN;
          let nMin = Infinity,
            nMax = -Infinity,
            k = 0,
            sUp = -Infinity,
            sDn = Infinity,
            over = 0,
            m3 = 0;
          for (let j = lo; j < bt.length && bt[j] < b; j++) {
            const v = 60000 / hr[j];
            nMin = Math.min(nMin, v);
            nMax = Math.max(nMax, v);
            k++;
            if (Number.isFinite(hr3[j]) && Number.isFinite(med)) {
              sUp = Math.max(sUp, hr3[j] - med);
              sDn = Math.min(sDn, hr3[j] - med);
              m3++;
              if (hr3[j] - med >= 10) over++;
            }
          }
          if (k < 8) continue; // under ~half an epoch of usable beats: not a value
          mn[i] = nMin;
          mx[i] = nMax;
          rg[i] = Math.log(nMax / nMin);
          if (m3 >= 8) {
            up[i] = sUp;
            dn[i] = sDn;
            fr[i] = over / m3;
          }
        }
        return { names, cols };
      }
    },
    // v35 (brief §35): breathing from any effort-like series; body position from a PSG code or an accelerometer angle
    resp: { implemented: true, input: 'resp', extract: respExtract }
  };

  /* ── CONTEXT: per-night robust normalisation + multi-scale temporal context, for ANY block ────────
   Night-relative because the literature and our own data agree the absolute levels vary by person
   (Schumann 2010: alpha1 depends on age). NaN stays NaN — normalisation never invents a value. */
  const CONTEXT_EPOCHS = [2, 10, 30];

  function withContext(block, n) {
    const names = [],
      cols = [];
    for (let j = 0; j < block.cols.length; j++) {
      const c = block.cols[j],
        f = finite(Array.from(c)).sort((a, b) => a - b);
      const med = quantile(f, 0.5),
        iqr = quantile(f, 0.75) - quantile(f, 0.25) || 1;
      const z = Float64Array.from(c, (v) => (Number.isFinite(v) && f.length >= 10 ? (v - med) / iqr : NaN));
      names.push(block.names[j]);
      cols.push(z);
      for (const k of CONTEXT_EPOCHS) {
        // centred mean over the finite values in ±k epochs
        const m = new Float64Array(n).fill(NaN);
        for (let i = 0; i < n; i++) {
          let s = 0,
            q = 0;
          for (let t = Math.max(0, i - k); t <= Math.min(n - 1, i + k); t++)
            if (Number.isFinite(z[t])) {
              s += z[t];
              q++;
            }
          if (q) m[i] = s / q;
        }
        names.push(`${block.names[j]}@±${k}ep`);
        cols.push(m);
        if (k === CONTEXT_EPOCHS[CONTEXT_EPOCHS.length - 1]) {
          names.push(`${block.names[j]}-ctx${k}`);
          cols.push(Float64Array.from(z, (v, i) => v - m[i]));
        }
      }
    }
    return { names, cols };
  }

  /* The column names a block produces, derived from an all-missing one-epoch night — so a night that
   LACKS the signal still yields the identical layout, filled with NaN (absent, never zero). */
  const _layout = {};

  function blockLayout(b) {
    if (!_layout[b]) {
      const B = BLOCKS[b];
      const dummy = { nEpochs: 1, signals: { [B.input]: { fs: 1, data: new Float64Array(EPOCH_S).fill(NaN) } } };
      let raw = B.extract(dummy);
      if (!raw) raw = B.extract({ nEpochs: 40, signals: { [B.input]: { fs: 2, kind: 'angle', data: new Float64Array(2 * 1200).fill(NaN) } } }); // v35: resp/posture refuse a 30 s dummy
      if (!raw) throw new Error(`block "${b}" yields no layout from an all-NaN night`);
      _layout[b] = B.raw ? raw.names : withContext(raw, 1).names; // a raw block keeps its own names (no context columns)
    }
    return _layout[b];
  }

  /* A night's feature matrix: the requested blocks (each with context) + time of night. Refuses an
   unimplemented block by name. Returns { names, X: Float32Array(n*k), k, coverage } — `coverage` holds
   one record per block that reported the share its windows measured, keyed by the block name. */
  function nightFeatures(night, blockNames) {
    const n = night.nEpochs,
      names = [],
      cols = [],
      coverage = {};
    for (const b of blockNames) {
      const B = BLOCKS[b];
      if (!B) throw new Error(`unknown feature block "${b}"`);
      if (!B.implemented) throw new Error(`feature block "${b}" is declared but NOT IMPLEMENTED`);
      const raw = B.extract(night);
      if (raw) {
        if (raw.coverage) coverage[b] = raw.coverage; // the share each window held travels beside the columns
        const ctx = B.raw ? raw : withContext(raw, n); // v37F: a raw block's columns enter as they are
        names.push(...ctx.names);
        cols.push(...ctx.cols);
      } else
        for (const nm of blockLayout(b)) {
          names.push(nm);
          cols.push(new Float64Array(n).fill(NaN));
        }
    }
    names.push('time_of_night');
    cols.push(Float64Array.from({ length: n }, (_, i) => i / n));
    const k = cols.length,
      X = new Float32Array(n * k);
    for (let j = 0; j < k; j++) for (let i = 0; i < n; i++) X[i * k + j] = cols[j][i];
    return { names, X, k, coverage };
  }

  /* The inputs of the ECG line, as the fit read them: two caches side by side.
   (1) blocks ecg-hrv and ecg-delta with context, then time_of_night: 261 columns.
   (2) block resp with context, then time_of_night again: 96 columns. In the fit this cache was built WITHOUT the beat series, so the
       five columns of resp.coh.nn@300s are never measured; the port must leave them absent in the same way.
   night = { nEpochs, signals: { ecg: { t, nn, ok, amp } or absent, resp: { fs, data } or absent } }. Returns { names, X, k, coverage }
   with X a Float32Array of nEpochs * 357, NaN = not measured. `coverage.resp` holds the share of real samples each effort
   window carried, and `respCoverageSummary` reduces it to one row per window. */
  function ecgLineInputs(night) {
    const a = nightFeatures({ nEpochs: night.nEpochs, signals: { ecg: night.signals.ecg } }, ['ecg-hrv', 'ecg-delta']);
    const b = nightFeatures({ nEpochs: night.nEpochs, signals: { resp: night.signals.resp } }, ['resp']);
    const n = night.nEpochs,
      k = a.k + b.k,
      X = new Float32Array(n * k);
    for (let i = 0; i < n; i++) {
      X.set(a.X.subarray(i * a.k, (i + 1) * a.k), i * k);
      X.set(b.X.subarray(i * b.k, (i + 1) * b.k), i * k + a.k);
    }
    return { names: a.names.concat(b.names), X, k, coverage: Object.assign({}, a.coverage, b.coverage) };
  }

  root.ECGFEAT = {
    EPOCH_S: EPOCH_S,
    ECG_SCALES: ECG_SCALES,
    ECG_DELTA_BASES: ECG_DELTA_BASES,
    CONTEXT_EPOCHS: CONTEXT_EPOCHS,
    BLOCKS: BLOCKS,
    resample2Hz: resample2Hz,
    peakHz: peakHz,
    coherence: coherence,
    dfaAlpha1: dfaAlpha1,
    withContext: withContext,
    blockLayout: blockLayout,
    nightFeatures: nightFeatures,
    ecgLineInputs: ecgLineInputs,
    RESP_WINS: RESP_WINS,
    respCoverageSummary: respCoverageSummary
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
