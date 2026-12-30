/* ════ HRVDex · RENDER & CHARTS (hrvdex-render.js) ───────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   All DOM/chart rendering: status, window/tab/mode controls, readiness
   hero, KPIs, alerts, every chart builder, distributions & patterns, the
   metrics table, and the cardiovascular-research panel. Charts use the
   first-party canvas renderer hrvdex-chart.js (window.Chart) — no third-party
   charting library (see THIRD-PARTY.md). The Chart-compatible API is unchanged.
   Plain global script — shares page scope with the other hrvdex-*.js files,
   exactly as in the original single-script monolith. No behavior change.
   Load order: hrvdex-dsp → hrvdex-render → hrvdex-profile → hrvdex-app.
   ════════════════════════════════════════════════════════════════════════ */
// ESM-MIGRATION Phase 4: explicit DSP-helper imports — destructured from the namespace's
// _bare surface (the app shell sets __DEX_NAMESPACED__, so the bare-global spray no longer
// runs on this page; every DSP helper this module uses is named here, import-style).
const { smooth, getFilteredRows, computeCAMQ, camqSympMeasured, camqParaCount, _hrvUpdateExportHint, _hrvIsAllNight, _hrvStatKind } = window.HRVDex._bare;

// ── evidence badge hook (System-Cohesion) — resolves a badge from a rendered
// label via HrvRegistry (hrvdex-registry.js). Zero-touch; safe no-op if the
// registry is unloaded. Plain global, shared page scope.
function evBadge(label, fallback) {
  try {
    return (window.HrvRegistry && window.HrvRegistry.badgeForLabel(label, fallback !== false)) || '';
  } catch {
    return '';
  }
}

/* ===== STATUS ===== */
function setStatus(msg) {
  const sb = document.getElementById('statusBar');
  sb.classList.add('show');
  /* THE MESSAGE CARRIES A CAPTURE FILENAME, so it is TEXT and never markup. `hrvdex-app.js` puts
     `file.name` in the refusal sentence, and a file named `<img src=x onerror=…>.csv` rendered as a
     live element in the origin that holds the profile and the cached recording — the threat the
     `dex-escape.js` header names. Every one of this page's `setStatus` call sites passes text, so
     the dot stays its own element and the message becomes a TEXT NODE: no sink, so no escaper to
     forget (report 381). */
  sb.textContent = '';
  const dot = document.createElement('div');
  dot.className = 'status-dot';
  sb.appendChild(dot);
  sb.appendChild(document.createTextNode(String(msg)));
}

/* ===== WINDOW CONTROL ===== */
function setWindow(d, btn) {
  windowDays = d;
  document.querySelectorAll('.btn-group .btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  rerender();
}

/* ===== TAB SWITCH ===== */
function switchTab(id, el) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach((t) => t.classList.remove('active'));
  document.querySelectorAll('.sb-item').forEach((t) => t.classList.remove('active'));
  if (el) el.classList.add('active');
  document.getElementById('tab-' + id).classList.add('active');
  // Scroll the freshly-shown tab into view. The tab content sits BELOW the
  // hero / profile / KPI blocks, so scrolling to page-top would leave the
  // swapped-in graphs off-screen. Instead bring the tab bar (desktop) — or the
  // active content when the bar is hidden on mobile — up to the top of view.
  try {
    var anchor = document.querySelector('.tab-bar');
    if (!anchor || anchor.offsetParent === null) {
      anchor = document.getElementById('tab-' + id);
    }
    if (anchor) {
      var y = anchor.getBoundingClientRect().top + window.pageYOffset - 12;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  } catch {}
  setTimeout(() => rerender(), 50);
}

// Detail-level mode (Core / Advanced / Research). Previously absent, which left
// the Research tier unreachable — adding it also exposes that tier.
function setMode(mode, btn) {
  // Depth tier persists under the SHARED suite key (dex_depth_tier) via
  // MetricRegistry (System-Cohesion §locked-4); legacy 'hrvdex_dashMode' is
  // migrated forward by MetricRegistry.getTier(). Fall back to local behaviour.
  if (window.MetricRegistry) {
    window.MetricRegistry.setTier(mode);
  } else {
    document.body.dataset.mode = mode;
    document.querySelectorAll('.mode-btn, .nav-mode-btn, .mnav-mode-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    try {
      localStorage.setItem('hrvdex_dashMode', mode);
    } catch {}
  }
  var hint = document.getElementById('modeHint');
  if (hint) {
    hint.textContent =
      mode === 'research'
        ? 'All graphs per tab — includes exploratory / caveated metrics'
        : mode === 'advanced'
          ? 'Top 6 graphs per tab — adds established secondary metrics'
          : 'Top 3 graphs per tab — the essentials only';
  }
  // Newly-revealed chart cards were display:none when first drawn, so Chart.js
  // measured them at 0×0. Re-render now that they're visible so they size right.
  if (typeof rerender === 'function' && typeof allRows !== 'undefined' && allRows.length) {
    requestAnimationFrame(function () {
      rerender();
    });
  }
  // Bring the active tab's charts into view — newly revealed graphs are often
  // below the current scroll position, so scroll the tab content up to the top.
  try {
    var anchor = document.querySelector('.tab-bar');
    if (!anchor || anchor.offsetParent === null) {
      anchor = document.querySelector('.tab-content.active');
    }
    if (anchor) {
      var y = anchor.getBoundingClientRect().top + window.pageYOffset - 12;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  } catch {}
}

// Positionally tier every tab's charts so Core/Advanced/Research filters work
// EVERYWHERE, not just Overview. Charts are authored most-important-first, so:
//   index 0–2  → Core   (always shown)
//   index 3–5  → Advanced (shown in Advanced + Research)
//   index 6+   → Research (shown in Research only)
// Idempotent: safe to call more than once; won't duplicate pills.
function applyChartTiers() {
  document.querySelectorAll('.tab-content .chart-grid').forEach(function (grid) {
    var cards = Array.prototype.filter.call(grid.children, function (c) {
      return c.classList && c.classList.contains('chart-card');
    });
    cards.forEach(function (card, i) {
      var tier = i < 3 ? 'core' : i < 6 ? 'secondary' : 'research';
      if (tier === 'core') {
        card.removeAttribute('data-tier');
      } else {
        card.setAttribute('data-tier', tier);
      }
      if (tier !== 'core' && !card.querySelector('.tier-pill')) {
        var pill = document.createElement('span');
        pill.className = 'tier-pill' + (tier === 'research' ? ' research' : '');
        pill.textContent = tier === 'research' ? 'Research' : 'Advanced';
        card.insertBefore(pill, card.firstChild);
      }
    });
  });
}
if (document.readyState !== 'loading') applyChartTiers();
else document.addEventListener('DOMContentLoaded', applyChartTiers);
(function () {
  var saved = 'core';
  if (window.MetricRegistry) {
    saved = window.MetricRegistry.getTier();
    window.MetricRegistry.applyTier(saved);
  } else {
    try {
      saved = localStorage.getItem('hrvdex_dashMode') || 'core';
    } catch {}
    document.body.dataset.mode = saved;
  }
  function syncBtns() {
    document.querySelectorAll('.mode-btn, .nav-mode-btn, .mnav-mode-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.mode === saved);
    });
  }
  if (document.readyState !== 'loading') syncBtns();
  else document.addEventListener('DOMContentLoaded', syncBtns);
})();

function hrvNavTo(id, btn) {
  switchTab(id, null);
  document.querySelectorAll('.tab, .sb-item').forEach(function (t) {
    var on = t.getAttribute('onclick') || '';
    t.classList.toggle('active', on.indexOf("switchTab('" + id + "'") >= 0);
  });
  document.querySelectorAll('.mobile-nav-item').forEach(function (b) {
    b.classList.remove('active');
  });
  if (btn) btn.classList.add('active');
  // switchTab() already scrolls the active content into view; don't override it.
}

/* ONE KIND OF RECORDING IN ONE CHART LINE (Tern #24321). A median of window SDNNs and the SDNN of a
   whole record are different statistics, so a line through both shows a step with no change in the
   person. The all-night charts draw the class that the trend block selects, by the same function.
   The table, the tiles and the exports keep every row. The other two scopes mix readings by the
   reader's own choice, so they stay as they are. */
function hrvChartRows(rows) {
  const cross = typeof window !== 'undefined' ? window.HRVCross : null;
  const scope = document.getElementById('measScope');
  if (!rows.length || !scope || scope.value !== 'allnight' || !cross || typeof cross.selectRows !== 'function') return { rows, kind: null, otherKind: 0, generated: 0 };
  const sel = cross.selectRows(rows);
  const why = [...sel.reasonOf.values()];
  const generated = why.filter((w) => w === 'generated').length;
  return { rows: sel.rows, kind: sel.summary.statKind, otherKind: why.length - generated, generated };
}

const HRV_CHART_KIND_WORDS = { 'whole-record': 'SDNN of the whole recording', 'window-median': 'median SDNN of short windows' };

/* The words for the rows that the charts leave out, or '' when they draw every row. */
function hrvChartRowsText(plot) {
  if (!plot || !(plot.otherKind + plot.generated)) return '';
  const recs = (n) => n + (n === 1 ? ' recording' : ' recordings');
  const out = [];
  if (plot.otherKind) out.push(recs(plot.otherKind) + ' with a different kind of SDNN');
  if (plot.generated) out.push(recs(plot.generated) + ' that a generator made');
  return (
    'The charts draw ' +
    recs(plot.rows.length) +
    ' (' +
    (HRV_CHART_KIND_WORDS[plot.kind] || 'the source does not state the kind of SDNN') +
    '). They leave out ' +
    out.join(' and ') +
    '. The table shows every recording.'
  );
}

function hrvPaintChartRowsNote(plot) {
  const el = document.getElementById('chartRowsNote');
  if (!el) return;
  const text = hrvChartRowsText(plot);
  el.style.display = text ? '' : 'none';
  if (text) el.innerHTML = evBadge('SDNN') + ' ' + escapeHTML(text);
  else el.innerHTML = '';
}

/* ===== MAIN RENDER ===== */
/* The rows that the page shows. Each surface reads this one view, so a row that the cards call blank is
   blank in the alerts, the charts, the patterns and the table too (Tern #27493). The exports read the
   stored rows. */
function hrvPageRows() {
  return getFilteredRows().map((r) => hrvCardRow(r));
}

function rerender() {
  const rows = hrvPageRows();
  // X §2: keep the export-bar scope hint in sync with the window / morning-only filter
  if (typeof _hrvUpdateExportHint === 'function') _hrvUpdateExportHint();
  const sm = parseInt(document.getElementById('smoothRange') ? document.getElementById('smoothRange').value : 0, 10);
  if (!rows.length) {
    hrvPaintEmptyScope();
    return;
  }
  // KPI strip uses the morning-only rows OF THIS SCOPE (hour < 10), with the fewer-than-3 fallback.
  const kpiRows = hrvKpiRows(rows);
  renderKPIs(kpiRows);
  renderAlerts(kpiRows);
  const plot = hrvChartRows(rows);
  hrvPaintChartRowsNote(plot);
  renderAllCharts(plot.rows, sm);
  if (typeof renderCardiovascularResearch === 'function') {
    try {
      renderCardiovascularResearch(plot.rows);
    } catch (e) {
      console.warn('Cardiovascular research render failed:', e);
    }
  }
  renderTable(rows);
}

/* ── ONE BAND TABLE · board #19107, #19111 ───────────────────────────────────────────────────────
   Each surface held its own copy of a metric's limits, so one value took two bands on one page: a
   score of 45 was green in the hero and amber in its tile, and an SDNN of 55 was amber in its tile
   and green on the bench card. The limits now live here only. The hero, the tiles, the bench card,
   the table, the chart fills and the printed captions read them.

   `dir: 'up'`   — good above `good`, warn above `warn`, else bad.
   `dir: 'down'` — good below `good`, warn below `warn`, else bad.
   `dir: 'in'`   — good between `lo` and `hi`, else warn.
   `incl` puts a value that equals a limit in the better band, and `inclWarn` does it for `warn` only. `mid` replaces `warn` as the name of
   the middle band, and `best` replaces `good` as the name of the best one. A missing `good` or `warn` limit means that the metric has no such band.
   An entry with no `dir` has decimals and no grade: HF n.u. follows LF/HF, whose target is in the middle, and no source gives it a limit. */
const HRV_BANDS = {
  _hrv: { dir: 'up', dp: 1, good: 45, warn: 33, top: 55, incl: true },
  _rmssd: { dir: 'up', dp: 1, above: 0, good: 35, warn: 20 },
  _sdnn: { dir: 'up', dp: 1, above: 0, good: 60, warn: 40 },
  _stress: { dir: 'down', dp: 1, trim: true, good: 45, warn: 65 },
  _energy: { dir: 'up', dp: 1, trim: true, good: 55, warn: 35 },
  _coherence: { dir: 'up', dp: 1, trim: true, good: 60, warn: 30 },
  d_si: { dir: 'down', dp: 0, good: 150, warn: 250 },
  d_lfhf: { dir: 'in', dp: 2, lo: 0.4, hi: 2.5 },
  d_sd1_sd2: { dir: 'in', dp: 3, lo: 0.2, hi: 0.5 },
  d_sdnn_z: { dir: 'up', dp: 2, good: -0.5, warn: -1.5 },
  d_efc: { dir: 'up', dp: 3, good: 0.55, warn: 0.4 },
  d_vo2_hrv: { dir: 'up', dp: 1, good: 45, warn: 41, incl: true },
  d_vo2_roll7: { dir: 'up', dp: 1, good: 43, warn: 40, incl: true },
  d_vo2_delta: { dir: 'up', dp: 1, good: 3, warn: -3, inclWarn: true },
  d_vo2_mod_pct: { dir: 'up', good: 0, incl: true },
  d_abs: { dir: 'up', dp: 3, good: 0, warn: -0.3 },
  d_vei: { dir: 'up', dp: 2, good: 0.45, warn: 0.3 },
  d_cai: { dir: 'up', dp: 1, good: 45, warn: 30 },
  d_welfare: { dir: 'up', dp: 1, good: 40, warn: 20 },
  // The tested direction: 1 rises, −1 falls, and 0 is no clear trend, which has no verdict.
  d_hrv_momentum_dir: { dir: 'up', good: 0, warn: 0, inclWarn: true, mid: 'neutral' },
  d_pnn50_slope: { dir: 'up', good: 0, incl: true },
  d_spectral_ent: { dir: 'up', dp: 3, good: 0.7, warn: 0.5 },
  d_hfnu: { dp: 1 },
  d_pti: { dir: 'up', dp: 2, good: 18, warn: 10 },
  d_cv_calc: { dir: 'up', dp: 1, good: 7, warn: 4 },
  d_vlf_pct: { dir: 'down', dp: 1, good: 35, warn: 50, incl: true },
  // Classes: 2.10 and below satisfactory, 2.11 to 3.20 functional stress, above 3.20 not satisfactory.
  // Konstantinova 2019, Yakut Medical Journal (1):24-27, doi:10.25789/YMJ.2019.65.07.
  d_bap: { dir: 'down', dp: 2, good: 2.1, warn: 3.2, incl: true },
  d_vlf_hf: { dir: 'down', dp: 2, good: 2, warn: 3 },
  d_pns_eff: { dir: 'down', dp: 2, good: 4, warn: 7 },
  d_sfd: { dir: 'down', dp: 1, warn: 15, incl: true },
  d_rmssd_delta_pct: { dir: 'up', dp: 1, good: 5, warn: -10, inclWarn: true, mid: 'neutral' }
};

/* JAY-HRV-4 — `dp` is the decimals that each surface prints. A score of 54.603 printed "55" beside a
   tier that starts at 55 and was not reached, so a value is rounded here first, and the grade and the
   text read the same number. `trim` drops a closing ".0": a vendor score of 45 prints "45". */
function hrvRounded(id, v) {
  const b = HRV_BANDS[id];
  return b && b.dp != null && Number.isFinite(v) ? Number(v.toFixed(b.dp)) : v;
}
function hrvShow(id, v) {
  const b = HRV_BANDS[id];
  return b.trim ? String(hrvRounded(id, v)) : v.toFixed(b.dp);
}

/* ∅ JAY-HRV-2 — A VENDOR 0 PRINTED AS THE WORST DAY ON THE SCALE. The DSP reads an rMSSD or an SDNN as
   measured only above 0 (`_hasRmssd`, `_hasSdnn`), and the largest card printed "0" in its lowest tier and
   "↓ 47.4ms vs prev" for the same row. The page reads this view of a row (`hrvPageRows`). A dispersion at or below 0
   is absent. A vendor score at or below 0 is absent when such a dispersion stands beside it, because
   the vendor wrote a blank row; a score of 0 beside real dispersions, or alone, is a reading. */
function hrvCardRow(r) {
  if (!r) return r;
  const blank = (v) => typeof v === 'number' && v <= 0;
  if (!blank(r._rmssd) && !blank(r._sdnn)) return r;
  const out = Object.assign({}, r);
  ['_rmssd', '_sdnn', '_hrv', '_stress', '_energy', '_focus', '_sns', '_psns', '_coherence'].forEach((k) => {
    if (blank(out[k])) out[k] = null;
  });
  return out;
}

/* The one grade of one value. An absent value has no grade, so it answers null, never `bad`. */
function hrvGrade(id, value) {
  const b = HRV_BANDS[id];
  if (!b || !b.dir || !Number.isFinite(value) || value <= b.above) return null;
  const v = hrvRounded(id, value);
  if (b.dir === 'in') return v > b.lo && v < b.hi ? 'good' : 'warn';
  const past = (limit, incl) => limit != null && ((b.dir === 'up' ? v > limit : v < limit) || (incl === true && v === limit));
  return past(b.good, b.incl) ? b.best || 'good' : past(b.warn, b.incl || b.inclWarn) ? b.mid || 'warn' : 'bad';
}

/* The class word each surface family uses for a grade. An absent value is `neutral` in all of them. */
const hrvTone = (id, v) => hrvGrade(id, v) || 'neutral';
const hrvChip = (id, v) => ({ good: 'ok', warn: 'warn', bad: 'bad' })[hrvGrade(id, v)] || 'neutral';
const hrvPill = (id) => (v) => ({ good: 'green', warn: 'yellow', bad: 'red' })[hrvGrade(id, v)] || '';
/* A chart fill by grade. `hues` names the colours of a chart that does not use the status hues. */
const hrvGradeFill = (id, v, a, hues) => hrvFillFor(v, () => rgba({ good: 'green', warn: 'yellow', bad: 'red', neutral: 'blue', ...(hues || {}) }[hrvGrade(id, v)], a));

// The rMSSD class of the hero subscore, hoisted so one TESTABLE function holds it (§RN render-harness).
function hrvRmssdClass(v) {
  return hrvChip('_rmssd', v);
}

/* §RN render-harness + Shrike ABS-hrvdex-render-app A1 — the hero's headline band, hoisted so one
   TESTABLE function holds it. An import with no Welltory score is a MEASUREMENT missing one column,
   and not an absent import: the subscore grid under the headline fills from the row's own rMSSD,
   SDNN, Stress and rMSSD vs baseline. Until 2026-12-02 the null arm painted `bad` with `--status-concern` and
   the headline "Upload data to analyze", over four measured subscores, and an ECGDex envelope of
   eight all-night records drew the same string. The absence now reads in the neutral hue, and the
   headline names the column it lacks (Tern decision, board #11586 A1). */
function hrvHeroTier(score, reason) {
  if (score == null && typeof reason === 'string' && reason) return { color: 'neutral', tier: `No value · this node refused (${escapeHTML(reason)})` };
  if (score == null) return { color: 'neutral', tier: 'No Welltory score in this import' };
  const color = hrvTone('_hrv', score);
  if (color === 'good') return { color, tier: score >= HRV_BANDS._hrv.top ? 'High' : 'Good' };
  return { color, tier: color === 'warn' ? 'Moderate' : 'Low' };
}

/* The hero's hue. The `neutral` arm is the ordinary text colour, the idiom `hrvTone` and the Baevsky
   SI cell already use for a value this row does not grade. */
function hrvHeroCss(color) {
  return color === 'good' ? 'var(--status-ok)' : color === 'warn' ? 'var(--status-caution)' : color === 'neutral' ? 'var(--text)' : 'var(--status-concern)';
}

/* The hero note, hoisted with A1's headline. The null-score arm names the absent column and asks for
   no upload: the rows this hero draws ARE the import.

   The note reads the vendor score only. A note of strong recovery stood on the rMSSD ratio, and a ratio
   of rMSSD is no advice on training or rest, so that note left (Tern #25157). An absent ratio thus
   cannot reach a note at all, which was the defect of DEEP-AUDIT-IV §3. */
function hrvHeroNote(score, reason) {
  if (score == null && typeof reason === 'string' && reason) return `This node refused the row (${escapeHTML(reason)}) and published no value. The blanks below are a refusal, not a measurement.`;
  if (score == null) return 'This import carries no Welltory HRV score. The measured subscores below stand on their own.';
  /* The vendor does not publish how it computes the score, so the note names the score, its band and
     the limits of the band. It names no autonomic state and gives no advice (Tern #25187 §3). */
  const { warn, good, top } = HRV_BANDS._hrv;
  const tier = hrvHeroTier(score).tier;
  const limits = { High: `${top} or more`, Good: `${good} to below ${top}`, Moderate: `${warn} to below ${good}`, Low: `below ${warn}` }[tier];
  return `The Welltory HRV score of ${hrvShow('_hrv', score)} is in the ${tier.toLowerCase()} band (${limits}).`;
}

/* Shrike A6 — the Resting HR cell passed the `good` class unconditionally, so an absent HR read in
   the green band. An absence carries no grade, so it takes `neutral`, the way the Baevsky SI cell
   beside it already does. */
function hrvRestingHrClass(hr) {
  return hr == null || isNaN(hr) ? 'neutral' : 'good';
}

/* Shrike A9 — the KPI strip's own population. The morning filter ran over `allRows`, so the strip
   answered the whole history while the hero, the charts and the table answered the selected window:
   a 7-day view published 90-day KPIs. The filter now runs over the SCOPE's rows, and the fewer-than-3
   fallback falls back to that same scope and never to the history. */
/* A whole-night row that STARTS before 10:00 is not a morning reading (Tern batch 152 F1). The DSP
   publishes `d_all_night` for exactly this, and its own morning scope reads the same flag. */
function hrvKpiRows(rows) {
  const morning = rows.filter((r) => r.d_all_night !== true && r._date.getUTCHours() < 10);
  return morning.length >= 3 ? morning : rows;
}

/* The day of the row a tile draws, from the floating `_date` read in UTC (Clock Contract §5). The
   strip draws the latest row of its scope, which can be an older morning, so the tile never says
   "Today" (Tern batch 152 F2). */
/* The HRV Score, Stress and Energy come from one source: the vendor's own file. HRVDex reads them and
   computes none of them, so each surface that prints one names the vendor. An import from a node
   brings no score (owner ruling 2026-12-23). */
const HRV_SCORE_SOURCE = 'Welltory file';

function hrvRowDay(r) {
  const d = r && r._date;
  return d && typeof d.getTime === 'function' && isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : 'no date';
}

/* The day and the clock time of a row. Two readings of one day differ only in the time. The parser
   refuses a stamp with no time, so a row that has a date has a measured time too. */
const hrvClockText = (d) => (d && typeof d.getTime === 'function' && isFinite(d.getTime()) ? ' ' + d.toISOString().slice(11, 16) : '');
function hrvRowWhen(r) {
  return hrvRowDay(r) + hrvClockText(r && r._date);
}

/* ∅ Shrike A2 — a scope that holds no measurement used to RETURN and clear nothing, so the previous
   scope's verdict stayed on every surface: the hero kept its score and its top tier,
   the strip kept its KPIs, the table kept its rows, and 65 charts kept their lines, for a window with
   no measurement in it. A scope is a VIEW, so this is reduced coverage and never a refusal: the page
   states the empty view and paints no number (Tern decision, board #11586 A2). */
const HRV_EMPTY_SCOPE_MSG = 'No measurement in this scope. Widen the window, or turn the morning-only filter off.';

/* Every chart the page drew. `mkChart` holds them in `charts`, so an empty scope destroys them
   instead of redrawing 65 empty canvases. */
function hrvDestroyCharts(reg) {
  const r = reg || charts;
  let n = 0;
  Object.keys(r).forEach((id) => {
    const c = r[id];
    if (c && typeof c.destroy === 'function') {
      c.destroy();
      n++;
    }
    delete r[id];
  });
  return n;
}

/* The five surfaces a stale verdict survives on, plus the sidebar badge. `doc` and `reg` are
   optional and last, so the suite drives this function with a stub document and a stub registry
   (§RN render-harness): the node harness resolves every id to null, so an uninjected call clears
   nothing and asserts nothing. */
const HRV_CLEARED_IDS = ['heroWrap', 'kpiStrip', 'alertPanel', 'tableHead', 'tableBody', 'tableCount', 'corrHeatmap', 'camqCounts', 'hileCounts'];
/* The pattern statistics return to the dash that the page source prints before any import (#19106). */
const HRV_DASHED_IDS = ['histStats', 'corrStats', 'wdStats'];
function hrvClearSurfaces(doc, reg) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  let cleared = 0;
  let own = 0;
  if (d) {
    HRV_CLEARED_IDS.forEach((id) => {
      const el = d.getElementById(id);
      if (el) {
        el.innerHTML = '';
        cleared++;
      }
    });
    HRV_DASHED_IDS.forEach((id) => {
      const el = d.getElementById(id);
      if (el) {
        el.textContent = '—';
        cleared++;
      }
    });
    /* `renderHrvBench` appends the bench card to `heroTop`, beside `heroWrap` and not inside it, so
       the clear of `heroWrap` leaves it. The next draw creates it again. */
    const bench = d.getElementById('heroBenchHrv');
    if (bench && bench.parentNode) {
      bench.parentNode.removeChild(bench);
      cleared++;
    }
    /* `drawSimpleLine` keeps the CAMQ chart on its canvas, outside the `charts` registry. */
    const camq = d.getElementById('ch_camq');
    if (camq && camq._chart) {
      camq._chart.destroy();
      camq._chart = null;
      own = 1;
    }
    const srb = d.getElementById('sidebarReadinessBadge');
    if (srb) srb.style.display = 'none';
    const rowsNote = d.getElementById('chartRowsNote');
    if (rowsNote) {
      rowsNote.innerHTML = '';
      if (rowsNote.style) rowsNote.style.display = 'none';
    }
  }
  return { cleared, destroyed: hrvDestroyCharts(reg) + own };
}

