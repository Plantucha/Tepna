/*
 * sensor-trio-worker.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Web-Worker realm for sensor-trio-power-analysis. Runs the trio Monte-Carlo
 * OFF the main thread so a heavy run (many trials) neither freezes the tab nor
 * blocks the UI — the house pool pattern (cohort-worker.js / hrv-confound).
 *
 * The generator + TCH kernel here are byte-identical to the main analysis
 * module; the worker is fed cfg (winSec, ar1) per job and SEEDS PER TRIAL with a
 * deterministic mix, so the sharded result is independent of pool size and bit-
 * reproducible (a trial's draws depend only on regime, N and the trial index).
 *
 * Jobs:
 *   {type:'init'}                                   → {type:'ready'}
 *   {type:'job', kind:'cell', regime, rho, N,
 *      t0, count, winSec, ar1, reqId}               → {type:'done', reqId,
 *        med:{o2[],h10[],verity[]}, negCount, negTot,
 *        medFrom, medN, medThin, medNone}
 *   {type:'job', kind:'rho', ri, rho, t0, count,
 *      winSec, ar1, reqId}                          → {type:'done', reqId, neg, count}
 */
'use strict';

// ── PRODUCTION detectors: load the REAL PpgDex DSP so the Verity HR corner uses the
//    same validated, gate-tested beat detector the app + papers use (3-LED consensus
//    systolic feet → buildPPI → Malik correctRR), not a hand-rolled approximation.
//    Load order: kernel-constants (DexKernel) → clock (DexClock.parseTimestamp) →
//    ppgdex-dsp. DOM-free by the DSP-purity gate, so it runs in a worker. If it can't
//    load, the compact Pan–Tompkins fallback below still works. ──
var HAVE_PPGDSP = false,
  HAVE_ECGDSP = false,
  /* the FOURTH corner's capability, on its own guard below — absent deps cost the forehead only */
  HAVE_MUSE = false;
if (typeof window === 'undefined') {
  self.window = self;
} // window→self shim: the production DSP wrapper references `window` at load; a worker has none
// ESM-MIGRATION: importScripts SyntaxErrors on a dual-mode DSP's top-level `export`; fall back to
// fetch → DexBuild.classicify → eval (build-core.js is worker-safe). No-op on classic files.
var _dexBuildLoaded = false;
function loadScript(url) {
  try {
    importScripts(url);
  } catch (e) {
    /* @blob-strip:start — served-only ESM co-load fallback (fetch → classicify → eval).
       DEAD in the build-analysis blob: deps are pre-inlined and importScripts is a no-op stub
       that never throws — build-analysis.mjs strips this region from __WSRC so the offline
       tools carry no transport primitive (no-network static lens). */
    if (!/\bexport\b|\bimport\b/.test(String((e && e.message) || e))) throw e;
    if (!_dexBuildLoaded) {
      importScripts('tools/build-core.js');
      _dexBuildLoaded = true;
    }
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, false);
    xhr.send();
    if (xhr.status && xhr.status >= 400) throw new Error('sensor-trio-worker: fetch ' + url + ' → ' + xhr.status);
    (0, eval)(self.DexBuild.classicify(xhr.responseText));
    /* @blob-strip:end */
  }
}
/* analysis-stats.js is loaded OUTSIDE the try below on purpose: that catch swallows and sets
   HAVE_PPGDSP = false so the worker can still run the paths that need no DSP, which is right for a DSP
   and wrong for the hat — the hat is this worker's whole subject. A failure here propagates. */
loadScript('analysis-stats.js');
try {
  ['kernel-constants.js', 'clock.js', 'ppgdex-dsp.js', 'ecgdex-dsp.js', 'consensus-dissent.js'].forEach(loadScript);
  /* The night's own beat reference (residue 2026-09-26-tch-hat-misattributes-shared-optical-error). Its
     own guard: a failure here costs the measured σ only, and `nightReference` names the throw. */
  try {
    loadScript('trio-reference.js');
  } catch (e) {
    self.__trioRefErr = String((e && e.message) || e);
  }
  /* THE FOREHEAD CORNER'S TWO DEPS, ON THEIR OWN GUARD (board #8987). `muse-frame.js` decodes the
     headband's device frames and `pat-align.js` holds the one decoder and the two stated forehead
     constants. They sit OUTSIDE the block above on purpose: that block's `catch` sets
     HAVE_PPGDSP = false, so a forehead failure there would drop the ring and the wrist corners too.
     A failure here costs the FOURTH corner only, and `museReason` names the throw. A worker realm
     that cannot load a dep presents as a TIMEOUT rather than a throw, so the reason is read onto the
     page rather than left to a silent empty card. */
  try {
    ['muse-frame.js', 'pat-align.js'].forEach(loadScript);
    HAVE_MUSE =
      typeof MuseFrame !== 'undefined' &&
      MuseFrame &&
      typeof MuseFrame.OpticsPpg === 'function' &&
      typeof PATAlign !== 'undefined' &&
      PATAlign &&
      typeof PATAlign.decodeMuseOptics === 'function' &&
      PATAlign.FOREHEAD != null;
    if (!HAVE_MUSE) self.__museErr = 'muse-frame.js or pat-align.js loaded without the symbols the forehead corner reads';
  } catch (e) {
    HAVE_MUSE = false;
    self.__museErr = String((e && e.message) || e);
  }
  HAVE_ECGDSP = typeof ECGDSP !== 'undefined' && ECGDSP && typeof ECGDSP.parseECG === 'function' && typeof ECGDSP.bandpass === 'function' && typeof ECGDSP.detectPeaks === 'function';
  HAVE_PPGDSP =
    typeof PPGDSP !== 'undefined' &&
    PPGDSP &&
    typeof PPGDSP.parsePPG === 'function' &&
    typeof PPGDSP.consensusBeats === 'function' &&
    typeof PPGDSP.detectChannel === 'function' &&
    typeof PPGDSP.buildPPI === 'function' &&
    typeof PPGDSP.correctRR === 'function';
} catch {
  HAVE_PPGDSP = false;
}

// ── RNG (seeded, deterministic — identical to the main module) ─────────────
var _s = 0x9e3779b9 >>> 0;
function seed(v) {
  _s = v >>> 0 || 1;
}
/* The seed of one job. ∅ ZERO IS A SEED: only a job that sent no readable seed takes the stated default.
   `seed()` still maps a zero STATE to 1, because an xorshift generator never leaves zero. */
