/*
 * pat-feasibility-worker.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * Worker lane for the PAT feasibility batch (PAT-FEASIBILITY-2026-07-08-BRIEF). One night
 * per lane: reads its own H10 _ECG.txt + Verity _PPG.txt File objects, runs the PRODUCTION
 * detectors (ECGDSP Pan-Tompkins R-peaks + PPGDSP 3-LED consensus feet), and returns the
 * coupling summary (shared-clock test, match rate, median lag, beat-to-beat IQR, drift +
 * ppm + linear-vs-wander, verdict). The raw ECG is multi-MB → NOTHING runs on the main
 * thread. The compute is byte-identical to the single-file engine (pat-feasibility.js).
 * Co-load order (CONTRIBUTING.md): kernel-constants → clock → DSPs; window→self shim first.
 */
if (typeof window === 'undefined') {
  self.window = self;
} // *-dsp.js reference `window` at load
// ESM-MIGRATION: importScripts SyntaxErrors on a dual-mode DSP's top-level `export`; fall back to
// fetch → DexBuild.classicify → eval (build-core.js is worker-safe, attaches DexBuild to self). No-op
// on classic files, so plain-global helpers load with unchanged scoping.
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
    if (xhr.status && xhr.status >= 400) throw new Error('pat-feasibility-worker: fetch ' + url + ' → ' + xhr.status);
    (0, eval)(self.DexBuild.classicify(xhr.responseText));
    /* @blob-strip:end */
  }
}
var DSP_OK = false,
  DSP_ERR = '';
try {
  /* `analysis-stats.js` joined 2026-09-26: the confidence-weighted statistics live THERE, not here, for
     the reason `pat-align.js` was extracted from this very file — a worker's top-level functions can only
     ever be SOURCE-SCANNED by the suite, never executed, so a mechanism that lives here cannot carry the
     planted known-answer test it needs. `AnalysisStats` is already loadable and co-loaded in both lanes. */
  ['kernel-constants.js', 'clock.js', 'consensus-dissent.js', 'pat-gate.js', 'pat-align.js', 'analysis-stats.js', 'muse-frame.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js'].forEach(loadScript);
  DSP_OK = !!(typeof ECGDSP !== 'undefined' && ECGDSP.parseECG && typeof PPGDSP !== 'undefined' && PPGDSP.parsePPG);
} catch (e) {
  DSP_ERR = String((e && e.message) || e);
}

/* THE RATE AND ITS REASON, IN ONE PLACE. A ppm is a RANGE over a SPAN, so it has two ways to be
   absent and they are not the same sentence: a night with no overlap has nothing to divide by, while a
   night with overlap but no bins has no numerator. Collapsing both to `NaN` — which is what shipped
   until now — hands the page an em-dash and the download a `null` with nothing beside either.
   Bare `isFinite` is the RIGHT form on both arguments and not the null-admitting one: `driftRange` and
   `overlapMin` are numbers-or-NaN by construction here, never null. */
/* P-2 (Tern batch 12) · THE DENOMINATOR IS THE SPAN THE NUMERATOR WAS MEASURED OVER. `driftRange` is
   the spread of the BIN MEDIANS, and a bin exists only where beats paired, so dividing it by the
   NOMINAL ECG∩PPG overlap charged the range to stretches that contributed no bin — a 16× understatement
   on the measured corpus, on a figure that reaches a card. `coveredMin` is the paired span, first
   paired beat to last. `nominalMin` (OPTIONAL, LAST) is the overlap, kept so the published rate can
   state its coverage beside it: a reduced coverage ANNOTATES, it does not refuse (owner, 2026-09-17). */
function driftPpmWithReason(driftRange, coveredMin, nominalMin) {
  if (!(coveredMin > 0)) return { ppm: NaN, reason: 'drift rate not measurable: ' + (isFinite(coveredMin) ? coveredMin.toFixed(1) : 'no') + ' min of PAIRED span (≤ 0)' };
  if (!isFinite(driftRange)) return { ppm: NaN, reason: 'drift rate not measurable: the drift range it divides is absent' };
  return { ppm: (driftRange / (coveredMin * 60000)) * 1e6, reason: null, coveredMin: coveredMin, nominalMin: isFinite(nominalMin) ? nominalMin : null };
}

var LAG_SEARCH_MS = 2000,
  LAG_TOL_MS = 90,
  BIN_MIN = 5, // bin WIDTH in minutes — NOT a minimum pair count. See BIN_MATCH_MIN.
  PHYS_LO = 200,
  PHYS_HI = 650,
  FINGER_ANKLE_BAND = { lo: 0, hi: 400 },
  /* ── THE FOREHEAD BANDS ARE STATED, NEVER FITTED ────────────────────────────────────────────────
     `PHYS_LO` = 200 ms is the chest→ankle physiological floor, and it EXCLUDES a real chest→forehead
     PAT. The carotid road is short, so the published range sits near 100-150 ms. A leg that reused
     200 ms would refuse every true pairing and keep the late ones only, which biases the dispersion
     the hat reads. So the chest→forehead leg takes a WIDE stated search band, and the site→site
     differentials take the same 0-400 ms window the finger→ankle leg already uses.
     Both are SEARCH WINDOWS, never a number read off the corpus they judge. Every forehead output is
     graded `experimental`, and each leg publishes its own observed lag median and IQR, so a later
     corpus measurement can narrow these bands on evidence (decision #8959). */
  CHEST_FOREHEAD_BAND = { lo: 50, hi: 400 },
  FOREHEAD_SITE_BAND = { lo: 0, hi: 400 };

function median(a) {
  if (!a.length) return NaN;
  var b = a.slice().sort(function (x, y) {
    return x - y;
  });
  var m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}
function quantile(a, q) {
  if (!a.length) return NaN;
  var b = a.slice().sort(function (x, y) {
    return x - y;
  });
  var i = (b.length - 1) * q,
    lo = Math.floor(i),
    hi = Math.ceil(i);
  return lo === hi ? b[lo] : b[lo] + (b[hi] - b[lo]) * (i - lo);
}

/* ∅ Did this corner publish a per-second confidence? An empty map graded no second, so it did not. */
function publishedConf(conf) {
  return !!conf && conf.size > 0;
}

/* ── THE AXIS IS A REQUEST NOW, AND THE DEFAULT IS THE ONE THIS SURFACE SHIPPED ─────────────
   Row `2026-11-26-the-pat-worker-holds-a-knobless-piecewise-ecg-axis`: this leg timed every R peak on
   `rec.tMsAt`, the PIECEWISE axis, and it took no axis request, so no caller could ask for the
   counter axis that every PAT tool defaults to (`rPeakTimesOnAxis`, `counter` since #4783). The three
   names and the arithmetic match that function, so a page and a tool now ask one question of two
   realms. `m.ecgAxis` on the job message carries the request in, which is the front door the row
   says no caller had.
   THE DEFAULT STAYS `piecewise`. A flip moves every number this surface published, so it is the PAT
   programme's call and the owner's, and this unit measured the move rather than taking it.
   MEASURED 2026-11-26 over the box corpus, 69 ECG fragments on 13 nights, 56 measured and 13 excluded
   (12 under 100 beats, 1 refused below): per fragment the piecewise and counter R trains differ by a
   median 32.3 ms, and 21 of the 56 carry a median difference above the 60 ms PAT bar. Within one
   fragment the difference spans a median 52.7 ms and 25 of 56 span more than 60 ms, so a 5-minute bin
   keeps part of it. The beat-to-beat effect is small on most fragments (RR p95 median 2.3 ms) and
   reaches 5.8 s on a fragment whose device clock steps 19 s. `tMsCorrected` reads true on all 56.
   SORTEDNESS REFUSES, ON EVERY AXIS. A device clock can run backwards, and `rPeakTimesOnAxis` throws
   there, so the ported copy already refused the fragment this leg shipped: 1 of the 57 fragments that
   reached the arithmetic built a non-monotone PIECEWISE train (2026-08-18, beat 6015 of 24832, the
   device clock stepping 8.7 s). A train that runs backwards is a wrong answer rather than a noisy
   one, and §∅ refuses a discontinuity, so this leg names it instead of posting it. */
var ECG_AXES = ['piecewise', 'counter', 'linear'];
/* ONE COPY OF THE ARITHMETIC, as `ecgCounterTimeMs` + `rPeakTimesOnAxis` hold it in `tools/`:
   `piecewise` is the record's own host-disciplined map, `counter` is the device counter under the
   ppm scale the axis applied, and `linear` is the mean rate. Each falls back to the mean rate when
   the file carries no counter, so no axis here can fabricate a clock the device never wrote. */
/* P-1 (Tern batch 12) · WHICH AXIS THIS RECORD CAN ACTUALLY CARRY, asked ONCE per record and before
   any beat is timed. `ecgAxisTimeMs` below falls back to the mean rate when the file carries no
   counter or no host map — which is right, because an axis must never fabricate a clock the device
   never wrote — but the caller then reported the axis it ASKED for, so a consumer read `counter` off
   a train the mean rate timed. The predicate is the same condition the fallback arms test, kept here
   so the answer travels out beside the train with a named reason (§∅). */
function ecgAxisAvailable(rec, axis) {
  if (axis === 'piecewise') return typeof rec.tMsAt === 'function';
  if (axis === 'counter') return typeof rec.devMsAt === 'function';
  return true;
}
function ecgAxisTimeMs(rec, pos, axis) {
  var lin = rec.t0Ms + (pos / rec.fs) * 1000;
  if (axis === 'linear') return lin;
  /* THE FALLBACK ARM IS SPELLED IN FULL, and `lin` sits beside it rather than inside it: the root
     R-peak-timer census in `tests/dex-tests.js` reads this file for the host-axis ternary with the
     index form as its own fallback, and a named variable there reads as a private whole-file rate. */
  if (axis === 'piecewise') return typeof rec.tMsAt === 'function' ? rec.tMsAt(pos) : rec.t0Ms + (pos / rec.fs) * 1000;
  var dev = typeof rec.devMsAt === 'function' ? rec.devMsAt(pos) : null;
  if (dev == null || !isFinite(dev)) return lin;
  var ha = rec.hostAxis;
  var scale = ha && ha.applied === true && isFinite(ha.ppm) ? 1 + ha.ppm * 1e-6 : 1;
  return rec.t0Ms + dev * scale;
}
/* `runsText` (OPTIONAL, LAST — §🧪) is the `_ECGRUNS.txt` companion's bytes when the page paired one.
   Absent ⇒ every line below runs exactly as it did, so no fixture moves on the no-sidecar path.
   `opts.axis` (OPTIONAL, LAST) names the axis. An omitted object takes the default; a caller that
   WROTE the key and spelled nothing meant to ask, so that refuses rather than falling through. */
function ecgRpeakTimes(text, runsText, opts) {
  if (opts && 'axis' in opts && !opts.axis) throw new Error('ecgRpeakTimes: axis is piecewise, counter or linear, never ' + String(opts.axis) + ' — omit the opts object to take the default');
  var axis = (opts && opts.axis) || 'piecewise';
  if (ECG_AXES.indexOf(axis) < 0) throw new Error('ecgRpeakTimes: axis is piecewise, counter or linear, never ' + axis);
  // `opts.seamsText` (OPTIONAL): the `_ECGSEAMS.txt` companion. An empty file is not an absent one (∅).
  var seamsText = opts && opts.seamsText != null ? opts.seamsText : null;
  var rec = runsText || seamsText != null ? ECGDSP.parseECG(text, { runsText: runsText || null, seamsText: seamsText }) : ECGDSP.parseECG(text);
  if (rec.t0Ms == null) throw new Error('ECG file carried no phone timestamp.');
  /* The one road to the first beats: on a lead whose main wave points down, `bp` and the places come from a copy with
     the opposite sign, as in `ECGDSP.analyze`. Its beats are 33 ms late otherwise. */
  var oriented = ECGDSP.detectOriented(rec.int16, rec.fs);
  var bp = oriented.bp;
  var raw = oriented.peaks;
  var nDetected = raw.length;
  /* ── §∅ THE RAIL GOES OUT BEFORE THE CONFIDENCE JUDGEMENT ────────────────────────────────────────
     `parseECG` ATTACHES the sidecar (`rec.blankingSpans`) and nulls nothing — the spans travel out of
     band beside the samples, by design, because a NaN would delete the ROW and turn an absence of
     VALUE into an absence of TIME. So a caller that passes the sidecar and then runs `detectPeaks`
     over the same samples still reports R-peaks inside a span the box recorded as measuring nothing.
     A peak there is not a low-confidence beat to be weighed; it is no beat at all, which is why it
     leaves ahead of `dropArtifactPeaks` rather than through it. `nRaw` below keeps naming the
     DETECTOR's own count, so the existing "(of N detected)" line stays true. */
  var blankRanges = typeof PATGate !== 'undefined' && PATGate.runRanges ? PATGate.runRanges(rec.blankingSpans) : [];
  var blanked = typeof PATGate !== 'undefined' && PATGate.dropInRuns ? PATGate.dropInRuns(raw, blankRanges) : { kept: raw, nDropped: 0, applied: false };
  raw = blanked.kept;
  /* P-1 · The axis the beats were TIMED ON, decided before the loop so the whole train sits on one
     clock, and a record that cannot carry the request is timed by the mean rate under its own name. */
  var axisUsed = ecgAxisAvailable(rec, axis) ? axis : 'linear',
    axisReason =
      axisUsed === axis ? null : 'ECG axis ' + axis + ' not available: the record carries no ' + (axis === 'counter' ? 'device counter' : 'host map') + ', so the mean rate timed these beats';
  /* ONE AXIS FOR EVERY SECOND BELOW. The confidence map, the artifact gate and the blanked seconds are
     joined by the second, and `legWeights` joins that map to the published beat times. Row count over rate
     is not a time after a hole, so all four read the axis and the sub-sample position that time the beats. */
  var rowMsAt = function (i) {
      return ecgAxisTimeMs(rec, i, axisUsed);
    },
    rawPos = typeof ECGDSP.refinePeaks === 'function' ? ECGDSP.refinePeaks(bp, raw, rec.fs, oriented.samples).refIdx : null,
    rawMs = Float64Array.from(raw, function (p, k) {
      return rowMsAt(rawPos && isFinite(rawPos[k]) ? rawPos[k] : p);
    });
  /* artifact seconds out BEFORE refinement — ECGDex's own rule (pat-gate.js dropArtifactPeaks) */
  var conf = typeof ECGDSP.hrConfidence === 'function' ? ECGDSP.hrConfidence(rec.int16, bp, raw, rec.fs, rec.t0Ms, rawMs) : null;
  var gated =
    typeof PATGate !== 'undefined' && PATGate.dropArtifactPeaks
      ? PATGate.dropArtifactPeaks(raw, conf, rec.fs, rec.t0Ms, rawMs)
      : { kept: raw, nRaw: raw.length, nDropped: 0, artifactSec: null, applied: false, reason: 'the artifact gate is not loaded' };
  var peaks = gated.kept;
  /* The UNION of the two unmeasured-second sets, so `sharedClock` divides by the time this leg really
     measured. Adding the two counts would subtract a second that is both rail-pinned and
     low-confidence twice and over-read the rate. `null` without a sidecar — the denominator then
     stays the artifact-only one it has always been (§∅: no sidecar is not zero blanked seconds). */
  var unmeasuredSec = null;
  /* ∅ AN UNPLACED SIDECAR IS NOT A BLANK-FREE ONE. `parseECG` nulls `blankingSpans` and names the
     reason when no fragment placed the companion's rows, so the blanking half of this union could not
     be read. Keeping the artifact-only size there would publish a smaller unmeasured span than the
     evidence supports. It stays `null`, and `validity.unplacedReason` below carries the parser's own
     sentence. */
  if (rec.runsSidecar && !rec.blankingSpansReason) {
    var _u = PATGate.runSeconds(blankRanges, rec.fs, rec.t0Ms, rowMsAt);
    if (gated.droppedSec)
      gated.droppedSec.forEach(function (sec) {
        _u.add(sec);
      });
    unmeasuredSec = _u.size;
  }
  var t = new Float64Array(peaks.length);
  /* R-peak TIME, not rate: ride the host-disciplined axis when one exists. `i / fs` is the DEVICE
     clock, and on 160 of 187 real ECG fragments the ppm path is REFUSED by its 40-min span gate — so
     those fragments carried no time correction at all. Measured over 15 box nights: median divergence
     48 ms on refused fragments (max 1479 ms), against 0.1 ms where the ppm had already applied. A
     48 ms axis error is not survivable against a 60 ms PAT bar. `tMsAt` falls back to device time when
     there is no independent second clock, so this can never fabricate one. */
  /* ── AND THE POSITION MUST BE SUB-SAMPLE, or the axis work above is spent on a rounded input ──────
     `detectPeaks` returns INTEGER indices. `tMsAt` accepts a fractional one — its own comment says
     sub-sample R positions "must not be rounded before the correction is applied" — and this caller
     handed it whole samples anyway, so the refinement the node performs for its own beat series was
     discarded on the way to PAT. PAT-FORENSICS-AXIS-LEG-ASYMMETRY marks this leg ✅ fractional-safe;
     that is true of the FUNCTION and was false of the LEG.
     Measured 2026-09-14 on a real H10 night (35 305 beats): integer vs sub-sample differ p50 1.85 ms,
     p95 6.09 ms, max 7.70 ms — one whole sample at 129.99 Hz, against a 60 ms PAT bar and a lag that
     is a DIFFERENCE of two legs, so the two quantisations do not cancel.
     `refinePeaks` needed exporting from ECGDSP to reach it; it was unreachable, which is why this
     read as a choice rather than a limitation. */
  var refined = typeof ECGDSP.refinePeaks === 'function' ? ECGDSP.refinePeaks(bp, peaks, rec.fs, oriented.samples).refIdx : null;
  var posAt = function (k) {
    var p = refined && isFinite(refined[k]) ? refined[k] : peaks[k];
    return p;
  };
  /* AND THE BEATS THE COUNTER ITSELF COULD NOT PLACE. `devMsAt` may answer for the record and still
     return nothing at a position, and that beat falls to the mean rate inside `ecgAxisTimeMs`. A
     mixed train is reported as a COUNT beside the axis rather than hidden under its name. */
  var offAxis = 0;
  for (var i = 0; i < peaks.length; i++) {
    if (axisUsed === 'counter') {
      var dvi = rec.devMsAt(posAt(i));
      if (dvi == null || !isFinite(dvi)) offAxis++;
    }
    t[i] = ecgAxisTimeMs(rec, posAt(i), axisUsed);
  }
  for (var _s = 1; _s < t.length; _s++) if (!(t[_s] >= t[_s - 1])) throw new Error(axisUsed + ' ECG axis broke sortedness at beat ' + _s);
  /* FORWARDED, because this reshape drops anything it does not name — the lesson ppgdex-dsp.js states
     three lines above `timingSource`'s own definition, re-applied one layer down. `parseECG` already
     decided this fragment's axis provenance and it died here, which is why `PATGate.verdict`'s
     NO SHARED CLOCK / DRAWN AXIS refusals had a caller that never passed an axis and so had never
     fired in the shipped runtime. */
  return {
    t0Ms: rec.t0Ms,
    fs: rec.fs,
    /* THE AXIS TRAVELS WITH THE TRAIN, so a consumer reads which clock timed these beats rather than
       assuming the default. A scalar, and never a nested object: the brace rule below binds.
       `ecgAxis` is the axis that TIMED the beats; `ecgAxisRequested` is what the caller asked for,
       and the two differ exactly when `ecgAxisReason` says why (P-1, Tern batch 12). */
    ecgAxis: axisUsed,
    ecgAxisRequested: axis,
    ecgAxisReason: axisReason,
    ecgAxisBeatsOffAxis: axisUsed === 'counter' ? offAxis : null,
    durSec: rec.durSec,
    // the time of the last row, which `t0Ms + durSec` is not after a hole
    endMs: rowMsAt(rec.int16.length - 1),
    times: t,
    n: peaks.length,
    nRaw: nDetected,
    artifactSec: gated.artifactSec,
    artifactGate: gated.applied,
    artifactGateReason: gated.reason || null,
    hostAxis: rec.hostAxis || null,
    /* ADDITIVE 2026-09-26 (PAT classic-vs-fused): the per-second confidence Map this function ALREADY
       computes for `dropArtifactPeaks` and then discarded. A consumer that wants to weight a PAT lag by
       how much each end was trusted had no way to get it without re-deriving `hrConfidence` — i.e.
       re-running bandpass + detect + SQI on the same bytes. `null` when the DSP has no `hrConfidence`,
       and an EMPTY Map with a `reason` when it graded no second. Read it through `publishedConf` (§∅). */
    conf: conf,
    // worker-internal, for the arrival-floor axis below: each R's (sub-sample) position and the sample count
    // the device-time column must match row for row. Never posted.
    pos: Float64Array.from(peaks, function (_, k) {
      return posAt(k);
    }),
    nSamples: rec.int16.length,
    mainWave: { downOverUp: oriented.wave.ratio, turnedOver: oriented.wave.turnedOver, reason: oriented.wave.reason },
    holes: PATGate.timeHoles(
      rowMsAt,
      rec.int16.length,
      1000 / rec.fs,
      (rec.gaps || []).map(function (g) {
        return g.idx;
      })
    ),
    /* ⚠️ LAST IN THE OBJECT DELIBERATELY. The PAT-slip group derives its population with
       `/return \{[^}]*\btimes:[^}]*\}/`, which stops at the FIRST brace — a nested object placed
       ahead of `hostAxis` cuts the axis out of the scanned chunk and reds a forward that is there.
       §∅ THE OUTPUT REPORTS THE ABSENCE IT WAS COMPUTED OVER: a reduced-coverage recording keeps its
       metric with the covered span beside it, so this annotates rather than refuses — the spans are
       dropouts inside one continuous stretch, not a clock seam. `null` when no sidecar was paired:
       "nothing was recorded as blank" and "nobody looked" are different answers. */
    unmeasuredSec: unmeasuredSec,
    /* ∅ THREE STATES, NEVER ONE. Row 2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed:
       a bare `null` here told a reader nothing about WHY this leg refused no span. A companion that
       parsed and placed publishes its sizes. A companion whose rows no fragment placed publishes
       `null` sizes beside the parser's reason, because 0 recorded spans and an unread set are
       different facts. No companion at all publishes a named absence: `parseECG` recomputes no
       blanking spans, so this leg holds no span set to size, which is the state the optical leg
       below can count and this one cannot. */
    validity: rec.runsSidecar
      ? rec.blankingSpansReason
        ? { source: '_ECGRUNS.txt', comparable: rec.runsSidecar.comparable, spans: null, dropped: null, unplacedReason: rec.blankingSpansReason, unmeasuredSec: null }
        : { source: '_ECGRUNS.txt', comparable: rec.runsSidecar.comparable, spans: blankRanges.length, dropped: blanked.nDropped, unmeasuredSec: unmeasuredSec }
      : {
          source: null,
          comparable: null,
          comparableReason: 'no `_ECGRUNS.txt` companion was ingested, and parseECG recomputes no blanking spans, so this leg holds no span set to size',
          spans: null,
          dropped: null,
          wouldDrop: null,
          unmeasuredSec: null
        },
    seams: PATGate.seamsOf(rec)
  };
}
/* `runsText` (OPTIONAL, LAST — §🧪) is the `_PPGRUNS.txt` companion's bytes. This function serves BOTH
   optical legs, so the ankle (Verity) and the finger (O2Ring) each hand it their OWN sidecar.

   `opts` (OPTIONAL, LAST — §🧪) carries ONE switch, and it exists so the counterfactual the row below
   names is measurable WITHOUT a second copy of this function. `opts.pinnedFromRecompute` builds the
   pinned ranges from `rec.spans`, which `parsePPG` publishes on every path, instead of waiting for a
   sidecar to confirm them. Absent or false ⇒ every line runs exactly as it did, so no fixture moves.
   Row `2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed`: 170 of 3618 PPG recordings
   reachable from the corpus search carry the companion, so the refusal reaches 4.7 % of them. Whether
   the shipped default should consume the recompute is NOT decided here — it moves published PAT
   numbers, and the move is what an instrument calling this switch measures. */