/* ∅ Shrike A12 — Clear wiped the rows and left the self-ingest review card on the page, because
   the card is a SIBLING of `mainUI` and never a child of it. A reader then read a full review over no
   measurement at all. `host` is a parameter, so the suite drives this with a stub element: the node
   harness resolves every id to null. The function lives here, beside the other clear helpers, and
   `clearAll` in `hrvdex-app.js` calls it. Answers false when the page carries no card. */
function hrvClearReviewCard(host) {
  if (!host) return false;
  host.innerHTML = '';
  host.style.display = 'none';
  return true;
}

function hrvPaintEmptyScope(doc, reg) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  const res = hrvClearSurfaces(d, reg);
  const hero = d ? d.getElementById('heroWrap') : null;
  // Inline-styled on purpose, so no .src.html <style> edit is needed and buildHash stays put.
  // `escapeHTML` (dex-escape.js) holds the one sink rule: every interpolated string goes through it,
  // even this module constant, so `xss-sink-gate` reads the sink and never an exemption.
  if (hero) hero.innerHTML = '<div class="hrv-empty-scope" style="padding:18px;text-align:center;color:var(--text);opacity:.8">' + escapeHTML(HRV_EMPTY_SCOPE_MSG) + '</div>';
  return res;
}

/* ===== READINESS HERO ===== */
function renderHero(r, prev) {
  const wrap = document.getElementById('heroWrap');
  if (!wrap || !r) return;
  r = hrvCardRow(r);
  const num = (v) => (v != null && !isNaN(v) ? v : null);

  // Headline = HRV Score (the app's primary "today" readiness indicator)
  const score = hrvRounded('_hrv', num(r._hrv));
  const band = hrvHeroTier(score, r._valueReason);
  const tier = band.tier;
  const cssColor = hrvHeroCss(band.color);

  // Recommendation note
  const ari = num(r.d_ari);
  const note = hrvHeroNote(score, r._valueReason);

  // Subscores (mirror KPI thresholds)
  const subs = [
    { v: num(r._rmssd), fmt: (v) => hrvShow('_rmssd', v), unit: '', label: 'rMSSD', cls: hrvRmssdClass },
    { v: num(r._sdnn), fmt: (v) => hrvShow('_sdnn', v), unit: '', label: 'SDNN', cls: (v) => hrvChip('_sdnn', v) },
    { v: num(r._stress), fmt: (v) => hrvShow('_stress', v), unit: '', label: 'Stress', cls: (v) => hrvChip('_stress', v) },
    { v: ari, fmt: (v) => v.toFixed(2), unit: '', label: 'rMSSD vs baseline', cls: () => 'neutral' }
  ];
  let subsHtml = '';
  subs.forEach((s) => {
    if (s.v == null) return;
    subsHtml += `<div class="readiness-subscore"><div class="rs-val ${s.cls(s.v)}">${evBadge(s.label)}${s.fmt(s.v)}${s.unit}</div><div class="rs-label">${s.label}</div></div>`;
  });

  // Trend chips
  let chips = '';
  const mom = num(r.d_hrv_momentum);
  if (mom != null) {
    /* JAY-HRV-3 — each momentum surface grades the DIRECTION that the DSP tested, never the slope. A
       slope with no clear trend has no grade, so it is neutral and not a caution. */
    const dir = r.d_hrv_momentum_dir;
    const c = hrvChip('d_hrv_momentum_dir', dir);
    const a = dir === 1 ? '↗' : dir === -1 ? '↘' : '→';
    const t = dir === 1 ? 'HRV trending up' : dir !== -1 ? 'No clear HRV trend' : 'HRV trending down';
    chips += `<div class="readiness-zone-chip ${c}">${evBadge('HRV Momentum')}${a} ${t}${hrvCountNote(r.d_hrv_momentum_n, 'day', 14)}</div>`;
  }
  const debt = num(r.d_recovery_debt);
  if (debt != null) {
    /* ∅ — the denominator is the count of MEASURED rMSSD-vs-baseline days in the 14-day window, not
       the window's name. A debt of 0 over one measured day printed the same green "0/14d" as a
       measured fortnight. An older row that carries no count prints the bare debt. */
    const debtN = num(r.d_recovery_debt_n);
    chips += `<div class="readiness-zone-chip neutral">${evBadge('Low rMSSD days')}Low rMSSD days ${debt}${debtN != null ? '/' + debtN + ' measured days (14d window)' : ''}</div>`;
  }

  const dateStr = r._date ? r._date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';

  wrap.classList.add('show');
  wrap.innerHTML =
    `<div class="readiness-hero" style="--readiness-color:${cssColor}">` +
    `<div class="readiness-hero-label">HRV Score${score != null ? ' · ' + HRV_SCORE_SOURCE : ''}</div>` +
    (dateStr ? `<div class="readiness-date-badge">${dateStr}</div>` : '') +
    `<div class="readiness-score">${score != null ? hrvShow('_hrv', score) : '—'}</div>` +
    `<div class="readiness-tier">${tier}</div>` +
    (subsHtml ? `<div class="readiness-scores-grid">${subsHtml}</div>` : '') +
    `<div class="readiness-note">${note}</div>` +
    (chips ? `<div class="readiness-zones">${chips}</div>` : '') +
    // DEEP-AUDIT §21 — the hero was the ONE unbadged number on this card while every subscore
    // below it was badged. It is Welltory's black-box 'HRV Score' (registry: experimental), so
    // it is exactly the number that most needs its evidence tier shown.
    `<span class="ev-corner">${evBadge('HRV Score')}</span>` +
    `</div>`;

  // Mirror into the sidebar readiness badge
  const srb = document.getElementById('sidebarReadinessBadge');
  if (srb) {
    const srbScore = document.getElementById('srbScore');
    const srbNote = document.getElementById('srbNote');
    if (srbScore) {
      srbScore.textContent = score != null ? hrvShow('_hrv', score) : '—';
      srbScore.style.setProperty('--srb-color', cssColor);
    }
    if (srbNote) srbNote.textContent = score != null ? tier + ' · ' + HRV_SCORE_SOURCE : tier;
    /* The sidebar mirrors the hero's number, and a new surface inherits no badge: the hero wears
       `.ev-corner` and this chip wore nothing, so the same score read as graded in one place and
       ungraded in the other. `.sidebar-readiness-badge` sets no `position`, so a corner disc would
       anchor to an ancestor; the inline `.ev` before the label is the placement for a dense chip.
       The grade comes from the registry, which holds `hrvScore` at `experimental`, the same tier the
       hero shows. The disc rides the same `score != null` guard as the number, because a badge beside
       the em dash grades a value that this night does not hold. */
    const srbLabel = document.getElementById('srbLabel');
    if (srbLabel) srbLabel.innerHTML = (score != null ? evBadge('HRV Score') : '') + 'HRV Score';
    srb.style.display = 'flex';
  }
}

/* ===== SECONDARY HERO: VALIDATED HRV BENCH ===== */
/* Fills the #heroTop secondary slot (vacated by the removed ANS-age card) with the
   node's validated time-domain HRV bench — RMSSD/SDNN/Poincaré/HF (Task Force 1996).
   Reuses the .proj-card heroTop styling, matching the rest of the suite. */
function renderHrvBench(r) {
  const top = document.getElementById('heroTop');
  if (!top || !r) return;
  r = hrvCardRow(r);
  let host = document.getElementById('heroBenchHrv');
  if (!host) {
    host = document.createElement('div');
    host.id = 'heroBenchHrv';
    host.className = 'proj-grid';
    top.appendChild(host);
  }
  const num = (v) => (v != null && !isNaN(v) ? v : null);
  const rm = num(r._rmssd),
    sd = num(r._sdnn),
    hf = num(r.d_hfnu),
    cai = num(r.d_cai),
    hr = num(r._hr),
    si = num(r.d_si);
  const band = hrvGrade('_rmssd', rm);
  const sev = band ? 'proj-' + band : '';
  const vc = band ? 'proj-val-' + band : '';
  const eb = (l) => (typeof evBadge === 'function' ? evBadge(l) : '');
  const f = (lbl, sub, val, unit, cls) =>
    `<div class="proj-factor"><span>${eb(lbl)}${lbl} <span style="opacity:.55">${sub}</span></span><span class="pf-val cv-${cls}">${val != null ? val + ' ' + unit : '—'}</span></div>`;
  const st = (lbl, val, unit, cls) =>
    `<div class="proj-stat ps-${cls}"><span class="ps-label">${eb(lbl)}${lbl}</span><span class="ps-val">${val != null ? val : '—'}<span class="ps-unit">${unit}</span></span></div>`;
  host.innerHTML =
    `<div class="proj-card ${sev}">` +
    // DEEP-AUDIT §21 — this pill hardcoded the ladder word "validated" as literal markup, in a
    // status-HUE pill (proj-good = green), on a card whose own CAI metric is graded `emerging`.
    // The evidence ladder is never a hue and is never hand-typed: each metric on this card already
    // carries its real badge from the registry (eb(...) below). The counterfeit pill is gone.
    `<div class="proj-header"><span class="proj-icon">💓</span><span class="proj-title">HRV Bench · Time-Domain</span></div>` +
    `<div class="proj-main"><div class="proj-value ${vc}">${rm != null ? hrvShow('_rmssd', rm) : '—'}</div><div class="proj-unit">ms · ${eb('rMSSD')}rMSSD (vagal tone)</div></div>` +
    `<div class="proj-waterfall">` +
    f('SDNN', `good above ${HRV_BANDS._sdnn.good} ms`, sd != null ? hrvShow('_sdnn', sd) : null, 'ms', hrvTone('_sdnn', sd)) +
    f('CAI', '√(SD1·SD2) geometric', cai != null ? hrvShow('d_cai', cai) : null, 'ms', hrvTone('d_cai', cai)) +
    f('HF n.u.', 'parasympathetic %', hf != null ? hrvShow('d_hfnu', hf) : null, '%', hrvTone('d_hfnu', hf)) +
    `</div>` +
    `<div class="proj-extra">` +
    st('Resting HR', hr != null ? hr.toFixed(0) : null, 'bpm', hrvRestingHrClass(hr)) +
    st('Baevsky SI', si != null ? si.toFixed(0) : null, '', hrvTone('d_si', si)) +
    `</div>` +
    `<div class="proj-subline" style="margin-top:auto;opacity:.8">Validated time-domain HRV — RMSSD · SDNN · Poincaré (CAI) · HF (Task Force 1996). The reference-grade autonomic summary for this reading.</div>` +
    `</div>`;
}

