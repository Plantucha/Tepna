/* ════ HRVDex · Chart-card evidence badges (hrvdex-chartbadges.js) ──────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Adds the canonical evidence disc (MetricRegistry.badge → .ev.ev-<tier>) to
   every Overview/tab graph card, so each chart carries the same trust marker
   the metrics table already shows. Shape = trust, never hue (CLAUDE.md).

   Grades are sourced from HRV_REGISTRY where a chart maps to a registered
   metric (validated/emerging/experimental/heuristic); derived single-domain
   transforms grade `emerging`, multi-signal HRVDex scores grade `experimental`,
   and population projections (ANS age, VO₂max, BP/MAP, HTN pattern) grade
   `heuristic`. Pure DOM, no deps beyond metric-registry.js. 100% local.
   Load AFTER hrvdex-app.js.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  /* canvas id → evidence tier. Keep in sync with HRV_REGISTRY tiers; derived /
   composite / projection charts graded by the rules in the header. */
  var CHART_EV = {
    /* ── Overview ── */
    ch_rmssd: 'validated',
    ch_hrv_sdnn: 'experimental',
    ch_sns_psns: 'experimental',
    ch_ov_lfhf: 'validated',
    ch_ov_si: 'validated',
    ch_ov_vei: 'emerging',
    ch_ov_dfa: 'heuristic',
    /* ABSENCE-SURVEY 2026-11-28 F1: the overview twin of ch_ov_dfa. It shipped with no disc
       because the key was missing, not because anyone left it ungraded. */
    ch_ov_dfa2: 'heuristic',
    /* ch_ov_age (ANS age) + ch_ov_map (HRV→MAP) REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴) */
    /* ── Time domain ── */
    ch_stressEnergy: 'experimental',
    ch_si: 'validated',
    ch_cv: 'validated',
    ch_rmssd_sdnn: 'emerging',
    ch_mxdmn_meanrr: 'emerging',
    ch_se_div: 'experimental',
    ch_lnrmssd: 'validated',
    /* ── Frequency domain ── */
    ch_lfhf: 'validated',
    ch_lfhf_nu: 'validated',
    ch_vlf_pct: 'validated' /* = REGISTRY.vlfPct, measured 2026-12-06 */,
    ch_svi: 'emerging',
    ch_spectral_ent: 'emerging',
    ch_lfhf_total: 'emerging',
    /* ── Composite scores (HRVDex-derived) ── */
    ch_ans_load: 'experimental',
    ch_coh_energy: 'experimental',
    ch_pti: 'experimental',
    ch_incoherent_stress: 'experimental',
    ch_vei: 'emerging',
    ch_sdi: 'experimental',
    /* ── Rolling ── */
    ch_ari: 'experimental',
    ch_sdnn_z: 'emerging',
    ch_rmssd_rolling: 'validated',
    ch_stress_auc: 'experimental',
    ch_rmssd_cv: 'emerging',
    ch_stress_ac: 'experimental',
    ch_hrv_momentum: 'emerging',
    ch_welfare: 'heuristic' /* = REGISTRY.welfare */,
    ch_recovery_debt: 'experimental',
    ch_rmssd_reactivity: 'emerging',
    /* ── Clinical ── */
    ch_bap: 'heuristic',
    ch_ortho: 'experimental',
    ch_pnn50_slope: 'emerging',
    ch_hile: 'experimental',
    ch_camq: 'experimental',
    /* ch_htn_pattern (HRV→HTN-risk) + ch_map_est (HRV→MAP) REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴) */
    /* ── Poincaré & Toichi ── */
    ch_sd1_sd2: 'validated',
    ch_sd1sd2_ratio: 'validated',
    ch_cvi: 'validated',
    ch_csi: 'validated',
    ch_cvi_csi_scatter: 'validated',
    ch_dfa_plaw: 'heuristic' /* the lower grade of its two series */,
    ch_vlf_hf_sai: 'emerging',
    ch_cai: 'emerging' /* ch_auto_age REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴) */,
    /* ── Cognitive & resilience ── */
    ch_efc: 'heuristic' /* = REGISTRY.efc */,
    ch_crs: 'heuristic' /* = REGISTRY.crs */,
    ch_abs: 'experimental',
    ch_sfd: 'experimental',
    ch_focus_eff: 'experimental',
    ch_pns_eff: 'experimental',
    ch_otr: 'heuristic' /* = REGISTRY.otr */,
    ch_rmssd_circ: 'emerging',
    ch_rsa_nn50: 'emerging',
    /* ── VO₂max (population projection) ── */
    ch_vo2_trend: 'heuristic',
    ch_vo2_delta: 'heuristic',
    ch_vo2_hr_scatter: 'heuristic',
    ch_vo2_rmssd_mod: 'heuristic'
    /* BP charts (ch_sbp_ / ch_bp_ families) REMOVED 2026-06-21 (external-review WP-A). */
  };

  /* ── INTENTIONALLY UNGRADED ──────────────────────────────────────────────
     An id named HERE is a DECLARED exclusion — a user-selected explorer with no
     single graded metric behind it. Any other id that reaches decorate() without
     a CHART_EV tier is a MISS, and the decorator names it once. Before this map a
     forgotten key and a decision were the same absence: ch_ov_dfa2, the overview
     twin of the graded ch_ov_dfa, shipped with no disc, no caption and no line to
     read (ABSENCE-SURVEY 2026-11-28 F1). Adding an id to this map is the only way
     to silence the report. corrHeatmap is a div, so it never reaches decorate();
     it is listed because the header above names it and a reader looks here. */
  var UNGRADED = {
    ch_corr: 'user-selected correlation explorer',
    ch_hist: 'user-selected histogram explorer',
    ch_weekday: 'user-selected weekday explorer',
    corrHeatmap: 'user-selected correlation heatmap (a div, never decorated)'
  };

  /* ── canvas id → THE REGISTRY METRIC ids THE CARD ACTUALLY DRAWS ─────────────
     CLAUDE.md §🎫: a tier is a node fact, and `hrvdex-registry.js` holds it. The map
     above states a tier in its own words, so the two drifted: measured 2026-12-06 over
     the 61 chart calls in `hrvdex-render.js`, 25 draw at least one series the registry
     grades, 19 agreed and 6 did not. `ch_efc`, `ch_crs`, `ch_otr` and `ch_welfare` each
     drew ONE heuristic metric under an experimental disc, so the card over-claimed;
     `ch_vlf_pct` drew a validated metric under an emerging one. The cause is the rule in
     this file's own header, which grades a multi-signal score `experimental` — correct for
     a card that maps to no registered metric, and wrong for these, which map to one.
     So the tier is now READ from the registry at decorate time, and `CHART_EV` is the
     projection that the `hrvdex · chartbadges · tier parity` group holds equal to it.
     An entry here is a list, because 4 of the 25 cards draw more than one graded series.
     The card itself then states the WEAKEST tier of its series, which can never
     over-claim, and a card whose series do NOT share one tier also gets a disc per
     series — §🎫 badge the series, not the caption. Only `ch_hrv_sdnn` is such a card
     today (experimental `hrvScore` beside validated `sdnn`).
     A label that resolves to no registry entry claims nothing and is not listed: a
     threshold line (`Zero`, `Good (40)`, `Saturated (500)`) is not a measurement. */
  var CHART_METRIC = {
    ch_stressEnergy: ['stress', 'energy'],
    ch_hrv_sdnn: ['hrvScore', 'sdnn'],
    ch_rmssd: ['rmssd', 'lnRMSSD'],
    ch_sns_psns: ['coherence'],
    ch_ov_lfhf: ['lfhf'],
    ch_ov_si: ['si'],
    ch_si: ['si'],
    ch_lnrmssd: ['lnRMSSD'],
    ch_lfhf: ['lfhf'],
    ch_lfhf_nu: ['hfnu', 'lfnu'],
    ch_rmssd_sdnn: ['rmssdSdnn'],
    ch_vlf_hf_sai: ['vlfHf'],
    ch_rsa_nn50: ['rsaProxy'],
    ch_vlf_pct: ['vlfPct'],
    ch_spectral_ent: ['spectralEnt'],
    ch_ari: ['recovIndex'],
    ch_sdnn_z: ['sdnnZ'],
    ch_sd1_sd2: ['sd1', 'sd2'],
    ch_sd1sd2_ratio: ['sd1sd2'],
    ch_efc: ['efc'],
    ch_crs: ['crs'],
    ch_abs: ['abs'],
    ch_focus_eff: ['focusEff'],
    ch_pns_eff: ['pnsEff'],
    ch_otr: ['otr'],
    ch_vo2_trend: ['vo2'],
    ch_ortho: ['ortho'],
    ch_welfare: ['welfare']
  };

  /* Ladder ranks 0→4 (CLAUDE.md §🎫). The WEAKEST tier of a card's series is the one with
     the HIGHEST rank, so a card never states more trust than its weakest series earns. */
  var RANK = { measured: 0, validated: 1, emerging: 2, experimental: 3, heuristic: 4 };

  function regEntry(metric) {
    var R = global.HrvRegistry;
    var reg = R && R.REGISTRY ? R.REGISTRY[metric] : null;
    return reg && RANK[reg.evidence] != null ? reg : null;
  }

  /* `{ tiers, entries }` for a declared card, or null when the registry cannot answer for
     EVERY metric the card draws. A partial answer is refused on purpose: a card that drew
     a disc for the series the registry still knows would state a tier for the others too. */
  function fromRegistry(id) {
    var metrics = CHART_METRIC[id];
    if (!metrics) return null;
    var entries = [];
    for (var i = 0; i < metrics.length; i++) {
      var reg = regEntry(metrics[i]);
      if (!reg) return null;
      entries.push({ metric: metrics[i], reg: reg });
    }
    return entries;
  }

  function weakest(entries) {
    var tier = entries[0].reg.evidence;
    for (var i = 1; i < entries.length; i++) if (RANK[entries[i].reg.evidence] > RANK[tier]) tier = entries[i].reg.evidence;
    return tier;
  }

  function spansTiers(entries) {
    for (var i = 1; i < entries.length; i++) if (entries[i].reg.evidence !== entries[0].reg.evidence) return true;
    return false;
  }

  var CITE = {
    validated: 'Established HRV measure',
    emerging: 'Published, less standardized / device-dependent',
    experimental: 'HRVDex-derived score \u2014 not externally validated',
    heuristic: 'No validated formula, or a population-norm projection \u2014 directional only'
  };

  function injectCss() {
    if (!global.document || global.document.getElementById('hrv-chartbadge-css')) return;
    var s = global.document.createElement('style');
    s.id = 'hrv-chartbadge-css';
    /* disc base styles come from metric-registry.js; this only places the disc
     inline IMMEDIATELY BEFORE the chart-card title (never over the canvas) —
     CLAUDE.md coverage mandate: inline .ev sits before the label. */
    s.textContent =
      '.chart-card > h4 > .ev{position:static;margin-right:7px;vertical-align:middle;opacity:.8;}' +
      '.chart-card:hover > h4 > .ev{opacity:1;}' +
      /* the per-series line of a card whose series do NOT share one tier. Placement only:
         the disc itself is `MetricRegistry.badge()`, and no rule here draws one. */
      '.chart-card > .chart-series-ev{display:flex;flex-wrap:wrap;gap:4px 14px;margin:-2px 0 6px;font-size:10px;line-height:1.5;opacity:.85;}' +
      '.chart-card > .chart-series-ev > span{display:inline-flex;align-items:center;gap:5px;}' +
      '.chart-card > .chart-series-ev .ev{position:static;vertical-align:middle;}';
    (global.document.head || global.document.documentElement).appendChild(s);
  }

  /* ∅ ONE LINE PER UNMAPPED ID, never one per card: a page rebuild re-runs decorate(), and a
     repeated line would bury the first. The message quotes the canvas id AND the card title,
     because the id alone does not say which card the reader is looking at. */
  var reported = Object.create(null);
  function reportUnmapped(id, h4) {
    if (reported[id]) return;
    reported[id] = 1;
    if (typeof console === 'undefined' || !console || typeof console.warn !== 'function') return;
    var title = String((h4 && h4.textContent) || '')
      .replace(/\s+/g, ' ')
      .trim();
    console.warn('[HrvChartBadges] canvas "' + id + '" on the card "' + title + '" has no CHART_EV tier and no UNGRADED entry \u2014 it renders with no evidence disc');
  }

  /* ∅ A CARD WHOSE TITLE IS NOT A DIRECT CHILD took the same exit as a card already badged (BD-1,
     board finding 323). One guard answered two questions, and the second case is a real miss that
     `reportUnmapped` could not state, because that line needs the `h4` it did not find. */
  function reportNoTitle(id) {
    var key = 'no-title:' + id;
    if (reported[key]) return;
    reported[key] = 1;
    if (typeof console === 'undefined' || !console || typeof console.warn !== 'function') return;
    console.warn('[HrvChartBadges] the card holding canvas "' + id + '" carries no direct-child h4, so no disc could be placed on it \u2014 it renders with no evidence disc');
  }

  /* ∅ AN ABSENT ENGINE DREW EVERY CARD BARE, IN SILENCE. `decorate` is the only surface that puts a
     disc on a chart card, so one early return left a full page of series with no tier and no line
     to read. The words go on the card itself, in the form `integrator-render.js:1511` uses for a
     slot that carries no disc, and the console states the count once. */
  /* ∅ A DECLARED CARD THE REGISTRY CANNOT ANSWER FOR. `CHART_METRIC` names the metric ids a card
     draws, so a renamed or retired id would silently send the card back to `CHART_EV` — the very
     map that drifted. The fallback still draws a disc, because a card with none is the worse
     failure, and this line says which card stopped reading the registry. */
  function reportNoRegistry(id) {
    var key = 'no-registry:' + id;
    if (reported[key]) return;
    reported[key] = 1;
    if (typeof console === 'undefined' || !console || typeof console.warn !== 'function') return;
    console.warn(
      '[HrvChartBadges] hrvdex-registry.js answers for no metric of canvas "' +
        id +
        '" (' +
        (CHART_METRIC[id] || []).join(', ') +
        '), so its disc falls back to the CHART_EV tier "' +
        CHART_EV[id] +
        '"'
    );
  }

  /* §🎫 BADGE THE SERIES, NOT THE CAPTION. A canvas cannot hold a disc, and chart.js draws its
     legend inside the canvas, so the per-series tiers go in a DOM line under the title. Each disc
     is `MetricRegistry.badge()` and each label is the registry's own, so the row states nothing
     this file decides. The card title keeps the weakest tier of the series. */
  function seriesRow(MR, card, h4, entries) {
    if (card.querySelector && card.querySelector('.chart-series-ev')) return;
    var html = '';
    for (var i = 0; i < entries.length; i++) {
      var reg = entries[i].reg;
      html += '<span>' + MR.badge(reg.evidence, reg.cite || CITE[reg.evidence] || '') + String(reg.label || entries[i].metric) + '</span>';
    }
    h4.insertAdjacentHTML('afterend', '<div class="chart-series-ev">' + html + '</div>');
  }

  var NO_ENGINE = '<span class="ev-none" title="The evidence engine did not load, so the series on this card carry no tier.">tier not stated</span> ';
  function reportNoEngine(n) {
    if (reported['no-engine']) return;
    reported['no-engine'] = 1;
    if (typeof console === 'undefined' || !console || typeof console.warn !== 'function') return;
    console.warn('[HrvChartBadges] metric-registry.js did not load, so ' + n + ' chart card(s) carry no evidence disc');
  }

  function decorate() {
    var MR = global.MetricRegistry,
      doc = global.document;
    if (!doc) return;
    if (MR) injectCss();
    var cards = doc.querySelectorAll('.chart-card');
    if (!MR) reportNoEngine(cards.length);
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var h4 = card.querySelector(':scope > h4');
      var cv = card.querySelector('canvas');
      var id = cv && cv.id ? cv.id : '';
      if (h4 && (h4.querySelector('.ev') || h4.querySelector('.ev-none'))) continue; // already stated
      if (!h4) {
        if (id && !UNGRADED[id]) reportNoTitle(id);
        continue;
      }
      if (!MR) {
        h4.insertAdjacentHTML('afterbegin', NO_ENGINE);
        continue;
      }
      var entries = fromRegistry(id);
      if (!entries && CHART_METRIC[id]) reportNoRegistry(id);
      var tier = entries ? weakest(entries) : CHART_EV[id];
      if (!tier) {
        if (id && !UNGRADED[id]) reportUnmapped(id, h4);
        continue;
      }
      /* One metric ⇒ its OWN citation, which names the measure; several ⇒ the tier's words,
         because no one metric's citation describes the card. */
      var cite = entries && entries.length === 1 ? entries[0].reg.cite || CITE[tier] || '' : CITE[tier] || '';
      h4.insertAdjacentHTML('afterbegin', MR.badge(tier, cite) + ' ');
      if (entries && spansTiers(entries)) seriesRow(MR, card, h4, entries);
    }
  }

  function run() {
    /* A realm with no DOM reads this file for its MAPS alone (the `tier parity` test group), and
       `decorate` already refuses without a document. This line read `readyState` off it first, so
       the module threw at evaluation and the maps never arrived. */
    if (!global.document) return;
    if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', decorate, { once: true });
    else decorate();
    // re-assert once more after first paint in case a late script rebuilds a header
    if (global.requestAnimationFrame) global.requestAnimationFrame(decorate);
  }
  run();

  global.HrvChartBadges = { decorate: decorate, MAP: CHART_EV, UNGRADED: UNGRADED, METRIC: CHART_METRIC, RANK: RANK };
})(typeof window !== 'undefined' ? window : this);
