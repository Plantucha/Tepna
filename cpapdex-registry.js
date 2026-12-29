/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   CPAPDex · METRIC REGISTRY DATA  (cpapdex-registry.js)
   ────────────────────────────────────────────────────────────────────────
   The per-node DATA map for the System-Cohesion layer (SYSTEM-COHESION-BRIEF
   §1 + §3) — the exact sibling of oxydex-registry.js. LOCAL to CPAPDex (the
   SHARED badge/legend/tier/persistence logic lives in metric-registry.js).

   Each entry carries label/unit/goodDirection PLUS the two cohesion axes:
     • depth    ∈ basic | advanced | research          → disclosure tiering
     • evidence ∈ measured | validated | emerging | experimental | heuristic
     • cite     → short provenance (hover).

   Evidence taxonomy for CPAPDex (CPAPDEX-KICKOFF Step 3):
     measured     : device-scored EVE/CSL event indices (the AirSense's own
                    firmware scoring, which this node INGESTS and does not
                    compute; no person reviewed it) + direct PLD channel stats (pressure, leak, EPR,
                    resp-rate, tidal volume, snore) + SA2 raw oximetry stats.
     validated    : externally-validated derived metrics — CMS compliance, the
                    24 L/min large-leak quality threshold, flow-derived breath
                    rate, AASM ODI/T90 on the oximetry lane.
     emerging     : flow-limitation index, I:E ratio (device/method-dependent).
     experimental : node composites — leak CV, minute-ventilation stability,
                    snore↔pressure correlation.

   PHASE-9 EMIT / FRAME-SHAPE (SIGNAL-ADAPTER-PHASE9 node 4/4 · decision owned by
   GENERIC-EMIT-GATE-FOLLOWUPS-I §1 — recorded here so the next coder doesn't assume
   the FRAME is event-bearing): a `SignalFrame` has no event carrier, but CPAPDex's
   headline value is the device-scored EVE/CSL events above (graded `measured`). So
   the canonical `cpap` SignalFrame (signal-spec.js) carries the 25 Hz BRP FLOW
   waveform in `samples` (so it validates) and the decoded multi-signal set(s) —
   incl. the EVE/CSL annotations — ride as a `frame.edfSets` SIDECAR (the ECG
   deviceRR/ACC pattern). CPAPDex.compute (cpapdex-dsp.js) reads the sidecar →
   buildNight → CpapFusion.cpapBuildExport (ONE event source; byte-identical to the
   app's exportNight). EDF is BINARY + multi-file, so CPAPDex has NO text-stream
   adapter (the readAsText host boundary can't carry it — the app owns binary
   ingest); it goes emittable via SignalOrchestrate.canEmit('cpap') + the generic-
   emit gate's DRIVER-2 provider, not a DRIVER-1 adapter. The EXPORT itself IS
   event-bearing (ganglior_events) — only the INGEST frame is flow+sidecar.
   Load AFTER metric-registry.js, BEFORE cpapdex-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var CPAP_REGISTRY = {
    /* THE SHARED SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7). The ids are the ones
       `sq-table.js` names in `SQ_ROWS`. A fact this node cannot hold keeps the grade of the
       measurement, with a null value and its named reason beside it (§∅). */
    meanSQI: {
      label: 'Node SQI',
      emittedAt: 'signalQuality.channels.leak.nodeSqi.value',
      unit: '0–1',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Seal score of the mask over the assessed sessions — 1 minus the share of mask-on leak samples over 24 L/min. A rule on the leak channel, not a validated quality score'
    },
    coverage: {
      label: 'Coverage',
      emittedAt: 'signalQuality.channels.flow.coverage.value',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Time with a reading against the time the session files declare — direct count'
    },
    sqEpochs: {
      label: 'Epoch population',
      emittedAt: 'signalQuality.channels.flow.epochs.value',
      unit: 'sessions',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Sessions of the night whose files carry the channel — direct count'
    },
    sqTiming: {
      label: 'Axis rate',
      emittedAt: 'signalQuality.channels.flow.timing.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Device rate against a host stamp — absent here, because the files of the machine carry one clock'
    },
    sqDrift: {
      label: 'Night drift',
      emittedAt: 'signalQuality.channels.flow.drift.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Rate walk over the night against a named reference — absent here, because one clock reaches this node'
    },
    sqReference: {
      label: 'Reference Δ',
      emittedAt: 'signalQuality.channels.flow.reference.value',
      unit: 'unit of the channel',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Difference against a second instrument — absent here, because no second instrument measures these channels'
    },
    sqFlatline: {
      label: 'Flatline',
      emittedAt: 'signalQuality.channels.flow.flatline.value',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Samples inside a run of one unchanged value longer than the limit of the channel — direct count'
    },
    sqRail: {
      label: 'Rail',
      emittedAt: 'signalQuality.channels.flow.rail.value',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Samples at the physical bound the file declares — direct count'
    },
    sqSnr: {
      label: 'In-band SNR',
      emittedAt: 'signalQuality.channels.flow.snr.value',
      unit: 'ratio',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'In-band against out-of-band power — absent here, because this node computes no such ratio'
    },
    sqMains: {
      label: 'Mains ratio',
      emittedAt: 'signalQuality.channels.flow.mains.value',
      unit: 'ratio to in-band power',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mains-band against in-band power — absent here, because 25 samples per second cannot hold a mains line'
    },
    sqSidecarState: {
      label: 'Sidecar state',
      emittedAt: 'signalQuality.sidecars.0.state',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Whether the clock companion of the night reached this node — direct read'
    },
    /* ── DEVICE SUMMARY (STR.edf — device-declared / device-scored, not waveform-derived) ── */
    deviceMode: {
      label: 'Device Mode',
      unit: '',
      goodDirection: 'neutral',
      depth: 'basic',
      evidence: 'measured',
      cite: 'Therapy mode DECLARED by the device (STR.edf OPERATING_MODE) — the declared mode, not the inferred classifyMode'
    },
    deviceRera: {
      label: 'Device RERA',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Respiratory-effort-related arousals per hour — the device daily summary (STR.edf RIN). The same device events, read from the EVE annotations, give reraIndex'
    },
    deviceCsr: {
      label: 'Device CSR',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Cheyne-Stokes respiration scored by the device, as a share of therapy time (STR.edf CSR minutes / Duration minutes) — a cross-check on CPAPDex’s own CSR'
    },
    deviceCsrMin: {
      label: 'Device CSR Time',
      unit: 'min',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Minutes of Cheyne-Stokes respiration scored by the device for the day (STR.edf CSR, as written)'
    },
    csrPbDelta: {
      label: 'CSR↔PB Cross-Check',
      unit: 'pp',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Device STR CSR% minus CPAPDex CSL periodic-breathing% (deviceCsr − periodicBreathingPct). A DECLARE-never-correct corroboration read across two device channels. Cheyne-Stokes ⊂ periodic breathing, so PB ≥ CSR is expected/benign; CSR substantially exceeding PB (positive delta beyond the band) is the discrepancy — we under-detected the device’s CS finding. Band = max(2 pp, 50% of the larger). Never modifies a metric.'
    },
    /* ── USAGE & ADHERENCE ──────────────────────────────────────────────── */
    usageHours: { label: 'Usage Hours', unit: 'hr', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Total mask-on hours (pressure > 0) — direct recording stat' },
    recordedHours: {
      label: 'Recorded hours',
      unit: 'hr',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Sum of the session wall spans — direct recording stat. Not mask-on time: usageHours holds that'
    },
    compliancePct: {
      label: '30-Day Compliance',
      unit: '%',
      goodDirection: 'up',
      depth: 'basic',
      evidence: 'validated',
      cite: 'Nights ≥4 h / nights with a usage datum, over the last 30 calendar nights that end at the last loaded one; the recorded and calendar counts travel beside it. CMS PAP adherence: ≥4 h per night on 70% of nights in a consecutive 30-day period, in the first 3 months of use (CMS fact sheet ICN 905064)'
    },
    maskOnLatency: { label: 'Mask-On Latency', unit: 'min', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Time to first delivered pressure — direct' },

    /* ── PRESSURE PROFILE ───────────────────────────────────────────────── */
    medianPressure: { label: 'Median Pressure', unit: 'cmH₂O', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'P50 of delivered pressure (mask-on) — direct PLD channel' },
    p95Pressure: { label: '95th-%ile Pressure', unit: 'cmH₂O', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'P95 delivered pressure — direct PLD channel' },
    pressureRange: {
      label: 'Pressure Range',
      unit: 'cmH₂O',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      // NOT "auto-titration spread" — that read is retired (CPAP-REAL-CORPUS §F2). This
      // IQR is dominated by EPR's per-breath expiratory dips, so it does NOT isolate
      // auto-titration; pressureEnvIqr does.
      cite: 'IQR (P75−P25) of delivered pressure — includes EPR breath-to-breath swing'
    },
    pressureEnvIqr: {
      label: 'Pressure Envelope',
      unit: 'cmH₂O',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'measured',
      cite: 'IQR across 5-min P90 windows of delivered pressure — the EPR-immune, minutes-scale spread the CPAP-vs-APAP mode call is made on (CPAP-REAL-CORPUS §F2)'
    },
    eprDelta: { label: 'EPR Delta', unit: 'cmH₂O', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Median (Press − EprPress) — expiratory pressure relief depth' },
    epap95: {
      label: '95th-%ile EPAP',
      unit: 'cmH₂O',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'measured',
      cite: 'P95 expiratory pressure — dedicated EPAP lane on bilevel/BiPAP, else the EPR-relieved expiratory pressure (ready for machines without EPR)'
    },

    /* ── RESIDUAL EVENTS (device-scored EVE/CSL) ────────────────────────── */
    residualAHI: {
      label: 'Residual AHI',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'basic',
      evidence: 'measured',
      cite: '(OA+CA+H)/usage h — AirSense firmware-scored EVE. Machine-scored, may undercount vs manual PSG; target <5 on therapy'
    },
    deviceEvents: {
      label: 'Device events',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Count of the events in the device EVE lane — firmware-scored, a direct read of the file'
    },
    centralIndex: {
      label: 'Central Apnea Index',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'basic',
      evidence: 'measured',
      cite: 'CA/usage h — device-scored. Elevated on CPAP may signal treatment-emergent central apnea (TECA); >5 warrants clinical review. This index does not select a therapy. Adaptive servo-ventilation (ASV) increased mortality in heart failure with LVEF ≤45 % and mostly central events in SERVE-HF (Cowie et al. 2015, N Engl J Med, doi:10.1056/NEJMoa1506459)'
    },
    obstructiveIndex: { label: 'Obstructive Index', unit: '/hr', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'OA/usage h — device-scored EVE' },
    hypopneaIndex: { label: 'Hypopnea Index', unit: '/hr', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'H/usage h — device-scored EVE' },
    reraIndex: {
      label: 'RERA Index',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'measured',
      cite: 'RERA/usage h — device-scored EVE annotations (ResMed writes them as "Arousal"); the STR.edf RIN counts the same events. Not all machines report it'
    },
    periodicBreathingPct: { label: 'Periodic Breathing', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: '% therapy in CSL Cheyne-Stokes/PB spans — device-scored' },

    /* ── LEAK DYNAMICS ──────────────────────────────────────────────────── */
    medianLeak: {
      label: 'Median Leak',
      unit: 'L/min',
      goodDirection: 'down',
      depth: 'basic',
      evidence: 'measured',
      cite: 'P50 mask leak (mask-on), L/s→L/min. Intentional vent leak (mask-dependent, ~20–40 L/min) is excluded by ResMed before reporting'
    },
    p95Leak: { label: '95th-%ile Leak', unit: 'L/min', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'P95 mask leak — direct PLD channel' },
    maxLeak: { label: 'Max Leak', unit: 'L/min', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Peak mask leak — direct PLD channel' },
    largeLeakPct: {
      label: 'Large Leak %',
      unit: '%',
      goodDirection: 'down',
      depth: 'basic',
      evidence: 'validated',
      cite: '% therapy > 24 L/min (ResMed large-leak threshold). Above this, events are not reliably scored — residual AHI becomes untrustworthy'
    },
    leakCV: { label: 'Leak CV', unit: '%', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'SD/mean of leak — internal seal-stability composite' },

    /* ── VENTILATION ────────────────────────────────────────────────────── */
    respRateMedian: { label: 'Resp Rate', unit: '/min', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'P50 device respiratory rate — direct PLD channel' },
    respRateRange: { label: 'Resp Rate Range', unit: '/min', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'IQR of device respiratory rate' },
    tidVolMedian: { label: 'Tidal Volume', unit: 'L', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'P50 device tidal volume — direct PLD channel' },
    minVentMedian: { label: 'Minute Ventilation', unit: 'L/min', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'P50 device minute ventilation — direct PLD channel' },
    minVentStability: {
      label: 'MinVent Stability',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'CV of minute ventilation — internal ventilation-stability composite'
    },

    /* ── FLOW LIMITATION & SNORE ────────────────────────────────────────── */
    flowLimMean: { label: 'Flow Limitation', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Mean device flow-limitation index — device-derived, less standardized' },
    flowLimitedPct: { label: 'Flow-Limited %', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: '% therapy with flow-limitation > 0.3 — device-derived' },
    snorePct: { label: 'Snore %', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: '% therapy with device snore index > 0.2 — direct PLD channel' },
    snorePressureCorr: {
      label: 'Snore↔Pressure',
      unit: 'r',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pearson(snore, pressure) — internal pressure-adequacy composite'
    },

    /* ── FLOW-DERIVED BREATH DETECTION (CPAPDex computes from 25 Hz BRP) ─── */
    breathCount: {
      label: 'Breath Count',
      unit: 'count',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Zero-crossing breaths on detrended 25 Hz flow — no external reference compares the count'
    },
    breathRate: {
      label: 'Breath Rate',
      unit: '/min',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Flow-derived breath rate — compared with the device rate only, which reads the same flow; no external reference'
    },
    ieRatio: { label: 'I:E Ratio', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Inspiratory/expiratory flow-time ratio — method-dependent' },

    /* ── OXIMETRY QC LANE (SA2 — only when oximeter connected) ──────────── */
    odi: { label: 'ODI', unit: '/hr', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'AASM 3% oxygen-desaturation index (self-gated) — SA2 lane' },
    odi4: {
      label: 'ODI-4',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'Cross-node display of the OxyDex 4% oxygen-desaturation index — tier inherited from OXY_REGISTRY.odi4 (validated). It counts fewer falls than the 3% ODI, so it takes no band and no AHI verdict here.'
    },
    t90Pct: { label: 'T90', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: '% valid SpO₂ samples below 90% — SA2 lane' },
    spo2Nadir: { label: 'SpO₂ Nadir', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Lowest valid SpO₂ — direct SA2 reading' },
    spo2Mean: { label: 'Mean SpO₂', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Mean valid SpO₂ — direct SA2 reading' },
    pulseMedian: { label: 'Pulse', unit: 'bpm', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Median in-band pulse — direct SA2 reading' },
    pulseRange: { label: 'Pulse Range', unit: 'bpm', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'P95−P5 of in-band pulse — direct SA2 reading' },

    /* ── CROSS-NODE DISPLAY (BADGE-COVERAGE-AUDIT §5, corrected on execution) ──────────────────
       The "Cross-Node Corroboration" card renders values CPAPDex does NOT compute — every tile is
       source-attributed with an `xn-tag` reading ECG. None of them had an entry here, so
       `CpapRegistry.evBadge(id)` fell through `MetricRegistry.entry`'s unknown-id path, which
       fabricates `evidence:'experimental'`, sets `_missing:true` that no caller reads, and emits one
       console.warn. That is not a MISSING badge — it is a WRONG one. ECG_REGISTRY grades rMSSD
       `validated`; the tile captioned "real RR-based HRV" rendered it `experimental`, an under-grade
       of two tiers on a correctly-computed number, which §🎫 rates as severe as a wrong unit.
       Every tier below is INHERITED VERBATIM from a NAMED ECG_REGISTRY sibling — never assigned here.
       §🎫: a metric's tier is a NODE fact and the owner is ECGDex. If ECGDex re-grades one of these,
       this must follow (same discipline as the `registry-defs-parity` projection gate). The
       `no-fabricated-tier` gate in tests/dex-tests.js keeps the fall-through unreachable. ── */
    rmssd: {
      label: 'RMSSD',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'Cross-node display of ECGDex rMSSD — tier inherited from ECG_REGISTRY.rmssd (validated). CPAPDex does not compute it.'
    },
    peerOverlap: {
      label: 'Peer overlap',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Share of the therapy night that the peer recording covers — direct arithmetic on the two clock windows.'
    },
    apneaSurgeMatch: {
      label: 'Apnea-surge match',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Share of device-scored apneas with an ECGDex autonomic surge inside the shared gate. Shown only above the chance level of shifted surges (p < 0.05). Takes the weaker tier of its two inputs: ECG_REGISTRY.cvhrIndex (emerging).'
    },
    cvhrIndex: {
      label: 'CVHR Index',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Cross-node display of ECGDex CVHR index — tier inherited from ECG_REGISTRY.cvhrIndex (emerging). Cyclic variation, NOT an apnea count.'
    },
    respRateSd: {
      label: 'Resp-rate SD',
      unit: 'br/min',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Cross-node display of the dispersion of ECGDex resp rate — tier inherited from ECG_REGISTRY.respRate (emerging).'
    },
    plvDrop: {
      label: 'Coupling drop',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Cross-node display of ECGDex cardioresp phase-lock loss — tier inherited from ECG_REGISTRY.crcPLV (emerging).'
    },
    nights: {
      label: 'Nights',
      unit: 'count',
      goodDirection: 'up',
      depth: 'basic',
      evidence: 'measured',
      cite: 'Count of recordings folded into the multi-night view — directly observed, a count of files and not of marked events.'
    },
    eventConf: {
      label: 'Event confidence',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Weight this node assigns to an event, 0 to 1 — set by rule, not fitted to scored events'
    },
    eventSqi: {
      label: 'Event signal quality',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: '1 minus the large-leak share of the session — a rule on the leak channel, not a validated quality score'
    },

    /* ── LIVE-vs-SD COMPARATOR (cpapCompare — a BLE-captured night vs the device's own SD-card BRP) ──
       Every number here is a direct regression/agreement statistic over the two recordings' overlapping
       flow, on the device clock (Clock Contract §5). goodDirection is 'neutral' for the identity targets
       (scale→1, bias→0, offset→0): a value is not "better" high or low, it is closer to or further from
       agreement — the badge reports the tier, the card's own copy says which way agreement lies. */
    cmpScale: {
      label: 'Live/SD Scale',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Regression slope of SD-card flow on BLE-live flow over the aligned overlap (OLS, no Pearson r). 1.00 = amplitude identity; a systematic gain difference reads directly.'
    },
    /* 🔗 EMITTED AT A NESTED PATH — NOT dormant. `cpapdex-cross.js:727` emits
       `scale: { a, b, residSD }`, so the value exists and ships; only the flat name does not. Verified
       2026-10-10 by walking `scale.residSD` on a committed export (`cpapdex_comparator_golden.json`
       → 0.00086746…), and the resolvability gate asserts that walk. A flat rename to `residSD` would
       still match no top-level key, which is why the PATH is declared instead of a name. */
    cmpResidSD: {
      emittedAt: 'scale.residSD',
      label: 'Scale Residual SD',
      unit: 'L/s',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'SD of the live-vs-SD regression residual — the sample-by-sample disagreement the scale does not explain. Lower = tighter reproduction.'
    },
    cmpBias: {
      label: 'Live−SD Bias',
      unit: 'L/s',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Bland–Altman mean difference (live − SD) over the overlap. 0 = no systematic offset; above 0 the live path reads higher. L/s for the flow, cmH₂O for the pressure.'
    },
    cmpLoA: {
      label: 'Limits of Agreement',
      unit: 'L/s',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Bland–Altman ±1.96·SD span (half-width) around the bias — where 95% of sample differences fall. Narrower = the two paths agree more tightly. L/s for the flow, cmH₂O for the pressure.'
    },
    /* BD-1 (Shrike 309 F1) — THE NIGHT CLOCK OFFSET IS A GRADED NUMBER, and its grade lived as a
       literal in `cpapdex-app.js`. That literal read `measured` on rung 1 and `emerging` on rung 2,
       while `cpapdex-dsp.js` names BOTH rungs measured (`measured-disciplined` and
       `measured-host-relative`). The rung states what the clock is measured AGAINST, which the night
       header already says in prose; it does not weaken the measurement. The grade now sits here, as
       §🎫 requires, so `cohesion-badges` can see it and a regrade reaches it. */
    clockOffsetNight: {
      label: 'AS11 Clock Offset',
      unit: 'min',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'The device-clock offset of the night, read against the capture box clock from the companion Tepna_CPAPCLOCK.json (CpapDsp.clockAlignment). Rung 1 is held on the box reference; rung 2 is host-relative, and the night header states which.'
    },
    cmpAlignOffset: {
      label: 'Alignment Offset',
      unit: 's',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'The device-clock offset the comparator applied to align the two flows (fine full-rate cross-correlation). A large value beyond tolerance is surfaced as a CLOCK finding, not aligned through (the 42-min EdfSink case is why).'
    },
    cmpOverlap: {
      label: 'Overlap',
      unit: 'min',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Minutes of device-clock overlap between the live and SD recordings — the n behind every agreement number above. Every quoted figure carries this n.'
    },
    cmpExcursion: {
      label: 'Samples outside the band',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Share of the paired samples whose difference falls outside the agreement band. The default band is the bias ±1.96·SD of the same differences, so about 5 % is the expected share and not a fault.'
    },
    /* The minutes that the session rows and the oximetry heading print. Each is arithmetic on the
       stamps or the samples of the file. */
    oxiCoverage: {
      label: 'Oximetry coverage',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Share of the SA2 oximetry samples of a session that hold a usable SpO₂ value. Each session states its own share.'
    },
    maskOffMin: {
      label: 'Mask-off time in a session',
      unit: 'min',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Minutes inside the span of one session with the mask off. The gap between two sessions is not in it.'
    },
    offMaskGapMin: {
      label: 'Off-mask gap',
      unit: 'min',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Minutes from the end of one session to the start of the next session of the night.'
    },
    sessionOverlapMin: {
      label: 'Session overlap',
      unit: 'min',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Minutes that two sessions of one night share on the clock. Two sessions of one device cannot run at the same time, so an overlap is a fault of the stamps.'
    },
    /* Four counts of what the app did or read (Tern, board #30436). The first two say "left out by a
       rule", because nobody tested that each dip was an artifact or a change of level. */
    artifactDips: {
      label: 'Dips left out as artifact',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Number of oxygen dips that a rule left out as artifact. ODI does not hold them. The count is of what the rule did: nobody tested that each of them was an artifact.'
    },
    levelChangeDips: {
      label: 'Dips left out as a change of level',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Number of oxygen dips that a rule left out as a change of level, because the value did not come back up. ODI does not hold them. Nobody tested the choice on each of them.'
    },
    offMaskEvents: {
      label: 'Events with the mask off',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Number of scored events of the machine that fall outside the mask-on time. No index holds them.'
    },
    unknownMarks: {
      label: 'Unknown marks of the machine',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Number of marks in the event file whose text this app does not know. No index holds them.'
    }
  };

  /* ── Alias map: UI label (as rendered) → registry id ──────────────────────
   Covers the manifest "name" strings, the short KPI/chip labels, and unit-
   stripped variants so the render helpers resolve a badge from the existing
   label with zero call-site churn (Preservation Rule). */
  var CPAP_LABEL_ALIAS = {
    'usage hours': 'usageHours',
    usage: 'usageHours',
    'mask-on hours': 'usageHours',
    '30-day compliance': 'compliancePct',
    '30-day compliance %': 'compliancePct',
    compliance: 'compliancePct',
    'compliance %': 'compliancePct',
    'mask-on latency': 'maskOnLatency',
    latency: 'maskOnLatency',
    'median pressure': 'medianPressure',
    pressure: 'medianPressure',
    'p50 pressure': 'medianPressure',
    'median p': 'medianPressure',
    '95th-%ile pressure': 'p95Pressure',
    '95th-percentile pressure': 'p95Pressure',
    'p95 pressure': 'p95Pressure',
    p95: 'p95Pressure',
    'pressure range': 'pressureRange',
    'pressure range (iqr)': 'pressureRange',
    'p-range': 'pressureRange',
    'pressure envelope': 'pressureEnvIqr',
    'pressure envelope (iqr)': 'pressureEnvIqr',
    'p-envelope': 'pressureEnvIqr',
    'epr delta': 'eprDelta',
    epr: 'eprDelta',
    'epr δ': 'eprDelta',
    '95th-%ile epap': 'epap95',
    '95th-percentile epap': 'epap95',
    epap95: 'epap95',
    epap: 'epap95',
    'p95 epap': 'epap95',
    'expiratory pressure': 'epap95',
    'residual ahi': 'residualAHI',
    ahi: 'residualAHI',
    'central apnea index': 'centralIndex',
    'central index': 'centralIndex',
    cai: 'centralIndex',
    'obstructive index': 'obstructiveIndex',
    'obstructive apnea index': 'obstructiveIndex',
    oai: 'obstructiveIndex',
    'hypopnea index': 'hypopneaIndex',
    hi: 'hypopneaIndex',
    'rera index': 'reraIndex',
    rera: 'reraIndex',
    'periodic breathing': 'periodicBreathingPct',
    'periodic breathing %': 'periodicBreathingPct',
    'pb %': 'periodicBreathingPct',
    pb: 'periodicBreathingPct',
    'median leak': 'medianLeak',
    'median leak rate': 'medianLeak',
    leak: 'medianLeak',
    '95th-%ile leak': 'p95Leak',
    '95th-percentile leak': 'p95Leak',
    'p95 leak': 'p95Leak',
    'max leak': 'maxLeak',
    'large leak %': 'largeLeakPct',
    'large leak': 'largeLeakPct',
    'll%': 'largeLeakPct',
    'leak cv': 'leakCV',
    'leak coefficient of variation': 'leakCV',
    'resp rate': 'respRateMedian',
    'respiratory rate': 'respRateMedian',
    rr: 'respRateMedian',
    'resp rate range': 'respRateRange',
    'tidal volume': 'tidVolMedian',
    'tid vol': 'tidVolMedian',
    tv: 'tidVolMedian',
    'minute ventilation': 'minVentMedian',
    'min vent': 'minVentMedian',
    mv: 'minVentMedian',
    'minvent stability': 'minVentStability',
    'ventilation stability': 'minVentStability',
    'flow limitation': 'flowLimMean',
    'flow lim': 'flowLimMean',
    fl: 'flowLimMean',
    'flow-limited %': 'flowLimitedPct',
    'flow limited %': 'flowLimitedPct',
    'snore %': 'snorePct',
    snore: 'snorePct',
    'snore↔pressure': 'snorePressureCorr',
    'snore-pressure': 'snorePressureCorr',
    'breath count': 'breathCount',
    'breath rate': 'breathRate',
    'breaths/min': 'breathRate',
    'i:e ratio': 'ieRatio',
    'ie ratio': 'ieRatio',
    'i:e': 'ieRatio',
    odi: 'odi',
    'odi-3': 'odi',
    t90: 't90Pct',
    't90%': 't90Pct',
    't<90%': 't90Pct',
    'spo₂ nadir': 'spo2Nadir',
    'spo2 nadir': 'spo2Nadir',
    'min spo₂': 'spo2Nadir',
    'min o₂': 'spo2Nadir',
    'mean spo₂': 'spo2Mean',
    'mean spo2': 'spo2Mean',
    'spo₂': 'spo2Mean',
    spo2: 'spo2Mean',
    pulse: 'pulseMedian',
    'pulse rate': 'pulseMedian',
    hr: 'pulseMedian',
    'pulse range': 'pulseRange'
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
    if (label != null && CPAP_REGISTRY[label]) return String(label);
    var k = _norm(label);
    if (CPAP_REGISTRY[k]) return k;
    if (CPAP_LABEL_ALIAS[k]) return CPAP_LABEL_ALIAS[k];
    /* A REGISTRY ENTRY'S OWN `label` IS AN AUTHORITY (DEEP-AUDIT-V §2.8). Resolution checked the
       key and the alias map but never the entries' declared labels — so OXY_REGISTRY.meanPi,
       whose label is literally 'Perfusion Idx' and whose grade is `measured`, did not resolve
       from that exact string and rendered a fabricated `experimental` disc. Matching an entry
       to its own label invents nothing; it uses the grade the registry already declared. Built
       lazily and cached, and it runs LAST so an explicit alias always wins. */
    if (!_labelIdx) {
      _labelIdx = {};
      for (var _lk in CPAP_REGISTRY) {
        var _le = CPAP_REGISTRY[_lk];
        if (_le && _le.label) {
          var _ln = _norm(_le.label);
          if (_ln && !(_ln in _labelIdx)) _labelIdx[_ln] = _lk;
        }
      }
    }
    return _labelIdx[k] || null;
  }

  /* Pure metadata labels (not metrics) — never badge these, even with fallback.
     The two EMOJI are row ICONS, not labels: `cpapdex-render.js` calls
     `row('🔗', 'AHI ↔ ODI', …)`, so the first string argument the badge helpers read is the glyph
     while the real label is the second. Badging a glyph asserts an evidence tier about a decoration,
     which is the fabricated authority §🎫 exists to prevent — DEEP-AUDIT-V-FOLLOWUPS §1.3 called
     these "the only part of the 94 that is unambiguous". Denied here rather than given a tier. */
  var _META_DENY = { date: 1, start: 1, end: 1, source: 1, 'sample rate': 1, recording: 1, 'active flags': 1, mode: 1, session: 1, sessions: 1, device: 1, serial: 1, '🔗': 1, '💨': 1 };

  /* badgeForLabel(label, fallback) → '<span class="ev …">' | '' — the zero-touch
   hook the render helpers call to place an evidence dot IMMEDIATELY BEFORE any label
   (CLAUDE.md coverage mandate: inline .ev sits before the label).
   fallback=true gives an unknown label a hollow EXPERIMENTAL badge (cohesion
   "no entry ⇒ visible experimental" rule), so nothing is silently unbadged. */
  function badgeForLabel(label, fallback) {
    if (!global.MetricRegistry) return '';
    var id = idForLabel(label);
    if (!id) {
      if (fallback && !_META_DENY[_norm(label)]) return global.MetricRegistry.badge('experimental', '');
      return '';
    }
    var d = global.MetricRegistry.entry(CPAP_REGISTRY, id);
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  /* evBadge(id) → badge straight from a registry id (render call-sites that know the id). */
  function evBadge(id) {
    if (!global.MetricRegistry || !id) return '';
    var d = global.MetricRegistry.entry(CPAP_REGISTRY, id);
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  function depthForLabel(label) {
    var id = idForLabel(label);
    if (!id) return null;
    return global.MetricRegistry ? global.MetricRegistry.entry(CPAP_REGISTRY, id).depth : null;
  }

  /* ── Clinical context ported from the docs draft (manifest is canonical for the
   metric SET; this is prose only) ───────────────────────────────────────────
   WARNING surfaces near the AHI read; GLOSSARY backs abbreviation tooltips. */
  var CPAP_WARNING =
    'CPAP machine-reported events are scored by proprietary firmware algorithms and may differ from manual scoring. AHI values from CPAP logs are not equivalent to attended polysomnography.';

  var CPAP_GLOSSARY = {
    AHI: 'Apnea–Hypopnea Index',
    APAP: 'Automatic Positive Airway Pressure',
    ASV: 'Adaptive Servo-Ventilation',
    BiPAP: 'Bilevel Positive Airway Pressure',
    BR: 'Respiratory Rate',
    CAI: 'Central Apnea Index',
    CMS: 'Centers for Medicare & Medicaid Services',
    CPAP: 'Continuous Positive Airway Pressure',
    CV: 'Coefficient of Variation',
    EPAP: 'Expiratory Positive Airway Pressure',
    EPR: 'Expiratory Pressure Relief',
    FLI: 'Flow Limitation Index',
    HI: 'Hypopnea Index',
    IQR: 'Interquartile Range',
    'I:E': 'Inspiratory:Expiratory ratio',
    OAI: 'Obstructive Apnea Index',
    ODI: 'Oxygen Desaturation Index',
    OLS: 'Ordinary Least Squares',
    PAP: 'Positive Airway Pressure',
    PB: 'Periodic Breathing',
    RERA: 'Respiratory Effort–Related Arousal',
    SD: 'Standard Deviation',
    T90: '% of time with SpO₂ below 90%',
    TECA: 'Treatment-Emergent Central Apnea',
    UARS: 'Upper Airway Resistance Syndrome'
  };

  function glossary(abbr) {
    return CPAP_GLOSSARY[abbr] || CPAP_GLOSSARY[String(abbr || '').toUpperCase()] || null;
  }

  /* ONE BAND TABLE (GREBE-CPAP F1 to F3, JAY-CPAP-2, JAY-CPAP-3). The hero, the tiles, the clinical
     summary, the Full Metrics table and the reference guide each held their own cuts, so an AHI of 12
     had three names. Each surface reads these cuts now, and a test holds the guide to them.
     `good` and `warn` are the two edges. A lower-is-better value is ok BELOW `good`; a `high` value is
     ok AT or above it. So 5.00 events per hour is never "<5". A `range` value is ok from lo to hi.
     A metric with no source for a cut (flow-limited %, snore %, RERA index) has no row and no colour.
     `valid` is the range that the value can have BY ITS DEFINITION, ends included. A value outside it is a
     fault of the input, not a good night, so it gets no colour: an AHI of -1 or a nadir of 101 % read ok
     before (row 2026-12-23-the-cpapdex-tile-colours-have-no-limit-on-their-good-side). An event index
     stops at 360 per hour, because a scored event lasts at least 10 s. A share stops at 100 %, a night at
     24 h of use. A leak and a breathing rate have no upper end by definition, so they carry Infinity. */
  var EVENTS_PER_H = [0, 360],
    PCT = [0, 100],
    NOT_NEGATIVE = [0, Infinity];
  var CPAP_BANDS = {
    residualAHI: { good: 5, warn: 15, valid: EVENTS_PER_H },
    obstructiveIndex: { good: 5, warn: 15, valid: EVENTS_PER_H },
    centralIndex: { good: 5, warn: 10, valid: EVENTS_PER_H },
    hypopneaIndex: { good: 5, warn: 15, valid: EVENTS_PER_H },
    periodicBreathingPct: { good: 2, warn: 10, valid: PCT },
    usageHours: { good: 4, warn: 2, high: true, valid: [0, 24] },
    compliancePct: { good: 70, warn: 50, high: true, valid: PCT },
    medianLeak: { good: 12, warn: 24, valid: NOT_NEGATIVE },
    p95Leak: { good: 18, warn: 24, valid: NOT_NEGATIVE },
    largeLeakPct: { good: 2, warn: 5, valid: PCT },
    odi: { good: 5, warn: 15, valid: EVENTS_PER_H },
    t90Pct: { good: 1, warn: 5, valid: PCT },
    spo2Nadir: { good: 90, warn: 85, high: true, valid: PCT },
    spo2Mean: { good: 94, warn: 92, high: true, valid: PCT },
    respRateMedian: { range: [12, 20], warnRange: [8, 24], valid: NOT_NEGATIVE }
  };

  /* ∅ an absent value has no band: `null < good` is true and would grade it ok. */
  function bandOf(id, v) {
    var b = CPAP_BANDS[id];
    if (!b || typeof v !== 'number' || !isFinite(v)) return 'neutral';
    if (v < b.valid[0] || v > b.valid[1]) return 'neutral'; // a value that cannot exist has no band
    if (b.range) return v >= b.range[0] && v <= b.range[1] ? 'ok' : v >= b.warnRange[0] && v <= b.warnRange[1] ? 'warn' : 'bad';
    if (b.high) return v >= b.good ? 'ok' : v >= b.warn ? 'warn' : 'bad';
    return v < b.good ? 'ok' : v < b.warn ? 'warn' : 'bad';
  }
  /* The normal range as text, for the table. */
  function normalOf(id) {
    var b = CPAP_BANDS[id];
    if (!b) return null;
    return b.range ? b.range[0] + '–' + b.range[1] : (b.high ? '≥' : '<') + b.good;
  }
  /* A PRINTED VALUE SITS IN THE BAND THAT IT IS GRADED IN. 3.98 h printed "4.0 h" beside "under 4 h".
     The number keeps `dec` decimals unless the rounding crosses an edge; it then takes the first
     decimal that does not. The stored value is graded, so 3.98 h never becomes 4 h of use. */
  function fmtBand(id, v, dec) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    var want = bandOf(id, v);
    for (var d = dec; d < 6; d++) if (bandOf(id, +v.toFixed(d)) === want) return v.toFixed(d);
    return String(v);
  }
  /* The clinical AHI ladder, 5, 15 and 30 per hour. Red starts at 15 and covers the last two words. */
  function ahiWord(v) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    // An AHI that cannot exist has no word, so the finding prints "no band" (Tern #22130).
    if (v < CPAP_BANDS.residualAHI.valid[0] || v > CPAP_BANDS.residualAHI.valid[1]) return null;
    return v < 5 ? 'well controlled (AHI < 5)' : v < 15 ? 'mild residual events (AHI 5–15)' : v < 30 ? 'moderate residual events (AHI 15–30)' : 'severe residual events (AHI ≥ 30)';
  }

  global.CPAP_REGISTRY = CPAP_REGISTRY;
  global.CpapRegistry = {
    REGISTRY: CPAP_REGISTRY,
    ALIAS: CPAP_LABEL_ALIAS,
    WARNING: CPAP_WARNING,
    BANDS: CPAP_BANDS,
    bandOf: bandOf,
    normalOf: normalOf,
    fmtBand: fmtBand,
    ahiWord: ahiWord,
    GLOSSARY: CPAP_GLOSSARY,
    glossary: glossary,
    idForLabel: idForLabel,
    badgeForLabel: badgeForLabel,
    evBadge: evBadge,
    depthForLabel: depthForLabel
  };
})(window);