/* ===== KPIs ===== */
/* ABSENT ≠ WORST (§∅). Every d_* producer in hrvdex-dsp.js answers NaN when its inputs were not
   measured, and the raw parsed fields answer null when the import carried no such column. A bare
   ladder compares that absence: NaN > 4.4 and null > 4.4 are both false, so the value falls to the
   LAST arm, and the kc mapping below paints a band that is not good, warn or neutral as --red. An
   unmeasured number therefore read as the WORST possible reading. `hrvTone` answers 'neutral'
   for an absence, and the same mapping resolves that word to ordinary text. A real value, 0 included,
   still reaches its band. */

/* ∅ — A DELTA NEEDS BOTH MEMBERS MEASURED. Every value cell below guards `!= null`, and the five
   delta cells guarded only `prev`, so `(null - 42).toFixed(1)` printed '-42.0' and the chip read a
   confident 42-point drop under a value cell honestly reading '—'. Two absent rows read
   `null - null`, which is 0, and the chip then claimed "no change" (`_stress` and `_energy` are a
   literal null on the PulseDex-sourced row at hrvdex-dsp.js:644). An uncomputable delta is ABSENT,
   not zero: kdelta answers null and the strip draws no chip for it. A measured 0 on either row is a
   reading and still yields a delta. ABSENCE-SURVEY row a67da4ab5c84. */
const kdelta = (cur, prv, digits) => (Number.isFinite(cur) && Number.isFinite(prv) ? (cur - prv).toFixed(digits) : null);

/* `d_otr` HAS NO VERDICT (Tern #25222). The tile, the table and the chart graded it at 5 and 15. Those
   limits split 30 rows of one export and had no other source. The number is a ratio of two vendor scores
   over pNN50. It has no published limit, so no site gives it a verdict colour. */

/* ∅ HS-1 (Tern batch 144 R2) — the SDNN tile printed `vs 7d baseline` and no count, so a z-score
   over two readings read like one over seven. The count is `d_sdnn7_n` (HT-1). With no count, the
   caption says so, never a bare label that implies a full week. */
function hrvBaselineSub(n) {
  return Number.isFinite(n) ? 'vs 7d baseline · n=' + n : 'vs 7d baseline · no count';
}
/* Tern #20309, B1 — A Z OVER A FEW DAYS HAS NO GRADE. The SD of n earlier days is itself uncertain, so
   on made-up stable days z falls below −1.5 in 0.22 of them at 2 days, 0.16 at 3, 0.13 at 4, 0.12 at 5
   and 0.10 at 7. Below 5 days the value stays with its count, and it has no colour and no alert. The
   tile, the alert, the chart and the table all read this one function. */
const SDNN_Z_MIN_DAYS = 5;
function hrvSdnnZGraded(r) {
  return r.d_sdnn7_n >= SDNN_Z_MIN_DAYS && Number.isFinite(r.d_sdnn_z) ? r.d_sdnn_z : NaN;
}
/* ∅ HQ-1 (Tern batches 203 and 223) — the same rule for three more figures that showed a window and
   no count: the momentum chip and tile, the VO2 7-day tile and the SDNN z alert. `hrvCountSub` writes
   a caption and `hrvCountNote` writes the words for a sentence. With no count, each says so. */
function hrvCountSub(label, n) {
  return Number.isFinite(n) ? label + ' · n=' + n : label + ' · no count';
}
function hrvCountNote(n, unit, of) {
  return Number.isFinite(n) ? ' (' + n + ' measured ' + unit + (n === 1 ? '' : 's') + ' of ' + of + ')' : ' (no count)';
}

/* SDNN and rMSSD have a change only between two rows of one length class and one statistic kind (Tern
   #24342). A change across the two is a change of method. The tile then says why it shows none, and
   never goes back to an older row, because its label says "vs prev". */
const HRV_OTHER_KIND_NOTE = 'previous recording is of a different kind';
function hrvSameClass(a, b) {
  return _hrvIsAllNight(a) === _hrvIsAllNight(b) && _hrvStatKind(a) === _hrvStatKind(b);
}
function hrvKindDelta(r, prev, key) {
  const delta = prev ? kdelta(r[key], prev[key], 1) : null;
  return delta === null || hrvSameClass(r, prev) ? { delta } : { delta: null, noDelta: HRV_OTHER_KIND_NOTE };
}

function renderKPIs(rows) {
  const r = hrvCardRow(rows[rows.length - 1]);
  const prev = rows.length > 1 ? hrvCardRow(rows[rows.length - 2]) : null;
  renderHero(r, prev);
  renderHrvBench(r);
  const strip = document.getElementById('kpiStrip');
  strip.classList.add('show');

  const kpis = [
    {
      label: 'HRV Score',
      val: r._hrv != null ? r._hrv.toFixed(1) : undefined,
      sub: hrvRowDay(r) + (r._hrv != null ? ' · ' + HRV_SCORE_SOURCE : ''),
      color: hrvTone('_hrv', r._hrv),
      delta: prev ? kdelta(r._hrv, prev._hrv, 1) : null,
      unit: ''
    },
    {
      label: 'SDNN',
      val: r._sdnn != null ? r._sdnn.toFixed(1) : undefined,
      sub: 'ms — ' + hrvRowDay(r),
      color: hrvTone('_sdnn', r._sdnn),
      ...hrvKindDelta(r, prev, '_sdnn'),
      unit: 'ms'
    },
    {
      label: 'rMSSD',
      val: r._rmssd != null ? r._rmssd.toFixed(1) : undefined,
      sub: 'ms — parasympathetic',
      color: hrvTone('_rmssd', r._rmssd),
      ...hrvKindDelta(r, prev, '_rmssd'),
      unit: 'ms'
    },
    {
      label: 'Stress',
      val: r._stress != null ? hrvShow('_stress', r._stress) : undefined,
      sub: r._stress != null ? HRV_SCORE_SOURCE : 'no score in this row',
      color: hrvTone('_stress', r._stress),
      delta: prev ? kdelta(r._stress, prev._stress, 1) : null,
      unit: '',
      inverse: true
    },
    {
      label: 'Energy (Welltory)',
      val: r._energy != null ? hrvShow('_energy', r._energy) : undefined,
      sub: r._energy != null ? HRV_SCORE_SOURCE : 'no score in this row',
      color: hrvTone('_energy', r._energy),
      delta: prev ? kdelta(r._energy, prev._energy, 1) : null,
      unit: ''
    },
    {
      label: 'Baevsky SI',
      val: r.d_si != null ? r.d_si.toFixed(0) : undefined,
      sub: `&lt;${HRV_BANDS.d_si.good} normal`,
      color: hrvTone('d_si', r.d_si),
      delta: null,
      unit: ''
    },
    // LF/HF · the 0.5–2.0 band is a MORNING-REST reference and does not transfer to an all-night
    // recording, which spans sleep architecture rather than a resting spot sample. Rather than
    // invent an overnight band we do not have a citation for, an all-night row shows the VALUE with
    // no verdict — a number with an honest '—' beats a number graded against the wrong scale (the
    // real 28-night corpus sits at a median ~2.0, which this band would have flagged every night).
    {
      label: 'LF/HF',
      val: r.d_lfhf != null ? r.d_lfhf.toFixed(2) : undefined,
      sub: r.d_all_night ? 'all-night — morning band n/a' : `${HRV_BANDS.d_lfhf.lo}–${HRV_BANDS.d_lfhf.hi} optimal`,
      color: r.d_all_night ? 'neutral' : hrvTone('d_lfhf', r.d_lfhf),
      delta: null,
      unit: ''
    },
    {
      label: 'ANS Load',
      val: r.d_ans_load != null ? r.d_ans_load.toFixed(2) : undefined,
      sub: 'composite burden',
      color: 'neutral', // no source gives a limit for this score, so no surface gives it a verdict (#25469)
      delta: null,
      unit: ''
    },
    {
      label: 'rMSSD vs baseline',
      val: r.d_ari != null ? r.d_ari.toFixed(2) : undefined,
      sub: '>1 = above baseline',
      color: 'neutral', // arithmetic on rMSSD, so no verdict (Tern #25122, card 16)
      delta: null,
      unit: ''
    },
    {
      label: 'Coherence',
      val: r._coherence != null ? hrvShow('_coherence', r._coherence) : undefined,
      sub: 'HRV coherence',
      color: hrvTone('_coherence', r._coherence),
      delta: null,
      unit: ''
    },
    {
      label: 'SDNN Z-score',
      val: r.d_sdnn_z != null ? r.d_sdnn_z.toFixed(2) : undefined,
      sub: hrvBaselineSub(r.d_sdnn7_n),
      color: hrvTone('d_sdnn_z', hrvSdnnZGraded(r)),
      delta: null,
      unit: ''
    },
    {
      label: 'SD1/SD2',
      val: r.d_sd1_sd2 != null ? r.d_sd1_sd2.toFixed(3) : undefined,
      sub: `${HRV_BANDS.d_sd1_sd2.lo}–${HRV_BANDS.d_sd1_sd2.hi} typical`,
      color: hrvTone('d_sd1_sd2', r.d_sd1_sd2),
      delta: null,
      unit: ''
    },
    {
      label: 'Toichi CVI',
      val: r.d_cvi != null ? r.d_cvi.toFixed(2) : undefined,
      sub: 'log₁₀(16 × SD1 × SD2)',
      color: 'neutral', // no published band for this formula, so no verdict
      delta: null,
      unit: ''
    },
    {
      label: 'Toichi CSI',
      val: r.d_csi != null ? r.d_csi.toFixed(3) : undefined,
      sub: 'SD2 ÷ SD1',
      color: 'neutral', // no published band for this formula, so no verdict
      delta: null,
      unit: ''
    },
    /* ANS Age row REMOVED 2026-06-21 (external-review WP-A) */
    {
      label: 'EFC Index',
      val: r.d_efc != null ? r.d_efc.toFixed(3) : undefined,
      sub: 'readiness 0–1',
      color: hrvTone('d_efc', r.d_efc),
      delta: null,
      unit: ''
    },
    {
      label: 'VO2max Est',
      val: r.d_vo2_hrv != null ? r.d_vo2_hrv.toFixed(1) : undefined,
      sub: 'ml/kg/min HRV-adj',
      color: hrvTone('d_vo2_hrv', r.d_vo2_hrv),
      delta: null,
      unit: ''
    },
    {
      label: 'VO2 7d Avg',
      val: r.d_vo2_roll7 != null ? r.d_vo2_roll7.toFixed(1) : undefined,
      sub: hrvCountSub('rolling baseline', r.d_vo2_roll7_n),
      color: hrvTone('d_vo2_roll7', r.d_vo2_roll7),
      delta: null,
      unit: ''
    },
    /* SBP Est / DBP Est / BP Risk rows REMOVED 2026-06-21 (external-review WP-A)
       — cuffless BP from HRV is indefensible as a surfaced metric. */
    { label: 'ABS', val: r.d_abs != null ? r.d_abs.toFixed(3) : undefined, sub: '-1=SNS +1=PSNS', color: hrvTone('d_abs', r.d_abs), delta: null, unit: '' },
    {
      label: 'VEI (rMSSD/HR)',
      val: r.d_vei != null ? r.d_vei.toFixed(2) : undefined,
      sub: 'vagal efficiency',
      color: hrvTone('d_vei', r.d_vei),
      delta: null,
      unit: ''
    },
    { label: 'CAI', val: r.d_cai != null ? r.d_cai.toFixed(1) : undefined, sub: '√(SD1×SD2) ms', color: hrvTone('d_cai', r.d_cai), delta: null, unit: 'ms' },
    {
      label: 'Restoration Index',
      val: r.d_welfare != null ? r.d_welfare.toFixed(1) : undefined,
      sub: 'E×Coh/Stress',
      color: hrvTone('d_welfare', r.d_welfare),
      delta: null,
      unit: ''
    },
    {
      label: 'HRV Momentum',
      val: r.d_hrv_momentum != null && !isNaN(r.d_hrv_momentum) ? (r.d_hrv_momentum > 0 ? '+' : '') + r.d_hrv_momentum.toFixed(4) : undefined,
      sub: hrvCountSub('14d ln(rMSSD) slope', r.d_hrv_momentum_n),
      color: hrvTone('d_hrv_momentum_dir', r.d_hrv_momentum_dir),
      delta: null,
      unit: ''
    },
    {
      label: 'Low rMSSD days',
      val: r.d_recovery_debt != null ? r.d_recovery_debt.toString() : undefined,
      sub: hrvCountSub('days under your usual spread/14d', r.d_recovery_debt_n),
      color: 'neutral', // a count of low days, so no verdict (Tern #25122, card 17)
      delta: null,
      unit: 'd'
    },
    {
      label: 'DFA α1',
      val: r.d_dfa_proxy != null && !isNaN(r.d_dfa_proxy) ? r.d_dfa_proxy.toFixed(2) : undefined,
      sub: '1 − 0.5 × SD1/SD2',
      color: 'neutral', // a restatement of SD1/SD2; the published DFA bands do not apply to it
      delta: null,
      unit: ''
    },
    {
      label: 'Spectral Ent',
      val: r.d_spectral_ent != null && !isNaN(r.d_spectral_ent) ? r.d_spectral_ent.toFixed(3) : undefined,
      sub: 'regulatory complexity',
      color: hrvTone('d_spectral_ent', r.d_spectral_ent),
      delta: null,
      unit: ''
    },
    {
      label: 'HF n.u.',
      val: r.d_hfnu != null && !isNaN(r.d_hfnu) ? hrvShow('d_hfnu', r.d_hfnu) : undefined,
      sub: 'parasympathetic %',
      color: hrvTone('d_hfnu', r.d_hfnu),
      delta: null,
      unit: ''
    },
    {
      label: 'PTI',
      val: r.d_pti != null && !isNaN(r.d_pti) ? r.d_pti.toFixed(2) : undefined,
      sub: 'PSNS × rMSSD tone',
      color: hrvTone('d_pti', r.d_pti),
      delta: null,
      unit: ''
    },
    {
      label: 'SNS/PSNS over pNN50',
      val: r.d_otr_sat ? '500+' : r.d_otr != null && !isNaN(r.d_otr) ? r.d_otr.toFixed(0) : undefined,
      sub: 'no published limit',
      color: 'neutral',
      delta: null,
      unit: ''
    }
  ];

  strip.innerHTML = kpis
    .map((k) => {
      let dHtml = '';
      if (k.delta !== null && k.delta !== undefined) {
        const v = parseFloat(k.delta);
        const isGood = k.inverse ? v < 0 : v > 0;
        const cls = v === 0 ? 'neutral' : isGood ? 'up' : 'down';
        const arrow = v === 0 ? '→' : v > 0 ? '↑' : '↓';
        dHtml = `<div class="kpi-delta ${cls}">${arrow} ${Math.abs(v)}${k.unit} vs prev</div>`;
      } else if (k.noDelta) dHtml = `<div class="kpi-delta neutral">${escapeHTML(k.noDelta)}</div>`;
      // 'neutral' = a real value with NO verdict, for a metric whose reference band does not apply
      // to this row (e.g. LF/HF on an all-night recording). It must render in the ordinary text
      // colour: the ternary below falls through to --red, so an ungraded value would otherwise
      // paint as the WORST possible reading — the opposite of "we are not judging this".
      const kc = k.color === 'good' ? 'green' : k.color === 'warn' ? 'yellow' : k.color === 'neutral' ? 'text' : 'red';
      return `<div class="kpi ${k.color}"><div class="kpi-label">${evBadge(k.label)}${k.label}</div><div class="kpi-val" style="color:var(--${kc})">${k.val === undefined || k.val === null || k.val === '' || k.val === 'NaN' ? '—' : k.val}</div>${dHtml}<div class="kpi-sub">${k.sub}</div></div>`;
    })
    .join('');
}

/* ===== ALERTS ===== */
/* D17 — THE REFUSALS AND THE UNEXAMINED CHANNELS, STATED WHERE THE FIGURES ARE.
   `hrvdex-dsp.js` nulls every value field on a measurement whose upstream recorded a clock seam,
   and writes `_valueReason` beside the nulls. It also records why a row carries no upstream
   validity block at all. Across this whole file nothing read either key, so a refused row drew the
   same em-dash and the same chart hole as a source column that never existed. FOUR states, never
   two: a refusal, an upstream block that examined nothing, an absent block, and a measured clean
   row that stays silent. The population is the LOADED set, not the window filter, because a
   refusal does not move when the reader changes the window — and `renderAlerts` already keys on
   `allRows` for the same reason. Decision mine under CLAUDE.md §7, posted to the board as #4056. */