/* ── @port-from ppgdex-dsp.js#holdOverGaps ──────────────────────────────────────────────────────
   @port-sha 2b153c3f2d28
   ZERO-ORDER HOLD OVER THE SENTINEL GAPS, reconciled 2026-11-25 against that source text.
   The node's hold is PRIVATE to its own closure: `PPGDSP` exports `parsePPG`, `detectChannel` and
   `consensusBeats`, and never the hold. So the switch above cannot call it and carries this copy,
   which `tools/port-parity.mjs` pins to the source text named here.
   DELIBERATE DIFFERENCE: this copy is ES5, because the build inlines this file as a classic blob
   worker. `Float32Array.from` becomes an indexed copy; the rule it runs is the source's rule.
   The source's own comment states the honesty guarantee: a held sample can shape a filter tail, and
   `gapBeats` still drops every beat whose foot-to-peak span touches a gap. With `opts.holdGaps`
   the caller runs that drop too: `ppgFootTimes` calls the node's exported `PPGDSP.gapBeats` after
   its consensus, so the hold and the drop arrive together, as they do in the node. */
function holdOverGaps(x, gap) {
  var y = new Float32Array(x.length);
  for (var i = 0; i < x.length; i++) y[i] = x[i];
  var last = null;
  for (var j = 0; j < y.length; j++) {
    if (!gap[j]) {
      last = y[j];
      continue;
    }
    if (last !== null) y[j] = last;
  }
  /* Leading gaps have no prior good sample — backfill from the first good one so the array is
     finite. The source backfills the same way, and names the same reason. */
  if (gap[0]) {
    var first = null;
    for (var k = 0; k < y.length && first === null; k++) if (!gap[k]) first = y[k];
    for (var m = 0; m < y.length && gap[m]; m++) y[m] = first !== null ? first : 0;
  }
  return y;
}
/* ── THE FOREHEAD STREAM ARRIVES AS DEVICE FRAMES, NEVER AS SAMPLES ──────────────────────────────
   The Muse S Athena recorder writes one `_RAW.txt` of frames, and the optical samples exist only
   inside them. `MuseFrame.OpticsPpg` decodes them into the per-sample layout `PPGDSP.parsePPG`
   already takes, so this leg needs no second parser. The file is STREAMED: a full night of frames
   passes the longest string a browser can hold, which is why PpgDex streams it too.
   The `finish()` record names its own refusal (`no-row`, `no-optical-record`) and counts what it
   lost, so a night with no optical record reads null with a reason rather than an empty leg (§∅).

   DELEGATED to `PATAlign.decodeMuseOptics` on 2026-11-26 (#8987, the night four-corner unit). The
   decode was a private copy here, and the trio night worker is now a SECOND road that needs it. One
   copy belongs in `pat-align.js`, which no bundle carries; an edit in `muse-frame.js` would instead
   move the `manifestHash` of `EEGDex.html` and `PpgDex.html`, which both inline that file, and the
   compute closure with it. It REFUSES rather than falling back: a local copy as a safety net is what
   this change removed, and §👥.3's rule holds — guarding an absent alias converts a crash into silent
   disablement. */
function decodeMuseOptics(f) {
  if (typeof PATAlign === 'undefined' || !PATAlign || typeof PATAlign.decodeMuseOptics !== 'function') {
    throw new Error('pat-feasibility-worker: PATAlign.decodeMuseOptics unavailable — the forehead stream has no decoder and no local copy is kept');
  }
  return PATAlign.decodeMuseOptics(f);
}
/* `opts` (OPTIONAL and LAST per §🧪) — `holdGaps` below, plus three the forehead corner needs:
     sign        forces the channel polarity. `PATAlign.FOREHEAD.sign` is -1 because the headband
                 reports RECEIVED light, which falls at systole. Absent ⇒ `orientByRise` decides, as
                 every caller before 2026-11-26 got.
     footHiHz    re-times the foot in a narrower band (`PATAlign.FOREHEAD.footHiHz` = 3 Hz). Absent
                 ⇒ `rec.footHiHz` stays unset and the 0.5-8 Hz foot ships.
     seamsText   the stream's own `…SEAMS.txt`. `parsePPG` places the recorded seams on the record;
                 a call carrying none leaves it byte-identical (`ppgdex-dsp.js attachPpgSeams`).
   With none of the three supplied every line below runs as it did, so no published number moves. */