function seedOf(m) {
  return m && Number.isFinite(m.seed) ? m.seed >>> 0 : 0x51f0;
}
function rnd() {
  _s ^= _s << 13;
  _s >>>= 0;
  _s ^= _s >>> 17; // `>>` keeps the sign and loses one bit: one seed then went to 0 and stayed there
  _s ^= _s << 5;
  _s >>>= 0;
  return _s / 4294967296;
}
function gauss() {
  var u = 0,
    v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// per-trial seed mix: a trial's randomness depends only on (stream, N, t) so the
// sweep is reproducible regardless of how trials are sharded across workers.
// stream: 1=dynamic, 2=resting, 3+ri=ρ-sweep leg ri.
function trialSeed(stream, N, t) {
  var h = (Math.imul(stream + 1, 0x9e3779b1) ^ Math.imul(N + 1, 0x85ebca77) ^ Math.imul(t + 1, 0xc2b2ae3d)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 13;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

// ── stats ──────────────────────────────────────────────────────────────────
function variance(a) {
  var n = a.length,
    m = 0,
    i;
  for (i = 0; i < n; i++) m += a[i];
  m /= n;
  var s = 0;
  for (i = 0; i < n; i++) {
    var d = a[i] - m;
    s += d * d;
  }
  return s / (n - 1);
}
function median(a) {
  var s = Array.prototype.slice.call(a).sort(function (p, q) {
      return p - q;
    }),
    n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

// ── device truth (planted) — identical decomposition to the main module ────
var SD_H_REST = 1.35,
  SD_H_DYN = 0.3;
var DEV = {
  o2: { resp: 0.45, sigmaRest: 2.72 },
  h10: { resp: 1.0, sigmaRest: 1.86 },
  verity: { resp: 1.0, sigmaRest: 1.94 } // planted at the raw-ECG 10-night broad hat (2.72/1.86/1.94) — MUST match sensor-trio-power-analysis.js DEV
};
for (var _k in DEV) {
  var _d = DEV[_k],
    _sh = _d.resp * SD_H_REST;
  _d.sigma0 = Math.sqrt(Math.max(0.04, _d.sigmaRest * _d.sigmaRest - _sh * _sh));
  var _sd = _d.resp * SD_H_DYN;
  _d.sigmaDyn = Math.sqrt(_sd * _sd + _d.sigma0 * _d.sigma0);
}
var DKEYS = ['o2', 'h10', 'verity'];

// ── synthetic trio window generator (byte-identical to the main module) ────
function genWindow(regime, rho, ar, n) {
  var dyn = regime === 'dynamic';
  var sdH = dyn ? SD_H_DYN : SD_H_REST * (0.45 + 1.15 * rnd());
  var trend = new Float64Array(n);
  var base = 52 + rnd() * 14,
    i;
  if (dyn) {
    var peak = 35 + rnd() * 25,
      tPk = n * (0.3 + rnd() * 0.25),
      up = tPk,
      dn = n - tPk;
    for (i = 0; i < n; i++) trend[i] = base + (i < tPk ? peak * (i / up) : peak * Math.exp(-(i - tPk) / (dn * 0.55)));
  } else {
    var d = 0,
      k = 0.0008;
    for (i = 0; i < n; i++) {
      d += -k * d + 0.22 * gauss();
      trend[i] = base + d;
    }
  }
  var h = new Float64Array(n),
    hp = 0;
  for (i = 0; i < n; i++) {
    hp = ar * hp + Math.sqrt(1 - ar * ar) * gauss();
    h[i] = sdH * hp;
  }
  var c = new Float64Array(n);
  if (rho > 0) {
    var cp = 0;
    for (i = 0; i < n; i++) {
      cp = ar * cp + Math.sqrt(1 - ar * ar) * gauss();
      c[i] = cp;
    }
  }
  var out = {};
  for (var ki = 0; ki < DKEYS.length; ki++) {
    var key = DKEYS[ki],
      dd = DEV[key],
      a = new Float64Array(n),
      np = 0;
    var corr = key === 'h10' || key === 'verity' ? rho : 0;
    var sInd = dd.sigma0 * Math.sqrt(1 - corr),
      sCor = dd.sigma0 * Math.sqrt(corr);
    for (i = 0; i < n; i++) {
      np = ar * np + Math.sqrt(1 - ar * ar) * gauss();
      a[i] = trend[i] + dd.resp * h[i] + sInd * np + sCor * c[i];
    }
    out[key] = a;
  }
  return out;
}

/* ── TCH kernel — DELEGATED to analysis-stats.js (2026-09-27) ──────────────────────────────────────
   This was a private copy of the solver, byte-equivalent to `AnalysisStats.threeCorneredHat` and gated
   by NOTHING: the `sensor-trio · tch-parity` gate scans `sensor-trio-power-analysis.js` only, so a drift
   here would have shipped silently. (The TCH brief's claim that "the worker keeps its mirror and a
   delegation-parity leg guards it" had no such leg in tests/dex-tests.js.) A numeric parity row is not
   available for a worker-local function — the suite cannot execute one — so DELEGATION, not gating, is
   the only mechanically checkable fix, and the source-scan leg below now holds it.

   🔴 It REFUSES rather than falling back. A local copy as a safety net is exactly what was just removed,
   and CLAUDE.md §3's rule applies: guarding an absent alias converts a crash into silent disablement.
   Its load sits OUTSIDE the `HAVE_PPGDSP` try/catch above, which swallows and continues — the hat is
   not optional to this worker, so an absent kernel is a refusal with a named reason, not a σ of 0. */
function threeCorneredHat(vAB, vAC, vBC) {
  var K = self.AnalysisStats;
  if (!K || typeof K.threeCorneredHat !== 'function') {
    throw new Error('sensor-trio-worker: AnalysisStats.threeCorneredHat unavailable — the hat is not computable and no local copy is kept');
  }
  return K.threeCorneredHat(vAB, vAC, vBC);
}
/* ∅ HAT-7 · mirrors `analysis-stats.js _finiteSeconds`. A second that one series did not measure is
   not a second of 0 bpm (`null - x` is `-x`). A second needs three finite numbers; the others leave
   the hat and their count travels as `excluded.nonFiniteSample` beside `n`. `extra` arrays (the
   confidences) are cut in lockstep. With no such second the inputs pass through untouched. */
function _finiteSecondsF(hh, vv, oo, extra) {
  var n = hh.length,
    bad = 0,
    i,
    e;
  var ok = function (x) {
    return typeof x === 'number' && Number.isFinite(x);
  };
  for (i = 0; i < n; i++) if (!(ok(hh[i]) && ok(vv[i]) && ok(oo[i]))) bad++;
  if (!bad) return { hh: hh, vv: vv, oo: oo, extra: extra, n: n, excluded: 0 };
  var H = [],
    V = [],
    O = [],
    X = extra.map(function (a) {
      return a ? [] : a;
    });
  for (i = 0; i < n; i++) {
    if (!(ok(hh[i]) && ok(vv[i]) && ok(oo[i]))) continue;
    H.push(hh[i]);
    V.push(vv[i]);
    O.push(oo[i]);
    for (e = 0; e < extra.length; e++) if (extra[e]) X[e].push(extra[e][i]);
  }
  return { hh: H, vv: V, oo: O, extra: X, n: H.length, excluded: bad };
}
/* §∅ · why a corner has no σ, in one word, from the variance the hat solved for it. `variance` over no
   second answers -0 and over one second NaN, so the count comes first: a hat over fewer than two shared
   seconds measured nothing, and "negative" would name a failure that did not occur. null = the corner
   has a σ. The kernel's `nCornerHat` uses the same `negative-variance`. */
function cornerWhy(v, n) {
  if (!(n >= 2)) return 'no-shared-seconds';
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'no-variance';
  return v > 0 ? null : v < 0 ? 'negative-variance' : 'zero-variance';
}
/* The corner half of the hat's answer, shared by the two three-corner solves. `neg` is null when a
   corner has no variance to judge: false says that the check ran and passed. */
function cornersFrom(cv, n) {
  var why = { h10: cornerWhy(cv.a, n), verity: cornerWhy(cv.b, n), o2: cornerWhy(cv.c, n) },
    judged = n >= 2 && Number.isFinite(cv.a) && Number.isFinite(cv.b) && Number.isFinite(cv.c);
  return {
    h10: why.h10 ? null : Math.sqrt(cv.a),
    verity: why.verity ? null : Math.sqrt(cv.b),
    o2: why.o2 ? null : Math.sqrt(cv.c),
    neg: judged ? cv.a <= 0 || cv.b <= 0 || cv.c <= 0 : null,
    cornerReason: why
  };
}
function tchSigmas(hh, vv, oo) {
  var fs = _finiteSecondsF(hh, vv, oo, []);
  hh = fs.hh;
  vv = fs.vv;
  oo = fs.oo;
  var dHV = [],
    dHO = [],
    dVO = [];
  for (var i = 0; i < hh.length; i++) {
    dHV.push(hh[i] - vv[i]);
    dHO.push(hh[i] - oo[i]);
    dVO.push(vv[i] - oo[i]);
  }
  var _vHV = variance(dHV),
    _vHO = variance(dHO),
    _vVO = variance(dVO);
  var cv = threeCorneredHat(_vHV, _vHO, _vVO);
  var c3 = cornersFrom(cv, fs.n);
  return {
    h10: c3.h10,
    verity: c3.verity,
    o2: c3.o2,
    neg: c3.neg,
    cornerReason: c3.cornerReason,
    n: fs.n,
    excluded: { nonFiniteSample: fs.excluded },
    /* ADDED 2026-09-27 — the three pairwise difference variances, which this function has always
       computed and thrown away. They are the ONLY input the independence-sensitivity row needs
       (`AnalysisStats.tchRhoCrit`), and recomputing them on the page would mean a second copy of the
       differencing. Corner mapping, which the row depends on and which is easy to get wrong:
       `threeCorneredHat(vAB, vAC, vBC)` with A=h10, B=verity, C=o2, so AB=HV, AC=HO, BC=VO. */
    vars: { hv: _vHV, ho: _vHO, vo: _vVO }
  };
}
// fused-weight hat (TCH-FUSED-ROBUST-HAT-2026-07-14): per-second per-corner confidence (cH/cV/cO —
// density × SQI from the DSP, AF-safe) weights each difference series in a weighted-variance TCH, so
// an artifact-inflated corner collapses to its true σ without biasing the clean ones; a gentle
// cross-sensor consensus (Tukey C=30) is a soft secondary net. Missing confidences default to 1
// ⇒ classic variance. Same return shape as tchSigmas.
function _wvarF(d, w) {
  var sw = 0,
    swd = 0,
    i;
  for (i = 0; i < d.length; i++) {
    sw += w[i];
    swd += w[i] * d[i];
  }
  /* §∅ · nothing carried weight, so the weighted variance was never measured. A 0 here reads as
     "the three series agreed perfectly", which is the opposite of what happened. The caller
     refuses the whole hat on a null leg. */
  if (sw <= 0) return null;
  var mu = swd / sw,
    s = 0;
  for (i = 0; i < d.length; i++) s += w[i] * (d[i] - mu) * (d[i] - mu);
  return s / sw;
}
function _consensusTrustF(hh, vv, oo, C) {
  var n = hh.length,
    range = new Array(n),
    i;
  for (i = 0; i < n; i++) range[i] = Math.max(hh[i], vv[i], oo[i]) - Math.min(hh[i], vv[i], oo[i]);
  var srt = range.slice().sort(function (a, b) {
      return a - b;
    }),
    rMed = srt[srt.length >> 1] || 0;
  var ad = range
      .map(function (x) {
        return Math.abs(x - rMed);
      })
      .sort(function (a, b) {
        return a - b;
      }),
    rMad = 1.4826 * ad[ad.length >> 1]; // an empty `ad` gives NaN, which the test below takes as "no scale"
  /* HAT-1 · mirrors `analysis-stats.js _consensusTrust`. A zero MAD is not a zero spread: series on
     a coarse grid put more than half of the seconds on the median range, the scale fell to 1e-9 and
     each second above the median got weight 0. 1.2533 × the mean absolute deviation stands in. */
  if (!(rMad > 0)) {
    var sAd = 0;
    for (i = 0; i < n; i++) sAd += ad[i];
    rMad = n ? (1.2533 * sAd) / n : 0;
  }
  if (!(rMad > 0)) rMad = 1e-9; // every range equal: each z is 0, so each weight is 1
  var w = new Array(n);
  for (i = 0; i < n; i++) {
    var z = (range[i] - rMed) / rMad;
    w[i] = z <= 0 ? 1 : z >= C ? 0 : (1 - (z / C) * (z / C)) * (1 - (z / C) * (z / C));
  }
  return w;
}
function tchSigmasFused(hh, vv, oo, cH, cV, cO) {
  var fs = _finiteSecondsF(hh, vv, oo, [cH, cV, cO]);
  hh = fs.hh;
  vv = fs.vv;
  oo = fs.oo;
  cH = fs.extra[0];
  cV = fs.extra[1];
  cO = fs.extra[2];
  var n = hh.length,
    dHV = new Array(n),
    dHO = new Array(n),
    dVO = new Array(n),
    wHV = new Array(n),
    wHO = new Array(n),
    wVO = new Array(n),
    i;
  var ct = _consensusTrustF(hh, vv, oo, 30); // very-gentle floor (see sigma-no-reference note); per-corner confidence is primary
  for (i = 0; i < n; i++) {
    dHV[i] = hh[i] - vv[i];
    dHO[i] = hh[i] - oo[i];
    dVO[i] = vv[i] - oo[i];
    var h = cH ? cH[i] : 1,
      v = cV ? cV[i] : 1,
      o = cO ? cO[i] : 1,
      t = ct[i];
    /* §∅ · an ABSENT confidence array still defaults to 1, which the suite pins: a corner whose DSP
       exposes no confidence at all is a documented equal-weight case. A NULL ELEMENT inside a present
       array is the other thing — one second that the corner's own grader never reached. The join in
       `trioSigmaNoRef` writes null there, so a zero weight EXCLUDES that second from the two pairwise
       variances it would otherwise bias. It never stands in as a trust of 1. */
    var hOk = h != null && Number.isFinite(h),
      vOk = v != null && Number.isFinite(v),
      oOk = o != null && Number.isFinite(o);
    wHV[i] = hOk && vOk ? t * h * v : 0;
    wHO[i] = hOk && oOk ? t * h * o : 0;
    wVO[i] = vOk && oOk ? t * v * o : 0;
  }
  var _wvHV = _wvarF(dHV, wHV),
    _wvHO = _wvarF(dHO, wHO),
    _wvVO = _wvarF(dVO, wVO);
  /* §∅ · a pairwise leg with no weighed second carries NO information about either corner. The hat
     would still return numbers: with `hv` and `ho` at 0 it hands verity and o2 half of `vo` each,
     which is a decomposition the data never supported. So the hat refuses, and it names the reason. */
  if (_wvHV == null || _wvHO == null || _wvVO == null) {
    return {
      h10: null,
      verity: null,
      o2: null,
      neg: null,
      reason: 'no-weighted-pairs',
      cornerReason: { h10: 'no-weighted-pairs', verity: 'no-weighted-pairs', o2: 'no-weighted-pairs' },
      n: fs.n,
      excluded: { nonFiniteSample: fs.excluded },
      vars: { hv: _wvHV, ho: _wvHO, vo: _wvVO }
    };
  }
  var cv = threeCorneredHat(_wvHV, _wvHO, _wvVO);
  /* `vars` are the WEIGHTED pairwise variances — the ones THIS hat is built from, so the sensitivity
     row describes the σ̂ the page actually shows rather than a classic hat nobody displays. Same shape
     and same corner mapping as `tchSigmas` above. */
  var c3 = cornersFrom(cv, fs.n);
  return {
    h10: c3.h10,
    verity: c3.verity,
    o2: c3.o2,
    neg: c3.neg,
    cornerReason: c3.cornerReason,
    n: fs.n,
    excluded: { nonFiniteSample: fs.excluded },
    vars: { hv: _wvHV, ho: _wvHO, vo: _wvVO }
  };
}

// ── job handlers ───────────────────────────────────────────────────────────
function runCell(regime, rho, N, t0, count, ar, n, stream) {
  var med = { o2: [], h10: [], verity: [] },
    negCount = { o2: 0, h10: 0, verity: 0 },
    negTot = { o2: 0, h10: 0, verity: 0 },
    medFrom = { o2: 0, h10: 0, verity: 0 },
    medN = { o2: 0, h10: 0, verity: 0 },
    medThin = { o2: 0, h10: 0, verity: 0 },
    medNone = { o2: 0, h10: 0, verity: 0 };
  for (var t = 0; t < count; t++) {
    seed(trialSeed(stream, N, t0 + t));
    var per = { o2: [], h10: [], verity: [] };
    for (var w = 0; w < N; w++) {
      var win = genWindow(regime, rho, ar, n);
      var s = tchSigmas(win.h10, win.verity, win.o2);
      for (var ki = 0; ki < DKEYS.length; ki++) {
        var k = DKEYS[ki];
        negTot[k]++;
        if (s[k] != null) per[k].push(s[k]);
        else negCount[k]++;
      }
    }
    /* §∅ — the GPU twin carries the same counters (`sensor-trio-gpu.js runCell`): a one-window
       median and an empty trial were both invisible to the cell that folds them. */
    for (var kj = 0; kj < DKEYS.length; kj++) {
      var kk = DKEYS[kj],
        got = per[kk].length;
      if (!got) {
        medNone[kk]++;
        continue;
      }
      medN[kk]++;
      medFrom[kk] += got;
      if (got < N) medThin[kk]++;
      med[kk].push(median(per[kk]));
    }
  }
  return { med: med, negCount: negCount, negTot: negTot, medFrom: medFrom, medN: medN, medThin: medThin, medNone: medNone };
}

// ════════════════════════════════════════════════════════════════════════
//  REAL-NIGHT ARM (folder ingestion) — parse a night's trio → per-second HR →
//  TCH σ + block-bootstrap CI, entirely in-worker (off the UI). Verity HR from
//  the device _PPI when present, else a compact beat-rate extraction from the
//  raw _PPG waveform. Clock-Contract parsing (regex → floating ms; never
//  new Date(str)); read back with UTC by construction (we only bin to seconds).
// ════════════════════════════════════════════════════════════════════════
var HR_MIN = 30,
  HR_MAX = 220;
/* §2.7 · THE RANGE CHECK, IN `_ckMk`'s OWN ORDER. `Date.UTC` rolls a bad component onto a wrong
   instant rather than refusing it, so every field is bounded before the instant is built. Ported from
   `sensor-trio-power-analysis.js` `_mkTMs`, so the three trio pages read one vendor corpus by one
   rule. The order is load-bearing twice over: the ISO end-of-day escape sits ABOVE the time range,
   because `24:00:00` is the one legal overflow the contract names and a bare `h > 23` guard would
   refuse it; and the date round-trip cannot stand in for the time range, because minute 99 rolls the
   HOUR and leaves the date alone. A refused stamp is `null`, and every caller below drops that row —
   it is never dated by a rolled instant (§∅). */
function _mkTMs(Y, M, D, h, mi, se, ms) {
  if (se === undefined) se = 0;
  if (ms === undefined) ms = 0;
  var day0 = Date.UTC(Y, M - 1, D),
    dd = new Date(day0);
  if (dd.getUTCFullYear() !== Y || dd.getUTCMonth() !== M - 1 || dd.getUTCDate() !== D) return null;
  if (h === 24 && mi === 0 && se === 0 && ms === 0) return day0 + 86400000;
  if (h < 0 || h > 23 || mi < 0 || mi > 59 || se < 0 || se > 59 || ms < 0 || ms > 999) return null;
  return Date.UTC(Y, M - 1, D, h, mi, se, ms);
}
var _ISO_ROW = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/,
  _RING_ROW = /(\d{2}):(\d{2}):(\d{2})\s+(\d{2})\/(\d{2})\/(\d{4})/;
function isoMs(s) {
  var m = _ISO_ROW.exec(s);
  return m ? _mkTMs(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6], m[7] ? +(m[7] + '00').slice(0, 3) : 0) : null;
}
/* §3 · THE ORDER LOCKS ONCE FOR THE WHOLE FILE. The ring writes `HH:MM:SS DD/MM/YYYY` and the same
   vendor also ships `MM/DD/YYYY`. The first scanned row whose DAY field exceeds 12 locks DMY, the
   first whose MONTH field exceeds 12 locks MDY, and an all-ambiguous file takes the contract's DMY
   default. The scan reads the whole file before any row is parsed, so one file never switches order
   mid-way and an ambiguous `12/05` reads the same wherever it sits. Same rule and same scanner as
   `sensor-trio-power-analysis.js` `_dmyLock`. */
function _dmyLock(lines) {
  for (var i = 0; i < lines.length; i++) {
    var m = _RING_ROW.exec(lines[i]);
    if (!m) continue;
    if (+m[4] > 12) return true;
    if (+m[5] > 12) return false;
  }
  return true;
}
/* `dmy` is `_dmyLock` over the whole file. A caller that passes none takes the §3 default, which is
   the order every earlier version of this parser hard-coded. */
function o2Ms(s, dmy) {
  var m = _RING_ROW.exec(s);
  if (!m) return null;
  var ord = dmy === undefined ? true : !!dmy;
  return _mkTMs(+m[6], ord ? +m[5] : +m[4], ord ? +m[4] : +m[5], +m[1], +m[2], +m[3], 0);
}
function secFloor(t) {
  return Math.floor(t / 1000);
}
function pct(a, p) {
  return a[Math.max(0, Math.min(a.length - 1, Math.floor(p * (a.length - 1))))];
}
/* Classify WHY a Verity night failed the quality gate — pure, so it is gate-testable (see
   tests/dex-tests.js "Verity gate classifies the FAILURE"). Harmonic doubling is a SCALED COPY of
   truth: the median HR ratio against the paired ECG corner sits near an exact multiple (1.6-2.9 on the
   doubled nights vs 0.99-1.01 clean -- bimodal, no overlap). Lost contact derives HR from noise, which
   lands near no multiple at all. Thresholds are deliberately WIDE of the observed bands: doubling is a
   detector fault we want to catch loudly, and a false "detector" verdict costs a look, whereas a false
   "sensor" verdict cost us 41% of the corpus for weeks. */
function verityFailureClass(hrRatio) {
  if (hrRatio == null || !isFinite(hrRatio)) return 'poor-contact';
  if (hrRatio >= 1.5 && hrRatio <= 3.0) return 'harmonic-double';
  if (hrRatio >= 0.33 && hrRatio <= 0.67) return 'harmonic-half';
  return 'poor-contact';
}
/* Classify WHETHER the H10 (ECG) corner is trustworthy on a night — DELEGATED to analysis-stats.js
   (2026-11-10). The rationale, the measured 2026-06-12 fingerprint and the thresholds now live beside
   `AnalysisStats.h10FailureClass`, which tests/dex-tests.js binds numerically. This file and
   sensor-trio-power-analysis.js each carried a copy, no gate executed either one, and the correlation
   legs feeding them had already diverged: this one refused a degenerate series, the page's returned NaN.

   🔴 Both wrappers REFUSE rather than fall back, for the reason the TCH kernel above gives. A local
   copy as a safety net is what is being removed here, and guarding an absent alias would turn a crash
   into a silently disabled corner gate (CLAUDE.md §👥.3). The kernel loads outside the try above. */
function h10FailureClass(sigmaH10, rHO, rHV, rVO) {
  if (!self.AnalysisStats || typeof self.AnalysisStats.h10FailureClass !== 'function') {
    throw new Error('sensor-trio-worker: AnalysisStats.h10FailureClass unavailable — the H10 corner gate cannot classify and no local copy is kept');
  }
  return self.AnalysisStats.h10FailureClass(sigmaH10, rHO, rHV, rVO);
}
/* The correlation leg the gate above reads. `pearsonOrNull`, not `pearson`: a constant series has no r,
   and `h10FailureClass` reads `null` as absence while a NaN fails that test and every `< 0.5` comparison
   alike, so a NaN r would classify a lead-faulted night as 'ok'. */
function pearson(x, y) {
  if (!self.AnalysisStats || typeof self.AnalysisStats.pearsonOrNull !== 'function') {
    throw new Error('sensor-trio-worker: AnalysisStats.pearsonOrNull unavailable — the H10 corner gate has no correlation leg and no local copy is kept');
  }
  return self.AnalysisStats.pearsonOrNull(x, y);
}
// collapse [sec,val] pairs → Map(sec → median), robust to multi-sample seconds
function medMap(pairs) {
  var by = new Map(),
    i;
  for (i = 0; i < pairs.length; i++) {
    var s = pairs[i][0],
      a = by.get(s);
    if (!a) {
      a = [];
      by.set(s, a);
    }
    a.push(pairs[i][1]);
  }
  var out = new Map();
  by.forEach(function (a, s) {
    a.sort(function (p, q) {
      return p - q;
    });
    out.set(s, a[a.length >> 1]);
  });
  return out;
}
function o2PulseMap(text) {
  var L = text.split(/\r?\n/),
    p = [],
    i;
  // §3: the order is decided ONCE, over every line, before the first row is parsed.
  var dmy = _dmyLock(L);
  for (i = 1; i < L.length; i++) {
    if (!L[i]) continue;
    var c = L[i].split(',');
    var t = o2Ms(c[0], dmy);
    if (t == null) continue;
    var hr = +c[2];
    if (hr >= HR_MIN && hr <= HR_MAX) p.push([secFloor(t), hr]);
  }
  return p.length ? medMap(p) : null;
}
function h10HrMap(text) {
  var L = text.split(/\r?\n/),
    p = [],
    i;
  for (i = 1; i < L.length; i++) {
    if (!L[i]) continue;
    var c = L[i].split(';');
    var t = isoMs(c[0]);
    if (t == null) continue;
    var hr = +c[1];
    if (hr >= HR_MIN && hr <= HR_MAX) p.push([secFloor(t), hr]);
  }
  return p.length ? medMap(p) : null;
}
/* §∅ · the device's `blocker` flag says that its own beat timing failed. The parser used to read the flag
   at a fixed position, and a flag that it could not read counted as "not blocked". An earlier capture
   layout puts two more columns before the flag, so the header row now names both positions. A file that
   names no flag gives no corner, with the reason. A row whose flag is empty or not a number is dropped
   and counted. */
function ppiHrMap(text) {
  var L = text.split(/\r?\n/),
    head = L[0].split(';').map(function (h) {
      return h.trim().toLowerCase();
    }),
    iPpi = head.indexOf('pp-interval [ms]'),
    iBlk = head.indexOf('blocker'),
    unknownBlocker = 0,
    p = [],
    i;
  if (iPpi < 0) return { hr: null, reason: 'the device interval file names no interval column', unknownBlocker: 0 };
  if (iBlk < 0) return { hr: null, reason: 'the device interval file names no blocker column', unknownBlocker: 0 };
  for (i = 1; i < L.length; i++) {
    if (!L[i]) continue;
    var c = L[i].split(';');
    var t = isoMs(c[0]);
    if (t == null) continue;
    var ppi = +c[iPpi],
      blk = (c[iBlk] || '').trim();
    if (!(ppi > 0)) continue;
    if (!/^\d+$/.test(blk)) {
      unknownBlocker++;
      continue;
    }
    if (+blk !== 0) continue;
    var hr = 60000 / ppi;
    if (hr >= HR_MIN && hr <= HR_MAX) p.push([secFloor(t), hr]);
  }
  if (p.length < 30) {
    return {
      hr: null,
      reason: p.length + ' usable device interval(s) < 30' + (unknownBlocker ? ', ' + unknownBlocker + ' with no readable blocker flag' : ''),
      unknownBlocker: unknownBlocker
    };
  }
  return { hr: medMap(p), reason: null, unknownBlocker: unknownBlocker };
}
// compact raw-PPG → per-second HR (bandpass + adaptive peak pick → PPI). Decimated
// to ~64 Hz (pulse < 4 Hz, so Nyquist is ample) to bound memory/time on a full night.
function movavg(a, w) {
  var o = new Float64Array(a.length),
    s = 0,
    i;
  for (i = 0; i < a.length; i++) {
    s += a[i];
    if (i >= w) s -= a[i - w];
    o[i] = s / Math.min(i + 1, w);
  }
  return o;
}
// ── raw-PPG → per-second HR via a Pan–Tompkins pipeline ADAPTED for PPG ──────
// Best-SNR green channel → band-pass (baseline-wander removal + upstroke smooth)
// → 5-point derivative → squaring → moving-window integration → adaptive DUAL-
// threshold detection (running SPKI/NPKI, refractory, RR-searchback) → per-beat
// amplitude SQI + Malik ectopy rejection → per-second median HR → rolling-median
// spike cleanup. Returns null (skip the night) when quality/coverage is too low
// rather than emitting a noisy series that would inflate the TCH σ.
function ppgHrMap(text) {
  self.__ptErr = null;
  var L = text.split(/\r?\n/);
  if (L.length < 200) return null;
  var t0 = null,
    t1 = null,
    cnt = 0,
    i;
  for (i = 1; i < L.length && cnt < 400; i++) {
    if (!L[i]) continue;
    var t = isoMs(L[i].split(';')[0]);
    if (t == null) continue;
    if (t0 == null) t0 = t;
    t1 = t;
    cnt++;
  }
  if (t0 == null || t1 == null || t1 <= t0) return null;
  var fs = cnt / ((t1 - t0) / 1000);
  /* §∅ · the rate sets the decimation and every filter width below, so a rate outside the plausible band
     refuses the night. The old code put 135 Hz in its place, and no reader could tell the difference. */
  if (!(fs > 10 && fs < 1000)) {
    self.__ptErr = 'the stamps give an implausible rate of ' + fs.toFixed(1) + ' Hz';
    return null;
  }
  var k = Math.max(1, Math.round(fs / 64)),
    fsD = fs / k;
  // choose the best-SNR green channel (highest pulsatile-band power) on a probe
  var probe = [[], [], []],
    pc = 0,
    kk = 0;
  for (i = 1; i < L.length && pc < 4000; i++) {
    var ln = L[i];
    if (!ln) continue;
    if (kk++ % k) continue;
    var c = ln.split(';');
    if (c.length < 5) continue;
    probe[0].push(+c[2]);
    probe[1].push(+c[3]);
    probe[2].push(+c[4]);
    pc++;
  }
  function pulsatility(a) {
    if (a.length < 32) return -1;
    var b = movavg(a, Math.max(3, Math.round(fsD * 1.2))),
      m = 0,
      v = 0,
      j;
    for (j = 0; j < a.length; j++) m += a[j] - b[j];
    m /= a.length;
    for (j = 0; j < a.length; j++) {
      var z = a[j] - b[j] - m;
      v += z * z;
    }
    return v / a.length;
  }
  var chBest = 0,
    best = -1;
  for (var ch = 0; ch < 3; ch++) {
    var pv = pulsatility(probe[ch]);
    if (pv > best) {
      best = pv;
      chBest = ch;
    }
  }
  var col = 2 + chBest;
  var tArr = [],
    sArr = [];
  kk = 0;
  for (i = 1; i < L.length; i++) {
    var ln = L[i];
    if (!ln) continue;
    if (kk++ % k) continue;
    var c = ln.split(';');
    if (c.length <= col) continue;
    var t = isoMs(c[0]);
    if (t == null) continue;
    var v = +c[col];
    if (!isFinite(v)) continue;
    tArr.push(t);
    sArr.push(v);
  }
  var n = sArr.length;
  if (n < 128) return null;
  // 1. band-pass: baseline-wander removal (long MA) then upstroke smooth (short MA)
  var base = movavg(sArr, Math.max(3, Math.round(fsD * 1.5))),
    bp = new Float64Array(n);
  for (i = 0; i < n; i++) bp[i] = sArr[i] - base[i];
  var sm = movavg(bp, Math.max(1, Math.round(fsD * 0.05)));
  // 2. 5-point derivative (upstroke emphasis)  3. square  4. moving-window integrate (~150 ms)
  var der = new Float64Array(n);
  for (i = 2; i < n - 2; i++) der[i] = (2 * sm[i + 1] + sm[i + 2] - sm[i - 2] - 2 * sm[i - 1]) * (fsD / 8);
  var sq = new Float64Array(n);
  for (i = 0; i < n; i++) sq[i] = der[i] * der[i];
  var mwi = movavg(sq, Math.max(2, Math.round(fsD * 0.15)));
  // 5. adaptive dual-threshold detection with refractory + RR-searchback
  var refr = Math.max(1, Math.round(fsD * 0.3)); // 200 bpm ceiling
  var init = Math.min(n, Math.round(fsD * 2)),
    mx = 0,
    mnSum = 0;
  for (i = 0; i < init; i++) {
    if (mwi[i] > mx) mx = mwi[i];
    mnSum += mwi[i];
  }
  var SPKI = 0.25 * mx,
    NPKI = 0.5 * (mnSum / Math.max(1, init)),
    THR1 = NPKI + 0.25 * (SPKI - NPKI);
  var peaks = [],
    rrAvg = Math.round(fsD * 0.9),
    lastPk = -refr;
  function localMax(j) {
    return mwi[j] >= mwi[j - 1] && mwi[j] > mwi[j + 1];
  }
  for (i = 1; i < n - 1; i++) {
    if (localMax(i)) {
      var peak = mwi[i];
      if (peak > THR1 && i - lastPk >= refr) {
        peaks.push(i);
        SPKI = 0.125 * peak + 0.875 * SPKI;
        lastPk = i;
        if (peaks.length >= 2) {
          var rr = peaks[peaks.length - 1] - peaks[peaks.length - 2];
          if (rr > 0.5 * fsD && rr < 2.5 * fsD) rrAvg = Math.round(0.75 * rrAvg + 0.25 * rr);
        }
      } else NPKI = 0.125 * peak + 0.875 * NPKI;
      THR1 = NPKI + 0.25 * (SPKI - NPKI);
    }
    // searchback: overdue beat (>1.66×RR) → rescan the gap at half threshold
    if (peaks.length >= 1 && i - lastPk > Math.round(1.66 * rrAvg)) {
      var THR2 = 0.5 * THR1,
        bi = -1,
        bv = THR2;
      for (var j = lastPk + refr; j < i; j++) {
        if (j > 1 && j < n - 1 && localMax(j) && mwi[j] > bv) {
          bv = mwi[j];
          bi = j;
        }
      }
      if (bi > 0) {
        peaks.push(bi);
        SPKI = 0.25 * mwi[bi] + 0.75 * SPKI;
        lastPk = bi;
      }
    }
  }
  if (peaks.length < 20) return null;
  // 6. per-beat systolic amplitude (peak-to-trough of the band-passed signal) → SQI
  var sysAmp = [];
  for (var p = 0; p < peaks.length; p++) {
    var cc = peaks[p],
      a0 = Math.max(0, cc - refr),
      a1 = Math.min(n - 1, cc + refr),
      hi = -1e18,
      lo = 1e18,
      j;
    for (j = a0; j <= a1; j++) {
      if (sm[j] > hi) hi = sm[j];
      if (sm[j] < lo) lo = sm[j];
    }
    sysAmp.push(hi - lo);
  }
  var ampMed = median(sysAmp.slice()) || 1;
  // 7. PPI series with amplitude-SQI + Malik ectopy rejection → per-second HR
  var accepted = [],
    pairsSec = [];
  for (p = 1; p < peaks.length; p++) {
    var dtMs = tArr[peaks[p]] - tArr[peaks[p - 1]];
    if (dtMs <= 0) continue;
    var hr = 60000 / dtMs;
    if (!(hr >= HR_MIN && hr <= HR_MAX)) continue;
    var aq = sysAmp[p] / ampMed;
    if (aq < 0.35 || aq > 3.0) continue; // motion/artifact beat
    if (accepted.length >= 3) {
      var lm = median(accepted.slice(-8));
      if (Math.abs(dtMs - lm) / lm > 0.3) continue;
    } // Malik ectopy
    accepted.push(dtMs);
    pairsSec.push([secFloor(tArr[peaks[p]]), hr]);
  }
  if (pairsSec.length < 30) return null;
  var perSec = medMap(pairsSec);
  // 8. rolling-median (±2 s) spike cleanup — drop any second > 25 bpm off its local median
  var secs = Array.from(perSec.keys()).sort(function (a, b) {
      return a - b;
    }),
    vals = secs.map(function (s) {
      return perSec.get(s);
    }),
    out = new Map();
  for (var idx = 0; idx < secs.length; idx++) {
    var w = vals.slice(Math.max(0, idx - 2), Math.min(vals.length, idx + 3)).sort(function (a, b) {
        return a - b;
      }),
      med = w[w.length >> 1];
    if (Math.abs(vals[idx] - med) <= 25) out.set(secs[idx], vals[idx]);
  }
  return out.size >= 30 ? out : null;
}
/* INTEGRATED AUTOCORRELATION TIME of one series, in samples: τ_int = 1 + 2 Σ ρ(k), summed over the
   initial positive run of the autocorrelation (Geyer's initial-positive-sequence truncation) and capped
   at `maxLag`. `capped` says when the sum was still positive at the cap, which means the true τ_int is
   LARGER than the value returned — the page says so instead of quoting it as measured. A constant
   series has no autocorrelation to read and returns null (§∅), never 1. */
function tauInt(d, maxLag) {
  var n = d.length,
    mu = 0,
    i,
    k;
  for (i = 0; i < n; i++) mu += d[i];
  mu /= n;
  var c0 = 0;
  for (i = 0; i < n; i++) c0 += (d[i] - mu) * (d[i] - mu);
  if (!(c0 > 0)) return null;
  var L = Math.min(maxLag, n - 1),
    sum = 0;
  for (k = 1; k <= L; k++) {
    var ck = 0;
    for (i = 0; i + k < n; i++) ck += (d[i] - mu) * (d[i + k] - mu);
    var rho = ck / c0;
    if (!(rho > 0)) return { tau: 1 + 2 * sum, capped: false };
    sum += rho;
  }
  return { tau: 1 + 2 * sum, capped: true };
}
var BOOT_MIN_BLOCK = 30, // the block every earlier version of this page used — the floor, never shortened
  /* 900 lags of the shared-overlap series. That series is INDEXED, not timed: a gap removes seconds from
     it, so 900 indices span AT LEAST 900 s of wall-clock time and more on a gappy night. The old comment
     read "15 min", which is the floor and not the span (Tern batch 51, row O-1). Past this lag a
     difference series is drift, and the cap is reported. */
  BOOT_MAX_LAG = 900;
/* The block length for this night's bootstrap, from every pairwise difference the hat reads. */
function bootBlock(series, names) {
  var n = series[0].length,
    t = {},
    tmax = null,
    capped = false;
  for (var i = 0; i < names.length; i++) {
    for (var j = i + 1; j < names.length; j++) {
      var d = [];
      for (var k = 0; k < n; k++) d.push(series[i][k] - series[j][k]);
      var ti = tauInt(d, BOOT_MAX_LAG);
      t[names[i] + '|' + names[j]] = ti ? ti.tau : null;
      if (ti && (tmax == null || ti.tau > tmax)) tmax = ti.tau;
      if (ti && ti.capped) capped = true;
    }
  }
  var hiBlock = Math.max(BOOT_MIN_BLOCK, Math.floor(n / 20));
  var bl = tmax == null ? BOOT_MIN_BLOCK : Math.min(hiBlock, Math.max(BOOT_MIN_BLOCK, Math.ceil(2 * tmax)));
  /* THE BLOCK AND THE τ ARE COUNTED IN SAMPLES, NOT SECONDS, AND NOW SAY SO. `series` is indexed by
     the seconds the corners SHARE (`nightDerive` is handed the overlap keys), so one index step is
     one second only where that overlap has no gap. A gappy night therefore gets a block and a τ_int
     that are shorter in wall-clock time than their number suggests, and the old `blockSec` /
     `tauIntSec` names published a unit the figures never carried (Tern batch 12, S-3). */
  return {
    blockSamples: Math.min(n, bl),
    tauIntSamples: t,
    capped: capped,
    nEff: tmax == null ? null : n / tmax
  };
}
/* σ̂ AGAINST AVERAGING TIME. The hat re-solved on τ-second means of the three series, for τ in
   TAU_SEC. Only whole τ-second chunks of CONSECUTIVE seconds count: a chunk that spans a gap in the
   three-way overlap is not a τ-second mean, so it is dropped rather than averaged across the gap.
   Why the page needs it: white per-second error falls as 1/√τ, while error that lives at minutes —
   drift, or two devices that smooth HR over different windows — does not. A corner whose σ̂ holds up
   at τ = 60 s is carrying slow error, which a single σ̂ at τ = 1 s cannot separate from noise. Below
   TAU_MIN_N chunks a corner is null (§∅), never a σ̂ from too few means. */
var TAU_SEC = [1, 10, 30, 60, 300],
  TAU_MIN_N = 30;
function tauHat(series, names, ks) {
  var out = [],
    q;
  for (var ti = 0; ti < TAU_SEC.length; ti++) {
    var tau = TAU_SEC[ti],
      M = [],
      i = 0;
    for (q = 0; q < names.length; q++) M.push([]);
    while (i + tau <= ks.length) {
      if (ks[i + tau - 1] - ks[i] !== tau - 1) {
        // the chunk straddles a gap: restart at the first second after the gap
        var j = i + 1;
        while (j < i + tau && ks[j] - ks[j - 1] === 1) j++;
        i = j;
        continue;
      }
      for (q = 0; q < names.length; q++) {
        var sum = 0;
        for (var r = i; r < i + tau; r++) sum += series[q][r];
        M[q].push(sum / tau);
      }
      i += tau;
    }
    var row = { tau: tau, n: M[0].length, neg: null };
    if (M[0].length < TAU_MIN_N) {
      for (q = 0; q < names.length; q++) row[names[q]] = null;
      out.push(row);
      continue;
    }
    var s = hatN(M, names);
    for (q = 0; q < names.length; q++) row[names[q]] = s[names[q]];
    row.neg = s.neg;
    out.push(row);
  }
  return out;
}
// within-window block bootstrap CI of one real window's σ̂ (30-sample blocks)
function blockCI(hh, vv, oo, B) {
  var n = hh.length,
    bl = Math.min(n, 30),
    nb = Math.ceil(n / bl),
    acc = { h10: [], verity: [], o2: [] },
    b,
    kk,
    j;
  for (b = 0; b < B; b++) {
    var H = [],
      V = [],
      O = [];
    for (kk = 0; kk < nb; kk++) {
      var st = Math.floor(rnd() * (n - bl + 1));
      for (j = 0; j < bl; j++) {
        H.push(hh[st + j]);
        V.push(vv[st + j]);
        O.push(oo[st + j]);
      }
    }
    var s = tchSigmas(H, V, O);
    for (var di = 0; di < DKEYS.length; di++) {
      var d = DKEYS[di];
      if (s[d] != null) acc[d].push(s[d]);
    }
  }
  var out = {},
    point = tchSigmas(hh, vv, oo);
  for (var di = 0; di < DKEYS.length; di++) {
    var d = DKEYS[di];
    var a = acc[d].sort(function (p, q) {
      return p - q;
    });
    /* HAT-2 · a corner whose POINT is refused gets no interval, however many replicates kept it,
       and each interval says how many of the B replicates made it. */
    out[d] = point[d] != null && a.length >= 20 ? { lo: pct(a, 0.025), hi: pct(a, 0.975), kept: a.length } : null;
  }
  return out;
}
/* §∅ AN ABSENT RECORDING START IS NOT 1970. Every HR map below anchored its per-second grid on an
   or-zero `rec.t0Ms`, so a record whose stamp never parsed got the epoch and its whole night landed
   on the 1970 grid — next to no other corner, and the trio join then read no agreement for a reason
   it could not name. A finite start is the only start: anything else answers null and the caller
   refuses with a named reason. A measured start of 0 is still a start, so the test is finiteness and
   never truthiness. The helper is LOCAL and pure, because `tests/dex-tests.js` slices it out of this
   source and runs it. */
function _trioT0(rec) {
  var v = rec ? rec.t0Ms : undefined;
  return typeof v === 'number' && isFinite(v) ? v : null;
}
// PRODUCTION Verity HR — raw PPG → real PpgDex detector (parsePPG → 3-LED consensus
// feet → buildPPI → Malik correctRR) → per-second HR on the absolute floating-ms grid.
// PRODUCTION H10 HR — raw ECG → ECGDSP Pan–Tompkins QRS (parseECG → bandpass → detectPeaks)
// → RR → per-second HR on the absolute floating-ms grid. The paper's "gold leg" (the H10
// corner the whole three-cornered-hat method rests on) — not the device onboard HR.
/* ── §∅ · THE VALIDITY COMPANION TRAVELS WITH THE STREAM, AND THIS DERIVATION OBEYS IT ────────────
   Residue `2026-10-17-sample-parsers-called-without-their-sidecar`. `parseECG` has accepted the box's
   `…_ECGRUNS.txt` bytes since 2026-09-25 and attaches them as `rec.blankingSpans` in SAMPLE indices,
   half-open. ECGDex's own epoch path reads them; THIS derivation does not go through that path — it
   calls `bandpass` and `detectPeaks` itself — so a blanking run the box recorded reached the gold
   corner as signal. Measured over the corpus on 2026-10-20: every one of the 38 H10 `_ECGRUNS.txt`
   companions carries runs, 306 in all, so this is the stream where the omission costs a number.
   An RR interval that touches a blanked run does not describe one continuous stretch of signal, so
   per the §∅ discontinuity ruling it yields no value rather than a wrong one. The count rides out
   with the map, because a silent exclusion is the defect this repairs. */
function ecgHrMap(text, onPhase, runsText) {
  self.__ecgErr = null;
  try {
    if (onPhase) onPhase('parsing ECG');
    var rec = runsText ? ECGDSP.parseECG(text, { runsText: runsText }) : ECGDSP.parseECG(text);
    if (!rec || !rec.int16 || !rec.int16.length || !rec.fs) {
      self.__ecgErr = 'parseECG empty';
      return null;
    }
    if (onPhase) onPhase('QRS (Pan–Tompkins)');
    // on a lead whose main wave points down, the places come from a copy with the opposite sign, as in `analyze`
    var oriented = ECGDSP.detectOriented(rec.int16, rec.fs),
      bp = oriented.bp,
      peaks = oriented.peaks;
    if (!peaks || peaks.length < 20) {
      self.__ecgErr = 'QRS <20 peaks';
      return null;
    }
    var fs = rec.fs,
      t0 = _trioT0(rec),
      pairs = [],
      i;
    /* §∅ The host axis places a beat without the start stamp, so the gold corner refuses only when
       BOTH are absent — which is the state in which `t0 + k/fs` below would have read 1970. */
    if (t0 === null && typeof rec.tMsAt !== 'function') {
      self.__ecgErr = 'no t0Ms and no host axis — the beat clock has no anchor';
      return null;
    }
    /* The spans are the box's own, in sample indices; an interval [prev, cur] that overlaps one is
       dropped, which also drops a peak the detector found INSIDE a blanked run. */
    var spans = Array.isArray(rec.blankingSpans) ? rec.blankingSpans : null;
    /* The predicate is `ECGDSP.intersectsRun`, not a copy of it: the overlap rule is half-open on
       both sides and the node already owns one body for it. A mirror here would be the one line
       no gate compares. */
    var blanked = function (a0, a1) {
      return spans ? ECGDSP.intersectsRun(spans, a0, a1 - a0) : false;
    };
    /* TIME, not rate — see pat-feasibility-worker. `rec.tMsAt` rides the host axis where one
       exists and returns device time where none does; `t0 + k/fs` is the device clock
       unconditionally. ONE body, because the per-second HR keys and the per-second weight keys below
       have to ride the SAME clock — two copies of this rule is how they came apart. */
    var beatTMs = function (k) {
      return typeof rec.tMsAt === 'function' ? rec.tMsAt(peaks[k]) : t0 + (peaks[k] / fs) * 1000;
    };
    var dropped = 0;
    for (i = 1; i < peaks.length; i++) {
      if (blanked(peaks[i - 1], peaks[i] + 1)) {
        dropped++;
        continue;
      }
      var rr = ((peaks[i] - peaks[i - 1]) / fs) * 1000;
      if (!(rr > 250 && rr < 2200)) continue;
      var hr = 60000 / rr;
      if (!(hr >= HR_MIN && hr <= HR_MAX)) continue;
      pairs.push([secFloor(beatTMs(i)), hr]);
    }
    if (pairs.length < 30) {
      self.__ecgErr = 'HR beats <30';
      return null;
    }
    var perSec = medMap(pairs);
    var secs = Array.from(perSec.keys()).sort(function (a, b) {
        return a - b;
      }),
      vals = secs.map(function (s) {
        return perSec.get(s);
      }),
      out = new Map();
    for (var j = 0; j < secs.length; j++) {
      var win = vals.slice(Math.max(0, j - 2), Math.min(vals.length, j + 3)).sort(function (a, b) {
          return a - b;
        }),
        med = win[win.length >> 1];
      if (Math.abs(vals[j] - med) <= 20) out.set(secs[j], vals[j]);
    }
    if (out.size < 30) {
      self.__ecgErr = 'post-clean <30';
      return null;
    }
    // fused-hat: per-second artifact confidence for THIS corner (density × SQI, AF-safe) — TCH-FUSED-ROBUST-HAT
    /* ∅ THE JOIN READ TWO CLOCKS. `beatConfidence` keyed its seconds on `peaks[k] / fs` alone,
       which is the device clock, while the HR map above keys on `beatTMs`. On a night the host axis
       corrects, the two key sets drift apart and the join at the fused hat reads no weight for a
       second that carries HR. The per-beat axis below is the SAME body the HR keys ride, so the two
       key sets agree by construction rather than by coincidence — CLAUDE.md §🔒.7. */
    var beatMs = new Float64Array(peaks.length);
    for (var _bk = 0; _bk < peaks.length; _bk++) beatMs[_bk] = beatTMs(_bk);
    var conf = ECGDSP.hrConfidence ? ECGDSP.hrConfidence(rec.int16, bp, peaks, fs, t0, beatMs) : null;
    return { hr: out, conf: conf, mainWave: oriented.wave, blanking: { spans: spans ? spans.length : null, intervalsDropped: dropped }, rec: rec };
  } catch (e) {
    self.__ecgErr = (e && e.message) || '' + e;
    return null;
  }
}
/* The PPG side needs no span rule out here: `parsePPG` merges the companion's runs into the node's
   own per-sample validity and the detector downstream of it already reads that. Passing the bytes IS
   the repair; the 111 Verity companions in the corpus record 0 runs, so no Verity number moves today
   and the ring's raw pleth, where 85 of 164 companions do record runs, is the one that can. */
/* ── ONE HAT OVER EVERY CORNER THE NIGHT CARRIED ─────────────────────────────────────────────────
   Owner, 2026-11-29: "muse is not supposed to be extra, if you have any combination of sensors, 3 it
   will be 3 corner hat. If you have 5 it will be 5 corner hat. Just add more n."
   So the night's corners are the streams it carried, in `CORNERS` order. Three or more are solved as
   ONE hat over the seconds they all share. Fewer than three refuse by name. This replaces the split of
   board #8984, where a three-corner headline stood beside a separate four-corner panel on a narrower
   grid. With one hat, every σ̂ on the page describes the same seconds.

   🔴 THE H10 · VERITY · O2RING NIGHT DOES NOT MOVE. For exactly that corner set `hatN` calls
   `tchSigmas`, the classic hat this page has always published. Every other set goes to
   `AnalysisStats.nCornerHat`, which solves v_ij = σ²_i + σ²_j by least squares over every measured
   pair. At N = 3 that solver IS the classic hat (the suite pins the identity). At N ≥ 4 the extra
   pairs give the fit degrees of freedom, and `residual` reads them.

   ONE STATISTIC: the pair variances are the PLAIN difference variances that `tchSigmas` uses.
   ∅ A pair that cannot be measured is LEFT OUT rather than squared to zero. The solver then refuses
   by name, and every corner reads null with that reason. A new device is one more entry in
   `CORNERS`, one more map in `runRealNight`, and one more row in the page's `DEV` table. */
var CORNERS = ['h10', 'verity', 'o2', 'forehead'];
var CLASSIC_SET = 'h10,verity,o2';
/* `names` always arrives in `CORNERS` order, so `a|b` below is the canonical pair key everywhere. */
/* ∅ HAT-7 · the N-corner twin of `_finiteSecondsF`. A second needs a finite number from EACH corner;
   `null - x` is `-x`, so a null second was a second of 0 bpm in each pair variance, and one NaN
   second refused the full hat as `pair-variance-absent`. The others leave the hat and are counted.
   With no such second the input passes through untouched. */
function _finiteRowsN(series) {
  var n = series[0].length,
    keep = [],
    k,
    q;
  for (k = 0; k < n; k++) {
    for (q = 0; q < series.length; q++) if (!(typeof series[q][k] === 'number' && Number.isFinite(series[q][k]))) break;
    if (q === series.length) keep.push(k);
  }
  if (keep.length === n) return { series: series, n: n, excluded: 0 };
  return {
    series: series.map(function (s) {
      return keep.map(function (kk) {
        return s[kk];
      });
    }),
    n: keep.length,
    excluded: n - keep.length
  };
}
function cornerPairVars(series, names) {
  var pairVar = {};
  for (var i = 0; i < names.length; i++) {
    for (var j = i + 1; j < names.length; j++) {
      var d = [];
      for (var k = 0; k < series[i].length; k++) d.push(series[i][k] - series[j][k]);
      var v = variance(d);
      if (isFinite(v)) pairVar[names[i] + '|' + names[j]] = v;
    }
  }
  return pairVar;
}
/* σ̂ per corner, flat (`out.h10`, `out.forehead`, …) like `tchSigmas`, plus `neg`, the classic
   three-pair `vars` when the H10/Verity/O2 pairs exist, and the solver's own result as `hat`. */
function hatN(series, names) {
  if (names.join(',') === CLASSIC_SET) return tchSigmas(series[0], series[1], series[2]);
  var K = self.AnalysisStats;
  if (!K || typeof K.nCornerHat !== 'function') {
    throw new Error('sensor-trio-worker: AnalysisStats.nCornerHat unavailable — the N-corner hat is not computable and no local copy is kept');
  }
  var fr = _finiteRowsN(series);
  var pv = cornerPairVars(fr.series, names);
  var hat = K.nCornerHat(pv, names, { windows: fr.n, unit: 'bpm^2' });
  /* `neg` is null when the hat refused: no corner has a variance to judge, the rule of `cornersFrom`. */
  var res = { neg: hat.ok ? false : null, hat: hat, reason: hat.ok ? null : hat.reason || 'refused' };
  res.n = fr.n;
  res.excluded = { nonFiniteSample: fr.excluded };
  res.cornerReason = {};
  for (var i = 0; i < names.length; i++) {
    var sg = hat.ok && hat.sigma ? hat.sigma[names[i]] : null;
    res[names[i]] = Number.isFinite(sg) && sg > 0 ? sg : null;
    /* the hat's own reason for the whole refusal, else the corner's own */
    res.cornerReason[names[i]] = res[names[i]] != null ? null : !hat.ok ? res.reason : cornerWhy(hat.variance[names[i]], fr.n);
    if (hat.ok && res[names[i]] == null) res.neg = true;
  }
  if (isFinite(pv['h10|verity']) && isFinite(pv['h10|o2']) && isFinite(pv['verity|o2'])) res.vars = { hv: pv['h10|verity'], ho: pv['h10|o2'], vo: pv['verity|o2'] };
  return res;
}
/* The page's matrix panel reads the solver's full result: the pairwise variances, the sub-hats and
   the residual. A classic night solved through `tchSigmas` gets the same solver run once more on the
   same pairs, so the panel draws every night, not only a night with four corners. */
function panelHat(s, series, names, ks) {
  var K = self.AnalysisStats;
  var hat = s.hat;
  if (!hat) {
    if (!K || typeof K.nCornerHat !== 'function') return { ok: false, reason: 'AnalysisStats.nCornerHat unavailable — no local copy of the solver is kept', seconds: ks.length };
    hat = K.nCornerHat(cornerPairVars(series, names), names, { windows: ks.length, unit: 'bpm^2' });
  }
  hat.names = names.slice();
  hat.seconds = ks.length;
  hat.spanMin = Math.round((ks[ks.length - 1] - ks[0]) / 60);
  return hat;
}
/* ∅ A CORNER A GATE NULLED IS NULLED ON EVERY PANEL. The H10 lead gate removes the headline σ, and the
   matrix panel and the beat reference are solved from the same raw series, so each would still publish the
   gated corner as a device figure. The σ, the bias and the hat of that corner go null, and `cornerReason`
   carries the gate's own words. The solved `variance` stays, which is how `negative-variance` already
   reads, and so do the correlations, which are what the gate judged. The other corners do not move.
   PURE: it returns copies, because `panelHat` can hand back the headline solve's own object. */
function gateCorner(k, why, nhat, reference) {
  var without = function (o) {
    if (!o || !(k in o)) return o;
    var c = Object.assign({}, o);
    c[k] = null;
    return c;
  };
  var reasoned = function (o) {
    var c = Object.assign({}, o && o.cornerReason);
    c[k] = why;
    return c;
  };
  var gateHat = function (h) {
    return h && h.sigma && k in h.sigma ? Object.assign({}, h, { sigma: without(h.sigma), cornerReason: reasoned(h) }) : h;
  };
  var gateRef = function (r) {
    return r && r.ok ? Object.assign({}, r, { sigma: without(r.sigma), bias: without(r.bias), hat: without(r.hat), cornerReason: reasoned(r) }) : r;
  };
  var n2 = gateHat(nhat);
  if (n2 && Array.isArray(n2.subHats)) n2 = Object.assign({}, n2, { subHats: n2.subHats.map(gateHat) });
  var r2 = gateRef(reference);
  if (r2 && r2.ok && r2.fourWay) r2.fourWay = gateRef(r2.fourWay);
  return { nhat: n2, reference: r2 };
}
/* The block bootstrap over N corners. The draw order is the order the three-corner loop always used
   (one `rnd()` per block, the blocks appended in turn), so the classic night's CI does not move. */
function bootCIN(series, names, B, bl) {
  var n = series[0].length,
    nb = Math.ceil(n / bl),
    acc = {},
    b,
    kk,
    j,
    q;
  for (q = 0; q < names.length; q++) acc[names[q]] = [];
  for (b = 0; b < B; b++) {
    var R = [];
    for (q = 0; q < names.length; q++) R.push([]);
    for (kk = 0; kk < nb; kk++) {
      var st = Math.floor(rnd() * (n - bl + 1));
      for (j = 0; j < bl; j++) for (q = 0; q < names.length; q++) R[q].push(series[q][st + j]);
    }
    var sb = hatN(R, names);
    for (q = 0; q < names.length; q++) if (sb[names[q]] != null) acc[names[q]].push(sb[names[q]]);
  }
  /* HAT-2 · mirrors `AnalysisStats.tchBlockBootstrapCI`: the interval follows the point. The point
     draws nothing from `rnd`, so the draw order of the replicates above does not move. */
  var ci = {},
    point = hatN(series, names);
  for (q = 0; q < names.length; q++) {
    var sorted = acc[names[q]].sort(function (x, y) {
      return x - y;
    });
    ci[names[q]] = point[names[q]] != null && sorted.length >= 20 ? { lo: pct(sorted, 0.025), hi: pct(sorted, 0.975), kept: sorted.length } : null;
  }
  return ci;
}

/* ── THE FOREHEAD CORNER — the Muse S Athena optics, through the SAME HR path ────────────────────
   The headband's recorder writes one `_RAW.txt` of device frames, and the optical samples exist only
   inside them, so `PATAlign.decodeMuseOptics` streams them into the per-sample layout
   `PPGDSP.parsePPG` already takes. From there the corner runs the SAME `ppgHrMapReal` as the wrist
   and the ring: same 3-LED consensus, same `buildPPI`, same Malik correction, same per-second grid
   and the same spike cleanup. Only the two stated constants of `PATAlign.FOREHEAD` differ, and
   PpgDex measured both (`ppgdex-app.js`): sign -1, foot re-timed at 3 Hz.
   ∅ Every refusal is NAMED and none of them is an empty corner: no deps (`museReason`), a decode
   that found no optical record (the decoder's own `no-row` / `no-optical-record`), or an HR path
   that dropped out (`__ppgErr`). The caller reads null plus the reason, never a zero-length leg. */
async function museHrMap(f, onPhase, runsText) {
  if (!HAVE_MUSE) return { hr: null, reason: self.__museErr || 'muse-frame.js / pat-align.js not loaded' };
  if (!HAVE_PPGDSP) return { hr: null, reason: 'PPGDSP unavailable — the forehead corner runs the same HR path as the wrist' };
  try {
    if (onPhase) onPhase('decoding Muse frames');
    var dec = await PATAlign.decodeMuseOptics(f);
    if (!dec || !dec.text) return { hr: null, reason: (dec && dec.reason) || 'no-optical-record', info: dec ? dec.info : null };
    var F = ppgHrMapReal(dec.text, onPhase, runsText, { sign: PATAlign.FOREHEAD.sign, footHiHz: PATAlign.FOREHEAD.footHiHz });
    if (!F || !F.hr) return { hr: null, reason: self.__ppgErr || 'forehead HR path produced no per-second grid', info: dec.info || null };
    return { hr: F.hr, conf: F.conf || null, signStated: F.signStated, footHiHz: F.footHiHz, axis: F.axis || null, info: dec.info || null, reason: null };
  } catch (e) {
    return { hr: null, reason: String((e && e.message) || e) };
  }
}

/* `opts` is OPTIONAL and LAST (§🧪), so every existing two- and three-argument call is unchanged.
   The forehead corner is the one caller that passes it, with the two constants PpgDex measured and
   `PATAlign.FOREHEAD` states:
     sign      forces the channel polarity. The headband reports RECEIVED light, which FALLS at
               systole, so a vote over its channels can pick the wrong sign on a low-perfusion
               forehead waveform. A STATED sign is not a vote, and the stamp below says so rather
               than reporting a unanimous set that was never counted (§∅).
     footHiHz  re-times the foot in the narrower pulse band. Absent, `rec.footHiHz` stays unset and
               the 0.5-8 Hz foot ships, which is what the ring and the wrist corners want. */
function ppgHrMapReal(text, onPhase, runsText, opts) {
  self.__ppgErr = null;
  var _o = opts || {},
    _sign = _o.sign === 1 || _o.sign === -1 ? _o.sign : null;
  try {
    if (onPhase) onPhase('parsing PPG');
    var rec = runsText ? PPGDSP.parsePPG(text, { runsText: runsText }) : PPGDSP.parsePPG(text);
    if (rec && _o.footHiHz > 0) rec.footHiHz = _o.footHiHz;
    if (!rec || !rec.ch || !rec.ch.length || !rec.n) {
      self.__ppgErr = 'parsePPG empty';
      return null;
    }
    var perCh = [];
    for (var ci = 0; ci < rec.ch.length; ci++) {
      if (onPhase) onPhase('beat-detect LED ' + (ci + 1) + '/' + rec.ch.length);
      perCh.push(_sign ? PPGDSP.detectChannel(rec.ch[ci], rec.fs, _sign) : PPGDSP.detectChannel(rec.ch[ci], rec.fs));
    }
    /* CONSENSUS POLARITY — the order follows `analyze` (apply, then pick). This site picks by
       bandpassed VARIANCE, which a sign flip leaves unchanged, so the order decides nothing here;
       the vote below is what moves. The call is a no-op on a unanimous set and on a 1-1 split.
       ∅ READ THE SIGNS BEFORE THE PASS. The pass rewrites the dissenting channel to carry the
       majority sign, so a read taken after it reports every set unanimous — row
       2026-11-05-two-consensus-legs-record-a-count-with-no-shape states that for the printed legs,
       and the return count alone cannot separate a 1-1 tie from agreement, because the pass
       abstains on both and returns 0. */
    /* 🔴 A STATED SIGN IS NOT A VOTE, AND THE SKIP IS THE STAMP ALONE. With `opts.sign` every channel
       was detected under that one sign already, so the set is unanimous BY CONSTRUCTION: `signsOf`
       reports that one sign, and the pass then abstains, exactly as the paragraph above describes for
       any unanimous set. Those three calls therefore stay on every path, unchanged. What a stated sign
       must NOT produce is the `unanimous` STAMP, which would report an agreement that nobody counted —
       the precise misreading the POL_TEXT table on the page is written to prevent. So the stamp below
       stays null under a stated sign, and the sign travels as its own field for the page to say out
       loud. */
    var polVote = PPGDSP.polarityVote(perCh, rec.fs);
    var polSigns = polVote.signs;
    var polMaj = polVote.maj;
    var polCorrected = PPGDSP.applyConsensusPolarity(
      perCh,
      function (i, sgn) {
        return PPGDSP.detectChannel(rec.ch[i], rec.fs, sgn);
      },
      rec.fs
    );
    /* The labelling is PROVENANCE, not the measurement, so its absence nulls the stamp and never the
       corner: `stampLine(null)` reads "consensus polarity: not read" on the surface. The asymmetry
       with `pat-feasibility-worker.js`, which calls the same module unguarded, is this function's own
       `catch` — it swallows a throw into `self.__ppgErr` and returns null, which drops the corner and
       skips the night. That is the silent disablement CLAUDE.md §👥.3 warns about, and a visible
       "not read" is the opposite of it. */
    var polStamp = !_sign && typeof ConsensusDissent !== 'undefined' && ConsensusDissent ? ConsensusDissent.stampOf(polSigns, polMaj, polCorrected) : null;
    var sel = 0,
      best = -1;
    for (ci = 0; ci < perCh.length; ci++) {
      var bpw = perCh[ci] && perCh[ci].bp;
      if (!bpw || !bpw.length) continue;
      var st = Math.max(1, Math.floor(bpw.length / 40000)),
        m = 0,
        v = 0,
        cnt = 0,
        kk;
      for (kk = 0; kk < bpw.length; kk += st) {
        m += bpw[kk];
        cnt++;
      }
      m /= cnt || 1;
      for (kk = 0; kk < bpw.length; kk += st) {
        var z = bpw[kk] - m;
        v += z * z;
      }
      v /= cnt || 1;
      if (v > best) {
        best = v;
        sel = ci;
      }
    }
    if (onPhase) onPhase('3-LED consensus');
    /* @polarity-decision applies
       The trio export’s 3-LED consensus now votes over three channels of one polarity. */
    var cons = PPGDSP.consensusBeats(perCh, sel, rec.fs);
    if (!cons || !cons.feet || cons.feet.length < 20) {
      self.__ppgErr = 'consensus <20 feet';
      return null;
    }
    var n = rec.n,
      footSec = cons.feet.map(function (f) {
        var i0 = Math.floor(f),
          i1 = Math.min(n - 1, i0 + 1),
          fr = f - i0;
        return rec.relSec[i0] * (1 - fr) + rec.relSec[i1] * fr;
      });
    if (onPhase) onPhase('PPI + Malik correction');
    var b = PPGDSP.buildPPI(footSec);
    /* PG-1: a beat at a clock step whose rows carry no time gives no interval, on either side. */
    if (rec.stepAbsent) {
      var _stepBad = PPGDSP.stepAbsentBeats(cons.peaks, cons.feet, rec.stepAbsent),
        _timed = function (_, k) {
          return !_stepBad.has(k) && !_stepBad.has(k + 1);
        };
      if (_stepBad.size) b = { rr: b.rr.filter(_timed), tt: b.tt.filter(_timed) };
    }
    if (!b || !b.rr || b.rr.length < 20) {
      self.__ppgErr = 'buildPPI <20';
      return null;
    }
    /* ⚠️ `corr.tt`, NOT `b.tt`. Since punch list #2, `correctRR` EXCLUDES rejected intervals rather
       than filling them, so `nn` is the kept subset and is SHORTER than the input. Pairing it with
       the input's `b.tt` by index would silently misalign every beat after the first rejection — and
       `flags` is still INPUT-aligned, so the old `if (fl[i]) continue` would skip the wrong entries.
       Both are fixed here: take the corrected time axis, and drop the skip because the corrector has
       already removed what it rejected. */
    var corr = PPGDSP.correctRR(b.rr, b.tt),
      nn = corr.nn,
      tt = corr.tt,
      t0 = _trioT0(rec),
      pairs = [],
      i;
    /* §∅ This corner has no second clock: `tt` is seconds from the recording start, so with no start
       there is no absolute second to key. The corner says so rather than keying on 1970. */
    if (t0 === null) {
      self.__ppgErr = 'no t0Ms — the per-second HR grid has no anchor';
      return null;
    }
    for (i = 0; i < nn.length; i++) {
      var hr = 60000 / nn[i];
      if (!(hr >= HR_MIN && hr <= HR_MAX)) continue;
      pairs.push([secFloor(t0 + tt[i] * 1000), hr]);
    }
    if (pairs.length < 30) {
      self.__ppgErr = 'HR beats <30';
      return null;
    }
    var perSec = medMap(pairs);
    // rolling-median (\u00b12 s) spike cleanup \u2014 drop any second > 20 bpm off its local median (motion/artifact)
    var secs = Array.from(perSec.keys()).sort(function (a, b) {
        return a - b;
      }),
      vals = secs.map(function (s) {
        return perSec.get(s);
      }),
      out = new Map();
    for (var j = 0; j < secs.length; j++) {
      var win = vals.slice(Math.max(0, j - 2), Math.min(vals.length, j + 3)).sort(function (a, b) {
          return a - b;
        }),
        med = win[win.length >> 1];
      if (Math.abs(vals[j] - med) <= 20) out.set(secs[j], vals[j]);
    }
    if (out.size < 30) {
      self.__ppgErr = 'post-clean <30';
      return null;
    }
    // fused-hat: per-second Verity confidence (density × per-foot SQI, AF-safe) — TCH-FUSED-ROBUST-HAT.
    // Catches any residual PPG over-detection the optical-refractory fix leaves. feet-as-samples so
    // beatConfidence's second-keys align with the HR map's secFloor(t0 + footSec*1000).
    /* THE FEET ARE FRACTIONAL AND `beatSQI` READS WHOLE SAMPLES (board #27312). A fractional index
       reads `undefined`, so each beat had no quality value and each second got the weight 1. With one
       voting channel the feet belong to the VOTER, so the quality is read there. */
    var _sqiFeet = cons.feet.map(function (f) {
      return Math.round(f);
    });
    var _sqiCh = cons.singleChannel ? PPGDSP.voterRefIdx(sel, perCh, rec.fs).idx : sel;
    var _sqi = PPGDSP.beatSQI ? PPGDSP.beatSQI(perCh[_sqiCh].bp, _sqiFeet, rec.fs, null, cons.agree || null) : null;
    var conf =
      PPGDSP.beatConfidence && _sqi
        ? PPGDSP.beatConfidence(
            footSec.map(function (s) {
              return Math.round(s * rec.fs);
            }),
            _sqi,
            rec.fs,
            t0
          )
        : null;
    /* ∅ The polarity condition this stream was read under, beside the HR it produced. The ring's raw
       pleth also arrives here and is ONE channel, so its stamp reads `alone` by construction and the
       handler publishes only the Verity one — a two-key container holding a derivable constant and a
       null is the empty container §∅ forbids. */
    /* ── THE AXIS STATUS THIS STREAM WAS PLACED UNDER (row
       2026-11-26-the-forehead-corner-publishes-no-axis-status) ────────────────────────────────────
       `parsePPG` builds `DexClock.hostAxis` over the row anchors, and `relSec` — which the per-second
       grid below rides — takes its correction. This function read none of it, so a reader of the
       night page could not tell a corrected optical map from a drawn one. Clock Contract §7 asks a
       consumer to read `independent` before it trusts a rate, and this path read nothing at all.
       Osprey measured the forehead corner over 4 Muse segments of 1.61 h to 7.41 h (board #9315):
       all four read `ok`, `applied` and `independent` true, so the CORRECTION runs. The gap is the
       REPORT. `quantizedShare` reads 0.929 on all four, so `clock.js` calls the device column DRAWN
       and nulls `ppm` BY DESIGN with its own reason — which is why `drawnColumn.ppm` travels under
       its own name here. A surface must not print that null as a 0, and must not read the drawn
       figure as a rate (§∅).
       EVERY FIELD IS `== null ? null`, never a `false` or a `0` default: an axis object that lacks a
       key is unknown, and the three states a reader needs are true, false and nobody-measured. */
    /* `_b3` KEEPS THIS READ A PASS-THROUGH, and the shape is load-bearing twice over. §∅ wants three
       states — true, false and nobody-measured — so an absent key must normalise to null and a
       measured `false` must survive. Written inline as `_ha.independent === true` the same arithmetic
       reads as a GATE to the drawn-axis consumer ratchet (`clock · drawn-axis · source-scan`), whose
       classifier counts `.independent === true` and `.independent ?` as a refusal site. This file
       refuses nothing: it REPORTS. The helper takes the value, so the ratchet's own
       `a null-normalisation is NOT a gate` arm is what classifies this read, which is the truth about
       it. The file also reads `deviceDrawn`, the provenance key `clock.js` publishes, so a later edit
       that does gate here carries the discriminator the ratchet asks for. */
    var _ha = rec.hostAxis || null,
      _hz = function (v) {
        return v == null || (typeof v === 'number' && !isFinite(v)) ? null : v;
      },
      _b3 = function (v) {
        return v == null ? null : v === true;
      };
    var axis = _ha
      ? {
          ok: _b3(_ha.ok),
          applied: _b3(_ha.applied),
          drawn: _b3(_ha.drawn),
          /* THE PROVENANCE KEY, which is the one a consumer is required to refuse on. `ppgdex-dsp.js`
             emits it only when the column is drawn or unmeasured, so an ABSENT `deviceDrawn` beside a
             `drawn: false` is itself the measured-not-drawn answer, and the page states the two
             together rather than reading the absence as unknown. */
          deviceDrawn: _b3(_ha.deviceDrawn),
          independent: _b3(_ha.independent),
          timingSource: _ha.timingSource || null,
          anchors: _hz(_ha.anchors),
          /* The axis's OWN rate, which `clock.js` nulls on a drawn column, and the figure it parks
             under `drawnColumn` in that case. Two fields, because they are two different claims: a
             rate a consumer may spend, and a number it may only report. */
          ppm: _hz(_ha.ppm),
          drawnPpm: _ha.drawnColumn ? _hz(_ha.drawnColumn.ppm) : null,
          ppmReason: _ha.ppmReason || null,
          /* The constant the differential form took off the series (#6012). It is the measured size
             of the old disagreement between `t0Ms` and sample 0 on this stream, and it carries its
             own refusal reason, so a null never reads as a measured 0. */
          startCorrectionMs: _hz(_ha.startCorrectionMs),
          startCorrectionReason: _ha.startCorrectionReason || null,
          reason: _ha.reason || null
        }
      : null;
    return { hr: out, conf: conf, polarity: polStamp, signStated: _sign, footHiHz: _o.footHiHz > 0 ? _o.footHiHz : null, axis: axis };
  } catch (e) {
    self.__ppgErr = (e && e.message) || '' + e;
    return null;
  }
}
/* ── THE RING'S OWN BEATS: per-second HR from the O2Ring's `156` beat markers ─────────────────────────────
   The firmware inserts one `156` row per detected beat into the raw _PPG.txt; `parsePPG` separates the isolated
   ones from the waveform and publishes their times as `beatMarkerSec` (ppgdex-dsp.js markO2BeatMarkers). They
   run through the same PPI → Malik → per-second median → ±2 s cleanup as `ppgHrMapReal`. A marker records the
   firmware's DETECTION instant, a fixed latency: sound for intervals, which is all HR uses, never for PAT.
   Measured 2026-09-26 on 2026-09-25 (22,729 markers), the O2Ring corner σ̂ against the H10 + Verity:
   _SPO2.csv pulse 3.19 bpm · raw pleth via PPGDSP feet 1.98 · the markers 1.33. The CSV is a smoothed 1 Hz
   integer; most of the ring's apparent noise was that summary, not the sensor. */
function o2MarkerHrMap(text, runsText) {
  try {
    var rec = runsText ? PPGDSP.parsePPG(text, { runsText: runsText }) : PPGDSP.parsePPG(text);
    var ms = rec && rec.beatMarkerSec;
    if (!ms || ms.length < 30) return null;
    var b = PPGDSP.buildPPI(Array.from(ms));
    if (!b || !b.rr || b.rr.length < 20) return null;
    var corr = PPGDSP.correctRR(b.rr, b.tt),
      t0 = _trioT0(rec),
      pairs = [],
      i;
    /* §∅ The marker times are seconds from the recording start too, so the ring's own-beat corner
       refuses the night with no start rather than publishing one keyed on 1970. This function has no
       error channel of its own, so the refusal is the null every other refusal here returns. */
    if (t0 === null) return null;
    for (i = 0; i < corr.nn.length; i++) {
      var hr = 60000 / corr.nn[i];
      if (hr >= HR_MIN && hr <= HR_MAX) pairs.push([secFloor(t0 + corr.tt[i] * 1000), hr]);
    }
    if (pairs.length < 30) return null;
    var per = medMap(pairs),
      secs = Array.from(per.keys()).sort(function (a, c) {
        return a - c;
      }),
      vals = secs.map(function (k) {
        return per.get(k);
      }),
      out = new Map();
    for (var j = 0; j < secs.length; j++) {
      var win = vals.slice(Math.max(0, j - 2), Math.min(vals.length, j + 3)).sort(function (a, c) {
          return a - c;
        }),
        med = win[win.length >> 1];
      if (Math.abs(vals[j] - med) <= 20) out.set(secs[j], vals[j]);
    }
    return out.size >= 30 ? out : null;
  } catch {
    return null;
  }
}
/* ── THE SECONDS THE BEAT REFERENCE NEVER SCORED, COUNTED AND MARKED ────────────────────────────
   Row `2026-11-26-the-chest-fault-flag-misses-the-seconds-that-carry-the-over-read`. The page's
   chest fault flag reads `h10Fault: null` on all 11 four-corner nights, because
   `h10FailureClass` keys on the shape of the solved sigma and the correlations, and no night here
   trips it. Meanwhile the seconds that carry a median 87 % of the chest excess are exactly the
   seconds the beat reference never scored (#9332): restricting the solve to the reference's own
   key set drops the median chest ratio from 3.84 to 1.32. So the defect is REPORTING. Nothing on
   the page says which seconds the reference missed, and a reader cannot tell a clean key set from
   one the reference dropped a third of.
   This counts them, per key set, and it keys the count on the SAME disagreement
   `trio-reference.js consensusPairs` already tests: a second carries a reference value only when
   our ECG beat and the H10 firmware RR agree within `TrioReference.AGREE_MS`. A second the solve
   scores and the reference does not is UNMARKED, and this is the count of those.
   🔴 KEYED ON THE CONSENSUS, NEVER ON THE HAT'S OWN OUTPUT (Kestrel #9393 item 2). A flag tuned on
   the sigma it explains would mark whatever makes the ratio read well, and it would then carry no
   information about the beats.
   🔴 THE HEADLINE SIGMA DOES NOT MOVE (board #8984, decision 1). This is a count beside it, over
   the key sets the two panels already use, and it feeds no estimator.
   ∅ A night with no beat reference carries `state: null` with the reference's own reason, never a
   `false` and never a 0 share: nobody scored those seconds either way. */
function consensusShare(REF, maps) {
  var keys = 0,
    scored = 0;
  maps[0].forEach(function (_, sec) {
    for (var q = 1; q < maps.length; q++) if (!maps[q].has(sec)) return;
    keys++;
    if (REF.has(sec)) scored++;
  });
  return keys ? { seconds: keys, scored: scored, unmarked: keys - scored, share: (keys - scored) / keys } : null;
}
/* The firmware-RR reference for one night (residue 2026-09-26-tch-hat-misattributes-shared-optical-error).
   ECGDex's beats and the H10 firmware's beats, paired in time; the intervals the two detectors agree on
   within 8 ms give a per-second reference HR. Each corner's σ is its SD against that reference over the
   seconds all four share. The H10's σ is a LOWER BOUND: the reference is built from its own beats. */
async function nightReference(f, rec, H, V, O, pg, M) {
  if (!f.h10rr) return { ok: false, reason: 'no H10 _RR.txt was selected for this night' };
  if (!rec) return { ok: false, reason: 'the H10 corner was not read from its raw _ECG.txt, so there are no ECGDex beats to pair with the firmware' };
  if (typeof TrioReference === 'undefined' || !TrioReference || typeof TrioReference.buildReference !== 'function')
    return { ok: false, reason: 'trio-reference.js did not load in this worker' + (self.__trioRefErr ? ': ' + self.__trioRefErr : '') };
  pg('beat reference · ECGDex × H10 firmware');
  try {
    var dev = ECGDSP.parseDeviceRR(await f.h10rr.text());
    if (!dev || !dev.length) return { ok: false, reason: 'the H10 _RR.txt holds no intervals' };
    var B = TrioReference.buildReference(rec, ECGDSP.analyze(rec, null), dev, TrioReference.REF_AXIS_DEFAULT);
    if (!B.ok) return { ok: false, reason: B.reason };
    var s = TrioReference.scoreSeries(B.REF, H, V, O);
    if (!s.ok) return { ok: false, reason: s.reason, n: s.n };
    /* THE SAME-SECONDS REFERENCE, beside the headline and never over it (row
       `2026-11-26-four-corner-hat-still-over-reads-the-chest`). `solveFourCorners` builds its hat
       over the FOUR-way overlap while the reference above rides the three-way one, so a ratio of
       the two sigmas compared two different second sets. This second scoring restricts the key set
       to the seconds the forehead corner also covers, which makes the ratio a same-seconds figure.
       🔴 The headline `sigma` above keeps the three-way key set, by board #8984 decision 1: a fourth
       corner can only narrow the intersection, so routing the headline through it would move a
       published number on every four-signal night to answer a question about a new panel.
       ∅ A night with no forehead corner carries a NAMED refusal here rather than an absent field,
       so a reader can tell "no fourth corner" from "the four-way overlap fell under the floor". */
    var f4 = M && typeof M.has === 'function' ? TrioReference.scoreSeries(B.REF, H, V, O, [M]) : null;
    var fourWay = f4
      ? f4.ok
        ? { ok: true, n: f4.n, sigma: f4.trueSd, bias: f4.bias, rho: f4.rho, hat: f4.hat }
        : { ok: false, reason: f4.reason, n: f4.n }
      : { ok: false, reason: 'the night carried no forehead corner, so no four-way reference exists', n: null };
    /* THE CONSENSUS FLAG, over both panels' own key sets (row
       `2026-11-26-the-chest-fault-flag-misses-the-seconds-that-carry-the-over-read`). See
       `consensusShare` above for why the count keys on the beat consensus and on nothing the hat
       produced. `three` runs over the three-way key set the headline sigma rides, and `four` over
       the four-way set the four-corner panel rides, so a reader holds the share beside each number
       rather than one share standing for both.
       ∅ `four` is null with its own reason on a night that carried no forehead corner, so the page
       can tell "no fourth corner" from "the reference scored every four-way second". */
    var cThree = consensusShare(B.REF, [H, V, O]),
      cFour = M && typeof M.has === 'function' ? consensusShare(B.REF, [H, V, O, M]) : null;
    var consensus = {
      agreeMs: TrioReference.AGREE_MS,
      state: cThree ? cThree.unmarked > 0 : null,
      reason: cThree ? null : 'the three corners shared no second, so no second is marked or unmarked',
      three: cThree,
      four: cFour,
      fourReason: cFour ? null : M && typeof M.has === 'function' ? 'the four corners shared no second' : 'the night carried no forehead corner, so there is no four-way key set'
    };
    /* THE HAT OVER THE REFERENCE'S OWN SECONDS, BESIDE THE HEADLINE (row
       `2026-11-26-four-corner-hat-still-over-reads-the-chest`). `scoreSeries` already solves the
       classic hat on the pair variances of its own key set, and this line carries that solve out. A
       reader then holds two figures over ONE second set: the sigma each corner measures against the
       beat reference, and the sigma the hat estimates over the same seconds. The gap between them is
       the hat's own bias on this night, never a key-set difference.
       🔴 The headline keeps its key set. `runRealNight`'s `sigma` rides the three-way per-second
       intersection, and board #8984 decision 1 holds it there.
       The hat here needs no second estimator. Over one key set the plain difference variance obeys
       `Var(Xi - Xj) = si^2 + sj^2 - 2*rho_ij*si*sj`, at the n-1 convention both `sd` and
       `AnalysisStats.variance` use (#9332). So this solve is arithmetic over the `sigma` and `rho`
       beside it, and `tests/dex-tests.js` asserts that identity against a run of `scoreSeries`.
       ∅ A corner whose solved variance goes negative arrives `null` here. The page then names the
       refusal rather than printing a number. */
    return {
      ok: true,
      n: s.n,
      sigma: s.trueSd,
      bias: s.bias,
      rho: s.rho,
      hat: s.hat,
      fourWay: fourWay,
      consensus: consensus,
      seconds: B.REF.size,
      agreeing: B.cp.pairs.length,
      beats: B.ref.nn.length,
      referenceAxis: B.ref.axis
    };
  } catch (e) {
    return { ok: false, reason: 'the beat reference threw: ' + String((e && e.message) || e).slice(0, 160) };
  }
}
/* One second's confidence. `whole` answers only for a corner that has no map at all; a second that a
   present map does not hold, or holds as a non-number, is null and never `whole` (§∅). */
function confAt(map, sec, whole) {
  if (!map) return whole;
  var c = map.get(sec);
  return Number.isFinite(c) ? c : null;
}
/* ── A CLOCK STEP BETWEEN TWO DEVICES (TR-1, Tern #26603 and #26656) ──────────────────────────────
   The hat subtracts two heart rates of the SAME second. After a step in one time column each later second
   of that device is a different second, and the σ̂ grows with no word on the page. The seam files cannot
   find it: the capture writes a row only above 60 s.
   So the check reads the lag between the devices. Each block of `STEP_BLOCK_S` gives one correlation curve
   for each device pair, over lags of ±`STEP_LAG_S`, after the breathing rhythm and the slow part of the heart rate go out. At each
   block border the curves of up to `STEP_SIDE_S` on each side are averaged, and the peak is the lag.
   A side is READ when all three pairs of a triple have a lag that holds (`_stepLag`) and the three add up
   (a>b plus b>c is a>c, within `STEP_CLOSE_S`). It needs STEP_BLOCKS blocks, so the first and the last 20 min
   of a night have no border that is read. A step inside them can still show at the first border that is read, when
   most of a side lies after it: on made-up nights a step 12 min from an end was never found, at 16 min some, at
   20 min about half and at 30 min nearly all. So the pages say 15 min. A step that goes back after 30 min was
   never found, after 60 min always.
   A STEP is a pair whose lag differs by `STEP_LIMIT_S` or more between two read sides. Below that limit a
   steady drift of 100 ppm looks the same (made-up nights, #26655).
   ∅ No read border is `state: 'unread'`, never "no step". `read` is the part of all block borders that was
   read, for the device with the least; the first and the last borders of a night count as not read. */
var STEP_BLOCK_S = 300,
  STEP_SIDE_S = 3600,
  STEP_LAG_S = 75,
  STEP_TREND_S = 30,
  STEP_MEAN_S = 2,
  STEP_AGAIN_MEAN_S = 4,
  STEP_AGAIN_ERR_S = 1,
  STEP_AGAIN_CLOSE_S = 1.5,
  STEP_AGREE_S = 1,
  STEP_Z = 4,
  STEP_CLOSE_S = 0.6,
  STEP_ERR_S = 0.35,
  STEP_BLOCKS = 4,
  STEP_LIMIT_S = 1.5,
  STEP_LABEL = { h10: 'H10', verity: 'Verity', o2: 'O2Ring', forehead: 'Muse' };
function _stepMedian(a) {
  var s = Float64Array.from(a).sort(),
    n = s.length;
  return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
}
/* The size of a move from the three pair moves ab, ac, bc, and the device that made it (0, 1, 2, or null).
   The three do not add up exactly, so the largest one alone carries the error of its own peak. A one-second
   device whose clock drifts moves by a whole second when it crosses one, and on a calm night that error took
   the largest pair over the limit on 23 of 40 made-up nights. One pair still: the mean of the other two.
   No pair still: the largest pair after the three are made to add up. */
function _stepMove(ab, ac, bc) {
  var A = Math.abs;
  if (A(bc) <= STEP_CLOSE_S) return { s: A(ab + ac) / 2, of: 0 };
  if (A(ac) <= STEP_CLOSE_S) return { s: A(bc - ab) / 2, of: 1 };
  if (A(ab) <= STEP_CLOSE_S) return { s: A(ac + bc) / 2, of: 2 };
  var e = (ab + bc - ac) / 3;
  return { s: Math.max(A(ab - e), A(ac + e), A(bc - e)), of: null };
}
/* One second per cell from `t0`: the mean of the seconds within `meanS`, less the mean of the seconds within
   STEP_TREND_S. NaN = fewer than half of those seconds have a value. The maps hold one value per BEAT, so the
   breathing rhythm is in them. It repeats every few seconds and gives a peak at every breath, and without the
   short mean no made-up night could be read. The mean also spans the seconds that hold no beat.
   `twice` applies the short mean again: one mean of 15 s left 8 false steps in 40 nights with a ring
   that gives a mean over 8 s. */
function _stepSeries(map, t0, n, meanS, twice) {
  var S = new Float64Array(n + 1),
    C = new Float64Array(n + 1),
    r = new Float64Array(n).fill(NaN),
    i;
  var sumsOf = function (at) {
    for (var q = 0; q < n; q++) {
      var v = at(q),
        absent = v == null || Number.isNaN(v);
      S[q + 1] = S[q] + (absent ? 0 : v);
      C[q + 1] = C[q] + (absent ? 0 : 1);
    }
  };
  sumsOf(function (q) {
    return map.get(t0 + q);
  });
  var meanOver = function (at, side) {
    var a = Math.max(0, at - side),
      b = Math.min(n, at + side + 1),
      m = C[b] - C[a];
    return m > side ? (S[b] - S[a]) / m : NaN;
  };
  for (i = 0; i < n; i++) r[i] = meanOver(i, meanS) - meanOver(i, STEP_TREND_S);
  if (twice) {
    var once = r.slice();
    sumsOf(function (q) {
      return once[q];
    });
    for (i = 0; i < n; i++) r[i] = meanOver(i, meanS);
  }
  return r;
}
/* correlation of `a` in one block with `b` moved by each lag; null when too few lags have their seconds */
function _stepCurve(a, b, from) {
  var L = STEP_LAG_S,
    r = new Float64Array(2 * L + 1),
    bad = 0;
  for (var l = -L; l <= L; l++) {
    var n = 0,
      aa = 0,
      bb = 0,
      ab = 0,
      lo = Math.max(from, -l),
      hi = Math.min(from + STEP_BLOCK_S, b.length - l);
    for (var t = lo; t < hi; t++) {
      var x = a[t],
        y = b[t + l];
      if (Number.isNaN(x) || Number.isNaN(y)) continue;
      n++;
      aa += x * x;
      bb += y * y;
      ab += x * y;
    }
    if (n < 0.4 * STEP_BLOCK_S || !aa || !bb) {
      r[l + L] = NaN;
      bad++;
    } else r[l + L] = ab / Math.sqrt(aa * bb);
  }
  return bad > r.length / 3 ? null : r;
}
/* the mean of a set of curves and the place of its peak between two seconds; `lag` null when the peak is at an end */
function _stepPeak(curves) {
  var L = STEP_LAG_S,
    y = new Float64Array(2 * L + 1),
    top = -1,
    i;
  for (i = 0; i < y.length; i++) {
    var sum = 0,
      n = 0;
    for (var c = 0; c < curves.length; c++)
      if (!Number.isNaN(curves[c][i])) {
        sum += curves[c][i];
        n++;
      }
    y[i] = n ? sum / n : NaN;
    if (n && (top < 0 || y[i] > y[top])) top = i;
  }
  if (top < 1 || top > y.length - 2 || Number.isNaN(y[top - 1]) || Number.isNaN(y[top + 1])) return { y: y, top: top, lag: null };
  var q = y[top - 1] - 2 * y[top] + y[top + 1];
  return { y: y, top: top, lag: top - L + (q < 0 ? (0.5 * (y[top - 1] - y[top + 1])) / q : 0) };
}
/* The lag of a set of curves, or null when it is not known well enough to judge a step of STEP_LIMIT_S.
   Two tests. The peak stands STEP_Z robust SDs above the rest. And its place holds: each block goes out in
   turn, and the error of the place from those (jackknife) is `errS` or less. The first test alone passed
   peaks with an error of 1 s on a flat heart rate, and 17 of 40 made-up nights with no step were refused. */
function _stepLag(curves, errS) {
  var p = _stepPeak(curves),
    rest = [],
    i;
  if (curves.length < STEP_BLOCKS || p.lag == null) return null;
  for (i = 0; i < p.y.length; i++) if (Math.abs(i - p.top) > 8 && !Number.isNaN(p.y[i])) rest.push(p.y[i]);
  if (!rest.length) return null;
  var mid = _stepMedian(rest),
    sd =
      1.4826 *
      _stepMedian(
        rest.map(function (v) {
          return Math.abs(v - mid);
        })
      );
  if (!(sd > 0) || !(p.y[p.top] - mid >= STEP_Z * sd)) return null;
  var out = [],
    mu = 0,
    ss = 0,
    m = curves.length;
  for (i = 0; i < m; i++) {
    var one = _stepPeak(curves.slice(0, i).concat(curves.slice(i + 1))).lag;
    if (one == null) return null;
    out.push(one);
    mu += one / m;
  }
  for (i = 0; i < m; i++) ss += (out[i] - mu) * (out[i] - mu);
  return Math.sqrt((ss * (m - 1)) / m) <= errS ? p.lag : null;
}
/* One look at the lags of the night: `side([i, j, k], from, to)` gives the lags ab, ac, bc over the blocks
   from..to-1, or null when they are not known well enough. `o`: `meanS` the short mean on each side of a second, `twice` that mean two times,
   `errS` the largest error of a lag, `closeS` how well the three must add up. */
function _stepLook(maps, names, t0, nb, o) {
  var ser = names.map(function (nm) {
      return _stepSeries(maps[nm], t0, nb * STEP_BLOCK_S, o.meanS, o.twice);
    }),
    curves = {},
    memo = {};
  var lagOf = function (i, j, from, to) {
    var pair = i + '|' + j,
      id = pair + ':' + from + ':' + to;
    if (!curves[pair]) {
      curves[pair] = [];
      for (var k = 0; k < nb; k++) curves[pair].push(_stepCurve(ser[i], ser[j], k * STEP_BLOCK_S));
    }
    if (!(id in memo)) memo[id] = _stepLag(curves[pair].slice(from, to).filter(Boolean), o.errS);
    return memo[id];
  };
  return function (T, from, to) {
    var ab = lagOf(T[0], T[1], from, to),
      ac = lagOf(T[0], T[2], from, to),
      bc = lagOf(T[1], T[2], from, to);
    return ab == null || ac == null || bc == null || Math.abs(ab + bc - ac) > o.closeS ? null : [ab, ac, bc];
  };
}
/* `maps`: device name to its per-second heart rate (key = second). `names`: three or more of them.
   Returns { state: 'step' | 'none' | 'unread', read, readBy, moveS, moved, limitS, rangeS, doubtS }. `moved` names ONE device
   when one pair of its triple stays; two equal steps look like one step of the third, so it names a fact
   about the lags and not a cause.
   A MOVE NEEDS A SECOND LOOK AT THE SAME BORDER. When the breathing is larger than the rest of the heart rate,
   the peak of two pairs can sit one breath away on one side. Those lags still add up and still hold when a
   block goes out, so 29 of 40 made-up flat nights with no step were refused (Tern #26698). A mean over 9 s, two
   times, takes the breath out, and each pair must then move by the same time within STEP_AGREE_S. That look only has
   to tell a breath from a step, so its own limits are wider. When it confirms no move, the night is `unread`
   and `doubtS` has the largest move of the first look.
   A VERY LARGE BREATH CAN STILL GIVE A FALSE STEP. On made-up nights of 3 h with no step, a breath of 5 bpm
   beside a slow part of 0.3 to 0.4 bpm gave 3 false steps of 60 at 6 s and 4 of 60 at 6.5 s. It refuses the
   night; it gives no wrong figure. */
function clockStep(maps, names) {
  var t0 = -Infinity,
    t1 = Infinity,
    i,
    j,
    k;
  names.forEach(function (nm) {
    var lo = Infinity,
      hi = -Infinity;
    maps[nm].forEach(function (_, sec) {
      if (sec < lo) lo = sec;
      if (sec > hi) hi = sec;
    });
    t0 = Math.max(t0, lo);
    t1 = Math.min(t1, hi);
  });
  var out = { state: 'unread', read: 0, moveS: null, moved: null, limitS: STEP_LIMIT_S, rangeS: STEP_LAG_S, readBy: {}, doubtS: null },
    nb = Math.floor((t1 - t0 + 1) / STEP_BLOCK_S);
  if (!(nb >= 4)) return out;
  var K = Math.round(STEP_SIDE_S / STEP_BLOCK_S),
    seen = names.map(function () {
      return 0;
    }),
    first = _stepLook(maps, names, t0, nb, { meanS: STEP_MEAN_S, twice: false, errS: STEP_ERR_S, closeS: STEP_CLOSE_S }),
    second = null;
  /* the moves ab, ac, bc at one border, or null when a side is not read */
  var movesAt = function (look, T, cut) {
    var before = look(T, Math.max(0, cut - K), cut),
      after = look(T, cut, Math.min(nb, cut + K));
    if (!before || !after) return null;
    return after.map(function (v, q) {
      return v - before[q];
    });
  };
  for (var cut = 1; cut < nb; cut++) {
    var readHere = {};
    for (i = 0; i < names.length; i++)
      for (j = i + 1; j < names.length; j++)
        for (k = j + 1; k < names.length; k++) {
          var d = movesAt(first, [i, j, k], cut);
          if (!d) continue;
          readHere[i] = readHere[j] = readHere[k] = true;
          var move = _stepMove(d[0], d[1], d[2]);
          if (move.s < STEP_LIMIT_S) continue;
          if (move.s > out.doubtS) out.doubtS = move.s;
          if (move.s <= out.moveS) continue;
          second = second || _stepLook(maps, names, t0, nb, { meanS: STEP_AGAIN_MEAN_S, twice: true, errS: STEP_AGAIN_ERR_S, closeS: STEP_AGAIN_CLOSE_S });
          var again = movesAt(second, [i, j, k], cut);
          if (
            !again ||
            again.some(function (v, q) {
              return Math.abs(v - d[q]) > STEP_AGREE_S;
            })
          )
            continue;
          out.moveS = move.s;
          out.moved = move.of == null ? null : names[[i, j, k][move.of]];
        }
    for (i = 0; i < names.length; i++) if (readHere[i]) seen[i]++;
  }
  names.forEach(function (nm, q) {
    out.readBy[nm] = seen[q] / (nb - 1);
  });
  out.read = Math.min.apply(null, seen) / (nb - 1);
  out.state = out.moveS != null ? 'step' : out.doubtS == null && out.read > 0 ? 'none' : 'unread';
  if (out.moveS != null) out.doubtS = null;
  return out;
}
/* What both pages say about the check: { val, sub, tone }. The worker writes it, so the two pages agree.
   It always names the part of the night that was read and what the check cannot see (Tern #26656). */
function clockStepText(step, seams, names) {
  var LABEL = STEP_LABEL,
    pct = step.read < 0.005 ? 'less than 1' : Math.round(step.read * 100),
    unread = names.filter(function (k) {
      return !(step.readBy[k] > 0);
    }),
    blind =
      'It cannot see a step below ' +
      step.limitS +
      ' s or above about ' +
      step.rangeS +
      ' s, a step of all devices together, a step that goes back within about an hour, or a step in the first or the last 15 min.',
    files =
      'Recorded clock seams: ' +
      names
        .map(function (k) {
          var s = seams[k];
          return LABEL[k] + ' ' + (s.count == null ? 'unknown (' + s.reason + ')' : s.count + (s.limitS == null ? ' (the file names no limit)' : ' (only steps above ' + s.limitS + ' s have a row)'));
        })
        .join(' · ') +
      '.';
  if (step.state === 'step')
    return {
      val: step.moveS.toFixed(1) + ' s step',
      sub:
        (step.moved ? 'The ' + LABEL[step.moved] + ' moved against the other two. Two devices that step by the same time look the same.' : 'The lag moved between each pair of three devices.') +
        ' The night has no figure. ' +
        files,
      tone: 'bad'
    };
  if (step.state === 'unread')
    return {
      val: 'not checked',
      sub:
        (step.doubtS != null
          ? 'clock step not checked: a lag seemed to move by ' + step.doubtS.toFixed(1) + ' s, and a second look did not find that. A breath can look like a step.'
          : 'clock step not checked: no lag could be read for ' +
            unread
              .map(function (k) {
                return LABEL[k];
              })
              .join(', ') +
            '. A flat heart rate, a heart rate that repeats itself, slow and even breathing or a short night does that.') +
        ' The figure stays, and a step can be in it. ' +
        files,
      tone: 'warn'
    };
  /* A night of which less than half was read says so in its headline, not only in the small line (TR-2). */
  var little = step.read < 0.5;
  return {
    val: little ? 'no step in the ' + (step.read < 0.005 ? '<1' : pct) + ' % that was read' : 'no step found',
    sub: pct + ' % of the night was read. ' + blind + ' ' + files,
    tone: little ? 'warn' : 'good'
  };
}
/* The count and the limit that one seam file states. It places no seam; the node parsers do that. `count: null`
   always has a reason, and `limitS` is null when the file names no limit (§∅). */
function seamFileCount(text) {
  if (text == null) return { count: null, limitS: null, reason: 'no seam file' };
  var limit = null,
    looked = false,
    rows = 0;
  String(text)
    .split(/\r?\n/)
    .forEach(function (ln) {
      if (!ln.trim()) return;
      var b = /^#.*\bbound_ms=(\d+(?:\.\d+)?)/.exec(ln);
      if (b) limit = +b[1] / 1000;
      if (b || /^phone_ts\s*;/.test(ln)) looked = true;
      else if (ln.charAt(0) !== '#' && ln.split(';').length >= 7) rows++;
    });
  return looked || rows ? { count: rows, limitS: limit, reason: null } : { count: null, limitS: null, reason: 'the seam file could not be read' };
}
async function runRealNight(m) {
  var pg = function (ph) {
    self.postMessage({ type: 'progress', reqId: m.reqId, label: m.label, phase: ph });
  };
  try {
    var f = m.files;
    pg('reading device files');
    /* THE O2RING CORNER, raw first (2026-09-26): its own `156` beat markers → PPGDSP feet on the raw pleth →
       the _SPO2.csv 1 Hz pulse. `o2Source` names which one ran. A caller that sends no `o2ppg` (the power
       tool) gets the CSV exactly as before. */
    var O = null,
      osrc = null,
      Oconf = null;
    /* The companion rides in `files` beside the stream it describes, paired by NAME at selection
       time: a `…RUNS.txt` carries no sample rows, so the row-stamp night key cannot read one, and
       its night is by definition the night of the file it sits beside. A feeder that sends none
       leaves these null and every parse below keeps its no-sidecar behaviour. */
    var _runsOf = async function (file) {
      return file && typeof file.text === 'function' ? await file.text() : null;
    };
    var seamFiles = {
      h10: seamFileCount(await _runsOf(f.h10ecgSeams)),
      verity: seamFileCount(await _runsOf(f.verityPPGSeams)),
      o2: seamFileCount(await _runsOf(f.o2ppgSeams)),
      forehead: seamFileCount(await _runsOf(f.foreheadSeams))
    };
    if (f.o2ppg && HAVE_PPGDSP) {
      var _ot = await f.o2ppg.text();
      var _or = await _runsOf(f.o2ppgRuns);
      pg('ring beat markers');
      O = o2MarkerHrMap(_ot, _or);
      if (O) osrc = 'ring·156-markers';
      else {
        pg('ring pleth feet');
        var _op = ppgHrMapReal(_ot, pg, _or);
        if (_op && _op.hr) {
          O = _op.hr;
          Oconf = _op.conf || null;
          osrc = 'ring·PPGDSP';
        }
      }
    }
    if (!O && f.o2) {
      O = o2PulseMap(await f.o2.text());
      if (O) osrc = 'ring·SpO2-csv';
    }
    var H = null,
      hsrc = null;
    if (f.h10ecg && HAVE_ECGDSP) {
      H = ecgHrMap(await f.h10ecg.text(), pg, await _runsOf(f.h10ecgRuns));
      if (H) hsrc = 'ecg·PanTompkins';
    }
    if (!H && f.h10) {
      H = h10HrMap(await f.h10.text());
      if (H) hsrc = 'device-hr';
    }
    var V = null,
      src = null;
    /* each Verity source that was offered and refused, with its reason — a later source can still win */
    var vRefused = [],
      vUnknownBlocker = null;
    if (f.verityPPI) {
      var _vi = ppiHrMap(await f.verityPPI.text());
      V = _vi.hr;
      vUnknownBlocker = _vi.unknownBlocker;
      if (V) src = 'ppi';
      else vRefused.push(_vi.reason);
    }
    if (!V && f.verityPPG) {
      var _tx = await f.verityPPG.text();
      if (HAVE_PPGDSP) {
        V = ppgHrMapReal(_tx, pg, await _runsOf(f.verityPPGRuns));
        if (V) src = 'ppg·PPGDSP';
      }
      if (!V) {
        pg('PT fallback');
        V = ppgHrMap(_tx);
        if (V) src = 'ppg·PT' + (HAVE_PPGDSP ? '[' + (self.__ppgErr || '?') + ']' : '');
        else if (self.__ptErr) vRefused.push(self.__ptErr);
      }
    }
    if (!V && f.verityHR) {
      V = h10HrMap(await f.verityHR.text());
      if (V) src = 'device-hr';
    }
    // fused-hat: the raw-signal HR maps (ecgHrMap/ppgHrMapReal) return { hr, conf }; device-HR/PPI
    // fallbacks return a bare Map (no per-beat data ⇒ confidence defaults to 1). Unwrap uniformly.
    var Hconf = H && H.conf ? H.conf : null;
    /* the parsed ECG record, for the beat reference below — only the raw-ECG path has one */
    var Hrec = H && H.rec ? H.rec : null;
    if (H && H.hr) H = H.hr;
    var Vconf = V && V.conf ? V.conf : null;
    /* Read off the wrapper BEFORE it is unwrapped, and only for the raw-pleth path: the PPI and
       device-HR fallbacks are bare Maps the device's own detector produced, where no channel set and
       no vote exist, so this stays null and `source` names the reason. */
    var Vpol = V && V.polarity ? V.polarity : null;
    if (V && V.hr) V = V.hr;
    /* EVERY CORNER IS A CORNER (owner, 2026-11-29). The forehead used to be read AFTER a three-corner
       skip test and solved in a panel of its own. Now each stream the night carried joins one hat, so
       the forehead is read first and counted like the other three. `Mres` always carries a reason when
       `hr` is null, so an absent corner says which refusal happened. */
    var Mres = f.forehead ? await museHrMap(f.forehead, pg, await _runsOf(f.foreheadRuns)) : { hr: null, reason: 'no-muse-file' },
      M = Mres.hr || null;
    /* `Mres.conf` is NOT read here, and that is deliberate. The page's per-corner confidence means
       are built in the `derive` job from the aligned series it ships, and the forehead ships no
       confidence array, so its mean reads absent there rather than a default. */
    var maps = { h10: H || null, verity: V || null, o2: O || null, forehead: M };
    var confMaps = { h10: Hconf, verity: Vconf, o2: Oconf, forehead: null };
    var absentWhy = { h10: 'no H10', verity: 'no Verity-HR' + (vRefused.length ? ' (' + vRefused.join('; ') + ')' : ''), o2: 'no O2', forehead: Mres.reason || 'no-muse-file' };
    var absent = {};
    CORNERS.forEach(function (k) {
      if (!maps[k]) absent[k] = absentWhy[k];
    });
    /* An absent confidence MAP stays absent for the H10 (null per second, see below) and is an equal
       weight of 1 for the two optical corners whose fallback paths carry no per-beat data. A map that is
       PRESENT and does not hold a second graded its neighbours and not that one, so `confAt` gives null. */
    var CONF_DEFAULT = { h10: null, verity: 1, o2: 1 };
    var solveCornerSet = async function (names, dropped) {
      if (names.length < 3) {
        return {
          skip: true,
          reason:
            'fewer than three corners — ' +
            (names.length ? names.join(', ') : 'none') +
            ' present; ' +
            CORNERS.filter(function (k) {
              return names.indexOf(k) < 0;
            })
              .map(function (k) {
                return k + ': ' + (dropped[k] || absent[k]);
              })
              .join(' · ')
        };
      }
      pg('aligning + solving TCH');
      var ks = [],
        q;
      maps[names[0]].forEach(function (_, sec) {
        for (var q2 = 1; q2 < names.length; q2++) if (!maps[names[q2]].has(sec)) return;
        ks.push(sec);
      });
      ks.sort(function (a, b) {
        return a - b;
      });
      if (ks.length < 1000) return { skip: true, reason: ks.length + ' s overlap < 1000' };
      pg('clock step check');
      var step = clockStep(maps, names),
        seams = {};
      names.forEach(function (k) {
        seams[k] = seamFiles[k];
      });
      var stepText = clockStepText(step, seams, names);
      /* A discontinuity refuses the night (§∅, owner 2026-09-17). The time of the step is not known well
         enough to solve each side, so the night has no figure (Tern #26603). */
      if (step.state === 'step')
        return {
          skip: true,
          failure: 'clock-step',
          clockStep: step,
          clockText: stepText,
          seamFiles: seams,
          reason:
            'clock-step: the lag between two devices moved by ' +
            step.moveS.toFixed(1) +
            ' s during the night' +
            (step.moved ? ', and the ' + STEP_LABEL[step.moved] + ' moved against the other two' : '') +
            ' (limit ' +
            step.limitS +
            ' s)'
        };
      var ser = {},
        cnf = {},
        i;
      for (q = 0; q < names.length; q++) {
        ser[names[q]] = [];
        if (names[q] in CONF_DEFAULT) cnf[names[q]] = [];
      }
      for (i = 0; i < ks.length; i++) {
        for (q = 0; q < names.length; q++) {
          var k = names[q];
          ser[k].push(maps[k].get(ks[i]));
          if (!(k in CONF_DEFAULT)) continue;
          /* §∅ · row `2026-11-23-the-h10-confidence-join-reads-two-axes`. The confidence map keys each
             second on the INDEX axis — `beatConfidence` in `ecgdex-dsp.js` uses
             `Math.floor((t0 + peaks[k] / fs * 1000) / 1000)` — while the HR map above keys it on the
             HOST-DISCIPLINED axis through `rec.tMsAt`. So one beat can carry two different keys, and the
             join finds no confidence for a second that was graded under the other key. Osprey measured
             199,969 of 2,320,271 H10 HR-map seconds over 112 nights, which is 8.6 percent, with a
             per-night maximum of 60.5 percent. A default of 1 reports FULL TRUST for a second nobody
             graded, and CLAUDE.md §∅ forbids a default in place of absence. So the grade is NULL here.
             `meanOf` then excludes it from the surfaced mean, and `tchSigmasFused` gives it a zero
             weight, so an ungraded second biases neither number. The axis seam itself is the row's
             other half and it moves two DSP files, so it travels in its own unit. */
          cnf[k].push(confAt(confMaps[k], ks[i], CONF_DEFAULT[k]));
        }
      }
      var hh = ser.h10 || null,
        vv = ser.verity || null,
        oo = ser.o2 || null,
        cH = cnf.h10 || null,
        cV = cnf.verity || null,
        cO = cnf.o2 || null;
      /* D7 option A — owner's pick 2026-10-12, TCH-FUSED-DEGENERACY-MECHANISM §5: the CANONICAL point is
         the UNWEIGHTED artifact-robust hat. The fused-weight hat is RETIRED TO A DIAGNOSTIC: it still runs
         beside the point and still ships, labelled, but it is never the published σ.
         Measured over the 90-night trio corpus (tools/tch-fused-corpus.mjs, 2026-10-12): the fused hat
         nulls the Verity corner on 25 of 90 nights and the unweighted hat nulls the H10 corner on 3, so
         the weighting COSTS 22 corner-nights; neither estimator trips the Verity quality gate or the H10
         lead gate on any of the 90, so re-pointing changes no night's skip decision.
         The confidences are still read — they weight the diagnostic and are reported as per-corner means
         on the page — they no longer weight the number anyone quotes. */
      var series = names.map(function (k) {
        return ser[k];
      });
      var s = hatN(series, names);
      /* §∅: no confidence array arrived ⇒ the fused hat has nothing to weight with, so the diagnostic is
         null, not an equal-weight copy of the point wearing the fused name. It weights the H10, Verity
         and O2Ring triple, so a night without all three has no diagnostic. */
      var sFused = hh && vv && oo && (Hconf || Vconf || Oconf) ? tchSigmasFused(hh, vv, oo, cH, cV, cO) : null;
      /* r for every pair of corners, keyed `a|b` in CORNERS order. The three classic fields stay beside
         it, null when a corner of the pair is absent. */
      var pairR = {};
      for (i = 0; i < names.length; i++) for (q = i + 1; q < names.length; q++) pairR[names[i] + '|' + names[q]] = pearson(series[i], series[q]);
      var rOf = function (a, b) {
        var key = CORNERS.indexOf(a) < CORNERS.indexOf(b) ? a + '|' + b : b + '|' + a;
        return key in pairR ? pairR[key] : null;
      };
      var rHV = rOf('h10', 'verity'),
        rHO = rOf('h10', 'o2'),
        rVO = rOf('verity', 'o2');
      // Verity quality gate: an optical HR whose recovered σ exceeds ~12 bpm (far past any plausible
      // wrist-PPG error) AND decorrelates from BOTH other corners is failed HR extraction (lost PPG
      // contact / all-night motion), not a real device σ. Skip it honestly rather than let a 20–35 bpm
      // artifact pollute the aggregate. A merely-restful night (low r but small, plausible σ) is kept.
      //
      // -- WHY a failing night is now CLASSIFIED, not merely rejected (PPGDEX-OPTICAL-DETECTOR §2) --
      // This gate used to blame the SENSOR for every failure -- "poor PPG contact". That misdiagnosis was
      // expensive: it discarded 7 of the 17 trio nights, and FIVE of them had perfectly good optical
      // signal. The fault was in OUR detector -- TERMA counted the dicrotic notch as a second beat, so the
      // optical HR read a clean 2x truth. The gate saw a wild sigma, shrugged, and wrote off 41% of the
      // corpus as a hardware problem. Nobody looked at the detector for weeks.
      //
      // The two failures ARE distinguishable, and the discriminator is cheap: harmonic doubling is a
      // SCALED COPY of truth -- the median HR ratio against the paired ECG corner sits near an exact
      // multiple (measured 1.6-2.9 on the doubled nights vs 0.99-1.01 clean: bimodal, no overlap) --
      // whereas lost contact derives HR from noise, which lands near no multiple at all. (The node-local
      // ppiCorr* rates are NOT sufficient alone: 2026-06-25 is CORRECT at 28.8% while 2026-06-29 is WRONG
      // at 30.5% -- they overlap. The cross-node ratio does not.)
      //
      // Both still SKIP -- a doubled HR is not a valid Verity sigma either way, so the published aggregate
      // is UNCHANGED by this. What changes is the VERDICT: a recurrence now says "look at the detector",
      // not "blame the strap".
      //
      // With four or more corners a failed Verity LEAVES the hat and the other corners still solve:
      // the night does not need it. With three, losing it leaves two, so the night skips as before.
      var hrRatio = hh && vv && median(hh) > 0 ? median(vv) / median(hh) : null;
      var vDecor =
        !!vv &&
        names.every(function (k) {
          var r = k === 'verity' ? null : rOf('verity', k);
          return r == null || r < 0.4;
        });
      if (s.verity != null && s.verity > 12 && vDecor) {
        var _sig = 'σ ' + s.verity.toFixed(0) + ' bpm · rHV ' + (rHV == null ? '—' : rHV.toFixed(2)) + ' · HR×' + (hrRatio == null ? '—' : hrRatio.toFixed(2));
        var _fail = verityFailureClass(hrRatio);
        var _why =
          _fail === 'harmonic-double'
            ? 'Verity HR is a HARMONIC of truth (×' + hrRatio.toFixed(2) + ' vs ECG) — OUR DETECTOR is counting the dicrotic notch; the sensor is fine'
            : _fail === 'harmonic-half'
              ? 'Verity HR is a SUB-harmonic of truth (×' + hrRatio.toFixed(2) + ' vs ECG) — OUR DETECTOR is missing beats; the sensor is fine'
              : 'Verity HR lands near no multiple of truth — genuinely poor PPG contact / all-night motion';
        /* The stamp rides the SKIP too, and this is the skip that needs it most: the verdict is about the
           Verity stream, and a reader cannot tell a harmonic-double read over a corrected stream from one
           read over a stream whose channels never agreed. `hrRatio` ships on this path for the same
           reason (row 2026-09-27-verity-gate-verdict-has-no-number-behind-it). */
        var vSkip = { skip: true, failure: _fail, hrRatio: hrRatio, polarity: Vpol, clockStep: step, clockText: stepText, seamFiles: seams, reason: 'Verity unreliable (' + _sig + ') — ' + _why };
        if (names.length <= 3) return vSkip;
        var dropV = {};
        for (var dk in dropped) dropV[dk] = dropped[dk];
        dropV.verity = vSkip.reason;
        return solveCornerSet(
          names.filter(function (k) {
            return k !== 'verity';
          }),
          dropV
        );
      }
      // H10 corner gate (sibling of the Verity gate above): an ECG-lead fault yields a large POSITIVE σ_h10
      // that TCH reports honestly but that is not a device σ. Null ONLY the H10 corner (its independent error
      // cancels out of the other estimates, so those stay valid) and KEEP the night — see h10FailureClass.
      // The classifier reads the three classic correlations, so it runs only when all three corners solved;
      // `gates.h10` says whether it ran, and the page never reads a gate that did not run as a pass.
      var h10Cls = hh && vv && oo ? h10FailureClass(s.h10, rHO, rHV, rVO) : 'ok';
      var cornerReason = Object.assign({}, s.cornerReason);
      if (h10Cls !== 'ok') s.h10 = null;
      if (h10Cls !== 'ok') cornerReason.h10 = 'nulled: ' + h10Cls;
      seed(seedOf(m));
      /* blockCI resamples the UNWEIGHTED hat, which since D7 option A is also the point — so this path's
         point and CI run one estimator. Both live callers pass `wantSeries` and take the nightDerive CI
         instead. Any other corner set resamples through `bootCIN`, the same draw order over N corners. */
      var classic = names.join(',') === CLASSIC_SET;
      var ci = m.wantSeries ? null : classic ? blockCI(hh, vv, oo, 400) : bootCIN(series, names, 400, Math.min(ks.length, 30));
      // Keep the CI consistent with the point estimate: a corner whose full-window σ is null (negative,
      // or gated H10) must not carry a bootstrap CI (individual resamples can still land positive).
      if (ci)
        for (var _ci = 0; _ci < names.length; _ci++) {
          if (s[names[_ci]] == null) ci[names[_ci]] = null;
        }
      /* THE NIGHT'S OWN BEAT REFERENCE. The hat above assumes the corners' errors are independent, and
         the optical corners share part of theirs, so the hat moves error between corners. On a night
         with the H10's `_RR.txt` this measures each corner directly instead, with the code the published
         record runs (`trio-reference.js`). It scores the H10, Verity and O2Ring corners together, so a
         night without all three refuses it by name (§∅). */
      var reference =
        hh && vv && oo
          ? await nightReference(f, Hrec, H, V, O, pg, M)
          : { ok: false, reason: 'the beat reference scores the H10, Verity and O2Ring corners together, and this night solved ' + names.join(', ') };
      var sigma = {};
      ['o2', 'h10', 'verity', 'forehead'].forEach(function (k) {
        if (names.indexOf(k) >= 0) sigma[k] = s[k];
      });
      var coverage = {};
      names.forEach(function (k) {
        coverage[k] = maps[k].size;
      });
      /* THE MATRIX PANEL, over the same corners and the same seconds as `sigma`. */
      var nhat = panelHat(s, series, names, ks);
      if (h10Cls !== 'ok') {
        var gated = gateCorner('h10', 'nulled: ' + h10Cls, nhat, reference);
        nhat = gated.nhat;
        reference = gated.reference;
      }
      /* `axis` rides beside the two stated constants, because it is the same KIND of fact: a condition
         the stream was read under rather than a measurement of the body. `|| null` keeps a corner whose
         parse carried no axis object readable as unknown. */
      nhat.foreheadSource = M && names.indexOf('forehead') >= 0 ? { signStated: Mres.signStated, footHiHz: Mres.footHiHz, axis: Mres.axis || null, info: Mres.info || null } : null;
      var out = {
        skip: false,
        n: ks.length,
        /* the corners this hat solved, in CORNERS order — the page draws exactly these */
        corners: names,
        /* each corner the night did not carry, or that a gate removed, with its reason (§∅) */
        absent: absent,
        dropped: dropped,
        source: src,
        /* the Verity sources that refused before `source` won, and the intervals dropped for an unreadable
           blocker flag (null = no device interval file was offered) */
        sourceRefused: vRefused,
        unknownBlocker: vUnknownBlocker,
        h10Source: hsrc,
        o2Source: osrc,
        sigma: sigma,
        neg: s.neg,
        /* why each corner of `sigma` is null, keyed as `sigma` is; null beside a corner that has a σ̂ (§∅) */
        cornerReason: cornerReason,
        estimator: classic ? 'classic' : 'n-corner', // the unweighted hat, in the kernel's own vocabulary (AnalysisStats.tchBlockBootstrapCI)
        /* The retired fused-weight hat, carried as a DIAGNOSTIC so the degeneracy stays visible on the page
           next to the number it no longer produces. Read by sensor-trio-night.js's method KPI. */
        fusedDiag: sFused ? { o2: sFused.o2, h10: sFused.h10, verity: sFused.verity, neg: sFused.neg, cornerReason: sFused.cornerReason } : null,
        h10Unreliable: h10Cls !== 'ok',
        h10Fault: h10Cls !== 'ok' ? h10Cls : null,
        /* which corner gates ran on this corner set — a gate that did not run is not a pass */
        gates: { verity: !!vv, h10: !!(hh && vv && oo) },
        ci: ci,
        rHV: rHV,
        rHO: rHO,
        rVO: rVO,
        /* r of every pair of corners, keyed `a|b`. These are correlations of the HR SERIES, three or more
           views of one heart and therefore ~0.9 by construction; they are not the error correlation. */
        pairR: pairR,
        /* The pairwise difference variances behind `sigma`, for the independence-sensitivity row.
           🔴 NOT to be confused with `rHV`/`rHO`/`rVO` directly above: those are Pearson correlations of
           the two HR SERIES. The row's ρ is the correlation of the two devices' ERRORS, which is a
           different quantity, is NOT measured here, and is exactly what the row must refuse rather than
           substitute. Null when the night has no H10/Verity/O2 triple. */
        pairVars: s.vars || null,
        /* THE SECONDS EACH CORNER CONTRIBUTED ON ITS OWN, beside `n`, the seconds all corners share. The
           hat runs on the shared overlap only, so the overlap is a SELECTION. The page prints n ÷ each
           corner's own seconds so the reader sees how much of each stream the σ̂ describes. */
        coverage: coverage,
        /* σ of each corner against this night's two-detector beat reference, or { ok:false, reason } */
        reference: reference,
        /* `hrRatio` SHIPS AGAIN, and a consumer reads it this time: `sensor-trio-night.js` renders it under
           the corner-gate KPI as the evidence for that verdict (row 2026-09-27-verity-gate-verdict-has-no-number-behind-it).
           §∅: a night without both the H10 and the Verity leaves it `null`, never 1 and never 0. */
        hrRatio: hrRatio,
        /* ∅ THE POLARITY CONDITION THE VERITY CORNER WAS READ UNDER — row
           2026-11-05-the-two-bundle-workers-still-discard-the-polarity-return. */
        polarity: Vpol,
        /* THE MATRIX PANEL: the solver's full result over `corners` — pairwise variances, sub-hats and
           residual — with its own second count. It ships on every solved night. */
        clockStep: step, // 'none' or 'unread' here; a step refuses above
        clockText: stepText,
        seamFiles: seams,
        nhat: nhat
      };
      if (m.wantSeries) {
        // aligned per-second series and per-corner DSP confidence, keyed by corner, for the derive job
        out.series = ser;
        out.confs = cnf;
        out.keys = ks;
      }
      return out;
    };
    return await solveCornerSet(
      CORNERS.filter(function (k) {
        return !!maps[k];
      }),
      {}
    );
  } catch (e) {
    return { skip: true, reason: (e && e.message) || String(e) };
  }
}

self.onmessage = function (ev) {
  var m = ev.data || {};
  if (m.type === 'init') {
    self.postMessage({ type: 'ready' });
    return;
  }
  if (m.type === 'job' && m.kind === 'realNight') {
    runRealNight(m).then(function (res) {
      self.postMessage({ type: 'done', reqId: m.reqId, real: res });
    });
    return;
  }
  if (m.type === 'job') {
    if (m.kind === 'cell' || m.kind === 'dur') {
      var stream = m.seedStream != null ? m.seedStream : m.regime === 'dynamic' ? 1 : 2;
      var c = runCell(m.regime, m.rho, m.N, m.t0, m.count, m.ar1, m.winSec, stream);
      // the full answer: the page adds each field, and a missing one ends the run with an error
      self.postMessage({
        type: 'done',
        reqId: m.reqId,
        med: c.med,
        negCount: c.negCount,
        negTot: c.negTot,
        medFrom: c.medFrom,
        medN: c.medN,
        medThin: c.medThin,
        medNone: c.medNone
      });
      return;
    }
    if (m.kind === 'rho') {
      var stream = 3 + m.ri,
        neg = 0;
      for (var t = 0; t < m.count; t++) {
        seed(trialSeed(stream, 0, m.t0 + t));
        var win = genWindow('resting', m.rho, m.ar1, m.winSec);
        if (tchSigmas(win.h10, win.verity, win.o2).neg) neg++;
      }
      self.postMessage({ type: 'done', reqId: m.reqId, neg: neg, count: m.count });
      return;
    }
    if (m.kind === 'nightDerive') {
      // sensor-trio-night.html — the per-night derivations that need the ALIGNED series runRealNight
      // returned with `wantSeries` (which skips blockCI): the bootstrap CI it skipped, a running hat over
      // growing prefixes, the sd of each pairwise difference (the hat's three inputs), the mean per-corner
      // confidence, and one-minute display bins. Same FUSED estimator as runRealNight's point, same seed
      // discipline; nothing new is estimated, so the landing page carries no estimator of its own to drift.
      seed(seedOf(m));
      var names = Array.isArray(m.names) ? m.names : [],
        ks = m.keys || [];
      var series = names.map(function (k) {
        return (m.series && m.series[k]) || [];
      });
      var unequal = series.some(function (a) {
        return !a.length || a.length !== ks.length;
      });
      if (names.length < 3 || unequal) {
        self.postMessage({ type: 'done', reqId: m.reqId, error: 'nightDerive: fewer than three corners, or a series missing or unequal' });
        return;
      }
      /* DEEP-AUDIT-VI F16 (PR #2070): the CI's estimator FOLLOWS the point's — and since D7 option A
         (owner's pick 2026-10-12) runRealNight's point is the UNWEIGHTED hat, every replicate and every
         running prefix runs tchSigmas, with no confidence to resample in lockstep and no branch left to
         drift. The last running prefix must still equal the point. The confidences still arrive and are
         still reported as per-corner means below; they weight nothing that is published.
         Mirrors AnalysisStats.tchBlockBootstrapCI, which this worker cannot import; ≥20 replicates as
         blockCI above.
         THE BLOCK LENGTH COMES FROM THE NIGHT, NOT FROM A CONSTANT. A block bootstrap is honest only
         when a block is longer than the memory of the series it resamples. The fixed 30 s block was
         chosen before anyone measured that memory, and an HR difference series that drifts over
         minutes carries correlation far past 30 s, so the fixed block made the CI too narrow. The
         block is now 2 × the largest integrated autocorrelation time of the pairwise
         differences (the hat's only inputs), never shorter than the old 30 s and never more than
         n / 20, so at least 20 blocks remain. `boot` ships the block, every pair's τ_int and the
         effective sample size, so the page states the resampling it ran. */
      var boot = bootBlock(series, names);
      var ci = bootCIN(series, names, m.B || 400, boot.blockSamples);
      var stepS = Math.max(60, m.stepSec || 300),
        running = [],
        e,
        q,
        i;
      var runRow = function (n, sp) {
        var row = { n: n, neg: sp.neg };
        for (var r = 0; r < names.length; r++) row[names[r]] = sp[names[r]];
        return row;
      };
      for (e = stepS; e < ks.length; e += stepS) {
        running.push(
          runRow(
            e,
            hatN(
              series.map(function (a) {
                return a.slice(0, e);
              }),
              names
            )
          )
        );
      }
      running.push(runRow(ks.length, hatN(series, names)));
      var pairs = [];
      for (i = 0; i < names.length; i++) for (q = i + 1; q < names.length; q++) pairs.push({ key: names[i] + '|' + names[q], a: i, b: q });
      var pairSd = {};
      pairs.forEach(function (p) {
        var d = [];
        for (var r = 0; r < ks.length; r++) d.push(series[p.a][r] - series[p.b][r]);
        pairSd[p.key] = Math.sqrt(variance(d));
      });
      /* §∅ · a NULL element is a second whose trust nobody graded, so it never enters the mean.
         The ruling of 2026-09-17 says reduced COVERAGE annotates rather than refuses, so the mean
         survives on the graded seconds and `confN` carries how many of them there were. A mean over
         ZERO graded seconds is null, never 0. */
      var meanOf = function (a) {
        if (!a || !a.length) return null; // ABSENCE IS NULL — no confidence array means no mean, not 0
        var t = 0,
          k = 0;
        for (var j = 0; j < a.length; j++) {
          if (a[j] == null || !Number.isFinite(a[j])) continue;
          t += a[j];
          k++;
        }
        return k ? t / k : null;
      };
      var gradedOf = function (a) {
        if (!a || !a.length) return null;
        var k = 0;
        for (var j = 0; j < a.length; j++) if (a[j] != null && Number.isFinite(a[j])) k++;
        return k;
      };
      /* §∅ · the coverage rides INSIDE this object, so a reader cannot take a mean without its n. It
         is deliberately not a second payload key: the suite's dead-key leg calls a worker key no page
         reads DEAD, and that leg reads depth-1 payload members only. */
      var confs = m.confs || {};
      var conf = { n: {}, seconds: ks.length };
      names.forEach(function (k) {
        conf[k] = meanOf(confs[k]);
        conf.n[k] = gradedOf(confs[k]);
      });
      // one-minute bins keyed by the floating wall-clock minute — a minute with no shared overlap is
      // ABSENT from the bin map and comes out null, so the renderer draws a gap, never a bridge
      var bins = {},
        order = [];
      for (i = 0; i < ks.length; i++) {
        var mk = Math.floor(ks[i] / 60);
        var b = bins[mk];
        if (!b) {
          b = bins[mk] = { n: 0, s: [] };
          for (q = 0; q < names.length; q++) b.s.push(0);
          order.push(mk);
        }
        b.n++;
        for (q = 0; q < names.length; q++) b.s[q] += series[q][i];
      }
      order.sort(function (p, r) {
        return p - r;
      });
      var minute = { sec: [] };
      names.forEach(function (k) {
        minute[k] = [];
      });
      pairs.forEach(function (p) {
        minute[p.key] = [];
      });
      for (var mm = order[0]; mm <= order[order.length - 1]; mm++) {
        var bb = bins[mm];
        minute.sec.push(mm * 60);
        var mean = [];
        for (q = 0; q < names.length; q++) {
          mean.push(bb ? bb.s[q] / bb.n : null);
          minute[names[q]].push(mean[q]);
        }
        pairs.forEach(function (p) {
          minute[p.key].push(bb ? mean[p.a] - mean[p.b] : null);
        });
      }
      self.postMessage({ type: 'done', reqId: m.reqId, ci: ci, running: running, pairSd: pairSd, conf: conf, minute: minute, tau: tauHat(series, names, ks), boot: boot });
      return;
    }
  }
};