function _hrvEsc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// A reason tally reaches the reader as the node's OWN tokens with their counts — never one
// borrowed word standing in for several upstream sentences.
function _hrvTallyLine(tally) {
  return Object.keys(tally)
    .sort()
    .map(function (k) {
      return '<code>' + _hrvEsc(k) + '</code> ' + tally[k];
    })
    .join(', ');
}

/* ONE EXPLANATION PER REFUSAL REASON (HI-1). The alert said "a clock seam" for every refused row,
   so a zero-span row would read as a seam. Each reason in the DSP's HRV_VALUE_REASONS gets its own
   sentence, and a term outside the list gets a sentence that names no cause. */
function _hrvRefusalWhy(refused) {
  var why = {
    'clock-seam': 'An upstream node recorded a clock seam inside the span, so this node published no value for that measurement.',
    'zero-span': 'The upstream beats span no time, so the upstream refused every statistic and this node published none.',
    'too-few-beats': 'The upstream record holds fewer than 20 beats, the floor its own HRV windows use, so this node published no value.',
    'zero-variance': 'Every upstream interval had one value, so the upstream refused the variability statistics and this node published none.',
    'upstream-refused': 'The upstream named an absence in a term this node does not know, so this node published no value.'
  };
  var out = [];
  Object.keys(refused || {}).forEach(function (k) {
    var line = why[k] || 'This node refused the measurement under the reason ' + _hrvEsc(k) + '.';
    if (out.indexOf(line) < 0) out.push(line);
  });
  return out.join(' ');
}
function _hrvProvenanceAlerts(rows) {
  var all = Array.isArray(rows)
    ? rows.filter(function (r) {
        return r && typeof r === 'object';
      })
    : [];
  if (!all.length) return [];
  var refused = {};
  var unexamined = {};
  var noBlock = {};
  var nRef = 0;
  var nUnex = 0;
  var nNoBlock = 0;
  all.forEach(function (r) {
    var v = r._upValidity && typeof r._upValidity === 'object' ? r._upValidity : null;
    if (typeof r._valueReason === 'string' && r._valueReason) {
      nRef++;
      refused[r._valueReason] = (refused[r._valueReason] || 0) + 1;
      return;
    }
    if (!v) {
      nNoBlock++;
      var why = typeof r._upReason === 'string' && r._upReason ? r._upReason : 'upstream-unknown';
      noBlock[why] = (noBlock[why] || 0) + 1;
      return;
    }
    /* `seams` absent or non-finite is the UNKNOWN channel (owner ruling 2026-11-05) — the numbers
       stand, and the reader still learns nobody examined those stamps. A finite `0` falls through
       to silence: a measured clean row earns no line. */
    if (typeof v.seams !== 'number' || !isFinite(v.seams)) {
      nUnex++;
      var tok = typeof v.seamsReason === 'string' && v.seamsReason ? v.seamsReason : 'upstream-unknown';
      unexamined[tok] = (unexamined[tok] || 0) + 1;
    }
  });
  var out = [];
  if (nRef)
    out.push({
      type: 'red',
      icon: '⏱',
      msg:
        '<strong>' +
        nRef +
        ' of ' +
        all.length +
        ' measurements refused</strong> — ' +
        _hrvTallyLine(refused) +
        '. ' +
        _hrvRefusalWhy(refused) +
        ' The blanks below are refusals, not an absent column.'
    });
  if (nUnex)
    out.push({
      type: 'yellow',
      icon: '❓',
      msg:
        '<strong>' +
        nUnex +
        ' of ' +
        all.length +
        ' measurements carry an UNKNOWN seam channel</strong> — ' +
        _hrvTallyLine(unexamined) +
        '. The upstream block reports no seam count, so nothing examined those stamps. Their numbers stand, and an unexamined channel is not a clean one.'
    });
  if (nNoBlock)
    out.push({
      type: 'yellow',
      icon: '\u{1f4c4}',
      msg:
        '<strong>' +
        nNoBlock +
        ' of ' +
        all.length +
        ' measurements carry no upstream validity block</strong> — ' +
        _hrvTallyLine(noBlock) +
        '. ' +
        (nRef ? 'This line counts only the measurements that this node did not refuse. ' : '') +
        'This node cannot say whether a clock seam crosses those spans.'
    });
  return out;
}

/* 🎫 EVERY NUMBER IN AN ALERT ROW CARRIES ITS BADGE, INLINE BEFORE ITS LABEL. The :814 template
   renders an icon span and a message span, so a row has no card corner to hold an `.ev-corner`:
   §🎫's second placement (inline `.ev` before the label in dense text) is the one that fits, and it
   also lets ONE row grade two metrics, which the coherence row below does. The badge therefore
   belongs in each message, not in a per-row field. A caption with no number of its own stays bare
   ('High Coherence + Energy'), because the two numbers under it each carry one. `VLF%` is the
   label the metrics table already uses for this quantity (:1572), so the alert shows the same badge
   the table head shows and this file invents no grade. */
/* ∅ — an rMSSD-vs-baseline alert names the baseline it compared against: the count of measured rMSSD
   days in the 7 days before the row (`d_ari_n`). Reduced coverage annotates, so the alert stays
   and states its population. A row with no count adds nothing. */
function _ariCoverage(r) {
  const n = r && Number.isFinite(r.d_ari_n) ? r.d_ari_n : null;
  return n == null ? '' : ' (' + n + ' measured day' + (n === 1 ? '' : 's') + ' of 7)';
}
function renderAlerts(rows) {
  // v2.9: use the chronologically latest measurement for alerts,
  // not the last of the morning-filtered kpiRows (which may be days old).
  const r = hrvCardRow(allRows.length ? allRows[allRows.length - 1] : rows[rows.length - 1]);
  const panel = document.getElementById('alertPanel');
  const alerts = [];

  if (r._stress > 70)
    alerts.push({
      type: 'red',
      icon: '🚨',
      msg: `<strong>${evBadge('Stress')}High Stress ${r._stress}</strong> — The stress score of ${hrvRowWhen(r)} exceeds 70.`
    });
  // An absent energy is null, and `null < 30` is true: guard it, or the panel raises 'Low Energy null'.
  if (Number.isFinite(r._energy) && r._energy < 30)
    alerts.push({ type: 'red', icon: '⚡', msg: `<strong>${evBadge('Energy (Welltory)')}Low Energy (Welltory) ${r._energy}</strong> — The vendor energy score of ${hrvRowWhen(r)} is below 30.` });
  // An alert on a banded metric fires on the grade, so it agrees with the tile at the printed value.
  if (hrvGrade('d_si', r.d_si) === 'bad')
    alerts.push({
      type: 'red',
      icon: '⚠️',
      msg: `<strong>${evBadge('Baevsky SI')}Baevsky SI ${r.d_si != null ? r.d_si.toFixed(0) : undefined}</strong> — The Stress Index of ${hrvRowWhen(r)} is ${HRV_BANDS.d_si.warn} or more. Elevated autonomic load.`
    });
  /* A row whose MxDMn unit is not settled has no index and no ratio. The other alerts read the newest row, so
     these two count each refused row of the loaded log (Tern #20400). */
  const siLog = allRows.length ? allRows : rows;
  const refusedLine = (key, badge, what, why) => {
    const n = siLog.filter((x) => x[key]).length;
    if (!n) return;
    alerts.push({
      type: 'yellow',
      icon: '📐',
      msg: `<strong>${badge ? evBadge(badge) : ''}${what} for ${n} of ${siLog.length} row${siLog.length === 1 ? '' : 's'}</strong>${r[key] ? `, the newest row included (${hrvRowWhen(r)}, ${r[key]})` : ''} — MxDMn lies between 0.5 and 3, which can be milliseconds or seconds. ${why}`
    });
  };
  refusedLine('_siRefused', 'Baevsky SI', 'Baevsky SI not computed', 'No Mode or Mean RR settles the unit, so the Stress Index and the MxDMn ratio stay empty.');
  refusedLine('_ratioRefused', null, 'No MxDMn ratio', 'The row has no Mode, and no Mean RR in seconds settles the unit.');
  // Baevsky unit guard (DexUnits.guardBaevsky) — surface ms-vs-s normalization instead of silently scaling (-III §1)
  /* QB-2 (Tern #26398): a unit that Mode or Mean RR settled is not a value outside its range, so it has its own
     line. A plausible Mode that settled the unit leaves no value outside the range. */
  if (r._mxdmnSettledBy)
    alerts.push({
      type: 'yellow',
      icon: '📐',
      msg: `<strong>MxDMn read as seconds</strong> — MxDMn lies between 0.5 and 3, which can be milliseconds or seconds. The ${r._mxdmnSettledBy === 'mode' ? 'Mode' : 'Mean RR'} of ${hrvRowWhen(r)} is in seconds, so MxDMn is too.`
    });
  if (r.d_si_flagged && r._mxdmnSettledBy !== 'mode' && Number.isFinite(r.d_si))
    alerts.push({
      type: 'yellow',
      icon: '📐',
      msg: `<strong>Baevsky SI surfaced, not trusted</strong> — Mode/MxDMn of ${hrvRowWhen(r)} fell outside the plausible RR range after unit normalization. The Stress Index is shown but may be mis-scaled by the source file.`
    });
  else if (r.d_si_ms && !r._siRefused) {
    /* SPN-1 — NAME THE OPERAND THE GUARD RESCALED. This line read one OR-ed flag as a statement about
       both operands, so a file that sent Mode in milliseconds and MxDMn in seconds reported a
       conversion of two. A record written before the two flags shipped carries neither, and the
       `Mode or MxDMn` arm states that much rather than naming an operand it cannot know. */
    var _msWhich = r._siMsMode && r._siMsMxdmn ? 'Mode and MxDMn' : r._siMsMode ? 'Mode' : r._siMsMxdmn ? 'MxDMn' : 'Mode or MxDMn';
    alerts.push({
      type: 'blue',
      icon: '📐',
      msg: `<strong>Baevsky inputs normalized</strong> — ${_msWhich} of ${hrvRowWhen(r)} arrived in milliseconds, and the Stress Index used seconds (unit-safe; the index agrees with a seconds-unit file).`
    });
  }
  /* The dispersion guard also flags an absent operand, so the alert asks for a finite CVI. */
  if (r.d_cvi_flagged && Number.isFinite(r.d_cvi))
    alerts.push({
      type: 'yellow',
      icon: '📐',
      msg: `<strong>CVI and CSI surfaced, not trusted</strong> — rMSSD or SDNN of ${hrvRowWhen(r)} fell outside the plausible range after unit normalization. Both indices are shown but may be mis-scaled by the source file.`
    });
  // The mean RR of the row contradicts the unit of its SDNN. A CSI there means that rMSSD is in doubt too.
  else if (r._cvUnitDoubt) {
    var _both = Number.isFinite(r.d_csi);
    alerts.push({
      type: 'yellow',
      icon: '📐',
      msg: `<strong>${_both ? 'No CVI and no CV%' : 'No CV%'} for ${hrvRowWhen(r)}</strong> — ${_both ? 'rMSSD and SDNN are both' : 'SDNN is'} under 0.5, and the mean RR is in milliseconds. The unit is thus not settled.${_both ? ' The CSI is a ratio and does not depend on it.' : ''}`
    });
  }
  // The DSP refuses the three shares together when one of them is above 100 % (#24406).
  if (r._shareWhy)
    alerts.push({
      type: 'yellow',
      icon: '📐',
      msg: `<strong>No HF n.u., LF n.u. or VLF% for ${hrvRowWhen(r)}</strong> — one band is larger than the total power that must hold it. The bands and the total do not agree, so no share is safe.`
    });
  if (hrvGrade('d_vlf_pct', r.d_vlf_pct) === 'bad')
    alerts.push({
      type: 'yellow',
      icon: '🌊',
      msg: `<strong>${evBadge('VLF%')}VLF ${r.d_vlf_pct != null ? r.d_vlf_pct.toFixed(1) : undefined}% of total power</strong> on ${hrvRowWhen(r)} — Dominant VLF may indicate slow regulatory stress or measurement artifact.`
    });
  /* The DSP decides the line (`d_ari_line`): the size limit AND the person's own day-to-day spread.
     A low ratio inside the usual spread raises no alert. The ratio has no verdict, so both of its alerts are neutral (Tern #25157). */
  if (r.d_ari_line === 'low')
    alerts.push({
      type: 'blue',
      icon: '📉',
      msg: `<strong>${evBadge('rMSSD vs baseline')}rMSSD vs baseline ${r.d_ari.toFixed(2)}</strong> — rMSSD of ${hrvRowWhen(r)} is below your usual day-to-day spread over the 7 days before${_ariCoverage(r)}.`
    });
  if (hrvGrade('d_sdnn_z', hrvSdnnZGraded(r)) === 'bad')
    alerts.push({
      type: 'yellow',
      icon: '📊',
      msg: `<strong>${evBadge('SDNN Z-score')}SDNN Z-score ${r.d_sdnn_z != null ? r.d_sdnn_z.toFixed(2) : undefined}</strong> — SDNN of ${hrvRowWhen(r)} is ${-HRV_BANDS.d_sdnn_z.warn} SD or more below personal rolling baseline${hrvCountNote(r.d_sdnn7_n, 'day', 7)}.`
    });
  if (r._coherence > 70 && hrvGrade('_energy', r._energy) === 'good')
    alerts.push({
      type: 'blue',
      icon: '📈',
      msg: `<strong>High Coherence + Energy</strong> — ${evBadge('Coherence')}Coherence ${r._coherence}, ${evBadge('Energy (Welltory)')}Energy (Welltory) ${r._energy} on ${hrvRowWhen(r)}. Both are scores from the ${HRV_SCORE_SOURCE}. HRVDex did not calculate them.`
    });
  if (r.d_ari_line === 'high')
    alerts.push({
      type: 'blue',
      icon: '📈',
      msg: `<strong>rMSSD above baseline</strong> — ${evBadge('rMSSD')}rMSSD of ${hrvRowWhen(r)} is ${(r.d_ari * 100 - 100).toFixed(0)}% above the mean of the 7 days before, beyond your usual day-to-day spread${_ariCoverage(r)}.`
    });

  /* D17 — the node's own refusals and unexamined channels lead, because they qualify every
     clinical line under them and every figure on the page. */
  var _prov = _hrvProvenanceAlerts(typeof allRows !== 'undefined' ? allRows : rows);
  if (_prov.length) alerts.unshift.apply(alerts, _prov);

  if (alerts.length) {
    panel.classList.add('show');
    panel.innerHTML = alerts.map((a) => `<div class="alert alert-${a.type}"><span class="alert-icon">${a.icon}</span><span>${a.msg}</span></div>`).join('');
  } else {
    panel.classList.remove('show');
    panel.innerHTML = '';
  }
}

/* ===== CHART HELPERS ===== */
const COLORS = {
  blue: 'rgba(61,158,255,',
  green: 'rgba(0,232,122,',
  red: 'rgba(255,79,94,',
  yellow: 'rgba(245,166,35,',
  purple: 'rgba(167,139,250,',
  orange: 'rgba(251,146,60,',
  teal: 'rgba(0,201,177,',
  cyan: 'rgba(34,211,238,'
};
function rgba(name, a) {
  return (COLORS[name] || 'rgba(88,166,255,') + a + ')';
}

/* Charts must paint reliably on first render — the Chart.js entrance animation
   depends on requestAnimationFrame, which is throttled on background/inactive
   tabs and during screenshot/PDF capture, leaving canvases blank. Disabling the
   internal animation guarantees an immediate, deterministic paint. The CSS
   card-entrance fade still gives the grid a lively reveal. */
if (window.Chart) {
  Chart.defaults.animation = false;
}

/* The day axis of the trend charts: the labels array that `renderAllCharts` built, and one UTC day
   number per label. `mkChart` hands the days to the engine for a line chart that draws on those same
   labels, so two sessions on one day share one x. A bar chart keeps its slots, because two bars on one
   x would hide each other. */
let _trendAxis = null;

function mkChart(id, labels, datasets, opts = {}) {
  const canvas = document.getElementById(id);
  if (!canvas) return;
  if (charts[id]) charts[id].destroy();
  const type = opts.type || 'line';
  const xDays = type === 'line' && _trendAxis && labels === _trendAxis.labels ? _trendAxis.days : null;
  charts[id] = new Chart(canvas, {
    type,
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      animation: { duration: 300 },
      plugins: { legend: { labels: { color: '#6e85a8', font: { size: 10 }, boxWidth: 12 } } },
      scales: {
        x: { ticks: { color: '#3d5070', maxTicksLimit: 8, font: { size: 9, family: 'JetBrains Mono' } }, grid: { color: 'rgba(30,45,66,0.6)' } },
        y: { ticks: { color: '#6e85a8', font: { size: 9, family: 'JetBrains Mono' } }, grid: { color: 'rgba(30,45,66,0.6)' }, ...(opts.yAxis || {}) },
        ...(opts.y2 ? { y2: { position: 'right', ticks: { color: '#6e85a8', font: { size: 9 } }, grid: { drawOnChartArea: false }, ...opts.y2 } } : {})
      },
      elements: { point: { radius: 2, hoverRadius: 4 }, line: { tension: 0.35 } },
      ...(xDays ? { xDays } : {}),
      ...opts.extra
    }
  });
}

/* The bar colour of the low-rMSSD day count. The count has no verdict, so each finite value takes one
   colour. A non-finite count is absent and takes no colour, never the blue of 0. */
function debtColor(v, a) {
  if (!Number.isFinite(v)) return 'rgba(0,0,0,0)';
  return rgba('blue', a);
}

/* ∅ A10 — AN ABSENT POINT WORE A COLOUR. Every per-point fill below read its row field through a
   bare comparison, and `NaN > 50` is false, so an unmeasured night took the ELSE hue and painted
   exactly like a real low reading. CLAUDE.md §∅ asks absence to stay visible, so this helper tests
   `Number.isFinite` first and hands an absent value the transparent fill `debtColor` above already
   uses. A real 0 is a measurement and still reaches the band. Shrike ABS-hrvdex-render-app A10. */
