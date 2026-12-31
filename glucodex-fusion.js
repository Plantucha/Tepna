/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   GlucoDex · FUSION  (glucodex-fusion.js)
   ────────────────────────────────────────────────────────────────────────
   The compute part of the fusion with an ECGDex export: the slope, the ECG night, the hypo scope and
   `computeFusion`. The JSON button writes these results, so this file must be in the compute closure of
   `manifest-gate.js`. It stood in `glucodex-app.js`, which the closure leaves out, so an edit here moved
   an export and `computeHash` stayed (board #31099). Keep page code out of this file.
   Depends on GLUDSP alone. The sex behind the QTc limits comes in with the result (`r.profile`).
   ════════════════════════════════════════════════════════════════════════ */
import { GLUDSP } from './glucodex-dsp.js';

(function () {
  'use strict';
  const DSP = GLUDSP;

  /* A1 · THE SLOPE OF THE WINDOW SD, as `ecgdex-dsp.js` `hrvStability` computes it. The value has the
     name bσ(lnRMSSD) slope (Li & Kiyono 2026): the SD of ln RMSSD in each 30-minute window, then the
     trend of those SDs in ln units per hour. The fallback here fitted ln RMSSD itself against time,
     which is the trend of the LEVEL. A night whose level rose with a constant spread then printed a
     positive slope under this name, and the risk took it with weight 0.6. The level does not enter.
     The floors are the floors of the producer: 12 epochs, 3 epochs in a window, 3 windows. Below a
     floor the answer is null with its reason, so this route cannot give a slope that the producer
     refuses for the same epochs.
     `Number.isFinite` for the time (row 2026-09-28-…-admits-null): `isFinite(null)` is true, so a null
     minute offset entered the fit as minute 0. `tMin` comes from `ecgdex-dsp.js` as a number, so a
     string here is a malformed import and does not enter. */
  function lnRmssdSdSlope(epochs) {
    const refuse = (reason, nWindows) => ({ slope: /** @type {number|null} */ (null), nWindows, reason });
    const timed = (Array.isArray(epochs) ? epochs : []).filter((e) => e && Number.isFinite(e.tMin));
    if (timed.length < 12) return refuse('under-12-timed-epochs', null);
    const groups = [];
    let cur = [],
      wStart = timed[0].tMin;
    for (const e of timed) {
      if (e.tMin - wStart >= 30) {
        if (cur.length >= 3) groups.push({ tMin: wStart, epochs: cur });
        cur = [];
        wStart = e.tMin;
      }
      cur.push(e);
    }
    if (cur.length >= 3) groups.push({ tMin: wStart, epochs: cur });
    const xs = [],
      ys = [];
    for (const g of groups) {
      // an epoch with no RMSSD leaves the window; it is not a 0 in ln units
      const lnR = g.epochs
        .map((e) => e.rmssd)
        .filter((v) => typeof v === 'number' && isFinite(v))
        .map((v) => Math.log(Math.max(1, v)));
      if (lnR.length < 3) continue;
      const m = lnR.reduce((a, b) => a + b, 0) / lnR.length;
      const sd = Math.sqrt(lnR.reduce((a, b) => a + (b - m) * (b - m), 0) / (lnR.length - 1)); // sample SD, as the producer
      xs.push(g.tMin / 60); // hours
      ys.push(sd);
    }
    if (xs.length < 3) return refuse('under-3-windows', xs.length);
    const n = xs.length,
      mx = xs.reduce((a, b) => a + b, 0) / n,
      my = ys.reduce((a, b) => a + b, 0) / n;
    let num = 0,
      den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) * (xs[i] - mx);
    }
    if (den === 0) return refuse('windows-at-one-time', n);
    return { slope: +(num / den).toFixed(4), nWindows: n, reason: /** @type {string|null} */ (null) };
  }
  /* A VALUE OF THE ECGDEX FILE IS A NUMBER, OR IT IS ABSENT (board #31079). The file comes from outside, and the
     card prints its values. `computeFusion` lists each field that holds something else in `notNumbers`. */
  const NOT_A_NUMBER = 'The ECGDex file holds no number here.';
  const SLOPE_WHY = {
    'not-a-number-in-file': NOT_A_NUMBER,
    'under-12-timed-epochs': 'under 12 epochs with a time',
    'under-3-windows': 'under three 30-minute windows',
    'windows-at-one-time': 'windows at one time'
  };

  /* §∅ (Tern batch 134 F1) — the ECG span, read from the export and never invented. `endEpochMs` is
     the clock position of the last sample; `durSec` (`durationSec` on the older shape) is the declared
     length, which bounds the end when the clock end is absent. The basis travels with the number, so a
     reader can tell a measured end from a derived one, and an absent span stays absent. */
  function ecgNightSpan(rec, startMs) {
    const none = { endMs: /** @type {number|null} */ (null), basis: /** @type {string|null} */ (null) };
    if (startMs == null || !rec) return none;
    const endClock = rec.endEpochMs;
    if (typeof endClock === 'number' && isFinite(endClock) && endClock >= startMs) return { endMs: endClock, basis: 'end-clock' };
    const durSec = rec.durSec != null ? rec.durSec : rec.durationSec;
    if (typeof durSec === 'number' && isFinite(durSec) && durSec > 0) return { endMs: startMs + durSec * 1000, basis: 'declared-duration' };
    return none;
  }

  /* §∅ (Tern batch 134 F2) — the nocturnal episodes that intersect the ECG span, with the count this
     scoping dropped. A refusal states WHY: no episode list at all, no ECG start, or no ECG span. An
     episode with no stamps cannot be placed either, so it is counted on its own line.
     (Tern #24048) — `coverage` is `DSP.spanCoverage` of the ECG span. A night with no measured cell holds
     no answer, so it refuses; a partly measured night keeps its count and carries the coverage.
     (Tern #24134) — an episode needs 15 min, so "none" over less measured glucose says nothing and refuses.
     An episode that was found stays: it is a measurement, and it can start before the ECG. */
  function ecgNightHypos(hypos, startMs, endMs, nullReason, coverage) {
    const refuse = (reason) => ({ hypos: /** @type {any[]|null} */ (null), nInEcgNight: null, nOutsideEcgNight: null, nUnstamped: null, coverage: coverage || null, reason });
    if (hypos == null) return refuse(nullReason || 'hypo-cadence-unmeasured');
    if (startMs == null) return refuse('ecg-start-absent');
    if (endMs == null) return refuse('ecg-span-unknown');
    if (coverage && coverage.night.spanMin === 0) return refuse('ecg-outside-night-hours');
    if (coverage && coverage.night.cells === 0) return refuse('no-glucose-on-ecg-night');
    const stamped = hypos.filter((h) => h && typeof h.startMs === 'number' && typeof h.endMs === 'number');
    const kept = stamped.filter((h) => h.endMs >= startMs && h.startMs <= endMs);
    if (coverage && !kept.length && coverage.night.measuredMin < 15) return refuse('ecg-night-glucose-under-15-min');
    return { hypos: kept, nInEcgNight: kept.length, nOutsideEcgNight: stamped.length - kept.length, nUnstamped: hypos.length - stamped.length, coverage: coverage || null, reason: null };
  }

  function computeFusion(r, json) {
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const notNumbers = /** @type {string[]} */ ([]);
    // an absent value stays as it is; a value that is not a finite number becomes null, and its name goes on the list
    const num = (name, v) => {
      if (v == null || Number.isFinite(v)) return v;
      notNumbers.push(name);
      return null;
    };
    // ── pull autonomic-risk inputs (priority order, defensive across schema versions) ──
    const hrvStab = json.hrvStability || null;
    const epochsIn = (json.timeseries && json.timeseries.epochs) || json.epochs || [];
    const epochs = (Array.isArray(epochsIn) ? epochsIn : []).filter((e) => e && typeof e === 'object');
    let slope = num('slope', hrvStab && hrvStab.sigma_lnRMSSD_slope) ?? null;
    let slopeRecomputed = false,
      slopeReason = /** @type {string|null} */ (null),
      slopeWindows = /** @type {number|null} */ (null);
    if (slope == null) {
      const s = lnRmssdSdSlope(epochs);
      slopeWindows = s.nWindows;
      if (s.slope != null) {
        slope = s.slope;
        slopeRecomputed = true;
      } else slopeReason = notNumbers.includes('slope') ? 'not-a-number-in-file' : s.reason;
    }
    const surgeEsc = num('surge', json.apnea && json.apnea.surgeEscalationPct) ?? null;
    /* `couplingStrength` is not read, in no export of any age. Its weights had no source, and a record with no link
       added a high risk from chance alone (#29537, Tern #29580 point 5). */
    const cvhrIdx = json.apnea ? num('cvhr', json.apnea.cvhrIndex) : null;
    const ecgStartMs = num('start', json.recording && json.recording.startEpochMs) || num('start', json.t0Ms) || null;
    /* §∅ (Tern batch 134 F1) — a night verdict needs a SPAN, so the end is read here, beside the
       start, and every consumer below reads the same pair. `recording.endEpochMs` is the clock end the
       producer read from the file; `durSec` is the declared LENGTH, which places a lower bound on the
       end when the clock end is absent. With neither, the span is UNKNOWN: `null` and a named reason,
       never a span this page invented. */
    const ecgSpan = ecgNightSpan(json.recording, ecgStartMs);
    const ecgEndMs = ecgSpan.endMs,
      ecgSpanBasis = ecgSpan.basis;

    // ── ECG MORPHOLOGY (ECGDex 1.1+) — defensive across nestings ──
    const mInt = (json.morphology && json.morphology.intervals) || json.intervals || (json.nonlinear && json.nonlinear.intervals) || null;
    const qtcB = mInt ? num('qtc', mInt.qtcBazett) : null,
      qtcF = mInt ? num('qtc', mInt.qtcFridericia) : null;
    const qtc = qtcB ?? qtcF ?? null;
    const qtcMethod = qtcB != null ? 'Bazett' : qtcF != null ? 'Fridericia' : null;
    const prInt = mInt ? num('pr', mInt.pr) : null,
      qrsDur = mInt ? num('qrs', mInt.qrsDur) : null,
      stLevel = mInt ? num('st', mInt.stLevel) : null;
    const sex = (r.profile && r.profile.sex) || 'M';
    /* §∅ (task 32) — `resolve('sex')` files an unentered sex under origin 'pop', so the sex-specific
       QTc bound was published as though the user had stated the sex it depends on. The identity
       stays the engine's labelled prior (ECG/Ppg read it the same way); the surfaces that print the
       bound say when it was assumed, and an unknown sex keeps the STRICTER male bound so a real
       prolongation is over-flagged rather than silently cleared. */
    // QTc prolongation thresholds (consensus): >450 M / >460 F borderline, >470/>480 prolonged.
    const qtcBorderline = sex === 'F' ? 460 : 450,
      qtcLong = sex === 'F' ? 480 : 470;
    const qtcProlonged = qtc != null && qtc > qtcBorderline;

    // ── HYPOGLYCEMIA ⟷ QTc fusion (the clinically real glucose×morphology link) ──
    //   Nocturnal hypoglycemia prolongs QTc (sympathoadrenal surge + hypokalemia) and is
    //   implicated in the "dead-in-bed" arrhythmia. GlucoDex sees the hypos; ECGDex now
    //   exports QTc. The same-night coincidence is a cross-node signal neither sees alone.
    /* §∅ (Tern batch 134 F2) — the read took EVERY night low of the whole CGM record, so a low from
       a night 34 hours away raised the same-night hypo⟷QTc flag. The episodes are scoped to the ECG
       span first, the dropped count is published, and an unscopable span sends its own reason into the
       reader so the note never borrows the cadence refusal. */
    /* (Tern #24048) — counted once, and read by the hypo scope here and by the alignment verdict below. */
    const glucoseCoverage = DSP.spanCoverage(r.series, ecgStartMs, ecgEndMs);
    const hypoScope = ecgNightHypos(r.nocturnalHypo, ecgStartMs, ecgEndMs, r.nocturnalHypoReason, glucoseCoverage);
    const { nNocturnalHypo, minNightGlucose, hypoQtcRisk, hypoQtcReason, hypoQtcNote } = DSP.hypoQtcRead(hypoScope.hypos, qtc, qtcBorderline, qtcLong, sex, hypoScope);
    const morph = mInt
      ? {
          qtc,
          qtcMethod,
          qtcBorderline,
          qtcLong,
          qtcProlonged,
          pr: prInt,
          qrsDur,
          stLevel,
          pPresent: json.morphology && json.morphology.intervals ? json.morphology.intervals.pWaveResolved : null,
          hypoQtcRisk,
          hypoQtcReason,
          hypoQtcNote,
          hypoPartly: hypoScope.reason == null && glucoseCoverage && !glucoseCoverage.night.full ? glucoseCoverage.night.measuredMin + ' of ' + glucoseCoverage.night.spanMin + ' min covered' : null,
          nNocturnalHypo,
          minNightGlucose,
          nHyposOutsideEcgNight: hypoScope.nOutsideEcgNight,
          nHyposUnstamped: hypoScope.nUnstamped,
          hypoScopeReason: hypoScope.reason,
          hypoScopeBasis: hypoScope.reason == null ? ecgSpanBasis : null
        }
      : null;

    // ── NOCTURNAL QTc TREND ⟷ overnight glucose (ECGDex 1.2+ forward-compat) ──
    //   ECGDex doesn't yet export a per-epoch QTc series — only a summary median beat.
    //   When it does (morphology.qtcTrend[] / timeseries.epochs[].qtc), line each QTc
    //   point up against GlucoDex's measured glucose at that wall-clock and correlate:
    //   a rising QTc that tracks falling glucose is the beat-level hypo⟷repolarisation link.
    if (morph) {
      const mo = json.morphology || {};
      let trend = Array.isArray(mo.qtcTrend) ? mo.qtcTrend : null;
      if (!trend && Array.isArray(epochs) && epochs.some((e) => e.qtc != null || e.qtcBazett != null))
        trend = epochs.filter((e) => e.qtc != null || e.qtcBazett != null).map((e) => ({ tMin: e.tMin, qtc: e.qtc != null ? e.qtc : e.qtcBazett }));
      // glucose at a wall-clock ms (nearest cleaned cell, skip warm-up)
      const gluAt = (ms) => {
        let best = null,
          bd = 1e9;
        const cad = r.series.cadence * 60000;
        const idx = Math.round((ms - r.series.gT[0]) / cad);
        for (let k = Math.max(0, idx - 2); k <= Math.min(r.series.N - 1, idx + 2); k++) {
          // …and skip a long gap, which is a drawn line, and a Low/High cell, which has no value
          if (r.series.gF[k] === r.series.FLAG.WARMUP || r.series.gF[k] === r.series.FLAG.GAP_LONG || !isFinite(r.series.gV[k])) continue;
          const d = Math.abs(r.series.gT[k] - ms);
          if (d < bd) {
            bd = d;
            best = r.series.gV[k];
          }
        }
        return bd <= cad * 3 ? best : null;
      };
      if (trend && trend.length >= 4 && ecgStartMs) {
        const qs = [],
          gs = [],
          pairs = [];
        for (const pt of trend) {
          /* ── A POINT WITH NO TIME HAS NO PLACE ON THE AXIS (§∅, residue 2026-09-24-…-tmin-sentinel) ──
             This read `ecgStartMs + (pt.tMin || 0) * 60000`, so a point whose `tMin` was absent or
             non-numeric was placed AT ECG START — where `gluAt` pairs it with whatever glucose happens to
             sit at t0 and pushes it into the QTc⟷glucose correlation as a real pair. Absence entering a
             correlation as the value 0 is §∅ at the axis rather than at the sample.
             ⚠️ `Number.isFinite`, NOT the bare `isFinite` used at :931, and that is the whole point:
             `isFinite(null)` is **true** and `isFinite([])` is **true** (both coerce to 0), so the loose
             form ADMITS two of the exact shapes this guard exists to reject and re-places them at t0.
             Measured 2026-09-28: null→0, []→0, "12"→720000 under the loose guard; `Number.isFinite`
             rejects all three. A guard must test the type it is about to use, not a coercion of it.
             `qtc` is checked the same way for the same reason: `pt.qtc != null` admits NaN, `[]` and a
             string, and `qs` feeds `DSP.pearson` directly — a non-number there is arithmetic on a shape,
             not a measurement.
             ⚠️ PREVENTIVE, and the PR says so: `trend` is read first from `json.morphology.qtcTrend`, a
             field ECGDex does not yet write (see the block comment above), so no shipped export reaches
             this today. The fallback path builds `tMin` from `ecgdex-dsp.js`'s `+(w0/60).toFixed(1)`,
             always finite. This closes the door before the producer exists rather than after it ships. */
          if (!pt || !Number.isFinite(pt.tMin) || !Number.isFinite(pt.qtc)) continue;
          const ms = ecgStartMs + pt.tMin * 60000;
          const g = gluAt(ms);
          if (g != null) {
            qs.push(pt.qtc);
            gs.push(g);
            pairs.push({ ms, qtc: pt.qtc, glu: Math.round(g) });
          }
        }
        if (qs.length >= 4) {
          morph.qtcTrend = {
            n: qs.length,
            r: DSP.pearson(gs, qs),
            pairs,
            qtcRange: [Math.min(...qs), Math.max(...qs)],
            note: 'Per-epoch QTc lined up against same-clock glucose. A negative r (QTc rises as glucose falls) is the beat-level hypoglycemia⟷repolarisation signature.'
          };
        }
      }
      /* T-wave alternans (µV), if exported. The figure alone (ruling #25187, F2): it is a largest
         difference of two averages, so noise only raises it, and 47 µV has no noise floor here. The
         export keeps the key `abnormal`, and null says that this node judges nothing. */
      const twa = num('twa', mo.twa != null ? mo.twa : mInt && mInt.twa) ?? null;
      if (twa != null)
        morph.twa = {
          uv: twa,
          controlUv: num('controlUv', mo.tWaveAlternans && mo.tWaveAlternans.controlUv) ?? null,
          abnormal: null,
          note: 'T-wave alternans from the ECGDex export, shown as it arrived. `controlUv` is the noise control from the same beats, and null says that the export holds none. The 47 µV limit of the clinical test has no noise floor for this figure, so GlucoDex does not judge it.'
        };
      morph.trendAvailable = !!morph.qtcTrend;
      morph.twaAvailable = twa != null;
    }

    // ── autonomic-risk scalar (slope weighted highest; others corroborate) ──
    const parts = [];
    const w = [];
    let slopeRisk = null;
    if (slope != null) {
      slopeRisk = clamp(0.5 + slope * 4, 0, 1);
      parts.push(slopeRisk);
      w.push(0.6);
    } // rising slope = instability
    let surgeRisk = null;
    if (surgeEsc != null) {
      surgeRisk = clamp(surgeEsc / 60, 0, 1);
      parts.push(surgeRisk);
      w.push(0.2);
    }
    const wsum = w.reduce((a, b) => a + b, 0) || 1;
    const autoRisk = parts.length ? +(parts.reduce((a, b, i) => a + b * w[i], 0) / wsum).toFixed(3) : null;

    // ── glycemic-variability scalar (measured by GlucoDex) ──
    const cvR = clamp((r.cv - 25) / 25, 0, 1),
      // ∅ `present` is three-state. null = no day held both windows, so there is no dawn term; false = measured, no rise = 0.
      dawnR = r.dawn.present == null ? null : clamp((r.dawn.present ? r.dawn.medianDelta : 0) / 60, 0, 1);
    /* ∅ `r.mage || 50` got BOTH kinds of zero wrong, and this score reaches the export, the
       IR band and a ganglior event's confidence.
         • UNCOMPUTED — `mage()` returns null for a record shorter than 4 turning points, and this
           same file renders that as '—' at L514/L702/L1388 while the export note says null means
           not computed. Here it silently became a mid-range 50.
         • NO EXCURSION — with no excursion above 1 SD, `mage()` once returned `round(sd, 0)`, which
           for a flat trace is 0. `0 || 50` then reported the LEAST variable trace possible as
           mid-range variability, inverting the metric it was standing in for. `mage()` now
           returns null there, because no excursion means no mean to take.
       An absent term is dropped and the remaining weights renormalise — over 0.65 without MAGE, 0.8
       without dawn, and CV alone without both. `autoRisk` above already has this shape. When every term
       is present the arithmetic is byte-identical. */
    const mageR = r.mage != null ? clamp((r.mage - 40) / 80, 0, 1) : null;
    let glyVar;
    if (dawnR != null) glyVar = mageR != null ? +(0.45 * cvR + 0.35 * mageR + 0.2 * dawnR).toFixed(3) : +((0.45 * cvR + 0.2 * dawnR) / 0.65).toFixed(3);
    else glyVar = mageR != null ? +((0.45 * cvR + 0.35 * mageR) / 0.8).toFixed(3) : +cvR.toFixed(3);

    // ── concordance: do autonomic instability & glycemic variability point the same way? ──
    const autoHigh = autoRisk != null && autoRisk >= 0.55;
    const glyHigh = glyVar >= 0.4;
    let concordance = autoRisk == null ? 'autonomic-input-missing' : autoHigh === glyHigh ? (autoHigh ? 'concordant-elevated' : 'concordant-low') : 'discordant';

    // ── night alignment honesty ──
    let nightOverlap = /** @type {boolean|null} */ (null),
      alignNote,
      alignReason = /** @type {string|null} */ (null),
      overlapMs = /** @type {number|null} */ (null);
    if (ecgStartMs) {
      /* §5 — NO local-clock midnight on this path. `new Date(ecgStartMs).setHours(0, 0, 0, 0)` stood
         here and was never read: on a floating `tMs` it means midnight in the VIEWER's zone, so the
         moment the next edit reached for it the "same calendar night?" verdict would differ by whole
         hours between two people opening one export, while the date printed below stays UTC. The
         overlap test needs no midnight — it bounds the CGM window against `ecgStartMs` in floating ms. */
      /* §∅ F1 — `gT[0] <= ecgStartMs + 24 h && gT[N-1] >= ecgStartMs − 12 h` was a 60-hour BAND, not an
         overlap: a CGM window that ENDS twelve hours before the ECG begins satisfies both halves, and
         the page printed "Aligned night" over two records that share no second. The verdict is now the
         intersection of the two spans, and it refuses when the ECG span is unknown. */
      if (ecgEndMs == null) {
        alignReason = 'ecg-span-unknown';
        alignNote = 'ECG export declares neither an end timestamp nor a duration, so its overlap with the CGM window is not measured — comparing typical-night profiles (directional).';
      } else {
        const cgmStartMs = r.series.gT[0],
          cgmEndMs = r.series.gT[r.series.N - 1];
        overlapMs = Math.min(cgmEndMs, ecgEndMs) - Math.max(cgmStartMs, ecgStartMs);
        /* (Tern #24048) — the ends of the CGM file do not say that it measured glucose between them.
           Two spans that intersect with no measured cell inside carry no verdict: null, with its reason. */
        const noGlucose = overlapMs > 0 && !(glucoseCoverage && glucoseCoverage.all.cells > 0);
        nightOverlap = noGlucose ? null : overlapMs > 0;
        if (noGlucose) alignReason = 'no-glucose-in-ecg-span';
        alignNote = noGlucose
          ? 'The CGM record holds no glucose reading during the ECG recording (' +
            new Date(ecgStartMs).toLocaleDateString(undefined, { timeZone: 'UTC' }) +
            ') — comparing typical-night profiles, not the same night (directional).'
          : nightOverlap
            ? 'ECG night (' +
              new Date(ecgStartMs).toLocaleDateString(undefined, { timeZone: 'UTC' }) +
              ') overlaps the CGM window by ' +
              Math.round(overlapMs / 60000) +
              ' min — aligned by shared wall-clock' +
              (ecgSpanBasis === 'declared-duration' ? ', the ECG end read from its declared duration.' : '.') +
              (glucoseCoverage && !glucoseCoverage.all.full ? ' Glucose was measured for ' + glucoseCoverage.all.measuredMin + ' of ' + glucoseCoverage.all.spanMin + ' min of the ECG recording.' : '')
            : 'ECG and CGM appear to be different nights — comparing typical-night profiles, not the same night (directional).';
      }
    } else {
      alignReason = 'ecg-start-absent';
      alignNote = notNumbers.includes('start')
        ? 'Start time of the ECG: ' + NOT_A_NUMBER + ' The page compares typical-night profiles.'
        : 'ECG export carries no start timestamp — comparing typical-night profiles.';
    }

    // the spread of the glucose measured DURING this ECG night, never of the whole record's nights (Tern #24204)
    const nightSpread = DSP.ecgNightCV(r.series, ecgStartMs, ecgEndMs);
    const nightCV = nightSpread.cv;

    // ── the producer-side values of this night ──
    // The old `(nightCV || r.cv)` silently substituted the DAYTIME CV when there was no nocturnal coverage,
    // and still surfaced (and emitted) the number as a NOCTURNAL risk. With no night data the risk is
    // UNKNOWN — null — and the nocturnal_glucose_risk event is not emitted at all (DEEP-AUDIT §5 residue).
    const nocturnalGlucoseRisk = nightCV == null ? null : +(0.5 * glyVar + 0.5 * clamp(nightCV / 50, 0, 1)).toFixed(3);
    /* §∅ (Tern #27493 S6) — this field held one of three constants, picked by the concordance word, plus a
       term from the autonomic risk, on a −1..1 scale. One ECG night has no correlation. The word stays in
       `concordance` and in the event; the number is absent, and the reason says why. */
    const glucoseAutonomicCorrelation = null;
    const glucoseAutonomicCorrelationReason = 'one-ecg-night';

    // ── Ganglior events emitted back onto the bus ──
    // The 0.1 is credit for a slope the PRODUCER measured. A recomputed slope does not earn it, and neither does no slope at all.
    const conf = +(0.5 + 0.3 * (r.pctActive / 100) + (slope != null && !slopeRecomputed ? 0.1 : 0)).toFixed(2);
    const t0 = DSP.hhmm(ecgStartMs || r.t0Ms);
    // absolute floating wall-clock ms for the fusion anchor (Clock Contract §6); null when no anchor.
    const t0ms = ecgStartMs || r.t0Ms || null;
    const events = [{ t: t0, tMs: t0ms, impulse: 'glucose_autonomic_correlation', node: 'GlucoDex', conf, meta: { concordance, autoRisk, glyVar } }];
    // Only emit a NOCTURNAL risk when there is nocturnal data behind it (DEEP-AUDIT §5).
    if (nocturnalGlucoseRisk != null) {
      events.push({
        t: t0,
        tMs: t0ms,
        impulse: 'nocturnal_glucose_risk',
        node: 'GlucoDex',
        conf,
        meta: {
          value: nocturnalGlucoseRisk,
          nightCV,
          nightCVMeasuredMin: nightSpread.measuredMin,
          nightCVScope: 'ecg-night',
          glyVar,
          glyVarScope: 'whole-record'
        }
      });
    }
    /* §∅ (Tern batch 134 F3) — the impulse shipped at conf 0.95 beside `nightOverlap: false`, and it
       carried no overlap field of its own, so a consumer read a same-night arrhythmic coincidence off
       two records from different nights. The pattern IS a same-night claim: it is raised only when the
       two spans intersect, and the event states the overlap it rests on. */
    if (morph && morph.hypoQtcRisk === 'elevated' && nightOverlap === true) {
      events.push({
        t: t0,
        tMs: t0ms,
        impulse: 'hypo_qtc_arrhythmia_risk',
        node: 'GlucoDex',
        conf: +Math.min(0.95, conf + 0.05).toFixed(2),
        meta: {
          qtcMs: morph.qtc,
          nocturnalHypos: morph.nNocturnalHypo,
          nadirMgdl: morph.minNightGlucose,
          nightOverlap: nightOverlap,
          overlapMin: overlapMs == null ? null : Math.round(overlapMs / 60000),
          glucoseMin: glucoseCoverage ? glucoseCoverage.all.measuredMin : null,
          ecgSpanBasis: ecgSpanBasis
        }
      });
    }

    return {
      slope,
      slopeRecomputed,
      slopeReason,
      slopeWindows,
      slopeRisk,
      surgeEsc,
      surgeRisk,
      cvhrIdx,
      autoRisk,
      glyVar,
      concordance,
      nightOverlap,
      alignNote,
      alignReason,
      overlapMs,
      glucoseCoverage,
      ecgEndMs,
      ecgSpanBasis,
      hypoScope,
      nightCV,
      nightCVReason: nightSpread.reason,
      nightCVMeasuredMin: nightSpread.measuredMin,
      nightCVSpanMin: nightSpread.spanMin,
      nocturnalGlucoseRisk,
      glucoseAutonomicCorrelation,
      glucoseAutonomicCorrelationReason,
      ecgStartMs,
      morph,
      notNumbers,
      inputs: { usedSlope: slope != null, usedSurge: surgeEsc != null, usedMorphology: morph != null, nEpochs: epochs.length },
      events
    };
  }

  /* ONE JOIN FOR THE EVENT LIST OF THE EXPORT. `events` is the list of the result, `fusion` the answer of
     `computeFusion` or null. Each fusion replaces the events of the fusion before it. The node name cannot
     tell the two apart, because both carry `GlucoDex`, so the impulse does. */
  const FUSION_IMPULSES = ['glucose_autonomic_correlation', 'nocturnal_glucose_risk', 'hypo_qtc_arrhythmia_risk'];
  function joinEvents(events, fusion) {
    return events.filter((e) => FUSION_IMPULSES.indexOf(e.impulse) < 0).concat((fusion && fusion.events) || []);
  }

  window.GLUFUSION = { computeFusion, joinEvents, FUSION_IMPULSES, ecgNightSpan, ecgNightHypos, SLOPE_WHY, NOT_A_NUMBER };
})();
export const GLUFUSION = window.GLUFUSION;
