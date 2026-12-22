/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   qrs-yield-worker.js — FULL-lane beat-yield realm for the QRS-yield analysis tool
   (papers/qrs-yield.html). Loaded ONLY by qrs-yield-analysis.js. Mirrors the FULL
   lane of cohort-worker.js: same DOM shim, same script set (synth-gen + cohort-gen
   + cohort-full + the REAL ECGDex/PpgDex morphology pipelines), same one-window-per
   -patient round-trip — but instead of returning the aggregate node envelope it
   matches DETECTED beats against the SYNTHETIC GROUND-TRUTH beats per window and
   stratifies recall (yield) by apnea state, plus the SQI that the detector reports
   for those same beats and the downstream rMSSD bias. Read-only: it never edits a
   shipped DSP (so the regression + provenance gates are untouched).

   For each patient (seed):
     · ECG arm — CohortFull.renderECGInt16(tl,win) → ECGDSP.analyze → refined R-peak
       times + per-beat SQI; truth = rec.deviceRR (the SAME master-timeline RR beats).
     · PPG arm — SYNTH.renderPPG(tl,win) → PPGDSP.parsePPG → PPGDSP.analyze → pulse
       foot times + per-beat SQI; truth = SYNTH.buildRR(tl) inside the window.
   Matching is PAT-corrected (median detected−true lag) so the PPG pulse-arrival
   delay doesn't read as a miss; tolerance ±120 ms. Apnea label per beat is the
   master timeline's own apnea/hypopnea event windows (the perfusion driver).

   Clock Contract: every time is the floating wall-clock from the timeline. 100% local.
   ════════════════════════════════════════════════════════════════════════════ */
'use strict';

/* ── permissive DOM / window shim (load-time only; the math is DOM-free) — mirrors cohort-worker ── */
(function installDomShim() {
  var stub = new Proxy(function () {}, {
    get: function (t, p) {
      if (p === 'outerHTML' || p === 'innerHTML') return '';
      if (p === Symbol.toPrimitive || p === 'toString')
        return function () {
          return '';
        };
      return stub;
    },
    set: function () {
      return true;
    },
    apply: function () {
      return stub;
    },
    construct: function () {
      return stub;
    },
    has: function () {
      return true;
    }
  });
  var doc = new Proxy(
    {},
    {
      get: function (t, p) {
        if (p === 'getElementById' || p === 'querySelector' || p === 'querySelectorAll' || p === 'createElement' || p === 'getElementsByClassName' || p === 'getElementsByTagName')
          return function () {
            return stub;
          };
        if (p === 'documentElement' || p === 'head' || p === 'body') return stub;
        if (p === 'addEventListener' || p === 'removeEventListener') return function () {};
        if (p === 'cookie') return '';
        return stub;
      },
      set: function () {
        return true;
      },
      has: function () {
        return true;
      }
    }
  );
  self.document = doc;
  self.window = self;
  if (typeof self.navigator === 'undefined') self.navigator = { userAgent: 'qrs-yield-worker' };
  self.localStorage = {
    getItem: function () {
      return null;
    },
    setItem: function () {},
    removeItem: function () {}
  };
  self.matchMedia = function () {
    return { matches: false, addListener: function () {}, removeListener: function () {}, addEventListener: function () {} };
  };
})();

var SCRIPTS = ['synth-gen.js', 'cohort-gen.js', 'cohort-full.js', 'kernel-constants.js', 'clock.js', 'ecgdex-morph.js', 'ecgdex-dsp.js', 'ppgdex-morph.js', 'ppgdex-dsp.js'];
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
    if (xhr.status && xhr.status >= 400) throw new Error('qrs-yield-worker: fetch ' + url + ' → ' + xhr.status);
    (0, eval)(self.DexBuild.classicify(xhr.responseText));
    /* @blob-strip:end */
  }
}
var READY = false;
var TOL = 0.12; // beat-match tolerance (s) after PAT lag correction

// ── helpers ──
/* ∅ An empty list has no median. Returning 0 published a LAG OF 0 ms — a legal, and the most
   flattering, value — for a window where the detector found no beats at all, so a total miss read as
   perfect timing (CLAUDE.md §∅: `0` is never a stand-in for an unmeasured value). The sole caller is
   `matchWindow`'s PAT lag below, which now refuses with it. */