const HRV_ABSENT_FILL = 'rgba(0,0,0,0)';
function hrvFillFor(v, pick) {
  return Number.isFinite(v) ? pick(v) : HRV_ABSENT_FILL;
}

/* #19212 F3 — a drawn limit reads the band that grades the metric. The LF/HF lines stood at 0.5 and 2.0
   while the tile graded at 0.4 and 2.5, and the SD1/SD2 lines at 0.25 and 0.35 while it graded at 0.2
   and 0.5. */
/* `applies` tells which rows the limit is for. The line breaks at each other row. A row that stands
   alone between two breaks has no segment to draw, so it gets a point. */
function hrvLimitLine(id, key, label, rows, hue, applies) {
  const limit = HRV_BANDS[id][key];
  const data = rows.map((r) => (!applies || applies(r) ? limit : null));
  const alone = (i) => data[i] != null && data[i - 1] == null && data[i + 1] == null;
  return { label: `${label} (${limit})`, data, limit: true, borderColor: rgba(hue, 0.4), borderDash: [4, 2], pointRadius: applies ? data.map((_, i) => (alone(i) ? 2 : 0)) : 0 };
}
/* The LF/HF band is a band for a morning reading. An all-night row keeps its value and gets no grade
   and no limit, as its tile says. An empty day has no reading of its own, so it keeps the limit only
   between two morning rows (`hrvDayAxis`). */
const hrvMorningBand = (r) => (r._gap ? r._morningGap === true : r.d_all_night !== true);

function barChart(id, labels, datasets, opts = {}) {
  opts.type = 'bar';
  mkChart(id, labels, datasets, opts);
}

/* §∅ `d_hile` is NaN on a night without subjective scores (hrvdex-dsp.js, test-pinned). The old sum
   added it, so one such night made its month NaN, and the next night's `|| 0` reset the month to 0 and
   dropped every day counted before it. Count measured nights only; a month that measured none is
   null, which the bar chart draws as a gap. Kept pure so tests/dex-tests.js can slice it out. */
/* The chart counts DAYS. Two readings of one day are one day, and the day is high-stress when at
   least one of its readings is. */
function hileByMonth(rows) {
  const monthly = {};
  rows.forEach((r) => {
    const mo = r._date.toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
    const m = monthly[mo] || (monthly[mo] = {});
    if (typeof r.d_hile === 'number' && isFinite(r.d_hile)) {
      const day = Math.floor(r._date.getTime() / 86400000);
      if (!(day in m) || r.d_hile > m[day]) m[day] = r.d_hile;
    }
  });
  const vals = Object.values(monthly).map((m) => Object.values(m));
  return {
    labels: Object.keys(monthly),
    counts: vals.map((d) => (d.length ? d.reduce((a, v) => a + v, 0) : null)),
    measured: vals.map((d) => d.length || null)
  };
}

/* The bar's height is a count over the days that carry a score, never over the days in the month.
   `measured` is that population, so the bar states it: a bare "1" reads the same at 1 of 1 and
   1 of 20. A month that scored nothing has no ratio to state, so it says so. */
function _hileBarTitle(count, measured) {
  if (!Number.isFinite(count) || !Number.isFinite(measured) || measured <= 0) return 'not measured';
  return count + ' of ' + measured + ' days with scores';
}
/* The chart engine has no tooltip, so the population of each bar stands in text under the chart. */
function hileCountsText(hile) {
  return hile.labels.map((l, i) => l + ': ' + _hileBarTitle(hile.counts[i], hile.measured[i])).join(' · ');
}

/* ∅ A DAY WITH NO SESSION IS A GAP, NOT A NEIGHBOUR. The canvas places point i by its index, so a trend
   built from one label per session row closed up every day that held none: sessions on Nov 1, Nov 2 and
   Nov 20 drew the same path as Nov 1, 2 and 3. This puts one placeholder row on each UTC day between two
   sessions, every numeric field NaN, which the stroke already breaks on. Several sessions on one day keep
   one row each, and `_trendAxis` puts them on one x. Kept pure so tests/dex-tests.js can slice it out. */
function hrvDayAxis(rows) {
  const DAY = 86400000;
  const out = [];
  rows.forEach((r, i) => {
    if (i > 0) {
      const a = Math.floor(rows[i - 1]._date.getTime() / DAY);
      const b = Math.floor(r._date.getTime() / DAY);
      const morning = rows[i - 1].d_all_night !== true && r.d_all_night !== true;
      for (let d = a + 1; d < b; d++) {
        const g = { _gap: true, _morningGap: morning, _date: new Date(d * DAY) };
        Object.keys(rows[i - 1]).forEach((k) => {
          if (typeof rows[i - 1][k] === 'number') g[k] = NaN;
        });
        out.push(g);
      }
    }
    out.push(r);
  });
  return out;
}