function ppgFootTimes(text, runsText, opts) {
  /* ── THE GUARDED TERNARY IS THE SHAPE THE RATCHET READS ──────────────────────────────────────────
     SAMPLE-VALIDITY-ENVELOPE done-when 4 scans for `runsText` inside a call's OWN argument list, or
     for the else-arm of this exact ternary. An options object assembled ABOVE the call hides the
     sidecar from that scan, and the gate then reports two bare calls where one carries a companion.
     So both companions travel INLINE here. `parsePinnedRuns` and `parsePpgSeams` read `null` and an
     absent key alike, and a caller supplying neither takes the second arm and reaches `parsePPG`
     with no options at all, exactly as every caller before 2026-11-26 did. */
  var _seams = opts && opts.seamsText != null ? opts.seamsText : null;
  var rec = runsText || _seams != null ? PPGDSP.parsePPG(text, { runsText: runsText || null, seamsText: _seams }) : PPGDSP.parsePPG(text);
  if (rec.t0Ms == null) throw new Error('PPG file carried no phone timestamp.');
  if (opts && opts.footHiHz > 0) rec.footHiHz = opts.footHiHz;
  /* ── ∅ THE SENTINEL GAPS REACH THIS DETECTOR AS SIGNAL, AND THE NODE HOLDS THEM OVER FIRST ──────
     Row `2026-09-26-pat-finger-feet-detected-on-unmasked-156-rows`. `PPGDSP.analyze` runs
     `holdOverGaps(c, rec.gap)` before its biquad (`ppgdex-dsp.js`, the `chIn` site), so every
     shipped PpgDex number is detected over a held channel. This function detects over the RAW
     channel, so a blanking run the file itself marks invalid reads here as a plausible diastole.
     Wren measured the move on 2026-09-26: the finger feet shift by a constant -0.74..-0.49 ms per
     night on 68 of 70 ring nights, and on 6 older nights 2.0-3.3 % of feet move past 40 ms.
     THE MASK IS THE DEFAULT. The leg runs the node's rule: hold, then drop every foot that touches
     a marker (`PPGDSP.gapBeats`, below). The mask is the node's own `rec.gap`, so the PAT tools and
     PpgDex agree on which rows are absent. An explicit `opts.holdGaps === false` is the OPT-OUT,
     and it runs the RAW leg for a caller that studies the marker rows themselves.
     #6366 (decision #10512) made the mask the default on 2026-11-30, and decision #10704 (Kestrel,
     2026-12-01) put it back behind the switch after a movement bar moved 338 of 869 judged ring
     recordings past the bar Wren pre-stated on 2026-09-26. Brief
     `PAT-MARKER-MASK-DEFAULT-2026-12-11-BRIEF.md` §3.3 then pre-stated a paired bar against the H10
     R-peak and §3.4 ran it over 102 nights: the hold moves a matched foot -0.68 ms at the median,
     0.14 % of the 482 ms median R-to-foot lag, and it finds the better extra feet. A movement bar
     cannot referee a correctness question, so decision #14808 (Heron, 2026-12-11) takes the flip —
     the ring writes the marker rows itself, so a foot on one reports a sample nothing measured.
     `tools/pat-mask-census.mjs` calls both legs over this shipped function. */
  var _hold = !(opts && opts.holdGaps === false);
  var chIn =
    _hold && rec.gap
      ? rec.ch.map(function (c) {
          return holdOverGaps(c, rec.gap);
        })
      : rec.ch;
  /* ∅ THE SIZE OF THE EXPOSURE IS AVAILABLE ON EVERY PATH, so the record carries it either way.
     A number in `wouldHoldGapSamples` beside a `null` in `gapSamplesHeld` says the switch is off and
     names what it would have held. Both `null` says `parsePPG` published no mask, so nobody looked.
     A `0` in either is a MEASURED zero: the mask exists and marks no sample. */
  var _gapCount = null;
  if (rec.gap) {
    _gapCount = 0;
    for (var _gi = 0; _gi < rec.gap.length; _gi++) if (rec.gap[_gi]) _gapCount++;
  }
  /* ∅ A RECORDING THAT IS ALL MARKERS HAS NOTHING TO HOLD. `holdOverGaps` then has no good sample and
     writes 0 in every row, and the detector would run over a signal that no device sent. The leg
     refuses here with its reason, as it does for an absent stamp. The raw leg (`holdGaps: false`)
     studies the marker rows themselves, so it still runs. */
  if (_hold && _gapCount !== null && _gapCount > 0 && _gapCount === rec.gap.length) throw new Error('every PPG sample is a device marker, so the file holds no measured sample.');
  var _forceSign = opts && (opts.sign === 1 || opts.sign === -1) ? opts.sign : undefined;
  var per = chIn.map(function (c) {
    return PPGDSP.detectChannel(c, rec.fs, _forceSign);
  });
  /* CONSENSUS POLARITY — apply BEFORE the reference pick, which is the order `analyze` ships
     (`ppgdex-dsp.js` applies, then picks): a flipped dissenter's peak count moves, so a pick made
     first would ratify a reference chosen under the polarity the device-wide majority overrules.
     The call is a no-op on a unanimous set and on a 1-1 split, so no undissenting night moves.
     ∅ THE RETURN IS A COUNT, AND A ZERO FROM IT IS FIVE DIFFERENT FACTS — unanimous, a 1-1 tie,
     unsigned channels and a single channel all return 0, and only the first means the channels
     agreed. This lane threw the count away, so a surface fed by it could not say whether the
     stream behind a row was corrected. The signs and the majority are read BEFORE the pass:
     after it the dissenter carries the majority sign and the night reads unanimous. */
  var polVote = PPGDSP.polarityVote(per, rec.fs);
  var polSigns = polVote.signs;
  var polMaj = polVote.maj;
  /* The re-detection reads `chIn`, not `rec.ch`: a dissenter re-detected over the raw channel while
     its peers were detected over the held one would carry two different inputs in one consensus. */
  var polCorrected = PPGDSP.applyConsensusPolarity(
    per,
    function (i, sgn) {
      return PPGDSP.detectChannel(chIn[i], rec.fs, sgn);
    },
    rec.fs
  );
  var polStamp = ConsensusDissent.stampOf(polSigns, polMaj, polCorrected);
  var refIdx = 0,
    best = -1;
  per.forEach(function (p, i) {
    if (p.peaks.length > best) {
      best = p.peaks.length;
      refIdx = i;
    }
  });
  /* @polarity-decision applies
     The shipped PAT feet now ride the device-wide majority, so kept33 counts agreement and not phase. */
  var cons = PPGDSP.consensusBeats(per, refIdx, rec.fs);
  /* ── §∅ A FOOT THAT TOUCHES A MARKER IS NOT A MEASUREMENT ────────────────────────────────────────
     The hold above only gives the filter a finite number. A foot within the node's `GAP_FOOT_SPAN`
     of a marker rests on held values, so it is dropped here by the node's own `gapBeats` — the
     same call `PPGDSP.analyze` makes on its consensus. `peaks`, `feet` and `agree` are
     index-parallel, so all three are cut with one index list.
     ∅ `gapFeetDropped` is `null` when no mask exists or the raw leg ran (nobody looked), and a
     MEASURED count (0 included) when the drop ran. */
  var _gapFeetDropped = null;
  /* A foot at a clock step whose rows carry no time has no arrival time (PG-1). It leaves here on each
     leg, the raw one too: the hold concerns the values, and this is the clock. */
  if ((_hold && rec.gap) || rec.stepAbsent) {
    var _bad = _hold && rec.gap ? PPGDSP.gapBeats(cons.peaks, cons.feet, rec.gap) : new Set();
    if (_hold && rec.gap) _gapFeetDropped = _bad.size;
    if (rec.stepAbsent)
      PPGDSP.stepAbsentBeats(cons.peaks, cons.feet, rec.stepAbsent).forEach(function (k) {
        _bad.add(k);
      });
    if (_bad.size) {
      var _keep = [];
      for (var _k = 0; _k < cons.feet.length; _k++) if (!_bad.has(_k)) _keep.push(_k);
      var _cut = function (arr) {
        return arr
          ? _keep.map(function (k) {
              return arr[k];
            })
          : arr;
      };
      cons = {
        peaks: _cut(cons.peaks),
        feet: _cut(cons.feet),
        agree: _cut(cons.agree),
        clusters: cons.clusters,
        nDropped: cons.nDropped,
        kept33: cons.kept33,
        kept22: cons.kept22,
        singleChannel: cons.singleChannel
      };
    }
  }
  /* ── §∅ A FOOT EVERY CHANNEL WAS PINNED THROUGH IS NOT A BEAT ───────────────────────────────────
     `rec.spans` is per optical channel, and `parsePPG` publishes it with or without a sidecar: the
     in-JS recompute always runs and the file's rows win only where the file could see. Consuming it
     unconditionally would therefore change every existing result, which is a claim about the
     RECOMPUTE this unit did not measure — so the drop is gated on `pinnedCrossCheck`, the field that
     exists only when a sidecar was ingested.
     A consensus foot is the median position across the channels that agreed, so it belongs to no
     single channel. One pinned channel out of three leaves a beat two channels still measured:
     that is reduced COVERAGE and is annotated (`partial`). A foot pinned on EVERY channel was
     measured by nothing and is refused. The O2Ring's single channel makes the two rules one. */
  var _fromRecompute = !!(opts && opts.pinnedFromRecompute);
  /* ── §∅ AN UNCONFIRMED SPAN SET STILL HAS A SIZE, AND THE SILENCE WAS THE DEFECT ────────────────
     Row 2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. The two conditions above
     decide whether a foot is DROPPED. Neither decides whether a reader learns the magnitude, and the
     default path published `validity: null` — a record that says nothing about how much of this
     recording the recompute would have refused. `tools/pat-pinned-move.mjs` measured the reach on
     2026-11-01: of 3618 PPG recordings 170 carry a companion and 3448 do not, so the silent path is
     95.3 % of the corpus.
     The default stays. That run also sampled the counterfactual at stride 60 and found 4 of 60
     recordings moving, 17 feet of 22577, every mover a one-channel finger recording — a floor of 3
     movers, so the switch FAILS its own bar and flipping it would assert a recompute nobody verified.
     So this leg COUNTS and keeps. `_annotateOnly` builds the same ranges, walks the same feet and
     drops none of them, and the counts ride out as `wouldDrop` / `wouldPartial` beside a `dropped`
     that stays `null`. ∅ A count of 0 means the scan ran and bit nothing; `null` means no span set
     existed to scan. */
  var _annotateOnly = !rec.pinnedCrossCheck && !_fromRecompute && Array.isArray(rec.spans);
  var chRanges = [];
  if ((rec.pinnedCrossCheck || _fromRecompute || _annotateOnly) && Array.isArray(rec.spans)) {
    for (var ci = 0; ci < rec.spans.length; ci++) {
      var _sp = rec.spans[ci];
      chRanges.push(PATGate.runRanges((_sp && _sp.spans) || []));
    }
  }
  var chCursors = chRanges.map(function (r) {
    return PATGate.inRunsCursor(r);
  });
  var footIdx = [],
    nAllPinned = 0,
    nPartPinned = 0;
  for (var fi = 0; fi < cons.feet.length; fi++) {
    var _hits = 0;
    for (var cj = 0; cj < chCursors.length; cj++) if (chCursors[cj](cons.feet[fi])) _hits++;
    if (chCursors.length && _hits === chCursors.length) {
      nAllPinned++;
      /* ANNOTATE, NEVER DROP: the counting path keeps the foot, so `times` and `n` read exactly what
         they read before this count existed. */
      if (!_annotateOnly) continue;
    }
    if (_hits) nPartPinned++;
    footIdx.push(fi);
  }
  if (nAllPinned && !_annotateOnly) {
    /* `agree` is index-aligned with `feet` (`consensusBeats` pushes both per cluster), so it is cut
       with the same index list or `beatSQI` would read another beat's agreement. */
    cons = {
      peaks: cons.peaks,
      feet: footIdx.map(function (i) {
        return cons.feet[i];
      }),
      agree: cons.agree
        ? footIdx.map(function (i) {
            return cons.agree[i];
          })
        : cons.agree,
      clusters: cons.clusters,
      nDropped: cons.nDropped,
      kept33: cons.kept33,
      kept22: cons.kept22,
      singleChannel: cons.singleChannel
    };
  }
  var rel = rec.relSec,
    fs = rec.fs,
    t0 = rec.t0Ms,
    t = new Float64Array(cons.feet.length);
  /* ── `rel[idx]` AT A FRACTIONAL idx IS ALWAYS `undefined`, SO THIS ALWAYS FELL BACK ───────────────
     `cons.feet` are sub-sample foot positions. An array subscript with a fractional index misses every
     time, so the `rel[idx] != null` guard was never satisfied and EVERY foot took the `idx / fs`
     branch — discarding the measured per-sample axis for a synthesised constant-rate one. Not a
     refinement lost: a MEASUREMENT lost, which is the correction PAT-FORENSICS-AXIS-LEG-ASYMMETRY
     makes to its own first draft. Measured 0 / 8948 feet on 8 fragments there; re-measured
     2026-09-14 as 26 035 / 26 035 on a 7.2 h Verity night.

     The cost decomposes into two errors that a single lookup fix removes together:
       SLOW  per-5-min-bin median p50 660 ms, p95 928, max 955 — the synthesised axis walking away
             from the measured one. That file has ZERO gaps and its two spans agree exactly (432.9 min
             both ways), so this is a mean rate matching the endpoints while drifting in between —
             the same shape as the ECG abscissa defect (#2477), on the other leg.
       FAST  within-bin residual p50 10.71 ms, p95 41.43 — sub-sample quantisation. Independently
             reproduces the brief's 10.47 ms median-of-medians / 40.4 ms max on different files.
     Against a 60 ms PAT bar the slow term alone is 11-16x.

     Interpolate, as `tools/pat-matchrate-strict.mjs timeAt` already does and as the corpus run
     confirmed at scale (72 514 / 72 514 feet resolving through `relSec`). Fall back to `idx / fs` only
     where `relSec` genuinely cannot answer — a stampless or synthetic record — so the synthetic axis
     remains reachable but is no longer the default by accident. */
  var relN = rel ? rel.length : 0;
  var rowMsAt = function (idx) {
    var sec;
    var i0 = Math.floor(idx);
    if (relN > 1 && i0 >= 0 && i0 < relN) {
      var i1 = Math.min(relN - 1, i0 + 1),
        fr = idx - i0;
      var a = rel[i0],
        b = rel[i1];
      sec = isFinite(a) && isFinite(b) ? a * (1 - fr) + b * fr : isFinite(a) ? a : idx / fs;
    } else sec = idx / fs;
    return t0 + sec * 1000;
  };
  for (var i = 0; i < cons.feet.length; i++) t[i] = rowMsAt(cons.feet[i]);
  /* ADDITIVE 2026-09-26 (PAT classic-vs-fused): the optical leg's per-second confidence, in the call
     shape `sensor-trio-worker.js ppgHrMapReal` already uses — `beatSQI` over the SELECTED channel's
     bandpassed signal and the consensus feet, then `beatConfidence` keyed on the same second floor.
     Not a new estimator: the same two DSP calls that surface already makes, reached from the feet this
     function had already consensus-detected.
     ⚠️ `null` rather than a default when either call is unavailable, and the consumer must SHOW that.
     The O2Ring's single-channel drawn-axis PPG is the case Wren flagged as unverified: if confidence is
     not usable there, the corner renders UNWEIGHTED AND LABELLED, never silently weighted by 1 (§∅). */
  /* THE FEET ARE FRACTIONAL AND `beatSQI` READS WHOLE SAMPLES (board #27312). A fractional index reads
     `undefined`, so each beat had no quality value and each second got the weight 1. The feet are
     rounded for this read only: `times` above keeps the fractional feet.
     With one voting channel the feet belong to the VOTER, so the quality is read there. */
  var _sqiFeet = cons.feet.map(function (fIdx) {
    return Math.round(fIdx);
  });
  var _sqiCh = cons.singleChannel ? PPGDSP.voterRefIdx(refIdx, per, rec.fs).idx : refIdx;
  var _sqi = PPGDSP.beatSQI ? PPGDSP.beatSQI(per[_sqiCh].bp, _sqiFeet, rec.fs, null, cons.agree || null) : null;
  // `t`, the foot times, goes in too: a row count is not a time after a hole.
  var _conf = PPGDSP.beatConfidence && _sqi ? PPGDSP.beatConfidence(_sqiFeet, _sqi, rec.fs, rec.t0Ms, undefined, t) : null;
  // Forwarded for the same reason as the ECG leg above — this is the leg that can actually be DRAWN.
  // `feetIdx` / `nSamples`: worker-internal, for the arrival-floor axis below. Never posted.
  /* The seconds no channel measured, for `sharedClock`'s denominator — the optical twin of the ECG
     leg's union. Only the all-pinned spans count: a span one channel was blind to is time the other
     two measured. `null` without a sidecar, never 0. */
  var _unmeasured = null;
  if (rec.pinnedCrossCheck) {
    var _allPinned = chRanges.length
      ? chRanges.reduce(function (a, b) {
          return PATGate.intersectRuns(a, b);
        })
      : [];
    _unmeasured = PATGate.runSeconds(_allPinned, rec.fs, rec.t0Ms, rowMsAt).size;
  } else if (_fromRecompute && chRanges.length) {
    /* THE RECOMPUTE LEG COMPUTES THE SAME SECONDS AND IS KEPT OUT OF THE BRANCH ABOVE ON PURPOSE: the
       sidecar branch keeps its own arithmetic to the byte, so a file with a sidecar reads exactly what
       it read before this switch existed. ∅ No ranges ⇒ `null` stays, never a 0 that reads as measured
       time. */
    var _allRecomp = chRanges.reduce(function (a, b) {
      return PATGate.intersectRuns(a, b);
    });
    _unmeasured = PATGate.runSeconds(_allRecomp, rec.fs, rec.t0Ms, rowMsAt).size;
  }
  /* The same seconds the counting path would have refused, kept apart from `_unmeasured` because
     nothing was refused here. ∅ `null` where no channel range was built, a number where the
     intersection ran — including 0, which means it ran and found no all-channel span. */
  var _wouldUnmeasured = null;
  if (_annotateOnly && chRanges.length) {
    var _allWould = chRanges.reduce(function (a, b) {
      return PATGate.intersectRuns(a, b);
    });
    _wouldUnmeasured = PATGate.runSeconds(_allWould, rec.fs, rec.t0Ms, rowMsAt).size;
  }
  return {
    t0Ms: rec.t0Ms,
    fs: rec.fs,
    durSec: rec.durSec,
    endMs: rowMsAt(rec.n - 1),
    holes: PATGate.timeHoles(rowMsAt, rec.n, 1000 / rec.fs),
    times: t,
    n: cons.feet.length,
    hostAxis: rec.hostAxis || null,
    conf: _conf,
    feetIdx: cons.feet,
    nSamples: rec.n,
    gapSamplesHeld: _hold ? _gapCount : null,
    wouldHoldGapSamples: _gapCount,
    gapFeetDropped: _gapFeetDropped,
    unmeasuredSec: _unmeasured,
    /* ∅ The consensus-polarity condition this night was read under, and what the pass did about it.
       `shape` separates the four abstentions the count cannot: only `unanimous` means the channels
       agreed. A surface quoting this night's coupling can now say which. */
    polarity: polStamp,
    validity: rec.pinnedCrossCheck
      ? {
          source: '_PPGRUNS.txt',
          comparable: rec.pinnedCrossCheck.comparable,
          channels: chCursors.length,
          dropped: nAllPinned,
          partial: nPartPinned,
          unmeasuredSec: _unmeasured
        }
      : _fromRecompute
        ? {
            /* THE SOURCE NAMES ITSELF. A reader of this block must never mistake a recompute for a
               sidecar: nothing confirmed these spans, so `comparable` is `null` with a named reason
               rather than a borrowed verdict (§∅ — a named reason, never a sentinel). */
            source: 'recompute',
            comparable: null,
            comparableReason: 'no `_PPGRUNS.txt` companion was ingested, so nothing confirms these spans',
            channels: chCursors.length,
            dropped: nAllPinned,
            partial: nPartPinned,
            unmeasuredSec: _unmeasured
          }
        : {
            /* THE UNCONFIRMED RECORD, and ONE branch for two states rather than a second one nothing
               can reach. `source` is `null` because nothing confirmed these spans and nothing
               consumed them, and `dropped` / `partial` are `null` because this leg refused no foot.
               ∅ The two states separate in the COUNTS: a number — 0 included — where the scan walked
               the feet, and `null` where `parsePPG` published no per-channel span set for it to walk. */
            source: null,
            comparable: null,
            comparableReason: _annotateOnly
              ? 'no `_PPGRUNS.txt` companion was ingested, so these recompute spans stand unconfirmed and no foot was refused'
              : 'parsePPG published no per-channel span set, so no leg sized this recording',
            channels: _annotateOnly ? chCursors.length : null,
            dropped: null,
            partial: null,
            wouldDrop: _annotateOnly ? nAllPinned : null,
            wouldPartial: _annotateOnly ? nPartPinned : null,
            unmeasuredSec: null,
            wouldUnmeasuredSec: _wouldUnmeasured
          },
    seams: PATGate.seamsOf(rec)
  };
}
/* The Muse writes its optics inside the frame file, and that file's seam sidecar says `stream=muse`.
   `parsePPG` takes only a `ppg` stream, so it refused every headband seam as foreign. The caller here
   paired the sidecar to the frame file by its stamp and decoded the optics from those frames. */
