/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   ECGDex · MORPHOLOGY · ECTOPY · RHYTHM  (ecgdex-morph.js)
   ────────────────────────────────────────────────────────────────────────
   The "second half" of single-lead ECG — everything beyond RR/HRV:
     · median-beat template from high-SQI normal beats
     · delineation → QRS duration · QT · QTc (Bazett + Fridericia) · PR ·
       ST level · P/T/R amplitudes  (Tier 3 — DIRECTIONAL within-subject trends,
       single lead ≠ 12-lead, honestly flagged)
     · per-beat classification N / PVC(V) / PAC(S) → counts · burden · couplets ·
       runs(VT flag) · bigeminy · longest run   (Tier 1 — solid)
     · AF screen from RR irregularity (Shannon entropy of ΔRR + CV, with the ectopic
       intervals out, over neighbour windows) — SCREEN ONLY, P-wave weak at 130 Hz   (Tier 2)
   Exposes window.ECGMorph.  Pure functions; no UI.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  /* §∅ A2 (Tern batch 255) — THE MEAN OF NOTHING IS NOT 0, AND NEITHER IS THE MEDIAN. Both helpers
     answered a legal value over an empty array. A 0 µV amplitude, a 0 ms width and a 0 ms median RR
     are each legal in this file, so no caller could tell that answer from a measurement. Both answer
     null now, and `std` inherits the absence through `mean`. Every call site below either proves its
     array non-empty at the line above it, or refuses under its own name.
     @param {ArrayLike<number>} a @returns {number|null} */
  const mean = (a) => {
    if (!a.length) return null;
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  };
  /** @param {ArrayLike<number>} a @returns {number|null} */
  const std = (a) => {
    const m = mean(a);
    if (m == null) return null;
    let s = 0;
    for (let i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return Math.sqrt(s / a.length);
  };
  /** @param {ArrayLike<number>} a @returns {number|null} */
  const median = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y),
      n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  };

  // ─── local (windowed) median RR around beat k, normal beats only ───────────────
  function localMedRR(rr, k, half) {
    const seg = [];
    for (let j = Math.max(1, k - half); j <= Math.min(rr.length - 1, k + half); j++) {
      if (j !== k && rr[j] >= 300 && rr[j] <= 2000) seg.push(rr[j]);
    }
    /* §∅ — NO NEIGHBOUR IS NO LOCAL MEDIAN. `median([])` answered 0 before A2, so this line fell back
       to the beat's own RR and then to a flat 900 ms. Both arms are claims. `rr[k]` makes
       `prem = rr[k] / lm` exactly 1, which asserts the beat is on time; 900 asserts a 67 bpm
       neighbourhood nothing measured. The caller now reads `null` and declines to type the beat. */
    return seg.length ? median(seg) : null;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PER-BEAT CLASSIFICATION  → N (normal) · V (PVC) · S (PAC)
  //  features: prematurity (rr / local-median) · QRS width (band-passed energy) ·
  //  template cross-correlation · compensatory pause.
  // ════════════════════════════════════════════════════════════════════════
  /* ∅ A1 (Tern batch 255) — THE BLANKING RUNS REACH THIS ROAD TOO. `medianBeat`, `medianBeatFrom`
     and `qtcTrend` already take the spans, and these two read the SAME raw samples: the width, the
     template, the correlation and the alternans templates are all built from them. A beat inside a
     run therefore carried a manufactured waveform into the burdens and into the alternans figure. The
     parameter sits LAST and optional, so a caller holding no sidecar keeps today's bytes.
     @param {Int16Array|Float64Array} int16 @param {ArrayLike<number>} bp @param {number} fs
     @param {ArrayLike<number>} refIdx @param {ArrayLike<number>} rr @param {ArrayLike<number>} sqi
     @param {{first:number,n:number}[]} [blankSpans]
     @param {number} [lobeFloorMs] the shortest plausible lobe width; 30 types the beats, 10 builds
     the template of the averaged beat (see `analyze`) */
  function classifyBeats(int16, bp, fs, refIdx, rr, sqi, blankSpans, lobeFloorMs = 30, sqiType) {
    /* The type floor reads `sqiType` when the caller gives one (`ECGDSP.computeSQI`): the beat score
       without the interval term, for a matched beat with a plausible interval. The rhythm of a PVC then
       does not refuse the PVC. Without it the floor reads `sqi`, so an old caller gets the old types. */
    const sqT = sqiType && sqiType.length === refIdx.length ? sqiType : sqi;
    const _blank = _blankSpans(blankSpans);
    let nBlanked = 0;
    const n = refIdx.length;
    const peakI = new Int32Array(n);
    for (let k = 0; k < n; k++) peakI[k] = Math.round(refIdx[k]);
    const halfQ = Math.round(0.09 * fs); // ±90 ms QRS search half-window

    // per-beat QRS width (ms) from band-passed |bp| energy
    const qrsW = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const i = peakI[k],
        s = Math.max(0, i - halfQ),
        e = Math.min(bp.length - 1, i + halfQ);
      let pk = 0;
      for (let j = s; j <= e; j++) {
        const a = Math.abs(bp[j]);
        if (a > pk) pk = a;
      }
      /* §∅ — NO ENERGY IN THE WINDOW IS NO QRS, NOT A WIDTH THE SIZE OF THE SEARCH WINDOW. `thr` is a
         fraction of the window's OWN peak, so a window the band-pass flattened (a dead lead, a
         rail-saturated stretch, a padded tail) made `thr` 0 and `Math.abs(bp[j]) >= 0` true for every
         sample, zeros included: `lo` walked to `s`, `hi` to `e`, and `qrsW[k]` became the whole span —
         184.6 ms at 130 Hz. That number sits INSIDE the 10-200 ms plausibility band, so `medW`
         published 185 ms as a measured median over every beat of such a record, and the export
         promoted it to the canonical `qrsDur`. A widened QRS is the conduction-delay reading, so the
         one number invented here was the clinically meaningful one. The beat is refused instead:
         `qrsW[k]` keeps its 0, which the plausibility filter below already rejects, and `medW` is null
         when nothing measured — the same shape as `qrsSaturated` and `qtSaturated` in `delineate`. */
      if (!(pk > 0)) continue;
      /* ∅ A1 — the beat's own search window meets a run the box did not measure, so no width can be
         read from it. `qrsW[k]` keeps its 0, which the 10-200 ms filter below already rejects, and
         `beatsBlanked` publishes the population that refusal costs. */
      if (_runHit(_blank, s, e - s + 1)) {
        nBlanked++;
        continue;
      }
      const thr = 0.25 * pk;
      let lo = i,
        hi = i;
      for (let j = i; j >= s; j--) {
        if (Math.abs(bp[j]) >= thr) lo = j;
        else break;
      }
      for (let j = i; j <= e; j++) {
        if (Math.abs(bp[j]) >= thr) hi = j;
        else break;
      }
      qrsW[k] = ((hi - lo) / fs) * 1000;
    }
    /* §∅ — A WIDTH NO BEAT PRODUCED IS NOT 0 ms. The 10-200 ms filter can reject every beat (a flat
       or saturated stretch), and `median([])` answered 0 before A2. That 0 propagated three ways: the
       template filter below excluded every beat because `qrsW[k] > 0` holds, `wide` read TRUE for
       every beat, and the return published `medW: 0` as a measured QRS width. The app renders it in
       prose and in `medianQRSWidthMs`. `widthsPlausible` publishes what the median rests on. */
    /* TWO FLOORS. The 5-15 Hz filter draws one lobe of a sharp normal complex in about 28 ms over a
       quarter of its peak, and the walk above loses up to one sample at each side. So a normal beat
       can read 23 ms at 130 Hz, and a floor of 30 ms refuses every beat of that person. A floor of
       10 ms keeps the person, but it also keeps narrow lobes of noise. They pull the median width
       down, and then a normal beat reads as wide. On healthy records the false PVCs rose about five
       times. So the beat types keep 30 ms (the default), and only the template of the averaged beat,
       which gives the QRS, PR and QT, reads 10 ms. A width under 10 ms means that the mark does not
       sit on the lobe at all. */
    const wPlausible = Array.from(qrsW).filter((w) => w > lobeFloorMs && w < 200);
    const medW = wPlausible.length ? median(wPlausible) : null;

    // normal template (raw, baseline-removed) from beats with rr≈median & high SQI & normal width
    const tHalf = Math.round(0.07 * fs),
      tLen = 2 * tHalf + 1;
    const acc = new Float64Array(tLen);
    let nAcc = 0;
    const medRR = median(Array.from(rr).filter((v) => v >= 300 && v <= 2000));
    /* §∅ A2 — NO PLAUSIBLE INTERVAL IS NO RATE TO MATCH AGAINST. The template takes beats whose RR
       sits near the record's median, and with no plausible interval there is no median. The bounds
       are NaN then, so every comparison below reads false and no beat accumulates — which is the
       same refusal `haveTmpl` already carries, rather than a match against a 0 ms median. */
    const _tLo = medRR == null ? NaN : 0.88 * medRR,
      _tHi = medRR == null ? NaN : 1.12 * medRR;
    for (let k = 2; k < n - 2; k++) {
      if (sqi[k] < 0.6) continue;
      if (!(rr[k] >= _tLo && rr[k] <= _tHi)) continue;
      if (medW != null && qrsW[k] > medW * 1.25) continue;
      const i = peakI[k];
      if (i - tHalf < 0 || i + tHalf >= int16.length) continue;
      if (_runHit(_blank, i - tHalf, tLen)) continue; // ∅ A1 — no sample, so no template contribution
      const b = int16[i - tHalf];
      for (let j = 0; j < tLen; j++) acc[j] += int16[i - tHalf + j] - b;
      nAcc++;
      if (nAcc >= 400) break;
    }
    /* §∅ — `nAcc === 0` MEANS NO TEMPLATE WAS MEASURED. The `|| 1` divisor turned an empty
       accumulator into a flat zero template, `std` then fell back to its own `|| 1`, and every beat
       was correlated against a line. The correlations that came out were arithmetic, not
       measurements. `haveTmpl` carries that absence to the correlation loop and to `template`. */
    const haveTmpl = nAcc > 0;
    const tmpl = new Float64Array(tLen);
    if (haveTmpl) for (let j = 0; j < tLen; j++) tmpl[j] = acc[j] / nAcc;
    // normalize template
    // `tmpl` holds `tLen` elements, and `tLen` is 2 * tHalf + 1, so both helpers measure something
    let tm = /** @type {number} */ (mean(Array.from(tmpl))),
      ts = /** @type {number} */ (std(Array.from(tmpl))) || 1;
    const tN = tmpl.map((v) => (v - tm) / ts);

    /* §∅ — A CORRELATION NOBODY COMPUTED IS NOT 1.0. A beat within `tHalf` of either record edge has
       no window to correlate, and this loop answered a PERFECT match, the single most reassuring
       value in the range. `lowCorr` then read false and the beat could never be called a PVC on
       morphology. A plain array holds `null`, which a `Float32Array` cannot. `corrMeasured` below
       publishes how many beats carry a real figure. */
    const corr = new Array(n).fill(null);
    for (let k = 0; k < n; k++) {
      const i = peakI[k];
      if (!haveTmpl || i - tHalf < 0 || i + tHalf >= int16.length) continue;
      // ∅ A1 — a correlation against samples the box never wrote is arithmetic, not a measurement
      if (_runHit(_blank, i - tHalf, tLen)) continue;
      let s = 0,
        ss = 0;
      const win = new Float64Array(tLen);
      for (let j = 0; j < tLen; j++) {
        const v = int16[i - tHalf + j];
        win[j] = v;
        s += v;
        ss += v * v;
      }
      const m = s / tLen,
        sd = Math.sqrt(Math.max(1e-6, ss / tLen - m * m));
      let c = 0;
      for (let j = 0; j < tLen; j++) c += ((win[j] - m) / sd) * tN[j];
      corr[k] = c / tLen;
    }

    /* Do beats `k` and `m` both differ from the normal template and agree with EACH OTHER? */
    const _sameStrangeShape = (/** @type {number} */ k, /** @type {number} */ m) => {
      const ck = corr[k],
        cm = corr[m];
      if (ck == null || cm == null || ck >= 0.6 || cm >= 0.6) return false;
      const a = peakI[k] - tHalf,
        b = peakI[m] - tHalf;
      let sa = 0,
        sb = 0;
      for (let j = 0; j < tLen; j++) {
        sa += int16[a + j];
        sb += int16[b + j];
      }
      let ab = 0,
        aa = 0,
        bb = 0;
      for (let j = 0; j < tLen; j++) {
        const x = int16[a + j] - sa / tLen,
          y = int16[b + j] - sb / tLen;
        ab += x * y;
        aa += x * x;
        bb += y * y;
      }
      return aa > 0 && bb > 0 && ab / Math.sqrt(aa * bb) >= 0.8;
    };

    // classify
    const SQI_TYPE_FLOOR = 0.55; // below it a beat is not typed, and no interval to it is measured
    /* ∅ AND NEITHER IS A BEAT THE LOOP NEVER REACHES. The loop below runs k = 1 … n - 2, because
       beat 0 has no left neighbour for `localMedRR` and beat n - 1 has no `rr[k + 1]` for the pause
       test. A default of 'N' then published those two edges as NORMAL beats that nothing examined:
       they entered `beatsAssessed`, which divides `pvcBurden`, and beat 0 could stand as the 'N'
       half of a bigeminy cycle, and `medianBeat` could take either edge as a template. The default
       is 'U' — the vocabulary this file already owns for a beat it cannot describe — and a beat is
       typed 'N' below only where the three measurements described it. */
    const types = new Array(n).fill('U');
    for (let k = 1; k < n - 1; k++) {
      /* ∅ NOT CLEAN ENOUGH TO CLASSIFY IS NOT "NORMAL". Declining to call ectopy on a dirty beat is
         deliberate and right — it avoids artifact-driven false runs — but the beat was then TYPED
         'N', which asserts the opposite of what was established. Both halves of that pushed the
         burden DOWN, the reassuring direction: a real PVC inside a noisy stretch was counted as
         normal, AND it still inflated the denominator below. 'U' keeps the original refusal and
         drops the false claim. */
      if (sqT[k] < SQI_TYPE_FLOOR) {
        types[k] = 'U';
        continue;
      }
      const lm = localMedRR(rr, k, 8);
      /* ∅ — AND NEITHER IS AN UNMEASURED MORPHOLOGY. Every test below rests on three measurements:
         the local median RR, the energy-median width and the template correlation. Each one can be
         absent, and each absence used to arrive as a number that decided the beat: no neighbour read
         as on-time, no plausible width read as wide, no template read as a perfect match. A beat the
         three cannot describe is UNASSESSABLE, which is what 'U' already means here, and
         `beatsAssessed` already annotates the coverage it costs. */
      if (lm == null || medW == null || corr[k] == null) {
        types[k] = 'U';
        continue;
      }
      const prem = rr[k] / lm;
      const wide = qrsW[k] > medW * 1.6;
      const lowCorr = corr[k] < 0.6;
      const nextPause = k + 1 < n ? rr[k + 1] / lm : 1;
      // the three measurements described this beat, so 'N' here means a beat observed to be normal
      types[k] = 'N';
      if (prem < 0.84) {
        // clearly premature beat
        if (wide || lowCorr)
          types[k] = 'V'; // wide OR bizarre morphology → PVC
        else types[k] = 'S'; // narrow + normal morphology → PAC
      } else if (wide && lowCorr && nextPause > 1.18 && prem < 0.97) {
        types[k] = 'V'; // late/interpolated PVC
      }
    }

    /* ∅ AN EXTRA DETECTION IS NOT AN EARLY BEAT. An electrode step between two normal beats makes the
       R-peak search report a third beat. That beat looks early and its shape is strange, so the rule
       above typed it 'V', and it typed the normal beat after it 'S', because the interval before that
       beat started at the step. Two facts separate the step from a heartbeat:
       1. A premature ventricular beat holds the next sinus beat back, so the intervals before and
          after it fill about two normal intervals together. A step leaves the sinus rhythm alone, so
          its two intervals fill about ONE. An interpolated beat also fills one, so a WIDE beat stays,
          and so does a beat with the shape of a strange beat beside it: a ventricular run repeats
          one shape and noise does not.
       2. An interval is measured only when both of its ends are heartbeats. When the SQI floor above
          refuses a neighbour, the prematurity rests on a detection that this function does not trust.
       The verdict is 'U', never 'N': the beat leaves the burden and the coverage states the loss.
       This pass reads the types of the first pass, so its order does not change the answer. */
    const typed = types.slice();
    const extra = new Uint8Array(n);
    for (let k = 1; k < n - 1; k++) {
      if (typed[k] !== 'V' && typed[k] !== 'S') continue;
      const lm = /** @type {number} */ (localMedRR(rr, k, 8)); // a typed beat has one, from the pass above
      if (typed[k] === 'V') {
        const oneInterval = rr[k] < 0.84 * lm && rr[k] + rr[k + 1] < 1.3 * lm;
        const wide = qrsW[k] > /** @type {number} */ (medW) * 1.6;
        if (oneInterval && !wide && !_sameStrangeShape(k, k + 1) && !_sameStrangeShape(k, k - 1)) {
          types[k] = 'U';
          extra[k] = 1;
        } else if (sqT[k - 1] < SQI_TYPE_FLOOR || sqT[k + 1] < SQI_TYPE_FLOOR) types[k] = 'U';
      } else if (extra[k - 1]) {
        // measure this beat from the beat BEFORE the extra detection
        if (k < 2 || sqT[k - 2] < SQI_TYPE_FLOOR) types[k] = 'U';
        else if (rr[k - 1] + rr[k] >= 0.84 * lm) types[k] = 'N';
      } else if (sqT[k - 1] < SQI_TYPE_FLOOR) types[k] = 'U';
    }

    // rhythm aggregation
    let nAssessed = 0;
    for (let k = 0; k < n; k++) if (types[k] !== 'U') nAssessed++;
    let nV = 0,
      nS = 0,
      couplets = 0,
      longestRun = 0,
      run = 0,
      bigemCycles = 0;
    for (let k = 0; k < n; k++) {
      if (types[k] === 'V') {
        nV++;
        run++;
        if (run > longestRun) longestRun = run;
      } else {
        run = 0;
      }
      if (types[k] === 'S') nS++;
      // bigeminy: N,V alternation
      // an UNASSESSED beat cannot complete a bigeminy pattern it was never shown to be part of;
      // 'N' here must mean a beat observed to be normal, which is why the test is explicit
      if (k >= 3 && types[k] === 'V' && types[k - 1] === 'N' && types[k - 2] === 'V' && types[k - 3] === 'N') bigemCycles++;
    }
    // runs ≥3 → ventricular run / NSVT flag. A couplet is a run of exactly two (ruling #25780): a run of
    // three is one run and no couplet.
    let runsGE3 = 0,
      r2 = 0;
    for (let k = 0; k <= n; k++) {
      if (k < n && types[k] === 'V') {
        r2++;
      } else {
        if (r2 >= 3) runsGE3++;
        if (r2 === 2) couplets++;
        r2 = 0;
      }
    }

    return {
      types,
      qrsW,
      corr,
      medW: medW != null ? +medW.toFixed(0) : null,
      widthsPlausible: wPlausible.length,
      /* ∅ A1 — beats whose own QRS window met a blanking run. Each one keeps its 'U' type, because
         no width, no template contribution and no correlation could be read from it. */
      beatsBlanked: nBlanked,
      corrMeasured: corr.reduce((c, v) => c + (v != null ? 1 : 0), 0),
      /* ∅ A count over nothing assessed is not 0. The burdens below already refuse, and these
         two raw counts travelled past that refusal into the export and onto three tiles. */
      nPVC: nAssessed > 0 ? nV : null,
      nPAC: nAssessed > 0 ? nS : null,
      /* ∅ A burden is a rate over the beats that were ASSESSED. Dividing by every beat counted the
         unclassifiable ones in the denominator while they could never appear in the numerator, so
         each one strictly diluted the burden — and these figures drive severity bands at 0.5 % and
         3 %. Reduced coverage ANNOTATES (§∅, 2026-09-17), so the value stands and `beatsAssessed`
         publishes what it rests on; if nothing was assessable the rate is null, not 0. */
      beatsAssessed: nAssessed,
      beatsUnassessed: n - nAssessed,
      pvcBurden: nAssessed > 0 ? +((nV / nAssessed) * 100).toFixed(2) : null,
      pacBurden: nAssessed > 0 ? +((nS / nAssessed) * 100).toFixed(2) : null,
      ectopyBurden: nAssessed > 0 ? +(((nV + nS) / nAssessed) * 100).toFixed(2) : null,
      // ∅ the same for the four pattern counts: with no assessed beat, no pattern was looked for
      couplets: nAssessed > 0 ? couplets : null,
      longestRun: nAssessed > 0 ? longestRun : null,
      runsGE3: nAssessed > 0 ? runsGE3 : null,
      bigeminyCycles: nAssessed > 0 ? bigemCycles : null,
      template: haveTmpl ? Array.from(tmpl) : null,
      tHalf,
      nTemplate: nAcc
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  MEDIAN-BEAT TEMPLATE  (full P-QRS-T window) from high-SQI NORMAL beats
  //  → used for delineation. Robust per-sample median across a subset of beats.
  // ════════════════════════════════════════════════════════════════════════
  /* ∅ F2 (Tern batch 186) — A BLANKED SAMPLE IS NOT A WAVEFORM. The optical and ECG sidecars mark
     a run of samples the device did not measure (`<base>RUNS.txt`, `PPG-ABSENCE-AS-VALUE`), and the
     beat detector still finds a peak at the edge of such a run. Every morphology figure here reads
     the SAMPLES around a beat, so one blanked beat in a template contributes a manufactured
     waveform. The runs arrive in SAMPLES on the raw axis, which is the axis `refIdx` indexes — the
     folded beat-axis seconds the epoch engine reads would sit a whole dead time early.
     THE OVERLAP RULE KEEPS ONE BODY, `ECGDSP.intersectsRun`. The capture-host trio worker is held to
     the same call by its own leg, for the reason that applies here too: a mirrored half-open
     predicate is the line no gate ever compares. An empty run list answers before the call, so a
     direct caller of `medianBeat` needs no node beside it.
     @param {{first:number,n:number}[]} spans @param {number} i0 @param {number} len */
  function _runHit(spans, i0, len) {
    if (!spans.length) return false;
    return global.ECGDSP.intersectsRun(spans, i0, len);
  }
  /** @param {any} opt @returns {{first:number,n:number,reason?:string}[]} the runs, in SAMPLES as the box wrote them */
  function _blankSpans(opt) {
    if (!Array.isArray(opt)) return [];
    return opt.filter((b) => b && Number.isFinite(b.first) && b.n > 0);
  }
  function medianBeat(int16, fs, refIdx, rr, sqi, types, blankSpans) {
    const _blank = _blankSpans(blankSpans);
    const pre = Math.round(0.32 * fs),
      post = Math.round(0.46 * fs),
      L = pre + post + 1;
    const medRR = median(Array.from(rr).filter((v) => v >= 300 && v <= 2000));
    /* §∅ A2 — the RR match below has no median to match against, and the return publishes that
       median as a measured figure. The template refuses under its own name instead. */
    if (medRR == null) return { beat: null, pre, post, L, fs, nUsed: 0, medRR: null, valid: false, invalidReason: 'no-plausible-interval' };
    const rWin = Math.round(0.03 * fs); // ±30 ms re-find window for raw R-peak
    // try progressively looser SQI gates so real (noisier) recordings still build a beat
    for (const sqiGate of [0.65, 0.5, 0.35, 0]) {
      const cols = [];
      for (let j = 0; j < L; j++) cols.push([]);
      let used = 0;
      const stride = Math.max(1, Math.floor(refIdx.length / 700));
      for (let k = 2; k < refIdx.length - 2; k += stride) {
        if (sqi[k] < sqiGate || types[k] !== 'N') continue;
        if (rr[k] < 0.85 * medRR || rr[k] > 1.15 * medRR) continue;
        let i = Math.round(refIdx[k]);
        if (i - pre < 0 || i + post >= int16.length) continue;
        // snap to the true raw R-peak (|max|) within ±30 ms — refIdx is on the band-passed signal
        let bi = i,
          bv = Math.abs(int16[i]);
        for (let j = Math.max(0, i - rWin); j <= Math.min(int16.length - 1, i + rWin); j++) {
          const a = Math.abs(int16[j]);
          if (a > bv) {
            bv = a;
            bi = j;
          }
        }
        i = bi;
        if (i - pre < 0 || i + post >= int16.length) continue;
        if (_runHit(_blank, i - pre, pre + post + 1)) continue; // ∅ F2 — the beat's own window meets a blanking run
        const b = median([int16[i - pre], int16[i - pre + 1], int16[i - pre + 2], int16[i - pre + 3]]);
        for (let j = 0; j < L; j++) cols[j].push(int16[i - pre + j] - b);
        used++;
      }
      if (used >= 8) {
        const beat = new Float64Array(L);
        /* §∅ A2 — EVERY USED BEAT PUSHED TO EVERY COLUMN, so each column holds `used` values and
           the median measures something. The arm answered 0 for an empty column, which is a legal
           µV sample here; the template refuses as a whole instead, so a later change to the push
           above cannot publish a flat sample inside a measured waveform. */
        let _colGap = -1;
        for (let j = 0; j < L; j++) {
          const _m = median(cols[j]);
          if (_m == null) {
            _colGap = j;
            break;
          }
          beat[j] = _m;
        }
        if (_colGap >= 0) return { beat: null, pre, post, L, fs, nUsed: used, medRR: +medRR.toFixed(0), valid: false, invalidReason: 'template-column-empty' };
        // validity: R peak must actually stand out from baseline
        const B = /** @type {number} */ (mean(Array.from(beat).slice(0, Math.max(1, Math.round(0.05 * fs)))));
        const Ramp = Math.abs(beat[pre] - B);
        if (Ramp >= 80) return { beat: Array.from(beat), pre, post, L, fs, nUsed: used, medRR: +medRR.toFixed(0), valid: true };
      }
    }
    return { beat: null, pre, post, L, fs, nUsed: 0, medRR: +medRR.toFixed(0), valid: false };
  }

  // ─── median beat restricted to a SUBSET of beat indices (for the QTc trend) ───
  function medianBeatFrom(int16, fs, refIdx, rr, sqi, types, kList, blankSpans) {
    const _blank = _blankSpans(blankSpans);
    const pre = Math.round(0.32 * fs),
      post = Math.round(0.46 * fs),
      L = pre + post + 1;
    const medRR = median(kList.map((k) => rr[k]).filter((v) => v >= 300 && v <= 2000));
    // §∅ A2 — no plausible interval among the listed beats, so no median to match them against
    if (medRR == null) return { beat: null, pre, post, L, fs, nUsed: 0, medRR: null, valid: false, invalidReason: 'no-plausible-interval' };
    const rWin = Math.round(0.03 * fs);
    for (const sqiGate of [0.6, 0.45, 0.3, 0]) {
      const cols = [];
      for (let j = 0; j < L; j++) cols.push([]);
      let used = 0;
      const stride = Math.max(1, Math.floor(kList.length / 300));
      for (let kk = 0; kk < kList.length; kk += stride) {
        const k = kList[kk];
        if (sqi[k] < sqiGate || types[k] !== 'N') continue;
        if (rr[k] < 0.85 * medRR || rr[k] > 1.15 * medRR) continue;
        let i = Math.round(refIdx[k]);
        if (i - pre < 0 || i + post >= int16.length) continue;
        let bi = i,
          bv = Math.abs(int16[i]);
        for (let j = Math.max(0, i - rWin); j <= Math.min(int16.length - 1, i + rWin); j++) {
          const a = Math.abs(int16[j]);
          if (a > bv) {
            bv = a;
            bi = j;
          }
        }
        i = bi;
        if (i - pre < 0 || i + post >= int16.length) continue;
        if (_runHit(_blank, i - pre, pre + post + 1)) continue; // ∅ F2 — the beat's own window meets a blanking run
        const b = median([int16[i - pre], int16[i - pre + 1], int16[i - pre + 2], int16[i - pre + 3]]);
        for (let j = 0; j < L; j++) cols[j].push(int16[i - pre + j] - b);
        used++;
      }
      if (used >= 8) {
        const beat = new Float64Array(L);
        // §∅ A2 — see `medianBeat`: every used beat pushed to every column, and an empty one refuses
        let _colGap = -1;
        for (let j = 0; j < L; j++) {
          const _m = median(cols[j]);
          if (_m == null) {
            _colGap = j;
            break;
          }
          beat[j] = _m;
        }
        if (_colGap >= 0) return { beat: null, pre, post, L, fs, nUsed: used, medRR: +medRR.toFixed(0), valid: false, invalidReason: 'template-column-empty' };
        const B = /** @type {number} */ (mean(Array.from(beat).slice(0, Math.max(1, Math.round(0.05 * fs)))));
        const Ramp = Math.abs(beat[pre] - B);
        if (Ramp >= 80) return { beat: Array.from(beat), pre, post, L, fs, nUsed: used, medRR: +medRR.toFixed(0), valid: true };
      }
    }
    return { beat: null, pre, post, L, fs, nUsed: 0, medRR: +medRR.toFixed(0), valid: false };
  }

  /* THE MINUTE OF THE RECORDING FOR A SAMPLE (#30573). A dropout has no samples, so `sample / fs`
     counts minutes of signal and stamps each window after a dropout too early. `times` holds the second
     of each beat, and the nearest beat places the sample. A caller with no times keeps the old count. */
  function _minuteOf(samp, fs, refIdx, times) {
    let sec = samp / fs;
    const n = times ? Math.min(times.length, refIdx.length) : 0;
    if (n) {
      let lo = 0,
        hi = n;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (refIdx[m] <= samp) lo = m + 1;
        else hi = m;
      }
      const k = lo === 0 ? 0 : lo === n || samp - refIdx[lo - 1] <= refIdx[lo] - samp ? lo - 1 : lo;
      sec = times[k] + (samp - refIdx[k]) / fs;
    }
    return +(sec / 60).toFixed(1);
  }
  // ════════════════════════════════════════════════════════════════════════
  //  NOCTURNAL QTc TREND  — windowed median-beat delineation across the record.
  //  Per ~15-min window: build a median beat from that window's clean normal beats,
  //  delineate → QTc. The cross-node feed GlucoDex lines up against overnight glucose
  //  (rising QTc as glucose falls = the beat-level hypoglycemia⟷repolarisation link).
  //  Tier 3 — within-subject TREND, single lead ≠ 12-lead.
  // ════════════════════════════════════════════════════════════════════════
  /* `_retired` held the per-beat `medW`, which `delineate` no longer takes. The place stays, so that
     `opts` keeps its position for each caller. */
  function qtcTrend(int16, fs, refIdx, rr, sqi, types, winMin, _retired, opts) {
    const _blank = _blankSpans(opts && opts.blankSpans);
    const _refused = opts && Array.isArray(opts.refused) ? opts.refused : [];
    const at = (sec) => _minuteOf(sec * fs, fs, refIdx, opts && opts.times);
    winMin = winMin || 15;
    const n = refIdx.length;
    if (n < 60) return null;
    const tSec = (k) => refIdx[k] / fs;
    const t0 = tSec(0),
      tN = tSec(n - 1),
      span = tN - t0;
    if (span < winMin * 60 * 1.5) return null; // need ≥~1.5 windows to be a trend
    const winSec = winMin * 60,
      out = [];
    let k0 = 0;
    for (let w0 = t0; w0 < tN; w0 += winSec) {
      const w1 = w0 + winSec;
      while (k0 < n && tSec(k0) < w0) k0++;
      const idxs = [];
      for (let k = k0; k < n && tSec(k) < w1; k++) idxs.push(k);
      /* ∅ F2 — A WINDOW THAT MEETS A BLANKING RUN REFUSES, AND IT SAYS SO. The template below
         reads the samples of 40 or more beats, so one blanked stretch inside the window delineates
         a QT the device never recorded. Dropping the window silently left a trend whose gap a
         reader took for a quiet hour. The reason is the one the epoch engine already publishes.
         This test comes before the beat count, because a long run also takes the beats away.
         The end of the record cuts the last window, and a cut window with few beats is no refusal. */
      const _ws0 = Math.round(w0 * fs);
      const _wl = Math.round(w1 * fs) - _ws0;
      const _hit = idxs.length >= 40 || w1 <= tN ? _blank.find((b) => _runHit([b], _ws0, _wl)) : null;
      if (_hit) {
        _refused.push({ tMin: at(w0), nBeats: idxs.length, reason: _hit.reason || 'blanking-run' });
        continue;
      }
      if (idxs.length >= 40) {
        const mb = medianBeatFrom(int16, fs, refIdx, rr, sqi, types, idxs, _blank);
        const d = delineate(mb);
        // each window with no QT gives its reason. `nBeats` is the used beats, or all of them with no template
        if (d.qtReason) _refused.push({ tMin: at(w0), nBeats: mb.valid ? mb.nUsed : idxs.length, reason: d.qtReason });
        if (d.valid && d.qtcBazett != null) {
          out.push({ tMin: at(w0), qtc: d.qtcBazett, qtcFridericia: d.qtcFrid, qt: d.qt, qrsDur: d.qrsDur, qrsSaturated: !!d.qrsSaturated, nBeats: mb.nUsed });
        }
      } else if (w1 <= tN) {
        _refused.push({ tMin: at(w0), nBeats: idxs.length, reason: 'too-few-beats' });
      }
    }
    if (out.length < 2) return null;
    // Delineation-stability guard: a per-window QTc that jumps far from the robust
    // trend median is a T-end / QRS-saturation delineation artifact (lead-vector flip),
    // NOT a physiological repolarisation change — flag it so a spurious "QTc cliff"
    // isn't read as a hypoglycemia signal. Values are kept; windows are only annotated.
    //
    // This median is only trustworthy because `delineate` now WITHHOLDS a window-edge-
    // pinned QTc (qtSaturated → qtcBazett null → the window never reaches `out`). While
    // those windows were admitted they could form the MAJORITY, making the median itself
    // the pinned value — so the windows exceeding 60 ms were the CORRECTLY delineated
    // ones, and the export told consumers to discard exactly those. Do not re-admit a
    // saturated window here without also making this reference robust to it.
    if (out.length >= 3) {
      const _qs = out
        .map((w) => w.qtc)
        .slice()
        .sort((a, b) => a - b);
      const _mid = _qs.length >> 1,
        _med = _qs.length % 2 ? _qs[_mid] : (_qs[_mid - 1] + _qs[_mid]) / 2;
      for (const w of out) w.unstable = Math.abs(w.qtc - _med) > 60;
    }
    return out;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  T-WAVE ALTERNANS  (MMA — Modified Moving Average, Nearing/Verrier)
  //  Beat-to-beat ABAB alternation of the ST-T complex amplitude (µV). Two running
  //  averaged templates (odd / even beats) updated with a capped step.
  //  RR-matched normal beats only. Single lead, experimental, no limit and no verdict.
  //  THE TURN FOLLOWS THE HEART, NOT THE LIST (rulings #25199, #25222). At each used beat the turn moves
  //  by the beats that fit in the time since the last used beat. That time is the sum of the intervals,
  //  and never a difference of `refIdx`: the index counts samples, so it leaves out the time of samples
  //  that the strap lost. An absent interval in the sum loses the turn. A turn that moves by one on each used beat
  //  swaps the two templates at each ectopic beat; a turn on the list index swaps them at each beat
  //  that the detector did not find. Either way a true 60 µV read as 6 to 15.
  //  A used beat can be 15 % from the median RR, so the count is certain up to 3 beats. Above that the
  //  turn is lost and both templates start again.
  //  THE FIGURE IS READ IN WINDOWS (ruling #25780). The templates forget a beat after about 16 beats, so
  //  their last difference describes the end of the record and not the night. Each stretch with a known
  //  turn is cut into windows of 128 used beats; a rest under 40 beats joins the window before it. A
  //  window gives the largest value over the ST-T samples of the MEAN odd − even difference. The mean
  //  runs over each beat of the window.
  //  THE CONTROL reads the same beats in the turn A, A, B, B, which cannot hold an alternans. So it is
  //  the figure that noise alone gives on this record, with no limit from outside.
  // ════════════════════════════════════════════════════════════════════════
  /* ∅ A1 — the alternans templates read the ST-T samples of each beat, so they take the blanking
     runs for the reason `medianBeat` does. The parameter sits last and optional.
     @param {{first:number,n:number}[]} [blankSpans] */
  const TWA_MIN_BEATS = 40; // used beats that one window needs
  const TWA_WIN_BEATS = 128; // used beats of one window
  const TWA_HALF_MIN = 16; // used beats that each template of a window needs
  const TWA_CAP = 32; // µV step cap (classic MMA)
  const TWA_MAX_COUNT = 3; // beats since the last used beat, above which the count is not certain
  /* One window: `beats` holds the ST-T samples and the turn of each used beat. `half` gives 0 or 1 for
     a turn. The answer is in µV. It is null when one of the two templates has too few beats: a train
     that loses each second beat holds one turn only. Each template starts from the median, sample by
     sample, of its own beats in the window (ruling #25811), so a steady alternans of any size is read in
     full and a few bad beats do not move the start. The step cap then follows a large alternans that
     fills less than half of the window slowly, so that one reads too low. */
  function _twaWindow(beats, half) {
    const L = beats[0].vec.length,
      own = [0, 1].map((h) => beats.filter((b) => half(b.turn) === h)),
      sum = new Float64Array(L);
    if (own.some((o) => o.length < TWA_HALF_MIN)) return null;
    const T = own.map((o) => Array.from({ length: L }, (_, j) => /** @type {number} */ (median(o.map((b) => b.vec[j])))));
    for (const b of beats) {
      const cur = T[half(b.turn)];
      for (let j = 0; j < L; j++) {
        cur[j] += Math.max(-TWA_CAP, Math.min(TWA_CAP, b.vec[j] - cur[j])) / 8;
        sum[j] += T[1][j] - T[0][j];
      }
    }
    let top = 0;
    for (let j = 0; j < L; j++) top = Math.max(top, Math.abs(sum[j] / beats.length));
    return top;
  }
  function tWaveAlternans(int16, fs, refIdx, rr, sqi, types, blankSpans, times) {
    const _blank = _blankSpans(blankSpans);
    let nBlanked = 0;
    const n = refIdx.length;
    if (n < 60) return null;
    const pre = Math.round(0.03 * fs);
    const js = Math.round(0.08 * fs),
      je = Math.round(0.4 * fs),
      L = je - js; // ST-T window after R
    if (L < 4) return null;
    const medRR = median(Array.from(rr).filter((v) => v >= 300 && v <= 2000));
    // §∅ A2 — the RR match below is the whole beat-selection rule, so no median is no selection
    if (medRR == null) return null;
    let turn = 0,
      since = 0, // ms since the last used beat
      known = true, // each interval of that sum is present
      nUsed = 0,
      oneTurn = false, // a window was dropped because one template had too few beats
      beats = [];
    const wins = [];
    const close = (count) => {
      const part = beats.slice(0, count);
      beats = beats.slice(count);
      const uv = _twaWindow(part, (t) => t % 2),
        controlUv = _twaWindow(part, (t) => (t >> 1) % 2);
      if (uv == null || controlUv == null) oneTurn = true;
      else wins.push({ uv, controlUv, nBeats: part.length, tMin: _minuteOf(part[0].i, fs, refIdx, times) });
    };
    for (let k = 2; k < n - 2; k++) {
      if (rr[k] > 0) since += rr[k];
      else known = false;
      if (sqi[k] < 0.6 || types[k] !== 'N') continue;
      // exclude RR-driven T changes; an absent interval matches nothing, so its beat stays out too
      if (!(rr[k] >= 0.85 * medRR && rr[k] <= 1.15 * medRR)) continue;
      const i = Math.round(refIdx[k]);
      if (i + je >= int16.length || i - pre < 0) continue;
      /* ∅ A1 — the beat's whole ST-T window, baseline samples included. A run inside it would reach
         both running templates of its window. */
      if (_runHit(_blank, i - pre, pre + je + 1)) {
        nBlanked++;
        continue;
      }
      const base = /** @type {number} */ (median([int16[i - pre], int16[i - pre + 1], int16[i - pre + 2]]));
      const vec = new Float64Array(L);
      for (let j = 0; j < L; j++) vec[j] = int16[i + js + j] - base;
      if (nUsed) {
        const count = Math.max(1, Math.round(since / medRR));
        turn += count;
        if (!known || count > TWA_MAX_COUNT) {
          if (beats.length >= TWA_MIN_BEATS) close(beats.length);
          beats = [];
        }
      }
      since = 0;
      known = true;
      nUsed++;
      beats.push({ vec, turn, i });
      // the rest of 40 beats stays, so the last window of a stretch is never too short
      if (beats.length >= TWA_WIN_BEATS + TWA_MIN_BEATS) close(TWA_WIN_BEATS);
    }
    if (beats.length >= TWA_MIN_BEATS) close(beats.length);
    const method = 'MMA (modified moving average, ST-T window), mean odd-even difference of each window';
    const out = { uv: null, controlUv: null, nWindows: wins.length, nBeats: null, max: null, controlMaxUv: null, beatsBlanked: nBlanked, method };
    if (!wins.length) return { ...out, reason: nUsed < TWA_MIN_BEATS ? 'too-few-beats' : oneTurn ? 'beats-of-one-turn-only' : 'no-stretch-with-a-known-turn' };
    const mid = (key) => Math.round(/** @type {number} */ (median(wins.map((w) => w[key]))));
    const top = wins.reduce((a, w) => (w.uv > a.uv ? w : a));
    return {
      ...out,
      uv: mid('uv'),
      controlUv: mid('controlUv'),
      nBeats: mid('nBeats'), // the beats of one window (the median), and not of the night
      max: { uv: Math.round(top.uv), tMin: top.tMin, nBeats: top.nBeats },
      controlMaxUv: Math.round(Math.max(...wins.map((w) => w.controlUv)))
    };
  }
  function delineate(mb) {
    if (!mb || !mb.valid || !mb.beat) {
      return {
        valid: false,
        baseline: null,
        qrsDur: null,
        qrsSaturated: false,
        tPresent: false, // never searched — no median beat to delineate
        qtReason: 'no-median-beat',
        prSaturated: false, // never searched — no median beat to delineate
        qt: null,
        qtcBazett: null,
        qtcFrid: null,
        pr: null,
        st: null,
        Ramp: null,
        Tamp: null,
        Pamp: null,
        pPresent: false,
        marks: null
      };
    }
    const { beat, pre, fs } = mb;
    const ms = (s) => (s / fs) * 1000;
    const R = pre;
    // the slice holds at least one sample, so the baseline measures something
    const B = /** @type {number} */ (mean(beat.slice(0, Math.max(1, Math.round(0.05 * fs))))); // baseline (early window)
    const Ramp = beat[R] - B;
    const qrsPk = Math.abs(Ramp);
    /* THE QRS EDGES ARE THE FIRST QUIET STRETCH ON EACH SIDE OF THE COMPLEX, READ FROM THE SLOPE.
       Two older rules stood here, and both read ONE LOBE. The walk stopped at two samples near the
       baseline, and a steep zero crossing between R and S gives two such samples at 130 Hz. A walk
       that disagreed was then anchored onto the per-beat `medW` of `classifyBeats`. That number is
       the width of one lobe of the BAND-PASSED beat, about half of the true width, and QT started
       from the same late onset. A complex is steep from its onset to its end, across each crossing
       and each turn, so an edge is a stretch of 30 ms in which no slope reaches 5 % of the
       steepest one. The slope holds no baseline, so an ST shift cannot move an edge.
       On made-up complexes of 60 to 160 ms at 130 Hz, the width reads within 2 samples. */
    const qWin = Math.round(0.12 * fs);
    const hold = Math.max(1, Math.round(0.03 * fs));
    const nearR = Math.round(0.06 * fs);
    /** @param {number} i */
    const slope = (i) => (i < 1 || i > beat.length - 2 ? 0 : Math.abs(beat[i + 1] - beat[i - 1]) / 2);
    let steepest = 0;
    for (let i = R - nearR; i <= R + nearR; i++) steepest = Math.max(steepest, slope(i));
    const quiet = 0.05 * steepest;
    /** @param {number} i @param {number} dir */
    const holds = (i, dir) => {
      for (let j = 0; j < hold; j++) if (slope(i + dir * j) >= quiet) return false;
      return true;
    };
    /* The slope of a line through the samples at most 16 ms away. One sample of noise cannot move it, so
       a wave edge is read from this slope and not from one difference. Null outside the beat. */
    const half = Math.max(1, Math.round(0.016 * fs));
    const tilt = (i) => {
      if (i - half < 0 || i + half >= beat.length) return null;
      let num = 0,
        den = 0;
      for (let k = -half; k <= half; k++) {
        num += k * beat[i + k];
        den += k * k;
      }
      return num / den;
    };
    /* The edge of a P or T wave: go from its peak in the direction `dir` to the steepest fall, then on
       to the first sample whose slope is under `share` of that fall. An edge that does not occur before
       the limit is null, and never the limit itself. */
    const waveEdge = (pk, sign, dir, reach, share) => {
      let fall = 0,
        at = pk;
      for (let i = pk, n = 0; n <= reach; i += dir, n++) {
        const s = tilt(i);
        if (s == null) break;
        if (-s * dir * sign > fall) {
          fall = -s * dir * sign;
          at = i;
        }
      }
      if (!(fall > 0)) return null;
      for (let i = at; ; i += dir) {
        const s = tilt(i);
        if (s == null) return null;
        if (-s * dir * sign < share * fall) return i;
      }
    };
    let Qon = Math.max(1, R - qWin),
      qHit = false;
    for (let i = R - 1; i >= Math.max(hold, R - qWin); i--) {
      if (holds(i, -1)) {
        Qon = i; // the last sample that still belongs to the quiet stretch
        qHit = true;
        break;
      }
    }
    let Joff = Math.min(beat.length - 2, R + qWin),
      jHit = false;
    for (let i = R + 1; i <= Math.min(beat.length - 1 - hold, R + qWin); i++) {
      if (holds(i, 1)) {
        Joff = i; // the first sample of the quiet stretch
        jHit = true;
        break;
      }
    }
    // An edge that no stretch confirms is the edge of the WINDOW, so neither width nor QT has a start.
    const qrsSaturated = !qHit || !jHit;
    const qrsDur = ms(Joff - Qon);
    if (qrsSaturated || qrsDur < 20 || qrsDur > 220) {
      // an edge not found, degenerate (flat) or implausible → withhold all intervals
      return {
        valid: false,
        baseline: +B.toFixed(0),
        qrsDur: null,
        qrsSaturated: qrsSaturated,
        qtSaturated: null, // never assessed — we withhold before reaching T-end delineation
        tPresent: null, // never assessed — the T window is never searched
        qtReason: qrsSaturated ? 'qrs-edge-not-found' : 'qrs-implausible',
        prSaturated: null, // never assessed — we withhold before reaching the P window
        qt: null,
        qtcBazett: null,
        qtcFrid: null,
        pr: null,
        st: null,
        Ramp: +Ramp.toFixed(0),
        Tamp: null,
        Pamp: null,
        pPresent: false,
        marks: null
      };
    }

    /* T-wave — search [J+80ms, J+400ms]; peak = max |dev|. The search began at J+40 ms, and an ST
       segment that still bends there was then taken as the T peak. */
    const ts = Math.min(beat.length - 2, Joff + Math.round(0.08 * fs)),
      te = Math.min(beat.length - 2, Joff + Math.round(0.4 * fs));
    let Tpk = ts,
      Tdev = 0;
    for (let i = ts; i <= te; i++) {
      const d = Math.abs(beat[i] - B);
      if (d > Tdev) {
        Tdev = d;
        Tpk = i;
      }
    }
    const Tamp = beat[Tpk] - B;
    /* ∅ — THE T SEARCH ALWAYS RETURNS A PEAK, SO A FLAT ST-T PUBLISHED A QT.
       The loop above takes the largest absolute deviation from baseline inside a fixed window, so a
       dead or saturated repolarisation stretch still yields a `Tpk` and a `Tamp` of a few µV.
       `qtSaturated` asks about the END of the wave and never about the WAVE itself, so a median beat
       with no T wave published a QT and a Bazett QTc, and the tile graded it `ok` under 450 ms.
       The P path beside this one already carries the test this one lacked: `pPresent` holds the
       amplitude against a floor and against a share of the QRS peak. T gets the same two halves.
       The floor is the median beat's OWN baseline noise, over the same early window the baseline
       came from, so no outside number enters here: a deviation under 3 sd of that noise is noise.
       The share is the 4 % the P test uses. A T wave stands taller than a P wave, so the P share is
       a FLOOR for T and not a threshold tuned to any corpus. */
    const _bN = Math.round(0.05 * fs);
    let _bVar = 0;
    for (let i = 0; i < _bN; i++) _bVar += (beat[i] - B) * (beat[i] - B);
    const bNoise = Math.sqrt(_bVar / Math.max(1, _bN));
    const tPresent = Math.abs(Tamp) > 3 * bNoise && Math.abs(Tamp) > 0.04 * qrsPk;
    /* T END. The rule was the tangent at the steepest point of the fall. A tangent ends before the foot
       of the wave, and one sample of noise makes it steeper, so it read short. The end is now the point
       where the slope has died down to a fifth of the steepest fall (`waveEdge`).
       A T wave can have two parts of opposite sign. The end of the first part is not the end of the
       wave. A second part counts when it peaks within 140 ms, stands above 30 % of the first part, and
       clears the same noise floor that `tPresent` uses.
       An end that no sample confirms is null, so QT can never read the window edge. */
    const tReach = Math.round(0.2 * fs);
    const tSign = Tamp < 0 ? -1 : 1;
    let tEnd = Tpk >= te ? null : waveEdge(Tpk, tSign, 1, tReach, 0.2);
    if (tEnd != null) {
      const last = Math.min(beat.length - 2, tEnd + Math.round(0.14 * fs));
      let next = -1,
        dev = Math.max(0.3 * Math.abs(Tamp), 3 * bNoise);
      for (let i = tEnd; i <= last; i++) {
        const d = -(beat[i] - B) * tSign;
        if (d > dev) {
          dev = d;
          next = i;
        }
      }
      if (next > 0 && next < last) tEnd = waveEdge(next, -tSign, 1, tReach, 0.2);
    }
    const qtSaturated = tEnd == null; // no T end before the edge of the window
    // One named reason for every withheld QT, so each explaining surface prints the same cause.
    const qtReason = qtSaturated ? 't-end-saturated' : tPresent ? null : 't-wave-absent';
    const qt = tEnd == null ? null : ms(tEnd - Qon);
    const rrS = mb.medRR / 1000;
    const qtcB = qt != null && rrS > 0 ? qt / Math.sqrt(rrS) : null; // Bazett
    const qtcF = qt != null && rrS > 0 ? qt / Math.cbrt(rrS) : null; // Fridericia

    /* P-wave — search [R-280ms, QRS start - 20ms]; peak = max distance from the chord between the two
       ends of that window. The distance from the early baseline made a slow drift before the complex
       the "P peak", and a fixed right end let a wide complex lend its own start to the P wave. */
    const ps = Math.max(1, R - Math.round(0.28 * fs)),
      pe = Math.max(ps + 1, Qon - Math.round(0.02 * fs));
    const chord = (i) => beat[ps] + ((beat[pe] - beat[ps]) * (i - ps)) / (pe - ps);
    let Ppk = ps,
      Pdev = 0;
    for (let i = ps; i <= pe; i++) {
      const d = Math.abs(beat[i] - chord(i));
      if (d > Pdev) {
        Pdev = d;
        Ppk = i;
      }
    }
    const Pamp = beat[Ppk] - chord(Ppk);
    // P start: the same edge rule as the T end, to the left, at 30 % of the steepest rise.
    // A peak on the left end of the window is a slope that enters it, so it has no start here.
    const pOn = Ppk <= ps + half ? null : waveEdge(Ppk, Pamp < 0 ? -1 : 1, -1, Ppk - ps + Math.round(0.04 * fs), 0.3);
    const pr = pOn == null ? null : ms(Qon - pOn);

    const pPresent = Math.abs(Pamp) > 18 && Math.abs(Pamp) > 0.04 * qrsPk; // P detectable?
    /* ∅ — a P start that no sample confirms is null, and never the edge of the search window: that edge
       gives a PR of about 231 ms, which looks real. `pPresent` tests the height of the wave only. The
       flag is false when no P is there, because then there is no start to refuse. */
    const prSaturated = pPresent && pOn == null;

    // ST level at J+60 ms (µV vs baseline)
    const stI = Math.min(beat.length - 1, Joff + Math.round(0.06 * fs));
    const st = beat[stI] - B;

    return {
      valid: true,
      baseline: +B.toFixed(0),
      qrsDur: +qrsDur.toFixed(0),
      qrsSaturated: qrsSaturated,
      qtSaturated: qtSaturated,
      tPresent, // did the T clear the beat's own noise and the P-wave share of the QRS peak?
      qtReason, // why QT and QTc read null, and null when they stand
      prSaturated: prSaturated, // the P-onset walk reached the window edge — PR withheld
      qt: qtReason != null ? null : +qt.toFixed(0),
      qtcBazett: qtReason != null || qtcB == null ? null : +qtcB.toFixed(0),
      qtcFrid: qtReason != null || qtcF == null ? null : +qtcF.toFixed(0),
      pr: pPresent && !prSaturated ? +pr.toFixed(0) : null,
      st: +st.toFixed(0),
      Ramp: +Ramp.toFixed(0),
      Tamp: +Tamp.toFixed(0),
      Pamp: +Pamp.toFixed(0),
      pPresent,
      marks: { Pon: pOn, Ppk, Qon, R, Joff, Tpk, Tend: tEnd, B } // an edge that was not found is null
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  AF SCREEN — RR irregularity with the ectopic intervals taken out, read over
  //  neighbour windows of 32 intervals. SCREEN ONLY (P-wave weak @130 Hz).
  // ════════════════════════════════════════════════════════════════════════
  /* The rule and its five constants are frozen. A stamped pre-statement fixed the family of rules before
     the fit, and one blind read on a set with rhythm annotations met all four stated gates. A change
     here makes a different rule, and that rule needs a new test set (PROVENANCE: house composite).
       clean   an early beat changes the interval before it and the one after it, so interval j is out
               when beat j or beat j-1 is typed S or V. A `U` beat is not described, and that is no
               evidence of ectopy, so it stays in.
       context each feature is the mean over 5 windows with this one in the centre. The context stops
               at a window that holds a dropout.
       flag    mean CV above 0.08, and mean ΔRR entropy above 0.74.
       share   no flag when V beats are half or more of the KNOWN beats. Fewer than 8 known beats give
               no share, and an absent share does not stop a flag. */
  const AF_W = 32;
  const AF_RULE = Object.freeze({ context: 5, cv: 0.08, entropy: 0.74, vShare: 0.5, minChanges: 12, minKnown: 8, minUsable: 20 });

  /* The CV and the ΔRR entropy of one window after the clean step, or null below 12 interval changes.
     A change counts only between two kept intervals that are neighbours in time. */
  function afFeatures(rr, usable, types, s) {
    const ectopic = (j) => j >= 0 && (types[j] === 'S' || types[j] === 'V');
    const kept = [];
    for (let j = s; j < s + AF_W; j++) if (usable(j) && !ectopic(j) && !ectopic(j - 1)) kept.push(j);
    const bins = {};
    let changes = 0;
    for (let i = 1; i < kept.length; i++) {
      if (kept[i] !== kept[i - 1] + 1) continue;
      const b = Math.round((rr[kept[i]] - rr[kept[i - 1]]) / 25);
      bins[b] = (bins[b] || 0) + 1; // absence-ok: the first count of a histogram bin starts at 0
      changes++;
    }
    if (changes < AF_RULE.minChanges) return null;
    const x = kept.map((j) => rr[j]);
    // `changes >= 12` above, so both helpers measure something
    const m = /** @type {number} */ (mean(x)),
      sd = /** @type {number} */ (std(x));
    let H = 0;
    Object.values(bins).forEach((c) => {
      const p = c / changes;
      H -= p * Math.log(p);
    });
    return { cv: sd / m, entropy: H / Math.log(changes) };
  }

  /* One entry per 32-interval window: `state` is `scored`, `gap` (a dropout runs through it) or `sparse`
     (fewer than 20 usable beats). `own` holds the features of the window, `context` the means that the
     rule reads, and either is null when it has no measured part. */
  function afWindows(rr, sqi, types, spansGap) {
    const n = rr.length,
      wins = [];
    if (n < AF_W + 2) return wins;
    const usable = (j) => sqi[j] >= 0.4 && rr[j] >= 300 && rr[j] <= 2000;
    for (let s = 0; s + AF_W <= n; s += AF_W) {
      let gap = false,
        used = 0,
        known = 0,
        v = 0;
      for (let j = s; j < s + AF_W; j++) {
        if (spansGap && spansGap[j]) gap = true;
        if (!usable(j)) continue;
        used++;
        if (types[j] !== 'U') known++;
        if (types[j] === 'V') v++;
      }
      wins.push({
        s,
        state: gap ? 'gap' : used < AF_RULE.minUsable ? 'sparse' : 'scored',
        own: gap ? null : afFeatures(rr, usable, types, s),
        context: null,
        vShare: known < AF_RULE.minKnown ? null : v / known,
        flagged: false
      });
    }
    const half = (AF_RULE.context - 1) / 2;
    wins.forEach((w, i) => {
      if (w.state !== 'scored') return;
      let cv = 0,
        entropy = 0,
        read = 0;
      const add = (o) => {
        if (!o) return;
        cv += o.cv;
        entropy += o.entropy;
        read++;
      };
      add(w.own);
      for (const d of [-1, 1])
        for (let k = 1; k <= half; k++) {
          const near = wins[i + d * k];
          if (!near || near.state === 'gap') break;
          add(near.own);
        }
      if (!read) return;
      w.context = { cv: cv / read, entropy: entropy / read };
      w.flagged = w.context.cv > AF_RULE.cv && w.context.entropy > AF_RULE.entropy && (w.vShare == null || w.vShare < AF_RULE.vShare);
    });
    return wins;
  }

  /* §∅ — `spansGap` is the kept-frame mask `buildNN` already builds: 1 where interval k straddles a
     >GAP_S dropout, and rr-aligned, so `spansGap[j]` describes `rr[j]`. A 32-beat window that holds
     one of those intervals is not one continuous stretch of signal, and the owner ruling of
     2026-09-17 refuses such a window rather than annotating it: the ΔRR entropy and the CV of that
     window read a multi-second absence as a heartbeat, which is the irregularity the screen hunts
     for. `detectCVHR` and `epochEngine` already take the same mask. It is OPTIONAL and LAST, so an
     existing caller keeps working (§🧪); without it this function scores every window, as before. */
  function afScreen(rr, sqi, types, spansGap) {
    const wins = afWindows(rr, sqi, types, spansGap);
    const scored = wins.filter((w) => w.state === 'scored'),
      read = scored.filter((w) => w.context);
    const windowsSpanningGap = spansGap ? wins.filter((w) => w.state === 'gap').length : null;
    /* A scored window with no feature in its whole context is not flagged, and it stays in the
       denominator, as in the blind read. The count travels beside the share. */
    const windowsNoFeature = scored.length ? scored.length - read.length : null;
    /* The share is over the scored windows, so the two counts travel with it. No source gives a smallest
       share of the night, so none is set here (ruling #25780). */
    const cover = { windowsScored: scored.length, windowsTotal: wins.length };
    /* §∅ — A SCREEN THAT NEVER RAN IS NOT A NEGATIVE SCREEN. `total` counts the windows that had
       enough usable beats to score; when it is 0 — every window too sparse or too noisy — the three
       metrics fell to 0, `suspiciousPct >= 8` was false, and the function published **'no-af'**: a
       clinical all-clear derived from zero evidence, rendered as "Clear" with an `ok` severity.
       The vocabulary for this already exists in this very function: the `n < W + 2` guard at the top
       returns `'insufficient'`, and BOTH consumers already map it — `'—'` for the value and
       `neutral` for the colour. Two ways of having nothing to screen, one of them answered
       correctly. This is the same shape as `computeSpO2Percentiles` vs `computeODI1` (#2961): a
       precondition handled twice, differently.
       The metrics go null with it. `0 % irregular` is a measurement claim about windows that were
       never scored, and `suspiciousPct` is rendered directly into the UI. */
    /* The same holds when windows had usable beats and no context gave a feature: nothing was read. */
    if (!read.length) return { suspiciousPct: null, irregIndex: null, shannon: null, verdict: 'insufficient', ...cover, windowsSpanningGap, windowsNoFeature };
    const suspiciousPct = +((scored.filter((w) => w.flagged).length / scored.length) * 100).toFixed(1);
    // the two printed statistics are the means of what the rule read
    const avg = (k) => +(/** @type {number} */ (mean(read.map((w) => w.context[k]))).toFixed(3));
    let verdict;
    if (suspiciousPct >= 30) verdict = 'possible-af';
    else if (suspiciousPct >= 8) verdict = 'occasional-irregular';
    else verdict = 'no-af';
    return { suspiciousPct, irregIndex: avg('cv'), shannon: avg('entropy'), verdict, ...cover, windowsSpanningGap, windowsNoFeature };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ORCHESTRATOR
  // ════════════════════════════════════════════════════════════════════════
  function analyze(int16, bp, fs, refIdx, rr, sqi, spansGap, opts) {
    const rrArr = Array.isArray(rr) ? rr : Array.from(rr);
    /* ∅ F2, and A1 (Tern batch 255) — the blanking runs reach every morphology road that reads
       samples: `classifyBeats`, `medianBeat`, `medianBeatFrom` through `qtcTrend`, and
       `tWaveAlternans`. Two of those five took no spans while this comment claimed all five, so the
       beat burdens and the alternans flag could rest on samples the box never wrote. `opts` is last
       and optional, so a caller that holds no sidecar keeps today's bytes. */
    const _blank = _blankSpans(opts && opts.blankSpans);
    const _qtcRefused = [];
    /* The published beat types and burdens read the floor of 30 ms. The averaged beat, the QTc trend
       and the alternans read the types of the 10 ms floor, so that a person with a narrow QRS keeps
       the intervals. See the floor in `classifyBeats`. */
    const _sqT = opts && opts.sqiType ? opts.sqiType : undefined;
    const cls = classifyBeats(int16, bp, fs, refIdx, rrArr, sqi, _blank, 30, _sqT);
    const tmplTypes = classifyBeats(int16, bp, fs, refIdx, rrArr, sqi, _blank, 10, _sqT).types;
    const mb = medianBeat(int16, fs, refIdx, rrArr, sqi, tmplTypes, _blank);
    const del = delineate(mb);
    const af = afScreen(rrArr, sqi, cls.types, spansGap);
    let qtcTr = null,
      twa = null;
    try {
      qtcTr = qtcTrend(int16, fs, refIdx, rrArr, sqi, tmplTypes, 15, null, { blankSpans: _blank, refused: _qtcRefused, times: opts && opts.times });
    } catch {
      qtcTr = null;
    }
    try {
      twa = tWaveAlternans(int16, fs, refIdx, rrArr, sqi, tmplTypes, _blank, opts && opts.times);
    } catch {
      twa = null;
    }
    return { ...cls, medianBeat: mb, delin: del, af, qtcTrend: qtcTr, qtcTrendRefused: _qtcRefused, blankSpansSeen: _blank.length, twa };
  }

  global.ECGMorph = { analyze, classifyBeats, medianBeat, medianBeatFrom, delineate, afScreen, afWindows, qtcTrend, tWaveAlternans };
})(window);