/* ===== RENDER ALL CHARTS ===== */
function renderAllCharts(sessionRows, sm) {
  const rows = hrvDayAxis(sessionRows);
  const labs = rows.map((r) => r._date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }));
  _trendAxis = { labels: labs, days: rows.map((r) => Math.floor(r._date.getTime() / 86400000)) };
  const S = (k) =>
    smooth(
      rows.map((r) => r[k]),
      sm
    );
  const Sf = (fn) => smooth(rows.map(fn), sm);

  // OVERVIEW
  mkChart('ch_stressEnergy', labs, [
    { label: 'Stress', data: S('_stress'), borderColor: rgba('red', 1), backgroundColor: rgba('red', 0.1), fill: false },
    { label: 'Energy (Welltory)', data: S('_energy'), borderColor: rgba('green', 1), backgroundColor: rgba('green', 0.1), fill: false },
    { label: 'Divergence', data: Sf((r) => r.d_se_div), borderColor: rgba('yellow', 0.6), borderDash: [4, 2], fill: false }
  ]);
  mkChart('ch_hrv_sdnn', labs, [
    { label: 'HRV Score' + ' · ' + HRV_SCORE_SOURCE, data: S('_hrv'), borderColor: rgba('blue', 1), fill: false },
    { label: 'SDNN (ms)', data: S('_sdnn'), borderColor: rgba('purple', 1), fill: false }
  ]);
  mkChart(
    'ch_rmssd',
    labs,
    [
      { label: 'rMSSD (ms)', data: S('_rmssd'), borderColor: rgba('teal', 1), backgroundColor: rgba('teal', 0.1), fill: true },
      { label: 'ln(rMSSD)', data: Sf((r) => r.d_lnrmssd), borderColor: rgba('cyan', 1), fill: false, yAxisID: 'y2' }
    ],
    { y2: {} }
  );
  mkChart('ch_sns_psns', labs, [
    { label: 'SNS', data: S('_sns'), borderColor: rgba('red', 1), fill: false },
    { label: 'PSNS', data: S('_psns'), borderColor: rgba('green', 1), fill: false },
    { label: 'Coherence', data: S('_coherence'), borderColor: rgba('yellow', 0.8), borderDash: [3, 2], fill: false }
  ]);

  // OVERVIEW — tiered Advanced/Research graphs (Core/Advanced/Research disclosure)
  mkChart('ch_ov_lfhf', labs, [
    { label: 'LF/HF', data: Sf((r) => r.d_lfhf), borderColor: rgba('orange', 1), fill: false },
    hrvLimitLine('d_lfhf', 'lo', 'Lower opt', rows, 'green', hrvMorningBand),
    hrvLimitLine('d_lfhf', 'hi', 'Upper opt', rows, 'green', hrvMorningBand)
  ]);
  mkChart('ch_ov_si', labs, [{ label: 'Baevsky SI', data: Sf((r) => r.d_si), borderColor: rgba('orange', 1), backgroundColor: rgba('orange', 0.15), fill: true }]);
  mkChart('ch_ov_vei', labs, [{ label: 'Vagal Efficiency (rMSSD/HR)', data: Sf((r) => r.d_vei), borderColor: rgba('blue', 1), fill: false }, hrvLimitLine('d_vei', 'good', 'Optimal', rows, 'green')]);
  mkChart('ch_ov_dfa', labs, [{ label: 'DFA α1 proxy', data: Sf((r) => r.d_dfa_proxy), borderColor: rgba('blue', 1), fill: false }]);
  // ch_ov_age (Autonomic Age) + ch_ov_map (HRV→MAP) REMOVED 2026-06-23
  // (DEX-METRIC-REMOVAL-AUDIT 🔴 — population age-regression + cuffless BP from HRV).

  // TIME DOMAIN
  mkChart('ch_si', labs, [{ label: 'Baevsky SI', data: Sf((r) => r.d_si), borderColor: rgba('orange', 1), backgroundColor: rgba('orange', 0.15), fill: true }]);
  mkChart('ch_cv', labs, [{ label: 'CV %', data: Sf((r) => r.d_cv_calc), borderColor: rgba('cyan', 1), fill: false }]);
  mkChart('ch_rmssd_sdnn', labs, [
    { label: 'rMSSD/SDNN', data: Sf((r) => r.d_rmssd_sdnn), borderColor: rgba('purple', 1), fill: false },
    { label: 'Threshold 0.5', data: rows.map(() => 0.5), borderColor: rgba('yellow', 0.5), limit: true, borderDash: [4, 2], pointRadius: 0 },
    { label: 'Threshold 0.9', data: rows.map(() => 0.9), borderColor: rgba('green', 0.5), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  mkChart('ch_mxdmn_meanrr', labs, [{ label: 'MxDMn/MeanRR', data: Sf((r) => r.d_mxdmn_meanrr), borderColor: rgba('blue', 1), fill: false }]);
  mkChart('ch_se_div', labs, [{ label: '|Stress−Energy|', data: Sf((r) => r.d_se_div), borderColor: rgba('yellow', 1), backgroundColor: rgba('yellow', 0.1), fill: true }]);
  mkChart('ch_lnrmssd', labs, [{ label: 'ln(rMSSD)', data: Sf((r) => r.d_lnrmssd), borderColor: rgba('teal', 1), backgroundColor: rgba('teal', 0.1), fill: true }]);

  // FREQ DOMAIN
  mkChart('ch_lfhf', labs, [
    { label: 'LF/HF', data: Sf((r) => r.d_lfhf), borderColor: rgba('orange', 1), fill: false },
    hrvLimitLine('d_lfhf', 'lo', 'Lower opt', rows, 'green', hrvMorningBand),
    hrvLimitLine('d_lfhf', 'hi', 'Upper opt', rows, 'red', hrvMorningBand)
  ]);
  mkChart('ch_lfhf_nu', labs, [
    { label: 'HFnu', data: Sf((r) => r.d_hfnu), borderColor: rgba('green', 1), fill: false },
    { label: 'LFnu', data: Sf((r) => r.d_lfnu), borderColor: rgba('red', 1), fill: false }
  ]);
  mkChart('ch_vlf_pct', labs, [
    {
      label: 'VLF%',
      data: Sf((r) => r.d_vlf_pct),
      borderColor: rgba('purple', 1),
      backgroundColor: rows.map((r) => hrvGradeFill('d_vlf_pct', r.d_vlf_pct, 0.2, { good: 'purple' })),
      fill: true
    }
  ]);
  mkChart('ch_svi', labs, [
    { label: 'Sympathovagal Index', data: Sf((r) => r.d_svi), borderColor: rgba('blue', 1), fill: false },
    { label: 'Zero (balanced)', data: rows.map(() => 0), borderColor: rgba('yellow', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  mkChart('ch_spectral_ent', labs, [{ label: 'Spectral Entropy', data: Sf((r) => r.d_spectral_ent), borderColor: rgba('cyan', 1), fill: false }]);
  mkChart('ch_lfhf_total', labs, [{ label: '(LF+HF)/Total', data: Sf((r) => r.d_lfhf_totpow), borderColor: rgba('teal', 1), fill: false }]);

  // COMPOSITE
  mkChart('ch_ans_load', labs, [
    {
      label: 'ANS Load Score',
      data: Sf((r) => r.d_ans_load),
      borderColor: rgba('blue', 1),
      backgroundColor: rgba('blue', 0.15),
      fill: true
    }
  ]);
  mkChart('ch_coh_energy', labs, [{ label: 'Coherence×Energy', data: Sf((r) => r.d_coh_energy), borderColor: rgba('green', 1), fill: false }]);
  mkChart('ch_pti', labs, [{ label: 'Parasympathetic Tone Index', data: Sf((r) => r.d_pti), borderColor: rgba('teal', 1), fill: false }]);
  mkChart('ch_incoherent_stress', labs, [{ label: 'Stress×(1/Coherence)', data: Sf((r) => r.d_incoherent_stress), borderColor: rgba('orange', 1), fill: false }]);
  mkChart('ch_vei', labs, [{ label: 'Vagal Efficiency (rMSSD/HR)', data: Sf((r) => r.d_vei), borderColor: rgba('blue', 1), fill: false }, hrvLimitLine('d_vei', 'good', 'Optimal', rows, 'green')]);
  mkChart('ch_sdi', labs, [
    { label: 'Sympathetic Dominance', data: Sf((r) => r.d_sdi), borderColor: rgba('red', 1), fill: false },
    { label: 'Balanced (1.0)', data: rows.map(() => 1.0), borderColor: rgba('yellow', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);

  // ROLLING
  mkChart('ch_ari', labs, [
    {
      label: 'rMSSD vs baseline',
      data: Sf((r) => r.d_ari),
      borderColor: rgba('blue', 1),
      backgroundColor: rgba('blue', 0.15),
      fill: true
    },
    { label: 'Baseline (1.0)', data: rows.map(() => 1.0), borderColor: rgba('yellow', 0.6), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  mkChart('ch_sdnn_z', labs, [
    {
      label: 'SDNN Z-score',
      data: Sf((r) => r.d_sdnn_z),
      borderColor: rgba('blue', 1),
      backgroundColor: rows.map((r) => hrvGradeFill('d_sdnn_z', hrvSdnnZGraded(r), 0.15, { good: 'blue' })),
      fill: true
    },
    { label: '+1 SD', data: rows.map(() => 1), borderColor: rgba('green', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 },
    { label: '-1 SD', data: rows.map(() => -1), borderColor: rgba('red', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  mkChart(
    'ch_rmssd_rolling',
    labs,
    [
      { label: 'rMSSD (raw)', data: S('_rmssd'), borderColor: rgba('teal', 0.5), fill: false, borderDash: [2, 2] },
      { label: 'ln(rMSSD) 7d mean', data: Sf((r) => r.d_rmssd_rolling_ln), borderColor: rgba('cyan', 1), fill: false, borderWidth: 2, yAxisID: 'y2' }
    ],
    { y2: {} }
  );
  /* ∅ — THE MEAN COVERS THE MEASURED DAYS ONLY. The day count is drawn beside it, from the rows and
     never smoothed: a smoothed count is not a count. */
  mkChart(
    'ch_stress_mean7',
    labs,
    [
      { label: 'Stress 7d mean', data: Sf((r) => r.d_stress_mean7), borderColor: rgba('orange', 1), backgroundColor: rgba('orange', 0.15), fill: true },
      { label: 'Stress 7d n', data: rows.map((r) => r.d_stress_mean7_n), borderColor: rgba('blue', 0.8), borderDash: [4, 2], fill: false, yAxisID: 'y2' }
    ],
    { y2: { min: 0, max: 7 } }
  );
  mkChart('ch_rmssd_cv', labs, [{ label: '7d rMSSD CV%', data: Sf((r) => r.d_rmssd_cv7), borderColor: rgba('purple', 1), fill: false }]);
  mkChart('ch_stress_ac', labs, [
    { label: 'Stress Autocorrelation lag-1', data: Sf((r) => r.d_stress_ac), borderColor: rgba('yellow', 1), fill: false },
    { label: 'Zero', data: rows.map(() => 0), borderColor: rgba('yellow', 0.3), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);

  // POINCARÉ & TOICHI
  mkChart('ch_sd1_sd2', labs, [
    { label: 'SD1 (ms)', data: Sf((r) => r.d_sd1), borderColor: rgba('teal', 1), fill: false },
    { label: 'SD2 (ms)', data: Sf((r) => r.d_sd2), borderColor: rgba('purple', 1), fill: false }
  ]);
  mkChart('ch_sd1sd2_ratio', labs, [
    { label: 'SD1/SD2', data: Sf((r) => r.d_sd1_sd2), borderColor: rgba('cyan', 1), fill: false },
    hrvLimitLine('d_sd1_sd2', 'lo', 'Lower opt', rows, 'yellow'),
    hrvLimitLine('d_sd1_sd2', 'hi', 'Upper opt', rows, 'green')
  ]);
  mkChart('ch_cvi', labs, [{ label: 'CVI (Cardiac Vagal)', data: Sf((r) => r.d_cvi), borderColor: rgba('green', 1), backgroundColor: rgba('green', 0.1), fill: true }]);
  mkChart('ch_csi', labs, [{ label: 'CSI (Cardiac Sympathetic)', data: Sf((r) => r.d_csi), borderColor: rgba('red', 1), backgroundColor: rgba('red', 0.1), fill: true }]);
  // CVI vs CSI scatter
  if (charts['ch_cvi_csi_scatter']) charts['ch_cvi_csi_scatter'].destroy();
  charts['ch_cvi_csi_scatter'] = new Chart(document.getElementById('ch_cvi_csi_scatter'), {
    type: 'scatter',
    data: {
      datasets: [
        {
          label: 'CVI vs CSI',
          data: sessionRows.map((r) => ({ x: r.d_csi, y: r.d_cvi })),
          backgroundColor: sessionRows.map((r) => hrvGradeFill('d_abs', r.d_abs, 0.7)),
          pointRadius: 4
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: { legend: { labels: { color: '#6e85a8', font: { size: 10 } } } },
      scales: {
        x: { title: { display: true, text: 'CSI (Sympathetic →)', color: '#6e85a8' }, ticks: { color: '#3d5070' }, grid: { color: 'rgba(48,54,61,0.5)' } },
        y: { title: { display: true, text: 'CVI (Vagal ↑)', color: '#6e85a8' }, ticks: { color: '#6e85a8' }, grid: { color: 'rgba(48,54,61,0.5)' } }
      }
    }
  });
  mkChart(
    'ch_dfa_plaw',
    labs,
    [
      { label: 'DFA α1 proxy', data: Sf((r) => r.d_dfa_proxy), borderColor: rgba('blue', 1), fill: false },
      { label: 'Power Law Slope', data: Sf((r) => r.d_plaw), borderColor: rgba('yellow', 0.8), fill: false, yAxisID: 'y2' }
    ],
    { y2: {} }
  );
  // ch_auto_age (Autonomic Age) REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴).
  mkChart(
    'ch_vlf_hf_sai',
    labs,
    [
      { label: 'VLF/HF', data: Sf((r) => r.d_vlf_hf), borderColor: rgba('purple', 1), fill: false },
      hrvLimitLine('d_vlf_hf', 'warn', 'Threshold', rows, 'red'),
      { label: 'Spectral Asym.', data: Sf((r) => r.d_sai), borderColor: rgba('cyan', 0.8), fill: false, yAxisID: 'y2' }
    ],
    { y2: {} }
  );
  mkChart('ch_cai', labs, [
    { label: 'CAI √(SD1×SD2)', data: Sf((r) => r.d_cai), borderColor: rgba('green', 1), backgroundColor: rgba('green', 0.1), fill: true },
    hrvLimitLine('d_cai', 'good', 'Good', rows, 'green'),
    hrvLimitLine('d_cai', 'warn', 'Suppressed', rows, 'red')
  ]);

  // COGNITIVE & RESILIENCE
  mkChart('ch_efc', labs, [
    { label: 'EFC Readiness', data: Sf((r) => r.d_efc), borderColor: rgba('green', 1), backgroundColor: rgba('green', 0.1), fill: true },
    hrvLimitLine('d_efc', 'good', 'Good threshold', rows, 'green')
  ]);
  mkChart('ch_crs', labs, [{ label: 'Cardiac Resilience Score', data: Sf((r) => r.d_crs), borderColor: rgba('teal', 1), fill: false }]);
  mkChart('ch_abs', labs, [
    {
      label: 'Autonomic Balance Score',
      data: Sf((r) => r.d_abs),
      borderColor: rgba('blue', 1),
      backgroundColor: rows.map((r) => hrvGradeFill('d_abs', r.d_abs, 0.15)),
      fill: true
    },
    { label: 'Balanced (0)', data: rows.map(() => 0), borderColor: rgba('yellow', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  mkChart('ch_sfd', labs, [
    {
      label: 'Stress-Focus Dissociation',
      data: Sf((r) => r.d_sfd),
      borderColor: rgba('yellow', 1),
      backgroundColor: rows.map((r) => hrvGradeFill('d_sfd', r.d_sfd, 0.15)),
      fill: true
    },
    { label: 'Zero', data: rows.map(() => 0), borderColor: rgba('yellow', 0.3), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  mkChart('ch_focus_eff', labs, [{ label: 'Focus Efficiency', data: Sf((r) => r.d_focus_eff), borderColor: rgba('cyan', 1), fill: false }]);
  mkChart('ch_pns_eff', labs, [{ label: 'PNS Efficiency', data: Sf((r) => r.d_pns_eff), borderColor: rgba('purple', 1), fill: false }]);
  mkChart('ch_otr', labs, [
    {
      label: 'SNS/PSNS over pNN50 (capped 500)',
      data: Sf((r) => r.d_otr),
      borderColor: rgba('blue', 1),
      backgroundColor: rgba('blue', 0.1),
      fill: true,
      pointBackgroundColor: rgba('blue', 1),
      // A larger point marks a value at the cap. The size is a fact about the cap and not a verdict.
      pointRadius: rows.map((r) => (r.d_otr_sat ? 6 : 2))
    },
    { label: 'Saturated (500)', data: rows.map(() => 500), borderColor: rgba('blue', 0.3), limit: true, borderDash: [2, 4], pointRadius: 0 }
  ]);
  mkChart('ch_rmssd_circ', labs, [
    { label: 'rMSSD Raw', data: S('_rmssd'), borderColor: rgba('teal', 0.5), fill: false, borderDash: [3, 2] },
    { label: 'rMSSD Circadian-Adj.', data: Sf((r) => r.d_rmssd_circ), borderColor: rgba('teal', 1), fill: false, borderWidth: 2 }
  ]);
  mkChart(
    'ch_rsa_nn50',
    labs,
    [
      { label: 'RSA Proxy', data: Sf((r) => r.d_rsa), borderColor: rgba('blue', 1), fill: false },
      { label: 'NN50 estimate', data: Sf((r) => r.d_nn50), borderColor: rgba('green', 0.8), fill: false, yAxisID: 'y2' }
    ],
    { y2: {} }
  );

  // VO2MAX & BP CHARTS
  // VO2max trend
  const vo2gt = getProfile().vo2gt;
  mkChart('ch_vo2_trend', labs, [
    { label: 'VO2 Base (HR only)', data: S('d_vo2_base'), borderColor: rgba('blue', 0.6), borderDash: [3, 2], fill: false, pointRadius: 2 },
    { label: 'VO2 HRV-adj', data: S('d_vo2_hrv'), borderColor: rgba('green', 1), fill: false, borderWidth: 2 },
    { label: '7d Rolling Avg', data: S('d_vo2_roll7'), borderColor: rgba('cyan', 1), fill: false, borderDash: [5, 2], borderWidth: 2 },
    // ∅ — the profile answers 0 when no ground truth was entered, and 0 is not a VO₂. Then no line.
    ...(vo2gt > 0 ? [{ label: 'VO₂ Ground Truth', data: rows.map(() => vo2gt), borderColor: rgba('yellow', 0.7), limit: true, borderDash: [6, 3], pointRadius: 0, borderWidth: 1 }] : []),
    { ...hrvLimitLine('d_vo2_hrv', 'good', 'Excellent threshold', rows, 'teal'), borderDash: [2, 4], borderWidth: 1 }
  ]);
  // VO2max delta
  mkChart('ch_vo2_delta', labs, [
    {
      label: 'Delta from ground truth',
      data: S('d_vo2_delta'),
      borderColor: rgba('blue', 1),
      backgroundColor: rows.map((r) => hrvGradeFill('d_vo2_delta', r.d_vo2_delta, 0.2)),
      fill: true
    },
    { label: '+3 band', data: rows.map(() => HRV_BANDS.d_vo2_delta.good), borderColor: rgba('green', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 },
    { label: '-3 band', data: rows.map(() => HRV_BANDS.d_vo2_delta.warn), borderColor: rgba('red', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 },
    { label: 'Zero', data: rows.map(() => 0), borderColor: rgba('yellow', 0.5), limit: true, borderDash: [6, 2], pointRadius: 0 }
  ]);
  // VO2 vs HR scatter
  if (charts['ch_vo2_hr_scatter']) charts['ch_vo2_hr_scatter'].destroy();
  charts['ch_vo2_hr_scatter'] = new Chart(document.getElementById('ch_vo2_hr_scatter'), {
    type: 'scatter',
    data: {
      datasets: [
        {
          label: 'HR vs VO2',
          data: sessionRows.map((r) => ({ x: r._hr, y: r.d_vo2_hrv, label: r._date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) })),
          backgroundColor: sessionRows.map((r) => hrvGradeFill('_stress', r._stress, 0.75)),
          pointRadius: 5
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { labels: { color: '#6e85a8', font: { size: 10 } } },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const d = ctx.raw;
              return (d.label || '') + ' HR:' + d.x + ' VO2:' + d.y.toFixed(1);
            }
          }
        }
      },
      scales: {
        x: { title: { display: true, text: 'Resting HR (bpm)', color: '#6e85a8' }, ticks: { color: '#3d5070' }, grid: { color: 'rgba(48,54,61,0.5)' } },
        y: { title: { display: true, text: 'VO2max estimate', color: '#6e85a8' }, ticks: { color: '#6e85a8' }, grid: { color: 'rgba(48,54,61,0.5)' } }
      }
    }
  });
  // rMSSD modifier %
  mkChart('ch_vo2_rmssd_mod', labs, [
    {
      label: 'rMSSD modifier (%)',
      data: rows.map((r) => (!isNaN(r.d_vo2_hrv) && !isNaN(r.d_vo2_base) && r.d_vo2_base > 0 ? (r.d_vo2_hrv / r.d_vo2_base - 1) * 100 : NaN)),
      borderColor: rgba('purple', 1),
      /* Absence is NaN here, exactly as in `data` above — the two lines share a guard and
         must share an encoding. A night with no VO2 pair is not a 0 % modifier: `0 >= 0`
         painted it GREEN, i.e. absence read as improvement. Transparent is the honest
         colour for a point that carries no value (CLAUDE.md §∅). */
      backgroundColor: rows.map((r) => {
        const pct = !isNaN(r.d_vo2_hrv) && !isNaN(r.d_vo2_base) && r.d_vo2_base > 0 ? (r.d_vo2_hrv / r.d_vo2_base - 1) * 100 : NaN;
        return hrvGradeFill('d_vo2_mod_pct', pct, 0.2);
      }),
      fill: true
    },
    { label: 'Zero', data: rows.map(() => 0), borderColor: rgba('yellow', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);

  // BP CHARTS REMOVED 2026-06-21 (external-review WP-A) — cuffless BP from HRV is
  // indefensible; the six ch_sbp_*/ch_bp_* builders + their canvases were deleted.

  // CLINICAL
  mkChart('ch_bap', labs, [
    { label: 'Baevsky Adaptation Potential', data: Sf((r) => r.d_bap), borderColor: rgba('orange', 1), fill: false },
    hrvLimitLine('d_bap', 'good', 'Good threshold', rows, 'green')
  ]);
  mkChart('ch_ortho', labs, [{ label: 'Orthostatic Load (HR/SDNN)', data: Sf((r) => r.d_ortho), borderColor: rgba('red', 1), fill: false }]);
  mkChart('ch_pnn50_slope', labs, [
    {
      label: 'pNN50 7d slope',
      data: Sf((r) => r.d_pnn50_slope),
      borderColor: rgba('cyan', 1),
      backgroundColor: rows.map((r) => hrvGradeFill('d_pnn50_slope', r.d_pnn50_slope, 0.15)),
      fill: true
    },
    { label: 'Zero', data: rows.map(() => 0), borderColor: rgba('yellow', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  // New v2.5 rolling charts
  mkChart('ch_hrv_momentum', labs, [
    {
      label: 'HRV Momentum (14d slope)',
      data: Sf((r) => r.d_hrv_momentum),
      borderColor: rgba('teal', 1),
      backgroundColor: rows.map((r) => hrvGradeFill('d_hrv_momentum_dir', r.d_hrv_momentum_dir, 0.15)),
      fill: true
    },
    { label: 'Zero', data: rows.map(() => 0), borderColor: rgba('yellow', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  mkChart('ch_welfare', labs, [
    { label: 'Restoration Index', data: Sf((r) => r.d_welfare), borderColor: rgba('blue', 1), fill: false },
    hrvLimitLine('d_welfare', 'good', 'Good', rows, 'green'),
    hrvLimitLine('d_welfare', 'warn', 'Warn', rows, 'yellow')
  ]);
  barChart(
    'ch_recovery_debt',
    labs,
    [
      {
        label: 'Low rMSSD days',
        // An absent debt stays NaN, a gap, as every sibling chart keeps it. `|| 0` drew it as a green 0 bar.
        data: rows.map((r) => (Number.isFinite(r.d_recovery_debt) ? r.d_recovery_debt : NaN)),
        backgroundColor: rows.map((r) => debtColor(r.d_recovery_debt, 0.6)),
        borderColor: rows.map((r) => debtColor(r.d_recovery_debt, 1)),
        borderWidth: 1
      }
    ],
    { type: 'bar' }
  );
  mkChart('ch_rmssd_reactivity', labs, [
    {
      label: 'rMSSD Δ% (daily)',
      data: Sf((r) => r.d_rmssd_delta_pct),
      borderColor: rgba('orange', 1),
      backgroundColor: rows.map((r) => hrvGradeFill('d_rmssd_delta_pct', r.d_rmssd_delta_pct, 0.15)),
      fill: true
    },
    { label: 'Zero', data: rows.map(() => 0), borderColor: rgba('yellow', 0.4), limit: true, borderDash: [4, 2], pointRadius: 0 }
  ]);
  // High-stress/low-energy bar
  const hile = hileByMonth(sessionRows);
  barChart('ch_hile', hile.labels, [{ label: 'High-Stress days (of days with scores)', data: hile.counts, backgroundColor: rgba('red', 0.6), borderColor: rgba('red', 1), borderWidth: 1 }], {
    type: 'bar'
  });
  const hileNote = document.getElementById('hileCounts');
  if (hileNote) hileNote.textContent = hileCountsText(hile);

  // DISTRIBUTIONS & PATTERNS tab (histograms, weekday rhythm, correlation explorer + matrix)
  if (typeof renderPatterns === 'function') {
    try {
      renderPatterns();
    } catch (e) {
      console.warn('Patterns render failed:', e);
    }
  }
}

/* ===== DISTRIBUTIONS & PATTERNS ===== */
// Curated metric registry for the pickers (raw + derived). Each is a column on the row object.
const PATTERN_METRICS = [
  { key: '_rmssd', label: 'rMSSD (ms)' },
  { key: '_sdnn', label: 'SDNN (ms)' },
  { key: '_hr', label: 'Resting HR (bpm)' },
  { key: '_stress', label: 'Stress' },
  { key: '_energy', label: 'Energy (Welltory)' },
  { key: 'd_lnrmssd', label: 'ln(rMSSD)' },
  { key: 'd_lfhf', label: 'LF/HF' },
  { key: 'd_hfnu', label: 'HFnu (%)' },
  { key: 'd_si', label: 'Baevsky SI' },
  { key: 'd_sd1', label: 'SD1 (ms)' },
  { key: 'd_sd2', label: 'SD2 (ms)' },
  { key: 'd_cvi', label: 'CVI' },
  { key: 'd_csi', label: 'CSI' },
  { key: 'd_ans_load', label: 'ANS Load' },
  { key: 'd_vei', label: 'Vagal Efficiency' },
  { key: 'd_ari', label: 'rMSSD vs baseline' },
  { key: 'd_spectral_ent', label: 'Spectral Entropy' },
  { key: 'd_cai', label: 'CAI' },
  { key: 'd_vo2_hrv', label: 'VO₂max (HRV-adj)' }
];
// Smaller subset for the heatmap so the matrix stays readable
const HEATMAP_METRICS = ['_rmssd', '_sdnn', '_hr', '_stress', '_energy', 'd_lfhf', 'd_si', 'd_cvi', 'd_csi', 'd_ans_load', 'd_vo2_hrv'];

function _patMean(a) {
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN;
}
function _patMedian(a) {
  if (!a.length) return NaN;
  const s = a.slice().sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function _patStd(a) {
  if (a.length < 2) return NaN;
  const m = _patMean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - 1));
}
function _patVals(rows, key) {
  return rows.map((r) => r[key]).filter((v) => typeof v === 'number' && isFinite(v));
}
/* The label always comes from PATTERN_METRICS. A lookup that fails gives a literal and never the key,
   because the key is a select's value and three stat lines write this label through innerHTML. */
function _patLabel(key) {
  const m = PATTERN_METRICS.find((x) => x.key === key);
  return m ? m.label : 'unlisted metric';
}
function _patShort(key) {
  return _patLabel(key).replace(/\s*\(.*\)/, '');
}
const PAT_MIN_PAIRS = 3;
function _patPearson(xs, ys) {
  const px = [],
    py = [];
  // FOLLOWUPS-II §1: Number.isFinite (not global isFinite) so a null pair-member is dropped, not coerced to 0.
  // renderHeatmap feeds RAW nullable series here (rows.map(r=>r[k]) over HEATMAP_METRICS incl. _rmssd/_sdnn/_hr),
  // so isFinite(null)===true would let a blank cell enter as 0 and bias r. Scatter pre-filters → no-op there.
  for (let i = 0; i < xs.length; i++) {
    if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) {
      px.push(xs[i]);
      py.push(ys[i]);
    }
  }
  const n = px.length;
  if (n < PAT_MIN_PAIRS) return { r: NaN, n };
  const mx = _patMean(px),
    my = _patMean(py);
  let num = 0,
    dx = 0,
    dy = 0;
  for (let i = 0; i < n; i++) {
    const a = px[i] - mx,
      b = py[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  return { r: den ? num / den : NaN, n };
}
function _patFillSelect(sel, defKey) {
  if (!sel) return;
  if (!sel.dataset.filled) {
    sel.innerHTML = PATTERN_METRICS.map((m) => '<option value="' + m.key + '">' + m.label + '</option>').join('');
    sel.value = defKey;
    sel.dataset.filled = '1';
  }
}

function renderHistogram() {
  const rows = hrvChartRows(hrvPageRows()).rows;
  if (!rows.length) return;
  const sel = document.getElementById('histMetric');
  _patFillSelect(sel, '_rmssd');
  const key = sel ? sel.value : '_rmssd';
  const sub = document.getElementById('histStats');
  const vals = _patVals(rows, key);
  if (vals.length < 2) {
    if (sub) sub.textContent = 'not enough data';
    if (charts['ch_hist']) charts['ch_hist'].destroy();
    return;
  }
  // A loop over the values: a spread of a very long file stops the page.
  const min = vals.reduce((a, b) => Math.min(a, b), Infinity),
    max = vals.reduce((a, b) => Math.max(a, b), -Infinity);
  const nb = Math.min(14, Math.max(6, Math.round(Math.sqrt(vals.length))));
  const w = (max - min) / nb || 1;
  const bins = new Array(nb).fill(0);
  vals.forEach((v) => {
    let i = Math.floor((v - min) / w);
    if (i >= nb) i = nb - 1;
    if (i < 0) i = 0;
    bins[i]++;
  });
  /* The labels take their decimals from the BIN WIDTH. One decimal over a range of 0.1 printed the same
     label on four bins, and a real spread as "σ 0.0". */
  const dec = Math.max(max - min < 10 ? 1 : 0, Math.min(6, Math.ceil(-Math.log10(w))));
  const sdec = Math.max(1, dec);
  const labels = bins.map((_, i) => (min + i * w).toFixed(dec));
  const mean = _patMean(vals),
    med = _patMedian(vals),
    sd = _patStd(vals);
  /* M3 (qwen lead triage) — THE SERIES CARRIES THE BADGE, SO NAME THE SERIES. μ, median, σ and n
     went onto this card with no badge at all: the <p> around them is static markup, the bars the
     card draws live inside a canvas, and the owner exempts a caption only when a badge sits on
     every series it draws. These four numbers all describe ONE series — the metric the select
     holds — so one badge before that metric's name grades all four, and the name makes the
     badge's subject readable. The grade comes from the registry (hrvdex-registry.js), which this
     change taught to resolve the PATTERN_METRICS spellings. */
  if (sub) sub.innerHTML = evBadge(_patLabel(key)) + _patLabel(key) + ' · μ ' + mean.toFixed(sdec) + ' · median ' + med.toFixed(sdec) + ' · σ ' + sd.toFixed(sdec) + ' · n ' + vals.length;
  barChart(
    'ch_hist',
    labels,
    [{ label: _patLabel(key) + ' frequency', data: bins, backgroundColor: rgba('teal', 0.5), borderColor: rgba('teal', 1), borderWidth: 1, barPercentage: 1.0, categoryPercentage: 0.97 }],
    { yAxis: { title: { display: true, text: 'readings', color: '#6e85a8', font: { size: 9 } } } }
  );
}

function renderScatterExplorer() {
  const rows = hrvChartRows(hrvPageRows()).rows;
  if (!rows.length) return;
  const selX = document.getElementById('corrX'),
    selY = document.getElementById('corrY');
  _patFillSelect(selX, '_rmssd');
  _patFillSelect(selY, '_sdnn');
  const kx = selX ? selX.value : '_rmssd',
    ky = selY ? selY.value : '_sdnn';
  // FOLLOWUPS-II §1: Number.isFinite drops a null (blank transparent cell) instead of plotting it as a
  // (0,y) point; global isFinite(null)===true would drag the cloud + Pearson r toward the axes. A real 0 is kept.
  const pts = rows.map((r) => ({ x: r[kx], y: r[ky] })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const { r, n } = _patPearson(
    pts.map((p) => p.x),
    pts.map((p) => p.y)
  );
  // A metric that holds one value has no correlation. That is a different reason from too few pairs.
  const still = [
    ['x', kx],
    ['y', ky]
  ]
    .filter(([axis]) => pts.length && pts.every((p) => p[axis] === pts[0][axis]))
    .map(([, k]) => _patShort(k));
  const sub = document.getElementById('corrStats');
  if (sub) {
    if (isFinite(r) && !still.length) {
      const strength = Math.abs(r) > 0.7 ? 'strong' : Math.abs(r) > 0.4 ? 'moderate' : Math.abs(r) > 0.2 ? 'weak' : 'negligible';
      const col = Math.abs(r) > 0.4 ? (r > 0 ? 'var(--status-ok)' : 'var(--status-concern)') : 'var(--text2)';
      /* The same defect as M3 on the sibling card, which the triage did not flag: Pearson r is a
         statistic over TWO series, so both series are named and both carry their own registry
         grade. r takes no badge of its own — it is not a metric, and the pair above it states
         what the reader may trust. */
      sub.innerHTML =
        evBadge(_patLabel(kx)) +
        _patShort(kx) +
        ' vs ' +
        evBadge(_patLabel(ky)) +
        _patShort(ky) +
        ' · Pearson r = <strong style="color:' +
        col +
        '">' +
        r.toFixed(2) +
        '</strong> · ' +
        strength +
        (r < 0 ? ' (inverse)' : '') +
        ' · n ' +
        n;
    } else
      sub.textContent =
        pts.length >= PAT_MIN_PAIRS && still.length ? still.join(' and ') + (still.length > 1 ? ' do' : ' does') + ' not change here, so there is no correlation · n ' + n : 'not enough paired data';
  }
  if (charts['ch_corr']) charts['ch_corr'].destroy();
  const cv = document.getElementById('ch_corr');
  if (!cv) return;
  charts['ch_corr'] = new Chart(cv, {
    type: 'scatter',
    data: { datasets: [{ label: _patShort(kx) + ' vs ' + _patShort(ky), data: pts, backgroundColor: rgba('cyan', 0.6), borderColor: rgba('cyan', 1), pointRadius: 4, pointHoverRadius: 6 }] },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      animation: { duration: 300 },
      plugins: { legend: { labels: { color: '#6e85a8', font: { size: 10 } } } },
      scales: {
        x: { title: { display: true, text: _patLabel(kx), color: '#6e85a8', font: { size: 10 } }, ticks: { color: '#3d5070', font: { size: 9 } }, grid: { color: 'rgba(30,45,66,0.6)' } },
        y: { title: { display: true, text: _patLabel(ky), color: '#6e85a8', font: { size: 10 } }, ticks: { color: '#6e85a8', font: { size: 9 } }, grid: { color: 'rgba(30,45,66,0.6)' } }
      }
    }
  });
}

const PATTERN_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
function renderWeekday() {
  const rows = hrvChartRows(hrvPageRows()).rows;
  if (!rows.length) return;
  const sel = document.getElementById('wdMetric');
  _patFillSelect(sel, '_rmssd');
  const key = sel ? sel.value : '_rmssd';
  const buckets = PATTERN_WEEKDAYS.map(() => []);
  // FOLLOWUPS-II §1: a blank transparent cell is null; isFinite(null)===true would push it as a 0 and
  // deflate that weekday's average. typeof-number drops null/NaN but keeps a genuine 0 (e.g. pNN50).
  rows.forEach((r) => {
    const v = r[key];
    if (!(typeof v === 'number' && isFinite(v))) return;
    let d = r._date.getUTCDay();
    d = (d + 6) % 7;
    buckets[d].push(v);
  });
  const avgs = buckets.map((b) => (b.length ? _patMean(b) : NaN));
  const sub = document.getElementById('wdStats');
  const finite = avgs.filter(isFinite);
  if (sub) {
    if (finite.length >= 2) {
      let hi = -Infinity,
        lo = Infinity,
        hiD = '',
        hiN = 0,
        loN = 0,
        loD = '';
      avgs.forEach((v, i) => {
        if (isFinite(v)) {
          if (v > hi) {
            hi = v;
            hiD = PATTERN_WEEKDAYS[i];
            hiN = buckets[i].length;
          }
          if (v < lo) {
            lo = v;
            loD = PATTERN_WEEKDAYS[i];
            loN = buckets[i].length;
          }
        }
      });
      // The third card of the same shape: two weekday averages of one series, so the series is named
      // once and graded once. The two days carry no status colour: the highest day is the worst day for
      // Stress and the best day for rMSSD.
      sub.innerHTML =
        evBadge(_patLabel(key)) +
        _patLabel(key) +
        ' · highest <strong>' +
        hiD +
        '</strong> (' +
        hi.toFixed(1) +
        ', n ' +
        hiN +
        ') · lowest <strong>' +
        loD +
        '</strong> (' +
        lo.toFixed(1) +
        ', n ' +
        loN +
        ')';
    } else sub.textContent = 'not enough data';
  }
  barChart(
    'ch_weekday',
    PATTERN_WEEKDAYS,
    [
      {
        label: 'Avg ' + _patLabel(key),
        data: avgs.map((v) => (isFinite(v) ? +v.toFixed(2) : null)),
        backgroundColor: PATTERN_WEEKDAYS.map((_, i) => (i >= 5 ? rgba('purple', 0.55) : rgba('blue', 0.55))),
        borderColor: PATTERN_WEEKDAYS.map((_, i) => (i >= 5 ? rgba('purple', 1) : rgba('blue', 1))),
        borderWidth: 1
      }
    ],
    { yAxis: {} }
  );
}

/* ∅ — THE COVERAGE TRAVELS WITH THE CORRELATION. `_patPearson` answers `{ r, n }`, renderHeatmap
   bound only `res.r`, and a cell over 3 surviving pairs painted exactly like one over 40: same
   text, same saturation, same tooltip. CLAUDE.md §∅ asks a reduced coverage to annotate, and the
   sibling scatter consumer already appends `' · n ' + n`. This helper carries the pair count
   into every cell tooltip, the diagonal included, and it reports an absent count as absent rather
   than as 0. ABSENCE-SURVEY row 64f6cbb7d28f. */
function _patCellTitle(labX, labY, r, n) {
  return labX + ' ↔ ' + labY + ': r=' + (isFinite(r) ? r.toFixed(2) : 'n/a') + ' · n ' + (Number.isFinite(n) ? n : 'n/a');
}
function _patHeatColor(r) {
  if (!isFinite(r)) return 'rgba(120,140,170,0.05)';
  const a = Math.min(1, Math.abs(r));
  return r >= 0 ? 'rgba(0,201,177,' + (0.1 + 0.8 * a).toFixed(3) + ')' : 'rgba(255,79,94,' + (0.1 + 0.8 * a).toFixed(3) + ')';
}
/* ∅ A7 — THE DIAGONAL ANSWERED r=1.00 OVER NOTHING. `_patPearson` refuses below PAT_MIN_PAIRS
   surviving pairs and answers `{ r: NaN, n }`, and the i===j cell skipped it and wrote r=1, so a
   metric measured on one night read as a perfect correlation. A self-correlation owes the same
   floor as every other pair. Shrike ABS-hrvdex-render-app A7. */
function _patDiagonal(vals) {
  const n = vals.filter((v) => Number.isFinite(v)).length;
  return n < PAT_MIN_PAIRS ? { r: NaN, n } : { r: 1, n };
}
/* 🎫 A8 — ELEVEN GRADED SERIES, NO BADGE. The matrix drew both header rails bare, while the
   three sibling pattern cards grade the same metrics through `evBadge(_patLabel(key))`. CLAUDE.md
   §🎫 asks every surfaced number to carry a badge, and a correlation is a number. This builder
   serves the column rail and the row rail from one place. */
function _patHeatHeader(key) {
  return evBadge(_patLabel(key)) + _patShort(key);
}
function renderHeatmap() {
  const el = document.getElementById('corrHeatmap');
  if (!el) return;
  const rows = hrvChartRows(hrvPageRows()).rows;
  if (!rows.length) {
    el.innerHTML = '';
    return;
  }
  const keys = HEATMAP_METRICS;
  const series = keys.map((k) => rows.map((r) => r[k]));
  const n = keys.length;
  let html = '<table class="heatmap"><thead><tr><th></th>';
  keys.forEach((k) => (html += '<th><span>' + _patHeatHeader(k) + '</span></th>'));
  html += '</tr></thead><tbody>';
  for (let i = 0; i < n; i++) {
    html += '<tr><th>' + _patHeatHeader(keys[i]) + '</th>';
    for (let j = 0; j < n; j++) {
      const res = i === j ? _patDiagonal(series[i]) : _patPearson(series[i], series[j]);
      const r = res.r;
      let txt = '';
      if (isFinite(r)) txt = i === j ? '1' : r.toFixed(2).replace(/^0\./, '.').replace(/^-0\./, '-.');
      const tc = isFinite(r) && Math.abs(r) > 0.55 ? '#fff' : 'var(--text2)';
      html += '<td title="' + _patCellTitle(_patShort(keys[i]), _patShort(keys[j]), r, res.n) + '" style="background:' + _patHeatColor(r) + ';color:' + tc + '">' + txt + '</td>';
    }
    html += '</tr>';
  }
  html += '</tbody></table>';
  el.innerHTML = html;
}

function renderPatterns() {
  renderHistogram();
  renderScatterExplorer();
  renderWeekday();
  renderHeatmap();
}

/* ===== TABLE ===== */
/* `csv` keeps the header that the CSV export has always written, where the page shows a new name. A file
   exported before the rename and one exported after it then have the same header, and the router still
   knows the table as one of ours (signal-adapters.js reads its first names). */
const TABLE_COLS = [
  {
    key: '_date',
    label: 'Date',
    fmt: (v) => (v instanceof Date ? v.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit', timeZone: 'UTC' }) + hrvClockText(v) : '')
  },
  { key: 'd_cv_calc', label: 'CV%', fmt: (v) => fmtU(fmt1, v, '%'), color: hrvPill('d_cv_calc') },
  { key: '_stress', label: 'Stress', fmt: (v) => fmt1(v), color: hrvPill('_stress') },
  { key: '_energy', label: 'Energy (Welltory)', csv: 'Energy', fmt: (v) => fmt1(v), color: hrvPill('_energy') },
  { key: '_sdnn', label: 'SDNN', fmt: (v) => fmtU(fmt1, v, 'ms') },
  { key: '_rmssd', label: 'rMSSD', fmt: (v) => fmtU(fmt1, v, 'ms') },
  { key: 'd_lnrmssd', label: 'ln(rMSSD)', fmt: (v) => fmt2(v) },
  { key: 'd_si', label: 'Baevsky SI', fmt: (v) => fmt0(v), color: hrvPill('d_si') },
  { key: 'd_rmssd_sdnn', label: 'rMSSD/SDNN', fmt: (v) => fmt2(v) },
  { key: 'd_lfhf', label: 'LF/HF', fmt: (v) => fmt2(v), gradeBy: (r) => (hrvMorningBand(r) ? r.d_lfhf : null), color: hrvPill('d_lfhf') },
  { key: 'd_hfnu', label: 'HFnu', fmt: (v) => fmtU(fmt1, v, '%') },
  { key: 'd_lfnu', label: 'LFnu', fmt: (v) => fmtU(fmt1, v, '%') },
  { key: 'd_vlf_pct', label: 'VLF%', fmt: (v) => fmtU(fmt1, v, '%'), color: hrvPill('d_vlf_pct') },
  { key: 'd_svi', label: 'SVI', fmt: (v) => fmt2(v) },
  { key: 'd_spectral_ent', label: 'SpectralEnt', fmt: (v) => fmt3(v) },
  { key: 'd_ans_load', label: 'ANS Load', fmt: (v) => fmt2(v) },
  { key: 'd_vei', label: 'VEI', fmt: (v) => fmt2(v), color: hrvPill('d_vei') },
  { key: 'd_pti', label: 'PTI', fmt: (v) => fmt2(v) },
  { key: 'd_ari', label: 'rMSSD vs baseline', csv: 'Recov Index', fmt: (v) => fmt2(v) },
  { key: 'd_ari_n', label: 'rMSSD vs baseline n', csv: 'Recov Index n', fmt: (v) => fmt0(v) },
  { key: 'd_sdnn_z', label: 'SDNN Z', fmt: (v) => fmt2(v), gradeBy: (r) => hrvSdnnZGraded(r), color: hrvPill('d_sdnn_z') },
  { key: 'd_stress_mean7', label: 'Stress 7d mean', fmt: (v) => fmt1(v) },
  // ∅ the mean covers the window's MEASURED days, so its coverage count travels beside it
  // through this table and through the CSV/JSONL keys (row hrvdex-dsp.js:886).
  { key: 'd_stress_mean7_n', label: 'Stress 7d n', fmt: (v) => fmt0(v) },
  { key: 'd_rmssd7_n', label: 'rMSSD 7d n', fmt: (v) => fmt0(v) },
  { key: 'd_rmssd7_beats_n', label: 'rMSSD 7d beats n', fmt: (v) => fmt0(v) },
  { key: 'd_stress_ac_n', label: 'Stress AC n', fmt: (v) => fmt0(v) },
  { key: 'd_pnn50_7_n', label: 'pNN50 7d n', fmt: (v) => fmt0(v) },
  { key: 'd_rmssd_cv7', label: 'rMSSD CV%', fmt: (v) => fmtU(fmt1, v, '%') },
  { key: 'd_bap', label: 'BAP (full)', fmt: (v) => fmt2(v), color: hrvPill('d_bap') },
  { key: 'd_hile', label: '⚑ Hi-Stress', fmt: (v) => _hileCell(v), noColor: true },
  { key: 'd_sd1', label: 'SD1 (ms)', fmt: (v) => fmt1(v) },
  { key: 'd_sd2', label: 'SD2 (ms)', fmt: (v) => fmt1(v) },
  { key: 'd_sd1_sd2', label: 'SD1/SD2', fmt: (v) => fmt3(v), color: hrvPill('d_sd1_sd2') },
  { key: 'd_cvi', label: 'CVI', fmt: (v) => fmt2(v) },
  { key: 'd_csi', label: 'CSI', fmt: (v) => fmt3(v) },
  { key: 'd_abs', label: 'ABS', fmt: (v) => fmt3(v) },
  { key: 'd_efc', label: 'EFC', fmt: (v) => fmt3(v), color: hrvPill('d_efc') },
  { key: 'd_crs', label: 'Resilience', fmt: (v) => fmt4(v) },
  { key: 'd_sfd', label: 'Stress-Focus Δ', fmt: (v) => fmt1(v) },
  { key: 'd_focus_eff', label: 'Focus Eff', fmt: (v) => fmt3(v) },
  { key: 'd_otr', label: 'SNS/PSNS over pNN50', csv: 'OTR Index', fmt: (v) => fmt1(v) },
  { key: 'd_rmssd_circ', label: 'rMSSD Circ.Adj', fmt: (v) => fmtU(fmt1, v, 'ms') },
  { key: 'd_nn50', label: 'NN50 est.', fmt: (v) => fmt0(v) },
  /* d_auto_age (Auto Age) row REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴) */
  { key: 'd_dfa_proxy', label: 'DFA α1~', fmt: (v) => fmt3(v) },
  { key: 'd_plaw', label: 'Power Slope', fmt: (v) => fmt3(v) },
  { key: 'd_vlf_hf', label: 'VLF/HF', fmt: (v) => fmt2(v), color: hrvPill('d_vlf_hf') },
  { key: 'd_sai', label: 'Spec.Asym', fmt: (v) => fmt3(v) },
  { key: 'd_pns_eff', label: 'PNS Eff', fmt: (v) => (isNaN(v) ? '—' : fmt2(v)), color: hrvPill('d_pns_eff') },
  { key: 'd_rsa', label: 'RSA Proxy', fmt: (v) => fmt1(v) },
  { key: 'd_vo2_base', label: 'VO2 Base', fmt: (v) => fmt1(v) },
  { key: 'd_vo2_hrv', label: 'VO2 HRV-adj', fmt: (v) => fmt1(v), color: hrvPill('d_vo2_hrv') },
  { key: 'd_vo2_roll7', label: 'VO2 7d Avg', fmt: (v) => fmt1(v) },
  { key: 'd_vo2_delta', label: 'VO2 Delta GT', fmt: (v) => (isNaN(v) ? '—' : (v > 0 ? '+' : '') + fmt1(v)) },
  { key: 'd_vo2_cat', label: 'VO2 Category', fmt: (v) => v || '—' },
  /* SBP Est / DBP Est / SBP Lo / SBP Hi / BP Risk / dSBP columns REMOVED (external-review WP-A,
     completing the DSP removal): the DSP no longer computes d_sbp_est/d_dbp_est/d_bp_risk/d_sbp_lo/
     d_sbp_hi/d_delta_sbp (cuffless BP from HRV — a population regression that does not survive its
     disclaimer), so these table cells rendered a permanent unbadged '—mmHg'. The PulseDex sibling
     rows were already removed. See hrvdex-dsp.js removal note + DEX-METRIC-REMOVAL-AUDIT-BRIEF.md. */
  { key: 'd_cai', label: 'CAI (ms)', fmt: (v) => fmt1(v), color: hrvPill('d_cai') },
  { key: 'd_welfare', label: 'Restoration Index', csv: 'Welfare Idx', fmt: (v) => fmt1(v), color: hrvPill('d_welfare') },
  { key: 'd_rmssd_delta_pct', label: 'rMSSD Δ% ¹', fmt: (v) => (v == null || isNaN(v) ? '—' : (v > 0 ? '+' : '') + fmt1(v) + '%'), color: hrvPill('d_rmssd_delta_pct') },
  { key: 'd_hrv_momentum_n', label: 'HRV Momentum n', fmt: (v) => fmt0(v) },
  { key: 'd_hrv_momentum', label: 'HRV Momentum', fmt: (v) => (isNaN(v) ? '—' : fmt4(v)), gradeBy: 'd_hrv_momentum_dir', color: hrvPill('d_hrv_momentum_dir') },
  { key: 'd_recovery_debt', label: 'Low rMSSD days 14d', csv: 'Recov Debt 14d', fmt: (v) => (isNaN(v) ? '—' : fmt0(v)) },
  { key: 'd_recovery_debt_n', label: 'Low rMSSD days n', csv: 'Recov Debt n', fmt: (v) => fmt0(v) }
];
// FOLLOWUPS-II §1: guard null explicitly. A nullable transparent field (_sdnn/_rmssd, numOrNull) reaches
// these via renderTable's fmt; isNaN(null)===false would fall through to null.toFixed() and THROW (a crash
// regression from Finding 1, when blanks became null instead of 0). A real 0 still formats (0 != null).
const fmt0 = (v) => (v == null || isNaN(v) ? '—' : Math.round(v).toString());
const fmt4 = (v) => (v == null || isNaN(v) ? '—' : v.toFixed(4));
const fmt1 = (v) => (v == null || isNaN(v) ? '—' : v.toFixed(1));
const fmt2 = (v) => (v == null || isNaN(v) ? '—' : v.toFixed(2));
const fmt3 = (v) => (v == null || isNaN(v) ? '—' : v.toFixed(3));
/* ∅ — THE UNIT BELONGS TO THE MEASURED ARM. `fmt1(v) + 'ms'` printed `—ms` for a day with no value:
   the dash said "absent" and the unit said "a quantity". `fmtU` adds the unit only to a formatted
   value. */
const fmtU = (f, v, u) => {
  const t = f(v);
  return t === '—' ? t : t + u;
};

/* §∅ A MEASURED `0` IS NOT AN UNMEASURED DAY. `d_hile` is 1 (high-stress and low-energy), 0 (measured
   and neither) or NaN (no subjective scores that day, hrvdex-dsp.js). The cell's truthy ternary
   answered the same grey dash for 0 and NaN, so this table could not tell a measured "not
   high-stress" from a day with nothing to measure, while fmt0-fmt4 above answer the dash only for
   null or NaN. Kept pure so tests/dex-tests.js can slice it out and pin all three states. */
function _hileCell(v) {
  if (v == null || !isFinite(v)) return '<span class="pill pill-gray">—</span>';
  return v ? '<span class="pill pill-red">YES</span>' : '<span class="pill pill-gray">NO</span>';
}

function pillClass(colorFn, val) {
  const c = colorFn ? colorFn(val) : '';
  return c ? `pill pill-${c}` : '';
}

/* ∅ A4 — THE TABLE STOPPED AT 60 ROWS AND SAID SO NOWHERE. `slice(0, 60)` dropped every older
   night with no line on the page, so a 200-night import read as a 60-night one. CLAUDE.md §∅ asks
   a reduced coverage to annotate, so the cap is named once here and the count reaches the caption.
   Shrike ABS-hrvdex-render-app A4. */
const HRV_TABLE_CAP = 60;
function hrvTableCountText(total, cap) {
  const c = Number.isFinite(cap) ? cap : HRV_TABLE_CAP;
  if (!Number.isFinite(total)) return 'No reading count for this scope.';
  return total > c ? c + ' of ' + total + ' readings, the most recent first.' : total + ' of ' + total + ' readings.';
}
function renderTable(rows) {
  const thead = document.getElementById('tableHead');
  const tbody = document.getElementById('tableBody');
  if (!thead || !tbody) return;
  // Full-metrics table headers honor the coverage mandate: a real metric resolves its registry grade;
  // an unresolved-but-real column gets the honest EXPERIMENTAL floor (fallback=true, the fleet default),
  // while pure metadata (Date) stays bare via HrvRegistry's _META_DENY. Registry aliases (hrvdex-registry.js)
  // resolve every drifted TABLE_COLS label to its graded id so nothing under-claims 'experimental'.
  thead.innerHTML = TABLE_COLS.map((c) => `<th>${evBadge(c.label)}${c.label}</th>`).join('');
  const displayRows = [...rows].reverse().slice(0, HRV_TABLE_CAP);
  const cnt = document.getElementById('tableCount');
  if (cnt) cnt.textContent = hrvTableCountText(rows.length);
  tbody.innerHTML = displayRows
    .map(
      (r) =>
        '<tr>' +
        TABLE_COLS.map((c) => {
          const shown = r[c.key];
          const displayed = (c.fmt ? c.fmt(shown) : shown != null ? shown : '—') + (c.key === '_date' && r._synthetic === true ? ' · synthetic' : '');
          // JAY-HRV-3 — a column may grade a sibling field (a key) or read its grade from the row (a function). The value prints.
          const raw = typeof c.gradeBy === 'function' ? c.gradeBy(r) : c.gradeBy ? r[c.gradeBy] : shown;
          /* ∅ A NaN IS A `number`, SO THIS GATE LET THE TABLE PAINT EVERY ABSENCE. `typeof raw ===
             'number'` stopped a null and let NaN through, and every `d_*` producer in hrvdex-dsp.js
             answers NaN when its inputs were not measured. The ladder below then fell to its LAST
             arm, because every comparison against NaN is false, and the cell wore that colour over
             an em-dash. Measured on this source: 54 columns, 25 of them graded, and a NaN took red
             on 20, green on 3 and yellow on 1. 23 of the 25 keys have a NaN-writing producer. The
             KPI strip was repaired first (hunt-record row R-3) and the census that
             guards it reads `renderKPIs` alone, so the table kept the same defect.
             `Number.isFinite` is the predicate `kdelta` already uses. It also drops an Infinity,
             which is a fabrication rather than a reading. A real 0 stays a measurement and still
             reaches the ladder. */
          const cls = c.color && !c.noColor && Number.isFinite(raw) ? pillClass(c.color, raw) : '';
          return `<td>${cls ? `<span class="${cls}">${displayed}</span>` : displayed}</td>`;
        }).join('') +
        '</tr>'
    )
    .join('');
}

function renderCardiovascularResearch(rows) {
  if (!rows || !rows.length) return;
  // Render each chart if its canvas exists

  // ch_htn_pattern (HRV→hypertension-risk) REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴).

  /* ∅ — MARK EVERY POINT WHOSE SYMPATHETIC LEG WAS NEVER MEASURED. computeCAMQ raises its
     LF/HF penalty only when the row carries both bands, so a spectrum-less night reaches this chart
     with no sympathetic correction and used to look exactly like a measured LF/HF of 1.0. The point
     now carries SHAPE and colour, because colour alone fails a colour-blind reader, and the card
     note names what the marker means. Row hrvdex-dsp.js:1076 of ABSENCE-SURVEY-2026-09-22.
     One pass also replaces two passes that called computeCAMQ over the same rows twice.
     The parasympathetic leg is marked too: a score over fewer than three indicators draws a triangle,
     a score that lacks both draws a star, and the tooltip states the count. */
  var camqPts = [];
  var camqDay = function (r) {
    return Math.floor(r._date.getTime() / 86400000);
  };
  var camqScored = {};
  rows.forEach(function (r) {
    if (computeCAMQ(r) != null) camqScored[camqDay(r)] = true;
  });
  rows.forEach(function (r) {
    var v = computeCAMQ(r);
    if (v == null) {
      /* A day with rows and no score keeps ONE empty slot. Without it the chart ended at the last score,
         and the reader did not see that the newest days have none. */
      if (camqScored[camqDay(r)]) return;
      camqScored[camqDay(r)] = true;
      camqPts.push({ _gap: true, _date: r._date, v: NaN });
      return;
    }
    camqPts.push({ _date: r._date, v: v, symp: camqSympMeasured(r), para: camqParaCount(r) });
  });
  /* ∅ A DAY WITH NO CAMQ SCORE IS A GAP. The canvas places point i by its index, so a day with no
     score closed up and the line ran through it. `hrvDayAxis` adds one NaN slot on each empty day,
     and the stroke breaks there. The trend charts take the same axis (#7091). */
  camqPts = hrvDayAxis(camqPts);
  var camqDates = camqPts.map(function (p) {
    return p._date;
  });
  var camqScores = camqPts.map(function (p) {
    return p.v;
  });
  drawSimpleLine('ch_camq', camqDates, camqScores, {
    label: 'CAMQ',
    yMin: 0,
    yMax: 100,
    pointColors: camqPts.map(function (p) {
      return p.symp && p.para === 3 ? '#3DE0D0' : '#9FB0C3';
    }),
    pointStyles: camqPts.map(function (p) {
      if (p.para === 3) return p.symp ? 'circle' : 'crossRot';
      return p.symp ? 'triangle' : 'star';
    }),
    pointRadii: camqPts.map(function (p) {
      return p.symp && p.para === 3 ? 2 : 4;
    }),
    bands: [
      { from: 60, to: 100, color: 'rgba(57,217,138,.06)' },
      { from: 30, to: 60, color: 'rgba(255,184,77,.06)' },
      { from: 0, to: 30, color: 'rgba(255,107,122,.06)' }
    ]
  });

  var camqNote = document.getElementById('camqCounts');
  if (camqNote) camqNote.textContent = camqCountsText(camqPts);

  // ch_map_est (HRV→MAP regression) REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴).
}
/* How many scores stand on 3, 2 or 1 indicators, and how many have no sympathetic correction. The
   chart shows the case of each point by its shape, and this line gives the counts. */
function camqCountsText(pts) {
  const scored = pts.filter((p) => !p._gap);
  if (!scored.length) return 'No CAMQ score.';
  const parts = [3, 2, 1, 0].map((k) => [k, scored.filter((p) => p.para === k).length]).filter((x) => x[1] > 0);
  const bare = scored.filter((p) => !p.symp).length;
  return (
    scored.length +
    (scored.length === 1 ? ' score: ' : ' scores: ') +
    parts.map((x) => x[1] + ' from ' + x[0] + ' of 3 parasympathetic indicators').join(', ') +
    '. Without a sympathetic correction: ' +
    bare +
    '.'
  );
}

/* HS-1 (Tern batch 144 F1) — the CAMQ card names three bands in its legend, and the chart drew
   none: `drawSimpleLine` never read `opts.bands`. This gives one rectangle per band, clipped to the
   plot area. `yPix` maps a value to a pixel row, so the suite reads the geometry with a stub scale. */
function hrvBandRects(bands, yPix, area) {
  if (!Array.isArray(bands) || typeof yPix !== 'function' || !area) return [];
  const out = [];
  bands.forEach((b) => {
    if (!b || !Number.isFinite(b.from) || !Number.isFinite(b.to)) return;
    const y0 = Math.max(area.top, Math.min(area.bottom, yPix(Math.max(b.from, b.to))));
    const y1 = Math.max(area.top, Math.min(area.bottom, yPix(Math.min(b.from, b.to))));
    if (!(y1 > y0)) return;
    out.push({ x: area.left, y: y0, w: area.right - area.left, h: y1 - y0, color: b.color });
  });
  return out;
}

// Minimal Chart.js-compatible line renderer (uses existing Chart.js if loaded)
function drawSimpleLine(canvasId, dates, values, opts) {
  var canvas = document.getElementById(canvasId);
  if (!canvas || typeof Chart === 'undefined') return;
  opts = opts || {};
  // Destroy existing chart on this canvas if any
  if (canvas._chart) {
    try {
      canvas._chart.destroy();
    } catch {}
  }
  var ctx = canvas.getContext('2d');
  var labels = dates.map(function (d) {
    if (d instanceof Date) return d.toLocaleDateString(undefined, { timeZone: 'UTC' });
    return String(d);
  });
  canvas._chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: opts.label || 'value',
          data: values,
          borderColor: '#3DE0D0',
          backgroundColor: 'rgba(61,224,208,.08)',
          tension: 0.3,
          // Per-point overrides let a caller mark the points whose coverage differs; each falls
          // back to the single value every other chart on this page already draws.
          pointRadius: opts.pointRadii || 2,
          pointBackgroundColor: opts.pointColors || '#3DE0D0',
          pointStyle: opts.pointStyles || 'circle',
          borderWidth: 2,
          fill: true
        }
      ]
    },
    // The band fills paint before the series, so the line and its points sit on top of them.
    plugins: opts.bands
      ? [
          {
            id: 'hrvBands',
            beforeDatasetsDraw: function (chart) {
              const c = chart.ctx;
              c.save();
              hrvBandRects(
                opts.bands,
                function (v) {
                  return chart.scales.y.getPixelForValue(v);
                },
                chart.chartArea
              ).forEach(function (rc) {
                c.fillStyle = rc.color;
                c.fillRect(rc.x, rc.y, rc.w, rc.h);
              });
              c.restore();
            }
          }
        ]
      : [],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        y: {
          min: opts.yMin,
          max: opts.yMax,
          ticks: { color: '#9FB0C3' },
          grid: { color: 'rgba(255,255,255,.05)' }
        },
        x: {
          ticks: { color: '#9FB0C3', maxTicksLimit: 8 },
          grid: { color: 'rgba(255,255,255,.03)' }
        }
      }
    }
  });
}
// ═══ end Cardiovascular Research Pattern ═══

// ESM-MIGRATION deep-3: render is now an ES module, so its top-level declarations are
// module-scoped. Publish the cross-file surface — hrvdex-dsp (setStatus/rerender reach-ins),
// hrvdex-app, hrvdex-profile and the data-act dispatch wrappers resolve these as bare globals
// through window at call time. (Same pattern as pulsedex-render.js.)
Object.assign(window, {
  evBadge,
  hrvHeroTier, // Shrike A1: the hero band, testable
  hrvHeroCss,
  hrvHeroNote,
  hrvRestingHrClass, // Shrike A6
  hrvChartRows, // Tern #24321
  hrvChartRowsText,
  hrvKpiRows, // Shrike A9; HS-1, Tern batch 152 F1
  hrvRowDay, // HS-1, Tern batch 152 F2
  hrvBaselineSub, // HS-1, Tern batch 144 R2
  hrvBandRects, // HS-1, Tern batch 144 F1
  hrvClearSurfaces, // Shrike A2
  hrvClearReviewCard, // Shrike A12
  hrvDestroyCharts,
  hrvPaintEmptyScope,
  hrvFillFor, // Shrike A10
  HRV_ABSENT_FILL,
  _patDiagonal, // Shrike A7
  _patHeatHeader, // Shrike A8
  _patLabel,
  _patShort,
  _patPearson,
  PAT_MIN_PAIRS,
  HEATMAP_METRICS,
  hrvTableCountText, // Shrike A4
  HRV_TABLE_CAP,
  HRV_EMPTY_SCOPE_MSG,
  HRV_CLEARED_IDS,
  HRV_DASHED_IDS, // #19106
  HRV_BANDS, // #19107: the one band table
  hrvGrade,
  hrvTone,
  hrvPill,
  setStatus,
  setWindow,
  switchTab,
  setMode,
  hrvNavTo,
  rerender,
  hrvRmssdClass, // §RN render-harness: testable rMSSD KPI color band
  rgba,
  renderHistogram,
  renderScatterExplorer,
  renderWeekday,
  TABLE_COLS
});
// FOLLOWUPS-II item 3: inject render's UI hooks into the DSP (it no longer reaches them as bare globals).
if (window.HRVDex && window.HRVDex.setHooks) window.HRVDex.setHooks({ setStatus, rerender });