function foreheadSeamsText(text) {
  return text == null ? null : String(text).replace(/^(#\s*stream=)muse\b/m, '$1ppg');
}
/* A DISCONTINUITY REFUSES (owner ruling 2026-09-17): `windows` that hold a recorded seam go out, by the one
   method in `PATAlign`. `seamsMs` null or omitted: nothing was read, so nothing goes out and the count is null. */
function refuseSeams(windows, seamsMs, startOf, winMs) {
  if (!seamsMs) return { kept: windows, nRefused: null };
  var starts = windows.map(function (w) {
      return { t0: startOf(w) };
    }),
    a = PATAlign.applySeamRefusals(windows, PATAlign.seamRefusals(starts, seamsMs, { winMs: winMs }));
  return { kept: a.kept, nRefused: a.nRefused };
}
function seamTail(n) {
  return n ? ', ' + n + ' refused: clock-seam' : '';
}
function overlap(ecg, ppg) {
  return PATGate.overlapOf(ecg, ppg);
}
/* `sharedClock` moved to pat-gate.js on 2026-08-10, for the reason `verdict()` moved there before it
   (ENGINE-VERIFICATION-FINDINGS §1.5): a gate criterion living in a WORKER cannot be executed by a
   test without hand-extraction via `vm`, and this one was wrong for two years' worth of captures
   without a single assertion touching it. The fix and its evidence are in the pat-gate copy. */
var sharedClock =
  (typeof PATGate !== 'undefined' && PATGate.sharedClock) ||
  function () {
    return { ok: false, reason: 'pat-gate.js not loaded' };
  };
/* `band` (optional, { lo, hi } ms): the pairing window. Omitted ⇒ the chest→peripheral PHYS window, byte-identical
   to every caller before 2026-09-26. The finger→ankle leg passes its own band: the ankle foot follows the finger
   foot by ~100 ms (measured 96–99 ms on 2026-09-25), far below PHYS_LO, and both bands stay under one RR, which
   is what keeps beat slip structurally impossible (see the note in the loop). */
/* ── TIME ORDER IS A PRECONDITION, CHECKED — never assumed, never sorted silently ────────────────────────────
   The pairing below walks both lists forward with one shared cursor, so it is only correct on ascending times.
   A handful of out-of-order stamps at the head is enough to strand the cursor for the whole night: measured on
   2026-09-28, the ring's first 76 feet were placed up to 402 min late by a broken axis (43 inversions), and the
   finger legs "coupled" 6 and 12 beats out of ~23 600 — reported as "no overlap or detection failed", which was
   wrong on both counts. The inversions are a DEFECT UPSTREAM (the axis that produced them), so the honest answer
   is a refusal that names them, not a sort that would pair beats to times that are hours wrong. */
function orderFault(t, what) {
  var inv = 0,
    first = -1,
    bad = 0,
    firstBad = -1;
  /* ∅ A time that is not finite compares false against its neighbours, so the inversion count cannot see it,
     and the pairing cursor below stops at it: the beats after it are lost with no word on the page. */
  for (var b = 0; b < t.length; b++)
    if (!isFinite(t[b])) {
      bad++;
      if (firstBad < 0) firstBad = b;
    }
  if (bad) return what + ' times hold ' + bad + ' value(s) that are not finite, the first at index ' + firstBad + '; a beat with no time cannot be paired, and pairing assumes order';
  for (var i = 1; i < t.length; i++) {
    if (t[i] < t[i - 1]) {
      inv++;
      if (first < 0) first = i;
    }
  }
  return inv ? what + ' times are not in time order — ' + inv + ' inversion(s), the first at index ' + first + '; the axis that produced them is broken, and pairing assumes order' : null;
}
/* `names` (optional, { start, end }): what the two time lists ARE, for the refusal's wording. Omitted ⇒ R-peak →
   pulse-foot; the finger → ankle leg passes its own, because its first list is finger feet, not R-peaks. */
/* `holes` (optional, `[{ fromMs, toMs }]`): the holes of the SECOND file. A beat whose whole window lies in one
   could not pair, so it leaves the denominator of `matchRate` and is counted in `nInHole`. */
/* `seamsMs` (optional): the recorded clock seams of BOTH files. A 5-min bin that holds one goes out before the
   drift figures. The pooled lag and the match rate keep every beat, and `binsRefusedAtSeam` goes beside them. */
function coupledPAT(rTimes, fTimes, band, names, holes, seamsMs) {
  var fault = orderFault(rTimes, (names && names.start) || 'R-peak') || orderFault(fTimes, (names && names.end) || 'pulse-foot');
  if (fault) return { ok: false, reason: fault };
  var PLO = band ? band.lo : PHYS_LO,
    PHI = band ? band.hi : PHYS_HI;
  var lags = [],
    lagAtR = [],
    j = 0,
    nf = fTimes.length;
  for (var i = 0; i < rTimes.length; i++) {
    var r = rTimes[i];
    while (j < nf && fTimes[j] < r) j++;
    /* The pairing window is the PHYSIOLOGICAL one, not the raw search span.
       Before: any foot with `lag >= 0` within LAG_SEARCH_MS (2000 ms) was accepted. 2000 ms is WIDER
       THAN ONE RR INTERVAL (~1200 ms at 50 bpm), so whenever a foot was missed — a detection dropout,
       a motion-rejected beat — the NEXT beat's foot fell inside the window and was accepted as this
       beat's PAT. The reported value then jumped by a whole cardiac cycle.
       That is why `driftRange` read ~900-1250 ms across the corpus while `residIQR` stayed at 8-45 ms:
       measured drift/RR clustered at 0.85-0.98 and the per-bin medians were BIMODAL exactly one RR
       apart. A night cannot have 8 ms of beat-to-beat scatter and 1058 ms of genuine clock wander —
       the "drift" was beat-slip, and the go/no-go gate was reading it as a capture-path failure.
       PHYS_LO/PHYS_HI were already declared for this purpose but only fed the `inPhysPct` diagnostic;
       enforcing them here makes slip STRUCTURALLY impossible, because PHYS_HI (650 ms) is less than
       one RR. A beat whose foot is genuinely missing now contributes nothing instead of a wrong value. */
    var k = j,
      bestLag = null;
    while (k < nf && fTimes[k] - r <= LAG_SEARCH_MS) {
      var lag = fTimes[k] - r;
      if (lag >= PLO && lag <= PHI) {
        bestLag = lag;
        break;
      }
      if (lag > PHI) break; // past the physiological window — the foot for this beat is missing
      k++;
    }
    if (bestLag != null) {
      lags.push(bestLag);
      lagAtR.push({ t: r, lag: bestLag });
    }
  }
  if (lags.length < 20) return { ok: false, reason: 'Too few R→foot pairs (' + lags.length + ') — no overlap or detection failed.' };
  /* HOW MUCH OF THE NIGHT DOES THE PHYSIOLOGICAL WINDOW THROW AWAY? (PAT-WINDOW-CENSORING-2026-08-11)
     `[PHYS_LO, PHYS_HI]` is applied above as if it were a plausibility filter. It is a CENSORING CUT:
     where the inter-device offset puts the true R→foot lag outside it, the window silently keeps
     whatever fraction happens to fall inside and every statistic downstream is computed on that
     remnant. Measured over the box corpus it discarded most of the data on 16 of 19 site-nights — one
     night ran a median lag of 831 ms with 95.9 % above `PHYS_HI` and still produced a confident PAT
     number, and the surviving beats are edge-biased because only the ones under the ceiling pair.
     So measure it: pair again with NO window, bounded only by 0.9 × the LOCAL RR — the constraint that
     actually prevents beat slip (a bound above one RR admits the next beat's foot, the defect
     `pat-align` fixed) — and report the share that lands outside. Diagnostic here; the gate weighs it. */
  var censOut = 0,
    censIn = 0,
    cj = 0;
  for (var ci = 0; ci + 1 < rTimes.length; ci++) {
    var cr = rTimes[ci],
      crr = rTimes[ci + 1] - cr;
    if (!(crr > 300 && crr < 2000)) continue;
    var ccap = 0.9 * crr;
    while (cj < nf && fTimes[cj] < cr) cj++;
    for (var ck = cj; ck < nf; ck++) {
      var cl = fTimes[ck] - cr;
      if (cl > ccap) break;
      if (cl > 0) {
        if (cl < PLO || cl > PHI) censOut++;
        else censIn++;
        break;
      }
    }
  }
  var censTot = censOut + censIn,
    censoredPct = censTot >= 200 ? (100 * censOut) / censTot : NaN;
  var censoredPctReason = censTot >= 200 ? null : 'censored share not measurable: ' + censTot + ' beats with a next arrival (< 200)';
  var modal = median(lags),
    LOCAL_WIN_MS = 30000,
    pat = [],
    patAtR = [],
    resid = [],
    lo = 0,
    hi = 0;
  for (var m = 0; m < lagAtR.length; m++) {
    var tt0 = lagAtR[m].t;
    while (lo < lagAtR.length && lagAtR[lo].t < tt0 - LOCAL_WIN_MS) lo++;
    while (hi < lagAtR.length && lagAtR[hi].t <= tt0 + LOCAL_WIN_MS) hi++;
    var win = [];
    for (var wI = lo; wI < hi; wI++) win.push(lagAtR[wI].lag);
    var localMed = median(win),
      d0 = lagAtR[m].lag - localMed;
    if (Math.abs(d0) <= LAG_TOL_MS) {
      pat.push(lagAtR[m].lag);
      patAtR.push(lagAtR[m]);
      resid.push(d0);
    }
  }
  /* DENOMINATOR = beats the PPG could physically have covered, NOT every beat in the ECG file.
     `pat.length / rTimes.length` counted an R-peak the optical recording never spans as a coupling
     failure, so `matchRate` measured RECORDING OVERLAP as much as coupling — and the two devices
     routinely disagree on length (batteries, BLE reconnects). It flipped the verdict: a perfectly
     coupled 2 h ECG paired with the 1 h PPG overlapping it scored 0.50 against `COUPLING_MIN 0.55`,
     failed the `goodMatch` leg and dropped from `go`/FEASIBLE to `maybe`/PROMISING — a downgrade
     caused by a battery, with every other gate leg identical. `overlap()`
     already reports the shared span as its own gate leg, so that fact was counted twice while
     coupling was not measured at all. Mirrors the fix in `pat-align.js coupleRtoFoot`; see the long
     note there. `matchRateRaw` keeps the pre-2026-08-04 value. */
  var cov = PATAlign.coverableBeats(rTimes, fTimes, PLO, PHI, holes),
    nCoverable = cov.n;
  /* PAT-1 (Shrike 336 A1) — A PAIRED ARRIVAL WAS DISCARDED WITH NO COUNT. The local-median filter
     above admits a pair inside `[PHYS_LO, PHYS_HI]` and then drops it when it sits more than
     `LAG_TOL_MS` from the 30 s local median. Nothing counted that drop, and `matchRate` divides the
     survivors by `nCoverable`, so the published coupling share charged an EXISTING arrival as an
     absent one. ∅ asks the output to report the absence, and this is reduced coverage, so it
     annotates: the count travels beside the rate with the tolerance that produced it.
     `matchRate` itself does NOT move. `COUPLING_MIN` and the verdict's `goodMatch` leg are
     calibrated against this definition, so changing the numerator here would move a published
     verdict silently. `matchRateAdmitted` is the honest sibling: the share of coverable beats where
     an arrival EXISTED inside the physiological window, before the local-median filter. A reader
     who wants coupling reads `matchRate`; a reader who wants arrival presence reads the sibling. */
  var nLocalOutliers = lagAtR.length - pat.length;
  var matchRate = pat.length / Math.max(nCoverable, 1);
  var matchRateRaw = pat.length / Math.max(rTimes.length, 1);
  var matchRateAdmitted = lagAtR.length / Math.max(nCoverable, 1);
  var residIQR = resid.length ? quantile(resid, 0.75) - quantile(resid, 0.25) : NaN;
  /* §∅ — THE REASON IS WRITTEN WHERE THE ABSENCE IS MADE. Every one of these three quantities used to
     leave here as a bare NaN, which `JSON.stringify` turns into `null` in the download and the page
     turns into an em-dash: the reader gets "absent" and never "why". The reason is a SIBLING, computed
     on the same line as the NaN, so the page and the download cannot disagree about it — there is one
     source. Shape is outcome-independent (tests/dex-tests.js §"absence is null, not absent"): the key
     is always present and is `null` when the number IS published, so `'residIQRReason' in cp` can
     never come to mean "this failed". */
  var residIQRReason = resid.length ? null : 'beat-to-beat spread not measurable: ' + resid.length + ' residuals (< 1)';
  var t0 = patAtR.length ? patAtR[0].t : 0,
    bins = {};
  for (var p = 0; p < patAtR.length; p++) {
    var b = Math.floor((patAtR[p].t - t0) / (BIN_MIN * 60000));
    (bins[b] || (bins[b] = [])).push(patAtR[p].lag);
  }
  var binKeys = Object.keys(bins)
    .map(Number)
    .sort(function (a, b) {
      return a - b;
    });
  /* Denominator per bin = the ECG beats falling in that same bin, so a bin's weight comes from the
     fraction of beats that paired, not from how many happened to. */
  /* A beat whose whole window lies in a recorded hole could not pair, so it is no miss of its bin. The same rule
     as the denominator of `matchRate`. `driftStats` asks for a number of beats, so a bin that the hole leaves
     almost empty does not qualify. */
  var rInBin = {},
    inHole = PATAlign.windowInHole(holes, PLO, PHI);
  for (var rb = 0; rb < rTimes.length; rb++) {
    if (inHole(rTimes[rb])) continue;
    var rk = Math.floor((rTimes[rb] - t0) / (BIN_MIN * 60000));
    rInBin[rk] = (rInBin[rk] || 0) + 1;
  }
  var binMed = binKeys.map(function (b) {
    var v = bins[b],
      nR = rInBin[b] || 0;
    return {
      min: b * BIN_MIN,
      bin: b,
      med: median(v),
      n: v.length,
      nBeats: nR,
      iqr: quantile(v, 0.75) - quantile(v, 0.25),
      matchRate: nR ? v.length / nR : 0
    };
  });
  var atSeam = refuseSeams(
    binMed,
    seamsMs,
    function (d) {
      return t0 + d.min * 60000;
    },
    BIN_MIN * 60000
  );
  binMed = atSeam.kept;
  var medVals = binMed.map(function (x) {
    return x.med;
  });
  /* `driftRange` is RETAINED as a diagnostic and NO LONGER GATED ON (PAT-DRIFT-STATISTIC-2026-08-10).
     Pairing is confined to a window PHYS_HI − PHYS_LO = 450 ms wide, so every bin median lies in a
     450 ms interval by construction and the range is bounded by 450 — and SATURATES there: the nine
     box recordings longer than ~6 h read 442 431 430 427 427 425 423 423 420, i.e. 93–98 % of the
     ceiling. That is the window width reported nine times, not nine measurements of drift, and a
     statistic that pins to a constant for anything long enough can neither rank nights nor fail safe.
     It saturates because it is the envelope of a DRIFTLESS walk: the bin-to-bin slope is ≈0 (Theil–Sen
     −6.9…+24.8 ppm, median ≈ −1) and the median |step| is 6–35 ms, so the range grows as σ·√N. On
     2026-08-02 finger, 22 bins at median |step| 12 ms predict √(8N/π)·σ ≈ 133 ms; measured 125.
     That walk is why every earlier diagnosis came back null — no trend to find, only √2 from halving
     the span, nothing from re-selecting beats, and no covariate (ρ against heart rate runs −0.63…+0.32
     with the sign flipping, and removing the lag~RR fit leaves the range unchanged: 72 → 78). */
  var driftRange = medVals.length ? Math.max.apply(null, medVals) - Math.min.apply(null, medVals) : NaN;
  var driftRangeReason = medVals.length ? null : 'drift range not measurable: ' + medVals.length + ' bin medians (< 1)' + seamTail(atSeam.nRefused);
  /* THE GATED QUANTITY comes from PATGate.driftStats — single-sourced there because this file is in
     no test lane. Absent pat-gate.js the drift fields go undefined and PATGate.verdict falls back to
     `driftRange`, i.e. exactly the pre-2026-08-10 behaviour. */
  var ds = typeof PATGate !== 'undefined' && PATGate.driftStats ? PATGate.driftStats(binMed) : { stepP95: NaN, nSteps: 0, binsQualified: 0, binsTotal: binMed.length, driftRangeQual: NaN };
  var slope = NaN,
    linR2 = NaN;
  var slopeReason = binMed.length >= 3 ? null : 'drift slope not measurable: ' + binMed.length + ' bin medians (< 3)' + seamTail(atSeam.nRefused),
    linR2Reason = binMed.length >= 3 ? null : 'drift shape not measurable: ' + binMed.length + ' bin medians (< 3)' + seamTail(atSeam.nRefused);
  if (binMed.length >= 3) {
    var n = binMed.length,
      sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0;
    binMed.forEach(function (d) {
      sx += d.min;
      sy += d.med;
      sxx += d.min * d.min;
      sxy += d.min * d.med;
    });
    var den = n * sxx - sx * sx || 1e-9,
      b1 = (n * sxy - sx * sy) / den,
      b0 = (sy - b1 * sx) / n;
    slope = b1 * 60;
    var ssTot = 0,
      ssRes = 0,
      my = sy / n;
    binMed.forEach(function (d) {
      var fit = b0 + b1 * d.min;
      ssRes += (d.med - fit) * (d.med - fit);
      ssTot += (d.med - my) * (d.med - my);
    });
    linR2 = ssTot > 0 ? 1 - ssRes / ssTot : NaN;
    if (!(ssTot > 0)) linR2Reason = 'drift shape not measurable: the ' + n + ' bin medians are equal, so there is no spread to explain';
  }
  /* P-2 · The span the bin medians cover: first paired beat to last. `driftRange` is their spread, so
     this is the interval it accumulated over, and the nominal overlap is not (a night can pair beats
     over 20 min inside a 5 h overlap). NaN with fewer than two pairs, never 0 (§∅). */
  var pairedSpanMin = patAtR.length >= 2 ? (patAtR[patAtR.length - 1].t - patAtR[0].t) / 60000 : NaN;
  return {
    ok: true,
    modal: modal,
    pairedSpanMin: pairedSpanMin,
    patAtR: patAtR,
    pat: pat,
    med: median(pat),
    p25: quantile(pat, 0.25),
    p75: quantile(pat, 0.75),
    matchRate: matchRate,
    matchRateRaw: matchRateRaw, // pre-2026-08-04 value (denominator = every ECG beat)
    /* PAT-1 (336 A1) — the arrivals the local-median filter discarded, and the share that counts
       them. `matchRateAdmitted` ≥ `matchRate` by construction; the difference is exactly
       `nLocalOutliers / nCoverable`. */
    matchRateAdmitted: matchRateAdmitted,
    nLocalOutliers: nLocalOutliers,
    localTolMs: LAG_TOL_MS,
    nAdmitted: lagAtR.length,
    nCoverable: nCoverable,
    nInHole: cov.nInHole,
    nCoupled: pat.length,
    residIQR: residIQR,
    residIQRReason: residIQRReason,
    binMed: binMed,
    binsRefusedAtSeam: atSeam.nRefused,
    censoredPctReason: censoredPctReason,
    censoredPct: censoredPct, // GATED: share of beats the PHYS window discards (NaN if too few beats)
    censoredN: censTot,
    driftRange: driftRange, // diagnostic only — duration-dependent, saturates at PHYS_HI − PHYS_LO
    driftRangeReason: driftRangeReason,
    driftRangeQual: ds.driftRangeQual, // the same range over qualified bins — also diagnostic
    stepP95: ds.stepP95, // GATED: p95 |Δ bin median| between adjacent qualified bins
    nSteps: ds.nSteps,
    binsQualified: ds.binsQualified,
    binsTotal: ds.binsTotal,
    slope: slope,
    slopeReason: slopeReason,
    linR2Reason: linR2Reason,
    linR2: linR2
    /* NO `inPhysPct` (row 2026-09-28-inphyspct-is-one-by-construction): it was the share of `pat` inside
       [PLO, PHI], but `pat` is built only from lags the coupling loop already admitted INSIDE that window,
       so it was 1 whenever `pat` was non-empty — a number that cannot fail. `censoredPct` above is the live
       statistic (the share the window discards). */
  };
}
// verdict() + its thresholds now live in pat-gate.js (single-sourced; ENGINE-VERIFICATION-FINDINGS §1.5).
// The renderer reads the SAME constants, and the suite executes the math — neither was true before.

// ── ACC-sync: trace the inter-device clock drift from shared body motion ─────
// Both the H10 (chest) and Verity (arm) accelerometers register the SAME sleep movements at the
// SAME true instant (mechanical, not pulse-delayed), so a windowed cross-correlation around each
// shared movement gives the relative clock offset there. Those anchors trace the (non-linear)
// drift curve — no user taps needed.
//
// The algorithm now lives in `pat-align.js` (PATAlign) rather than inline here: it is pure maths
// that was previously reachable only by loading this worker, so no gate could execute it
// (TEST-COVERAGE-FOLLOWUPS §3 flags exactly that). This keeps the identical contract —
// {ok, anchors, coverage, offsetAt, offRange} — as a thin adapter over the shared implementation.
/* ── THREE SITES, ONE GRID: the classic three-cornered hat on 5-min PAT medians ──────────────────────────
   A = chest ECG R · B = O2Ring finger foot · C = Verity ankle foot. One pair cannot say which site carries the
   scatter — Var(A−B) is symmetric — three can: Var(AB)=σ²A+σ²B, Var(AC)=σ²A+σ²C, Var(BC)=σ²B+σ²C, so
   σ²A = ½(V_AB + V_AC − V_BC) and cyclically. The CLASSIC hat (ρ = 0), as `tools/pat-three-corner.mjs`: a ρ
   estimated from these same three series is circular (TCH-CORRELATED-SOLVE-KNIFE-EDGE-FOLLOWUPS §5). The
   dispersion is the IQR/1.349 of the window medians, robust to the odd mis-paired window. A window enters only
   when ALL THREE pairs coupled ≥ HAT_MIN_BEATS beats inside it. A NEGATIVE variance is returned as null with
   its value beside it — never square-rooted: it means the independent-error model does not fit this night. */
var HAT_WIN_MS = 300000,
  HAT_MIN_BEATS = 50,
  HAT_MIN_WINDOWS = 12;
/* `wAB`/`wAC`/`wBC` (OPTIONAL): per-pair weight arrays aligned to each leg's `patAtR`, from `legWeights`.
   Omitted ⇒ every window median is the plain median and this is byte-identical to every caller before
   2026-09-26 — the classic column IS this function, not a reproduction of it. Supplied ⇒ each window
   median is the WEIGHTED median of the same pairs, and the solve below is unchanged. One hat solver;
   `tch-parity` reds any page that grows a private one. */
/* `seamsMs` (OPTIONAL, LAST): the recorded clock seams of the three streams. One seam refuses its window for all
   three pairs, because the solve needs the three medians of one window. */
function threeHat(cAB, cAC, cBC, wAB, wAC, wBC, seamsMs) {
  /* Name WHICH leg refused and why — "a leg did not couple" hid an axis defect behind a coupling word. */
  var legs = [
      ['chest → finger', cAB],
      ['chest → ankle', cAC],
      ['finger → ankle', cBC]
    ].filter(function (l) {
      return !(l[1] && l[1].ok);
    }),
    why = legs
      .map(function (l) {
        return l[0] + ': ' + ((l[1] && l[1].reason) || 'not coupled');
      })
      .join(' · ');
  if (legs.length) return { ok: false, reason: 'a leg did not couple — ' + why };
  function bucket(c, ws) {
    var o = {};
    for (var i = 0; i < c.patAtR.length; i++) {
      var b = Math.floor(c.patAtR[i].t / HAT_WIN_MS);
      (o[b] || (o[b] = [])).push(ws ? { lag: c.patAtR[i].lag, w: ws[i] } : c.patAtR[i].lag);
    }
    return o;
  }
  /* The per-window statistic, and the ONLY place the two columns differ. A weighted bucket carries
     `{lag, w}` objects; an unweighted one carries plain numbers, exactly as before. */
  function winMed(v) {
    if (!v.length || typeof v[0] === 'number') return median(v);
    return AnalysisStats.weightedMedian(
      v.map(function (o) {
        return o.lag;
      }),
      v.map(function (o) {
        return o.w;
      })
    );
  }
  var bAB = bucket(cAB, wAB),
    bAC = bucket(cAC, wAC),
    bBC = bucket(cBC, wBC),
    win = [];
  Object.keys(bAC)
    .map(Number)
    .sort(function (a, b) {
      return a - b;
    })
    .forEach(function (b) {
      if (bAB[b] && bBC[b] && bAB[b].length >= HAT_MIN_BEATS && bAC[b].length >= HAT_MIN_BEATS && bBC[b].length >= HAT_MIN_BEATS)
        win.push({ t: (b + 0.5) * HAT_WIN_MS, ab: winMed(bAB[b]), ac: winMed(bAC[b]), bc: winMed(bBC[b]) });
    });
  var atSeam = refuseSeams(
    win,
    seamsMs,
    function (w) {
      return w.t - HAT_WIN_MS / 2;
    },
    HAT_WIN_MS
  );
  win = atSeam.kept;
  if (win.length < HAT_MIN_WINDOWS)
    return { ok: false, reason: win.length + ' windows with all three legs coupled (< ' + HAT_MIN_WINDOWS + ')' + seamTail(atSeam.nRefused), windows: win, windowsRefusedAtSeam: atSeam.nRefused };
  function sd(k) {
    var v = win.map(function (w) {
      return w[k];
    });
    return (quantile(v, 0.75) - quantile(v, 0.25)) / 1.349;
  }
  var sAB = sd('ab'),
    sAC = sd('ac'),
    sBC = sd('bc'),
    vAB = sAB * sAB,
    vAC = sAC * sAC,
    vBC = sBC * sBC;
  var v2 = { chest: 0.5 * (vAB + vAC - vBC), finger: 0.5 * (vAB + vBC - vAC), ankle: 0.5 * (vAC + vBC - vAB) },
    sigma = {};
  Object.keys(v2).forEach(function (k) {
    sigma[k] = v2[k] >= 0 ? Math.sqrt(v2[k]) : null;
  });
  var lag = function (k) {
    return median(
      win.map(function (w) {
        return w[k];
      })
    );
  };
  /* ADDITIVE (PAT-HAT-DRIFT-DIFFERENCED-2026-09-27): every field above is unchanged. A negative corner now
     says WHICH kind of negative it is — `underpowered` (its CI reaches 0, as on 2026-09-26) or
     `independence-failed` (its CI is wholly below 0, with the correlation that would explain it) — and
     `diff` is the drift-removed estimate, labelled as NOT comparable to this one. */
  var col = function (k) {
      return win.map(function (w) {
        return w[k];
      });
    },
    ci = AnalysisStats.patHatBootstrapCI(col('ab'), col('ac'), col('bc'));
  return {
    ok: true,
    n: win.length,
    winMin: HAT_WIN_MS / 60000,
    lagMed: { ab: lag('ab'), ac: lag('ac'), bc: lag('bc') },
    pairSd: { ab: sAB, ac: sAC, bc: sBC },
    variance: v2,
    sigma: sigma,
    windows: win,
    windowsRefusedAtSeam: atSeam.nRefused,
    ci: ci,
    corners: AnalysisStats.patHatCornerStatus(v2, ci),
    /* ADDITIVE (VERDICT-CONTRIBUTIONS-2026-10-04 §2 row 1): every corner says WHICH leg moved it.
       `FromVars` and never `patHatContributions`, for the reason the kernel states beside itself — our
       pairwise dispersion is IQR/1.349 of the window medians, so handing it the windows would attribute
       an across-window spread this hat never solved. These are the same three variances `v2` is built
       from, so each block's deltas sum to the corner beside it. */
    contributions: AnalysisStats.patHatContributionsFromVars(vAB, vAC, vBC, {}),
    diff: AnalysisStats.patDifferencedHat(win, HAT_WIN_MS, { minPairs: HAT_MIN_WINDOWS })
  };
}
/* ── THE ARRIVAL-FLOOR AXIS (route-PAT fix, owner-ordered 2026-09-27) ────────────────────────────────────────
   WHAT WAS WRONG. The corrected path ("ACC-sync") put both accelerometers on their PHONE stamps and re-aligned
   the ankle PPG by the offset between the two motion envelopes. A phone stamp is the arrival of the packet,
   back-timed across it, so that offset was (Verity buffering − H10 buffering): the ~400 ms the page reported
   as "drift after ACC-sync" is a BUFFERING difference, inside the −867..+1321 ms range capture-host/writers.py
   PmdArrivalLogWriter measured per connection, and not a clock drift at all.
   WHY NOT "TIME THE ACC ON ITS DEVICE COUNTER" AND KEEP THE REST. The two PAT legs are on `tMsAt` / `relSec`,
   both host-disciplined by `hostAxis`, which anchors on the MEDIAN of (host − device) and so carries that
   stream's MEDIAN buffering. What PAT needs removed is that buffering; a floor-anchored ACC would read ≈ 0 and
   delete a real correction (Wren's arithmetic, confirmed by Kestrel before building).
   WHAT THIS DOES INSTEAD. Every stream's device counter is placed on the host by its OWN arrival FLOOR — the
   packet-arrival sidecar records each PMD packet's true arrival beside its first sample's device stamp, and
   buffering is one-sided, so a low quantile of (arrival − device) is clock offset + the link's MINIMUM
   latency, with the buffering gone. Per 10-min device-time window: the 1st percentile (writers.floor_ms's
   rule); a window is REFUSED under 100 packets or when the gap to the minimum exceeds 10 ms (a smeared edge
   is not a floor); a jump > 30 s in (arrival − device) is a counter step and splits a segment; anchors are
   interpolated inside a segment, flat at its edges. Then R and foot = device time + floor, the corrected
   coupling is re-gated, and the accelerometers — re-timed the same way — become an INDEPENDENT CHECK that
   should read ≈ 0 (the two links' minimum-latency difference). Nothing falls back to a phone stamp or to
   `hostAxis` here: a median anchor carries buffering, so it cannot deliver this property (§∅ — refuse, with
   the reason). The raw legs and the primary `vd` are untouched. */
var FLOOR_WIN_MS = 600000,
  FLOOR_MIN_PACKETS = 100,
  FLOOR_MAX_SPREAD_MS = 10,
  /* a COUNTER STEP, not buffering: per-packet buffering alone moves (arrival − device) by seconds (Heron measured a
     Verity p95 near 2.5 s), and a 2 s threshold chopped a buffered stream into fragments too short for any window —
     the plant caught it. Real resyncs step by tens of seconds to years (the 2026-09-24 time sync: 2.44e8 s). */
  FLOOR_STEP_MS = 30000,
  FLOOR_MIN_WINDOWS = 3,
  FLOOR_Q = 0.01,
  FLOOR_RATE_BIN_MS = 60000,
  FLOOR_RATE_MIN_MS = 180000,
  /* THE LARGEST MOVEMENT OF THE FLOOR THAT STAYS IN. A device that warms up by 40 ppm moves the floor by up to
     10.6 ms with no step. On made-up nights the largest lag error that this limit lets through is 11 ms. */
  FLOOR_MOVED_MS = 15,
  /* …AND NEVER LESS THAN THIS MANY TIMES THE NOISE OF THE MINUTE FLOORS. With few packets and much buffering, the
     lowest packet of a minute is itself late by a random amount: 12 ms at 60 packets a minute and a mean delay
     of 700 ms. Without this factor, 67 of 240 made-up windows with no step were refused there. */
  FLOOR_MOVED_NOISE = 5,
  FLOOR_MOVED_SIDE = 5, // minutes on each side of the minute under test
  FLOOR_MINUTE_PACKETS = 20,
  FLOOR_EDGE_MS = 5000; // a sample may sit up to one packet past the last packet's first stamp
function arrivalHostMs(stamp) {
  var r = typeof DexClock !== 'undefined' && DexClock.parseTimestamp ? DexClock.parseTimestamp(stamp) : null;
  return r && isFinite(r.tMs) ? r.tMs : null;
}
/* ∅ A field with no text is not a number. `+''` is 0, and 0 passes `isFinite`, so the text is tested first. */
function fieldNum(s) {
  return s == null || !String(s).trim() ? NaN : +s;
}
/* Per data row, the device counter in ms (NaN for an unparseable stamp). Comment lines are skipped the way the
   parsers skip them; the caller compares the row count to the DSP's sample count and refuses on a mismatch, so
   a row the DSP rejected can never shift every later index. */
function devMsColumn(text) {
  var L = String(text).split(/\r?\n/),
    head = (L[0] || '').split(';').map(function (x) {
      return x.trim();
    }),
    ci = head.indexOf('sensor timestamp [ns]');
  if (ci < 0) return null;
  var out = [];
  for (var i = 1; i < L.length; i++) {
    var line = L[i];
    if (!line || line.charAt(0) === '#') continue;
    var v = fieldNum(line.split(';')[ci]);
    out.push(isFinite(v) ? v / 1e6 : NaN);
  }
  return Float64Array.from(out);
}
/* A packet's (device ms, arrival ms) from its sidecar row — the DEFAULT, for a device that stamps its own
   samples. `last_sensor_ns` is column 4. The `d > 0` guard is also what keeps the O2Ring OUT of this path:
   E11 writes both ns columns BLANK for a device with no clock, and `+"" === 0` in JS, so a ring row is
   skipped here rather than entering the floor as a sample at the epoch (§∅). The ring has its own
   extractor below, keyed on the counter it DOES have. */
function stampedPacket(c) {
  // the packet's LAST sample: it was taken just before the packet left, so (arrival − last) is clock offset +
  // link latency. The FIRST sample also carries the packet-fill time (n−1)/fs, which smears every stream
  // whose packet size varies (Heron, 2026-09-27: Verity acc 118 → 11 ms spread when keyed on last).
  var a = arrivalHostMs(c[0]),
    d = +c[4] / 1e6;
  if (a == null || !isFinite(d) || !(d > 0)) return null;
  return [d, a];
}
/* THE RATE INSIDE ONE FLOOR WINDOW (ms of offset for each ms of device time).
   The offset is (arrival − device time), so a device clock with a rate error gives it a slope. The low
   percentile of a sloped window comes from one END of the window, but the anchor is at its MIDDLE. On
   made-up arrivals that put the floor about 0.25 ms wrong for each ppm (3.9 ms at 20 ppm, 25 ms at
   100 ppm), always to the low side. So floorMap removes this slope before it takes the percentile.
   The slope is Theil–Sen over the lowest offset of each minute: the floor carries the rate, the latency above
   it does not. Two minima can be seconds apart across a minute edge, and their slope is then only jitter, so
   a pair counts only when it is at least FLOOR_RATE_MIN_MS apart. No such pair ⇒ 0: the window is then
   too short for the slope to move its floor much.
   It reads its own window only. A slope from the neighbour windows carries a host-clock step into windows
   that do not hold the step. */
function floorRate(g) {
  var low = {},
    slopes = [];
  g.forEach(function (p) {
    var k = Math.floor(p[0] / FLOOR_RATE_BIN_MS);
    if (!low[k] || p[1] < low[k][1]) low[k] = p;
  });
  var m = Object.keys(low).map(function (k) {
    return low[k];
  });
  for (var i = 0; i < m.length; i++) for (var j = 0; j < m.length; j++) if (m[j][0] - m[i][0] >= FLOOR_RATE_MIN_MS) slopes.push((m[j][1] - m[i][1]) / (m[j][0] - m[i][0]));
  return slopes.length ? median(slopes) : 0;
}
/* WHERE THE FLOOR OF ONE SEGMENT MOVED: the device times of the minutes that a host-clock step (or a fault with the
   same effect) moved by more than FLOOR_MOVED_MS. A step under FLOOR_STEP_MS does not start a new segment, and
   the 10-minute window that holds it takes the lower side as its floor. The map then bends for about 14 minutes.
   The measure is on the floor of each minute, with the `rate` of the segment removed. That rate is the median
   of the rates of its windows: a slope over the whole segment takes a part of a large step as a rate.
   · a step that stays: the median of the 5 minutes after a minute less that of the 5 minutes before it;
   · one low minute: how far it is below BOTH of those medians. One minute holds 10 % of the packets of a window,
     so it can set the 1st percentile of all of it. One HIGH minute cannot, and does not count.
   `limitMs` is the limit that applied: FLOOR_MOVED_MS, or more on a noisy stream. A step below it stays in.
   ∅ `judged` is the number of minutes that have 5 minutes on each side. 0 ⇒ the movement is unknown, not absent. */
function floorMoves(pk, rate) {
  var low = {},
    count = {};
  pk.forEach(function (p) {
    var k = Math.floor((p[0] - pk[0][0]) / FLOOR_RATE_BIN_MS);
    count[k] = (count[k] || 0) + 1; // absence-ok: tally — a minute with no key had no packet yet
    if (!low[k] || p[1] < low[k][1]) low[k] = p;
  });
  var m = Object.keys(low)
      .map(Number)
      .sort(function (x, y) {
        return x - y;
      })
      .filter(function (k) {
        return count[k] >= FLOOR_MINUTE_PACKETS;
      })
      .map(function (k) {
        return low[k];
      }),
    v = m.map(function (p) {
      return p[1] - rate * (p[0] - pk[0][0]);
    }),
    at = [],
    judged = 0,
    n = FLOOR_MOVED_SIDE,
    noise = v.slice(1).map(function (x, i) {
      return Math.abs(x - v[i]);
    }),
    limit = Math.max(FLOOR_MOVED_MS, noise.length ? FLOOR_MOVED_NOISE * median(noise) : 0);
  for (var i = n; i + n <= v.length; i++) {
    var before = median(v.slice(i - n, i)),
      step = Math.abs(median(v.slice(i, i + n)) - before),
      dip = i + n < v.length ? Math.min(before, median(v.slice(i + 1, i + 1 + n))) - v[i] : 0;
    judged++;
    if (Math.max(step, dip) > limit) at.push(m[i][0]);
  }
  return { at: at, judged: judged, limitMs: judged ? limit : null };
}
function floorMap(sidecarText, meas, pick) {
  var L = String(sidecarText).split(/\r?\n/),
    pk = [],
    get = pick || stampedPacket;
  /* P-4 (Tern batch 12) · ROW ACCOUNTING. Two silent drops met here: a row for ANOTHER measurement, and
     a row this extractor declines (a blank counter, a pre-E11 six-column frame, an unparsable arrival).
     Counting them apart is the difference between "this sidecar holds no `ppg` rows" and "it holds 40,000
     and every one lacks a position" — the same refusal, two different repairs. The counts annotate; they
     never relax a refusal, and an absent count is `null`, never a 0 (§∅). */
  var rows = { data: 0, otherMeas: 0, declined: 0, kept: 0 };
  for (var i = 1; i < L.length; i++) {
    if (!L[i]) continue;
    rows.data++;
    var c = L[i].split(';');
    if (c[2] !== meas) {
      rows.otherMeas++;
      continue;
    }
    var da = get(c);
    if (!da) {
      rows.declined++;
      continue;
    }
    rows.kept++;
    pk.push([da[0], da[1] - da[0]]);
  }
  if (pk.length < FLOOR_MIN_PACKETS)
    return {
      ok: false,
      rows: rows,
      reason:
        pk.length +
        ' `' +
        meas +
        '` packets in the arrival sidecar (< ' +
        FLOOR_MIN_PACKETS +
        '; of ' +
        rows.data +
        ' data row(s): ' +
        rows.otherMeas +
        ' for another measurement, ' +
        rows.declined +
        ' `' +
        meas +
        '` row(s) carried no usable device position or arrival)'
    };
  var segs = [[pk[0]]];
  for (var k = 1; k < pk.length; k++) {
    var prev = pk[k - 1];
    if (pk[k][0] < prev[0] || Math.abs(pk[k][1] - prev[1]) > FLOOR_STEP_MS) segs.push([]);
    segs[segs.length - 1].push(pk[k]);
  }
  var S = segs.map(function (sg) {
    return { lo: sg[0][0], hi: sg[sg.length - 1][0], pk: sg, anchors: [] };
  });
  var sorted = S.slice().sort(function (x, y) {
    return x.lo - y.lo;
  });
  for (var j = 1; j < sorted.length; j++)
    if (sorted[j].lo < sorted[j - 1].hi) return { ok: false, rows: rows, reason: 'device-counter segments overlap (the counter went backwards) — one device time would map to two host times' };
  var windows = 0,
    refused = 0,
    thin = 0,
    moved = 0,
    movesJudged = 0,
    moveLimitMs = null,
    spreads = [];
  S.forEach(function (sg) {
    var by = {},
      mv;
    sg.pk.forEach(function (p) {
      var w = Math.floor((p[0] - sg.lo) / FLOOR_WIN_MS);
      (by[w] || (by[w] = [])).push(p);
    });
    var rates = Object.keys(by)
      .filter(function (w) {
        return by[w].length >= FLOOR_MIN_PACKETS;
      })
      .map(function (w) {
        return floorRate(by[w]);
      });
    mv = floorMoves(sg.pk, rates.length ? median(rates) : 0);
    movesJudged += mv.judged;
    if (mv.limitMs != null) moveLimitMs = Math.max(mv.limitMs, moveLimitMs == null ? 0 : moveLimitMs);
    sg.moved = [];
    /* A window with NO packet has no key in `by`. It is a window of this segment all the same: `few-packets`. */
    var empty = Math.floor((sg.hi - sg.lo) / FLOOR_WIN_MS) + 1 - Object.keys(by).length;
    windows += empty;
    refused += empty;
    thin += empty;
    Object.keys(by)
      .map(Number)
      .sort(function (x, y) {
        return x - y;
      })
      .forEach(function (w) {
        var g = by[w];
        windows++;
        if (g.length < FLOOR_MIN_PACKETS) {
          refused++;
          thin++;
          return;
        }
        var mid = median(
            g.map(function (p) {
              return p[0];
            })
          ),
          rate = floorRate(g);
        var v = g
          .map(function (p) {
            return p[1] - rate * (p[0] - mid);
          })
          .sort(function (x, y) {
            return x - y;
          });
        var q = v[Math.min(v.length - 1, Math.floor(FLOOR_Q * v.length))],
          spread = q - v[0];
        spreads.push(spread);
        /* A DISCONTINUITY REFUSES: `floor-moved`. No anchor alone is not enough, because the map would then draw a
           line from the window before the step to the window after it. `map` gives null between the two.
           This test is before the smear test: a large step also smears its window, and a smeared window leaves
           the line in place. */
        if (
          mv.at.some(function (d) {
            return Math.floor((d - sg.lo) / FLOOR_WIN_MS) === w;
          })
        ) {
          refused++;
          moved++;
          sg.moved.push(mid);
          return;
        }
        if (spread > FLOOR_MAX_SPREAD_MS) {
          refused++;
          return;
        }
        sg.anchors.push({
          d: mid,
          off: q,
          rate: rate
        });
      });
  });
  var valid = windows - refused;
  if (valid < FLOOR_MIN_WINDOWS)
    return {
      ok: false,
      rows: rows,
      reason:
        valid +
        ' usable 10-min floor window(s) for `' +
        meas +
        '` (< ' +
        FLOOR_MIN_WINDOWS +
        '; ' +
        (refused - moved - thin) +
        ' refused as smeared, ' +
        moved +
        ' refused: floor-moved, ' +
        thin +
        ' refused: few-packets, median spread ' +
        (spreads.length ? median(spreads).toFixed(1) : '—') +
        ' ms)'
    };
  /* WHICH SEGMENT OWNS A DEVICE TIME. The 5 s margin is for a time that no packet range holds. It used to be
     part of the range test, so at a host-clock step the old segment also took the first 5 s of the new one,
     and those beats got an offset that was wrong by the whole step.
     A time between two ranges goes to the segment that starts NEXT: a packet is keyed on its LAST sample, so
     the samples just before a segment's first key arrived in that segment's first packet. */
  function ownerOf(dev) {
    var o;
    for (o = 0; o < sorted.length; o++) if (dev >= sorted[o].lo && dev <= sorted[o].hi) return sorted[o];
    for (o = 0; o < sorted.length; o++) if (dev < sorted[o].lo && dev >= sorted[o].lo - FLOOR_EDGE_MS) return sorted[o];
    for (o = 0; o < sorted.length; o++) if (dev > sorted[o].hi && dev <= sorted[o].hi + FLOOR_EDGE_MS) return sorted[o];
    return null;
  }
  /* Outside the anchors the floor goes on at the rate of the nearest window, for the half window that the
     rate was measured over, and is flat after that. A flat hold from the anchor was wrong by the rate error
     times 5 minutes at each end of a segment: 6 ms at 20 ppm. */
  function beyond(a, dev) {
    var far = FLOOR_WIN_MS / 2;
    return a.off + a.rate * Math.max(-far, Math.min(far, dev - a.d));
  }
  function map(dev) {
    var sg = ownerOf(dev);
    /* ∅ the owner has no usable window ⇒ the time is unmapped. A neighbour's offset is not a substitute. */
    if (!sg || !sg.anchors.length) return null;
    var A = sg.anchors,
      next = 0;
    while (next < A.length && A[next].d < dev) next++;
    var from = next > 0 ? A[next - 1].d : -Infinity,
      to = next < A.length ? A[next].d : Infinity;
    /* ∅ a window between these two anchors moved ⇒ no floor is known here */
    if (
      dev !== to &&
      sg.moved.some(function (d) {
        return d > from && d < to;
      })
    )
      return null;
    if (dev <= A[0].d) return beyond(A[0], dev);
    for (var m2 = 1; m2 < A.length; m2++)
      if (dev <= A[m2].d) {
        var f = (dev - A[m2 - 1].d) / (A[m2].d - A[m2 - 1].d || 1);
        return A[m2 - 1].off + f * (A[m2].off - A[m2 - 1].off);
      }
    return beyond(A[A.length - 1], dev);
  }
  return {
    ok: true,
    meas: meas,
    rows: rows,
    packets: pk.length,
    windows: windows,
    refused: refused,
    thin: thin,
    moved: moved,
    movesJudged: movesJudged,
    moveLimitMs: moveLimitMs,
    segments: S.length,
    spreadMedianMs: median(spreads),
    map: map
  };
}
/* ── THE RING'S FLOOR: the device's OWN counter, never the host-synthesized grid ─────────────────────────
   The O2Ring has no clock, so E11 (#3267) writes `PPG_FRAME` rows carrying the host arrival, the frame's
   delivered sample count, and `first_sample_idx` — the ring's own cumulative stream position
   (`oxyii.ppg_stream_offset`). That counter, divided by the ADC rate, IS the device-side axis an arrival
   floor needs.

   ⚠️ TWO COUNTERS EXIST AND ONLY THIS ONE MAY ANCHOR. `_PPG.txt`'s `sensor timestamp [ns]` column is the
   HOST-SYNTHESIZED grid (`capture.py` `O2PpgGrid`): exactly 8.000 ms per step by construction, anchored on
   the session `t0`, with honest gaps inserted from ELAPSED HOST TIME. A floor taken against it would
   measure partly its own construction, and the Clock Contract §7 says a stream whose inter-sample deltas
   are ≥99 % one value was DRAWN and is never a clock. So the grid times the SAMPLES for display and the
   sidecar's counter anchors the FLOOR; they are never mixed.

   The rate is the ADC's, cited rather than assumed: `capture.py O2PPG_FS_DEFAULT = 125.000`, one sample
   every 8.000 ms. If a unit's ADC is ever measured differently the host overrides it in config, and this
   constant would then be wrong in the same direction for every ring — which is why the refusals below are
   on ACCOUNTING (counts and steps) and never on a rate agreeing with this number. */
var RING_FS = 125.0,
  RING_MS_PER_SAMPLE = 1000 / RING_FS;
function ringPacket(c) {
  // The frame's LAST delivered sample, for the same reason `stampedPacket` uses it: keying on the first
  // would fold the frame-fill time ((n−1)/fs, up to ~1 s on this device) into the floor.
  var a = arrivalHostMs(c[0]),
    n = +c[5],
    i0 = c.length > 6 ? +c[6] : NaN;
  // A SIX-column row is a pre-E11 file (or a resumed one that keeps the narrow shape for life): it carries
  // no position, so there is nothing to anchor and the row is skipped — not defaulted to 0.
  if (a == null || !isFinite(n) || !(n > 0) || !isFinite(i0) || !(i0 >= 0) || c[6] === '') return null;
  return [(i0 + n - 1) * RING_MS_PER_SAMPLE, a];
}
/* Device ms of every DELIVERED sample in `_PPG.txt`, walked from the sidecar's frames — so a foot's file
   position can be placed on the device axis without trusting the grid.

   WHY THE FILE'S OWN ROW INDEX WILL NOT DO: an honest gap writes NO rows (`capture.py:936` — the survivors
   are deliberately not compressed, the grid index jumps instead), so after the first gap a row index is no
   longer a device position. The sidecar's frames are delivered in order and each declares
   (`first_sample_idx`, `n_samples`), which converts the k-th delivered sample into an exact device offset.

   REFUSES, never patches, on any of: no positioned frames; a frame whose position goes backwards or
   overlaps its predecessor; and `Σ n_samples` not equal to the file's row count. That last one is the same
   accounting refusal the ECG and Verity legs already carry — if the totals differ, one dropped row shifts
   every later foot, and a silently shifted axis is worse than a refused one. */
function ringDevColumn(sidecarText, nRows) {
  var L = String(sidecarText).split(/\r?\n/),
    frames = [];
  for (var i = 1; i < L.length; i++) {
    if (!L[i]) continue;
    var c = L[i].split(';');
    if (c[2] !== 'PPG_FRAME') continue;
    var n = +c[5],
      i0 = c.length > 6 ? +c[6] : NaN;
    if (!isFinite(n) || !(n > 0) || !isFinite(i0) || !(i0 >= 0) || c[6] === '') continue;
    frames.push([i0, n]);
  }
  if (!frames.length) {
    /* ∅ NAME WHICH ABSENCE THIS IS. Two different captures reach here and their remedies differ:
       · a PRE-E11 sidecar has no `PPG_FRAME` rows at all — it carries only `OXYLIVE_DURATION_S` — and the
         remedy is a night recorded after the box restarted on #3267;
       · a SPLIT-MODE night (RING-POLL-SPLIT) has `PPG_FRAME_A` rows: the wave arrived on 0x03
         LIVE_SAMPLES_A, whose 6-byte reply header carries only a declared count, so the frames ARE logged
         and the POSITION is what is missing — by the opcode's nature, not by the capture's age.
       Telling a reader "a pre-E11 capture" about a split night sends them to the wrong fix. */
    return {
      ok: false,
      kind: 'no-position',
      reason: /;PPG_FRAME_A;/.test(String(sidecarText))
        ? 'the ring’s wave arrived on 0x03 (LIVE_SAMPLES_A) in split mode, which carries no cumulative stream position — the frames are logged, the device position is not, so the finger has no floor to anchor'
        : 'no positioned `PPG_FRAME` rows in the ring sidecar — a pre-E11 capture carries arrival rows with no stream position'
    };
  }
  /* ── THE FIELD IS DEVICE-DEAD ON THIS RING, AND THAT IS NOT A CORRUPT FILE ──────────────────────────
     Measured 2026-10-04 (Wren, two independent witnesses): `oxyii.ppg_stream_offset` — 0x04's `[20:24]`,
     which is what E11 writes into `first_sample_idx` — is ZERO on every frame this ring has ever sent.
     819 `*_OXYFRAME.txt` files from 07-25 to 10-04 carry no nonzero `ppg_offset` row, and the committed
     real frame `tests/test_oxyii.py::_REAL_PPG_FRAME` reads `[20:24] = 00000000` while its `[0:4]`
     duration says 10,719 s — a frame three hours into a session reporting position zero. The firmware
     never fills the vendor's field; the vendor's own SDK decodes and discards it too.

     ⚠️ WHY THIS NEEDS ITS OWN REFUSAL WHEN TWO GUARDS ALREADY FIRE. Measured on all-zero rows: the
     overlap check below returns "positions overlap or go backwards at frame 1 (0 after 126)", and
     `floorMap` returns "0 usable windows … refused as smeared, median spread 6000.0 ms". So no wrong
     floor was ever produced — but both messages describe a CORRUPT capture, and a reader who believes
     them goes looking for a bad file or a resync. The absence is structural and permanent on this
     device, and saying so is the difference between "wait for a better night" and "this ring cannot
     anchor a floor at all".

     ∅ THE TEST IS NON-ADVANCE, NEVER THE VALUE 0. `ppg_stream_offset`'s own docstring records that
     "0 is a real offset — it is what the first frame of a session reports", so a value-keyed detector
     would refuse a legitimate first frame, and the rule in CLAUDE.md §∅ says to detect by the stream's
     own behaviour rather than by value membership. A constant offset at ANY value is equally dead, and
     this catches those too. */
  var advances = false;
  for (var a0 = 1; a0 < frames.length; a0++)
    if (frames[a0][0] !== frames[0][0]) {
      advances = true;
      break;
    }
  if (!advances && frames.length > 1)
    return {
      ok: false,
      kind: 'offset-dead',
      reason:
        'ring-offset-never-advances: all ' +
        frames.length +
        ' `PPG_FRAME` rows report stream position ' +
        frames[0][0] +
        " — the O2Ring firmware does not fill the vendor's offset field (measured 2026-10-04 over 819 OXYFRAME files and the committed real frame), so the ring exposes NO device position and the finger has no floor to anchor. This is structural, not a bad capture."
    };
  var total = 0;
  for (var k = 0; k < frames.length; k++) {
    if (k && frames[k][0] < frames[k - 1][0] + frames[k - 1][1])
      return {
        ok: false,
        kind: 'overlap',
        reason:
          'ring frame positions overlap or go backwards at frame ' + k + ' (' + frames[k][0] + ' after ' + (frames[k - 1][0] + frames[k - 1][1]) + ') — one device position would map to two samples'
      };
    total += frames[k][1];
  }
  if (total !== nRows)
    return {
      ok: false,
      kind: 'accounting',
      reason: total + ' samples declared across ' + frames.length + ' ring frames vs ' + nRows + ' rows in `_PPG.txt` — the row accounting differs, so positions cannot be mapped'
    };
  var out = new Float64Array(nRows),
    w = 0;
  for (var f = 0; f < frames.length; f++) for (var j = 0; j < frames[f][1]; j++) out[w++] = (frames[f][0] + j) * RING_MS_PER_SAMPLE;
  return { ok: true, dev: out, frames: frames.length, samples: total };
}
/* ── WHICH REFUSAL A READER SEES WHEN BOTH HALVES REFUSE ─────────────────────────────────────────────
   Measured 2026-10-12 over every real ring session this firmware has produced — 9 sessions on 8 nights,
   2026-10-04 → 10-11, 215,532 `PPG_FRAME` rows — `floorMap` refuses FIRST, with "device-counter segments
   overlap (the counter went backwards)". So `ring-offset-never-advances`, written for exactly this
   firmware and pinned by the suite, was UNREACHABLE on real data: all nine nights reported a corrupt
   capture, which is the reading the refusal exists to prevent. The overlap is a CONSEQUENCE of the dead
   field — every frame sits at one position, so the segments trivially collide — so the message named the
   symptom and buried the cause.

   The two refusals are not peers. A DEVICE-level absence (the offset field is dead, or the opcode carries
   no position at all) holds for every night this firmware will ever record; `floorMap`'s overlap and
   spread complaints describe THIS capture. So a structural kind outranks `floorMap`, and the per-capture
   kinds stay behind it — there `floorMap`'s message is the more specific of the two. */
var RING_STRUCTURAL = { 'offset-dead': 1, 'no-position': 1 };
function ringLegRefusal(floor, dev) {
  if (dev && !dev.ok && RING_STRUCTURAL[dev.kind]) return { ok: false, reason: 'O2Ring PPG: ' + dev.reason };
  if (floor && !floor.ok) return { ok: false, reason: 'O2Ring PPG: ' + floor.reason };
  if (dev && !dev.ok) return { ok: false, reason: 'O2Ring PPG: ' + dev.reason };
  return null;
}

/* Host time on the floor axis of each (fractional) sample position: interpolated device time + floor offset.
   Positions whose device time falls outside every anchored segment are DROPPED and counted, never placed. */
/* One device, one counter: every stream it sends is stamped by the same clock, so the device is anchored on
   whichever of its streams gives the most usable floor windows, and both of its legs map through that one.
   Measured 2026-09-27: the ACC edge is the sharp one on both devices (H10 3.5–3.9 ms, Verity 10.7–11.2 ms
   keyed on the last sample); the Verity PPG edge stays ~17 ms and would refuse under the 10 ms bar. */
function deviceFloor(sidecarText, metas) {
  var best = null,
    tried = [];
  metas.forEach(function (ms) {
    var f = floorMap(sidecarText, ms);
    tried.push(ms + ': ' + (f.ok ? f.windows - f.refused + ' usable window(s)' : f.reason));
    if (f.ok && (!best || f.windows - f.refused > best.windows - best.refused)) best = f;
  });
  return best || { ok: false, reason: tried.join('; ') };
}
function floorTimes(devCol, positions, fmap) {
  var out = [],
    unmapped = 0;
  for (var i = 0; i < positions.length; i++) {
    var p = positions[i],
      i0 = Math.floor(p),
      i1 = Math.min(devCol.length - 1, i0 + 1),
      fr = p - i0;
    var dev = i0 >= 0 && i0 < devCol.length ? devCol[i0] * (1 - fr) + devCol[i1] * fr : NaN,
      off = isFinite(dev) ? fmap.map(dev) : null;
    if (off == null || !isFinite(dev)) {
      unmapped++;
      continue;
    }
    out.push(dev + off);
  }
  out.sort(function (x, y) {
    return x - y;
  });
  return { hostMs: Float64Array.from(out), unmapped: unmapped };
}
/* The holes of a foot file on the floor axis, for the denominator of the corrected legs. A hole with an edge
   that has no floor anchor is left out, and its beats stay counted. */
function floorHoles(devCol, holes, fmap) {
  var out = [];
  holes.forEach(function (h) {
    var e = floorTimes(devCol, [h.idx - 1, h.idx], fmap).hostMs;
    if (e.length === 2) out.push({ fromMs: e[0], toMs: e[1], idx: h.idx });
  });
  return out;
}
/* THE PER-BEAT FLOOR SHIFT, for the "all sidecars" chart (owner 2026-10-18). `floorTimes` sorts and drops,
   so its output no longer lines up beat for beat with `times`. This keeps the alignment: `d[i]` is beat i's
   floor-axis time minus its raw time, or NaN where the floor map has no anchor (§∅ — never 0). */
function floorShift(devCol, positions, fmap, times) {
  var d = new Float64Array(positions.length).fill(NaN);
  for (var i = 0; i < positions.length; i++) {
    var p = positions[i],
      i0 = Math.floor(p),
      i1 = Math.min(devCol.length - 1, i0 + 1),
      fr = p - i0;
    var dev = i0 >= 0 && i0 < devCol.length ? devCol[i0] * (1 - fr) + devCol[i1] * fr : NaN,
      off = isFinite(dev) ? fmap.map(dev) : null;
    if (off != null && isFinite(dev)) d[i] = dev + off - times[i];
  }
  return d;
}
// the index of `x` in the sorted `times`, or −1 — a coupled pair's end IS one of the raw times, to rounding
function timeIndex(times, x) {
  var lo = 0,
    hi = times.length;
  while (lo < hi) {
    var mid = (lo + hi) >> 1;
    if (times[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  if (lo < times.length && Math.abs(times[lo] - x) <= 0.5) return lo;
  if (lo > 0 && Math.abs(times[lo - 1] - x) <= 0.5) return lo - 1;
  return -1;
}
/* A raw-paired leg moved onto the floor axis at each end that has a floor. The pairing stays on the raw
   times, so a shift cannot push a pair out of its band and change which beats count. An end passed as
   `null` keeps its raw time; the caller labels that end. A beat with no floor anchor at a shifted end
   drops out and is counted, never kept at a raw value. */
function shiftLeg(c, sT, sD, eT, eD) {
  if (!c || !c.ok) return { ok: false, reason: (c && c.reason) || 'not coupled' };
  var out = [],
    dropped = 0;
  for (var i = 0; i < c.patAtR.length; i++) {
    var q = c.patAtR[i],
      si = sT ? timeIndex(sT, q.t) : -1,
      ei = eT ? timeIndex(eT, q.t + q.lag) : -1,
      s = sT ? (si < 0 ? NaN : sD[si]) : 0,
      e = eT ? (ei < 0 ? NaN : eD[ei]) : 0;
    if (!isFinite(s) || !isFinite(e)) {
      dropped++;
      continue;
    }
    out.push({ t: q.t, lag: q.lag + e - s });
  }
  if (!out.length) return { ok: false, reason: 'no coupled beat had a floor anchor at its shifted end', dropped: dropped };
  var pat = out.map(function (x) {
    return x.lag;
  });
  return { ok: true, patAtR: out, pat: pat, med: median(pat), dropped: dropped };
}
/* ∅ THE BEATS THAT THE SHIFTED LEGS DROPPED. A leg that was not shifted, or that did not couple, has no
   drop count. It is NAMED in `uncounted` and adds nothing to the total. With no count at all the total
   is null, never 0. */
function droppedOf(legs) {
  var total = null,
    uncounted = [];
  Object.keys(legs).forEach(function (k) {
    var d = legs[k] ? legs[k].dropped : null;
    if (d == null) uncounted.push(k);
    else total = (total === null ? 0 : total) + d;
  });
  return { total: total, uncounted: uncounted };
}
/* The motion check: both accelerometers on their arrival floors, the motion envelopes aligned by the
   shared movement anchors. On a correct floor axis the offset measures only the two links' minimum-latency
   difference and should read ≈ 0; a large value means a floor is wrong, never a correction to apply. NOT fully
   independent when a device is anchored on its ACC stream (the usual case): it then tests that shared motion
   aligns across two separately-anchored devices, which a wrong floor on either still fails. */
var CHECK_TOL_MS = 25;
function accFloorCheck(h10AccText, verAccText, fA, fB, t0, t1) {
  function samples(text, fmap) {
    var L = String(text).split(/\r?\n/),
      head = (L[0] || '').split(';').map(function (x) {
        return x.trim();
      }),
      ci = head.indexOf('sensor timestamp [ns]'),
      out = [];
    if (ci < 0) return out;
    var ix = ci + 1;
    for (var i = 1; i < L.length; i++) {
      if (!L[i] || L[i].charAt(0) === '#') continue;
      var c = L[i].split(';'),
        dev = fieldNum(c[ci]) / 1e6,
        off = isFinite(dev) ? fmap.map(dev) : null;
      if (off == null) continue;
      // an empty axis reads NaN, and `envelope` leaves that sample out: 0 mg would read as a movement
      out.push({ tMs: dev + off, x: fieldNum(c[ix]), y: fieldNum(c[ix + 1]), z: fieldNum(c[ix + 2]) });
    }
    return out;
  }
  /* 20 ms bins, not pat-align's 50 ms default: the check is judged at ±15 ms, and a 50 ms grid moves in whole-bin
     steps (a planted 0 read 46 ms). Not finer: the Verity ACC samples at ~52 Hz (19 ms), and a bin narrower than a
     sample leaves the envelope with empty bins and no clean movement at all (10 ms: 0 anchors). The bin-COUNTED
     default is rescaled so its time extent is unchanged. */
  var O = { dtMs: 20, anchorLocalBins: 30 };
  /* RESOLUTION, stated because a bar finer than it measures nothing: the lag moves in 20 ms bins and the Verity
     ACC samples every ~19 ms, so a perfect axis reads within about one bin of 0 (the plant: 19.8 ms). The check
     is judged at CHECK_TOL_MS = one bin + half a Verity sample; the PAT correction itself is not limited by it
     (the floors recover a planted PAT to ~5 ms). */
  /* The baseline EMA's α is PER SAMPLE, so one α gives the H10 (~205 Hz) a 0.24 s time constant and the Verity
     (~52 Hz) a 0.96 s one: the same movement then peaks at different offsets and the check reads a bias of about
     one bin on a perfect axis (planted 0 read 23 ms). Each device gets α for a common 1 s time constant from its
     own median sample interval — the shared pat-align.js default is left alone. */
  function sampleStepMs(sm) {
    var d = [];
    for (var i = 1; i < sm.length && d.length < 5000; i++) d.push(sm[i].tMs - sm[i - 1].tMs);
    return median(
      d.filter(function (x) {
        return x > 0;
      })
    );
  }
  function withAlpha(stepMs) {
    return { dtMs: O.dtMs, anchorLocalBins: O.anchorLocalBins, emaAlpha: 1 - Math.exp(-stepMs / 1000) };
  }
  var sA = samples(h10AccText, fA),
    sB = samples(verAccText, fB);
  if (!sA.length || !sB.length) return { ok: false, reason: 'no accelerometer samples on the floor axis' };
  /* ∅ WITH NO MEASURED STEP THERE IS NO α. An absent α made `PATAlign.envelope` take its own default,
     which is the bias this helper removes, and the check then stated no sign of it. */
  var stepA = sampleStepMs(sA),
    stepB = sampleStepMs(sB);
  if (!isFinite(stepA) || !isFinite(stepB)) return { ok: false, reason: 'the sample step of the ' + (isFinite(stepA) ? 'ankle' : 'chest') + ' accelerometer was not measured' };
  var eA = PATAlign.envelope(sA, t0, t1, withAlpha(stepA)),
    eB = PATAlign.envelope(sB, t0, t1, withAlpha(stepB));
  if (!eA || !eB) return { ok: false, reason: 'no accelerometer samples on the floor axis' };
  var r = PATAlign.alignByAnchors(eA, eB, t0, O);
  if (!r.ok) return { ok: false, reason: r.reason + ' — chest & ankle motion too decorrelated', anchors: r.anchors.length };
  var offs = r.anchors.map(function (x) {
    return x.offsetMs;
  });
  return { ok: true, anchors: offs.length, deltaMedianMs: median(offs), offRangeMs: r.offsetRangeMs, tolMs: CHECK_TOL_MS };
}

/* ── THE FOREHEAD CORNER, AND ONE HAT OVER HOWEVER MANY CORNERS COUPLED ───────────────────────────
   The headband is OPTIONAL at every level. A night without it leaves every other field of the
   payload byte-identical, and this function does not run.
   THE CORNERS are chest, forehead, ankle, and — when the ring recorded too — finger. Each pair is
   built with the EARLIER site first, because `coupledPAT` pairs each entry of its first argument
   with the next entry of its second. The hat reads a DISPERSION and `Var(A − B) = Var(B − A)`, so
   the order costs the solver nothing. The three legs the classic path already computed are REUSED,
   never recomputed, so the published numbers above cannot drift from these.
   ONE WINDOW RULE. `PATAlign.hatWindows` is the only place this path states the 5-min window, the
   50-beat floor and the 12-window floor. The suite holds it against the worker's own `threeHat`.
   A DISCONTINUITY REFUSES (owner ruling 2026-09-17). The seams the box recorded refuse their own
   windows BEFORE the solve, and the count of refused windows travels, so the page reports what the
   night lost instead of publishing a variance across a clock step.
   ONE SOLVER. `AnalysisStats.nCornerHat` runs at 3 corners and at 4. Its `residual` is the only
   reading of fit this path offers, and a 3-corner solve has none by construction (`df: 0`). */
/* ONE PAIR'S LAG ACROSS THE NIGHT, on the hat's own grid (`PATAlign.HAT`: 5-min windows, ≥ 50 beats).
   The page draws the forehead legs beside the classic three from this. It is per PAIR, so a window where
   only one forehead leg coupled still draws that leg; a window under the beat floor is ABSENT from the
   list, never a 0, and the chart draws the gap (§∅). So is a window with a recorded seam. */
function legWindows(patAtR, seamsMs) {
  var win = PATAlign.HAT.winMs,
    minB = PATAlign.HAT.minBeats,
    bk = {},
    i;
  for (i = 0; i < patAtR.length; i++) {
    var b = Math.floor(patAtR[i].t / win);
    (bk[b] || (bk[b] = [])).push(patAtR[i].lag);
  }
  var out = Object.keys(bk)
    .map(Number)
    .sort(function (x, y) {
      return x - y;
    })
    .filter(function (b) {
      return bk[b].length >= minB;
    })
    .map(function (b) {
      return { t: (b + 0.5) * win, ms: median(bk[b]), n: bk[b].length };
    });
  return refuseSeams(
    out,
    seamsMs,
    function (w) {
      return w.t - win / 2;
    },
    win
  ).kept;
}
function foreheadCorner(o) {
  var dec = o.dec;
  if (!dec || dec.text == null)
    return { ok: false, n: 0, names: null, reason: (dec && dec.reason) || 'no-forehead-optics', info: dec ? dec.info : null, hat: null, lag: null, stream: null, seams: null, windows: 0 };
  var fo = ppgFootTimes(dec.text, o.runsText, { sign: PATAlign.FOREHEAD.sign, footHiHz: PATAlign.FOREHEAD.footHiHz, seamsText: foreheadSeamsText(o.seamsText) });
  var four = !!(o.fin && o.fin.times && o.fin.times.length && o.cpF && o.cpFA),
    names = four ? ['chest', 'forehead', 'finger', 'ankle'] : ['chest', 'forehead', 'ankle'],
    pairs = {},
    sm = { chest: o.ecg.seams, forehead: fo.seams, finger: four ? o.fin.seams : null, ankle: o.ppg.seams },
    pairSeams = function (key) {
      var u = {};
      key.split('|').forEach(function (s) {
        u[s] = sm[s];
      });
      return PATGate.seamUnion(u).ms;
    };
  pairs['chest|ankle'] = o.cp;
  pairs['chest|forehead'] = coupledPAT(o.ecg.times, fo.times, CHEST_FOREHEAD_BAND, { start: 'chest-R', end: 'forehead-foot' }, fo.holes, pairSeams('chest|forehead'));
  pairs['forehead|ankle'] = coupledPAT(fo.times, o.ppg.times, FOREHEAD_SITE_BAND, { start: 'forehead-foot', end: 'ankle-foot' }, o.ppg.holes, pairSeams('forehead|ankle'));
  if (four) {
    pairs['chest|finger'] = o.cpF;
    pairs['finger|ankle'] = o.cpFA;
    pairs['forehead|finger'] = coupledPAT(fo.times, o.fin.times, FOREHEAD_SITE_BAND, { start: 'forehead-foot', end: 'finger-foot' }, o.fin.holes, pairSeams('forehead|finger'));
  }
  /* THE OBSERVED LAG OF EVERY PAIR, whether or not the hat ran. This is what narrows the stated
     bands later, so it travels even from a refused night — a band is read off this, never fitted. */
  var lag = {},
    keys = Object.keys(pairs);
  for (var a = 0; a < keys.length; a++) {
    var c = pairs[keys[a]];
    if (c && c.ok && c.patAtR && c.patAtR.length) {
      var lv = c.patAtR.map(function (q) {
        return q.lag;
      });
      lag[keys[a]] = { n: lv.length, medianMs: median(lv), iqrMs: quantile(lv, 0.75) - quantile(lv, 0.25), reason: null, windows: legWindows(c.patAtR, pairSeams(keys[a])) };
    } else lag[keys[a]] = { n: 0, medianMs: null, iqrMs: null, reason: (c && c.reason) || 'not coupled', windows: [] };
  }
  var res = {
    ok: false,
    n: names.length,
    names: names,
    lag: lag,
    stream: { t0Ms: fo.t0Ms, fs: fo.fs, n: fo.n, durSec: fo.durSec, validity: fo.validity },
    info: dec.info,
    hat: null,
    seams: null,
    windows: 0,
    reason: null
  };
  var win = PATAlign.hatWindows(pairs, names);
  if (!win.ok) {
    res.reason = win.reason;
    return res;
  }
  /* EVERY CORNER'S SEAMS, not the forehead's alone: the solve needs all the pairs of one window, so a
     seam in any stream refuses it. A stream that could not be read refuses nothing and is named. */
  var all = PATGate.seamUnion(sm),
    kept = refuseSeams(
      win.windows,
      all.ms,
      function (w) {
        return w.t0;
      },
      PATAlign.HAT.winMs
    );
  res.seams = { streams: all.streams, text: all.text, refusedWindows: kept.nRefused };
  var hat = AnalysisStats.nCornerHat(AnalysisStats.nCornerPairVar(PATAlign.pairWindowValues(kept.kept, names), names), names, { windows: kept.kept.length });
  res.windows = kept.kept.length;
  res.hat = hat;
  res.ok = hat.ok;
  res.reason = hat.reason;
  return res;
}
self.onmessage = function (e) {
  var m = e.data || {};
  if (m.type === 'ping') {
    self.postMessage({ type: 'ready', ok: DSP_OK, err: DSP_ERR });
    return;
  }
  if (m.type !== 'job') return;
  var key = m.key;
  if (!DSP_OK) {
    self.postMessage({ type: 'result', key: key, error: 'DSP modules failed to load: ' + DSP_ERR });
    return;
  }
  var reads = [m.ecgFile.text(), m.ppgFile.text()];
  var hasAcc = !!(m.ecgAccFile && m.ppgAccFile);
  if (hasAcc) {
    reads.push(m.ecgAccFile.text(), m.ppgAccFile.text());
  }
  /* The O2Ring finger PPG is OPTIONAL and read last, so every index above is unchanged without it. */
  var hasFinger = !!m.fingerFile;
  if (hasFinger) reads.push(m.fingerFile.text());
  var iFinger = hasFinger ? reads.length - 1 : -1;
  /* The packet-arrival sidecars (one per device) — the corrected path's only anchor. Read last, OPTIONAL. */
  var hasArr = !!(m.ecgArrFile && m.ppgArrFile),
    iArrE = -1,
    iArrP = -1;
  // The RING's sidecar is independent of the Polar pair: chest → ankle can be corrected without it, and it
  // alone is what the finger leg needs. Kept a separate flag so a missing ring sidecar refuses the FINGER
  // floor with its own reason instead of refusing the pair that does have one.
  var hasRingArr = !!m.ringArrFile,
    iArrR = -1;
  if (hasArr) {
    reads.push(m.ecgArrFile.text(), m.ppgArrFile.text());
    iArrE = reads.length - 2;
    iArrP = reads.length - 1;
  }
  if (hasRingArr) {
    reads.push(m.ringArrFile.text());
    iArrR = reads.length - 1;
  }
  /* ── §∅ THE VALIDITY SIDECARS, ONE PER WAVEFORM — appended LAST and each independently, so every
     index above is unchanged and a night carrying only one of them still gets that one. The page
     pairs each `…RUNS.txt` to its waveform by the filename's own 14-digit stamp, never by nearest
     start: the box writes the sidecar as `{base}RUNS.txt`, so an exact-stamp match is the join the
     two files actually share, and a nearest-start match could hand a session another session's
     validity — a WRONG sidecar, which is worse than none. */
  var iRunsE = -1,
    iRunsP = -1,
    iRunsF = -1;
  if (m.ecgRunsFile) {
    reads.push(m.ecgRunsFile.text());
    iRunsE = reads.length - 1;
  }
  if (m.ppgRunsFile) {
    reads.push(m.ppgRunsFile.text());
    iRunsP = reads.length - 1;
  }
  if (m.fingerRunsFile) {
    reads.push(m.fingerRunsFile.text());
    iRunsF = reads.length - 1;
  }
  /* ── THE FOREHEAD STREAM AND ITS TWO SIDECARS — OPTIONAL and appended LAST, each on its own, so
     every index above is unchanged on a night the headband did not record. This read DECODES rather
     than slurps: the Muse writes frames, and `decodeMuseOptics` streams them through
     `MuseFrame.OpticsPpg`, which answers the per-sample layout `ppgFootTimes` already takes. */
  var hasFore = !!m.foreheadFile,
    iFore = -1,
    iRunsFh = -1,
    iSeamsFh = -1;
  if (hasFore) {
    reads.push(decodeMuseOptics(m.foreheadFile));
    iFore = reads.length - 1;
  }
  if (m.foreheadRunsFile) {
    reads.push(m.foreheadRunsFile.text());
    iRunsFh = reads.length - 1;
  }
  if (m.foreheadSeamsFile) {
    reads.push(m.foreheadSeamsFile.text());
    iSeamsFh = reads.length - 1;
  }
  /* the clock-seam sidecars of the chest, the ankle and the finger, each on its own and after all the others */
  var iSeams = { ecgSeamsFile: -1, ppgSeamsFile: -1, fingerSeamsFile: -1 };
  Object.keys(iSeams).forEach(function (k) {
    if (m[k]) iSeams[k] = reads.push(m[k].text()) - 1;
  });
  Promise.all(reads)
    .then(function (t) {
      try {
        /* `m.ecgAxis` (OPTIONAL) is the page's axis request, and an absent one takes this surface's
           own default. Until 2026-11-26 the leg held the axis privately, so no page could ask. */
        var seamOpt = function (k, o) {
          if (iSeams[k] < 0) return o;
          return Object.assign({ seamsText: t[iSeams[k]] }, o || {});
        };
        var ecg = ecgRpeakTimes(t[0], iRunsE >= 0 ? t[iRunsE] : null, seamOpt('ecgSeamsFile', m.ecgAxis ? { axis: m.ecgAxis } : null)),
          ppg = ppgFootTimes(t[1], iRunsP >= 0 ? t[iRunsP] : null, seamOpt('ppgSeamsFile', null)),
          seamAC = PATGate.seamUnion({ chest: ecg.seams, ankle: ppg.seams });
        var ov = overlap(ecg, ppg),
          cp = coupledPAT(ecg.times, ppg.times, null, null, ppg.holes, seamAC.ms),
          sc = sharedClock(ecg, ppg, ov),
          /* THE AXIS THE GATE JUDGES ON. Both parsers now forward theirs; `worstAxis` picks the leg that
             decides (drawn > non-independent > either), because a PAT number is only as good as the
             worse of the two clocks. Passing nothing here — which is what this call did until
             2026-08-17 — left the gate's clock refusals inert in the one path that ships them. */
          ax = PATGate.worstAxis(ecg.hostAxis, ppg.hostAxis),
          vd = PATGate.verdict(ov, cp, sc, ax);
        /* `ovL` — THE SPAN THIS LEG'S RATE IS DIVIDED BY, now passed in rather than closed over.
           `packCp` read the outer `ov` (chest→ankle) for every leg, so `cpF`'s rate was the FINGER
           leg's drift range over the ANKLE leg's span and `cpFA`'s was a range over a span belonging to
           neither of its two ends. Nothing read those two numbers, which is why it survived — but the
           refusal sentence added here QUOTES the span in minutes, and a sentence naming the wrong
           recording would be worse than the silence it replaces. Each call now names its own overlap. */
        function packCp(c, ovL) {
          if (!c.ok) return { ok: false, reason: c.reason };
          var dpr = driftPpmWithReason(c.driftRange, c.pairedSpanMin, ovL.min);
          return {
            ok: true,
            med: c.med,
            p25: c.p25,
            p75: c.p75,
            matchRate: c.matchRate,
            nCoupled: c.nCoupled,
            residIQR: c.residIQR,
            nInHole: c.nInHole,
            binsRefusedAtSeam: c.binsRefusedAtSeam,
            censoredPct: c.censoredPct,
            censoredPctReason: c.censoredPctReason,
            censoredN: c.censoredN,
            driftRange: c.driftRange,
            driftRangeQual: c.driftRangeQual,
            stepP95: c.stepP95,
            nSteps: c.nSteps,
            binsQualified: c.binsQualified,
            binsTotal: c.binsTotal,
            slope: c.slope,
            slopeReason: c.slopeReason,
            linR2: c.linR2,
            linR2Reason: c.linR2Reason,
            ppm: dpr.ppm,
            ppmReason: dpr.reason,
            /* P-2 · The rate's own denominator, and the overlap it used to be charged to. The card
               prints both, so a reader sees the coverage the number describes (§∅). */
            ppmSpanMin: dpr.coveredMin == null ? null : dpr.coveredMin,
            ppmSpanNominalMin: isFinite(ovL.min) ? ovL.min : null,
            residIQRReason: c.residIQRReason,
            driftRangeReason: c.driftRangeReason,
            binMed: c.binMed,
            /* ADDITIVE 2026-09-26: the surviving coupled pairs, `{t, lag}` per beat — `coupledPAT`
                   has always RETURNED these and `packCp` dropped them. A PAT lag's weight needs both
                   of its ends, and both are derivable from here: the R second is `t`, the foot second
                   is `t + lag`. Keeping the pairs is what lets the weighting live in the CONSUMER, so
                   `coupledPAT` and every number above it stay untouched and a classic column built
                   from this object is PAT Feasibility's own output rather than a reproduction of it. */
            /* The surviving coupled pairs, `{t, lag}` per beat — `coupledPAT` has always returned
                   these and `packCp` dropped them. ⚠️ ONLY WHEN `m.detail` IS SET (Wren, 2026-09-26): the
                   batch path packs every leg of every night, and a full `patAtR` is ~23k objects per leg —
                   ×3 legs × N nights across `postMessage` with no reader, which is the dead-cross-boundary
                   shape the unwired gate holds at zero. The page requests `detail` anyway.
                   ⚠️ And note what this list is NOT for: `pack()` DECIMATES it to ~4000 points, so it is
                   for drawing, never for weighting. Every fused number below is computed inside this
                   worker on the FULL accepted set, which is why the weighting lives here at all. */
            patAtR: m.detail ? c.patAtR : undefined
          };
        }
        var out = {
          type: 'result',
          key: key,
          label: m.label,
          ecg: {
            t0Ms: ecg.t0Ms,
            fs: ecg.fs,
            n: ecg.n,
            durSec: ecg.durSec,
            nRaw: ecg.nRaw,
            artifactSec: ecg.artifactSec,
            artifactGate: ecg.artifactGate,
            artifactGateReason: ecg.artifactGateReason,
            validity: ecg.validity
          },
          /* `polarity` travels with the stream it describes, beside `validity`, because it is the
             same kind of fact: the condition the night was read under. §∅ — only `unanimous` means
             the three LEDs agreed, and the count alone cannot say so. */
          ppg: { t0Ms: ppg.t0Ms, fs: ppg.fs, n: ppg.n, durSec: ppg.durSec, validity: ppg.validity, polarity: ppg.polarity },
          ov: ov,
          sc: sc,
          vd: vd,
          seams: { streams: seamAC.streams, text: seamAC.text },
          driftSource: 'raw', // §1.5 — `vd` reflects UNCORRECTED drift; see `vdCorr` for the arrival-floor-corrected gate

          cp: packCp(cp, ov)
        };
        // ── THIRD SITE: chest→finger, finger→ankle and the hat (only if the O2Ring _PPG.txt was provided) ──
        var cpF = null,
          cpFA = null;
        if (hasFinger) {
          try {
            var fin = ppgFootTimes(t[iFinger], iRunsF >= 0 ? t[iRunsF] : null, seamOpt('fingerSeamsFile', null)),
              seamAB = PATGate.seamUnion({ chest: ecg.seams, finger: fin.seams }),
              seamBC = PATGate.seamUnion({ finger: fin.seams, ankle: ppg.seams }),
              seamABC = PATGate.seamUnion({ chest: ecg.seams, finger: fin.seams, ankle: ppg.seams }),
              ovF = overlap(ecg, fin),
              scF = sharedClock(ecg, fin, ovF);
            cpF = coupledPAT(ecg.times, fin.times, null, null, fin.holes, seamAB.ms);
            cpFA = coupledPAT(fin.times, ppg.times, FINGER_ANKLE_BAND, { start: 'finger-foot', end: 'ankle-foot' }, ppg.holes, seamBC.ms);
            out.seams = { streams: seamABC.streams, text: seamABC.text };
            var ovFA = overlap(fin, ppg); // the finger→ankle leg's OWN span — neither end of it is the chest
            /* `fin.polarity` is NOT sent. The finger panel renders no provenance line, so the stamp
               would cross the boundary unread — the `detailCorr` defect the comment at the payload's
               tail names. The O2Ring carries one optical channel, so its shape is `alone` by
               construction; it travels when the finger leg gets a surface that reads it. */
            out.finger = { t0Ms: fin.t0Ms, fs: fin.fs, n: fin.n, durSec: fin.durSec, validity: fin.validity };
            out.cpF = packCp(cpF, ovF);
            /* the ring's axis is DRAWN (sample index × an assumed rate), so the gate refuses to CERTIFY this leg;
               the lag is still computed and shown, signed NOT CERTIFIED with the gate's own reason */
            out.vdF = PATGate.verdict(ovF, cpF, scF, PATGate.worstAxis(ecg.hostAxis, fin.hostAxis));
            out.cpFA = packCp(cpFA, ovFA);
            out.three = threeHat(cpF, cp, cpFA, null, null, null, seamABC.ms);
            /* ── THE FUSED TWIN, on the FULL accepted set of each leg ──────────────────────────────────
               Corners: A = chest (H10 ECG, `ecg.conf`), B = finger (O2Ring, `fin.conf`), C = ankle
               (Verity, `ppg.conf`). Legs pair the two ends they actually join, so each leg's weight is the
               product of ITS OWN two corners' confidence — not a per-corner weight reused across legs.
               The classic numbers above are untouched; `out.three` is the same call it always was. */
            var lwF = AnalysisStats.legWeights(cpF, ecg.conf, fin.conf), // chest → finger
              lwAC = AnalysisStats.legWeights(cp, ecg.conf, ppg.conf), // chest → ankle
              lwFA = AnalysisStats.legWeights(cpFA, fin.conf, ppg.conf); // finger → ankle
            out.fused = {
              cpF: AnalysisStats.fusedLeg(cpF, lwF),
              cp: AnalysisStats.fusedLeg(cp, lwAC),
              cpFA: AnalysisStats.fusedLeg(cpFA, lwFA),
              /* Which corners published a confidence series at all, so the page can say UNWEIGHTED and
                 WHY rather than showing a number that silently fell back to 1 (§∅). The O2Ring's
                 single-channel drawn-axis PPG is the corner whose confidence is UNVERIFIED — that is a
                 different claim from unusable, and the page must not upgrade it. */
              corners: { chest: publishedConf(ecg.conf), finger: publishedConf(fin.conf), ankle: publishedConf(ppg.conf) }
            };
            out.threeFused =
              lwF.ok && lwAC.ok && lwFA.ok
                ? threeHat(cpF, cp, cpFA, lwF.w, lwAC.w, lwFA.w, seamABC.ms)
                : {
                    ok: false,
                    reason:
                      'a leg could not be weighted: ' +
                      [lwF, lwAC, lwFA]
                        .filter(function (l) {
                          return !l.ok;
                        })
                        .map(function (l) {
                          return l.reason;
                        })[0]
                  };
          } catch (fe) {
            out.fingerError = String((fe && fe.message) || fe);
          }
        }
        // ── the corrected path: both legs on their own streams' ARRIVAL FLOORS (see the block above floorMap) ──
        var cpCorr = null;
        function refuseFloor(why) {
          out.floorSync = { available: false, reason: why };
        }
        if (!hasArr)
          refuseFloor(
            'no packet-arrival sidecar for ' +
              (!m.ecgArrFile && !m.ppgArrFile ? 'either device' : !m.ecgArrFile ? 'the H10' : 'the Verity') +
              ' — the floor axis has no anchor, and a phone stamp would reintroduce the buffering'
          );
        else if (!(sc.ok && ov.min > 0)) refuseFloor('the two recordings do not share a clock window');
        else {
          var fE = deviceFloor(t[iArrE], ['acc', 'ecg']),
            fP = deviceFloor(t[iArrP], ['acc', 'ppg']),
            devE = devMsColumn(t[0]),
            devP = devMsColumn(t[1]);
          if (!fE.ok) refuseFloor('H10 ECG: ' + fE.reason);
          else if (!fP.ok) refuseFloor('Verity PPG: ' + fP.reason);
          else if (!devE || devE.length !== ecg.nSamples)
            refuseFloor('H10 ECG: ' + (devE ? devE.length : 0) + ' device-stamp rows vs ' + ecg.nSamples + ' samples — the row accounting differs, so positions cannot be mapped');
          else if (!devP || devP.length !== ppg.nSamples)
            refuseFloor('Verity PPG: ' + (devP ? devP.length : 0) + ' device-stamp rows vs ' + ppg.nSamples + ' samples — the row accounting differs, so positions cannot be mapped');
          else {
            var R = floorTimes(devE, ecg.pos, fE),
              F = floorTimes(devP, ppg.feetIdx, fP);
            cpCorr = coupledPAT(R.hostMs, F.hostMs, null, null, floorHoles(devP, ppg.holes, fP), seamAC.ms);
            out.cpCorr = packCp(cpCorr, ov);
            // the same gate, on the corrected coupling; the primary `vd` stays on the raw legs (an owner call)
            out.vdCorr = PATGate.verdict(ov, cpCorr, sc, ax);
            // each beat's floor shift, aligned to its raw time — the "all sidecars" legs below read these
            var dE = floorShift(devE, ecg.pos, fE, ecg.times),
              dP = floorShift(devP, ppg.feetIdx, fP, ppg.times);
            var leg = function (f, tm) {
              return {
                stream: f.meas,
                windows: f.windows,
                refused: f.refused,
                thin: f.thin,
                moved: f.moved,
                movesJudged: f.movesJudged,
                moveLimitMs: f.moveLimitMs,
                segments: f.segments,
                spreadMedianMs: f.spreadMedianMs,
                unmapped: tm.unmapped
              };
            };
            var chk = null;
            if (hasAcc) {
              var fAE = floorMap(t[iArrE], 'acc'),
                fAP = floorMap(t[iArrP], 'acc');
              chk = !fAE.ok ? { ok: false, reason: 'H10 ACC: ' + fAE.reason } : !fAP.ok ? { ok: false, reason: 'Verity ACC: ' + fAP.reason } : accFloorCheck(t[2], t[3], fAE, fAP, ov.start, ov.end);
            }
            /* ── THE FINGER ON ITS OWN FLOOR, AND THE HAT ON THREE OF THEM ──────────────────────────
               Until #3267 the ring had no arrival sidecar, so both pages solved the hat on RAW receive
               stamps and every corner's σ carried its link's buffering. With the finger on its own floor
               the three legs finally share one KIND of axis. The raw hat stays exactly where it was —
               `out.three` / `out.threeFused` are untouched — and this is a second, separately labelled
               result, never a delta between them (the drift-removed row's rule, PAT-HAT-DRIFT-DIFFERENCED). */
            var ringLeg = null;
            // `fin` / `ovF` / `ovFA` are `var`-hoisted out of the finger block above, so they are in scope
            // here — but only BOUND if that block's try did not throw. `fin` undefined means the finger leg
            // itself failed (`out.fingerError` says how), which is a different refusal from having no sidecar.
            if (hasFinger && fin && cpCorr && cpCorr.ok) {
              if (!hasRingArr)
                ringLeg = {
                  ok: false,
                  reason:
                    'no arrival sidecar for the O2Ring — E11 (#3267) writes one per PPG frame, so a capture from before the box restarted on it has none, and the synthesized grid may not stand in for a floor'
                };
              else {
                /* Both halves are asked, then `ringLegRefusal` ranks them — a structural absence must not be
                   masked by a per-capture complaint. `ringDevColumn` tests non-advance BEFORE it allocates, so
                   the dead-field path still allocates nothing; the only new cost is a column built and then
                   discarded when the offset advances AND the floor refuses, which this firmware cannot reach. */
                var fR = floorMap(t[iArrR], 'PPG_FRAME', ringPacket),
                  devR = ringDevColumn(t[iArrR], fin.nSamples),
                  ringBad = ringLegRefusal(fR, devR);
                if (ringBad) ringLeg = ringBad;
                else {
                  var FR = floorTimes(devR.dev, fin.feetIdx, fR),
                    cpFCorr = coupledPAT(R.hostMs, FR.hostMs, null, null, floorHoles(devR.dev, fin.holes, fR), seamAB.ms),
                    cpFACorr = coupledPAT(FR.hostMs, F.hostMs, FINGER_ANKLE_BAND, { start: 'finger-foot', end: 'ankle-foot' }, floorHoles(devP, ppg.holes, fP), seamBC.ms);
                  out.cpFCorr = packCp(cpFCorr, ovF);
                  out.cpFACorr = packCp(cpFACorr, ovFA);
                  // The hat on three floor axes — the thing none of this could produce before.
                  out.threeCorr = threeHat(cpFCorr, cpCorr, cpFACorr, null, null, null, seamABC.ms);
                  ringLeg = {
                    ok: true,
                    stream: 'PPG_FRAME',
                    windows: fR.windows,
                    refused: fR.refused,
                    thin: fR.thin,
                    moved: fR.moved,
                    movesJudged: fR.movesJudged,
                    moveLimitMs: fR.moveLimitMs,
                    segments: fR.segments,
                    spreadMedianMs: fR.spreadMedianMs,
                    unmapped: FR.unmapped,
                    frames: devR.frames,
                    samples: devR.samples
                  };
                }
              }
            } else if (hasFinger)
              ringLeg = {
                ok: false,
                reason: !fin ? 'the finger leg did not parse — see `fingerError`' : 'the chest → ankle corrected coupling did not solve, so a three-floor hat has no second leg'
              };
            out.floorSync = {
              available: true,
              anchor: 'arrival-floor',
              ecg: leg(fE, R),
              ppg: leg(fP, F),
              finger: ringLeg,
              // the text is made here, because `PAT Classic vs Fused.html` does not load pat-gate.js
              movement: PATGate.floorMoveOf(
                [
                  { name: 'H10', leg: fE },
                  { name: 'Verity', leg: fP },
                  { name: 'O2Ring', leg: ringLeg }
                ],
                FLOOR_MOVED_MS
              ),
              // what the median-anchored legs carried and this removed: the links' median buffering difference
              bufferingDiffMs: cp.ok && cpCorr.ok ? cp.med - cpCorr.med : null,
              accCheck: chk || { ok: false, reason: 'no ACC files' }
            };
            /* ── EVERY LEG ON EVERY SIDECAR THE NIGHT HAS (owner 2026-10-18: "a. not side cars, b. all side
               cars, c. 3x derivatives") ──────────────────────────────────────────────────────────────────
               Each leg is COMPUTED from its own beat pairs, never derived from the other two. Chest → ankle is
               `cpCorr`, both ends on their floors. When the ring has a floor, the two finger legs are
               `cpFCorr` / `cpFACorr`. When it has none (this firmware: the frame offset never advances), each
               finger leg keeps its raw pairs and moves its Polar end onto that device's floor, and the ring
               end stays raw — `ringEnd` says so. `check` re-derives chest → ankle the same way, so the page
               can show that the shift method reproduces `cpCorr`. */
            if (hasFinger && cpF && cpFA) {
              var ringFloored = !!(cpFCorr && cpFCorr.ok && cpFACorr && cpFACorr.ok),
                sAC = shiftLeg(cp, ecg.times, dE, ppg.times, dP),
                sAB = ringFloored ? cpFCorr : shiftLeg(cpF, ecg.times, dE, null, null),
                sBC = ringFloored ? cpFACorr : shiftLeg(cpFA, null, null, ppg.times, dP),
                drp = droppedOf({ 'chest → ankle': sAC, 'chest → finger': sAB, 'finger → ankle': sBC }),
                hs = threeHat(sAB, cpCorr, sBC, null, null, null, seamABC.ms);
              out.threeSide = {
                ok: !!hs.ok,
                reason: hs.ok ? null : hs.reason,
                windows: hs.windows || [],
                ringEnd: ringFloored ? 'floor' : 'raw',
                ringReason: ringFloored ? null : (ringLeg && ringLeg.reason) || 'the ring floor did not solve',
                check: { shiftedMedMs: sAC.ok ? sAC.med : null, corrMedMs: cpCorr.ok ? cpCorr.med : null, droppedBeats: drp.total, droppedUncounted: drp.uncounted }
              };
            }
          }
        }
        /* THE FOURTH SITE. It runs outside the `hasFinger` block above, because chest, ankle and
           forehead are already three corners: the ring is a fourth corner, never a precondition. */
        if (hasFore) {
          out.forehead = foreheadCorner({
            dec: t[iFore],
            ecg: ecg,
            ppg: ppg,
            fin: hasFinger ? fin : null,
            cp: cp,
            cpF: cpF,
            cpFA: cpFA,
            runsText: iRunsFh >= 0 ? t[iRunsFh] : null,
            seamsText: iSeamsFh >= 0 ? t[iSeamsFh] : null
          });
        }
        if (m.detail) {
          var pack = function (c) {
            if (!c || !c.ok) return null;
            var step = Math.max(1, Math.ceil(c.patAtR.length / 4000));
            return {
              patAtR: c.patAtR.filter(function (_, i) {
                return i % step === 0;
              }),
              pat: c.pat
            };
          };
          out.detail = pack(cp);
          out.detailF = pack(cpF);
          out.detailFA = pack(cpFA);
          /* `detailCorr = pack(cpCorr)` used to be emitted here too — computed, sent across the
             boundary, read by nobody (residue 2026-09-02-pat-detailcorr-unread, the same class as
             `vdCorr` before #2117). Its parent finding, ENGINE-VERIFICATION §1.5, closed as MOOT:
             "re-instrumenting a feasibility tool whose feasibility question has a final answer would
             be work with no consumer" — so the field is deleted rather than given a surface. The
             corrected coupling's SUMMARY (`cpCorr`, `vdCorr`, `floorSync`) is read and stays. The
             `dead-cross-boundary` gate now holds the known-dead set at ZERO. */
        }
        self.postMessage(out);
      } catch (err) {
        self.postMessage({ type: 'result', key: key, label: m.label, error: String((err && err.message) || err) });
      }
    })
    .catch(function (err) {
      self.postMessage({ type: 'result', key: key, label: m.label, error: String((err && err.message) || err) });
    });
};
