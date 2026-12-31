/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   OxyDex · METRIC REGISTRY DATA  (oxydex-registry.js)
   ────────────────────────────────────────────────────────────────────────
   The per-node DATA map for the System-Cohesion layer (SYSTEM-COHESION-BRIEF
   §1 + §3). LOCAL to OxyDex — declared here, not imported (same shared-logic /
   local-data split as crossnight-envelope.js ↔ OXY_DEFS). The SHARED logic
   (badge/legend/tier/persistence) lives in metric-registry.js.

   Each entry carries the SAME label/unit/goodDirection the crossnight envelope
   already uses (so the registry is the single source feeding both screen and
   envelope) PLUS the two new cohesion axes:
     • depth    ∈ basic | advanced | research   → disclosure tiering
     • evidence ∈ validated | emerging | experimental | heuristic → epistemic badge
     • cite     → short provenance (literature ref OR "internal composite"); hover.

   Evidence taxonomy (brief §3, OxyDex assignments):
     measured    : raw sensor stats — meanSpo2, minSpo2, meanHr/minHr/maxHr, spo2Nadir, duration, motion
     validated   : odi4, odi3, t90, t95, desatProfile… (validated DERIVED metrics)
     emerging    : cvhrIndex/ahiEst, sleepEff (motion), spo2Drift
     experimental: nsi, sleepStability, hd94, the research:{} dump
     heuristic   : hypoxicBurden (fixed-94% AUC), pbIndex, csScore (Modrat read, 2026-12-25), vo2est  (ansAge + bpProj REMOVED 2026-06-21, review WP-A)
   Load AFTER metric-registry.js, BEFORE oxydex-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  /* keep label/unit/goodDirection identical to oxydex-cross.js OXY_DEFS so the
   registry and the self-describing envelope never diverge. */
  var OXY_REGISTRY = {
    /* ── EXPERIMENTAL — waveform-derived SpO₂ (0x05 raw stream, owner-ordered 2026-08-20) ── */
    spo2wMedian: {
      label: 'SpO₂w median',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Waveform-derived SpO₂ trend median — 0x05 ratio-of-ratios, per-session self-calibrated vs device SpO₂'
    },
    spo2wMin: {
      label: 'SpO₂w min',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Waveform-derived SpO₂ trend minimum — same channel; extremes compressed by the regression'
    },
    spo2wTrackR: {
      label: 'SpO₂w track r',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Pearson r of the waveform ratio vs device SpO₂ this session — the self-calibration quality gate (≥0.3 required)'
    },
    spo2wBias: {
      label: 'SpO₂w bias',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: '1 Hz comparator mean error vs the device output — ~0 by construction (OLS zeroes the mean residual); reported for honesty, the fan carries the content'
    },
    spo2wMae: {
      label: 'SpO₂w MAE',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: '1 Hz comparator mean |error| vs the device output — ECGDex alignFirmwareRR pattern transposed; the per-decile fan beside it is the decay view'
    },
    spo2wWithin2: {
      label: 'SpO₂w within ±2%',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Share of compared seconds where the waveform 1 Hz signal is within ±2 % of the device output'
    },
    /* ── VALIDATED — established, externally validated, clinically meaningful ── */
    odi4: {
      label: 'ODI-4',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'basic',
      evidence: 'validated',
      cite: 'AASM 4% oxygen desaturation index, scored against the trailing p90 CEILING of the last 300 s and closed when the 5-sample median is back within 1 point (>= 10 s measured in sequence). Vendor tools that score a 120 s trailing MEAN count fewer events on the same night; that criterion prints beside it as odi4MeanBl. Caveat: still modestly UNDER-counts AHI on severe nights (dense desaturations sag the detection baseline; truth-AHI ≈ 1.4× ODI-4) even after the v22.36 ceiling-baseline correction — read low ODI-4 on a clinically severe night with care'
    },
    odi3: {
      label: 'ODI-3',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'AASM 3% oxygen desaturation index, scored against the trailing p90 CEILING of the last 300 s and closed when the 5-sample median is back within 1 point (>= 10 s measured in sequence). The 120 s trailing-mean criterion prints beside it as odi3MeanBl'
    },
    /* DXO-1 (board #14007) — the same night under the trailing-MEAN criterion much oximetry software uses.
       A definition, not a new physiology: it sits one rung below the headline it is compared with. */
    odi3MeanBl: {
      label: 'ODI-3 (mean baseline)',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: '3% desaturations against the trailing MEAN of the measured SpO2 in the last 120 s, frozen at onset; a run at or below the threshold lasting 10 to 120 s. A run cut by an absent second is not counted (cutByGap3)'
    },
    odi4MeanBl: {
      label: 'ODI-4 (mean baseline)',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: '4% desaturations against the trailing MEAN of the measured SpO2 in the last 120 s, frozen at onset; a run at or below the threshold lasting 10 to 120 s. A run cut by an absent second is not counted (cutByGap4)'
    },
    meanSpo2: { label: 'Mean SpO₂', unit: '%', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Nocturnal mean oxygen saturation — direct oximeter reading' },
    minSpo2: { label: 'Min SpO₂', unit: '%', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Lowest recorded SpO₂ (nadir) — direct oximeter reading' },
    t90: { label: 'T90', unit: '%', goodDirection: 'down', depth: 'basic', evidence: 'validated', cite: '% recording below 90% SpO₂ — sleep-apnoea severity marker' },
    t95: { label: 'T95% Time', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: '% recording below 95% SpO₂' },
    t88: { label: 'T88 Time', unit: 'min', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Minutes below 88% SpO₂ — CMS supplemental-O₂ threshold' },
    hypoxicBurden: {
      label: 'Hypoxic burden',
      unit: '%·min/h',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Internal fixed-94% AUC — Σ(94−SpO₂)/60/hr, a whole-night integral below a flat 94% line (computeHypoxicBurden). NOT Azarbarzin 2019: that sleep-apnoea-specific hypoxic burden is event/baseline-referenced and is implemented separately as Hypoxic Load (computeHypoxicLoad). Sibling of the fixed-94 HD94 (hd94), which the Modrat read did not test and which stays experimental. FINDING 8: retiered from a false validated/Azarbarzin badge — a validated tier requires a citation matching the method (literature-use policy §2). Lowered from experimental by the Modrat read, pre-statements/2026-12-23-oxydex-event-indices-study.md (Kestrel #25466, Tern #25475): tested on the OxyDex code after #8732, not on the stamped file. The rank correlation with its reference was 0.62, and it gave no gain over ODI-4 (-0.31, 95 % interval -0.35 to -0.26).'
    },
    desatProfile: { label: 'Desat profile', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Area/depth/duration of desaturation events' },
    meanHr: { label: 'Mean HR', unit: 'bpm', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'Mean nocturnal heart rate — direct pulse reading' },
    meanPi: {
      label: 'Perfusion Idx',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean perfusion index — direct O2Ring live-header reading (byte [7]÷10); present only on Health-Box OXYFRAME captures, absent on the ViHealth CSV export (OXYDEX-PULSE-RESOURCING §4)'
    },
    minHr: { label: 'Min HR', unit: 'bpm', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Lowest nocturnal heart rate — direct pulse reading' },
    maxHr: { label: 'Max HR', unit: 'bpm', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Highest nocturnal heart rate — direct pulse reading' },

    /* ── EMERGING — published, less standardized / device-dependent ─────────── */
    fftCycleSec: {
      label: 'FFT Cycle Length',
      unit: 's',
      goodDirection: 'none',
      depth: 'research',
      evidence: 'emerging',
      cite:
        'Periodic-breathing / Cheyne-Stokes cycle length from the SpO2 periodogram. The PHYSIOLOGY is ' +
        'established and has a genuinely characteristic period; this SpO2-derived, device-dependent ' +
        'estimate is not standardized, hence emerging rather than validated. Reported only when the ' +
        'peak clears a fitted AR(1) background. The height-over-background RULE is Mann & Lees 1996, ' +
        'Climatic Change 33:409-445, doi 10.1007/BF00142586; the persistence this code fits is its own ' +
        'lag-2-over-lag-1 estimator and not their multitaper fit. NULL otherwise, because before ' +
        '2026-08-16 this returned an argmax ' +
        'unconditionally and fabricated a cycle on featureless nights (~42 % of pure AR(1) runs). ' +
        'Corpus support: 19/103 nights at the band edge against a 42 % null, p = 3.3e-7.'
    },
    ahiEst: {
      label: 'ODI-4 / AHI est',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'SUPERSEDED by ahiLapatA2a, and it READS LOW. AHI estimate = ODI-4 × 1.1 (oxydex-dsp.js computeAHIestimates) — an OXIMETRY surrogate, not PSG and NOT CVHR-derived; CVHR is the separate cvhrIndex entry'
    },
    odi3uRate: {
      label: 'ODI-3 ungated',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'All 3 % desaturation events per measured hour, with NO artifact gate — the input term of the Lapat A2a estimate, and not the gated ODI-3'
    },
    ahiLapatA2a: {
      label: 'AHI est (Lapat A2a)',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Planicka 2026, Lapat 0.2.1, doi:10.5281/zenodo.25362340 — max(0, expm1(c0 + c1·log1p(odi3uRate))). Estimates the 3 %-or-arousal index, and reads high against a 4 % index. Reads high in the mild bands and low at 30 per hour or more. Fitted and tested on clinic oximeters, not on a ring'
    },
    cvhrIndex: { label: 'CVHR index', unit: '/hr', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Cyclical-variation-of-HR index (Hayano)' },
    // The export key `newMetrics.sleepWake`. CLS_EV in integrator-render.js holds a copy of the tier.
    sleepWake: {
      label: 'Asleep / Awake',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Motion and pulse rate, two states for each 30 s epoch. It reads still, quiet wake as asleep, so it counts too much sleep. Not sleep staging.'
    },
    sleepEff: { label: 'Sleep Eff', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'emerging', cite: 'Motion-derived sleep efficiency — actigraphy proxy, not EEG' },
    spo2Drift: { label: 'SpO₂ drift', unit: '%/night', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: '7-day rolling chronic-drift indicator' },
    hrSpikes: { label: 'HR Spikes', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Autonomic-arousal surrogate from HR rises' },

    /* ── DEEP-AUDIT-III §6.5 — SURFACED BUT UNREGISTERED until 2026-07-27 ─────
       `badgeForLabel(label, true)` mints an `experimental` disc for any label the registry cannot
       resolve, so these rendered fully badged while having NO entry at all — the badge looked like a
       grade and was really a fallback. Tiers are stated here so the claim is auditable:
         · MOS — implements the published McGill criteria (Nixon 2004), but that score was validated
           in CHILDREN for adenotonsillectomy planning; OxyDex applies it to adult unattended home
           oximetry. `audits/REFERENCE-GUIDE-AUDIT-FINDINGS.md` already requires MOS be "honestly
           distinguished from the pediatric McGill score", so `validated` would be a fabricated
           citation. EXPERIMENTAL until validated in this population.
         · deltaIndex — the 12-s mean-absolute-difference delta index IS a published oximetry
           parameter, so EMERGING; upgrading to `validated` requires the exact citation checked
           against what this code computes, and a tier is never upgraded on "the literature says".
         · pbEpisodes — periodic breathing has real diagnostic criteria, but this is OxyDex's own
           detector on oximetry alone. EMERGING.
         · everything else — internal composites or detector-derived descriptors, same class as the
           `nsi` entry below, which already reads `experimental` with an "internal" cite. */
    mos: {
      label: 'Oximetry grade',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: "McGill-criteria oximetry grade (ODI-4 + CT<90) — published criteria (Nixon 2004) applied OUTSIDE their validated paediatric population; not the paediatric McGill score. HEURISTIC per the OxyDex Reference guide's pre-existing grade (§6.5: the doc's call predates this entry and is the more conservative one)"
    },
    deltaIndex: {
      label: 'Δ-Index',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Mean absolute difference of successive 12-s SpO₂ means — published oximetry variability parameter'
    },
    pbEpisodes: {
      label: 'PB Episodes',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'emerging',
      cite: 'Periodic-breathing episode count — OxyDex detector on oximetry alone (no airflow/effort channel)'
    },
    oscIndex: {
      label: 'SpO₂ oscillation index',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Crossings of a node-local 95% SpO₂ level (SPO2_OSC_THRESHOLD) — OxyDex-only, no external validation'
    },
    episodeRange: {
      label: 'Episode range',
      unit: 's',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: "Duration range of detected episodes — inherits the detector's standing, not a direct measurement"
    },
    periodicityPattern: {
      label: 'Periodicity pattern',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Descriptor of the oscillation pattern — OxyDex classification, internal'
    },
    pnn3: { label: 'pNN3', unit: '%', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'pNN-family variant at a 3 ms threshold on PULSE rate — not the validated pNN50 on RR' },
    aai: {
      label: 'AAI',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: "Autonomic arousal index — OxyDex surrogate from pulse-rate rises, internal. HEURISTIC per the OxyDex Reference guide's pre-existing grade, and a held-out run holds the grade: median AAI over the expert arousal index read 0.3047 (±0.0299, n 494 of 500 offered) against a band of [0.8, 1.25] frozen before the run — FAIL (nsrr-aai-validate, analysis/nsrr_heldout_band_runs_2026-11-30.json)"
    },
    wtdsi: {
      label: 'WtDSI',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: "Weighted desaturation severity index — OxyDex composite, internal. HEURISTIC per the OxyDex Reference guide's pre-existing grade"
    },
    sfi: { label: 'SFI', unit: '/hr', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Sleep fragmentation index — OxyDex composite, internal' },

    /* ── ADJUDICATED 2026-08-16 (owner-ratified) — the 68-label fabricated-tier debt.
       Every tier below is a CLAIM about how well that number is established, assigned one at a
       time against the ladder these files already use (meanSpo2/minHr = measured · odi3/odi4/t88 =
       validated · hypoxicBurden/pnn3 = experimental · MOS = heuristic), NOT filled in to turn a
       gate green — that is the fabricated authority §🎫 exists to prevent.
       The rule that did most of the work: an ESTABLISHED EXTERNAL METHOD applied to a signal it
       was not validated on is `emerging`, never `validated`. DFA α1, deceleration capacity and
       ApEn are real published methods computed here on PULSE rate rather than ECG RR.
       Anything the code itself hedges — `proxy`, `-equiv`, `~est` — is `heuristic`. ── */
    stabilityR2: {
      label: 'Stability R²',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'experimental',
      cite: "Fit quality (r²) of the cross-night stability regression — a property of this suite's model, not of the subject"
    },
    scoreTrend: { label: 'Trend', unit: 'pts/day', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'OLS slope of the nightly composite score across the loaded nights' },
    spo2NightCV: { label: 'SpO2 Night CV', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Between-night coefficient of variation of mean SpO₂' },
    pbTrend: {
      label: 'PB Trend',
      unit: 'episodes/day',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'OLS slope of the periodic-breathing episode count over the days since the first night'
    },
    poorNightsPct: {
      label: 'Poor Nights (<50)',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: "Share of nights scoring under 50 on this suite's composite score"
    },
    odi4Delta: {
      label: 'ODI-4 Δ (first→last)',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Difference between the ODI-4 of the oldest and the newest night — the DIFFERENCE is ours; ODI-4 itself is the standard 4% criterion'
    },
    solTrend: {
      label: 'SOL Trend',
      unit: 'min/day',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'OLS slope of estimated sleep-onset latency over the days since the first night'
    },
    posShifts: { label: 'Pos Shifts', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Posture-shift count derived from the accelerometer' },
    lcsp: {
      label: 'Longest still period',
      unit: 'min',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Longest continuous stable period — a sleep-consolidation stand-in, not a scored measure'
    },
    remProxy: {
      label: 'REM ~est',
      unit: 'min',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: "REM estimate from oximetry + pulse rate. The '~est' is deliberate: recall/precision against PSG labels has never been measured (REM-STAGING)"
    },
    deepProxy: { label: 'Deep ~est', unit: 'min', goodDirection: 'up', depth: 'advanced', evidence: 'heuristic', cite: 'Deep-sleep estimate from the same basis, with the same absent validation' },
    hrRest: {
      label: 'HR Rest',
      unit: 'bpm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Resting pulse rate — a direct reading, same class as the registered Min HR / Max HR'
    },
    hrMaxKpi: { label: 'HR Max', unit: 'bpm', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Peak pulse rate — direct reading' },
    dfaAlpha1: {
      label: 'DFA',
      unit: 'α1',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: "Peng detrended fluctuation α1 — established method, computed here on the SpO₂ SERIES (oxydex-dsp.js computeDFA maps r.spo2), not on pulse rate and not on ECG RR; HR-DFA thresholds do not apply, as the DSP's own dfaLabel says"
    },
    ssiIdx: {
      label: 'SSI',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: "Sympathetic-surge index (oxydex-dsp.js computeSympSurge: 0.4·spikeRate + 0.4·postDipAct + 0.2·aaiLoad, each term limited to 0-1, divided by the weight that was measured), surfaced as 'Symp Surge' — this suite's own construction. NOT a sleep-stability index, which is what this cite said while the DSP scored it as surge; direction corrected with it (the DSP scores <0.3 as severity 0, so LOWER is better)"
    },
    cdiIdx: { label: 'CDI', unit: '/h', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Cyclic desaturation index, bespoke detector' },
    hypLoad: {
      label: 'HypLoad',
      unit: '%·min',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Hypoxic load (computeHypoxicLoad) — an event-based approximation of the Azarbarzin 2019 hypoxic burden, from the area below a pre-event baseline. The Modrat read of 2026-12-25 did not test it.'
    },
    recIdx: { label: 'RecIdx', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Recovery index, bespoke' },
    oxyCrash: { label: 'OxyCrash', unit: '/h', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Bespoke rapid-desaturation rate' },
    spo2CoV: { label: 'SpO₂ CoV', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Coefficient of variation of the sensed SpO₂ series' },
    auc90Rate: {
      label: 'AUC-90 Rate',
      unit: '%·min/h',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'Area under 90% per hour — a standard oximetry burden measure, sibling of the registered T88'
    },
    dip3Rate: {
      label: 'Dip-3/hr',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'validated',
      cite: '3% desaturation index — the same standardised criterion as the registered ODI-3'
    },
    nadirCount: { label: 'Nadir Count', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Count of nadir events below the stated threshold' },
    nadirDepth: { label: 'Nadir Depth', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Mean depth of those nadirs, in the sensed unit' },
    nadirRecov: { label: 'Nadir Recov', unit: 's', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Mean recovery time after a nadir — the recovery definition is ours' },
    circadianScore: {
      label: 'Pulse, end minus start',
      unit: 'bpm',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Mean pulse of the last 60 minutes minus the mean of the first 60 — a difference, with no direction that is good (#25122, card 3)'
    },
    decelCap: {
      label: 'Decel Cap',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Bauer deceleration capacity — established method, computed on pulse-derived rate rather than ECG RR'
    },
    apEn: { label: 'ApEn', unit: '', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Pincus approximate entropy — established method, unvalidated on this signal' },
    bradyCount: { label: 'Bradycardia', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Count of epochs below the stated HR threshold' },
    tachyCount: { label: 'Tachycardia', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Count of epochs above the stated HR threshold' },
    /* The share of the windows and their count come from one motion rule, so they have one grade (owner, 2026-12-31). */
    wasoPct: {
      label: 'WASO %',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Share of 5-minute windows with movement, inferred from motion, not PSG'
    },
    wasoWindows: {
      label: 'WASO Win',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Wake-after-sleep-onset windows inferred from oximetry and motion, not PSG'
    },
    ultradianCycles: { label: 'Ultradian Cycles', unit: 'count', goodDirection: 'up', depth: 'advanced', evidence: 'heuristic', cite: 'Count of detected ultradian cycles — the detector is ours' },
    ultradianValleys: { label: 'HR Valleys', unit: 'count', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'Valley count from the same detector' },
    /* The BUILT-IN NETWORK's series (oxydex-stager.js; KLIMBAT-STAGERS-2026-12-05-BRIEF, units KL-1
       and KL-4a). It is the node's ONE stage source: the rows of the loaded control net and of the
       fitted formula left with those two stagers. ONE entry, because the surface publishes ONE series:
       a class a 30 s epoch. There is deliberately no minute tile of any class — @kestrel ruled (board
       #10184 item 3) that this node publishes no deep minute count and no deep share, so a registry
       row for one would be a row for a number no surface may carry. `experimental`, and not
       `emerging`: the release measured its oximeter line blind on clinic oximeters, this page carries
       one part of that line, and a ring is another device. The part alone has a score since 2026-12-27
       (kappa 0.30 on 284 clinic nights), and the ring has none. */
    stageNet: {
      label: 'Built-in Stage Network',
      unit: 'class',
      goodDirection: 'none',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Four classes a 30 s epoch from the Klimbat oximeter feature network (release v0.4.0, five members averaged), scored after the night from the SpO2 and pulse series. Planicka M. Klimbat Oximeter: sleep staging from a finger oximeter with models fitted on openly licensed data only.'
    },
    crcIdx: { label: 'CRC Index', unit: '', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Cardio-respiratory coupling index, bespoke' },
    /* OXYDEX-FFT-CYCLE-NULL §6 — `computeSpO2FFT`'s two published fields. Both reach the user (the CSV
       carries "FFT Peak Freq (Hz)" / "FFT Cycle Length (s)") and neither had a registry row, so any
       badge helper resolving them fell through to the fabricated-`experimental` default rather than a
       graded one — a tier that happened to be right for the wrong reason.
       `experimental`, and NOT higher, matching the published guide card (`ev-experimental`): the metric
       now has a genuine null — it returns `null` rather than a periodogram argmax when no peak clears a
       fitted background, and publishes `snr`/`threshold`/`rhoLag1` so the verdict is auditable — but the
       claim that the surviving peak is a *physiological* cycle has no external reference behind it.
       `heuristic` would undersell the null work; `emerging` would assert a validation nobody has done. */
    peakCycSec: {
      label: 'FFT Cycle Length',
      unit: 's',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Periodogram peak converted to a period, gated by a fitted-background significance test; null when no peak clears it'
    },
    peakFreqHz: {
      label: 'FFT Peak Freq',
      unit: 'Hz',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Dominant SpO2 frequency (DFT), same significance gate as FFT Cycle Length'
    },
    pbDivergeCount: { label: 'PB Diverge', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Count of periodic-breathing divergence events, bespoke detector' },
    pbDivergePct: { label: 'Diverge %', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Share form of the divergence count' },
    couplingScore: { label: 'Coupling', unit: '%', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Coupling score, bespoke composite' },
    spo2IQR: { label: 'SpO₂ IQR', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Interquartile range of the sensed SpO₂ series' },
    spo2P5: {
      label: 'SpO₂ P5',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: '5th percentile of the measured SpO₂ samples (absent seconds excluded); null under 60 measured samples, with spo2PctReason'
    },
    spo2P10: {
      label: 'SpO₂ P10',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: '10th percentile of the measured SpO₂ samples (absent seconds excluded); null under 60 measured samples, with spo2PctReason'
    },
    spo2P25: {
      label: 'SpO₂ P25',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: '25th percentile of the measured SpO₂ samples (absent seconds excluded); null under 60 measured samples, with spo2PctReason'
    },
    spo2P75: {
      label: 'SpO₂ P75',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: '75th percentile of the measured SpO₂ samples (absent seconds excluded); null under 60 measured samples, with spo2PctReason'
    },
    spo2P90: {
      label: 'SpO₂ P90',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: '90th percentile of the measured SpO₂ samples (absent seconds excluded); null under 60 measured samples, with spo2PctReason'
    },
    condMeanBelow94: {
      label: 'Cond Mean',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Conditional mean of SpO₂ while below 94% — a statistic of the sensed series'
    },
    condPctBelow94: { label: 'Cond %', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Share of the recording below 94%' },
    nadirBinLt4: {
      label: 'Nadir >91%',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Histogram bin of sensed event nadirs by ABSOLUTE LEVEL (nadir >91%), not by drop depth — oxydex-dsp.js:4524 bins on `nad`; the level and the depth are different quantities (baseline 99→92 is a 7% drop and still >91%). Direction corrected with it: the render treats fewer as better'
    },
    nadirBin46: {
      label: 'Nadir 90-91%',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Histogram bin of sensed event nadirs by ABSOLUTE LEVEL (90–91%), not by drop depth — see nadirBinLt4'
    },
    nadirBin69: {
      label: 'Nadir 88-89%',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Histogram bin of sensed event nadirs by ABSOLUTE LEVEL (88–89%), not by drop depth — see nadirBinLt4'
    },
    nadirBinGt9: {
      label: 'Nadir <88%',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Histogram bin of sensed event nadirs by ABSOLUTE LEVEL (<88%, summed from the two lowest bins), not by drop depth — see nadirBinLt4'
    },
    rmssdProxy: {
      label: 'RMSSD proxy',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Named `proxy` in the code — pulse-interval analogue of RMSSD, not RR-interval RMSSD'
    },
    hrIQR: { label: 'HR IQR', unit: 'bpm', goodDirection: 'down', depth: 'advanced', evidence: 'heuristic', cite: 'Interquartile range of the sensed pulse rate' },
    hrPbContrast: { label: 'PB HR Δ', unit: 'bpm', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Pulse-rate contrast between periodic-breathing and non-PB windows' },
    meanHrPb: { label: 'Mean HR PB', unit: 'bpm', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Mean pulse rate within PB windows' },
    meanHrRest: { label: 'Mean HR Rest', unit: 'bpm', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Mean pulse rate outside PB windows' },
    pnn3Equiv: { label: 'pNN3-equiv', unit: '%', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Named `-equiv` — a pNN50-style analogue on pulse intervals' },
    rsaProxy: { label: 'RSA proxy', unit: '', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Named `proxy` in the code' },
    breathsPerMin: {
      label: 'Breaths/min',
      unit: '/min',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Respiratory rate derived from RSA in the pulse signal, not from a respiratory band. The search runs over 20 bins of 0.13\u20130.33 Hz, so the only reportable values are 7.8\u201319.8 /min. HEURISTIC, demoted from emerging 2026-11-30: a held-out run against two independent inductance belts read a median proxy-minus-belt bias of \u22124.64 /min (\u00b10.2657, n 310 control-clean of 500 offered) against a band of \u00b12 /min frozen before the run \u2014 FAIL (nsrr-resprate-validate, analysis/nsrr_heldout_band_runs_2026-11-30.json)'
    },
    rsaPeakFreq: {
      label: 'RSA Peak Freq',
      unit: 'Hz',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Spectral peak of the RSA band — method standard, application unvalidated here'
    },
    rsaPeakPow: { label: 'RSA Power', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Power in the RSA band' },
    oscEpisodeCount: { label: 'Flagged Windows', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Windows the oscillation detector flagged' },
    oscPeakCrossings: { label: 'Peak Crossings', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Crossing count from the same detector' },
    restlessWindows: { label: 'Restless Windows', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Motion-derived restlessness count' },
    arousalIndex: { label: 'Arousal Index', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Arousal index inferred without EEG' },
    hbTotal: {
      label: 'Total Burden',
      unit: '%·min',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Hypoxic-burden aggregate — the sum of n.hb.rate before the division by hours. Lowered with hypoxicBurden and hbRate on 2026-12-25 (Tern #25486): it is the same sum, and the Modrat read found no gain over ODI-4 for it.'
    },
    hbRate: {
      label: 'Burden Rate',
      unit: '%·min/h',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Per-hour form of the burden aggregate (n.hb.rate), the number that hypoxicBurden grades. The Modrat read (pre-statements/2026-12-23-oxydex-event-indices-study.md, Tern #25486) tested this number on the OxyDex code after #8732, not on the stamped file. It gave no gain over ODI-4.'
    },

    /* ── EXPERIMENTAL — plausible node composite, not externally validated ──── */
    nsi: { label: 'NSI', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Nocturnal Stress Index — OxyDex composite (dip-rate + AUC-90 + T95 + AAI), internal' },
    sleepStability: { label: 'Sleep stability', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'OxyDex sleep-stability score — internal composite' },
    sbii: {
      label: 'SBII',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Sleep-breathing instability index — Σ(D²·T)/TRT, SHHS-calibrated quintiles; best oximetry predictor of CVD mortality (Hui 2024, Respirology 29:825). Oximetry-derived, single-cohort — emerging, not yet consensus-standard'
    },
    pred3p: {
      label: 'pRED-3p',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: '% recording time with ≥3% desaturation events, SHHS-calibrated quintiles; CVD-morbidity predictor (Hui 2024, Respirology 29:825). Oximetry-derived, single-cohort — emerging'
    },
    desSev: {
      label: 'DesSev',
      unit: '%-min/hr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Area-based desaturation severity, fully automated (Kulkas 2013) — published oximetry index, not yet consensus-standard — emerging'
    },
    /* CT thresholds — raw cumulative time below SpO₂ cut-offs (direct signal integration) */
    ct90: { label: 'CT<90', unit: 'min', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Cumulative time SpO₂<90% — direct integration of the recorded signal' },
    ct89: { label: 'CT<89', unit: 'min', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Cumulative time SpO₂<89% — direct integration of the recorded signal' },
    ct88: { label: 'CT<88', unit: 'min', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Cumulative time SpO₂<88% — direct integration of the recorded signal' },
    ct85: { label: 'CT<85', unit: 'min', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Cumulative time SpO₂<85% — direct integration of the recorded signal' },
    odri: { label: 'ODRI', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Oxygen-desaturation resaturation index — internal composite' },
    spo2Skew: { label: 'SpO₂ Skew', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Distribution skew of SpO₂ — internal shape metric' },
    hd94: { label: 'HD94/hr', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Hypoxic-dose rate below 94% — internal composite' },

    /* ── HEURISTIC — convenience estimate / population proxy ────────────────── */
    /* ANS age + BP projection REMOVED 2026-06-21 (external-review WP-A): a
     population regression dressed as a personal age, and cuffless BP from
     oximetry — neither survives its own disclaimer as a surfaced metric. See
     DEX-METRIC-REMOVAL-AUDIT-BRIEF.md. VO₂ retained at research depth only. */
    vo2est: { label: 'VO₂max est', unit: 'ml/kg/min', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Nocturnal HR-ratio VO₂max estimate — population proxy, not CPET' },

    /* ── Coverage expansion (2026-06) — the cards/table render ~75 metrics; the
     set below classifies the high-traffic ones so they don't fall through to
     the experimental default. Genuinely internal composites are deliberately
     left to the fallback (= experimental), which is the honest level. ─────── */
    /* measured / recording — validated */
    duration: { label: 'Duration', unit: 'min', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Total recording span — direct' },
    motion: { label: 'Motion', unit: '%', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'Accelerometer restless fraction — direct' },
    spo2Nadir: { label: 'SpO₂ Nadir', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Lowest sustained SpO₂ (nadir) — direct oximeter reading' },
    maxSpo2: { label: 'Max SpO₂', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Highest recorded SpO₂ — direct oximeter reading' },
    spo2Std: { label: 'SpO₂ Std Dev', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'SD of nocturnal SpO₂ — signal-stability statistic, direct' },
    /* HR / pulse-variability proxies (1 Hz pulse, NOT RR intervals) — experimental */
    rmssd: { label: 'RMSSD', unit: 'bpm*', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: '1 Hz pulse-rate RMSSD proxy — not RR-interval HRV' },
    sdsd: {
      label: 'SDSD',
      unit: 'bpm*',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'experimental',
      cite: '1 Hz pulse-rate SDSD proxy — sample SD of the successive pulse-rate differences that RMSSD reads; not RR-interval HRV; null under two pairs, with sdsdReason'
    },
    hrVarSd: { label: 'HR-Var SD', unit: 'bpm', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'SD of 1 Hz pulse rate — variability proxy (not RR SDNN)' },
    hrFloor: { label: 'HR Floor', unit: 'bpm', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: '5th-percentile nocturnal pulse — resting-tone marker' },
    hrSlope: { label: 'HR Slope', unit: '/hr', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'Overnight HR drift slope' },
    nocDip: { label: 'Noc. Dip', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'emerging', cite: 'Nocturnal HR dipping (intra-night)' },
    sd1: { label: 'SD1', unit: 'bpm*', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Poincaré SD1 from 1 Hz pulse — proxy' },
    sd1sd2: { label: 'SD1/SD2', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Poincaré SD1/SD2 ratio — proxy' },
    /* training-zone heuristics from HR */
    readiness: { label: 'Readiness', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'OxyDex recovery-readiness composite — internal' },
    z2win: { label: 'Z2 Window', unit: 'bpm', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Karvonen zone-2 training window — population heuristic' },
    mafHr: { label: 'MAF HR', unit: 'bpm', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Maffetone aerobic ceiling — 180−age heuristic' },
    karvZone: {
      label: 'Training Zone',
      unit: 'bpm',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Karvonen HR training zones (Z1–Z5) — %-HRR population heuristic, not individualized'
    },
    /* motion-derived sleep — emerging */
    sol: { label: 'SOL', unit: 'min', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Sleep-onset latency — motion-derived proxy' },
    waso: { label: 'WASO', unit: 'min', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Wake after sleep onset — motion-derived proxy' },
    oscWindows: { label: 'Osc Windows', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Periodic-breathing oscillation windows' },

    /* ── CROSSNIGHT metric (OXYDEX-CROSSNIGHT -III §1) — PB BURDEN as a rate (oscillation episodes
     per hour), trended night-to-night by the Integrator Longitudinal view. DISTINCT from
     `periodicBreathing` below: that one grades a single emitted episode EVENT, this one grades the
     per-night RATE. Same derived-SpO₂-oscillation provenance, but the RATE was tested and the EVENT was
     not: the Modrat read (2026-12-25) lowered the rate to HEURISTIC, and the event keeps EXPERIMENTAL.
     Never `measured`. Registry entry added by the REGISTRY-PROJECTION Phase-2 residue pass: OXY_DEFS.pbIndex
     had no registry counterpart, so its longitudinal badge fell to the experimental FALLBACK rather
     than a graded lookup, and `registry-defs-parity` could only ⊘ SKIP it. ───────────────────────── */
    pbIndex: {
      label: 'PB Index',
      unit: '/hr',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Periodic-breathing oscillation episodes per hour — derived SpO₂-oscillation signature, not an airflow-scored event. Lowered from experimental by the Modrat read, pre-statements/2026-12-23-oxydex-event-indices-study.md (Kestrel #25466, Tern #25475): tested on the OxyDex code after #8732, not on the stamped file. One set decides: on challenge the rank correlation was 0.17, the area under the curve 0.57, and the gain over ODI-4 -0.16.'
    },

    /* ── EVENT-STREAM metric (OXYDEX-NODE-EXPORT-ENVELOPE §2b) — the tier the Integrator/render
     resolve for an emitted periodic_breathing ganglior_event. A PB/Cheyne-Stokes episode is a
     DERIVED SpO₂-oscillation signature across many breaths (not a single scored respiratory event),
     so it sits at EXPERIMENTAL — below a scored desaturation (odi4 validated / odi3 emerging) but
     still real signal. NEVER `measured` (OxyDex infers respiration from an SpO₂ proxy). ─────────── */
    periodicBreathing: {
      label: 'Periodic breathing',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Periodic-breathing / Cheyne-Stokes oscillation episode — derived SpO₂ oscillation signature, not an airflow-scored event'
    },

    /* ── §2.5 REGISTRATION SWEEP (DEEP-AUDIT-VI-FOLLOWUPS, 2026-09-02) ─────────────────────────
       35 metrics the OxyDex reference GRADES and the DSP computes, with no registry entry to grade
       them against: `cohesion-badges` could not compare a tier it had no authority for, so each card
       carried a badge nothing backed. Grades are derived from the CODE, by one rule stated once:
         · `measured`     — a direct readout of sensed values; no tuned threshold, no model
         · `heuristic`    — a tuned or rule-of-thumb threshold decides the number
         · `experimental` — a bespoke composite/score, or an established method transferred to a
                            signal it was not validated on (the `dfaAlpha1` precedent: name the
                            transfer in the cite rather than inheriting the method's standing)
       WHERE THAT RULE WOULD RAISE A BADGE, IT IS NOT TAKEN. Eight entries (MODL, HR Nadir Timing,
       Circadian HR Amplitude, LF/HF Power, O₂-HR Efficiency, RMSSD Arc, SPI, Vagal Index) keep the
       guide's more conservative `heuristic`: a grade that understates trust is not a false claim,
       and upgrading one on a rule I authored is the fabricated authority the badge mandate exists to
       prevent. They are recorded in the FOLLOWUPS stamp so a later pass can decide deliberately.
       Four entries go the other way and the guide is corrected with them — it claimed `measured`,
       which means DIRECTLY SENSED, for two threshold counts and two derived estimates. */
    bluntedArousalFlag: {
      label: 'BLUNTED AROUSAL Flag',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Flag: PB divergence >=75% AND >=6 oscillation episodes (oxydex-dsp.js:3767) — two tuned cuts, not a validated criterion'
    },
    biCv: {
      label: 'Breathing Irregularity CV (biCV)',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'CV of the inter-event interval series (see IEI) — a dispersion ratio over a bespoke interval definition'
    },
    csScore: {
      label: 'CS Score',
      unit: '/3',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Constructed 0-3 indicator count for CSR-like breathing (cycle 40-130 s + BLUNTED_AROUSAL + CRC<0.2 + low-ODI/high-PB). Not a likelihood and not validated: night-level agreement with CPAP PB scoring was kappa -0.039. Lowered from experimental by the Modrat read, pre-statements/2026-12-23-oxydex-event-indices-study.md (Kestrel #25466, Tern #25475): tested on the OxyDex code after #8732, not on the stamped file. One set decides: on challenge the rank correlation was 0.14, the area under the curve 0.54, and the gain over ODI-4 -0.19.'
    },
    circadianHrAmp: {
      label: 'Circadian HR Amplitude / Nadir Hour',
      unit: 'bpm',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Ground (Kestrel, 2026-09-02): a fitted model is not a threshold, and cosinor on oximeter pulse rate is the same transfer class as dfaAlpha1. Least-squares cosine fit to the nightly HR vector — the cosinor method applied to a single night, a transfer this suite has not validated'
    },
    clusteringIdx: {
      label: 'Clustering Index',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Fraction of desaturation nadirs in the second half of the recording; the >0.6 / <0.4 reading is a rule of thumb'
    },
    desatAsym: {
      label: 'Desaturation Asymmetry',
      unit: 'ratio',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: "|mean dip slope| / |mean recovery slope| (oxydex-dsp.js computeDesatAsymmetry), each leg between the nadir and the level that closes an event; the >1.5 abrupt / <0.7 gradual bands are this suite's own and name no cause"
    },
    dipSlope: {
      label: 'Dip Slope',
      unit: '%/s',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Mean rate of fall from the last sample at the closing level to the nadir, negative %/s — descriptive of the detected event set, no validated cut'
    },
    hrAsym: {
      label: 'HR Asymmetry',
      unit: 'ratio',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Mean rise of HR between adjacent samples / mean fall (oxydex-dsp.js computeHRAsymmetry); the 0.85 and 1.15 limits are the limits of this suite'
    },
    hrCv: {
      label: 'HR CV',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'SD/mean x100 of each measured HR second — an SDNN proxy normalised by rate, not an HRV standard'
    },
    hrDecelRuns: {
      label: 'HR Deceleration Runs',
      unit: 'count',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Runs with a >=3 bpm decrease sustained >=30 s (oxydex-dsp.js:1623) — two tuned cuts'
    },
    hrNadirTiming: {
      label: 'HR Nadir Timing',
      unit: 'h',
      goodDirection: '',
      depth: 'advanced',
      evidence: 'measured',
      cite: "Ground (Kestrel, 2026-09-02): registry precedent `minSpo2` ('lowest recorded — direct reading'); the 5-min smoothing window is named above and does not make the readout a threshold. Hour from recording start of the lowest 5-min smoothed HR — a readout of sensed HR, no model"
    },
    hrQuartileTrend: {
      label: 'HR Quartile Trend',
      unit: 'bpm',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Mean HR in Q4 minus Q1 of the recording — a bespoke trend contrast'
    },
    iei: {
      label: 'IEI',
      unit: 's',
      goodDirection: '',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Mean and SD of the QUIET interval between desaturation events (next start minus previous end, oxydex-dsp.js computeIEI) — an inter-event gap, not a nadir-to-nadir cycle length'
    },
    intraNightNsi: {
      label: 'Intra-Night NSI',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'The Nocturnal Stress Index computed over three 90-min epochs — a bespoke composite, per-epoch'
    },
    lfHfPower: {
      label: 'LF / HF Power',
      unit: 'ms2',
      goodDirection: '',
      depth: 'research',
      evidence: 'experimental',
      cite: "Ground (Kestrel, 2026-09-02): the dfaAlpha1 precedent verbatim — an established method TRANSFERRED to oximeter pulse rate keeps the transfer named rather than inheriting the method's standing. DFT band power 0.04-0.15 Hz (LF) and 0.15-0.40 Hz (HF) (oxydex-dsp.js:4934) — the Task-Force HRV bands applied to oximeter PULSE rate, a transfer this suite has not validated"
    },
    longestCleanRun: {
      label: 'Longest run above 95 %',
      unit: 'min',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Longest uninterrupted run of SpO2 > 95% (oxydex-dsp.js:1481) — a single tuned threshold; it does not test motion or artifact flags'
    },
    modl: {
      label: 'MODL',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: "Ground (Kestrel, 2026-09-02): registry precedent `nadirDepth` ('mean depth of those nadirs, in the sensed unit', measured) — a mean of sensed values over a threshold-defined set; the threshold belongs to the DETECTION metric (odi3), not to the mean. Mean SpO2 of samples inside detected desaturation events — a readout of sensed SpO2 over the detected set"
    },
    motionBursts: {
      label: 'Motion Bursts',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Count of motion runs lasting >=3 consecutive samples (oxydex-dsp.js:1465) — a tuned minimum length'
    },
    o2HrEfficiency: {
      label: 'O₂-HR Efficiency',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: "Ground (Kestrel, 2026-09-02): CLAUDE.md §🎫's retired-vocabulary mapping composite→experimental — a bespoke composite at `heuristic` understates the house definition. Per-event HR rise divided by SpO2 drop — a bespoke coupling ratio; the <0.3 blunted / <0.8 moderate bands are this suite's own"
    },
    postDipHrResponse: {
      label: 'Post-Dip HR Response',
      unit: 'bpm',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean HR difference between each desaturation nadir and 60 s later — a difference of sensed HR at defined offsets'
    },
    rmssdArc: {
      label: 'RMSSD Arc',
      /* DERIVED FROM THE CODE, not converted (2026-10-06). `computeRMSSDarc` takes the RMSSD of the
         PULSE-RATE series (`r.hr`, bpm — never an RR/ms series; the cite below already said "pulse-rate
         RMSSD proxy"), over `WIN = 1800` rows of 1 Hz O2Ring CSV = 30-minute windows, and regresses it
         on the WINDOW INDEX (`{ x: i, y: v }`). So the slope is bpm per 30-min window. The old 'ms/h'
         was wrong in the numerator (bpm, not ms) and the denominator (per 30-min index, not per hour) —
         wrong in KIND, so no scale factor repairs it. The DSP is NOT rescaled: its own labels gate on
         `slope < -0.2` / `> 0.2` in these native units, and restating the slope per hour would move
         every published number and invalidate those thresholds. The declaration follows the code. */
      unit: 'bpm/30min',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Ground (Kestrel, 2026-09-02): §🎫 composite→experimental. OLS slope of 30-min windowed RMSSD across the night — a bespoke trend over a pulse-rate RMSSD proxy'
    },
    recoveryCv: {
      label: 'Recovery CV',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'SD/mean x100 of the inter-event interval series — same source as IEI, expressed as a percentage'
    },
    recoverySlope: {
      label: 'Recovery Slope',
      unit: '%/s',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Mean rate of resaturation from nadir to event close — descriptive of the detected event set'
    },
    spo2Autocorr1: {
      label: 'SpO₂ Autocorrelation lag-1',
      unit: 'r',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pearson correlation of consecutive SpO2 samples — a standard statistic used here as a bespoke smoothness index'
    },
    spo2Ceiling: {
      label: 'SpO₂ Ceiling',
      unit: 'count',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Count of runs of >=5 consecutive samples at SpO2 >= 99% (oxydex-dsp.js computeSpO2Ceiling) — two tuned cuts; a sensor-ceiling indicator, not a physiological measurement'
    },
    spo2NadirTiming: {
      label: 'SpO₂ Nadir Timing',
      unit: 'h',
      goodDirection: '',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Hours from recording start of the first and last detected desaturation nadir — a readout of event times'
    },
    spo2SampEn: {
      label: 'SpO₂ SampEn',
      unit: '',
      goodDirection: '',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Sample entropy of the SpO2 series — an established complexity measure applied to oximetry, a transfer this suite has not validated'
    },
    spo2HrLag: {
      label: 'SpO₂–HR Lag',
      unit: 's',
      goodDirection: '',
      depth: 'research',
      evidence: 'experimental',
      cite: 'MEDIAN of per-window argmax SpO2-HR cross-correlation lag, searched over 0-120 s (oxydex-dsp.js:5085) — an estimate, not a sensed quantity'
    },
    spo2StableWindows: {
      label: 'Stable SpO₂ Windows',
      unit: 'count',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Count of 5-min windows with SpO2 SD < 1% (oxydex-dsp.js:1566) — a single tuned threshold'
    },
    worst10MinSpo2: {
      label: 'Worst 10-min SpO₂',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Lowest mean SpO2 over any 10-min sliding window — a readout of sensed SpO2'
    },
    worst30MinT95: {
      label: 'Worst 30-min T95',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'Highest T95 over any 30-min rolling window; T95 itself is a threshold statistic (time below 95%)'
    },

    /* ── ECG CROSS-CONFIRMATION AND THE FULL TABLE'S LAST UNREGISTERED ROWS ───────────────
       Tern batch 14 rows O-3, O-4 and O-5. Twelve numbers reached a reader with NO entry here: the
       six tiles of `oxyEcgFusionSection` carried no disc at all, five rows of
       `buildFullMetricsTable` took the hollow `experimental` fallback with no cite, and `Sample rate`
       sat in `_META_DENY` beside `date` and `start` although the DSP MEASURES it. A fallback disc is
       a grade nobody declared, so each number below now carries the tier its own method earns. The
       fusion numbers are computed in `oxyComputeFusion`; the ECG time-domain values arrive from a
       paired ECGDex export, which measures them on real RR intervals. */
    confirmedApnea: {
      label: 'Confirmed apnea',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Count of ECG-covered desaturations that co-occur with a directionally-consistent heart-rate surge inside an internal lead/trail gate (oxyComputeFusion). The gate widths and the chance-level test are ours; no external study validates this cross-confirmation rule'
    },
    ecgRmssd: {
      label: 'Real rMSSD (ECG)',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'rMSSD over the paired ECGDex export’s RR intervals (Pan–Tompkins R-peaks, Malik correction) — a direct time-domain reading, not the 1 Hz pulse-rate proxy this node computes itself (rmssd)'
    },
    ecgMeanHr: {
      label: 'ECG mean HR',
      unit: 'bpm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean heart rate over the paired export’s R-peak intervals — a direct reading of detected beats'
    },
    ecgSdnn: {
      label: 'SDNN',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Standard deviation of the paired export’s corrected RR intervals — a direct time-domain reading'
    },
    ecgPnn50: {
      label: 'pNN50',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Share of successive RR differences above 50 ms in the paired export — a direct count over corrected intervals. Sibling of the 1 Hz pNN3 (pnn3), which is a proxy'
    },
    ansAgeEcg: {
      label: 'ANS age (ECG)',
      unit: 'yr',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'A population age regression over an rMSSD·SDNN·resting-HR composite, read back as one person’s age. The node’s own projected ANS-age card was removed in 2026-06 for exactly this shape (external review WP-A); the row survives in the full table and is tiered as the age proxy it is'
    },
    pulseVsEcgHr: {
      label: 'Pulse vs ECG HR',
      unit: 'bpm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Difference between two measured mean heart rates — the oximeter’s pulse rate and the paired export’s R-peak rate. Arithmetic over two direct readings, with no model between them'
    },
    desatArousalLatency: {
      label: 'Desat→arousal latency',
      unit: 's',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Median lag from a desaturation nadir to its paired heart-rate surge, and the event typing drawn from that lag (oxyComputeFusion). Both the pairing gate and the type boundaries are internal'
    },
    hypoxicDosePerEvent: {
      label: 'Hypoxic dose / event',
      unit: '%·min',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Fixed-94% hypoxic burden (hbTotal) times the ECG coverage, divided by an event count. Lowered with hypoxicBurden on 2026-12-25 (Tern #25486): its numerator is the sum that the Modrat read found no gain for.'
    },
    oscTotalCrossings: {
      label: 'Total crossings',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Total envelope crossings over the oscillation episodes — the same internal oscillation family as oscIndex and oscPeakCrossings, and no better established'
    },
    /* ── THE SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7) ────────────────────────────────
       The ids are the ones `sq-table.js` names in `SQ_ROWS`. A fact this node cannot hold keeps the
       grade of the measurement, with a null value and its named reason beside it (§∅). */
    meanSQI: {
      label: 'Node SQI',
      emittedAt: 'signalQuality.channels.spo2.nodeSqi.value',
      unit: '0–1',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean quality score of the channel — absent here, because the ring states none, and the cell names that'
    },
    coverage: {
      label: 'Coverage',
      emittedAt: 'signalQuality.channels.spo2.coverage.value',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Stamps with a reading against the instants the recorded envelope holds at its median step — direct count'
    },
    sqEpochs: {
      label: 'Epoch population',
      emittedAt: 'signalQuality.channels.pulse.epochs.value',
      unit: 'windows',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Five-minute windows that hold a value for this channel — direct count'
    },
    sqTiming: {
      label: 'Axis rate',
      emittedAt: 'signalQuality.channels.spo2.timing.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Device rate against a host stamp in the same row — absent here, because a ring row carries one clock'
    },
    sqDrift: {
      label: 'Night drift',
      emittedAt: 'signalQuality.channels.spo2.drift.value',
      unit: 'ppm',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Ring clock rate against the host clock, from the reads of the ring clock log through DexClock.hostAxis (Clock Contract §7)'
    },
    sqReference: {
      label: 'Reference Δ',
      emittedAt: 'signalQuality.channels.pulse.reference.value',
      unit: 'bpm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean pulse rate against the mean ECG heart rate of the paired night — direct difference'
    },
    sqFlatline: {
      label: 'Flatline share',
      emittedAt: 'signalQuality.channels.spo2.flatline.value',
      unit: '% of samples',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Share of the readings inside a run that the fault rule of this node names — direct census'
    },
    sqRail: {
      label: 'Rail census',
      emittedAt: 'signalQuality.channels.spo2.rail.value',
      unit: 'samples at the rail',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Samples at a declared full-scale bound — absent here, because no column declares one'
    },
    sqSnr: {
      label: 'In-band SNR',
      emittedAt: 'signalQuality.channels.spo2.snr.value',
      unit: 'ratio',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'In-band against out-of-band power — absent here, because a derived value has no signal band'
    },
    sqMains: {
      label: 'Mains ratio',
      emittedAt: 'signalQuality.channels.spo2.mains.value',
      unit: 'ratio to in-band power',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mains-band against in-band power — absent here, because a derived value has no mains band'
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
    sampleRate: {
      label: 'Sample rate',
      unit: 'Hz',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Median step between consecutive sample stamps, measured per recording (ctPrec.ctCadenceMs). It was a constant 1 Hz until residue 2026-09-29-oxydex-counts-rows-as-seconds. With no usable stamps the DSP falls back to 1 Hz for its counts and marks the source assumed-1Hz; the row then prints an em dash and names the fallback'
    }
  };

  /* ── Alias map: UI label (as rendered today) → registry id ─────────────────
   Lets the render helpers resolve a badge from the EXISTING label string with
   zero call-site churn (Preservation Rule). Match is case/space-insensitive on
   the normalized label; aliases cover UI variants ("ODI-4 Rate" → odi4). */
  var OXY_LABEL_ALIAS = {
    // §6.5 — the labels these metrics actually render with
    mos: 'mos',
    'oximetry grade': 'mos',
    'δ-index': 'deltaIndex',
    'delta index': 'deltaIndex',
    'pb episodes': 'pbEpisodes',
    'spo₂ oscillation index': 'oscIndex',
    'spo2 oscillation index': 'oscIndex',
    'episode range': 'episodeRange',
    'periodicity pattern': 'periodicityPattern',
    pnn3: 'pnn3',
    aai: 'aai',
    wtdsi: 'wtdsi',
    sfi: 'sfi',
    'odi-4': 'odi4',
    'odi-4 rate': 'odi4',
    odi4: 'odi4',
    'odi-3': 'odi3',
    'odi-3 (mean baseline)': 'odi3MeanBl',
    'odi-4 (mean baseline)': 'odi4MeanBl',
    // the research-panel labels `prettify` builds from the object's fields
    'odi3 mean bl': 'odi3MeanBl',
    'odi3 mean bl count': 'odi3MeanBl',
    'odi4 mean bl': 'odi4MeanBl',
    'odi4 mean bl count': 'odi4MeanBl',
    'odi-3 rate': 'odi3',
    'mean spo₂': 'meanSpo2',
    'mean spo2': 'meanSpo2',
    '7d spo₂': 'spo2Drift',
    'spo₂': 'meanSpo2',
    spo2: 'meanSpo2',
    'min spo₂': 'minSpo2',
    'min spo2': 'minSpo2',
    'min o₂': 'minSpo2',
    'min o2': 'minSpo2',
    t90: 't90',
    't90% time': 't90',
    't90 time': 't90',
    't<90%': 't90',
    't<90': 't90',
    't90 (time <90%)': 't90',
    /* aliases for the 2026-08-16 adjudication — see the block above */
    'stability r²': 'stabilityR2',
    trend: 'scoreTrend',
    'spo2 night cv': 'spo2NightCV',
    'pb trend': 'pbTrend',
    'poor nights (<50)': 'poorNightsPct',
    'odi-4 δ (first→last)': 'odi4Delta',
    'sol trend': 'solTrend',
    'pos shifts': 'posShifts',
    lcsp: 'lcsp',
    'longest still period': 'lcsp',
    'rem ~est': 'remProxy',
    'deep ~est': 'deepProxy',
    'hr rest': 'hrRest',
    'hr max': 'hrMaxKpi',
    dfa: 'dfaAlpha1',
    ssi: 'ssiIdx',
    cdi: 'cdiIdx',
    hypload: 'hypLoad',
    recidx: 'recIdx',
    oxycrash: 'oxyCrash',
    'spo₂ cov': 'spo2CoV',
    'auc-90 rate': 'auc90Rate',
    'dip-3/hr': 'dip3Rate',
    'nadir count': 'nadirCount',
    'nadir depth': 'nadirDepth',
    'nadir recov': 'nadirRecov',
    circadian: 'circadianScore',
    'pulse, end minus start': 'circadianScore',
    'longest run above 95 %': 'longestCleanRun',
    'decel cap': 'decelCap',
    apen: 'apEn',
    bradycardia: 'bradyCount',
    tachycardia: 'tachyCount',
    'waso win': 'wasoWindows',
    'ultradian cycles': 'ultradianCycles',
    'hr valleys': 'ultradianValleys',
    'crc index': 'crcIdx',
    'pb diverge': 'pbDivergeCount',
    'diverge %': 'pbDivergePct',
    coupling: 'couplingScore',
    'spo₂ iqr': 'spo2IQR',
    'cond mean': 'condMeanBelow94',
    'cond %': 'condPctBelow94',
    /* BOTH SPELLINGS RESOLVE. The depth-shaped labels ('nadir<4%' …) were what the render displayed
       until 2026-09-02, when they were corrected to the LEVEL the code actually bins on; they stay
       here so any surface still carrying the old string keeps its badge instead of falling through to
       the fabricated-`experimental` path. New labels added beside them, not instead of them. */
    'nadir >91%': 'nadirBinLt4',
    'nadir 90-91%': 'nadirBin46',
    'nadir 88-89%': 'nadirBin69',
    'nadir <88%': 'nadirBinGt9',
    'odi-4 / ahi est': 'ahiEst',
    'nadir<4%': 'nadirBinLt4',
    'nadir 4-6': 'nadirBin46',
    'nadir 6-9': 'nadirBin69',
    'nadir>9%': 'nadirBinGt9',
    'rmssd proxy': 'rmssdProxy',
    'hr iqr': 'hrIQR',
    'pb hr δ': 'hrPbContrast',
    'mean hr pb': 'meanHrPb',
    'mean hr rest': 'meanHrRest',
    'pnn3-equiv': 'pnn3Equiv',
    'rsa proxy': 'rsaProxy',
    'breaths/min': 'breathsPerMin',
    'rsa peak freq': 'rsaPeakFreq',
    'rsa power': 'rsaPeakPow',
    'flagged windows': 'oscEpisodeCount',
    'peak crossings': 'oscPeakCrossings',
    /* The fusion tiles and the full table name these metrics in their own words (rows O-3/O-4/O-5).
       `cvhr index (ecg)` is the registered CVHR index read off real RR instead of the 1 Hz pulse, so
       it resolves to that entry rather than to an invented tier of its own. */
    'confirmed apnea': 'confirmedApnea',
    'cvhr index (ecg)': 'cvhrIndex',
    'pulse vs ecg hr': 'pulseVsEcgHr',
    'real rmssd (ecg)': 'ecgRmssd',
    'desat→arousal latency': 'desatArousalLatency',
    'hypoxic dose / event': 'hypoxicDosePerEvent',
    'ecg mean hr': 'ecgMeanHr',
    sdnn: 'ecgSdnn',
    pnn50: 'ecgPnn50',
    'ans age (ecg)': 'ansAgeEcg',
    'total crossings': 'oscTotalCrossings',
    'sample rate': 'sampleRate',
    'restless windows': 'restlessWindows',
    'arousal index': 'arousalIndex',
    'total burden': 'hbTotal',
    'burden rate': 'hbRate',
    'frag index': 'sfi',
    'motion %': 'motion',
    'nsi mean': 'nsi',
    't95% time': 't95',
    t95: 't95',
    't95% time below': 't95',
    't95 (time <95%)': 't95',
    't88 time': 't88',
    t88: 't88',
    'hypoxic burden': 'hypoxicBurden',
    'hypoxic burden rate': 'hypoxicBurden',
    'hd94/hr': 'hd94',
    'mean hr': 'meanHr',
    'min hr': 'minHr',
    'max hr': 'maxHr',
    'hr spikes': 'hrSpikes',
    nsi: 'nsi',
    'sleep eff': 'sleepEff',
    'sleep efficiency': 'sleepEff',
    odri: 'odri',
    'spo₂ skew': 'spo2Skew',
    'spo2 skew': 'spo2Skew',
    sbii: 'sbii',
    'sbii quintile': 'sbii',
    'pred-3p': 'pred3p',
    'pred 3p': 'pred3p',
    pred: 'pred3p',
    'pred quintile': 'pred3p',
    dessev: 'desSev',
    'ct<90': 'ct90',
    'ct<89': 'ct89',
    'ct<88': 'ct88',
    'ct<85': 'ct85',
    'training zone': 'karvZone',
    'sleep stability': 'sleepStability',
    'vo₂max est': 'vo2est',
    'vo2max est': 'vo2est',
    'vo₂max estimate': 'vo2est',
    'vo2max estimate': 'vo2est',
    'cvhr index': 'cvhrIndex',
    'cvhr / ahi est': 'ahiEst',
    /* coverage expansion */
    duration: 'duration',
    motion: 'motion',
    'spo₂ nadir': 'spo2Nadir',
    'spo2 nadir': 'spo2Nadir',
    'max spo₂': 'maxSpo2',
    'max spo2': 'maxSpo2',
    'spo₂ std dev': 'spo2Std',
    'spo2 std dev': 'spo2Std',
    'spo₂ std': 'spo2Std',
    'spo2 std': 'spo2Std',
    sleep: 'duration',
    rmssd: 'rmssd',
    'hr-var sd': 'hrVarSd',
    'hr-var proxy': 'hrVarSd',
    'hr floor': 'hrFloor',
    'hr floor (p5)': 'hrFloor',
    'hr slope': 'hrSlope',
    'noc. dip': 'nocDip',
    'noc dip': 'nocDip',
    sd1: 'sd1',
    'sd1/sd2': 'sd1sd2',
    readiness: 'readiness',
    'recovery readiness': 'readiness',
    'z2 window': 'z2win',
    'maf hr': 'mafHr',
    'training zones': 'karvZone',
    sol: 'sol',
    waso: 'waso',
    'waso %': 'wasoPct',
    'osc windows': 'oscWindows',
    'oscillation windows': 'oscWindows',
    /* event-stream impulse label → grade (OXYDEX-NODE-EXPORT-ENVELOPE §2b) */
    'periodic breathing': 'periodicBreathing',
    /* OXYDEX-FFT-CYCLE-NULL §6 — the CSV headers and the reference guide's card title. The guide names
       the card "SpO₂ FFT" with the formula "Dominant Frequency (DFT)", so both spellings of the
       subscript are covered: `_norm` lowercases but does not fold ₂ to 2, and the guide emits the HTML
       entity, so a reader copying either form resolves. */
    'fft cycle length': 'peakCycSec',
    'fft cycle length (s)': 'peakCycSec',
    'fft peak freq': 'peakFreqHz',
    'fft peak freq (hz)': 'peakFreqHz',
    'spo₂ fft': 'peakFreqHz',
    'spo2 fft': 'peakFreqHz',
    'dominant frequency (dft)': 'peakFreqHz',
    periodic_breathing: 'periodicBreathing',
    /* night-row chip + center-KPI short labels */
    z2: 'z2win',
    'hr⌊': 'hrFloor',
    'hr-var': 'hrVarSd',
    hrsl: 'hrSlope',
    sleepeff: 'sleepEff',
    ahi: 'ahiLapatA2a',
    'ahi estimate': 'ahiLapatA2a'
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

  /* idForLabel(label) → registry id | null (used by render helpers) */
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
    if (label != null && OXY_REGISTRY[label]) return String(label);
    var k = _norm(label);
    if (OXY_REGISTRY[k]) return k; // already an id
    if (OXY_LABEL_ALIAS[k]) return OXY_LABEL_ALIAS[k];
    /* A REGISTRY ENTRY'S OWN `label` IS AN AUTHORITY (DEEP-AUDIT-V §2.8). Resolution checked the key
       and the alias map but never the entries' declared labels — so OXY_REGISTRY.meanPi, whose label
       is literally 'Perfusion Idx' and whose grade is `measured`, did not resolve from that exact
       string and rendered a fabricated `experimental` disc. Matching an entry to its own label
       invents nothing; it uses the grade the registry already declared. Built lazily and cached, and
       it runs LAST so an explicit alias always wins. */
    if (!_labelIdx) {
      _labelIdx = {};
      for (var _lk in OXY_REGISTRY) {
        var _le = OXY_REGISTRY[_lk];
        if (_le && _le.label) {
          var _ln = _norm(_le.label);
          if (_ln && !(_ln in _labelIdx)) _labelIdx[_ln] = _lk;
        }
      }
    }
    return _labelIdx[k] || null;
  }

  /* Pure metadata labels (not metrics) — never badge these even with fallback. */
  /* `best night` / `worst night` render a DATE (`bestNight.date`), and `hr range` renders
     `minHr + '–' + maxHr` — TWO separately-registered `measured` metrics in one field, which is the
     chart-caption rule (§🎫) arriving in a KPI. None of the three is a measurement that can carry one
     tier, so they are denied rather than tiered. Owner-ratified 2026-08-16. */
  /* `sample rate` LEFT this list on 2026-12-02 (row O-5). It sat here as recording metadata, beside
     `date` and `start`, from when the row printed a constant 1 Hz. The DSP now MEASURES the cadence
     from the stamps, so the row is a number a reader can be wrong about, and it carries a tier like
     every other measured number (CLAUDE.md §🎫). The rest of this list renders a date, a filename,
     a flag list or two separate metrics in one field — none is one measurement. */
  var _META_DENY = { date: 1, start: 1, end: 1, source: 1, recording: 1, 'active flags': 1, 'best night': 1, 'worst night': 1, 'hr range': 1 };

  /* badgeForLabel(label, fallback) → '<span class="ev …">' | '' — the zero-touch
   hook the render helpers call to place an evidence dot IMMEDIATELY BEFORE any label
   (CLAUDE.md coverage mandate: inline .ev sits before the label in dense/crowded text).
   With fallback=true (the render default), a label with no registry entry gets
   a hollow EXPERIMENTAL badge instead of nothing — realizing the cohesion
   brief's "no entry ⇒ visible experimental, forces coverage" rule, so a metric
   is never silently unbadged. Pure metadata (date/start/…) stays unbadged. */
  function badgeForLabel(label, fallback) {
    if (!global.MetricRegistry) return '';
    var id = idForLabel(label);
    if (!id) {
      if (fallback && !_META_DENY[_norm(label)]) return global.MetricRegistry.badge('experimental', '');
      return '';
    }
    var d = global.MetricRegistry.entry(OXY_REGISTRY, id);
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  /* depthForLabel(label) → 'basic'|'advanced'|'research'|null (optional gating) */
  function depthForLabel(label) {
    var id = idForLabel(label);
    if (!id) return null;
    return global.MetricRegistry ? global.MetricRegistry.entry(OXY_REGISTRY, id).depth : null;
  }

  global.OXY_REGISTRY = OXY_REGISTRY;
  global.OxyRegistry = {
    REGISTRY: OXY_REGISTRY,
    ALIAS: OXY_LABEL_ALIAS,
    idForLabel: idForLabel,
    badgeForLabel: badgeForLabel,
    depthForLabel: depthForLabel
  };
})(window);
