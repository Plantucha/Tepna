/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   ECGDex · METRIC REGISTRY DATA  (ecgdex-registry.js)
   ────────────────────────────────────────────────────────────────────────
   Per-node DATA map for the System-Cohesion layer (SYSTEM-COHESION-BRIEF §1+§3,
   COHESION-ROLLOUT-BRIEF). LOCAL to ECGDex — the exact clone of oxydex-registry.js:
   the SHARED logic (badge/legend/tier/persistence) lives in metric-registry.js.

   Labels/units/goodDirection mirror ecgdex-cross.js OXY-equivalent _DEFS (METRICS[])
   so the registry and the self-describing crossnight envelope never diverge.

   Evidence taxonomy (brief §3, ECGDex assignments):
     measured     : raw sensor / direct beat statistics — Mean HR, coverage,
                    % analyzable, beat-correction %, signal-quality index
     validated    : established DERIVED HRV — rMSSD, SDNN, ln rMSSD, SD1, SD2,
                    pNN20, SDSD
     emerging     : published, device-dependent — DFA α1, CVHR index and events, decel. capacity,
                    EDR resp rate, SD1/SD2, CR coupling, LF/HF
     experimental : ECGDex composites — HRV stability, RSA efficiency; the beat types and their
                    counts (PVC, PAC, couplets, runs, bigeminy), and the intervals (PR, QRS, QT,
                    QTc, ST level), which no test holds against expert marks yet; and the step
                    count, which no test holds against a set with known steps
   Load AFTER metric-registry.js, BEFORE ecgdex-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var ECG_REGISTRY = {
    /* ── VALIDATED — established, externally validated DERIVED metrics ──────── */
    rmssd: { label: 'rMSSD', unit: 'ms', goodDirection: 'up', depth: 'basic', evidence: 'validated', cite: 'RMSSD — short-term parasympathetic HRV (Task Force 1996)' },
    sdnn: { label: 'SDNN', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'SDNN — overall HRV over the analysis window (Task Force 1996)' },
    lnRMSSD: { label: 'ln rMSSD', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'Log-RMSSD — parasympathetic HRV on a log scale' },
    qtc: { label: 'QTc', unit: 'ms', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Rate-corrected QT (Bazett); the QT under it has no test against expert marks yet' },
    sd1: { label: 'SD1', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Poincaré SD1 — short-term HRV (≈ RMSSD/√2)' },
    sd2: {
      label: 'SD2',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'Poincaré SD2 = √(2·SDNN² − SD1²) — long-term HRV dispersion; base: NN with gap-spanning intervals removed, not interpolated (export field sd2Base)'
    },

    /* ── MEASURED — direct sensor reading / raw statistic of the signal ─────── */
    hr: { label: 'Mean HR', unit: 'bpm', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'Mean heart rate — direct from detected R-peaks' },
    steps: {
      label: 'Total steps',
      unit: 'count',
      goodDirection: 'up',
      depth: 'basic',
      evidence: 'experimental',
      cite: 'Peaks of the band-passed chest acceleration, with no test against known steps; a strong heartbeat pulse or a vibration of about 2 Hz also counts'
    },
    analyzable: { label: '% Analyzable', unit: '%', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Fraction of the recording that is analyzable — direct coverage' },
    coverage: { label: 'Coverage', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'On-body recording coverage — direct' },
    correctionRate: { label: 'Correction', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Beats corrected during cleaning — direct quality statistic' },
    meanSQI: { label: 'Mean SQI', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Mean signal-quality index — direct per-beat quality' },
    ectopy: {
      label: 'Ectopy',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Ectopic beats that the classifier marks (PVC + PAC); it misses most PVCs against expert labels'
    },
    /* ── SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §6) ─────────────────────────────
       Each row of the per-channel table is one metric, so each needs its own grade: a new surface
       inherits nothing. Every one is `measured` — a census of the captured samples or a rate read
       off two clocks — and a row the node does not compute still carries the grade of the
       measurement, with a null value and its named reason beside it (§∅). */
    sqRail: {
      label: 'Rail census',
      emittedAt: 'signalQuality.channels.ecg.rail.value',
      unit: 'samples at the rail',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Samples at the converter rail — direct census'
    },
    sqFlatline: {
      label: 'Flatline share',
      emittedAt: 'signalQuality.channels.ecg.flatline.value',
      unit: '% of samples',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Share of the stream inside a flat run — direct census'
    },
    sqSnr: {
      label: 'In-band SNR',
      emittedAt: 'signalQuality.channels.ecg.snr.value',
      unit: 'dB',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'In-band signal-to-noise ratio over pre-stated band edges — direct ratio'
    },
    sqMains: {
      label: 'Mains ratio',
      emittedAt: 'signalQuality.channels.ecg.mains.value',
      unit: 'ratio to in-band power',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mains-hum power against in-band power — direct ratio'
    },
    sqTiming: {
      label: 'Axis rate',
      emittedAt: 'signalQuality.channels.ecg.timing.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Device rate against the host axis — direct from the anchor pairs (Clock Contract §7)'
    },
    sqReference: {
      label: 'Reference Δ',
      emittedAt: 'signalQuality.channels.ecg.reference.value',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Offset against the best §3d time reference — direct comparison'
    },
    sqEpochs: {
      label: 'Epoch population',
      emittedAt: 'signalQuality.channels.ecg.epochs.value',
      unit: 'windows',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Windows the per-window walk accepted — direct count'
    },
    sqDrift: {
      label: 'Night drift',
      emittedAt: 'signalQuality.channels.ecg.drift.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Whole-night rate against the named reference — direct from raw anchor residuals'
    },
    sqSidecarState: {
      label: 'Sidecar state',
      emittedAt: 'signalQuality.sidecars.0.state',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Whether this validity sidecar was read, and why when it was not — direct read'
    },
    sqDivergence: {
      label: 'Host divergence',
      emittedAt: 'signalQuality.channels.ecg.drift.windows.0.residFirstMs',
      unit: 'ms',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Raw host-minus-device divergence per window — the residual before the running median'
    },
    sqWindowRate: {
      label: 'Per-window rate',
      emittedAt: 'signalQuality.channels.ecg.drift.windows.0.ppm',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Rate inside one epoch from that window raw residuals — direct'
    },
    /* NO `emittedAt` FOR THIS ONE, DELIBERATELY. The Allan curve reaches the page from
       `hostAxis.stability.curve`, which no committed export carries: every committed ECGDex fixture
       is a phone-shaped capture whose host column is the device stamp rounded, so `stability` is
       null by the rule that an axis with no second clock averages no divergence. A path declared
       here would resolve on nothing, and the gate WALKS every path it is given. The binding is the
       render site instead — `SQ_DRIFT_SERIES.allan` in ecgdex-render.js names this id. */
    sqAllan: {
      label: 'Allan deviation',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Overlapping Allan deviation of the raw divergence — how far to trust the rate (ALLAN-DEVIATION-2026-08-12)'
    },

    /* ── EMERGING — published, less standardized / device-dependent ─────────── */
    dfaAlpha1: { label: 'DFA α1', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Detrended-fluctuation short-term scaling exponent — device-dependent' },
    dfaAlpha2: {
      label: 'DFA α2',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'DFA long-term scaling exponent over box sizes 16–64 beats (Peng 1995, Chaos, doi:10.1063/1.166141) — length-dependent'
    },
    cvhrIndex: { label: 'CVHR index', unit: '/h', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Cyclical-variation-of-HR index (Hayano) — oximetry/ECG apnea surrogate' },
    decelCapacity: {
      label: 'Decel. capacity',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Heart-rate deceleration capacity (Bauer 2006) — vagal/mortality marker'
    },
    respRate: {
      label: 'Resp Rate',
      unit: 'br/min',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Breathing peak of the heart-rate spectrum (respiratory sinus arrhythmia) — surrogate, not a flow sensor. `edrResp` is the other ECG route: R-peak amplitude'
    },
    sd1sd2: { label: 'SD1/SD2', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Poincaré SD1/SD2 ratio — nonlinear short/long balance' },
    ellArea: {
      label: 'Ellipse area',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Poincaré ellipse area S = π·SD1·SD2 (Brennan 2001) — derived nonlinear HRV descriptor; less standardized than the SD1/SD2 axes, device-dependent'
    },
    /* `crCoupling` REMOVED 2026-10-10 — a DUPLICATE id, not a dormant metric. The quantity it named
       is computed and shipped as `crcPLV` (ecgdex-dsp.js, 4 sites) and rendered as 'CR Coupling' from
       `r.crc.crcPLV`; `crcPLV` carries its own entry at the same `emerging` tier. `dormant: true`
       would have been FALSE here — it asserts no compute site exists, and one does. With the alias
       above re-pointed, nothing referenced this id, so the honest act is removal rather than a flag.
       #3369 had instead recorded it as "dormant" in the resolvability gate's NOT-YET-ADJUDICATED
       baseline, which is where this whole class was found. */
    lfhf: { label: 'LF/HF', unit: '', goodDirection: 'neutral', depth: 'research', evidence: 'emerging', cite: 'LF:HF power ratio — sympatho-vagal balance proxy' },

    /* ── EMERGING — companion-accelerometer cross-checks (ACC sub-cards) ─────── */
    /* 🔓 WAS FLAGGED DORMANT — AND THE FLAG WAS FALSE (DEEP-AUDIT-VI F4, 2026-09-01). `dormant: true`
       asserts "no compute site exists, so the metric reaches no export and no surface". This metric is
       computed in `ECGDSP.accExtras` (`rracc`/`rraccSummary`) and surfaced by `_accCardRR` — both since
       the initial commit, 2026-07-01 — while the flag arrived 2026-08-18 (#1455) claiming a sweep had
       "confirmed per-name — id, label and every alias". It was wrong when it was written, not stale:
       the sweep examined something other than the surfaces it reported on.
       THE FLAG'S OWN CONTRACT says promotion means removing it AND re-adjudicating the grade. So the
       grade was adjudicated, by measurement rather than by inheritance — and it went DOWN.
       MEASURED 2026-09-01 over 45 real H10 nights (whole smoketest corpus, longest ECG fragment per
       night with its ACC sibling, the shipped `accExtras` agreement block): RRacc vs the ECG-derived
       EDR respiration gives median r **0.07** (−0.34 … +0.58), median MAE **2.5 br/min** (0.92 … 4.37),
       median bias **+1.58**, limits of agreement typically **−4 … +7.5 br/min**, and a median **27 %**
       of paired 5-min epochs disagreeing by more than 3 br/min. Against a mean RRacc near 16 br/min
       those limits are ±44 %. The card's standing defence — that a low r reflects EDR's narrow nightly
       range and Bland–Altman governs when the spread is small — does not rescue it: by the statistic
       it nominates, the two do not agree. Full per-night table:
       docs/ECGDEX-RRACC-EDR-AGREEMENT-2026-09-01.md. `experimental` is what that supported.
       DOWN AGAIN 2026-12-19, to `heuristic` (owner decision): a later check against a reference rate did
       not support a higher grade. A constant rate came closer to the reference than this method did. */
    rraccRate: {
      label: 'ACC Resp Rate',
      unit: 'br/min',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Respiration from chest-axis accelerometer FFT (0.15–0.45 Hz) — device-dependent surrogate. Against the 5-min breathing peak of the heart-rate spectrum over 45 real nights: median r 0.07, MAE 2.5 br/min, LoA −4…+7.5 br/min (docs/ECGDEX-RRACC-EDR-AGREEMENT-2026-09-01.md) — not cross-validated by the ECG. Heuristic since 2026-12-19: against a reference rate, a constant came closer than this method. Read it as a rough guide'
    },
    /* The id is the key in `validation.epochs.pts` of the export. The Integrator prints it (BI_EV in integrator-render.js holds a
       copy of the tier). It is a fit: each minute takes the match with the smallest difference
       (Tern #19968). */
    absMs: {
      label: 'Beat interval difference, ECG against firmware',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Median difference between the ECG and firmware beat intervals of 5 minutes, each minute at the match with the smallest difference. No published method supports it, and a wrong match also gives a small value.'
    },
    /* The floor of `absMs`: the key beside it in the same export points. */
    wrongAbsMs: {
      label: 'Beat interval difference, ECG against other firmware beats',
      unit: 'ms',
      depth: 'research',
      goodDirection: 'neutral',
      evidence: 'experimental',
      cite: 'The fit of the beat interval difference, against firmware intervals from 5 minutes before and after. Those are other beats, so this is the value that a wrong match gives.'
    },
    /* ── Device-HR cross-check card (ecgdex-app.js renderHRValidation) — tiers added 2026-12-02,
       Tern batch 68 A7. These two labels resolved to nothing, so the rows stayed bare (#6481). Each
       inherits its PulseDex sibling's tier verbatim (decision #10743): the node computes both
       directly from the two paired HR series. */
    hrCmpMae: {
      label: 'Mean abs error',
      unit: 'bpm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean absolute difference of ECG-derived HR and device HR over the paired seconds — direct (sibling: pulsedex-registry cmpMad)'
    },
    hrCmpCorr: {
      label: 'Correlation r',
      unit: 'r',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Pearson r of ECG-derived HR and device HR over the paired seconds — direct (sibling: pulsedex-registry cmpCorr)'
    },
    edrAgreement: {
      label: 'RRacc–EDR Agreement',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Bland–Altman agreement of ACC-respiration vs the breathing peak of the heart-rate spectrum in each 5-min epoch (`respRate`, not the R-peak amplitude rate `edrResp`). It is the AGREEMENT STATISTIC, not a verdict — and measured over 45 real nights the verdict is negative (median r 0.07, LoA −4…+7.5 br/min on a ~16 br/min mean; docs/ECGDEX-RRACC-EDR-AGREEMENT-2026-09-01.md). Read the number; it does not certify either signal'
    },
    /* 🔓 WAS FLAGGED DORMANT — AND THE FLAG WAS FALSE, the same way (see `rraccRate` above). This one
       is surfaced by `_accCardAgreement` ("Disagreement", ecgdex-app.js) AND reaches the node export as
       `respiration.disagreementRatePct`, which is the second half of what `dormant` denies. The grade
       needs no re-adjudication: `heuristic` was already the honest tier for a >3 br/min rule of thumb,
       and the 45-night measurement (median 27 % of pairs over that threshold) is consistent with it. */
    edrDisagree: {
      label: 'EDR Disagreement',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Share of paired epochs with |RRacc − EDR| > 3 br/min, where EDR is the breathing peak of the heart-rate spectrum — an internal rule-of-thumb threshold flag, not a validated agreement statistic (Pearson r / MAE / bias are the agreement stats)'
    },
    /* THE ACC CARD'S POSTURE, registered so it can be badged (DEEP-AUDIT-VI F4). The card surfaces a
       named body position, a tilt angle and per-posture % pills — measurements reaching the eye, so
       the coverage mandate applies and they needed a graded id rather than a deny.
       `experimental`, inherited from the FLEET SIBLING rather than invented here: MotionDex's
       `supineFrac` grades the same gravity-vector quantity `experimental` because the device frame is
       uncalibrated and the named posture is a convention, not a measurement — and a chest strap adds
       mount-orientation dependence on top. The card's own prose has always said so ("Posture
       labelling depends on sensor mounting; tilt angle is mount-independent"); the badge now says it
       where the mandate requires, beside the number. */
    accPosture: {
      label: 'Body position',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'basic',
      evidence: 'experimental',
      cite: 'Gravity-vector body position from the chest-strap accelerometer — UNCALIBRATED device frame, mount-orientation dependent; the named posture is a convention. Fleet sibling: MotionDex supineFrac, same quantity, same tier'
    },
    /* The id is the key in the epochs of the export. The Integrator prints it, and CLS_EV in
       integrator-render.js holds a copy of the tier. */
    motionVote: {
      label: 'Chest motion vote',
      unit: '',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'The motion of the chest accelerometer votes wake or still for each window, with two fixed limits on the scale of the night. It marks the windows that move most, so from about 5 % to 50 % of the windows read wake on every night. It is not a sleep stager.'
    },
    stageConsensus: {
      label: 'Stage Consensus',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'ACC motion-vote vs HRV+EDR hypnogram agreement — directional cross-check, not validated staging'
    },

    /* ── EXPERIMENTAL — plausible ECGDex composite, not externally validated ── */
    afScreen: {
      label: 'AF Screen',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Atrial-fibrillation screen, not diagnostic: Busit 0.3 (Planicka 2026, doi:10.5281/zenodo.25418381), a port of tenhz-af v2.2 that reads the signal in windows of 64 beats. In one blind read the original program found 96.9 % of the fibrillation windows, as a mean over 42 patients. In one held-out read it gave a false alarm for 2 of 560 people at rest without known fibrillation (data Schumann & Bär 2022). The grade stays experimental: no read used a chest strap over a night, and noise or many early beats can read as fibrillation. A clear result does not exclude atrial fibrillation.'
    },
    afRrRule: {
      label: 'AF rule on RR',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'The earlier AF screen of this page, a house rule on the RR intervals (Busit 0.1.1), kept for comparison. It missed its false-alarm gate: 6.07 % of 1121 people of 18 to 92 years without known fibrillation read as possible AF in short recordings at rest (upper limit 7.37 %, gate 2 %; data Schumann & Bär 2022).'
    },
    klopytatPvc: {
      label: 'PVCs (Klopytat)',
      unit: 'beats',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'A second PVC caller: ten small networks read the beat and its neighbours at 130 samples per second, and five more join their answers with the shape and the timing of the beat. On people of another set, it failed: it marked far too many false PVCs. It met its limits only on the records it was built with, and no blind test ran. It also failed its limit for PVCs inside noise. Later work did not pass its own limits. Not a finding.'
    },
    /* The two statistics that the AF screen votes on, and the alternans figure, each print on the
       morphology card. Both statistics carry the tier of the screen that they feed. */
    afIrregularity: {
      label: 'RR irregularity',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Mean coefficient of variation of RR, with the ectopic intervals out, over five neighbour windows of 32 beats — an input of the earlier RR rule, not of the AF screen, and not diagnostic'
    },
    afEntropy: {
      label: 'ΔRR entropy',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Mean normalised Shannon entropy of ΔRR in 25 ms bins, with the ectopic intervals out, over five neighbour windows of 32 beats — an input of the earlier RR rule, not of the AF screen, and not diagnostic'
    },
    twaUv: {
      label: 'T-wave alternans',
      unit: 'µV',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Modified moving average over the ST-T window of one wearable lead, the median over windows of 128 beats, beside a noise control from the same beats — directional only, not diagnostic'
    },
    hrvStability: {
      label: 'HRV Stability',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Overnight slope of the 30-min spread (SD) of ln-RMSSD — a falling spread is the favourable side; ECGDex composite'
    },
    rsaEfficiency: { label: 'RSA Efficiency', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Inspiratory:expiratory HR ratio — cardiorespiratory composite' },

    /* ── MEASURED — raw beat statistics / direct morphology & ectopy ───────── */
    /* ── ID↔EMISSION DRIFT FIXED 2026-10-06 (6 ids) ────────────────────────────────────────────
       These ids were registered under names NOTHING emits, while the value itself is emitted under a
       different name: beatsNN→nBeats · qrs→qrsDur · rAmp→Ramp · tAmp→Tamp · ventRuns→runsGE3 ·
       bigeminy→bigeminyCycles. A cross-node lookup on the OLD name resolved to a tier for a quantity
       that never arrives, which is how `badgeForLabel` fabricates a grade (same mechanism as
       DEEP-AUDIT-V §2.8 F14 below). The label→id map VALUES moved with the ids; the alias KEYS did
       not, because those are the labels consumers actually look up.
       VERIFIED BEFORE RENAMING, per id: the OLD name appears in ZERO committed goldens, ZERO
       provenance records and ZERO `*_DEFS` entries (control: `rmssd` appears in 435 corpus files and
       2 `*_DEFS`, so the search was not blind), and the NEW name is not already registered.
       ⚠️ NOT renamed, deliberately: `crCoupling` (DEEP-AUDIT-V §2.8 F14 already routed its label to
       the separately-registered `crcPLV`, so this is a DUPLICATE to adjudicate, not a drift) and
       CPAPDex's `cmpResidSD` (its value is emitted NESTED as `scale: { residSD }`, a path not a name).
       Both are residue rows, not renames. A name sweep is also how #1455 produced a FALSE `dormant`
       flag (see :68) — so no id here is being declared absent, only re-pointed at what IS emitted. */
    nBeats: { label: 'Beats (NN)', unit: 'beats', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Accepted NN beats after SQI gate — direct count' },
    meanRR: { label: 'Mean RR', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Average NN interval — direct' },
    medianRR: { label: 'Median RR', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: '50th-percentile NN interval — direct' },
    minRR: { label: 'Min RR', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Shortest NN (post-clean) — direct' },
    maxRR: { label: 'Max RR', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Longest NN (post-clean) — direct' },
    longestRR: {
      label: 'Longest interval',
      unit: 'ms',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'measured',
      cite: 'Longest single R-R interval over 2000 ms, as measured, before the clean series repairs it — direct. A pause, a missed beat or a short loss of contact gives the same interval'
    },
    nn50: { label: 'NN50', unit: 'count', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Pairs with |ΔNN| > 50 ms — direct count' },
    cv: { label: 'CV', unit: '%', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Coefficient of variation (SDNN/MeanRR) — direct ratio' },
    qrsDur: {
      label: 'QRS duration',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Ventricular depolarisation width on the median beat; no test against expert marks yet'
    },
    qt: { label: 'QT', unit: 'ms', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Q-onset → T-end (slope) on the median beat; no test against expert marks yet' },
    pr: { label: 'PR interval', unit: 'ms', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'P-onset → QRS-onset on the median beat; no test against expert marks yet' },
    stLevel: { label: 'ST level', unit: 'µV', goodDirection: 'neutral', depth: 'research', evidence: 'experimental', cite: 'ST deviation at J+60 ms vs baseline; no test against expert marks yet' },
    Ramp: { label: 'R amplitude', unit: 'µV', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Median-beat R height — direct' },
    Tamp: { label: 'T amplitude', unit: 'µV', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Median-beat T height — direct' },
    pvc: {
      label: 'PVCs (V)',
      unit: 'beats',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Beats that the classifier marks ventricular; it misses most PVCs against expert labels'
    },
    pac: { label: 'PACs (S)', unit: 'beats', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Beats that the classifier marks supraventricular; many real PVCs land here' },
    couplets: { label: 'Couplets', unit: 'count', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Runs of exactly two marked PVCs; a missed PVC breaks the pair' },
    runsGE3: {
      label: 'Ventr. runs ≥3',
      unit: 'count',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: '≥3 consecutive marked PVCs (NSVT flag); a missed PVC breaks the run'
    },
    bigeminyCycles: {
      label: 'Bigeminy',
      unit: 'cycles',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'N-V alternation cycles over marked PVCs; a missed PVC breaks the cycle'
    },
    cvhrEvents: {
      label: 'CVHR events',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Count of the CVHR cycles that the index divides by hours — the same detector and grade as cvhrIndex'
    },

    /* ── VALIDATED — established time/frequency/geometric HRV & repolarisation  */
    pnn50: { label: 'pNN50', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'pNN50 — % successive NN > 50 ms (Task Force 1996)' },
    pnn20: { label: 'pNN20', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'pNN20 — % successive NN > 20 ms (Mietus 2002, Heart, doi:10.1136/heart.88.4.378)' },
    sdsd: { label: 'SDSD', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'SDSD — SD of successive NN differences, the spread SD1 is built from (Task Force 1996)' },
    guzikIndex: {
      label: 'Guzik index',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Heart-rate asymmetry — share of the NN Poincaré spread above the line of identity (Guzik 2006, Biomed Tech, doi:10.1515/BMT.2006.054)'
    },
    portaIndex: {
      label: 'Porta index',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Heart-rate asymmetry — share of the off-line NN Poincaré points below the line of identity (Porta 2008, Am J Physiol Regul Integr Comp Physiol, doi:10.1152/ajpregu.00129.2008)'
    },
    symDyn0V: {
      label: 'SymDyn 0V',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Symbolic dynamics — share of 3-beat NN words with no change, 6-level quantisation (Porta 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324)'
    },
    symDyn1V: {
      label: 'SymDyn 1V',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Symbolic dynamics — share of 3-beat NN words with one change, 6-level quantisation (Porta 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324)'
    },
    symDyn2LV: {
      label: 'SymDyn 2LV',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Symbolic dynamics — share of 3-beat NN words with two changes in the same direction, 6-level quantisation (Porta 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324)'
    },
    symDyn2UV: {
      label: 'SymDyn 2UV',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Symbolic dynamics — share of 3-beat NN words with two changes in opposite directions, 6-level quantisation (Porta 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324)'
    },
    ulf: {
      label: 'ULF Power',
      unit: 'ms²',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'ULF power — the band at or below 0.003 Hz, from a record of at least 24 h (Shaffer 2017, Front Public Health, doi:10.3389/fpubh.2017.00258), over 60 s bin means'
    },
    lfPeakHz: {
      label: 'LF peak',
      unit: 'Hz',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'LF peak frequency — the largest Lomb–Scargle bin in 0.04–0.15 Hz, the LF centre frequency (Task Force 1996)'
    },
    hfPeakHz: {
      label: 'HF peak',
      unit: 'Hz',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'HF peak frequency — the largest Lomb–Scargle bin in 0.15–0.4 Hz, the HF centre frequency (Task Force 1996)'
    },
    vhf: {
      label: 'VHF Power',
      unit: 'ms²',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'VHF power — Lomb–Scargle power in 0.4–0.5 Hz, outside total power. The band edges are a node convention with no cited definition; null when the series Nyquist sits below 0.5 Hz'
    },
    mseCI: {
      label: 'MSE CI',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Multiscale entropy complexity index — sum of the NN sample entropy over scales 1 to 5 (Costa 2002, Phys Rev Lett, doi:10.1103/PhysRevLett.89.068102; Costa 2005, Phys Rev E, doi:10.1103/PhysRevE.71.021906)'
    },
    qtcFrid: {
      label: 'QTc (Fridericia)',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Fridericia rate-corrected QT, less rate-biased than Bazett; the QT under it has no test against expert marks yet'
    },
    hf: {
      label: 'HF power',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'High-frequency power (0.15–0.4 Hz) — parasympathetic band (Task Force 1996) · calibration corrected 2026-07-19 (§3.1)'
    },
    lf: {
      label: 'LF power',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'Low-frequency power (0.04–0.15 Hz) (Task Force 1996) · calibration corrected 2026-07-19 (§3.1)'
    },
    vlf: {
      label: 'VLF power',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'Very-low-frequency power — resolvable overnight (Task Force 1996) · calibration corrected 2026-07-19 (§3.1)'
    },
    hfnu: { label: 'HF nu', unit: 'nu', goodDirection: 'neutral', depth: 'research', evidence: 'validated', cite: 'HF in normalized units (Task Force 1996)' },
    lfnu: { label: 'LF nu', unit: 'nu', goodDirection: 'neutral', depth: 'research', evidence: 'validated', cite: 'LF in normalized units (Task Force 1996)' },
    totalPower: { label: 'Total power', unit: 'ms²', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'Total spectral power — Lomb–Scargle ∫PSD (Task Force 1996)' },
    sdann: { label: 'SDANN', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'SD of 5-min mean-RR over the night (Task Force 1996)' },
    sdnnIdx: { label: 'SDNN index', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Mean of 5-min SDNNs (Task Force 1996)' },
    triIdx: { label: 'Tri index', unit: '', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'HRV triangular index — geometric (Task Force 1996)' },
    tinn: {
      label: 'TINN',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'TINN — base width of the triangle fitted to the NN histogram, 1/128 s bins (Task Force 1996)'
    },

    /* ── EMERGING — published nonlinear / coupling, device-dependent ───────── */
    sampen: {
      label: 'SampEn',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Sample entropy (m=2, r=0.2·SD) — ECGDex-tuned application, no published normal band at these settings'
    },
    accelCapacity: { label: 'Accel cap', unit: 'ms', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'Heart-rate acceleration capacity (PRSA, Bauer 2006) — sympathetic' },
    pip: { label: 'PIP', unit: '%', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'Percentage of inflection points — RR fragmentation (Costa 2017)' },
    rsaAmplitude: { label: 'RSA amplitude', unit: 'bpm', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Peak-to-trough HR swing across the respiratory cycle' },
    crcPLV: {
      label: 'CRC PLV',
      unit: '',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'RR↔respiration phase-locking value in 60 s windows, band ± 0.05 Hz around the breath rate — a record with no link also gives a value'
    },
    crcLink: {
      label: 'Coupling link',
      unit: '',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'PLV of the record above the PLV of all 19 copies with the breath moved in time — in-house; chance alone shows a link in 1 of 20 nights'
    },
    crcShareAbove: {
      label: 'Windows above chance',
      unit: '',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Share of 60 s windows above the 95th percentile of the 19 moved copies — in-house; chance gives about 0.05'
    },
    /* ADJUDICATED emerging → experimental, 2026-09-02 (DEEP-AUDIT-VI-FOLLOWUPS §1.5, the sibling of
       #1455's `rraccRate` re-tier). Measured against the CPAP device's own mask-on `RespRate.2s`
       channel on 23 co-recorded nights (24 paired, 1 excluded as a genuine refusal), bands frozen before
       the run: MAE **1.82** br/min (bar ≤1.5) · Bland-Altman bias −0.97, LoA [−5.67, +3.73],
       width **9.41** (bar ≤6). Both fail, so the tier claim "externally validated" fails with them.
       ⚠️ `r` is NOT cited as evidence here: the reference varies by only 0.54 br/min SD across
       nights (14.8–16.8), so a correlation is suppressed by range restriction by construction —
       the honest statistics on a near-constant truth are the absolute-agreement ones.
       🔴 The decisive control: a CONSTANT 15.0 br/min — this metric's own hardcoded fallback
       (`ecgdex-dsp.js` respFromEDR) — scores MAE **0.77** against the same reference, and a
       constant 15.8 scores 0.42. The estimator is beaten by the constant it falls back to, with
       ~5× the reference's spread (est SD 2.50 vs 0.54) and misses to 7.4 and 20.0 br/min against a
       truth that never left 14.8–16.8. Directional only — which is what `experimental` means.
       ⚠️ CORRECTED 2026-09-02 (FOLLOWUPS §1.10): the first write of this stamp read n=22 / MAE 1.90 /
       LoA 9.58, having excluded BOTH nights whose rate was exactly 15.0 as fallbacks. Only
       2026-07-02 actually takes the refusal branch; 2026-07-06 MEASURES 15.0. The `=== 15.0` test
       could not tell them apart — which is the very defect §1.10 fixes — so the exclusion is now one
       night and the figures above are the corrected ones. The verdict is unchanged: both bands still
       fail, and the constant still beats the estimator.
       NOTE the sibling `respRate` (line 54) is a DIFFERENT estimator (per-epoch median, not
       whole-record autocorrelation) and is NOT adjudicated by this measurement; it keeps its grade
       until measured on its own.
       🟢 RE-TIERED 2026-12-19, `experimental` → `emerging`, by the grade rule of a stamped
       pre-statement (`pre-statements/2026-12-19-breathing-rate-study.md` + `.result.md`): one run over
       the PhysioNet 2018 challenge set against two effort belts. 813 of the 956 recordings with a belt
       rate had an answer (85.0 %). Bias +0.63 br/min, 83.4 % within 2 br/min, MAE **1.28** against
       **2.19** for the best constant, rank correlation 0.78. All five gates passed.
       ⚠️ The 23-night miss above still stands. It asks whether the rate follows ONE person from night
       to night, where the truth hardly moves, and there a constant is better. The new study compares
       PEOPLE. So `emerging` covers the level of a person, not a change between nights. The ECG of
       the study is from a clinic, not from a chest strap. */
    edrResp: {
      label: 'EDR resp rate',
      unit: 'br/min',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Respiration from R-peak amplitude modulation (EDR) — surrogate. Against two effort belts on 813 clinic recordings: MAE 1.28 br/min (best constant 2.19), 83.4 % within 2. It separates people, not the nights of one person: on 23 CPAP nights of one person it scored MAE 1.82 and a constant 15 scored 0.77'
    },

    /* CPC high-frequency coupling (Thomas 2005). ONLY HFC is registered, and the reason is the
       validation rather than the literature: across 39 nights paired to device-scored ResMed
       residualAHI (1.1-8.0, 7 abnormal-band), HFC falls with apnea burden at r = -0.408
       [-0.641, -0.106], p = 0.009, with Pearson and Spearman agreeing (-0.408 / -0.348) and
       surviving Bonferroni over the four predictors tested. It also beats the incumbent `cvhrIndex`,
       which does not correlate at all (r = -0.151, p = 0.36).
       LFC and VLFC are EXPORTED BUT DELIBERATELY UNREGISTERED. The published prediction that LFC
       rises with apnea burden did NOT hold here (r = -0.045, flat). VLFC is nominally positive
       (r = +0.356, p = 0.025) but fails Bonferroni, and its Pearson/Spearman diverge sharply
       (0.356 vs 0.138), which is the signature of a few high-leverage nights. Decisively, the three
       shares are COMPOSITIONAL — measured to sum to 100.0 +/- 0.1 per night — so HFC falling FORCES
       LFC+VLFC to rise; badging all three would publish one finding as three.
       `emerging`, not higher: this is one subject's corpus against a treated-apnea label, and
       CLAUDE.md §📚 forbids upgrading a badge on "the literature says". */
    cpcHfc: {
      label: 'CPC HFC',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Cardiopulmonary coupling, high-frequency band 0.10-0.40 Hz = stable NREM (Thomas 2005); validated here against device-scored residual AHI, r = -0.408, p = 0.009, n = 39'
    },

    /* ── EXPERIMENTAL — ECGDex composites / single-lead screens ────────────── */
    /* `estAHI` and `apneaRisk` RETIRED 2026-07-31 (ECGDEX-CARDIOPULMONARY-COUPLING §10). Both were
       `cvhrIndex` wearing AHI's units, cut-points and words; §9 measured `cvhrIndex` against
       device-scored residual AHI at r = −0.151 (p = 0.36) over 39 paired nights. `experimental` was
       the right TIER for an unvalidated proxy — but the tier ladder grades how well a metric is
       evidenced, not whether it is the quantity it claims to be, so no badge could have made
       "Est. AHI ≈ 7 /h · Mild" honest. The surviving apnea surfaces are `cvhrIndex` and `cpcHfc`,
       each named for what it measures. See ecgdex-profile.js for why nothing replaced them. */
    sigmaLnRmssd: { label: 'bσ(ln RMSSD)', unit: '/h', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Within-window ln-RMSSD instability slope — ECGDex composite' },
    varLnRmssd: { label: 'bs²(ln RMSSD)', unit: '/h', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Within-window ln-RMSSD variance slope — ECGDex composite' },
    /* `cite` records the NULL explicitly (FOLLOWUPS §4). This rides the `apnea` export block beside
       `cvhrIndex` and `cpc`, which is exactly the context that invites a reader to assume it tracks
       apnea burden. Measured against device-scored residual AHI over the same 39 paired nights that
       validated `cpcHfc`, it does not. Tier UNCHANGED — `experimental` never rested on an AHI claim
       — but the cite now says so, so nobody promotes it on the assumption. */
    surgeEsc: {
      label: 'Surge escalation',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Overnight CVHR-surge escalation trend — ECGDex composite. NOT an apnea-burden marker: r = −0.095 (p = 0.56) vs device-scored residual AHI, 39 nights'
    },

    /* ── HEURISTIC — population projections / staging estimates ────────────── */
    /* ANS Age REMOVED 2026-06-21 (external-review WP-A). VO₂ + HR-derived sleep
     staging DEMOTED to research depth (never hero/KPI): cardiorespiratory
     staging is not EEG-validated. See DEX-METRIC-REMOVAL-AUDIT-BRIEF.md. */
    restingHR: { label: 'Resting HR', unit: 'bpm', goodDirection: 'down', depth: 'basic', evidence: 'heuristic', cite: 'Nocturnal-floor resting-HR estimate — population-anchored' },
    expRmssd: {
      label: 'Expected rMSSD',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'App estimate of rMSSD for the age — a line of the app with no source; it grades nothing'
    },
    vo2base: { label: 'VO₂max base', unit: 'ml/kg/min', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Uth–Sørensen HRmax/HRrest estimate — population proxy, not CPET' },
    vo2adj: { label: 'VO₂max adj', unit: 'ml/kg/min', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'HRV-adjusted VO₂max estimate — population proxy, not CPET' },
    totSleep: {
      label: 'Total sleep',
      unit: 'min',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'REM plus NREM minutes of the built-in stage network — an estimate from the beat series, not EEG staging'
    },
    remMin: {
      label: 'REM',
      unit: 'min',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'REM minutes of the built-in stage network — an estimate from the beat series, not EEG'
    },
    /* THE STAGE CHIPS READ THE BUILT-IN STAGE NETWORK, so each carries that series' grade. Light and
       deep sleep are ONE count: the deep amount of the network is not validated (owner ruling
       2026-11-29), and this node has no deep minute entry and no light minute entry. */
    nremMin: {
      label: 'Light + Deep',
      unit: 'min',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Light and deep sleep minutes of the built-in stage network as one count — the deep amount is not validated'
    },
    wakeMin: {
      label: 'Wake',
      unit: 'min',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Wake minutes of the built-in stage network inside the scored span — an estimate from the beat series, not EEG'
    },
    /* THE UNSTAGED CHIP (Shrike 922): the minutes of the night that the stage network did not score.
       The count reads the same network answer as the three chips beside it, so it carries the same
       grade. */
    unstagedMin: {
      label: 'Unstaged',
      unit: 'min',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Minutes of the night that the built-in stage network did not score — read from the same network answer as the stage chips'
    },
    /* THE BUILT-IN STAGE NETWORK'S SERIES — the stage answer of this node
       (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, unit KL-2). `experimental`, and not higher: the
       release measured the strap line blind with these networks AVERAGED WITH the waveform networks,
       on sleep-laboratory leads, with the nights scored in padded batches. This page carries the
       feature networks only and scores a chest-strap night alone. None of the three differences has
       a measured score on this device. The surface publishes the series and NO stage amount. */
    stageNet: {
      label: 'Built-in stage network',
      unit: '',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Four classes a 30 s epoch from the Klimbat strap feature network (release v0.4.0, five members averaged), scored after the night from the beat series. Planicka M. Klimbat Heart: sleep staging from one ECG lead, fitted on open data only: a network, a chest-strap version and a closed-form stager.'
    }
  };

  /* ── Alias map: UI label (as rendered today) → registry id ───────────────── */
  var ECG_LABEL_ALIAS = {
    // §6.5 — the ectopy chart card renders "PVC burden" and fell through to the `experimental`
    // fallback while the registry grades the metric `measured`. No new entry: an alias, so the card
    // inherits the graded tier by construction instead of minting its own.
    'pvc burden': 'ectopy',
    'pvc load': 'ectopy',
    rmssd: 'rmssd',
    'rmssd (med)': 'rmssd',
    'rmssd (median)': 'rmssd',
    sdnn: 'sdnn',
    'sdnn (med)': 'sdnn',
    'sdnn (median)': 'sdnn',
    'ln rmssd': 'lnRMSSD',
    lnrmssd: 'lnRMSSD',
    'ln(rmssd)': 'lnRMSSD',
    'mean hr': 'hr',
    hr: 'hr',
    'dfa α1': 'dfaAlpha1',
    'dfa a1': 'dfaAlpha1',
    'dfa alpha1': 'dfaAlpha1',
    dfaα1: 'dfaAlpha1',
    'dfa α2': 'dfaAlpha2',
    'dfa a2': 'dfaAlpha2',
    'dfa alpha2': 'dfaAlpha2',
    dfaα2: 'dfaAlpha2',
    qtc: 'qtc',
    'qtc (bazett)': 'qtc',
    'qtc bazett': 'qtc',
    'cvhr index': 'cvhrIndex',
    cvhr: 'cvhrIndex',
    'decel. capacity': 'decelCapacity',
    'decel. cap.': 'decelCapacity',
    'decel capacity': 'decelCapacity',
    'decel cap.': 'decelCapacity',
    'decel cap': 'decelCapacity',
    'resp rate': 'respRate',
    sd1: 'sd1',
    sd2: 'sd2',
    'sd1/sd2': 'sd1sd2',
    'ellipse area': 'ellArea',
    /* RE-POINTED 2026-10-10, by DEEP-AUDIT-V §2.8 F14's own method: verified against the value the
       render site actually passes. `ecgdex-app.js:651` renders the label 'CR Coupling' with
       `r.crc.crcPLV` — so the label resolved to `crCoupling` while the NUMBER shown came from
       `crcPLV`. Both were `emerging`, so nothing was visibly mis-graded; the binding was still wrong
       and would have mis-graded the moment either tier moved. F14 fixed exactly this for the sibling
       label 'plv surge vs base' and left this alias behind. */
    'cr coupling': 'crcPLV',
    'rsa efficiency': 'rsaEfficiency',
    'lf/hf': 'lfhf',
    'beats (nn)': 'nBeats',
    beats: 'nBeats',
    'mean rr': 'meanRR',
    'median rr': 'medianRR',
    'min rr': 'minRR',
    'max rr': 'maxRR',
    'longest interval': 'longestRR',
    nn50: 'nn50',
    cv: 'cv',
    'qrs duration': 'qrsDur',
    qrs: 'qrsDur',
    qt: 'qt',
    'pr interval': 'pr',
    'st level': 'stLevel',
    'r amplitude': 'Ramp',
    't amplitude': 'Tamp',
    'pvcs (v)': 'pvc',
    'pacs (s)': 'pac',
    couplets: 'couplets',
    'ventr. runs ≥3': 'runsGE3',
    bigeminy: 'bigeminyCycles',
    'cvhr events': 'cvhrEvents',
    pnn50: 'pnn50',
    pnn20: 'pnn20',
    sdsd: 'sdsd',
    'guzik index': 'guzikIndex',
    guzikindex: 'guzikIndex',
    'porta index': 'portaIndex',
    portaindex: 'portaIndex',
    'symdyn 0v': 'symDyn0V',
    symdyn0v: 'symDyn0V',
    'symdyn 1v': 'symDyn1V',
    symdyn1v: 'symDyn1V',
    'symdyn 2lv': 'symDyn2LV',
    symdyn2lv: 'symDyn2LV',
    'symdyn 2uv': 'symDyn2UV',
    symdyn2uv: 'symDyn2UV',
    'ulf power': 'ulf',
    'lf peak': 'lfPeakHz',
    'hf peak': 'hfPeakHz',
    'vhf power': 'vhf',
    'mse ci': 'mseCI',
    mseci: 'mseCI',
    'qtc (fridericia)': 'qtcFrid',
    'hf power': 'hf',
    'lf power': 'lf',
    'vlf power': 'vlf',
    // CPC HFC — only the HFC band is a registered metric (see the note at cpcHfc); LFC/VLFC are
    // exported unbadged, so they deliberately have NO alias and resolve to null.
    'cpc hfc': 'cpcHfc',
    hfc: 'cpcHfc',
    'hf nu': 'hfnu',
    'lf nu': 'lfnu',
    'total power': 'totalPower',
    sdann: 'sdann',
    'sdnn index': 'sdnnIdx',
    'tri index': 'triIdx',
    tinn: 'tinn',
    sampen: 'sampen',
    'accel cap': 'accelCapacity',
    pip: 'pip',
    'rsa amplitude': 'rsaAmplitude',
    'crc plv': 'crcPLV',
    /* DEEP-AUDIT-V §2.8 F14 — the advanced table renders this label for `r.crc.plvDuringSurges /
       r.crc.plvBaseline`, i.e. the SAME phase-locking value `crcPLV` registers. Unresolved it took
       badgeForLabel's fabricated-`experimental` path, silently (that branch bypasses
       MetricRegistry.entry's console.warn) — while CPAPDex, the BORROWING node, renders the same
       quantity at `emerging` citing ECG_REGISTRY as the authority. The owner node under-graded what
       its own consumer graded correctly. Aliased to crcPLV (:173), NOT crCoupling — verified against
       the value the render site actually passes. */
    'plv surge vs base': 'crcPLV',
    'coupling link': 'crcLink',
    'windows above chance': 'crcShareAbove',
    'edr resp rate': 'edrResp',
    /* THE ACC CROSS-CHECK CARD'S OWN STRINGS (DEEP-AUDIT-VI F4). The card renders prose labels, not
       registry labels — 'ACC breathing', 'ECG/EDR breathing', 'Δ br/min' — so every one of them
       resolved to nothing and the chips shipped unbadged while the registry graded all three. Aliased
       to the ids that OWN each quantity, verified against the value each chip prints. */
    'acc breathing': 'rraccRate',
    'ecg/edr breathing': 'edrResp',
    'δ br/min': 'edrAgreement',
    'body position': 'accPosture',
    posture: 'accPosture',
    /* 'cvhr/h' is the hero subscore's short label. It resolves to `cvhrIndex` so that surface is
       BADGED — it previously read 'Apnea/h', which mapped to nothing, so the mandate-required badge
       silently rendered empty (CLAUDE.md §🎫). Retired alongside it: 'est. ahi' / 'apnea risk'. */
    'cvhr/h': 'cvhrIndex',
    'bσ(ln rmssd)': 'sigmaLnRmssd',
    'bs²(ln rmssd)': 'varLnRmssd',
    'surge escalation': 'surgeEsc',
    'resting hr': 'restingHR',
    'rest hr': 'restingHR',
    'expected rmssd': 'expRmssd',
    'vo₂max base': 'vo2base',
    'vo₂max adj': 'vo2adj',
    'vo₂max est': 'vo2adj',
    'total sleep': 'totSleep',
    nrem: 'nremMin',
    'light + deep': 'nremMin',
    rem: 'remMin',
    'total steps': 'steps',
    steps: 'steps',
    '% analyzable': 'analyzable',
    analyzable: 'analyzable',
    coverage: 'coverage',
    'beat coverage': 'coverage',
    correctionRate: 'correctionRate',
    'correction rate': 'correctionRate',
    correction: 'correctionRate',
    'mean sqi': 'meanSQI',
    ectopy: 'ectopy',
    // ACC companion cross-checks — both the section-card titles and their dense sub-stats
    'acc respiratory rate (rracc)': 'rraccRate',
    'acc resp rate': 'rraccRate',
    rracc: 'rraccRate',
    'rracc vs edr agreement': 'edrAgreement',
    'rracc–edr agreement': 'edrAgreement',
    'pearson r': 'edrAgreement',
    'mae br/min': 'edrAgreement',
    disagreement: 'edrDisagree',
    'mean δ (bias)': 'edrAgreement',
    'sleep-stage consensus (acc motion vote)': 'stageConsensus',
    'stage consensus': 'stageConsensus',
    'staging consensus': 'stageConsensus',
    'af screen': 'afScreen',
    'af rule on rr': 'afRrRule',
    'pvcs (klopytat)': 'klopytatPvc',
    'rr irregularity': 'afIrregularity',
    'δrr entropy': 'afEntropy',
    't-wave alternans': 'twaUv',
    'hrv stability': 'hrvStability',
    /* The network card's own heading, so the series' badge resolves from the label the card renders
       and not from the fallback grade. */
    'built-in stage network': 'stageNet'
  };

  function _norm(s) {
    var out = String(s == null ? '' : s).toLowerCase();
    // Strip tags until STABLE, as motiondex-registry.js does: one `<[^>]*>` pass leaves a tag
    // that a nested `<<b>b>` rebuilds (CodeQL js/incomplete-multi-character-sanitization).
    var prev;
    do {
      prev = out;
      out = out.replace(/<[^>]*>/g, '');
    } while (out !== prev);
    return out.replace(/\s+/g, ' ').trim();
  }

  /* idForLabel(label) → registry id | null */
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
    if (label != null && ECG_REGISTRY[label]) return String(label);
    var k = _norm(label);
    if (ECG_REGISTRY[k]) return k;
    if (ECG_LABEL_ALIAS[k]) return ECG_LABEL_ALIAS[k];
    /* A REGISTRY ENTRY'S OWN `label` IS AN AUTHORITY (DEEP-AUDIT-V §2.8). Resolution checked the
       key and the alias map but never the entries' declared labels — so OXY_REGISTRY.meanPi,
       whose label is literally 'Perfusion Idx' and whose grade is `measured`, did not resolve
       from that exact string and rendered a fabricated `experimental` disc. Matching an entry
       to its own label invents nothing; it uses the grade the registry already declared. Built
       lazily and cached, and it runs LAST so an explicit alias always wins. */
    if (!_labelIdx) {
      _labelIdx = {};
      for (var _lk in ECG_REGISTRY) {
        var _le = ECG_REGISTRY[_lk];
        if (_le && _le.label) {
          var _ln = _norm(_le.label);
          if (_ln && !(_ln in _labelIdx)) _labelIdx[_ln] = _lk;
        }
      }
    }
    return _labelIdx[k] || null;
  }

  /* Pure metadata labels (not metrics) — never badge these even with fallback. A WITHHELD-NOTICE
     row belongs here too. `Intervals (QRS/QT/PR)` stands in for three metrics when no median beat
     was built, so the row carries the word `withheld` and no number at all. A disc there grades an
     ABSENCE (∅), and the fallback disc graded it `experimental` — a tier for a measurement that
     does not exist. The fallback itself stays: a label with no entry must fail VISIBLY (owner,
     2026-08-16). ABSENCE-SURVEY key 794ba2af33dd; the label population is pinned in
     tests/dex-tests.js. */
  var _META_DENY = {
    date: 1,
    start: 1,
    end: 1,
    source: 1,
    'sample rate': 1,
    recording: 1,
    'active flags': 1,
    tier: 1,
    duration: 1,
    scenario: 1,
    metric: 1,
    'vo₂max gt': 1,
    'vo2max gt': 1,
    'intervals (qrs/qt/pr)': 1
  };

  /* badgeForLabel(label, fallback) → '<span class="ev …">' | '' — resolves a label
   to its registry id → evidence → MetricRegistry.badge, to place an evidence dot
   IMMEDIATELY BEFORE the label (CLAUDE.md coverage mandate). */
  function badgeForLabel(label, fallback) {
    if (!global.MetricRegistry) return '';
    var n = _norm(label);
    // section separators ('— Cardiac / HRV —', '— Morphology —') and empty rows never badge
    if (n === '' || n.charAt(0) === '\u2014' || n.charAt(0) === '\u2192') return '';
    var id = idForLabel(label);
    if (!id) {
      if (fallback && !_META_DENY[n]) return global.MetricRegistry.badge('experimental', '');
      return '';
    }
    var d = global.MetricRegistry.entry(ECG_REGISTRY, id);
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  /* depthForLabel(label) → 'basic'|'advanced'|'research'|null */
  function depthForLabel(label) {
    var id = idForLabel(label);
    if (!id) return null;
    return global.MetricRegistry ? global.MetricRegistry.entry(ECG_REGISTRY, id).depth : null;
  }

  global.ECG_REGISTRY = ECG_REGISTRY;
  global.EcgRegistry = {
    REGISTRY: ECG_REGISTRY,
    ALIAS: ECG_LABEL_ALIAS,
    idForLabel: idForLabel,
    badgeForLabel: badgeForLabel,
    depthForLabel: depthForLabel
  };
})(window);
