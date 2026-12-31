/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   GlucoDex · METRIC REGISTRY DATA  (glucodex-registry.js)
   ────────────────────────────────────────────────────────────────────────
   Per-node DATA map for the System-Cohesion layer (COHESION-ROLLOUT-BRIEF).
   LOCAL to GlucoDex — clone of oxydex-registry.js; SHARED logic lives in
   metric-registry.js. The per-node longitudinal engine is glucodex-cross.js
   (ganglior.crossnight v1.0, since 2026-11-11); labels mirror the
   glucodex-app.js KPI grid + full metrics table.

   Evidence (brief §3):
     measured     : the rows of the signal-quality table, raw glucose statistics and counts —
                    Mean glucose, SD, MAG, % sensor active, active duration, compression,
                    nocturnal-hypo & excursion counts, the meal-response figures, the AGP median
                    and spread, whole-record hypo / hyper episode counts, area below 70 /
                    above 180, warm-up, session spread and drift
     validated    : CGM consensus metrics + risk indices — GMI, eA1c, CV, TIR/TITR/TBR/TAR,
                    time below / above, MAGE, MODD, CONGA, GRI, J-index, GRADE, ADRR, LBGI, HBGI
     emerging     : less standardized — GMI of a short wear, GVP, dawn phenomenon
     experimental : fusion values and composites — QTc and the σ(lnRMSSD) slope (each has the
                    grade of ECGDex), stability score, autonomic risk, glycemic variability,
                    hypo⟷QTc risk, GMI vs lab, diet correlation, sensor bias
     heuristic    : data confidence (Metabolic Age REMOVED 2026-06-21, external-review WP-A)
   Load AFTER metric-registry.js, BEFORE glucodex-render.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  var GLU_REGISTRY = {
    /* THE SHARED SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7). The ids are the ones
       `sq-table.js` names in `SQ_ROWS`. A fact this node cannot hold keeps the grade of the
       measurement, with a null value and its named reason beside it (§∅). */
    meanSQI: {
      label: 'Node SQI',
      emittedAt: 'signalQuality.channels.cgm.nodeSqi.value',
      unit: '0–1',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Quality score of the whole stream — absent here, because this node publishes no composite score'
    },
    coverage: {
      label: 'Coverage',
      emittedAt: 'signalQuality.channels.cgm.coverage.value',
      unit: '%',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Stamps with a reading against the readings the recorded envelope holds at its median interval — direct count'
    },
    sqEpochs: {
      label: 'Epoch population',
      emittedAt: 'signalQuality.channels.cgm.epochs.value',
      unit: 'days',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Days that clear the reading floor of the day table — direct count'
    },
    sqTiming: {
      label: 'Axis rate',
      emittedAt: 'signalQuality.channels.cgm.timing.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Device rate against a host stamp — absent here, because a CGM export carries one clock'
    },
    sqDrift: {
      label: 'Night drift',
      emittedAt: 'signalQuality.channels.cgm.drift.value',
      unit: 'ppm',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Rate walk over the night against a named reference — absent here, because one clock reaches this node'
    },
    sqReference: {
      label: 'Reference Δ',
      emittedAt: 'signalQuality.channels.cgm.reference.value',
      unit: 'mg/dL',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Difference against a second instrument — absent here, because no fingerstick and no second sensor reaches this node'
    },
    sqFlatline: {
      label: 'Flatline',
      emittedAt: 'signalQuality.channels.cgm.flatline.value',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Readings inside a run of one unchanged value that lasts two hours or more — direct count'
    },
    sqRail: {
      label: 'Rail',
      emittedAt: 'signalQuality.channels.cgm.rail.value',
      unit: '%',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Readings clipped to the bound of the export, and rows the vendor wrote as Low or High — direct count'
    },
    sqSnr: {
      label: 'In-band SNR',
      emittedAt: 'signalQuality.channels.cgm.snr.value',
      unit: 'ratio',
      goodDirection: 'up',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'In-band against out-of-band power — absent here, because glucose carries no signal band'
    },
    sqMains: {
      label: 'Mains ratio',
      emittedAt: 'signalQuality.channels.cgm.mains.value',
      unit: 'ratio to in-band power',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Mains-band against in-band power — absent here, because a reading in minutes cannot hold a mains line'
    },
    sqSidecarState: {
      label: 'Sidecar state',
      emittedAt: 'signalQuality.sidecarsReason',
      unit: '',
      goodDirection: 'neutral',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Why this node reads no sidecar: the box records no glucose stream — direct read of the sidecar registry'
    },
    /* ── MEASURED — raw glucose statistic / coverage / quality ─────────────── */
    mean: { label: 'Mean glucose', unit: 'mg/dL', goodDirection: 'down', depth: 'basic', evidence: 'measured', cite: 'Average sensor glucose — direct reading' },
    sd: { label: 'SD', unit: 'mg/dL', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Standard deviation of glucose — direct statistic' },
    mag: { label: 'MAG', unit: 'mg/dL/h', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Mean absolute glucose rate of change — direct' },
    pctActive: { label: '% Sensor active', unit: '%', goodDirection: 'up', depth: 'basic', evidence: 'measured', cite: 'Fraction of period with sensor data — direct coverage' },
    duration: { label: 'Active duration', unit: 'days', goodDirection: 'up', depth: 'advanced', evidence: 'measured', cite: 'Total active recording span — direct' },
    compression: { label: 'Compression flagged', unit: 'min', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Positional nocturnal artifact minutes — direct, held out of TBR' },
    dataConf: {
      label: 'Data confidence',
      unit: '×',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'heuristic',
      cite: 'Coverage less 1.5 × the compression share, plus 0.08, held between 0.4 and 1 — constants internal to this app'
    },
    nocHypo: { label: 'Nocturnal hypo', unit: 'count', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Count of nocturnal <70 mg/dL episodes — direct detection' },
    excursions: { label: 'Excursions', unit: 'count', goodDirection: 'down', depth: 'research', evidence: 'measured', cite: 'Slope-detected excursion count — direct' },
    /* MET-1 — THE POSTPRANDIAL RESPONSE AND THE AGP BANDS NOW LEAVE THE NODE, SO THEY OWE A GRADE.
       `glucodex-dsp.js postprandial()` and `agp()` computed these on every record and the export
       published them ungraded, which renders a number with no badge (CLAUDE.md §🎫). Each id names
       its own statistic rather than the family, so a render site cannot badge the peak with the
       grade of the return, and the four meal ids are the export keys themselves, so a consumer
       reads the grade of the field it holds. The two AGP ids name the bands the half-hour bins
       carry; `glucodex-dsp.js` declares which band each one grades. Every one is direct arithmetic over the record's own cells, so the tier
       is `measured` and the cite describes the computation; none of them claims a literature
       threshold. */
    peakDeltaMgdl: {
      label: 'Peak rise after meal',
      unit: 'mg/dL',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Peak glucose minus the 30-min pre-meal baseline, averaged over the days a marker was measured — direct'
    },
    timeToPeakMin: {
      label: 'Time to peak after meal',
      unit: 'min',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Minutes from the meal marker to the highest reading inside 3 h — direct'
    },
    delta2hMgdl: {
      label: '2 h delta after meal',
      unit: 'mg/dL',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Reading nearest +2 h within ±15 min, minus the pre-meal baseline — direct'
    },
    returnedToBaselinePct: {
      label: 'Returned to baseline',
      unit: '%',
      goodDirection: 'up',
      depth: 'research',
      evidence: 'measured',
      cite: 'Share of measured meal days that came back within 15 mg/dL of baseline inside 3 h — direct'
    },
    netCarbs: {
      label: 'Net carbs',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Net carbs of a day — from your food log, the app adds the servings of a day, not measured'
    },
    carbs: {
      label: 'Carbs',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Carbs of a day — from your food log, the app adds the servings of a day, not measured'
    },
    sugars: {
      label: 'Sugars',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Sugars of a day — from your food log, the app adds the servings of a day, not measured'
    },
    fiber: {
      label: 'Fiber',
      unit: 'g',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Fiber of a day — from your food log, the app adds the servings of a day, not measured'
    },
    energy: {
      label: 'Energy',
      unit: 'kcal',
      goodDirection: 'neutral',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Energy of a day — from your food log, the app adds the servings of a day, not measured'
    },
    agpMedian: {
      label: 'AGP median band',
      unit: 'mg/dL',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Median of the readings in each half-hour bin of the 24 h clock — direct percentile'
    },
    agpSpread: {
      label: 'AGP 10–90 spread',
      unit: 'mg/dL',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'measured',
      cite: 'Tenth and ninetieth percentile of each half-hour bin; a bin under two readings nulls every band — direct percentile'
    },
    hypoEpisodes: {
      label: 'Hypo episodes (<70)',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Runs at <70 mg/dL of 15 min or more, ended by 15 min at >=70 (Danne et al. 2017, Diabetes Care, doi:10.2337/dc17-1600) — direct count'
    },
    hypo2Episodes: {
      label: 'Hypo episodes (<54)',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Runs at <54 mg/dL of 15 min or more, ended by 15 min at >=70 (Danne et al. 2017) — direct count'
    },
    hyperEpisodes: {
      label: 'Hyper episodes (>180)',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Runs at >180 mg/dL of 15 min or more (Danne et al. 2017); the end rule mirrors the hypo rule, because the paper states none — direct count'
    },
    hyper2Episodes: {
      label: 'Hyper episodes (>250)',
      unit: 'count',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Runs at >250 mg/dL of 15 min or more (Danne et al. 2017); the end rule mirrors the hypo rule — direct count'
    },
    aucBelow70: {
      label: 'Area below 70',
      unit: 'mg/dL·h/day',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'measured',
      cite: 'Sum of (70 − glucose) over analysable cells under 70, per 24 h of measured time; a Low cell makes it a floor — direct arithmetic'
    },
    aucAbove180: {
      label: 'Area above 180',
      unit: 'mg/dL·h/day',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'measured',
      cite: 'Sum of (glucose − 180) over analysable cells over 180, per 24 h of measured time; a High cell makes it a floor — direct arithmetic'
    },
    warmup: {
      label: 'Warm-up suppressed',
      unit: 'min',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'measured',
      cite: 'Fresh-sensor warm-up minutes suppressed from analysis — direct coverage'
    },
    sessionSpread: {
      label: 'Between-session spread',
      unit: 'mg/dL',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'measured',
      cite: 'Range of per-session medians — direct between-sensor step statistic'
    },
    sessionDrift: { label: 'Largest drift', unit: 'mg/dL/day', goodDirection: 'down', depth: 'advanced', evidence: 'measured', cite: 'Max within-wear linear drift — direct quality statistic' },

    /* ── VALIDATED — CGM consensus metrics + established risk indices ───────── */
    gmi: { label: 'GMI', unit: '%', goodDirection: 'down', depth: 'basic', evidence: 'validated', cite: 'Glucose Management Indicator — 3.31 + 0.02392·mean (Bergenstal 2018)' },
    /* GD-1 D2 · the same number over fewer than 14 days of wear. The suite's own length tier (`tierOf`) ties a robust GMI to
       14 d, so a short record is graded one rung down and the tile says how many days stand behind it. */
    gmiShort: {
      label: 'GMI (under 14 d)',
      unit: '%',
      goodDirection: 'down',
      depth: 'basic',
      evidence: 'emerging',
      cite: 'GMI = 3.31 + 0.02392·mean over under 14 days of wear — the suite length tier (tierOf) reads a robust GMI from 14 d'
    },
    ea1c: { label: 'Est. HbA1c', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'ADAG estimated HbA1c — (mean+46.7)/28.7' },
    cv: { label: 'CV', unit: '%', goodDirection: 'down', depth: 'basic', evidence: 'validated', cite: 'Coefficient of variation — stability threshold <36% (consensus 2019)' },
    tir: { label: 'Time in Range', unit: '%', goodDirection: 'up', depth: 'basic', evidence: 'validated', cite: 'TIR 70–180 mg/dL — primary CGM consensus metric (2019)' },
    titr: { label: 'Tight Range', unit: '%', goodDirection: 'up', depth: 'advanced', evidence: 'validated', cite: 'TITR 70–140 mg/dL — tight range (2023 consensus on trial metrics)' },
    tbr1: { label: 'TBR 54–69', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Time below range (low) — consensus metric' },
    tbr2: { label: 'TBR <54', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Time below range (very low) — consensus metric' },
    tar1: { label: 'TAR 181–250', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Time above range (high) — consensus metric' },
    tar2: { label: 'TAR >250', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Time above range (very high) — consensus metric' },
    timeBelow: { label: 'Time Below', unit: '%', goodDirection: 'down', depth: 'basic', evidence: 'validated', cite: 'Time <70 mg/dL — hypoglycemia exposure (consensus)' },
    timeAbove: { label: 'Time Above', unit: '%', goodDirection: 'down', depth: 'basic', evidence: 'validated', cite: 'Time >180 mg/dL — hyperglycemia exposure (consensus)' },
    mage: { label: 'MAGE', unit: 'mg/dL', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Mean amplitude of glycemic excursions (Service 1970)' },
    modd: { label: 'MODD', unit: 'mg/dL', goodDirection: 'down', depth: 'research', evidence: 'validated', cite: 'Mean of daily differences — inter-day variability' },
    conga: { label: 'CONGA', unit: 'mg/dL', goodDirection: 'down', depth: 'research', evidence: 'validated', cite: 'Continuous overlapping net glycemic action (McDonnell 2005)' },
    gri: {
      label: 'GRI',
      unit: '',
      goodDirection: 'down',
      depth: 'advanced',
      evidence: 'validated',
      cite: 'Glycemia Risk Index = 3.0·VLow + 2.4·Low + 1.6·VHigh + 0.8·High, capped at 100 (Klonoff et al. 2023, J Diabetes Sci Technol, doi:10.1177/19322968221085273)'
    },
    griHypo: {
      label: 'GRI hypo component',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'validated',
      cite: 'VLow + 0.8·Low (Klonoff et al. 2023, Equation 1)'
    },
    griHyper: {
      label: 'GRI hyper component',
      unit: '',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'validated',
      cite: 'VHigh + 0.5·High (Klonoff et al. 2023, Equation 2)'
    },
    jIndex: { label: 'J-index', unit: '', goodDirection: 'down', depth: 'research', evidence: 'validated', cite: '0.001·(mean+SD)² — combined level + variability (Wójcicki 1995)' },
    grade: { label: 'GRADE', unit: '', goodDirection: 'down', depth: 'research', evidence: 'validated', cite: 'Glycaemic Risk Assessment Diabetes Equation (Hill 2007)' },
    adrr: { label: 'ADRR', unit: '', goodDirection: 'down', depth: 'research', evidence: 'validated', cite: 'Average daily risk range (Kovatchev 2006) — needs ≥2 d' },
    lbgi: { label: 'LBGI', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Kovatchev low-blood-glucose index' },
    hbgi: { label: 'HBGI', unit: '', goodDirection: 'down', depth: 'advanced', evidence: 'validated', cite: 'Kovatchev high-blood-glucose index' },
    qtc: {
      label: 'QTc (ECGDex)',
      unit: 'ms',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Rate-corrected QT from ECGDex, cross-node fusion value; the grade is the ECGDex grade'
    },

    /* ── EMERGING — less standardized / device-dependent ───────────────────── */
    gvp: { label: 'GVP', unit: '%', goodDirection: 'down', depth: 'research', evidence: 'emerging', cite: 'Glucose variability percentage — trace path-length' },
    dawn: { label: 'Dawn rise', unit: 'mg/dL', goodDirection: 'down', depth: 'advanced', evidence: 'emerging', cite: 'Dawn phenomenon — nadir(03–06h)→pre-breakfast rise' },
    lnrmssdSlope: {
      label: 'bσ(lnRMSSD) slope',
      unit: '/h',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Overnight σ(lnRMSSD) slope (Li/Kiyono) — ECGDex headline signal; the grade is the ECGDex grade'
    },

    /* ── EXPERIMENTAL — GlucoDex / fusion composites ───────────────────────── */
    stability: { label: 'Stability Score', unit: '', goodDirection: 'up', depth: 'advanced', evidence: 'experimental', cite: 'TIR + CV + hypo composite — GlucoDex internal' },
    autoRisk: { label: 'Autonomic risk', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Slope + surge composite (ECGDex fusion)' },
    glyVar: { label: 'Glycemic variability', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'CV + MAGE + dawn composite — fusion input' },
    hypoQtc: { label: 'Hypo⟷QTc risk', unit: '', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Nocturnal hypo + prolonged QTc — dead-in-bed pattern composite' },
    gmiVsLab: { label: 'GMI vs Lab', unit: '%', goodDirection: 'down', depth: 'advanced', evidence: 'experimental', cite: 'GMI − lab A1c delta — they measure differently' },
    dietCorr: {
      label: 'Diet vs glucose r',
      unit: 'r',
      goodDirection: 'down',
      depth: 'research',
      evidence: 'experimental',
      cite: 'Pearson r of a daily food-log total against a daily glucose figure — small-n association, not a cause'
    },
    sensorBias: { label: 'Sensor bias vs lab A1c', unit: 'mg/dL', goodDirection: 'down', depth: 'research', evidence: 'experimental', cite: 'Sensor mean vs lab-implied eAG — calibration check' }

    /* ── HEURISTIC — `dataConf` is the one entry of this grade; it sits with the quality rows above ── */
    /* Metabolic Age REMOVED 2026-06-21 (external-review WP-A): a mean+CV+TIR
     composite dressed as a personal age — the metabolic clone of ANS Age. The
     validated CGM consensus metrics (TIR, GMI, CV%) carry the glycemic story. */
  };

  var GLU_LABEL_ALIAS = {
    'mean glucose': 'mean',
    mean: 'mean',
    sd: 'sd',
    mag: 'mag',
    '% sensor active': 'pctActive',
    'sensor active': 'pctActive',
    'active duration': 'duration',
    duration: 'duration',
    'compression flagged': 'compression',
    'compression lows': 'compression',
    'active time': 'duration',
    'warm-up suppressed': 'warmup',
    'between-session spread': 'sessionSpread',
    'largest drift': 'sessionDrift',
    'data confidence': 'dataConf',
    'nocturnal hypo': 'nocHypo',
    'nocturnal hypos': 'nocHypo',
    excursions: 'excursions',
    gmi: 'gmi',
    'gmi (under 14 d)': 'gmiShort',
    'est. hba1c': 'ea1c',
    'est hba1c': 'ea1c',
    cv: 'cv',
    'cv · overnight': 'cv',
    'cv · morning': 'cv',
    'cv · afternoon': 'cv',
    'cv · evening': 'cv',
    'total cv': 'cv',
    'overnight cv': 'cv',
    'morning cv': 'cv',
    'afternoon cv': 'cv',
    'evening cv': 'cv',
    'time in range': 'tir',
    /* The readiness card names the same two shares in short form. Without these it drew the fallback
       `experimental` disc over two `validated` consensus metrics. */
    'in range': 'tir',
    'below range': 'timeBelow',
    'tir 70–180': 'tir',
    'tir 70-180': 'tir',
    tir: 'tir',
    'tight range': 'titr',
    'titr 70–140': 'titr',
    'titr 70-140': 'titr',
    titr: 'titr',
    'tbr 54–69': 'tbr1',
    'tbr 54-69': 'tbr1',
    'tbr <54': 'tbr2',
    'tar 181–250': 'tar1',
    'tar 181-250': 'tar1',
    'tar >250': 'tar2',
    'time below': 'timeBelow',
    'time above': 'timeAbove',
    mage: 'mage',
    modd: 'modd',
    conga: 'conga',
    'conga-1h': 'conga',
    'conga-2h': 'conga',
    'conga-4h': 'conga',
    'j-index': 'jIndex',
    gri: 'gri',
    'glycemia risk index': 'gri',
    'gri hypo component': 'griHypo',
    'gri hyper component': 'griHyper',
    'hypo episodes (<70)': 'hypoEpisodes',
    'hypo episodes (<54)': 'hypo2Episodes',
    'hyper episodes (>180)': 'hyperEpisodes',
    'hyper episodes (>250)': 'hyper2Episodes',
    'area below 70': 'aucBelow70',
    'area above 180': 'aucAbove180',
    'peak rise after meal': 'peakDeltaMgdl',
    'time to peak after meal': 'timeToPeakMin',
    '2 h delta after meal': 'delta2hMgdl',
    'returned to baseline': 'returnedToBaselinePct',
    'agp median band': 'agpMedian',
    'agp 10–90 spread': 'agpSpread',
    grade: 'grade',
    adrr: 'adrr',
    lbgi: 'lbgi',
    hbgi: 'hbgi',
    'qtc (ecgdex)': 'qtc',
    gvp: 'gvp',
    'dawn rise': 'dawn',
    'dawn phenomenon': 'dawn',
    'bσ(lnrmssd) slope': 'lnrmssdSlope',
    'stability score': 'stability',
    'autonomic risk': 'autoRisk',
    'glycemic variability': 'glyVar',
    'hypo⟷qtc risk': 'hypoQtc',
    'gmi vs lab': 'gmiVsLab',
    'gmi vs lab a1c': 'gmiVsLab',
    'sensor bias vs lab a1c': 'sensorBias',
    'sensor bias': 'sensorBias'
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
    if (label != null && GLU_REGISTRY[label]) return String(label);
    var k = _norm(label);
    if (GLU_REGISTRY[k]) return k;
    if (GLU_LABEL_ALIAS[k]) return GLU_LABEL_ALIAS[k];
    /* A REGISTRY ENTRY'S OWN `label` IS AN AUTHORITY (DEEP-AUDIT-V §2.8). Resolution checked the
       key and the alias map but never the entries' declared labels — so OXY_REGISTRY.meanPi,
       whose label is literally 'Perfusion Idx' and whose grade is `measured`, did not resolve
       from that exact string and rendered a fabricated `experimental` disc. Matching an entry
       to its own label invents nothing; it uses the grade the registry already declared. Built
       lazily and cached, and it runs LAST so an explicit alias always wins. */
    if (!_labelIdx) {
      _labelIdx = {};
      for (var _lk in GLU_REGISTRY) {
        var _le = GLU_REGISTRY[_lk];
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
    'sample rate': 1,
    recording: 1,
    'active flags': 1,
    tier: 1,
    readings: 1,
    calibrated: 1,
    /* structural recording-count, not a glucose measurement — stays bare like ECG/Pulse counts */
    sessions: 1,
    nights: 1
  };

  /* badgeForLabel(label, fallback) → '<span class="ev …">' | '' — resolves a label
   to its registry id → evidence → MetricRegistry.badge, to place an evidence dot
   IMMEDIATELY BEFORE the label (CLAUDE.md coverage mandate). */
  function badgeForLabel(label, fallback) {
    if (!global.MetricRegistry) return '';
    var n = _norm(label);
    // section separators ("— Core glycemic —") and producer handshake rows ("→ …") never badge
    if (n.charAt(0) === '\u2014' || n.charAt(0) === '\u2192') return '';
    var id = idForLabel(label);
    if (!id) {
      if (fallback && !_META_DENY[n]) return global.MetricRegistry.badge('experimental', '');
      return '';
    }
    var d = global.MetricRegistry.entry(GLU_REGISTRY, id);
    return global.MetricRegistry.badge(d.evidence, d.cite);
  }

  function depthForLabel(label) {
    var id = idForLabel(label);
    if (!id) return null;
    return global.MetricRegistry ? global.MetricRegistry.entry(GLU_REGISTRY, id).depth : null;
  }

  /* One band table for each metric that more than one surface grades (Grebe #19421 F3). `good` and `warn`
     are upper limits: below `good` is ok, below `warn` is warn, else bad. The KPI card, the results table
     and the day-part strip all read it, and the guide prints the same limits.
     J-index 30 and 40 are the good and poor limits of Wójcicki 1995; LBGI 2.5 and 5 close the low and
     the moderate band of Kovatchev. TAR 25 and CV 36 are the consensus goals; each other limit
     is internal to this app.
     `low` is a limit on the good side: a mean below 70 mg/dL is a mean in hypoglycemia, so it is not
     ok. GMI and eA1c are functions of the mean, so `lowFrom` gives them the band of the mean there.
     A band with no `warn` has one limit (TBR <54: the consensus goal of 1 %). */
  var GLU_BANDS = {
    mean: { low: 70, good: 140, warn: 160 },
    gmi: { good: 6, warn: 6.5, lowFrom: 'mean' },
    ea1c: { good: 6, warn: 6.5, lowFrom: 'mean' },
    sd: { good: 50, warn: 65 },
    cv: { good: 36, warn: 42 },
    tbr2: { good: 1 },
    timeAbove: { good: 25, warn: 40 },
    mage: { good: 60, warn: 100 },
    modd: { good: 40, warn: 60 },
    gvp: { good: 20, warn: 35 },
    jIndex: { good: 30, warn: 40 },
    lbgi: { good: 2.5, warn: 5 },
    hbgi: { good: 4.5, warn: 9 },
    mag: { good: 30, warn: 55 },
    grade: { good: 5, warn: 10 },
    adrr: { good: 20, warn: 40 },
    dawnRise: { good: 20, warn: 30 }
  };

  /* ∅ an absent value has no band: `null < good` is true and would grade it ok. */
  function num(v) {
    return typeof v === 'number' && isFinite(v);
  }
  /* `of` is the value that a `lowFrom` band reads its low limit on: the mean, for GMI and eA1c. */
  function bandOf(id, v, of) {
    var b = GLU_BANDS[id];
    if (!b || !num(v)) return 'neutral';
    if (num(b.low) && v < b.low) return 'bad';
    if (b.lowFrom && num(of) && num(GLU_BANDS[b.lowFrom].low) && of < GLU_BANDS[b.lowFrom].low) return 'bad';
    return v < b.good ? 'ok' : b.warn != null && v < b.warn ? 'warn' : 'bad';
  }

  /* ALL TIME BELOW 70. The consensus goal is for the sum of the two parts (54–69 and <54), and it
     depends on the stated therapy (`hypoGoalInForce`). The Time Below card and the table row
     "TBR 54–69" both read this, so the row cannot be ok while the sum is above the goal.
     ∅ an absent part or an absent goal gives no band: the sum of one part is not the sum. */
  function belowBand(tbr1, tbr2, goal) {
    if (!num(tbr1) || !num(tbr2) || !num(goal)) return 'neutral';
    var sum = +(tbr1 + tbr2).toFixed(1);
    return sum <= goal ? 'ok' : sum <= goal * 2 ? 'warn' : 'bad';
  }

  /* ALL TIME ABOVE 180. The goal of 25 % is for the sum of the two parts (181–250 and >250). The
     Time Above card and the table row "TAR 181–250" both read this. ∅ an absent part gives no band. */
  function aboveBand(tar1, tar2) {
    if (!num(tar1) || !num(tar2)) return 'neutral';
    return bandOf('timeAbove', tar1 + tar2);
  }

  global.GLU_REGISTRY = GLU_REGISTRY;
  global.GlucoRegistry = {
    REGISTRY: GLU_REGISTRY,
    ALIAS: GLU_LABEL_ALIAS,
    BANDS: GLU_BANDS,
    bandOf: bandOf,
    belowBand: belowBand,
    aboveBand: aboveBand,
    idForLabel: idForLabel,
    badgeForLabel: badgeForLabel,
    depthForLabel: depthForLabel
  };
})(window);
