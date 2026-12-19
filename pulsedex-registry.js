/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   PulseDex · METRIC REGISTRY DATA  (pulsedex-registry.js)
   ────────────────────────────────────────────────────────────────────────
   Per-node DATA map for the System-Cohesion layer (COHESION-ROLLOUT-BRIEF).
   LOCAL to PulseDex — the exact clone of oxydex-registry.js; SHARED logic
   (badge/legend/tier/persistence) lives in metric-registry.js.

   PulseDex ingests RAW RR-intervals → full HRV suite, so time/frequency/
   Poincaré metrics are genuine RR-based HRV → 'validated' here (unlike the
   1 Hz pulse-rate proxies in OxyDex). Labels/units mirror pulsedex-cross.js
   METRICS[] + the dashboard/table render so registry & envelope never diverge.

   Evidence (brief §3):
     measured     : raw RR statistics + coverage/quality — Pulse HR, Mean/Median/Min/Max RR,
                    Q1/Q3, NN50, Mode, AMo50, MxDMn, CV, N, coverage, artifacts
     validated    : established HRV — SDNN, rMSSD, pNN50, pNN20, SDSD, SDANN, SDNN index, ln rMSSD,
                    Tri Index, all spectral power + LF/HF + nu, SD1/SD2/area, Baevsky SI
     emerging     : nonlinear / fragmentation / surrogates — DFA α1, SampEn, decel/accel cap,
                    PIP/IALS/PSS/PAS, RSA proxy, resp rate, vagal eff, SDNN-Z
     experimental : Welltory-style composites — HRV/Stress/Energy/Focus/Coherence scores,
                    ANS SNS/PSNS, balances, EFC, CRS, ABS, OTR, recovery, HTN, health
     heuristic    : population projections — VO₂ estimates (ANS age + BP proxies
                    REMOVED 2026-06-21, external-review WP-A)
   Load AFTER metric-registry.js, BEFORE pulsedex-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var PULSE_REGISTRY = {
    /* ── MEASURED — raw RR statistics / direct quality ─────────────────────── */
    hr: { label: 'Pulse HR', unit: 'bpm', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'Mean heart rate — direct from RR intervals' },
    meanRR: { label: 'Mean RR', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Average RR interval — direct' },
    medianRR: { label: 'Median RR', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: '50th-percentile RR — direct' },
    minRR: { label: 'Min RR', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Shortest interval (post-clean) — direct' },
    maxRR: { label: 'Max RR', unit: 'ms', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Longest interval (post-clean) — direct' },
    q25: { label: 'Q1 (25th)', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: '25th-percentile RR — direct' },
    q75: { label: 'Q3 (75th)', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: '75th-percentile RR — direct' },
    nn50: { label: 'NN50', unit: 'count', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Pairs with |ΔRR|>50 ms — direct count' },
    modeRR: { label: 'Mode', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Most common RR bin — direct' },
    amo50: { label: 'AMo50', unit: '%', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: '% beats within Mode±25 ms — direct' },
    mxdmn: { label: 'MxDMn', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'measured', cite: 'Max−Min RR range — direct' },
    cv: { label: 'CV', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'SDNN/MeanRR×100 — direct ratio' },
    nBeats: { label: 'N (beats)', unit: 'beats', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Sample size after cleaning — direct' },
    coverage: { label: 'Coverage', unit: '%', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'RR-sum vs wall-clock capture — direct' },
    artifacts: { label: 'Artifacts', unit: '%', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: '% beats corrected — direct quality stat' },
    beatsExcluded: {
      label: 'Beats left out',
      unit: '%',
      goodDirection: 'down',
      depth: 'basic',
      evidence: 'measured',
      cite: 'Beats of flagged runs that the cleaner could not correct, as a share of the record. At or below 3 % the HRV publishes without them, and above 3 % it refuses. The limit comes from 18 records of one data set (nsrdb), and no other data tested it. Below it the rMSSD error was −21 % to +28 %, near the −29 % to +0.4 % of the records with no such run'
    },

    /* ── VALIDATED — established RR-based HRV (Task Force 1996 & co.) ───────── */
    sdnn: { label: 'SDNN', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'SDNN — overall HRV (Task Force 1996)' },
    rmssd: { label: 'rMSSD', unit: 'ms', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'RMSSD — short-term parasympathetic HRV (Task Force 1996)' },
    lnRMSSD: { label: 'ln rMSSD', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'Log-RMSSD — readiness HRV scale' },
    pnn50: { label: 'pNN50', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'pNN50 — % successive RR > 50 ms (Task Force 1996)' },
    pnn20: { label: 'pNN20', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'pNN20 — % successive RR > 20 ms (Mietus 2002, Heart, doi:10.1136/heart.88.4.378)' },
    sdsd: { label: 'SDSD', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'SDSD — SD of successive RR differences, the spread SD1 is built from (Task Force 1996)' },
    guzikIndex: {
      label: 'Guzik index',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Heart-rate asymmetry — share of the RR Poincaré spread above the line of identity (Guzik 2006, Biomed Tech, doi:10.1515/BMT.2006.054)'
    },
    portaIndex: {
      label: 'Porta index',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Heart-rate asymmetry — share of the off-line RR Poincaré points below the line of identity (Porta 2008, Am J Physiol Regul Integr Comp Physiol, doi:10.1152/ajpregu.00129.2008)'
    },
    symDyn0V: {
      label: 'SymDyn 0V',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Symbolic dynamics — share of 3-beat RR words with no change, 6-level quantisation (Porta 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324)'
    },
    symDyn1V: {
      label: 'SymDyn 1V',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Symbolic dynamics — share of 3-beat RR words with one change, 6-level quantisation (Porta 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324)'
    },
    symDyn2LV: {
      label: 'SymDyn 2LV',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Symbolic dynamics — share of 3-beat RR words with two changes in the same direction, 6-level quantisation (Porta 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324)'
    },
    symDyn2UV: {
      label: 'SymDyn 2UV',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Symbolic dynamics — share of 3-beat RR words with two changes in opposite directions, 6-level quantisation (Porta 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324)'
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
      cite: 'Multiscale entropy complexity index — sum of the RR sample entropy over scales 1 to 5 (Costa 2002, Phys Rev Lett, doi:10.1103/PhysRevLett.89.068102; Costa 2005, Phys Rev E, doi:10.1103/PhysRevE.71.021906)'
    },
    sdann: { label: 'SDANN', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'SDANN — SD of 5-min mean RR (Task Force 1996)' },
    sdnnIdx: { label: 'SDNN index', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'SDNN index — mean of 5-min SDNNs (Task Force 1996)' },
    triIdx: { label: 'Tri Index', unit: '', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'HRV triangular index — geometric measure (Task Force 1996)' },
    tinn: {
      label: 'TINN',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'TINN — base width of the triangle fitted to the RR histogram, 1/128 s bins (Task Force 1996)'
    },
    tp: { label: 'Total Power', unit: 'ms²', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Lomb–Scargle total spectral power (∫PSD = variance)' },
    hf: {
      label: 'HF Power',
      unit: 'ms²',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'HF power — parasympathetic (Task Force 1996) · calibration corrected 2026-07-19 (§3.1)'
    },
    lf: { label: 'LF Power', unit: 'ms²', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'LF power (Task Force 1996) · calibration corrected 2026-07-19 (§3.1)' },
    vlf: { label: 'VLF Power', unit: 'ms²', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'VLF power (Task Force 1996) · calibration corrected 2026-07-19 (§3.1)' },
    lfhf: { label: 'LF/HF', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'LF:HF — sympatho-vagal balance (Task Force 1996)' },
    hfnu: { label: 'HF n.u.', unit: '%', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Normalised HF power — parasympathetic (Task Force 1996)' },
    lfnu: { label: 'LF nu', unit: 'nu', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Normalised LF power (Task Force 1996)' },
    sd1: { label: 'SD1', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Poincaré SD1 — short-axis (≈ RMSSD/√2)' },
    sd2: {
      label: 'SD2',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'Poincaré SD2 = √(2·SDNN² − SD1²) — long-axis dispersion; base: the whole cleaned record, artifact beats replaced in place (export field sd2Base)'
    },
    sd1sd2: { label: 'SD1/SD2', unit: '', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Poincaré SD1/SD2 ratio — short/long balance' },
    ellArea: { label: 'Ellipse Area', unit: 'ms²', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'π·SD1·SD2 — Poincaré complexity proxy' },
    si: { label: 'Baevsky SI', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Baevsky stress index — established autonomic-load index' },

    /* ── EMERGING — nonlinear / fragmentation / surrogates ─────────────────── */
    dfaAlpha1: { label: 'DFA α1', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'DFA short-term scaling exponent — device/length-dependent' },
    dfaAlpha2: {
      label: 'DFA α2',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'DFA long-term scaling exponent over box sizes 16–64 beats (Peng 1995, Chaos, doi:10.1063/1.166141) — device/length-dependent'
    },
    sampen: { label: 'SampEn', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Sample entropy — nonlinear complexity' },
    decelCap: { label: 'Decel Cap', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'PRSA deceleration capacity (Bauer 2006) — vagal/mortality marker' },
    accelCap: { label: 'Accel Cap', unit: 'ms', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'PRSA acceleration capacity — sympathetic' },
    rsaProxy: { label: 'RSA Proxy', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'HF/MeanRR² respiratory-sinus-arrhythmia proxy' },
    respRate: { label: 'Resp Rate', unit: 'br/min', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Respiration from HF spectral peak (RSA frequency) — surrogate' },
    vagalEff: { label: 'Vagal Eff', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'emerging', cite: 'Vagal efficiency (rMSSD/HR) — coupling proxy' },
    sdnnZ: { label: 'SDNN Z', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'emerging', cite: 'SDNN z-score vs personal baseline' },
    pip: { label: 'PIP', unit: '%', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'Fragmentation — % inflection points (>69% AF risk, 2025)' },
    ials: { label: 'IALS', unit: '', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'Fragmentation — inverse average segment length' },
    pss: { label: 'PSS', unit: '%', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'Fragmentation — % NN in short segments' },
    pas: { label: 'PAS', unit: '%', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'Fragmentation — % NN in alternation segments' },

    /* ── EXPERIMENTAL — Welltory-style / PulseDex composites ───────────────── */
    hrvScore: { label: 'HRV Score', unit: '', goodDirection: 'up', depth: 'basic', evidence: 'experimental', cite: 'PulseDex HRV composite score — Welltory-style, internal' },
    stress: { label: 'Stress', unit: '', goodDirection: 'down', depth: 'basic', evidence: 'experimental', cite: 'HRV-derived stress score — composite' },
    energy: { label: 'Energy', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'HRV-derived energy score — composite' },
    focus: { label: 'Focus est', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'HRV-derived focus score — composite' },
    coherence: { label: 'Coherence', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'PulseDex-native coherence — internal composite' },
    recovery: { label: 'Recovery', unit: '', goodDirection: 'up', depth: 'basic', evidence: 'experimental', cite: 'Recovery sub-score — composite' },
    recovIndex: { label: 'Recov Index', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'Autonomic recovery index — composite' },
    ansSns: { label: 'ANS SNS', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Sympathetic-activation score — composite' },
    ansPsns: { label: 'ANS PSNS', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Parasympathetic-activation score — composite' },
    snsBal: { label: 'SNS bal', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'LF/HF-based sympathetic ratio — composite' },
    psnsBal: { label: 'PSNS bal', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'HF/LF-based parasympathetic ratio — composite' },
    abs: { label: 'ABS', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Autonomic Balance Score — composite' },
    efc: { label: 'EFC Ready', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Energy×0.4 + Focus×0.3 + Coherence×0.3 — composite readiness' },
    crs: { label: 'Cardiac CRS', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: '(Coh·rMSSD·pNN50)/Stress×1000 — internal composite' },
    sfg: { label: 'Stress-Focus', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Stress−Focus gap — composite' },
    fe: { label: 'Focus Effic', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Focus/(SNS+1) — composite' },
    pnse: { label: 'PNS Effic', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'rMSSD/(SDNN·pNN50) — composite' },
    otr: { label: 'OTR', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Overtraining-risk proxy — composite' },
    htn: { label: 'HTN Pattern', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Hypertensive-like ANS score — composite' },
    health: { label: 'Health', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'Data-integrity health score (100 − 2×artifact%) — internal' },

    /* ── PRV↔HRV comparison card (pulsedex-app.js _cmpTile) — tiers added 2026-12-01, decision #10743 ──
       These eight labels used to resolve to nothing, so badgeForLabel's fallback drew a hollow
       `experimental` disc with no cite over values the node computes directly (a fabricated tier).
       Each inherits its sibling's tier verbatim; the derived delta/ratio are arithmetic over two measured series. */
    cmpBias: {
      label: 'Bias',
      unit: 'ms',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Bland–Altman mean difference over matched beats — direct (sibling: cpapdex-registry cmpBias)'
    },
    cmpLoA: {
      label: 'Limits of agreement',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Bland–Altman bias ±1.96·SD — direct (sibling: cpapdex-registry cmpLoA)'
    },
    cmpMad: {
      label: 'Mean abs diff',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mean absolute beat-to-beat difference — direct (sibling: ppgdex-registry meanAbsDev)'
    },
    cmpWithin25: {
      label: 'Within 25 ms',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Share of matched beats within 25 ms — same Bland–Altman comparator as cmpBias'
    },
    cmpCorr: { label: 'Correlation', unit: 'r', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Pearson r over paired intervals — same comparator as cmpBias' },
    cmpDRmssd: {
      label: 'Δ rMSSD',
      unit: 'ms',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'PRV rMSSD − HRV rMSSD — arithmetic over two measured series (sibling: rmssd)'
    },
    cmpRmssdRatio: {
      label: 'rMSSD ratio',
      unit: '×',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'ref rMSSD ÷ primary rMSSD — arithmetic over two measured series (sibling: rmssd)'
    },
    /* No sibling. A surrogate for vascular tone (no BP or arterial channel), so `heuristic` like the other proxies. */
    cmpPttv: {
      label: 'Transit-time variability',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: '√(PRV²−HRV²) — pulse-transit-time variability surrogate for vascular tone; no arterial channel'
    },

    /* ── HEURISTIC — population projections / proxies ──────────────────────── */
    /* ANS Age + BP proxies (SBP/DBP Est) REMOVED 2026-06-21 (external-review WP-A).
     PulseDex computes true RR-interval HRV — the validated rMSSD/SDNN bench is
     the honest hero. VO₂ retained at research depth. */
    vo2: { label: 'VO₂max Est', unit: 'ml/kg/min', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'HRV→VO₂max estimate — population proxy, not CPET' },
    vo2base: { label: 'VO₂ base', unit: 'ml/kg/min', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Uth–Sørensen HR-ratio VO₂ estimate — proxy' },
    /* OCR-1 (Tern 287 F4). The recording-mode confidence is a fixed score the mode rule attaches to
       the branch it took, so `heuristic`. The render read its grade from a literal; it reads it here now. */
    modeConfidence: {
      label: 'Mode confidence',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'A fixed score the mode rule attaches to whichever branch it took over duration, hour of day, mean heart rate and heart-rate drift (pulsedex-dsp.js classifyRecording). It is not a probability and it measures nothing in this recording.'
    },
    /* Reclassified 2026-08-04 (owner decision, AUDIT-FOLLOWUPS §5.3). This was a `_META_DENY` key —
       grouped with `date`/`source`/`duration` as recording context because the user types it in. But
       entered-ness is not a tier; PROVENANCE is. It is a real laboratory VO₂max, and the only directly
       measured value in this table: the two estimates beside it (`vo2`, `vo2base`) are `heuristic`
       population proxies, and this is the CPET number they are proxies FOR. `measured` is the honest
       tier precisely because PulseDex does not compute it. */
    vo2gt: {
      label: 'VO₂ GT',
      unit: 'ml/kg/min',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Laboratory ground-truth VO₂max (CPET or equivalent), entered by the user — a direct measurement, not derived by PulseDex'
    }
  };

  /* ── Alias map: UI label (as rendered) → registry id ───────────────────── */
  var PULSE_LABEL_ALIAS = {
    'pulse hr': 'hr',
    'mean hr': 'hr',
    'mean hr (med)': 'hr',
    hr: 'hr',
    /* The comparison card renders these two columns as 'Mean interval' and 'Rate'
       (`pulsedex-app.js:496-497`). Both metrics were in the registry all along, under
       `meanRR` and `hr`, so the rendered labels fell through `badgeForLabel` and were
       about to take a FABRICATED `experimental` disc over two `measured` values — the
       same mechanism `:249` and `:119` already describe. An alias adds no tier: it points
       a rendered label at the entry that owns it. Added 2026-12-01. */
    'mean interval': 'meanRR',
    rate: 'hr',
    /* THE WELLTORY CANONICAL HEADER, which `pulsedex-render.js:549` badges column by column with
       `evBadge(h, false)`. Six of its 23 headers resolved to nothing and drew no disc (row
       `2026-12-01-six-welltory-columns-have-no-pulsedex-registry-row`). The row reads the cause as six
       missing registry entries; that is wrong for all six. Every one of these metrics was already in
       the registry — `stress`, `energy`, `coherence`, `ansSns`, `ansPsns` and `hr` — under the fleet's
       own shorter labels ('Stress', 'ANS SNS', …), and Welltory writes its own longer header for the
       same quantity. So the gap is the header-to-id mapping, exactly as `'mean interval'` above, and
       an alias adds no tier: it points a rendered label at the entry that already owns it. The other
       two unbadged headers are 'Date' and 'Time', which `_META_DENY` denies on purpose.
       `fallback` is false at that call site, so an unmapped header drew NOTHING rather than a
       fabricated `experimental` disc — the gap was visible and never a lie. Added 2026-12-01. */
    'stress(hrv)': 'stress',
    'energy(hrv)': 'energy',
    'ans balance(sns)': 'ansSns',
    'ans balance(psns)': 'ansPsns',
    'coherence index': 'coherence',
    /* Welltory's per-measurement mean HR, which is the quantity `hr` owns (the 'mean hr' alias three
       keys up points at the same entry). The tier grades the METRIC, and the table's PulseDex row and
       Welltory reference row hold the same quantity from two producers. */
    'measurement hr': 'hr',
    'mean rr': 'meanRR',
    'median rr': 'medianRR',
    'min rr': 'minRR',
    'max rr': 'maxRR',
    'q1 (25th)': 'q25',
    'q3 (75th)': 'q75',
    nn50: 'nn50',
    mode: 'modeRR',
    amo50: 'amo50',
    mxdmn: 'mxdmn',
    cv: 'cv',
    'n (beats)': 'nBeats',
    coverage: 'coverage',
    artifacts: 'artifacts',
    'beats left out': 'beatsExcluded',
    sdnn: 'sdnn',
    'sdnn (med)': 'sdnn',
    rmssd: 'rmssd',
    'rmssd (med)': 'rmssd',
    'ln rmssd': 'lnRMSSD',
    'ln(rmssd)': 'lnRMSSD',
    lnrmssd: 'lnRMSSD',
    pnn50: 'pnn50',
    'pnn50 (med)': 'pnn50',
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
    sdann: 'sdann',
    'sdnn index': 'sdnnIdx',
    'tri index': 'triIdx',
    tinn: 'tinn',
    'total power': 'tp',
    'total pwr': 'tp',
    'hf power': 'hf',
    hf: 'hf',
    'lf power': 'lf',
    lf: 'lf',
    'vlf power': 'vlf',
    'lf/hf': 'lfhf',
    /* ANS-activation bar labels — composite scores, not the spectral powers (HF/LF resolve above) */
    sns: 'ansSns',
    psns: 'ansPsns',
    'hf n.u.': 'hfnu',
    'hf nu': 'hfnu',
    'lf nu': 'lfnu',
    sd1: 'sd1',
    sd2: 'sd2',
    'sd1/sd2': 'sd1sd2',
    'ellipse area': 'ellArea',
    'baevsky si': 'si',
    'dfa α1': 'dfaAlpha1',
    'dfa a1': 'dfaAlpha1',
    'dfa α2': 'dfaAlpha2',
    'dfa a2': 'dfaAlpha2',
    sampen: 'sampen',
    'decel cap': 'decelCap',
    'accel cap': 'accelCap',
    'rsa proxy': 'rsaProxy',
    'resp rate': 'respRate',
    'vagal eff': 'vagalEff',
    'sdnn z': 'sdnnZ',
    pip: 'pip',
    ials: 'ials',
    pss: 'pss',
    pas: 'pas',
    'hrv score': 'hrvScore',
    bias: 'cmpBias',
    'limits of agreement': 'cmpLoA',
    'mean abs diff': 'cmpMad',
    'within 25 ms': 'cmpWithin25',
    correlation: 'cmpCorr',
    'δ rmssd': 'cmpDRmssd',
    'rmssd ratio': 'cmpRmssdRatio',
    'transit-time variability': 'cmpPttv',
    stress: 'stress',
    'stress est': 'stress',
    energy: 'energy',
    'energy est': 'energy',
    'focus est': 'focus',
    coherence: 'coherence',
    recovery: 'recovery',
    'recov index': 'recovIndex',
    'ans sns': 'ansSns',
    'ans psns': 'ansPsns',
    'sns bal': 'snsBal',
    'psns bal': 'psnsBal',
    abs: 'abs',
    'efc ready': 'efc',
    'efc readiness': 'efc',
    'cardiac crs': 'crs',
    'stress-focus': 'sfg',
    'focus effic': 'fe',
    'pns effic': 'pnse',
    otr: 'otr',
    'htn pattern': 'htn',
    health: 'health',
    'vo₂max est': 'vo2',
    'vo2max est': 'vo2',
    'vo₂ adj': 'vo2',
    'vo2 adj': 'vo2',
    'vo₂ base': 'vo2base',
    'vo2 base': 'vo2base',
    'vo₂ gt': 'vo2gt',
    'vo2 gt': 'vo2gt'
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
    if (label != null && PULSE_REGISTRY[label]) return String(label);
    var k = _norm(label);
    if (PULSE_REGISTRY[k]) return k;
    if (PULSE_LABEL_ALIAS[k]) return PULSE_LABEL_ALIAS[k];
    /* A REGISTRY ENTRY'S OWN `label` IS AN AUTHORITY (DEEP-AUDIT-V §2.8). Resolution checked the
       key and the alias map but never the entries' declared labels — so OXY_REGISTRY.meanPi,
       whose label is literally 'Perfusion Idx' and whose grade is `measured`, did not resolve
       from that exact string and rendered a fabricated `experimental` disc. Matching an entry
       to its own label invents nothing; it uses the grade the registry already declared. Built
       lazily and cached, and it runs LAST so an explicit alias always wins. */
    if (!_labelIdx) {
      _labelIdx = {};
      for (var _lk in PULSE_REGISTRY) {
        var _le = PULSE_REGISTRY[_lk];
        if (_le && _le.label) {
          var _ln = _norm(_le.label);
          if (_ln && !(_ln in _labelIdx)) _labelIdx[_ln] = _lk;
        }
      }
    }
    return _labelIdx[k] || null;
  }

  /* Pure metadata / non-metric rows — never badge even with fallback. */
  var _META_DENY = {
    date: 1,
    datetime: 1,
    start: 1,
    end: 1,
    source: 1,
    'sample rate': 1,
    recording: 1,
    duration: 1,
    mode: 0,
    'active flags': 1,
    /* 'vo₂ gt' / 'vo2 gt' were REMOVED here 2026-08-04 — they are now a real PULSE_REGISTRY entry
       (`vo2gt`, evidence `measured`). Do not re-add: a laboratory VO₂max is a measurement the user
       supplies, not recording context, and denying it left the one directly-measured number in the
       table as the only unbadged one. See the note on `vo2gt` above. */
    '— advanced / research —': 1
  };
  /* note: 'mode' is a real metric (modeRR) so it is NOT denied (set 0 above is ignored). */

  /* badgeForLabel(label, fallback) → '<span class="ev …">' | '' — resolves a label
   to its registry id → evidence → MetricRegistry.badge, to place an evidence dot
   IMMEDIATELY BEFORE the label (CLAUDE.md coverage mandate: inline .ev sits before
   the label in dense/crowded text). fallback gives an unknown non-meta label a
   hollow experimental disc so nothing is silently unbadged. */
  function badgeForLabel(label, fallback) {
    if (!global.MetricRegistry) return '';
    var id = idForLabel(label);
    if (!id) {
      if (fallback && !_META_DENY[_norm(label)]) return global.MetricRegistry.badge('experimental', '');
      return '';
    }
    var d = global.MetricRegistry.entry(PULSE_REGISTRY, id);
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  function depthForLabel(label) {
    var id = idForLabel(label);
    if (!id) return null;
    return global.MetricRegistry ? global.MetricRegistry.entry(PULSE_REGISTRY, id).depth : null;
  }

  global.PULSE_REGISTRY = PULSE_REGISTRY;
  global.PulseRegistry = {
    REGISTRY: PULSE_REGISTRY,
    ALIAS: PULSE_LABEL_ALIAS,
    idForLabel: idForLabel,
    badgeForLabel: badgeForLabel,
    depthForLabel: depthForLabel
  };
})(window);
