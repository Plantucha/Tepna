/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   MotionDex · METRIC REGISTRY DATA  (motiondex-registry.js)
   ────────────────────────────────────────────────────────────────────────
   Per-node DATA map for the System-Cohesion layer (COHESION-ROLLOUT-BRIEF).
   LOCAL to MotionDex — sibling of glucodex-registry.js; SHARED logic lives in
   metric-registry.js. MotionDex has no *-cross.js (yet); labels mirror the
   motiondex-app.js KPI grid + metrics table.

   Evidence tiers (honest, NOT over-claimed — MOTIONDEX-BUILD §3):
     measured     : frame-INVARIANT direct statistics — activity counts, movement
                    index, immobile time, signal quality/confidence, coverage.
     experimental : frame-DEPENDENT or surrogate — body-position dwell (uncalibrated
                    device frame; the named-posture mapping is a convention, not
                    device-validated — Rocha'26 would lift it to measured AFTER a
                    calibration step this node does not yet do), respiratory-effort
                    rate/amplitude (chest-ACC surrogate, Ryser'22).
     emerging     : (none at birth — sleep/wake staging is an Integrator FUSION that
                    consumes this export, not a single-signal MotionDex metric).
   Classic module (executed classically by both test runners for registry-defs-parity;
   a top-level `export` here is an immediate SyntaxError there — keep it classic).
   Load AFTER metric-registry.js, BEFORE motiondex-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var MOTION_REGISTRY = {
    /* THE SHARED SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7). The ids are the ones
       `sq-table.js` names in `SQ_ROWS`. A fact this node cannot hold keeps the grade of the
       measurement, with a null value and its named reason beside it (§∅). */
    meanSQI: {
      label: 'Node SQI',
      emittedAt: 'signalQuality.channels.acc.nodeSqi.value',
      unit: '0–1',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Quality score this node gives an accelerometer stream as a whole: coverage, gravity, spikes and continuity'
    },
    coverage: {
      label: 'Coverage',
      emittedAt: 'signalQuality.channels.acc.coverage.value',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Stamps with a sample against the instants the recorded envelope holds at the step of each part — direct count'
    },
    sqEpochs: {
      label: 'Epoch population',
      emittedAt: 'signalQuality.channels.acc.epochs.value',
      unit: 'windows',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Windows of the movement or posture walk that hold enough samples — direct count'
    },
    sqTiming: {
      label: 'Axis rate',
      emittedAt: 'signalQuality.channels.acc.timing.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Device rate against the host stamp of the same row, through DexClock.hostAxis (Clock Contract §7)'
    },
    sqDrift: {
      label: 'Night drift',
      emittedAt: 'signalQuality.channels.acc.drift.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Rate walk over the night against a named reference — absent here, because this node builds no walk'
    },
    sqReference: {
      label: 'Reference Δ',
      emittedAt: 'signalQuality.channels.acc.reference.value',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Difference against a second instrument — absent here, because no second sensor sits at the same place'
    },
    sqFlatline: {
      label: 'Flatline',
      emittedAt: 'signalQuality.channels.acc.flatline.value',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Samples inside a run of one unchanged x, y and z that lasts a second or more — direct count'
    },
    sqRail: {
      label: 'Rail',
      emittedAt: 'signalQuality.channels.acc.rail.value',
      unit: 'samples',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Samples at the full-scale limit of the converter — absent here, because no declared range reaches this node'
    },
    sqSnr: {
      label: 'In-band SNR',
      emittedAt: 'signalQuality.channels.acc.snr.value',
      unit: 'ratio',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'In-band against out-of-band power — absent here, because this node computes no such ratio'
    },
    sqMains: {
      label: 'Mains ratio',
      emittedAt: 'signalQuality.channels.acc.mains.value',
      unit: 'ratio to in-band power',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mains-band against in-band power — absent here, because this node computes no such ratio'
    },
    sqSidecarState: {
      label: 'Sidecar state',
      emittedAt: 'signalQuality.sidecars.0.state',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Whether this sidecar was read, and why when it was not — direct read'
    },
    /* ── MEASURED — frame-invariant direct statistics / coverage / quality ─── */
    /* ⚠️ NOT DORMANT — I MARKED IT DORMANT AND THE HONESTY GATE REFUTED ME (2026-10-10).
       `motiondex-render.js:175` renders `row('Activity counts', num(act.totalCounts, 1), 'Σ dynamic g')`
       — the exact Σ this cite claims, computed and SURFACED, bound to `totalCounts`. I had searched for
       a night-level sum, found only the MEAN (`movementIndex`), and concluded absence: #1455's error
       reproduced by me, in the file that carries the warning. The `dormant` flag was removed again.
       The binding is a NAME mismatch (`activityCounts` ↔ `totalCounts`). The export carries the total as
       `motion.activityTotalCounts` since Tern #32588, so the id has a declared path and left the
       resolvability baseline. */
    activityCounts: {
      label: 'Activity counts',
      emittedAt: 'motion.activityTotalCounts',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Σ de-gravitated acceleration over the night — direct actigraphic statistic'
    },
    movementIndex: { label: 'Movement index', unit: '', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'Mean per-epoch activity count — direct (lower = more restful)' },
    immobileFrac: { label: 'Immobile time', unit: '%', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Fraction of 30 s epochs below the movement threshold — direct' },
    /* MET-3 · the three raw-magnitude statistics other actigraphy tools publish, over the covered epochs
       of `movementIndex`. MAD and the mean magnitude are frame-invariant direct statistics, so they are
       `measured` by the tier rule above. ENMO subtracts a fixed 1 g from an uncalibrated device, so a
       gain or offset error enters it one for one; it stays `experimental` until this node runs an
       autocalibration step. Sources and DOIs: the MET-3 comment in `actigraphy` (motiondex-dsp.js). */
    meanEnmoG: {
      label: 'Mean ENMO',
      emittedAt: 'motion.meanEnmoG',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Euclidean norm minus one, truncated at 0, averaged over covered samples (van Hees 2013) — no autocalibration step, so a device gain or offset error enters it one for one'
    },
    p95EnmoG: {
      label: '95th percentile ENMO',
      emittedAt: 'motion.p95EnmoG',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'experimental',
      cite: '95th percentile of per-sample ENMO over covered samples, linear between order statistics (van Hees 2013 for ENMO) — no autocalibration step, as Mean ENMO'
    },
    madG: {
      label: 'Mean amplitude deviation',
      emittedAt: 'motion.madG',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean absolute deviation of the vector magnitude from its own 5 s window mean, averaged over the windows of covered epochs (Vähä-Ypyä 2015) — a constant offset cancels'
    },
    meanAccG: {
      label: 'Mean acceleration',
      emittedAt: 'motion.meanAccG',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'measured',
      cite: 'Mean vector magnitude of the acceleration over covered samples — direct; near 1 g on a still device'
    },
    /* MET-7a · the van Hees 2011 block criterion, derived on a wrist. Nobody validated it on a chest,
       and a still sleeper can satisfy its range arm, so the share is `experimental`. Source and DOI:
       the MET-7a comment in `actigraphy` (motiondex-dsp.js). */
    nonwearFrac: {
      label: 'Non-wear time',
      emittedAt: 'motion.nonwearFrac',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Share of complete 30 min blocks with a per-axis SD under 3 mg, or a value range under 50 mg, on at least two of three axes (van Hees 2011) — a wrist criterion, unvalidated on the chest'
    },
    /* MET-7b · the nonparametric rest-activity set (Van Someren 1999; formulas as Blume 2016 states
       them). Each reads covered-epoch ENMO from a chest sensor without autocalibration, and nobody
       validated the set on a chest, so each is `experimental`. Sources: the MET-7b comment above
       `circadianNonparametric` (motiondex-dsp.js). */
    interdailyStability: {
      label: 'Interdaily stability',
      emittedAt: 'motion.interdailyStability',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Variance of the mean 24 h hourly profile over the variance of all valid hourly ENMO values (Van Someren 1999) — needs 2 valid hours at every hour of day'
    },
    intradailyVariability: {
      label: 'Intradaily variability',
      emittedAt: 'motion.intradailyVariability',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Mean squared hour-to-hour ENMO difference over the hourly variance, across consecutive valid hours only (Van Someren 1999)'
    },
    l5EnmoG: {
      label: 'L5 activity',
      emittedAt: 'motion.l5EnmoG',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Lowest 5 h circular window mean of the 24 h ENMO profile, stepped by one 30 s epoch (Van Someren 1999) — needs 24 h of span'
    },
    m10EnmoG: {
      label: 'M10 activity',
      emittedAt: 'motion.m10EnmoG',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Highest 10 h circular window mean of the 24 h ENMO profile, stepped by one 30 s epoch (Van Someren 1999) — needs 24 h of span'
    },
    relativeAmplitude: {
      label: 'Relative amplitude',
      emittedAt: 'motion.relativeAmplitude',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: '(M10 − L5) / (M10 + L5) over the 24 h ENMO profile (Van Someren 1999)'
    },
    /* MET-7c · the single-component 24 h cosinor over the valid hourly ENMO values (Cornelissen 2014),
       `cosinor` (motiondex-dsp.js). Each needs 24 valid hours. */
    cosinorMesorG: {
      label: 'Cosinor MESOR',
      emittedAt: 'motion.cosinorMesorG',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Rhythm-adjusted mean of the least-squares 24 h cosine fit to hourly ENMO (Cornelissen 2014)'
    },
    cosinorAmplitudeG: {
      label: 'Cosinor amplitude',
      emittedAt: 'motion.cosinorAmplitudeG',
      unit: 'g',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Half the peak-to-trough extent of the least-squares 24 h cosine fit to hourly ENMO (Cornelissen 2014)'
    },
    cosinorAcrophaseMin: {
      label: 'Cosinor acrophase',
      emittedAt: 'motion.cosinorAcrophaseMin',
      unit: 'min',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Clock minute after midnight of the peak of the least-squares 24 h cosine fit to hourly ENMO (Cornelissen 2014)'
    },
    cosinorRhythmFrac: {
      label: 'Cosinor percentage rhythm',
      emittedAt: 'motion.cosinorRhythmFrac',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Share of the hourly ENMO variance that the 24 h cosine fit explains (Cornelissen 2014)'
    },
    /* A5 (Tern batch 62) — the quality card prints both of these as NUMBERS, and both sat in
       `_META_DENY` from when the section read as provenance prose. `Sample rate` took this same road
       out of that list (O-5, tests/dex-tests.js:51167): a row that prints a measurement carries a
       grade, and the deny list keeps only the rows that print none. Both are direct parser counts,
       so both are `measured`, and the two labels leave `_META_DENY` below in the same change. */
    streams: {
      label: 'Streams',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Rows the parser kept per IMU stream (ACC / GYRO / MAGN / chest ACC) — a direct count'
    },
    durSec: {
      label: 'Recording span',
      unit: 's',
      goodDirection: 'up',
      depth: 'basic',
      evidence: 'measured',
      cite: 'First to last kept sample — a direct span, never a scheduled or requested duration'
    },
    /* The counts that the quality card notes and the review banner print. Each one is a number on the page, so
       each one carries a grade (row 2026-12-25-motiondex-prints-parser-and-event-counts-with-no-badge). */
    recordedSeams: {
      label: 'Recorded seams',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Gaps in the arrival stamps that the box recorded — a direct count from its sidecar'
    },
    clockResyncs: {
      label: 'Device-clock steps',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Steps of the device clock that the parser found and re-anchored — a direct count'
    },
    counterLoss: {
      label: 'Lost device-counter time',
      unit: 's',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Time that the arrival stamps passed and the device counter did not count — a direct difference'
    },
    hzRange: {
      label: 'Sample rate range',
      unit: 'Hz',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Lowest and highest sample rate of the parts of the recording — a direct read'
    },
    blankedEpochs: {
      label: 'Blanked epochs',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Epochs that the box called absent — a direct count'
    },
    elements: {
      label: 'Stored sessions',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Sessions in the export file, and those with no event list — a direct count'
    },
    events: {
      label: 'Stored posture-change events',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Entries in the event list of the export file. The count is direct, and each entry comes from the experimental posture classes'
    },
    /* 🔗 EMITTED AT A NESTED PATH, not under this id's name — so it is NOT dormant: a compute site
       exists and its value reaches the export. `motionSQI()` computes it (motiondex-dsp.js:1314,
       `clamp(1 − clipFrac·5 − flatFrac − offFrac·2, 0, 1)`) and the node export surfaces it at
       `motion.sqi`. Verified 2026-10-10 by WALKING the path on a committed export
       (`synthetic_motiondex_golden.node-export.json` → 0.97); the resolvability gate asserts that walk,
       so this binding cannot become a second excuse list.
       ⚠️ `sqi.conf` was the obvious guess and was WRONG: that is the internal summary shape, and the
       `conf:` at :1551 belongs to a ganglior EVENT, not to a metric. In the export `sqi` is already the
       unwrapped float. The path is declared here because walking it is checkable and a name is not. */
    sqiConf: {
      label: 'Signal quality',
      unit: '×',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      emittedAt: 'motion.sqi',
      cite: 'Motion SQI (clip / flatline / sensor-off) → Ganglior conf — direct quality statistic'
    },

    /* ── EXPERIMENTAL — frame-dependent (uncalibrated) or surrogate ────────── */
    supineFrac: {
      label: 'Supine time',
      unit: '%',
      goodDirection: 'down',
      depth: 'basic',
      evidence: 'experimental',
      cite: 'Gravity-vector body position (Rocha 2026) — UNCALIBRATED device frame; posture label is a convention. Lower supine = positional-OSA target'
    },
    /* 🔗 EMITTED AT A NESTED PATH, AND SURFACED — so these four are NOT dormant. `classifyGravity`
       labels every covered 30 s epoch (`bodyPosition`, motiondex-dsp.js:1320), `dwellFrac` carries one
       share per posture (:1389), the node export carries the whole distribution at `motion.dwellFrac`
       (:2825), and the posture legend prints every share it has (`positionBar`, motiondex-render.js).
       `lateralFrac` and `uprightFrac` held `dormant: true`, which asserts "no compute site exists, so
       the metric reaches no export and no surface" — the three paths above each refute it. The
       2026-08-17 sweep that set the flag read per-NAME (id, label, alias) and these shares reach the
       surface under the legend's own labels, so a registry-side scan could not see them. Row
       `2026-12-01-motiondex-posture-legend-surfaces-two-dormant-shares`. `sqiConf` above is the same
       binding under the same `emittedAt` discipline; `emittedAt` is a leaf for each, and
       `lateralFrac` grades the `lateral` key; `left` and `right` hold null, because no record gives the sign of Y.
       GRADE RE-ADJUDICATED 2026-12-01, because removing the flag requires that and not an inheritance
       of the tier that sat under it. Read off the compute site: every posture share comes from ONE
       `classifyGravity(median bx, median by, median bz)` call per epoch — the same function and the
       same uncalibrated device frame as `supineFrac`, which is adjudicated `experimental` (Rocha
       2026). A share is graded by the one classifier that produces it, and no reference validates that
       classifier on this corpus, so each posture share is `experimental`.
       `unknownFrac` is NOT a posture claim and is graded separately: it counts the covered epochs
       `classifyGravity` returned no label for, i.e. a direct count of the classifier's own refusals.
       That is the `immobileFrac` discipline ("fraction of 30 s epochs below the movement threshold —
       direct"), so `measured`. An uncovered epoch never reaches it: :1363 leaves the denominator
       before `covered++`, so this share is a fraction of READ epochs, never of absent ones. */
    uprightFrac: {
      label: 'Upright time',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      emittedAt: 'motion.dwellFrac.upright',
      evidence: 'experimental',
      cite: 'Gravity-vector upright dwell — a coarse wake/out-of-bed marker, read on the X axis of a Polar H10 strap alone (uncalibrated frame); another device gets no share'
    },
    lateralFrac: {
      label: 'Lateral time',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      emittedAt: 'motion.dwellFrac.lateral',
      evidence: 'experimental',
      cite: 'Gravity-vector side dwell of a Polar H10 strap (uncalibrated frame) — one share for the two sides, because no record gives the sign of the side axis; another device gets no share'
    },
    proneFrac: {
      label: 'Prone time',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      emittedAt: 'motion.dwellFrac.prone',
      evidence: 'experimental',
      cite: 'Gravity-vector prone dwell (uncalibrated frame) — the same classifier as Supine time'
    },
    unknownFrac: {
      label: 'Unclassified time',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      emittedAt: 'motion.dwellFrac.unknown',
      evidence: 'measured',
      cite: 'Share of covered 30 s epochs classifyGravity returned no posture label for — a direct count of its own refusals, not a posture claim'
    },
    respRate: {
      label: 'Respiratory rate',
      unit: 'br/min',
      goodDirection: 'down',
      depth: 'advanced',
      /* emerging, NOT validated: real-corpus validated (49 ACC/CPAP-paired nights / 8,057
         epochs of chest ACC vs ResMed CPAP `Flow.40ms` breath-by-breath reference — MAE
         1.10 br/min, 95% CI 0.96–1.27; 90.8% within 2 br/min) but on a SINGLE subject, which does not meet
         the Literature-Use Policy bar for `validated`. Posture robustness is untested (corpus
         gravity-roll IQR 13.1–17.9°, i.e. one posture).
         ⚠ FIGURES RESTATED 2026-09-07. The previous 26 nights / 172 h / 19,193 epochs / MAE 1.01 /
         91.6% predate the cross-device alignment fix of #1042 and were never reproducible from
         committed code; a tier justified by an unreproducible number is the fabricated authority
         §🎫 exists to prevent. See the correction notice in `papers/acc-respiratory-rate.html`.
         Each figure used the ridge rate. Since 2026-12-31 a rate under 12 /min comes from the autocorrelation
         peak (`RR_PEAK_UNDER_BRPM`), and no comparison with the CPAP flow covers that part. */
      evidence: 'emerging',
      cite: 'Chest-ACC spectral ridge tracking (Viterbi) validated against CPAP flow, 49 nights — MAE 1.10 br/min. That comparison used the ridge rate also under 12 br/min, where the rate now comes from the autocorrelation peak; time-domain blend per Charlton 2016, Physiol Meas 37(4):610'
    },
    rateCoverage: {
      label: 'Rate coverage',
      emittedAt: 'motion.respRateCoverage',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Windows with a rate, of the recorded windows. It counts the windows that got a rate. It does not say that the rate is correct.'
    },
    rateConfidence: {
      label: 'Rate confidence',
      emittedAt: 'motion.respRateSeries.0.conf',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Share of the spectrum near the tracked rate, 0 to 1. Agreement of the method with itself. Noise can also score high.'
    },
    respSteps: {
      label: 'Respiration steps',
      emittedAt: 'motion.respRateSeries.length',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Direct counts of steps: 30 s steps with a rate or with a reason for no rate, and 10 s steps with an effort amplitude. A count of windows that got a rate does not say that the rate is correct.'
    },
    effortAmp: {
      label: 'Effort amplitude',
      emittedAt: 'motion.effortAmplitudeG',
      unit: 'g',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'RMS of the 0.1–0.6 Hz chest-ACC effort waveform (Ryser 2022) — surrogate'
    },
    unreadableGapRows: {
      label: 'Unreadable gap rows',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Rows of the gap file of the box that name no time span — a direct count'
    },
    effortPresent: {
      label: 'Effort present',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Fraction of recorded epochs with detectable 0.1–0.6 Hz chest-ACC effort — coverage, not amplitude'
    }
  };

  /* label → id aliases (render/app labels that are not the canonical id) */
  var MOTION_LABEL_ALIAS = {
    'activity counts': 'activityCounts',
    'movement index': 'movementIndex',
    enmo: 'meanEnmoG',
    'mean enmo': 'meanEnmoG',
    'p95 enmo': 'p95EnmoG',
    'enmo p95': 'p95EnmoG',
    mad: 'madG',
    'mean amplitude deviation': 'madG',
    'mean acceleration': 'meanAccG',
    nonwear: 'nonwearFrac',
    'non-wear': 'nonwearFrac',
    'non-wear time': 'nonwearFrac',
    is: 'interdailyStability',
    'interdaily stability': 'interdailyStability',
    iv: 'intradailyVariability',
    'intradaily variability': 'intradailyVariability',
    l5: 'l5EnmoG',
    m10: 'm10EnmoG',
    ra: 'relativeAmplitude',
    'relative amplitude': 'relativeAmplitude',
    mesor: 'cosinorMesorG',
    acrophase: 'cosinorAcrophaseMin',
    'cosinor amplitude': 'cosinorAmplitudeG',
    'percentage rhythm': 'cosinorRhythmFrac',
    'immobile time': 'immobileFrac',
    immobility: 'immobileFrac',
    'signal quality': 'sqiConf',
    'motion sqi': 'sqiConf',
    'supine time': 'supineFrac',
    supine: 'supineFrac',
    'upright time': 'uprightFrac',
    upright: 'uprightFrac',
    'lateral time': 'lateralFrac',
    lateral: 'lateralFrac',
    'respiratory rate': 'respRate',
    'resp rate': 'respRate',
    'rate coverage': 'rateCoverage',
    'rate confidence': 'rateConfidence',
    'steps with a rate': 'respSteps',
    'steps with no periodic signal': 'respSteps',
    'steps with low confidence': 'respSteps',
    'steps with an effort amplitude': 'respSteps',
    'effort amplitude': 'effortAmp',
    'effort present': 'effortPresent',
    'recording span': 'durSec',
    span: 'durSec'
  };

  function _norm(s) {
    var out = String(s == null ? '' : s).toLowerCase();
    // Strip any HTML tags, repeating until STABLE — a single `<[^>]*>` pass is incomplete
    // (a malformed/nested tag like `<<b>b>` reconstructs one), which CodeQL flags as
    // js/incomplete-multi-character-sanitization. Labels here are trusted, but a robust
    // strip is the correct form.
    var prev;
    do {
      prev = out;
      out = out.replace(/<[^>]*>/g, '');
    } while (out !== prev);
    return out.replace(/\s+/g, ' ').trim();
  }

  var _labelIdx = null; // lazy label→id index, built once (see idForLabel)
  function idForLabel(label) {
    /* AN EXACT REGISTRY ID RESOLVES TO ITSELF (DEEP-AUDIT-V Tier 3.5 — the camelCase blind spot).
       `_norm` LOWERCASES, so a render site passing a real registry id — `evBadge('usageHours')` —
       normalised to `usagehours`, matched no key and no alias, and fell through to
       `badgeForLabel`'s fabricated-`experimental` fallback. The registry had the metric all along
       and graded it properly: CPAPDex's `residualAHI` and `usageHours` are `measured` and rendered
       `experimental` — a TWO-tier under-grade on the two headline therapy numbers, silent because
       the fallback bypasses `MetricRegistry.entry`'s console.warn. Checking the RAW label first
       only ADDS resolution for tokens that are literally registry keys; every prose label still
       takes the normalise-then-alias path exactly as before. Applied to all EIGHT registry clones
       together — a lone fixed sibling is how the next audit re-finds half of one bug. */
    if (label != null && MOTION_REGISTRY[label]) return String(label);
    var k = _norm(label);
    if (MOTION_REGISTRY[k]) return k;
    if (MOTION_LABEL_ALIAS[k]) return MOTION_LABEL_ALIAS[k];
    /* A REGISTRY ENTRY'S OWN `label` IS AN AUTHORITY (DEEP-AUDIT-V §2.8). Resolution checked the
       key and the alias map but never the entries' declared labels — so OXY_REGISTRY.meanPi,
       whose label is literally 'Perfusion Idx' and whose grade is `measured`, did not resolve
       from that exact string and rendered a fabricated `experimental` disc. Matching an entry
       to its own label invents nothing; it uses the grade the registry already declared. Built
       lazily and cached, and it runs LAST so an explicit alias always wins. */
    if (!_labelIdx) {
      _labelIdx = {};
      for (var _lk in MOTION_REGISTRY) {
        var _le = MOTION_REGISTRY[_lk];
        if (_le && _le.label) {
          var _ln = _norm(_le.label);
          if (_ln && !(_ln in _labelIdx)) _labelIdx[_ln] = _lk;
        }
      }
    }
    return _labelIdx[k] || null;
  }

  /* Pure metadata / section-separator / handshake rows — never badge. */
  var _META_DENY = {
    date: 1,
    start: 1,
    end: 1,
    source: 1,
    device: 1,
    'sample rate': 1,
    recording: 1,
    duration: 1,
    /* A5 (Tern batch 62): `recording span` and `streams` left this list for the registry above. Both
       rows print a measured count, and a measurement carries a grade. The four `* samples` keys stay,
       because no surface prints them today. */
    'acc samples': 1,
    'gyro samples': 1,
    'magn samples': 1,
    'chest acc samples': 1,
    tier: 1
  };

  /* badgeForLabel(label, fallback) → '<span class="ev …">' | '' — places an
   evidence dot IMMEDIATELY BEFORE a label (CLAUDE.md coverage mandate). */
  function badgeForLabel(label, fallback) {
    if (!global.MetricRegistry) return '';
    var n = _norm(label);
    if (n.charAt(0) === '—' || n.charAt(0) === '→') return ''; // separators / handshakes
    var id = idForLabel(label);
    if (!id) {
      if (fallback && !_META_DENY[n]) return global.MetricRegistry.badge('experimental', '');
      return '';
    }
    var d = global.MetricRegistry.entry(MOTION_REGISTRY, id);
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  function depthForLabel(label) {
    var id = idForLabel(label);
    if (!id) return null;
    return global.MetricRegistry ? global.MetricRegistry.entry(MOTION_REGISTRY, id).depth : null;
  }

  global.MOTION_REGISTRY = MOTION_REGISTRY;
  global.MotionRegistry = {
    REGISTRY: MOTION_REGISTRY,
    ALIAS: MOTION_LABEL_ALIAS,
    idForLabel: idForLabel,
    badgeForLabel: badgeForLabel,
    depthForLabel: depthForLabel
  };
})(window);
