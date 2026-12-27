/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   HRVDex · METRIC REGISTRY DATA  (hrvdex-registry.js)
   ────────────────────────────────────────────────────────────────────────
   Per-node DATA map for the System-Cohesion layer (COHESION-ROLLOUT-BRIEF).
   LOCAL to HRVDex — clone of oxydex-registry.js; SHARED logic lives in
   metric-registry.js. hrvdex-cross.js projects its trend rows; labels mirror the
   hrvdex-render.js KPI strip + readiness hero subscores.

   HRVDex ingests pre-computed daily HRV summaries (Welltory-style). The core
   HRV measures remain validated; the app layers many composites + projections.

   Evidence (brief §3):
     validated    : established HRV — rMSSD, SDNN, LF/HF, HF n.u., SD1, SD2, Baevsky SI,
                    Toichi CVI/CSI
     emerging     : nonlinear / surrogate — SD1/SD2, spectral entropy, SDNN z,
                    HRV momentum, vagal efficiency, CAI
     experimental : composite scores — HRV/Stress/Energy/Coherence, ANS load, recovery
                    index/debt, EFC, ABS, restoration index, PTI, SNS/PSNS over pNN50
     heuristic    : DFA α1 proxy (1 − 0.5 × SD1/SD2, no published formula);
                    population projections — VO₂ estimates (ANS age + BP proxies
                    REMOVED 2026-06-21, external-review WP-A)
   Load AFTER metric-registry.js, BEFORE hrvdex-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var HRV_REGISTRY = {
    /* ── MEASURED — direct reading ──────────────────────────────────────────── */
    hrRest: { label: 'Resting HR', unit: 'bpm', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'Resting heart rate — direct reading from the daily HRV summary' },

    /* ── VALIDATED — established HRV ────────────────────────────────────────── */
    rmssd: { label: 'rMSSD', unit: 'ms', goodDirection: 'up', depth: 'basic', evidence: 'validated', cite: 'RMSSD — short-term parasympathetic HRV (Task Force 1996)' },
    sdnn: { label: 'SDNN', unit: 'ms', goodDirection: 'up', depth: 'basic', evidence: 'validated', cite: 'SDNN — overall HRV (Task Force 1996)' },
    /* pNN50 REACHED THE REVIEW CARD WITH NO ENTRY, so `badgeForLabel`'s fallback drew a FABRICATED
       `experimental` disc over a number three sibling nodes grade `validated` (Shrike A3, escalated
       on 2026-12-01 as board #10741). The grade is not mine to invent: `pulsedex-registry.js:53`,
       `ppgdex-registry.js:198` and `ecgdex-registry.js:306` each carry pNN50 at `validated` /
       `advanced` under Task Force 1996, and HRVDex reads the same quantity from the daily RR
       summary. This is the `vlfPct` precedent below — a sibling-cited grade, never a new claim. */
    pnn50: { label: 'pNN50', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'pNN50 — % successive RR > 50 ms (Task Force 1996)' },
    /* One ratio, and no better direction (Tern #20323, board #22724). LF/HF has a target in the middle, 0.4 to
       2.5. LFnu, HF n.u., SVI and Spec.Asym follow the same ratio, so the five read `neutral`, as in ECGDex,
       PulseDex and PpgDex. */
    lfhf: { label: 'LF/HF', unit: '', goodDirection: 'neutral', depth: 'advanced', evidence: 'validated', cite: 'LF:HF — sympatho-vagal balance (Task Force 1996)' },
    hfnu: { label: 'HF n.u.', unit: '%', goodDirection: 'neutral', depth: 'research', evidence: 'validated', cite: 'Normalised HF power — parasympathetic (Task Force 1996)' },
    /* THE BAND WAS GRADED EVERYWHERE BUT HERE. `d_vlf_pct` reaches the reader in the metrics table
       (`hrvdex-render.js:1572`) and now in an alert row, and no entry held it, so `badgeForLabel`'s
       fallback drew a FABRICATED experimental disc — the under-grade the registry's own note at §2.8
       warns about. The grade is not mine to invent: the same band is `validated` under Task Force
       1996 in both sibling nodes that measure it (`ecgdex-registry.js:324`, `pulsedex-registry.js:67`),
       and a normalised share of total power takes the same grade as the normalised units beside it
       (`hfnu` above). `research` depth matches the siblings' VLF rows. */
    vlfPct: {
      label: 'VLF%',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'validated',
      cite: 'VLF share of total power (Task Force 1996) — graded as ECGDex vlf and PulseDex vlf grade the same band'
    },
    lnRMSSD: {
      rendersAs: 'd_lnrmssd',
      label: 'ln rMSSD',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'Natural log of rMSSD (Task Force 1996) — a monotone transform, graded as rMSSD'
    },
    /* Brennan 2001, 10.1109/10.959330: SD1² = ½·SDSD² and SD2² = 2·SDNN² − ½·SDSD². This node reads
       rMSSD for SDSD, which is the same number when the mean successive difference is 0. The identity
       is exact, so both axes are validated. The ratio below has a lower grade, because its reading
       as a balance has no established norm (Tern #23118: one grade in all four nodes). */
    sd1: {
      rendersAs: 'd_sd1',
      label: 'SD1',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'Poincaré SD1 = rMSSD/√2 (Brennan 2001) — short-axis width'
    },
    sd2: {
      rendersAs: 'd_sd2',
      label: 'SD2',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'Poincaré SD2 = √(2·SDNN² − SD1²) (Brennan 2001) — long-axis width, derived from SDNN and rMSSD'
    },
    sd1sd2: {
      /* RENDERED AS `d_sd1_sd2` — the `d_` convention does not derive this key from the id.
         Confirmed by LABEL, not by name: registry 'SD1/SD2' ≡ render 'SD1/SD2'. */
      rendersAs: 'd_sd1_sd2',
      label: 'SD1/SD2',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Poincaré SD1/SD2 ratio — short/long balance'
    },
    si: { label: 'Baevsky SI', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Baevsky stress index — established autonomic-load index' },
    /* A tier belongs to the named index and its published norm. CVI and CSI use the same two axes as the
       ratio above, and they keep `validated` because Toichi 1997 defines and tests them by name. */
    cvi: { label: 'Toichi CVI', unit: '', goodDirection: 'up', depth: 'research', evidence: 'validated', cite: 'Cardiac vagal index (Toichi 1997)' },
    csi: { label: 'Toichi CSI', unit: '', goodDirection: 'down', depth: 'research', evidence: 'validated', cite: 'Cardiac sympathetic index (Toichi 1997)' },

    /* ── EMERGING — nonlinear / surrogate ──────────────────────────────────── */
    dfaAlpha1: {
      /* RENDERED AS `d_dfa_proxy` — the `d_` convention does not derive this key from the id.
         Confirmed by LABEL, not by name: registry 'DFA α1' ≡ render 'DFA α1~' (the `~` marks the approximation). */
      rendersAs: 'd_dfa_proxy',
      /* The number is 1 − 0.5 × SD1/SD2, so it falls when the ratio rises, and the ratio reads `up`. */
      label: 'DFA α1',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: '1 − 0.5 × SD1/SD2 — no published formula, not a DFA exponent'
    },
    spectralEnt: { label: 'Spectral Ent', unit: '', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Spectral entropy — regulatory complexity' },
    sdnnZ: { label: 'SDNN Z-score', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'emerging', cite: 'SDNN z-score vs the 7 days before the reading' },
    momentum: {
      /* RENDERED AS `d_hrv_momentum` — the `d_` convention does not derive this key from the id.
         Confirmed by LABEL, not by name: registry 'HRV Momentum' ≡ render 'HRV Momentum'. */
      rendersAs: 'd_hrv_momentum',
      label: 'HRV Momentum',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'emerging',
      cite: '14-day ln(rMSSD) slope — trend signal'
    },
    /* THE COUNT BEHIND THE MOMENTUM SLOPE (Shrike 931): the days with an ln(rMSSD) inside the
       14-day window. A count of the input rows, so `measured`; the slope keeps its own grade. Its
       label missed the alias map and took the fabricated `experimental` fallback. */
    momentumN: {
      rendersAs: 'd_hrv_momentum_n',
      label: 'HRV Momentum n',
      unit: 'days',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Days with an ln(rMSSD) value inside the 14-day momentum window — a count of the input rows'
    },
    vei: { label: 'VEI (rMSSD/HR)', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'emerging', cite: 'Vagal efficiency (rMSSD/HR) — coupling proxy' },
    cai: { label: 'CAI', unit: 'ms', goodDirection: 'up', depth: 'research', evidence: 'emerging', cite: 'Cardiac autonomic index √(SD1×SD2)' },

    /* ── EXPERIMENTAL — composite scores ───────────────────────────────────── */
    /* NOTE (SIGNAL-ADAPTER-AND-FRONTIER §8 #5 / -III §1, 2026-06-25): the five composites that
     CANNOT be computed without Welltory's BLACK-BOX subjective scores (Stress/Energy/Coherence/
     Focus/SNS/PSNS) — ansLoad, efc, welfare, otr, crs — are demoted experimental→heuristic so they
     are visibly second-class on the NATIVE path, matching the welltory-summary adapter's
     provenance.derived:true quarantine + the 'heuristic'-tier stress_high event. The brief's
     explicit five-item set only; do NOT mass-re-tier other partly-subjective composites.

     TIER-SPLIT RATIONALE (SIGNAL-ADAPTER-FOLLOWUPS-V §2 — decision recorded, option b): siblings
     that ALSO read a black-box subjective input — pti (PSNS×rMSSD), abs (PSNS/SNS balance),
     coherence, focusEff (focus/(SNS+1)), and the stress/energy scores themselves — DELIBERATELY
     stay 'experimental'. The demoted five are the high-visibility KPI-grid / headline-readiness
     composites where a heuristic-dressed-as-measured read does the most harm; the rest are
     research-depth table cells. This is an intentional visibility-weighted split, NOT an oversight —
     it leaves two same-input-class composites at different tiers ON PURPOSE. Option (a) (re-tier
     every black-box-fed composite to heuristic) was considered and declined to avoid re-tiering ~6
     more cards + their guide entries + a cohesion re-sync for low marginal honesty gain. Revisit
     only if a future reader's confusion outweighs that cost. */
    hrvScore: {
      label: 'HRV Score',
      unit: '',
      goodDirection: 'up',
      depth: 'basic',
      evidence: 'experimental',
      cite: 'Vendor score, read from the Welltory file — HRVDex does not compute it'
    },
    stress: { label: 'Stress', unit: '', goodDirection: 'down', depth: 'basic', evidence: 'experimental', cite: 'Vendor score, read from the Welltory file — HRVDex does not compute it' },
    energy: { label: 'Energy (Welltory)', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'Vendor score, read from the Welltory file — HRVDex does not compute it' },
    coherence: { label: 'Coherence', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Vendor score, read from the Welltory file — HRVDex does not compute it' },
    ansLoad: {
      label: 'ANS Load',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'heuristic',
      cite: 'SNS × Stress / (PSNS × Energy + 1) — internal composite of vendor scores, no cited norm'
    },
    /* ⚠️ NOT DORMANT — I MARKED IT DORMANT AND THE HONESTY GATE REFUTED ME (2026-10-10).
       `hrvdex-render.js:1382` renders `{ key: 'd_ari', label: 'rMSSD vs baseline', … }`, so the quantity is
       computed and SURFACED — bound to `d_ari`. My grep for `recovIndex`/`recovDebt` found nothing and
       I read that as absence: #1455's error, mine this time, caught by the DEEP-AUDIT-VI F4 gate that
       checks a dormant flag instead of trusting it.
       ⚠️ AND IT EXPOSED A CONVENTION THIS REGISTRY RELIES ON: hrvdex render keys are `d_<id>`
       (`d_lnrmssd`, `d_lfhf`, `d_si`, `d_cvi`, `d_csi`), so most hrvdex ids are bound by a PREFIX the
       resolvability gate does not know — which is why hrvdex holds the second-largest share of its
       baseline. `recovIndex` ↔ `d_ari` additionally breaks that convention (ari ≠ recovIndex). Both
       are recorded in the brief; the id stays in the baseline with this reason, not a false flag. */
    recovIndex: {
      /* RENDERED AS `d_ari` — the `d_` convention does not derive this key from the id, and this one shares no substring with it at all.
         Confirmed by LABEL, not by name: registry 'rMSSD vs baseline' ≡ render 'rMSSD vs baseline'.
         The label was 'Recov Index'. The number is arithmetic on rMSSD, and nobody measured a recovery
         (Tern #25122, card 16). The id and the export field keep their names. */
      rendersAs: 'd_ari',
      label: 'rMSSD vs baseline',
      unit: '',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'rMSSD today ÷ the mean of the 7 days before — arithmetic, not a measure of recovery'
    },
    recovDebt: {
      /* RENDERED AS `d_recovery_debt` — the `d_` convention does not derive this key from the id.
         Confirmed by LABEL, not by name: registry 'Low rMSSD days' ≡ render 'Low rMSSD days 14d' (the render adds the window).
         The label was 'Recov Debt' (Tern #25122, card 17). */
      rendersAs: 'd_recovery_debt',
      label: 'Low rMSSD days',
      unit: 'd',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'experimental',
      cite: 'Days with an rMSSD under your usual day-to-day spread, over 14 d — composite'
    },
    efc: { label: 'EFC Index', unit: '', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'Energy-fatigue-capacity readiness — composite' },
    abs: { label: 'ABS', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Autonomic Balance Score — composite' },
    welfare: {
      label: 'Restoration Index',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Energy×Coherence/Stress — composite'
    } /* renamed from 'Welfare Idx' 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🟡 — neutral autonomic naming) */,
    pti: { label: 'PTI', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Parasympathetic tone index (PSNS × rMSSD) — composite' },
    otr: {
      /* The label was 'Overtrain Risk'. One reading shows no training load (Tern #25222). The id keeps its name. */
      label: 'SNS/PSNS over pNN50',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: '(SNS ÷ PSNS) × (100 ÷ pNN50) — internal composite of two vendor scores; no published limit'
    },
    crs: {
      label: 'Cardiac Resilience',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Cardiac-resilience composite (Coherence×rMSSD×pNN50 / Stress) — internal, directional only'
    },
    focusEff: {
      label: 'Focus Efficiency',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Focus/sympathetic-efficiency ratio (focus/(SNS+1)) — internal composite'
    },
    pnsEff: {
      label: 'PNS Efficiency',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Parasympathetic-efficiency ratio (rMSSD/(SDNN×pNN50)) — internal composite'
    },
    ortho: {
      label: 'Orthostatic Load',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'HR/SDNN autonomic-load proxy — internal; NOT a true supine→stand orthostatic test'
    },
    camq: { label: 'CAMQ', unit: '', goodDirection: 'up', depth: 'research', evidence: 'experimental', cite: 'Cardiac Autonomic Modulation Quality (0–100) — internal parasympathetic composite' },

    /* ── HEURISTIC — population projections ────────────────────────────────── */
    /* ANS Age + BP proxies (SBP/DBP Est, BP Risk) REMOVED 2026-06-21
     (external-review WP-A) — a population regression dressed as a personal age,
     and cuffless BP from HRV; neither survives its disclaimer. VO₂ retained at
     research depth. See DEX-METRIC-REMOVAL-AUDIT-BRIEF.md. */
    /* ── METRICS-TABLE COLUMNS THAT HELD NO ENTRY ────────────────────────────────
       The table badges every column, and 19 of them took the fallback disc. No grade here is new.
       A quantity that `hrvdex-chartbadges.js` already graded on its chart card takes that tier.
       `lfnu` and `rsaProxy` also match PulseDex. A count of days is `measured`, as `momentumN`. */
    cvCalc: {
      rendersAs: 'd_cv_calc',
      label: 'CV%',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'validated',
      cite: 'SDNN / mean RR × 100 — the tier that the ch_cv card states'
    },
    rmssdSdnn: {
      rendersAs: 'd_rmssd_sdnn',
      label: 'rMSSD/SDNN',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'rMSSD to SDNN ratio — internal, no cited norm'
    },
    lfnu: {
      rendersAs: 'd_lfnu',
      label: 'LFnu',
      unit: '%',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'validated',
      cite: 'Normalised LF power (Task Force 1996) — graded as PulseDex lfnu and ECGDex lfnu'
    },
    svi: {
      rendersAs: 'd_svi',
      label: 'SVI',
      unit: '',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: 'ln(LF) − ln(HF) — internal index, no cited norm'
    },
    stressMean7: {
      rendersAs: 'd_stress_mean7',
      label: 'Stress 7d mean',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Mean of the vendor stress score over the scored days of the last 7 — internal, the vendor method is not published'
    },
    stressMean7N: {
      rendersAs: 'd_stress_mean7_n',
      label: 'Stress 7d n',
      unit: 'days',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Days with a stress score inside the 7-day window — direct count'
    },
    rmssd7N: {
      rendersAs: 'd_rmssd7_n',
      label: 'rMSSD 7d n',
      unit: 'days',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Days with an rMSSD inside the 7-day window — direct count'
    },
    recovIndexN: {
      rendersAs: 'd_ari_n',
      label: 'rMSSD vs baseline n',
      unit: 'days',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Days with an rMSSD in the 7 days before the reading — direct count'
    },
    rmssd7BeatsN: {
      rendersAs: 'd_rmssd7_beats_n',
      label: 'rMSSD 7d beats n',
      unit: 'days',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Days inside the 7-day window whose row states a beat count — direct count'
    },
    stressAcN: {
      rendersAs: 'd_stress_ac_n',
      label: 'Stress AC n',
      unit: 'pairs',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Pairs of adjacent days behind the lag-1 stress autocorrelation — direct count'
    },
    pnn507N: {
      rendersAs: 'd_pnn50_7_n',
      label: 'pNN50 7d n',
      unit: 'days',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Days with a pNN50 inside the 7-day window — direct count'
    },
    rmssdCv7: {
      rendersAs: 'd_rmssd_cv7',
      label: 'rMSSD CV%',
      unit: '%',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: '7-day coefficient of variation of rMSSD — internal window'
    },
    bapFull: {
      rendersAs: 'd_bap',
      label: 'BAP (full)',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Population regression on HR, age, blood pressure, weight and height — not a measurement. Formula and classes as printed in Konstantinova 2019, Yakut Medical Journal (1):24-27, doi:10.25789/YMJ.2019.65.07'
    },
    hiStress: {
      rendersAs: 'd_hile',
      label: '⚑ Hi-Stress',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Flag: stress above 60 with energy below 40 — cutoffs on composite scores'
    },
    stressFocus: {
      rendersAs: 'd_sfd',
      label: 'Stress-Focus Δ',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Stress score minus focus score — difference of two composites'
    },
    rmssdCirc: {
      rendersAs: 'd_rmssd_circ',
      label: 'rMSSD Circ.Adj',
      unit: 'ms',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'rMSSD divided by a time-of-day factor — internal adjustment'
    },
    nn50Est: {
      rendersAs: 'd_nn50',
      label: 'NN50 est.',
      unit: 'count',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'pNN50 × the beats expected in 5 min — an estimate, not a count'
    },
    powerSlope: {
      rendersAs: 'd_plaw',
      label: 'Power Slope',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Log-log slope over the spectral bands — a coarse fit'
    },
    vlfHf: {
      rendersAs: 'd_vlf_hf',
      label: 'VLF/HF',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'emerging',
      cite: 'VLF to HF power ratio — internal, no cited norm'
    },
    specAsym: {
      rendersAs: 'd_sai',
      label: 'Spec.Asym',
      unit: '',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'emerging',
      cite: '(LF − HF) / (LF + HF) — internal index'
    },
    rsaProxy: {
      rendersAs: 'd_rsa',
      label: 'RSA Proxy',
      unit: '',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'HF / mean RR² — graded as PulseDex rsaProxy'
    },
    rmssdDeltaPct: {
      rendersAs: 'd_rmssd_delta_pct',
      label: 'rMSSD Δ% ¹',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'emerging',
      cite: 'Change of rMSSD from the previous day — single-day difference'
    },
    recovDebtN: {
      rendersAs: 'd_recovery_debt_n',
      label: 'Low rMSSD days n',
      unit: 'days',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Days with an rMSSD vs baseline inside the 14-day window — direct count'
    },
    vo2: { label: 'VO2max Est', unit: 'ml/kg/min', goodDirection: 'up', depth: 'research', evidence: 'heuristic', cite: 'HRV-adjusted VO₂max estimate — population proxy, not CPET' },
    vo2roll: {
      /* RENDERED AS `d_vo2_roll7` — the `d_` convention does not derive this key from the id.
         Confirmed by LABEL, not by name: registry 'VO2 7d Avg' ≡ render 'VO2 7d Avg'. */
      rendersAs: 'd_vo2_roll7',
      label: 'VO2 7d Avg',
      unit: 'ml/kg/min',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Rolling 7-day VO₂max baseline — population proxy'
    }
  };

  var HRV_LABEL_ALIAS = {
    'resting hr': 'hrRest',
    'resting hr (bpm)': 'hrRest',
    'rest hr': 'hrRest',
    'resting heart rate': 'hrRest',
    rmssd: 'rmssd',
    sdnn: 'sdnn',
    'lf/hf': 'lfhf',
    'hf n.u.': 'hfnu',
    'hf nu': 'hfnu',
    'sd1/sd2': 'sd1sd2',
    'baevsky si': 'si',
    'toichi cvi': 'cvi',
    'toichi csi': 'csi',
    'dfa α1': 'dfaAlpha1',
    'dfa a1': 'dfaAlpha1',
    'spectral ent': 'spectralEnt',
    'sdnn z-score': 'sdnnZ',
    'sdnn z': 'sdnnZ',
    'hrv momentum': 'momentum',
    'vei (rmssd/hr)': 'vei',
    vei: 'vei',
    cai: 'cai',
    'hrv score': 'hrvScore',
    stress: 'stress',
    energy: 'energy',
    'energy (welltory)': 'energy',
    coherence: 'coherence',
    'ans load': 'ansLoad',
    'rmssd vs baseline': 'recovIndex',
    'low rmssd days': 'recovDebt',
    'sns/psns over pnn50': 'otr',
    'sns/psns over pnn50 (capped 500)': 'otr',
    // The former labels still resolve, so an old label never falls back to a made-up grade.
    'recov index': 'recovIndex',
    recovery: 'recovIndex',
    'recov debt': 'recovDebt',
    'efc index': 'efc',
    'efc readiness': 'efc',
    abs: 'abs',
    'autonomic balance score': 'abs',
    'welfare idx': 'welfare',
    'welfare index': 'welfare',
    'restoration index': 'welfare',
    pti: 'pti',
    'overtrain risk': 'otr',
    'otr index': 'otr',
    'otr index (capped 500)': 'otr',
    'cardiac resilience': 'crs',
    'cardiac resilience score': 'crs',
    resilience: 'crs',
    'focus efficiency': 'focusEff',
    'focus eff': 'focusEff',
    'pns efficiency': 'pnsEff',
    'pns eff': 'pnsEff',
    'orthostatic load': 'ortho',
    'orthostatic load (hr/sdnn)': 'ortho',
    camq: 'camq',
    'vo2max est': 'vo2',
    'vo₂max est': 'vo2',
    'vo2 7d avg': 'vo2roll',
    'vo₂ 7d avg': 'vo2roll',
    // Full-metrics table (hrvdex-render.js TABLE_COLS) label drift — these render REAL registry-graded
    // numbers but their column labels diverged from the canonical registry labels above, so idForLabel
    // returned null and (with the header badge now honoring fallback) they'd float to the EXPERIMENTAL
    // floor — an UNDER-claim for the emerging metrics (CAI/DFA/SpectralEnt/RecovDebt) and an OVER-claim
    // for the heuristic VO₂ family. Aliasing each to its true id restores the correct grade. Enumerated by
    // running idForLabel over every TABLE_COLS label; only labels with a real registry counterpart appear
    // here (columns with no registry metric correctly keep the experimental floor).
    spectralent: 'spectralEnt',
    'dfa α1~': 'dfaAlpha1',
    'dfa a1~': 'dfaAlpha1',
    'cai (ms)': 'cai',
    'low rmssd days 14d': 'recovDebt',
    'recov debt 14d': 'recovDebt',
    'vo2 base': 'vo2',
    'vo₂ base': 'vo2',
    'vo2 hrv-adj': 'vo2',
    'vo₂ hrv-adj': 'vo2',
    'vo2 delta gt': 'vo2',
    'vo₂ delta gt': 'vo2',
    'vo2 category': 'vo2',
    'vo₂ category': 'vo2',
    // Distributions & Patterns tab (hrvdex-render.js PATTERN_METRICS) label drift — that tab names a
    // metric with its unit inside the label, and no such spelling resolved, so the three pattern stat
    // lines took the fabricated-`experimental` floor instead of the grade the registry already
    // declares. Enumerated by running idForLabel over every PATTERN_METRICS label: three validated
    // metrics (rMSSD, SDNN, HFnu) and two emerging ones (VEI, Spectral Ent) read as an UNDER-grade,
    // and the heuristic VO₂ family as an OVER-grade. `ln(rMSSD)`, `SD1 (ms)` and `SD2 (ms)` had no
    // entry of their own and kept the floor; they have one now, with its citation.
    'ln(rmssd)': 'lnRMSSD',
    lnrmssd: 'lnRMSSD',
    /* 🎫 A3 — THE CLINICAL REVIEW CARD GRADED THE SAME METRICS TWO TIERS LOWER. Its labels
       carry a scope suffix (`rMSSD (latest)`, `Mean rMSSD`) or its own spelling (`Mean HR`), so
       `idForLabel` answered null and `badgeForLabel`'s fallback drew a FABRICATED `experimental`
       disc over three numbers the dashboard grades `validated` and one it grades `measured`.
       Measured 2026-12-02 over all 13 review labels: 3 under-graded by two tiers, 1 by one tier.
       `Mean HR` is the export's per-measurement `hr`, which `hrvdex-dsp.js:1595` writes from the
       same `_hr` column the dashboard labels `Resting HR (bpm)`, so the alias states no new claim.
       Shrike ABS-hrvdex-render-app A3. */
    'rmssd (latest)': 'rmssd',
    'sdnn (latest)': 'sdnn',
    'mean rmssd': 'rmssd',
    'mean hr': 'hrRest',
    /* The review table heads that column `HR`, so the head's own text is the label the badge site
       passes. The quantity is the same `hrRest` the two spellings above resolve to. */
    hr: 'hrRest',
    'sd1 (ms)': 'sd1',
    'sd2 (ms)': 'sd2',
    'rmssd (ms)': 'rmssd',
    'sdnn (ms)': 'sdnn',
    'hfnu (%)': 'hfnu',
    'vagal efficiency': 'vei',
    'recovery index': 'recovIndex',
    'spectral entropy': 'spectralEnt',
    'vo₂max (hrv-adj)': 'vo2',
    'vo2max (hrv-adj)': 'vo2'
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
    if (label != null && HRV_REGISTRY[label]) return String(label);
    var k = _norm(label);
    if (HRV_REGISTRY[k]) return k;
    if (HRV_LABEL_ALIAS[k]) return HRV_LABEL_ALIAS[k];
    /* A REGISTRY ENTRY'S OWN `label` IS AN AUTHORITY (DEEP-AUDIT-V §2.8). Resolution checked the
       key and the alias map but never the entries' declared labels — so OXY_REGISTRY.meanPi,
       whose label is literally 'Perfusion Idx' and whose grade is `measured`, did not resolve
       from that exact string and rendered a fabricated `experimental` disc. Matching an entry
       to its own label invents nothing; it uses the grade the registry already declared. Built
       lazily and cached, and it runs LAST so an explicit alias always wins. */
    if (!_labelIdx) {
      _labelIdx = {};
      for (var _lk in HRV_REGISTRY) {
        var _le = HRV_REGISTRY[_lk];
        if (_le && _le.label) {
          var _ln = _norm(_le.label);
          if (_ln && !(_ln in _labelIdx)) _labelIdx[_ln] = _lk;
        }
      }
    }
    return _labelIdx[k] || null;
  }

  /* 🎫 `measurements` IS A COUNT, NOT A METRIC. The review card's KPI grid publishes the number of
   measurements in the export beside seven graded metrics, and the fallback drew an `experimental`
   disc over it — a tier on a row count. It joins the metadata list, which stays bare by design
   (Shrike ABS-hrvdex-render-app A3). */
  var _META_DENY = { date: 1, start: 1, end: 1, source: 1, 'sample rate': 1, recording: 1, 'active flags': 1, tier: 1, today: 1, measurements: 1 };

  /* badgeForLabel(label, fallback) → '<span class="ev …">' | '' — resolves a
   label to its registry id → evidence → MetricRegistry.badge, to place an
   evidence dot IMMEDIATELY BEFORE the label (CLAUDE.md coverage mandate: inline
   .ev sits before the label in dense/crowded text). fallback=true gives an
   unknown (non-meta) label a hollow EXPERIMENTAL badge so nothing is silently
   unbadged; pure metadata (date/start/…) stays bare. */
  function badgeForLabel(label, fallback) {
    if (!global.MetricRegistry) return '';
    var id = idForLabel(label);
    if (!id) {
      if (fallback && !_META_DENY[_norm(label)]) return global.MetricRegistry.badge('experimental', '');
      return '';
    }
    var d = global.MetricRegistry.entry(HRV_REGISTRY, id);
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  function depthForLabel(label) {
    var id = idForLabel(label);
    if (!id) return null;
    return global.MetricRegistry ? global.MetricRegistry.entry(HRV_REGISTRY, id).depth : null;
  }

  global.HRV_REGISTRY = HRV_REGISTRY;
  global.HrvRegistry = {
    REGISTRY: HRV_REGISTRY,
    ALIAS: HRV_LABEL_ALIAS,
    idForLabel: idForLabel,
    badgeForLabel: badgeForLabel,
    depthForLabel: depthForLabel
  };
})(window);
