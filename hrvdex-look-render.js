// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Tepna · HRVDex — the look: number cards, graphs, summary and matrix of each page. Display only.
//
// THIS FILE CALCULATES NO METRIC. A card reads a field of the row that `hrvdex-render.js` shows. A graph
// reads the datasets that `hrvdex-render.js` already built for its canvas, so a graph and its export
// cannot differ. The canvases stay in the page, hidden, and keep their ids.
(function (global) {
  const doc = global.document;
  const P = global.DexParts;
  if (!doc || !P) return;

  const $ = (id) => doc.getElementById(id);
  /* The one writer of markup. A text that can come from a file passes `esc` before it gets here. */
  const html = (el, h) => {
    el.innerHTML = h;
  };
  const fin = Number.isFinite;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const minus = (s) => String(s).replace(/-(?=[\d.])/g, '−');
  const nf = (v, d) => (fin(v) ? minus(v.toFixed(d)) : '—');
  const signed = (v, d) => (fin(v) && v > 0 ? '+' : '') + nf(v, d);
  const band = (id) => global.HRV_BANDS[id];
  const DAY = 86400000;

  /* ── The number cards ─────────────────────────────────────────────────────────────────────────
     key: [icon, name, grade source, field, decimals, unit, note(row), options].
     Grade source: a registry label; `ch_…` reads the grade of that graph; `=tier` is a profile entry. */
  const count = (n, words) => (fin(n) ? n + ' ' + (n === 1 ? words.replace(/^days/, 'day') : words) : 'no count of days');
  const app = (t) => 'app limit: ' + t;
  const file = 'Welltory app score';
  const NO_TEST = 'your profile has no VO₂max test';
  const CARDS = {
    hrv: ['heart', 'HRV Score', 'HRV Score', '_hrv', 1, '', (r) => file + ', ' + global.hrvHeroTier(r._hrv).tier, { delta: 1 }],
    rm: ['pulse', 'rMSSD', 'rMSSD', '_rmssd', 1, 'ms', () => 'reference range from 35 ms', { delta: 1, kind: 1 }],
    sd: ['wave', 'SDNN', 'SDNN', '_sdnn', 1, 'ms', () => 'reference range from 60 ms', { delta: 1, kind: 1 }],
    ari: ['arrow', 'rMSSD vs baseline', 'rMSSD vs baseline', 'd_ari', 2, '', (r) => 'mean of ' + count(r.d_ari_n, 'days before') + ' = 1'],
    mom: ['arrow', 'HRV Momentum', 'HRV Momentum', 'd_hrv_momentum', 4, '/day', (r) => 'slope over 14 days, ' + count(r.d_hrv_momentum_n, 'with a value'), { plus: 1 }],
    stress: ['bars', 'Stress', 'Stress', '_stress', 1, '', () => file + ', ' + app(45), { delta: 1 }],
    energy: ['bars', 'Energy', 'Energy (Welltory)', '_energy', 1, '', () => file + ', ' + app(55), { delta: 1 }],
    coh: ['link', 'Coherence', 'Coherence', '_coherence', 1, '', () => file + ', ' + app(60)],
    lfhf: ['wave', 'LF/HF', 'LF/HF', 'd_lfhf', 2, '', (r) => (r.d_all_night ? 'whole night: the morning range does not apply' : 'reference range 0.4–2.5')],
    si: ['list', 'Baevsky stress index', 'Baevsky SI', 'd_si', 0, '', () => 'reference range below 150'],
    hr: ['heart', 'Resting HR', 'Resting HR', '_hr', 1, 'bpm', () => '', { delta: 1 }],
    ratio: ['wave', 'SD1/SD2', 'SD1/SD2', 'd_sd1_sd2', 3, '', () => app('0.2–0.5')],
    ln: ['pulse', 'ln(rMSSD)', 'ln rMSSD', 'd_lnrmssd', 2, '', () => 'natural logarithm'],
    cv: ['wave', 'CV', 'CV%', 'd_cv_calc', 1, '%', () => 'SDNN ÷ mean beat interval, ' + app('7 %')],
    rs: ['wave', 'rMSSD ÷ SDNN', 'rMSSD/SDNN', 'd_rmssd_sdnn', 2, '', () => app('0.5–0.9')],
    sd1: ['pulse', 'SD1', 'SD1', 'd_sd1', 1, 'ms', () => 'from beat to beat'],
    sd2: ['wave', 'SD2', 'SD2', 'd_sd2', 1, 'ms', () => 'over longer times'],
    cai: ['wave', '√(SD1 × SD2)', 'CAI', 'd_cai', 1, 'ms', () => app(45)],
    vei: ['heart', 'rMSSD ÷ heart rate', 'VEI (rMSSD/HR)', 'd_vei', 2, 'ms/bpm', () => app(0.45)],
    circ: ['clock', 'rMSSD adjusted for the time of day', 'rMSSD Circ.Adj', 'd_rmssd_circ', 1, 'ms', () => 'divided by 1.08 before 10:00'],
    pnsE: ['list', 'rMSSD ÷ (SDNN × pNN50)', 'PNS Efficiency', 'd_pns_eff', 2, '', () => '× 100, ' + app(4)],
    z: ['arrow', 'SDNN Z-score', 'SDNN Z-score', 'd_sdnn_z', 2, 'SD', (r) => 'against ' + count(r.d_sdnn7_n, 'days') + ', ' + app('−0.5')],
    low: ['cal', 'Low rMSSD days', 'Low rMSSD days', 'd_recovery_debt', 0, 'days', (r) => 'below your usual spread, ' + count(r.d_recovery_debt_n, 'days read')],
    del: ['arrow', 'Change from the day before', 'rMSSD Δ% ¹', 'd_rmssd_delta_pct', 1, '%', () => 'in rMSSD', { plus: 1 }],
    cv7: ['wave', '7-day CV of rMSSD', 'rMSSD CV%', 'd_rmssd_cv7', 1, '%', () => 'spread ÷ mean'],
    rl: ['pulse', '7-day mean of ln(rMSSD)', 'ch_rmssd_rolling', 'd_rmssd_rolling_ln', 2, '', (r) => count(r.d_rmssd7_n, 'days with a value')],
    ps: ['arrow', 'pNN50 slope over 7 days', 'ch_pnn50_slope', 'd_pnn50_slope', 1, '', (r) => 'percentage points per day, ' + count(r.d_pnn50_7_n, 'days'), { plus: 1 }],
    hfs: ['bars', 'HF share of power without VLF', 'HF n.u.', 'd_hfnu', 1, '%', () => ''],
    lfs: ['bars', 'LF share of power without VLF', 'LFnu', 'd_lfnu', 1, '%', () => ''],
    vlfs: ['bars', 'VLF share of total power', 'VLF%', 'd_vlf_pct', 1, '%', () => app('35 %')],
    svi: ['arrow', 'ln(LF) − ln(HF)', 'SVI', 'd_svi', 2, '', () => '0: LF and HF are equal'],
    ent: ['list', 'Spectral entropy', 'Spectral Ent', 'd_spectral_ent', 3, '', () => app(0.7)],
    vh: ['wave', 'VLF/HF', 'VLF/HF', 'd_vlf_hf', 2, '', () => 'app limits: 2 and 3'],
    asy: ['arrow', 'Spectral asymmetry', 'Spec.Asym', 'd_sai', 3, '', () => '(LF − HF) ÷ (LF + HF)'],
    abs: ['link', 'Autonomic balance score', 'ABS', 'd_abs', 3, '', () => '−1 sympathetic, +1 parasympathetic'],
    tot: ['bars', 'LF + HF, part of total power', 'ch_lfhf_total', 'd_lfhf_totpow', 2, '', () => ''],
    cvi: ['heart', 'Cardiac vagal index (Toichi)', 'Toichi CVI', 'd_cvi', 2, '', () => 'log₁₀(16 × SD1 × SD2)'],
    csi: ['heart', 'Cardiac sympathetic index (Toichi)', 'Toichi CSI', 'd_csi', 3, '', () => 'SD2 ÷ SD1'],
    dfa: ['list', '1 − 0.5 × SD1/SD2', 'DFA α1', 'd_dfa_proxy', 2, '', () => 'not a DFA exponent'],
    pl: ['arrow', 'Power slope', 'Power Slope', 'd_plaw', 3, '', () => 'from VLF, LF and HF'],
    rsa: ['wave', 'RSA estimate', 'RSA Proxy', 'd_rsa', 0, '', () => 'HF power ÷ mean beat interval²'],
    nn: ['bars', 'NN50 estimate', 'NN50 est.', 'd_nn50', 0, '', () => 'steps over 50 ms, in 5 minutes'],
    efc: ['person', 'Energy, focus and coherence score', 'EFC Index', 'd_efc', 3, '', () => '0.4, 0.3 and 0.3 of three scores, ' + app(0.55)],
    s7: ['bars', '7-day mean of stress', 'Stress 7d mean', 'd_stress_mean7', 1, '', (r) => count(r.d_stress_mean7_n, 'days with a score')],
    sf: ['arrow', 'Stress − Focus', 'Stress-Focus Δ', 'd_sfd', 1, '', () => app(15)],
    fe: ['link', 'Focus ÷ sympathetic score', 'Focus Efficiency', 'd_focus_eff', 2, '', () => 'from two Welltory scores'],
    hl: ['cal', 'High-stress and low-energy days', 'ch_hile', '$hile', 0, 'days', () => 'stress above 60 and energy below 40'],
    se: ['arrow', 'Energy − Stress', 'ch_se_div', 'd_se_div', 1, '', () => 'from two Welltory scores'],
    ac: ['list', 'Stress, day to day correlation', 'ch_stress_ac', 'd_stress_ac', 2, '', (r) => 'lag of 1 day, ' + count(r.d_stress_ac_n, 'days')],
    ans: ['bars', 'Autonomic load score', 'ANS Load', 'd_ans_load', 2, '', () => 'from four Welltory scores'],
    pti: ['pulse', 'Parasympathetic score × rMSSD', 'PTI', 'd_pti', 2, '', () => 'divided by 100, ' + app(18)],
    otr: ['link', 'Sympathetic ÷ parasympathetic score, over pNN50', 'SNS/PSNS over pNN50', 'd_otr', 0, '', () => '× 100, no published limit'],
    wel: ['person', 'Energy × coherence ÷ stress', 'Restoration Index', 'd_welfare', 1, '', () => 'three Welltory scores, ' + app(40)],
    crs: ['heart', 'Coherence × rMSSD × pNN50 ÷ stress', 'Cardiac Resilience', 'd_crs', 2, '', () => 'divided by 1000'],
    camq: ['heart', 'Autonomic modulation score', 'CAMQ', '$camq', 0, '', () => 'app limits: 30 and 60'],
    ce: ['link', 'Coherence × Energy', 'ch_coh_energy', 'd_coh_energy', 1, '', () => 'divided by 100'],
    sdi: ['wave', 'LF/HF with the two Welltory scores', 'ch_sdi', 'd_sdi', 2, '', () => '1: both sides are equal'],
    v1: ['person', 'VO₂max, estimated', 'VO2max Est', 'd_vo2_hrv', 1, 'ml/kg/min', () => 'from heart rate, age and rMSSD, ' + app(45), { why: vo2Why }],
    v0: ['person', 'VO₂max, from heart rate only', 'VO2max Est', 'd_vo2_base', 1, 'ml/kg/min', () => 'from heart rate and age', { why: vo2Why }],
    v7: ['cal', 'VO₂max, mean of 7 days', 'VO2 7d Avg', 'd_vo2_roll7', 1, 'ml/kg/min', (r) => count(r.d_vo2_roll7_n, 'days with a value') + ', ' + app(43), { why: vo2Why }],
    vd: ['arrow', 'Difference from your test', 'ch_vo2_delta', 'd_vo2_delta', 1, 'ml/kg/min', (r) => 'your test: ' + r.profile.vo2gt, { plus: 1, why: (r) => (r.profile.vo2gt > 0 ? '' : NO_TEST) }],
    vm: ['pulse', 'Part that rMSSD adds', 'ch_vo2_rmssd_mod', '$mod', 1, '%', () => 'to VO₂max from heart rate only', { plus: 1, why: vo2Why }],
    bap: ['list', 'Baevsky adaptation potential', 'BAP (full)', 'd_bap', 2, '', () => 'reference range to 2.10; not a blood pressure measurement', { why: (r) => bapWhy(r) }],
    ort: ['heart', 'Heart rate ÷ SDNN', 'Orthostatic Load', 'd_ortho', 2, 'bpm/ms', () => 'no test of standing up'],
    bmi: ['person', 'BMI', '=validated', '$bmi', 1, 'kg/m²', () => 'from your profile', { why: (r) => (r.profile.bmiKnown ? '' : 'your profile has no weight or height') }],
    map: [
      'person',
      'Mean arterial pressure',
      '=measured',
      '$map',
      0,
      'mmHg',
      (r) => 'from your profile: ' + r.profile.sbp + '/' + r.profile.dbp,
      { why: (r) => (r.profile.mapKnown ? '' : 'your profile has no blood pressure') }
    ]
  };
  const PAGE_CARDS = {
    overview: 'hrv rm sd ari mom hr stress energy coh lfhf si ratio',
    hrvar: 'rm sd ln cv rs ratio sd1 sd2 cai vei circ pnsE',
    trend: 'ari z mom low del cv7 rl ps',
    freq: 'lfhf hfs lfs vlfs tot svi ent vh asy abs',
    poin: 'sd1 sd2 ratio cai dfa cvi csi pl rsa nn',
    stress: 'stress energy coh si efc hl s7 se sf fe ac',
    scores: 'ans pti wel ce camq sdi crs otr',
    fit: 'v1 v0 v7 vd vm hr bap ort bmi map',
    numbers: 'hrv sd rm stress energy si lfhf ans ari coh z ratio cvi csi efc v1 v7 abs vei cai wel mom low dfa ent hfs pti otr'
  };
  /* The names of these cards before this page. The search finds a card by both names. */
  const OLD = {
    sd: 'SDNN',
    energy: 'Energy (Welltory)',
    si: 'Baevsky SI',
    ans: 'ANS Load',
    cvi: 'Toichi CVI',
    csi: 'Toichi CSI',
    efc: 'EFC Index',
    v1: 'VO2max Est',
    v7: 'VO2 7d Avg',
    abs: 'ABS',
    vei: 'VEI (rMSSD/HR) vagal efficiency',
    cai: 'CAI',
    wel: 'Restoration Index',
    dfa: 'DFA α1 alpha',
    ent: 'Spectral Ent',
    hfs: 'HF n.u.',
    pti: 'PTI',
    otr: 'SNS/PSNS over pNN50 OTR'
  };

  /* ── The graphs ───────────────────────────────────────────────────────────────────────────────
     id: { dp: decimals of each series, names, lim: words of the limit, split: each series in its own
     half, units, plus: a sign before a positive value }. The title and the method text are in the page. */
  const G = {
    ch_rmssd: { dp: [1, 2], names: ['rMSSD, ms', 'ln(rMSSD)'], split: 1 },
    ch_hrv_sdnn: { dp: [1, 1], names: ['HRV Score, no unit', 'SDNN, ms'], split: 1 },
    ch_stressEnergy: { dp: [1, 1, 1], names: ['Stress', 'Energy', 'Energy − Stress'] },
    ch_sns_psns: { dp: [1, 1, 1], names: ['Sympathetic', 'Parasympathetic', 'Coherence'] },
    ch_ov_lfhf: { dp: [2], lim: 'reference range' },
    ch_ov_si: { dp: [0] },
    ch_ov_vei: { dp: [2], lim: 'app limit' },
    ch_ov_dfa: { dp: [2] },
    ch_lnrmssd: { dp: [2] },
    ch_cv: { dp: [1] },
    ch_rmssd_sdnn: { dp: [2], lim: 'app limits' },
    ch_mxdmn_meanrr: { dp: [3] },
    ch_sd1_sd2: { dp: [1, 1], names: ['SD1', 'SD2'] },
    ch_sd1sd2_ratio: { dp: [3], lim: 'app limits' },
    ch_rmssd_circ: { dp: [1, 1], names: ['rMSSD, ms', 'adjusted, ms'] },
    ch_pns_eff: { dp: [2], lim: 'app limits' },
    ch_vei: { dp: [2], lim: 'app limit' },
    ch_ari: { dp: [2], lim: 'baseline' },
    ch_sdnn_z: { dp: [2], lim: '±1 SD' },
    ch_rmssd_rolling: { dp: [1, 2], names: ['rMSSD, ms', '7-day mean of ln(rMSSD)'], split: 1 },
    ch_rmssd_cv: { dp: [1] },
    ch_hrv_momentum: { dp: [4], plus: 1 },
    ch_recovery_debt: { dp: [0], bars: 'day' },
    ch_rmssd_reactivity: { dp: [1], plus: 1 },
    ch_pnn50_slope: { dp: [1], plus: 1 },
    ch_lfhf: { dp: [2], lim: 'reference range' },
    ch_lfhf_nu: { dp: [1, 1], names: ['HF', 'LF'] },
    ch_vlf_pct: { dp: [1] },
    ch_svi: { dp: [2], lim: '0: LF and HF are equal' },
    ch_spectral_ent: { dp: [3] },
    ch_lfhf_total: { dp: [2] },
    ch_vlf_hf_sai: { dp: [2, 3], names: ['VLF/HF', 'Spectral asymmetry'], split: 1, lim: 'app limits', more: () => [band('d_vlf_hf').good, band('d_vlf_hf').warn] },
    ch_abs: { dp: [3], lim: '0: balance' },
    ch_cvi: { dp: [2] },
    ch_csi: { dp: [3] },
    ch_cai: { dp: [1], lim: 'app limits' },
    ch_dfa_plaw: { dp: [2, 3], names: ['1 − 0.5 × SD1/SD2', 'Power slope'], split: 1 },
    ch_rsa_nn50: { dp: [0, 0], names: ['RSA estimate', 'NN50 estimate'], split: 1 },
    ch_se_div: { dp: [1] },
    ch_stress_mean7: { dp: [1, 0], names: ['7-day mean', 'Days with a score'], split: 1 },
    ch_stress_ac: { dp: [2] },
    ch_hile: { dp: [0], bars: 'month' },
    ch_incoherent_stress: { dp: [1] },
    ch_sfd: { dp: [1], lim: '0: the two scores are equal' },
    ch_focus_eff: { dp: [2] },
    ch_efc: { dp: [3], lim: 'app limit' },
    ch_si: { dp: [0] },
    ch_ans_load: { dp: [2] },
    ch_coh_energy: { dp: [1] },
    ch_pti: { dp: [2] },
    ch_sdi: { dp: [2], lim: '1: both sides are equal' },
    ch_welfare: { dp: [1], lim: 'app limits' },
    ch_crs: { dp: [2] },
    ch_otr: { dp: [0], nolim: 1 },
    ch_camq: { dp: [0], lim: 'app limits', more: () => [60, 30] },
    ch_vo2_trend: { dp: [1, 1, 1], names: ['Heart rate only', 'With rMSSD', '7-day mean'], at: { 'VO₂ Ground Truth': 'your test: ', limit: 'app limit: ' } },
    ch_vo2_delta: { dp: [1], plus: 1, lim: 'app band ±3' },
    ch_vo2_rmssd_mod: { dp: [1], plus: 1 },
    ch_bap: { dp: [2], lim: 'reference range' },
    ch_ortho: { dp: [2] },
    ch_cvi_csi_scatter: { dots: ['Cardiac sympathetic index (Toichi)', 'Cardiac vagal index (Toichi)'], dp: [3, 2] },
    ch_vo2_hr_scatter: { dots: ['Resting HR, bpm', 'VO₂max, estimated'], dp: [1, 1] },
    ch_corr: { dots: null, dp: [2, 2], tall: 1 },
    ch_hist: { bars: 'range', dp: [0], tall: 1 },
    ch_weekday: { bars: 'weekday', dp: [1], tall: 1 }
  };
  const INK = ['', 'b', 'c'];
  const phone = global.matchMedia('(max-width: 720px)');
  const wide = (el) => (phone.matches ? 360 : el.closest('.g2') ? 640 : 430);
  /** A sentence in the middle of a graph, on as many lines as the width needs. */
  function says(w, y, words) {
    const room = Math.floor((w - 24) / 7.5);
    const lines = [''];
    for (const x of words.split(' ')) {
      const l = lines[lines.length - 1];
      if (l && l.length + 1 + x.length > room) lines.push(x);
      else lines[lines.length - 1] = l ? l + ' ' + x : x;
    }
    return lines.map((l, i) => `<text x="${w / 2}" y="${(y + (i - (lines.length - 1) / 2) * 16).toFixed(1)}" text-anchor="middle">${l}</text>`).join('');
  }
  const svg = (w, h, body, name) => `<svg class="bars" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(name)}">${body}</svg>`;
  const chartOf = (id) => {
    const c = id === 'ch_camq' ? $(id) && $(id)._chart : (D.charts || {})[id];
    return c && !c._dead && c.config && c.config.data ? c.config : null;
  };
  const titleOf = (el) => {
    const h = el.closest('.gc').querySelector('h4');
    return h ? h.dataset.name || h.textContent.trim() : '';
  };

  function steps(lo, hi, n) {
    const of = (m) => {
      const raw = (hi - lo) / m;
      const ten = 10 ** Math.floor(Math.log10(raw));
      const s = ten * [1, 2, 5, 10].find((x) => ten * x >= raw * (1 - 1e-9));
      const out = [];
      for (let k = Math.ceil(lo / s); k * s <= hi + 1e-9; k++) out.push(+(k * s).toPrecision(12));
      return out;
    };
    let o = of(n);
    while (o.length < 2 && n < 9) o = of(++n);
    return o;
  }

  /* The words of one day on the axis. A long time shows months, and a time over two years shows the year. */
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const LONG = 150;
  function dayWord(n, span) {
    const d = new Date(n * DAY);
    const m = MON[d.getUTCMonth()];
    return span > LONG ? m + ' ' + d.getUTCFullYear() : m + ' ' + d.getUTCDate();
  }
  const dayFull = (n) => new Date(n * DAY).toISOString().slice(0, 10);
  function dayStops(a, b, max) {
    const span = b - a;
    if (span <= 0) return [a];
    const out = [];
    /* A mark that names a month stands on the first day of that month, so no month comes twice. */
    if (span > LONG) {
      const from = new Date(a * DAY);
      const m0 = from.getUTCFullYear() * 12 + from.getUTCMonth() + (from.getUTCDate() > 1 ? 1 : 0);
      const all = [];
      for (let m = m0; ; m++) {
        const d = Date.UTC(Math.floor(m / 12), m % 12, 1) / DAY;
        if (d > b) break;
        all.push(d);
      }
      const k = [1, 2, 3, 4, 6, 12, 24].find((x) => all.length / x <= max) || Math.ceil(all.length / max);
      return all.filter((_, i) => i % k === 0);
    }
    const s = [1, 2, 5, 7, 10, 14, 30].find((x) => span / x <= max) || 30;
    for (let d = a; d <= b; d += s) out.push(d);
    return out;
  }

  /* One series per half, or all series in one plot. */
  function plot(o) {
    const { id, W, H, y0, days, data, lines, axis } = o;
    const ys = data.flatMap((d) => d.y).filter(fin);
    const lv = lines.flatMap((l) => (l.y ? l.y.filter(fin) : [l.v]));
    if (!ys.length) return says(W, y0 + H / 2, whyNone(id)); // one empty half
    let lo = ys.concat(lv).reduce((a, b) => Math.min(a, b), Infinity);
    let hi = ys.concat(lv).reduce((a, b) => Math.max(a, b), -Infinity);
    let pad = (hi - lo || 1) * 0.08;
    if (hi - lo < 1e-6) {
      lo -= 0.5;
      hi += 0.5;
      pad = 0;
    }
    lo -= pad;
    hi += pad;
    const n = days.length;
    const foot = axis ? 24 : 6;
    const named = lines.some((l) => l.word) ? 88 : 0;
    const a = days[0];
    const b = days[n - 1];
    const X0 = 54;
    const X = (d) => (b > a ? X0 + ((d - a) / (b - a)) * (W - X0 - 12 - named) : X0 + (W - X0 - 12 - named) / 2);
    const Y = (v) => y0 + 8 + ((hi - v) / (hi - lo)) * (H - 8 - foot);
    let h = '';
    for (const y of steps(lo, hi, H > 120 ? 4 : 2))
      h += `<path d="M${X0} ${Y(y).toFixed(1)}H${W - 10}" opacity=".5"/><text x="${X0 - 6}" y="${(Y(y) + 4).toFixed(1)}" text-anchor="end">${minus(y)}</text>`;
    const none = days.map((_, i) => data.every((d) => !fin(d.y[i])));
    const first = none.indexOf(false);
    let gap = false;
    for (let i = first; i >= 0 && i < n; i++) {
      if (!none[i]) continue;
      let j = i;
      while (j < n && none[j]) j++;
      /* The days at the end have a row too, so they get the same mark up to the last day. */
      h += P.hatchRect(id + y0, X((days[i - 1] + days[i]) / 2), j < n ? X((days[j - 1] + days[j]) / 2) : W - 12 - named, y0 + 8, y0 + H - foot, j < n ? 'no measurement' : 'no value');
      gap = true;
      i = j;
    }
    if (gap) h = P.hatchDef(id + y0) + h;
    for (const l of lines) {
      if (!l.y) h += `<path class="mid" d="M${X0} ${Y(l.v).toFixed(1)}H${W - 10}"/>`;
      else {
        let p = '';
        let on = false;
        l.y.forEach((v, i) => {
          if (!fin(v)) on = false;
          else {
            const alone = !fin(l.y[i - 1]) && !fin(l.y[i + 1]);
            p += alone ? `M${(X(days[i]) - 4).toFixed(1)} ${Y(v).toFixed(1)}h8` : (on ? 'L' : 'M') + X(days[i]).toFixed(1) + ' ' + Y(v).toFixed(1);
            on = true;
          }
        });
        h += `<path class="mid" d="${p}"/>`;
      }
      if (l.word) h += `<text x="${W - 10}" y="${(Y(l.v) - 5).toFixed(1)}" text-anchor="end">${esc(l.word)}</text>`;
    }
    for (const d of data) {
      let p = '';
      let on = false;
      d.y.forEach((v, i) => {
        if (!fin(v)) {
          on = false;
          return;
        }
        const x = X(days[i]).toFixed(1);
        const y = Y(v).toFixed(1);
        if (!on && !fin(d.y[i + 1])) h += `<circle class="${d.ink}" r="2" cx="${x}" cy="${y}"/>`;
        else p += (on ? 'L' : 'M') + x + ' ' + y;
        on = true;
        const m = d.marks && d.marks[i];
        if (m) h += mark(m, +x, +y);
      });
      h += `<path class="ln ${d.ink}${d.dash ? ' dash' : ''}" d="${p}"/>`;
      const at = lastAt(d.y);
      if (at >= 0) h += `<circle class="end ${d.ink}" r="3" cx="${X(days[at]).toFixed(1)}" cy="${Y(d.y[at]).toFixed(1)}"/>`;
    }
    if (axis) {
      let edge = -1;
      for (const d of dayStops(a, b, phone.matches ? 4 : W > 500 ? 6 : 5)) {
        const w = dayWord(d, b - a);
        const half = w.length * 3.6;
        const x = Math.max(X0 - 20 + half, Math.min(W - 4 - half, X(d)));
        if (x - half < edge + 8) continue;
        edge = x + half;
        h += `<text class="ax-d" x="${x.toFixed(1)}" y="${y0 + H - 6}" text-anchor="middle">${w}</text>`;
      }
    }
    return h;
  }
  const lastAt = (y) => {
    for (let i = y.length - 1; i >= 0; i--) if (fin(y[i])) return i;
    return -1;
  };
  /* A point with a caution keeps its shape: a cross, a triangle, or both, and a square for a cut value. */
  function mark(kind, x, y) {
    const cross = `<path class="mk" d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8"/>`;
    if (kind === 'crossRot') return cross;
    if (kind === 'triangle') return `<path class="mk f" d="M${x} ${y - 5}l5 9h-10z"/>`;
    if (kind === 'star') return cross + `<path class="mk" d="M${x} ${y - 5}v10M${x - 5} ${y}h10"/>`;
    return `<path class="mk f" d="M${x - 4} ${y - 4}h8v8h-8z"/>`;
  }

  /* What the last draw read: rows of the graphs, rows of the cards, the trailing mean, the charts. */
  let D = {};
  const seen = {}; // graph id → what the pointer reads: days, series

  /** The datasets of one graph, split in values and limits. */
  function read(id) {
    const g = G[id];
    const c = chartOf(id);
    if (!g || !c) return null;
    const set = c.data.datasets || [];
    const lines = [];
    const data = [];
    for (const d of set) {
      if (d.limit) {
        const v = d.data.find((x) => fin(x));
        if (g.nolim || !fin(v)) continue;
        const at = g.at && (g.at[d.label] ? g.at[d.label] + v : g.at.limit + v);
        lines.push({ v, y: d.data.every((x) => fin(x)) ? null : d.data, word: at || '' });
      } else data.push(d);
    }
    if (g.more) for (const v of g.more()) if (!lines.some((l) => l.v === v)) lines.push({ v, y: null, word: '' });
    const days = id === 'ch_camq' ? (D.camq || []).map((p) => Math.floor(p._date.getTime() / DAY)) : (c.options && c.options.xDays) || c.data.labels.map((_, i) => i);
    return {
      type: c.type,
      labels: c.data.labels,
      days,
      lines,
      data: data.map((d, i) => ({
        y: d.data,
        ink: INK[i] || '',
        dash: !!d.borderDash,
        name: g.names ? g.names[i] : '',
        dp: g.dp[i] ?? g.dp[0],
        marks: Array.isArray(d.pointStyle)
          ? d.pointStyle.map((s) => (s === 'circle' ? '' : s))
          : id === 'ch_otr' && Array.isArray(d.pointRadius)
            ? d.pointRadius.map((r) => (r > 2 ? 'cut' : ''))
            : null
      }))
    };
  }

  /** The newest value of each series, with its day, and the words of the limits. */
  function heads(id, el, s) {
    const g = G[id];
    const card = el.closest('.gc');
    const now = card.querySelector('.now');
    const lg = card.querySelector('.lg');
    const at = s.days.length - 1;
    const when = fin(s.days[at]) ? `<small>${dayFull(s.days[at])}${D.sm > 0 && id !== 'ch_camq' ? ', trailing mean' : ''}</small>` : '';
    const show = (d) => (g.plus ? signed(d.y[at], d.dp) : nf(d.y[at], d.dp));
    const one = s.data.length === 1;
    html(now, one ? `<b>${show(s.data[0])}</b>${when}` : when);
    let h = one
      ? ''
      : s.data
          .map((d) => `<span><svg class="swl" width="32" height="8" aria-hidden="true"><path class="ln ${d.ink}${d.dash ? ' dash' : ''}" d="M0 4H32"/></svg>${d.name} <b>${show(d)}</b></span>`)
          .join('');
    if (g.lim && s.lines.length) {
      const v = [...new Set(s.lines.map((l) => l.v))].sort((a, b) => a - b).map((x) => minus(x));
      const said = /±|baseline|^\d/.test(g.lim)
        ? g.lim
        : id === 'ch_bap'
          ? 'reference range to ' + band('d_bap').good.toFixed(2)
          : g.lim + ' ' + (g.lim === 'reference range' ? v.join('–') : v.join(' and '));
      h += `<span><i class="sw lim"></i>${said}</span>`;
    }
    html(lg, h);
  }

  function lineGraph(id, el) {
    const s = read(id);
    const W = wide(el);
    const H = 190;
    if (!s || !s.data.some((d) => d.y.some(fin))) return blank(id, el);
    el.closest('.gc').classList.remove('hx-void');
    heads(id, el, s);
    const g = G[id];
    const base = { id, W, days: s.days };
    const body =
      g.split && s.data.length > 1
        ? plot({ ...base, H: H / 2 - 9, y0: 0, data: [s.data[0]], lines: s.lines, axis: false }) + plot({ ...base, H: H / 2 + 9, y0: H / 2 - 9, data: [s.data[1]], lines: [], axis: true })
        : plot({ ...base, H, y0: 0, data: s.data, lines: s.lines, axis: true });
    html(el, svg(W, H, body, titleOf(el)));
    seen[id] = { days: s.days, W, right: s.lines.some((l) => l.word) ? 88 : 0, data: s.data, plus: g.plus };
  }
  function blank(id, el) {
    delete seen[id];
    const card = el.closest('.gc');
    card.classList.add('hx-void');
    html(card.querySelector('.now'), '');
    html(card.querySelector('.lg'), '');
    html(el, `<p class="hx-none">${whyNone(id)}</p>`);
  }

  /** Bars: one for each day, month, range of values or day of the week. */
  function barGraph(id, el) {
    const c = chartOf(id);
    const g = G[id];
    const y = c ? c.data.datasets[0].data : [];
    if (!y.some((v) => fin(v))) return blank(id, el);
    const W = wide(el);
    const H = g.tall ? 230 : 190;
    const kind = g.bars;
    let lab = c.data.labels.map(String);
    let under = [];
    if (kind === 'day') {
      // A bar chart keeps no day numbers. The line of rMSSD stands on the same days, so its numbers serve.
      const twin = chartOf('ch_rmssd');
      lab = (twin && twin.options && twin.options.xDays) || [];
      if (lab.length !== y.length) return blank(id, el);
    }
    if (kind === 'month') lab = lab.map((x) => x.replace(/ (\d\d)$/, ' 20$1'));
    if (kind === 'weekday') under = weekdayCounts().map(String);
    const neg = Math.min(0, ...y.filter(fin));
    const top = Math.max(kind === 'weekday' ? 1e-9 : 1, ...y.filter(fin));
    const n = y.length;
    const X0 = 54;
    const x0 = kind === 'day' ? lab[0] : 0;
    const slots = kind === 'day' ? lab[n - 1] - lab[0] + 1 : n;
    const bw = (W - X0 - 12) / slots;
    const at = (i) => X0 + 1 + (kind === 'day' ? lab[i] - x0 : i) * bw;
    const base = H - (under.length ? 38 : 24);
    const Y = (v) => 16 + ((top - v) / (top - neg)) * (base - 16);
    let h = '';
    const zero = Y(0);
    for (const v of top < 5 && kind !== 'weekday' ? Array.from({ length: Math.floor(top) + 1 }, (_, i) => i) : steps(neg, top, 3))
      h += `<path d="M${X0} ${Y(v).toFixed(1)}H${W - 10}" opacity=".5"/><text x="${X0 - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${minus(v)}</text>`;
    if (!y.some((v) => fin(v) && v !== 0)) h += `<text x="${W / 2}" y="${H / 2 - 4}" text-anchor="middle">No such day in this time.</text>`;
    if (kind === 'day') {
      let holes = '';
      for (let i = y.findIndex(fin); i >= 0 && i < n; i++) {
        if (fin(y[i])) continue;
        let j = i;
        while (j < n && !fin(y[j])) j++;
        holes += P.hatchRect(id, at(i), j < n ? at(j) : W - 11, 16, base, j < n ? 'no measurement' : 'no value');
        i = j;
      }
      if (holes) h = P.hatchDef(id) + h + holes;
    }
    const each = Math.max(1, Math.ceil(n / (kind === 'month' ? (phone.matches ? 4 : 6) : kind === 'range' ? (phone.matches ? 5 : 7) : 7)));
    y.forEach((v, i) => {
      const x = at(i);
      if (fin(v)) {
        const a = Math.min(Y(v), zero);
        h += `<rect class="bar" rx="${kind === 'day' ? 0 : 3}" x="${x.toFixed(1)}" y="${a.toFixed(1)}" width="${Math.max(1, bw - (kind === 'day' ? Math.min(1.5, bw / 4) : 6)).toFixed(1)}" height="${Math.abs(Y(v) - zero).toFixed(1)}"/>`;
        if (kind === 'weekday') h += `<text x="${(x + (bw - 6) / 2).toFixed(1)}" y="${(a - 4).toFixed(1)}" text-anchor="middle">${nf(v, 1)}</text>`;
      }
      if (kind !== 'day' && i % each === 0) {
        const mid = kind === 'range' ? x : x + (bw - 6) / 2;
        h += `<text class="ax-d" x="${mid.toFixed(1)}" y="${H - (under.length ? 21 : 6)}" text-anchor="middle">${esc(lab[i])}</text>`;
        if (under.length) h += `<text class="ax-d2" x="${mid.toFixed(1)}" y="${H - 6}" text-anchor="middle">${under[i]}</text>`;
      }
    });
    if (kind === 'day')
      for (const d of dayStops(lab[0], lab[n - 1], phone.matches ? 4 : 5))
        h += `<text class="ax-d" x="${(X0 + 1 + (d - x0 + 0.5) * bw).toFixed(1)}" y="${H - 6}" text-anchor="${d === lab[0] ? 'start' : 'middle'}">${dayWord(d, lab[n - 1] - lab[0])}</text>`;
    html(el, svg(W, H, h, titleOf(el)));
    const card = el.closest('.gc');
    card.classList.remove('hx-void');
    html(card.querySelector('.lg'), '');
    const last = kind === 'day' ? y[n - 1] : null;
    html(card.querySelector('.now'), kind === 'day' ? `<b>${nf(last, 0)}</b><small>${dayFull(lab[n - 1])}</small>` : '');
    if (kind === 'day') seen[id] = { days: lab, W, right: 0, data: [{ y, dp: 0, name: '', ink: '' }] };
  }
  function weekdayCounts() {
    const key = $('wdMetric') ? $('wdMetric').value : '_rmssd';
    const c = Array(7).fill(0);
    for (const r of D.rows || []) if (typeof r[key] === 'number' && fin(r[key])) c[(r._date.getUTCDay() + 6) % 7]++;
    return c;
  }

  /** One dot for each measurement. The newest one has a ring. */
  function dotGraph(id, el) {
    const c = chartOf(id);
    const q = (c ? c.data.datasets[0].data : []).filter((p) => p && fin(p.x) && fin(p.y));
    if (!q.length) return blank(id, el);
    const g = G[id];
    const word = (s) => (s && s.selectedOptions && s.selectedOptions[0] ? s.selectedOptions[0].textContent : '');
    const [xl, yl] = g.dots || [word($('corrX')), word($('corrY'))];
    const W = wide(el);
    const H = g.tall ? 230 : 190;
    const range = (k) => {
      const l = q.reduce((a, p) => Math.min(a, p[k]), Infinity);
      const u = q.reduce((a, p) => Math.max(a, p[k]), -Infinity);
      const d = (u - l) * 0.06 || 0.5;
      return [l - d, u + d];
    };
    const [a, b] = range('x');
    const [lo, hi] = range('y');
    const X0 = 54;
    const X = (v) => X0 + ((v - a) / (b - a)) * (W - X0 - 14);
    const Y = (v) => 20 + ((hi - v) / (hi - lo)) * (H - 60);
    const end = q[q.length - 1];
    html(
      el,
      svg(
        W,
        H,
        `<text class="ax-u" x="4" y="13">${esc(yl)}</text><text class="ax-d" x="${W - 10}" y="${H - 3}" text-anchor="end">${esc(xl)}</text><path d="M${X0} ${H - 38}H${W - 10}M${X0} 18V${H - 38}"/>` +
          steps(lo, hi, 3)
            .map((v) => `<text x="${X0 - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${minus(v)}</text>`)
            .join('') +
          steps(a, b, 4)
            .map((v) => `<text class="ax-d" x="${X(v).toFixed(1)}" y="${H - 22}" text-anchor="middle">${minus(v)}</text>`)
            .join('') +
          q
            .map(
              (p) =>
                `<circle class="b dot" r="3" cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}"><title>${p.label ? esc(p.label) + ': ' : ''}${nf(p.x, g.dp[0])}, ${nf(p.y, g.dp[1])}</title></circle>`
            )
            .join('') +
          `<circle class="last" r="6" cx="${X(end.x).toFixed(1)}" cy="${Y(end.y).toFixed(1)}"/>`,
        titleOf(el)
      )
    );
    const card = el.closest('.gc');
    card.classList.remove('hx-void');
    html(card.querySelector('.lg'), '');
    html(card.querySelector('.now'), g.dots ? `<b>${nf(end.y, g.dp[1])}</b><small>at ${nf(end.x, g.dp[0])}</small>` : '');
  }

  function graph(el) {
    const id = el.dataset.for;
    const g = G[id];
    if (!g) return;
    if (g.bars) barGraph(id, el);
    else if ('dots' in g) dotGraph(id, el);
    else lineGraph(id, el);
  }
  /* The line of grades below a title uses the names of the registry. The page shows its own names. */
  const SERIES = { 'Stress 7d mean': '7-day mean', 'Stress 7d n': 'Days with a score' };
  const seriesNames = () =>
    doc.querySelectorAll('.chart-series-ev > span').forEach((el) => {
      const t = el.lastChild;
      if (t && Object.hasOwn(SERIES, t.nodeValue)) t.nodeValue = SERIES[t.nodeValue];
    });
  const graphs = (sel) => doc.querySelectorAll(sel || '.gr[data-for]').forEach(graph);

  /* The pointer reads one day of a graph. A day with two or more readings shows each one with its time. */
  function tipText(s, i, rows) {
    const say = (d, k) => (d.name ? d.name + ' ' : '') + (fin(d.y[k]) ? (s.plus ? signed(d.y[k], d.dp) : nf(d.y[k], d.dp)) : 'no value');
    const same = s.days.map((_, k) => k).filter((k) => s.days[k] === s.days[i]);
    /* The day axis also has a slot for each empty day, so a reading finds its row by the date. */
    const own = same.length > 1 && rows ? rows.filter((r) => dayOf(r) === s.days[i]) : [];
    const time = (k) => (own.length === same.length ? new Date(own[same.indexOf(k)]._date.getTime()).toISOString().slice(11, 16) + ' ' : '');
    return `<b>${dayFull(s.days[i])}</b>` + same.map((k) => s.data.map((d) => `<span>${time(k)}${say(d, k)}</span>`).join('')).join('');
  }
  let tip = null;
  function point(e) {
    const el = e.target.closest && e.target.closest('.gr[data-for]');
    const s = el && seen[el.dataset.for];
    const pic = s && el.querySelector('svg');
    if (!pic) {
      if (tip) tip.hidden = true;
      return;
    }
    const box = pic.getBoundingClientRect();
    const u = ((e.clientX - box.left) / box.width) * s.W;
    const n = s.days.length;
    const day = s.days[0] + ((u - 50) / (s.W - 62 - s.right)) * (s.days[n - 1] - s.days[0]);
    let i = 0;
    for (let k = 1; k < n; k++) if (Math.abs(s.days[k] - day) < Math.abs(s.days[i] - day)) i = k;
    if (!tip) {
      tip = doc.createElement('div');
      tip.className = 'hx-tip dx-screen';
      doc.body.appendChild(tip);
    }
    html(tip, tipText(s, i, el.dataset.for === 'ch_camq' ? D.camq : D.rows));
    tip.hidden = false;
    const w = tip.offsetWidth;
    tip.style.left = Math.max(6, Math.min(global.innerWidth - w - 6, e.clientX - w / 2)) + 'px';
    tip.style.top = Math.max(6, box.top - tip.offsetHeight - 4) + 'px';
  }

  /* ── The cards ──────────────────────────────────────────────────────────────────────────────── */
  function gradeOf(src) {
    if (src.startsWith('ch_')) return global.MetricRegistry.badge(global.HrvChartBadges.MAP[src]);
    if (src[0] === '=') return global.MetricRegistry.badge(src.slice(1));
    return global.evBadge(src);
  }
  const PROFILE_WORD = { age: 'age', sbp: 'blood pressure', dbp: 'blood pressure', weight: 'weight', height: 'height' };
  function vo2Why(r) {
    if (r._vo2Reason === 'no-hr') return 'no heart rate in this row';
    return r._vo2Reason ? 'your profile has no age' : '';
  }
  /* What an empty graph says: the cause in the row of the cards, when the row names one. */
  function whyNone(id) {
    const r = D.row;
    const why = !r ? '' : id === 'ch_vo2_delta' && !(D.profile.vo2gt > 0) ? NO_TEST : /^ch_vo2_/.test(id) ? vo2Why(r) : id === 'ch_bap' ? bapWhy(r) : '';
    return why ? 'No value: ' + why + '.' : 'No value in this time.';
  }
  function bapWhy(r) {
    const why = r._bapReason || '';
    if (why === 'no-hr') return 'no heart rate in this row';
    if (!why.startsWith('profile-population-default:')) return '';
    const w = [
      ...new Set(
        why
          .split(':')[1]
          .split('+')
          .map((k) => PROFILE_WORD[k] || k)
      )
    ];
    return 'your profile has no ' + (w.length > 1 ? w.slice(0, -1).join(', ') + ' or ' + w[w.length - 1] : w[0]);
  }
  /* These fields need a Welltory score of their own row. A file of another Tepna app holds none. */
  const SCORE = /^(_stress|_energy|_coherence|_hrv|d_efc|d_sfd|d_focus_eff|d_se_div|d_ans_load|d_coh_energy|d_abs|d_welfare)$/;
  function absent(r, field, opt) {
    const own = opt.why ? opt.why(r) : '';
    if (own) return own;
    if (r._valueReason) return SCORE.test(field) && r._upReason !== 'no-upstream-export' ? 'no Welltory score in this file' : 'refused: ' + global.hrvReasonWords(r._valueReason);
    if (/^_(stress|energy|coherence|hrv)$/.test(field)) return 'no score in this row';
    return 'not enough data in this row';
  }
  /* The five values that no row field holds. Each one is read from what the page already shows. */
  function valueOf(field, r) {
    if (field[0] !== '$') return r[field];
    const p = r.profile;
    const last = (id) => {
      const s = read(id);
      return s && s.data[0] ? s.data[0].y[s.data[0].y.length - 1] : null;
    };
    if (field === '$camq') return last('ch_camq');
    if (field === '$mod') return r.d_vo2_base > 0 && fin(r.d_vo2_hrv) ? (r.d_vo2_hrv / r.d_vo2_base - 1) * 100 : null;
    /* A default of the population is not a value of this person, so its card shows the absence. */
    if (field === '$bmi') return p.bmiKnown ? p.weight / (p.height / 100) ** 2 : null;
    if (field === '$map') return p.mapKnown ? p.dbp + (p.sbp - p.dbp) / 3 : null;
    const s = read('ch_hile');
    const v = s ? s.data[0].y.filter(fin) : [];
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  }
  function change(k, r, prev) {
    const [, , , f, dp, unit, , opt] = CARDS[k];
    if (!opt || !opt.delta || !prev) return '';
    if (opt.kind) {
      const d = global.hrvKindDelta(r, prev, f);
      if (d.noDelta) return ', ' + d.noDelta;
      return d.delta == null ? '' : `, ${signed(Number(d.delta), 1)}${unit ? ' ' + unit : ''} from the row before`;
    }
    return fin(r[f]) && fin(prev[f]) ? `, ${signed(r[f] - prev[f], dp)}${unit ? ' ' + unit : ''} from the row before` : '';
  }
  function card(k, r, prev, spark) {
    const [icon, name, src, f, dp, unit, note, opt = {}] = CARDS[k];
    const v = valueOf(f, r);
    const has = fin(v);
    const shown = !has ? '—' : k === 'otr' && r.d_otr_sat ? '500+' : opt.plus ? signed(v, dp) : nf(v, dp);
    const sub = (has ? note(r) + change(k, r, prev) : absent(r, f, opt)).replace(/^, /, '');
    const line = spark ? P.sparkline((D.rows || []).map((q) => ({ x: Math.floor(q._date.getTime() / DAY), y: fin(q[f]) ? q[f] : null }))) : '';
    return `<div class="ov-tile" data-find="${esc((name + ' ' + src + ' ' + (OLD[k] || '')).toLowerCase())}"><div class="ov-ti">${P.icon(icon)}</div><div class="ov-tb"><div class="ov-tl">${name}${gradeOf(src)}</div><div class="ov-tv">${shown}${has && unit ? `<small>${unit === 'days' && v === 1 ? 'day' : unit}</small>` : ''}</div><div class="ov-ts">${sub}</div></div>${line}</div>`;
  }
  function patternCards() {
    const key = $('histMetric') ? $('histMetric').value : '_rmssd';
    const label = global._patLabel(key);
    const unit = global._patUnit(key);
    const v = global._patVals(D.rows || [], key);
    const mark = global.evBadge(label);
    const short = esc(global._patShort(key));
    const dp = v.length && v.reduce((a, b) => Math.max(a, Math.abs(b)), 0) < 10 ? 2 : 1;
    const one = (icon, name, m, val, u, sub) =>
      `<div class="ov-tile"><div class="ov-ti">${P.icon(icon)}</div><div class="ov-tb"><div class="ov-tl">${name}${m}</div><div class="ov-tv">${val}${u && val !== '—' ? `<small>${u}</small>` : ''}</div><div class="ov-ts">${sub}</div></div></div>`;
    const kx = $('corrX') ? $('corrX').value : '_rmssd';
    const ky = $('corrY') ? $('corrY').value : '_sdnn';
    const pair = (D.rows || []).filter((r) => fin(r[kx]) && fin(r[ky]));
    const res = global._patPearson(
      pair.map((r) => r[kx]),
      pair.map((r) => r[ky])
    );
    return (
      one('list', 'Measurements', global.MetricRegistry.badge('measured'), v.length, '', 'with a value of ' + short) +
      one('bars', short + ', median', mark, nf(global._patMedian(v), dp), unit, '') +
      one('bars', short + ', mean', mark, nf(global._patMean(v), dp), unit, '') +
      one('wave', short + ', spread', mark, nf(global._patStd(v), dp), unit, 'one standard deviation') +
      one(
        'link',
        esc(global._patShort(kx)) + ' against ' + esc(global._patShort(ky)),
        global.MetricRegistry.badge('emerging'),
        nf(res.r, 2),
        '',
        'Pearson r, ' + (fin(res.n) ? res.n + ' measurements' : 'no count')
      )
    );
  }

  /* ── The Measurement Summary: five numbers with a published range, by fixed rules ─────────────── */
  const RANGE = [
    ['rMSSD', 'rMSSD', '_rmssd', 1, 'ms', (v) => v >= band('_rmssd').good, 'range from 35 ms', (v) => v < band('_rmssd').warn],
    ['SDNN', 'SDNN', '_sdnn', 1, 'ms', (v) => v >= band('_sdnn').good, 'range from 60 ms', (v) => v < band('_sdnn').warn],
    ['LF/HF', 'LF/HF', 'd_lfhf', 2, '', (v) => v > band('d_lfhf').lo && v < band('d_lfhf').hi, 'range 0.4–2.5', () => false],
    ['Baevsky stress index', 'Baevsky SI', 'd_si', 0, '', (v) => v < band('d_si').good, 'range below 150', (v) => v >= band('d_si').warn],
    ['Baevsky adaptation potential', 'BAP (full)', 'd_bap', 2, '', (v) => v <= band('d_bap').good, 'range to 2.10', (v) => v > band('d_bap').warn]
  ];
  function summary(r) {
    const box = $('hxSummary');
    if (!box) return;
    const used = RANGE.filter((x) => fin(r[x[2]]) && !(x[2] === 'd_lfhf' && r.d_all_night));
    const line = ([n, src, f, d, u, , w, far]) =>
      `<div class="row"><span>${n} ${global.evBadge(src)}<small>${far(r[f]) ? 'far outside, ' : ''}${w}</small></span><b>${nf(r[f], d)}${u ? ' ' + u : ''}</b></div>`;
    const part = (a) => a.map(line).join('') || '<p>No number.</p>';
    const out = [`<p>The numbers are from the row of ${esc(global.hrvRowWhen(r))}. ${cover()}.</p>`];
    if (r.d_all_night && fin(r.d_lfhf)) out.push('<p>LF/HF is from a whole night: the morning range does not apply.</p>');
    const gone = RANGE.filter((x) => !fin(r[x[2]]) && x[2] !== 'd_bap').map((x) => x[0]);
    if (gone.length) out.push(`<p>No value in this row: ${gone.join(', ')}.</p>`);
    if (!fin(r.d_bap)) out.push(`<p>Baevsky adaptation potential has no value: ${bapWhy(r) || 'not enough data in this row'}.</p>`);
    const bare = global.hrvUnexaminedRows(D.all);
    if (bare) out.push(`<p>For ${bare} of ${D.all.length} rows, no file says if the clock of the device made a step. HRVDex cannot tell.</p>`);
    out.push('<p>The other limits on these pages are app limits, and this summary does not use them. The ranges do not use your age or sex.</p>');
    html(
      box,
      `<div class="sumbox"><div><h4>In the reference range</h4>${part(used.filter((x) => x[5](r[x[2]])))}</div><div><h4>Outside the reference range</h4>${part(used.filter((x) => !x[5](r[x[2]])))}</div><div><h4>Limits of these days</h4>${out.join('')}</div></div>`
    );
  }
  const dayOf = (r) => Math.floor(r._date.getTime() / DAY);
  /* A refused row keeps its date and loses its values, so it does not count as a day with a value. */
  const holds = (r) => ['_hrv', '_rmssd', '_sdnn', '_hr', '_stress', '_energy', '_coherence'].some((k) => fin(r[k]));
  function cover() {
    const q = D.rows || [];
    if (!q.length) return '';
    const all = dayOf(q[q.length - 1]) - dayOf(q[0]) + 1;
    const has = new Set(q.filter(holds).map(dayOf)).size;
    const no = q.filter((r) => r._valueReason).length;
    return `${has} of ${all} ${all === 1 ? 'day has' : 'days have'} a value${no ? ` · ${no} refused` : ''}`;
  }

  /* ── The matrix ─────────────────────────────────────────────────────────────────────────────── */
  const MX = { _hr: 'HR', _energy: 'Energy', d_si: 'SI', d_cvi: 'Vagal', d_csi: 'Symp.', d_ans_load: 'Load', d_vo2_hrv: 'VO₂max' };
  function matrix() {
    const el = $('corrHeatmap');
    if (!el || !D.rows || !D.rows.length) return;
    const keys = global.HEATMAP_METRICS;
    const short = (k) => global._patShort(k);
    const name = (k) => esc(short(k));
    const col = keys.map((k) => D.rows.map((r) => r[k]));
    let few = Infinity;
    let none = 0;
    const body = keys
      .map(
        (a, i) =>
          `<tr><th>${name(a)} ${global.evBadge(global._patLabel(a))}</th>` +
          keys
            .map((b, j) => {
              if (i === j) return '<td></td>';
              const p = global._patPearson(col[i], col[j]);
              if (!fin(p.r)) none += 0.5;
              else if (p.n < few) few = p.n;
              const tint = fin(p.r) ? ` style="background:color-mix(in srgb,var(${p.r < 0 ? '--amber,#FFB84D' : '--blue'}) ${Math.round(Math.abs(p.r) * 42)}%,transparent)"` : '';
              return `<td title="${name(a)} and ${name(b)}: r ${nf(p.r, 2)}, ${fin(p.n) ? p.n : 'no'} measurements"${tint}>${nf(p.r, 2)}</td>`;
            })
            .join('') +
          '</tr>'
      )
      .join('');
    html(
      el,
      `<div class="ox"><table class="heat mx"><thead><tr><th></th>${keys.map((k) => `<th><span class="wide-n">${name(k)}<br>${global.evBadge(global._patLabel(k))}</span><span class="short-n">${MX[k] || name(k)}</span></th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`
    );
    const n = $('hxPairs');
    if (n) n.textContent = (few < Infinity ? `The smallest count behind a value is ${few}.` : '') + (none ? ` ${none} ${none === 1 ? 'pair has' : 'pairs have'} no value.` : '');
  }

  /* ── Draw, clear, find, state ───────────────────────────────────────────────────────────────── */
  function tiles(only) {
    const r = Object.assign({}, D.row, { profile: D.profile });
    for (const [k, list] of Object.entries(PAGE_CARDS)) {
      if (only && only !== k) continue;
      const el = doc.querySelector(`.ov-tiles[data-t="${k}"]`);
      if (el)
        html(
          el,
          list
            .split(' ')
            .map((c) => card(c, r, D.prev, k === 'numbers'))
            .join('')
        );
    }
    const p = doc.querySelector('.ov-tiles[data-t="pat"]');
    if (p) html(p, patternCards());
  }
  function patterns() {
    graphs('.gr[data-for="ch_hist"], .gr[data-for="ch_corr"], .gr[data-for="ch_weekday"]');
    const p = doc.querySelector('.ov-tiles[data-t="pat"]');
    if (p) html(p, patternCards());
  }
  /* The cause of an empty view stands on each page, because each page is empty then. */
  function scope(why) {
    const el = $('hxScope');
    if (!el) return;
    el.textContent = why || '';
    el.hidden = !why;
    doc.body.classList.toggle('hx-noscope', !!why);
  }
  function draw(ctx) {
    scope('');
    const k = ctx.kpiRows;
    D = Object.assign({}, ctx, { row: global.hrvCardRow(k[k.length - 1]), prev: k.length > 1 ? global.hrvCardRow(k[k.length - 2]) : null, profile: ctx.profile || {} });
    const p = D.profile;
    D.profile = Object.assign({}, p, { bmiKnown: p.weightKnown === true && p.heightKnown === true, mapKnown: p.sbpKnown === true && p.dbpKnown === true });
    tiles();
    graphs();
    seriesNames();
    matrix();
    summary(Object.assign({}, D.row, { profile: D.profile }));
    const q = D.rows;
    const put = (id, t) => {
      const el = $(id);
      if (el) el.textContent = t;
    };
    const a = global.hrvRowDay(q[0]);
    const b = global.hrvRowDay(q[q.length - 1]);
    /* The cards show the newest row. When the node refused that row, one sentence above them says so. */
    const no = $('hxRefused');
    if (no) {
      no.hidden = !D.row._valueReason || D.row._hrv != null;
      html(no, no.hidden ? '' : global.hrvHeroNote(D.row._hrv, D.row._valueReason));
    }
    const need = $('hxNeed');
    if (need) need.hidden = !(D.row._vo2Reason && D.row._vo2Reason !== 'no-hr') && !/^profile-/.test(D.row._bapReason || '') && D.profile.bmiKnown && D.profile.mapKnown;
    put('hxSpan', a === b ? a : a + ' – ' + b);
    put('hxNew', 'cards: ' + global.hrvRowWhen(D.row));
    put('hxCover', cover());
    find();
    state();
  }
  /* An empty view, a new file or a closed review leaves no number of the last recording on a page. */
  function clear(why) {
    D = {};
    for (const k of Object.keys(seen)) delete seen[k];
    const no = $('hxRefused');
    if (no) no.hidden = true;
    doc.querySelectorAll('.ov-tiles[data-t]').forEach((el) => {
      html(el, '');
    });
    doc.querySelectorAll('.gr[data-for]').forEach((el) => blank(el.dataset.for, el));
    for (const id of ['hxSummary', 'corrHeatmap', 'hxPairs', 'hxSpan', 'hxNew', 'hxCover']) if ($(id)) $(id).textContent = '';
    scope(why);
    state();
  }
  function find() {
    const box = $('hxFind');
    const page = doc.querySelector('.ov-tiles[data-t="numbers"]');
    if (!box || !page) return;
    const q = box.value.trim().toLowerCase();
    let n = 0;
    for (const t of page.children) {
      t.hidden = !!q && !t.dataset.find.includes(q);
      if (!t.hidden) n++;
    }
    const none = $('hxFindNone');
    if (none) none.hidden = n > 0 || !page.children.length;
  }

  const body = doc.body;
  const bar = $('exportBar');
  function state() {
    // the load panel alone sets `is-loading`: the bar stays for a moment after the last figure
    const card = $('hrvReviewCard');
    const open = !!(card && card.childNodes.length && card.style.display !== 'none');
    body.classList.toggle('has-data', (!!bar && bar.classList.contains('show')) || open);
    // An opened export has no recording behind it, so the blocks of a recording do not show.
    body.classList.toggle('hx-review', open);
    /* The menu and the paper name made-up data. One made-up file is enough, and the mark goes when the last one goes. */
    const rows = (window.HRVDex && window.HRVDex.allRows) || [];
    body.dataset.source = rows.some((r) => r._synthetic === true) ? 'synthetic' : '';
  }
  /* Core: the first six graphs of a page. Advanced: all graphs. Research: the method text stands open. */
  function method() {
    const open = body.dataset.mode === 'research';
    doc.querySelectorAll('.gc details.how').forEach((d) => {
      d.open = open;
    });
  }

  const watch = new MutationObserver(state);
  if (bar) watch.observe(bar, { attributes: true, attributeFilter: ['class', 'style'] });
  if (doc.querySelector('main')) watch.observe(doc.querySelector('main'), { childList: true });
  new MutationObserver(method).observe(body, { attributes: true, attributeFilter: ['data-mode'] });
  phone.addEventListener('change', () => D.rows && graphs());
  doc.addEventListener('pointermove', point, { passive: true });
  doc.addEventListener('change', (e) => {
    // The select changes the canvas first. The picture reads the canvas after it.
    if (/^(histMetric|corrX|corrY|wdMetric)$/.test(e.target.id)) setTimeout(patterns, 0);
  });
  if ($('hxFind')) $('hxFind').addEventListener('input', find);
  method();
  state();
  global.HrvLook = { draw, clear, state, tipText, dayStops, CARDS, PAGE_CARDS, GRAPHS: G };
})(typeof window !== 'undefined' ? window : this);