function median(a) {
  if (!a.length) return null;
  var s = a.slice().sort(function (x, y) {
    return x - y;
  });
  var m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function rmssdOf(rr) {
  if (!rr || rr.length < 3) return null;
  var s = 0,
    c = 0;
  for (var i = 1; i < rr.length; i++) {
    var d = rr[i] - rr[i - 1];
    s += d * d;
    c++;
  }
  return c ? Math.sqrt(s / c) : null;
}
// clean a true RR series the way the detectors do (clip + local-median outlier replace) so the
// "true rMSSD" is a fair reference, not inflated by the planted ectopics the detector also corrects.
function cleanRR(raw) {
  var rr = raw.slice();
  for (var i = 0; i < raw.length; i++) {
    var lo = Math.max(0, i - 5),
      hi = Math.min(raw.length, i + 6),
      seg = [];
    for (var j = lo; j < hi; j++) if (j !== i) seg.push(raw[j]);
    seg.sort(function (a, b) {
      return a - b;
    });
    var med = seg[seg.length >> 1] || raw[i];
    if (raw[i] < 300 || raw[i] > 2200 || (med && Math.abs(raw[i] - med) / med > 0.2)) rr[i] = med;
  }
  return rr;
}
function apneaAt(tl, relSec) {
  for (var i = 0; i < tl.events.length; i++) {
    var e = tl.events[i];
    if (relSec >= e.relSec && relSec < e.relSec + e.durSec) return true;
  }
  return false;
}
// rMSSD reconstructed from a beat-time series (sec), the SAME way for true and detected, so the
// detected−true difference isolates the YIELD effect (missed / extra beats) — NOT the detector's
// internal gating/interpolation policy (which deflates rMSSD independently of yield). Times → RR
// (ms) → local-median outlier clean → rMSSD.
function rmssdFromTimes(timesSec) {
  if (!timesSec || timesSec.length < 4) return null;
  var t = timesSec.slice().sort(function (a, b) {
    return a - b;
  });
  var rr = [];
  for (var i = 1; i < t.length; i++) {
    var d = (t[i] - t[i - 1]) * 1000;
    if (d > 200 && d < 3000) rr.push(d);
  }
  return rmssdOf(cleanRR(rr));
}

// Core matcher: truth beats (window-relative sec + apnea flag) vs detected beats
// (window-relative sec + per-beat SQI + night-relative sec for apnea labelling).
function matchWindow(truth, det, winStartRel, tl) {
  // 1) PAT/lag = median(detected − nearest true)
  var deltas = [];
  for (var k = 0; k < det.t.length; k++) {
    var best = Infinity;
    for (var i = 0; i < truth.t.length; i++) {
      var d = det.t[k] - truth.t[i];
      if (Math.abs(d) < Math.abs(best)) best = d;
    }
    if (isFinite(best)) deltas.push(best);
  }
  /* `deltas` is empty exactly when one side of the match has no beats: no detected beat (a total
     detector miss) or no true beat in the window. There is no lag to measure, so `lag` is null and
     `lagMs` publishes null. The two matching loops below still need a NUMBER, and 0 is correct for
     them precisely because they cannot match anything: each iterates the side that is empty, or
     compares against it. Keeping the two apart is what stops the refusal from changing recall. */
  var lag = median(deltas);
  var lagForMatch = lag == null ? 0 : lag;

  // 2) recall — for each true beat, is there a detected beat within TOL of (true + lag)?
  var rec = { apnea: { tot: 0, hit: 0 }, clean: { tot: 0, hit: 0 } };
  for (var i = 0; i < truth.t.length; i++) {
    var ti = truth.t[i],
      hit = false;
    for (var k = 0; k < det.t.length; k++) {
      if (Math.abs(det.t[k] - ti - lagForMatch) <= TOL) {
        hit = true;
        break;
      }
    }
    var b = truth.apnea[i] ? rec.apnea : rec.clean;
    b.tot++;
    if (hit) b.hit++;
  }

  // 3) precision + SQI stratified by apnea (apnea label of the detected beat's instant)
  var prec = { tot: 0, hit: 0 };
  var sqiApnea = { sum: 0, n: 0 },
    sqiClean = { sum: 0, n: 0 };
  for (var k = 0; k < det.t.length; k++) {
    var dk = det.t[k],
      m = false;
    for (var i = 0; i < truth.t.length; i++) {
      if (Math.abs(dk - truth.t[i] - lagForMatch) <= TOL) {
        m = true;
        break;
      }
    }
    prec.tot++;
    if (m) prec.hit++;
    var inAp = apneaAt(tl, winStartRel + dk);
    var sv = det.sqi[k];
    if (sv != null && isFinite(sv)) {
      if (inAp) {
        sqiApnea.sum += sv;
        sqiApnea.n++;
      } else {
        sqiClean.sum += sv;
        sqiClean.n++;
      }
    }
  }
  return { recall: rec, prec: prec, sqiApnea: sqiApnea, sqiClean: sqiClean, lagMs: lag == null ? null : Math.round(lag * 1000) };
}

/* ∅ A timeline with no start is a refusal by name. Arithmetic reads a null start as 0, so the window
   would move to 1970 and the arm would report zero true beats as a measurement. */
var NO_NIGHT_START = 'no-night-start';

// ── ECG arm ──
function ecgWindow(tl) {
  if (!Number.isFinite(tl.t0Ms)) return { refused: NO_NIGHT_START };
  var win = SYNTH.pickWindow(tl);
  var rec = CohortFull.renderECGInt16(tl, win, SYNTH);
  /* ∅ A null from the renderer is a REFUSAL, not an absence: it names its reason so `doJob` can
     report the window it did not measure. A bare `return null` here left the record as
     `ecg: null, errors: {}`, and the collector read that as a window that simply produced no
     sample — the population shrank and the page said nothing. */
  if (!rec) return { refused: CohortFull.ECG_WINDOW_REFUSED };
  var r = ECGDSP.analyze(rec);
  // truth: deviceRR beats inside the window (deviceRR carries +/-2 s guard → clamp)
  var lenSec = win.lenSec,
    tT = [],
    tA = [],
    rrTrue = [];
  for (var i = 0; i < rec.deviceRR.length; i++) {
    var b = rec.deviceRR[i];
    var relWin = (b.tsMs - rec.t0Ms) / 1000;
    if (relWin < 0 || relWin > lenSec) continue;
    tT.push(relWin);
    tA.push(apneaAt(tl, win.startRel + relWin));
    rrTrue.push(b.rr);
  }
  var truth = { t: tT, apnea: tA };
  var det = { t: (r.times || []).slice(), sqi: (r.sqi || []).slice() };
  var mw = matchWindow(truth, det, win.startRel, tl);
  return {
    arm: 'ECG',
    ahi: tl.cfg.ahi,
    cpap: !!tl.cfg.cpap,
    recall: mw.recall,
    prec: mw.prec,
    sqiApnea: mw.sqiApnea,
    sqiClean: mw.sqiClean,
    nTrue: tT.length,
    nDet: det.t.length,
    lagMs: mw.lagMs,
    rmssdTrue: rmssdFromTimes(tT),
    rmssdDet: rmssdFromTimes(det.t),
    rmssdNode: r.rmssd != null ? r.rmssd : null,
    meanSQI: r.meanSQI != null ? r.meanSQI : null
  };
}

// ── PPG arm ──
function ppgWindow(tl) {
  if (!Number.isFinite(tl.t0Ms)) return { refused: NO_NIGHT_START };
  var win = SYNTH.pickWindow(tl);
  var text = SYNTH.renderPPG(tl, win);
  var rec = PPGDSP.parsePPG(text);
  var r = PPGDSP.analyze(rec);
  var t0Win = tl.t0Ms + win.startRel * 1000,
    lenSec = win.lenSec;
  var all = SYNTH.buildRR(tl),
    tT = [],
    tA = [],
    rrTrue = [],
    prevMs = null;
  for (var i = 0; i < all.length; i++) {
    var b = all[i];
    var relWin = (b.tMs - t0Win) / 1000;
    if (relWin < 0 || relWin > lenSec) continue;
    tT.push(relWin);
    tA.push(apneaAt(tl, win.startRel + relWin));
    if (prevMs != null) rrTrue.push(b.tMs - prevMs);
    prevMs = b.tMs;
  }
  var truth = { t: tT, apnea: tA };
  var det = {
    t: (r.beatTimes || []).filter(function (v) {
      return v != null;
    }),
    sqi: (r.sqi || []).slice()
  };
  // beatTimes/sqi are index-aligned to det.peaks; keep only the aligned, finite-time pairs
  var dt = [],
    ds = [];
  for (var k = 0; k < (r.beatTimes || []).length; k++) {
    if (r.beatTimes[k] != null && isFinite(r.beatTimes[k])) {
      dt.push(r.beatTimes[k]);
      ds.push(r.sqi ? r.sqi[k] : null);
    }
  }
  det = { t: dt, sqi: ds };
  var mw = matchWindow(truth, det, win.startRel, tl);
  return {
    arm: 'PPG',
    ahi: tl.cfg.ahi,
    cpap: !!tl.cfg.cpap,
    recall: mw.recall,
    prec: mw.prec,
    sqiApnea: mw.sqiApnea,
    sqiClean: mw.sqiClean,
    nTrue: tT.length,
    nDet: det.t.length,
    lagMs: mw.lagMs,
    rmssdTrue: rmssdFromTimes(tT),
    rmssdDet: rmssdFromTimes(det.t),
    rmssdNode: r.rmssd != null ? r.rmssd : null,
    meanSQI: r.meanSQI != null ? r.meanSQI : null
  };
}

function doJob(seed) {
  var pf = CohortGen.patient(seed, { only: [], attachTimelines: true });
  var ecgNight = pf.nights.find(function (nt) {
    return nt.present.ECGDex && nt.tl;
  });
  var ppgNight = pf.nights.find(function (nt) {
    return (nt.present.ECGDex || nt.present.PulseDex) && nt.tl;
  });
  var ecg = null,
    ppg = null,
    errs = {},
    /* ∅ A REFUSAL IS NOT A THROW, and neither is an absence. `errors` carries what threw;
       `refusals` carries each arm that this job could not measure, with the reason. The two arms
       below could each leave no sample for three different causes — the patient carries no night
       for the arm, the renderer refused the window, or the pipeline threw — and before this only
       the throw reached the record. The collector counts each kind on its own. */
    refs = {};
  if (ecgNight) {
    try {
      ecg = ecgWindow(ecgNight.tl);
    } catch (e) {
      errs.ECG = String((e && e.message) || e);
    }
    if (ecg && ecg.refused) {
      refs.ECG = ecg.refused;
      ecg = null;
    }
  } else refs.ECG = 'no-ecg-night';
  if (ppgNight) {
    try {
      ppg = ppgWindow(ppgNight.tl);
    } catch (e) {
      errs.PPG = String((e && e.message) || e);
    }
    if (ppg && ppg.refused) {
      refs.PPG = ppg.refused;
      ppg = null;
    }
  } else refs.PPG = 'no-ppg-night';
  return {
    seed: seed,
    age: pf.profile.age,
    sev: pf.profile.osaSeverity,
    baseAHI: pf.profile.baseAHI,
    ecg: ecg,
    ppg: ppg,
    errors: errs,
    refusals: refs
  };
}

self.onmessage = function (e) {
  var m = e.data || {};
  if (m.type === 'init') {
    try {
      SCRIPTS.forEach(loadScript);
      READY = true;
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'ready', err: String((err && err.message) || err) });
    }
    return;
  }
  if (m.type === 'job') {
    if (!READY) {
      self.postMessage({ type: 'done', error: 'not ready' });
      return;
    }
    try {
      var res = doJob(m.seed >>> 0);
      /* `reqId` and `wallMs` USED TO SHIP HERE and no consumer read either — found 2026-09-27 when the
         worker-boundary gate's extractor learned to read inline postMessage literals. The consumer serialises
         one job per worker record, so it never correlates by `reqId`; it echoed back and was dropped. `wallMs`
         was a per-job wall time nobody surfaced. Deleted rather than surfaced, following this gate's own
         `detailCorr` precedent ("work with no consumer"); re-add either the moment something reads it. The
         error paths below dropped it too, for the same reason: the consumer correlates nothing, so the echo
         was unread on every path that carried it. What remains is `{type, err, error, result}`, and the page
         reads all four. */
      self.postMessage({ type: 'done', result: res });
    } catch (err) {
      self.postMessage({ type: 'done', error: String((err && err.message) || err) });
    }
  }
};
