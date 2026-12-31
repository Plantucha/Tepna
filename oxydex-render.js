/* ════ OxyDex · RENDER & CHARTS — OXYUI (oxydex-render.js) ──────────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Pure-SVG chart builders (line/area, bar, spike timeline) and the full render
   layer: renderAll, per-night detail, summary table, projection cards, research
   metric dump, night-rail sync, and the three-colour status helper.
   Plain global script — shares page scope with the other oxydex-*.js files,
   exactly as in the original single-script monolith. No behavior change.
   Load order: oxydex-util → oxydex-profile → oxydex-dsp → oxydex-render → oxydex-app.
   ════════════════════════════════════════════════════════════════════════ */
// ESM-MIGRATION Phase 4: explicit DSP-helper imports — destructured from the namespace's
// _bare surface (the app shell sets __DEX_NAMESPACED__, so the bare-global spray no longer
// runs on this page; every DSP helper this module uses is named here, import-style).
const { linReg, fmtDate, fmtTime, shortDate } = window.OxyDex._bare;

// ═══════════════════════════════════════════
// CHARTS  (pure SVG, no dependencies)
// ═══════════════════════════════════════════
var C = {
  // The page gives each color, so one drawing serves both themes. The value after the comma is the dark one.
  blue: 'var(--cx-blue,#58A6FF)',
  green: 'var(--cx-green,#2DD4BF)',
  amber: 'var(--cx-amber,#F59E0B)',
  orange: 'var(--cx-orange,#fb923c)',
  red: 'var(--cx-red,#F87171)',
  purple: 'var(--cx-purple,#a78bfa)',
  teal: 'var(--cx-teal,#3DE0D0)',
  grid: 'var(--cx-grid,#1f2e45)',
  text: '#3E5068',
  bg: 'var(--cx-bg,#0C0F15)'
};

/** The left room of a chart, from its longest axis label. The shell keeps the text at one size on the screen, so a
    small card makes a letter up to 14.4 units wide in a wide system face. A fixed room cut "100.0" to "00.0" and "−1.00" to "1.00". */
function axisRoom(labels, least) {
  return Math.max(
    least,
    Math.max.apply(
      null,
      labels.map(function (s) {
        return Math.ceil(8 + String(s).length * 14.4);
      })
    )
  );
}
function axisNum(v, dec) {
  return v.toFixed(dec).replace('-', '−');
}
/** The five values of an axis, as they print. */
function axisLabels(lo, hi, dec) {
  return [0, 1, 2, 3, 4].map(function (i) {
    return axisNum(lo + ((hi - lo) * i) / 4, dec);
  });
}

function makeSVG(w, h, content) {
  return '<svg class="chart-svg" viewBox="0 0 ' + w + ' ' + h + '" xmlns="http://www.w3.org/2000/svg">' + content + '</svg>';
}

/* ONE PLACE GRADES THE SLEEP STABILITY SCORE.
   Measured 2026-11-17: the composite's bands were written out THREE times in this file, and the
   reference guide published a FOURTH set that agreed with none of them. `oxydex-dsp.js`
   (computeSleepStabilityScore) grades at 80 and 60, and it exports the WORD from those thresholds.
   The clinical-summary KPI coloured at 70 and 50, so a night scoring 70 printed the engine's word
   "Fair" in GREEN, and a night scoring 55 printed "Poor" in AMBER. The readiness class tested
   `n.stab.score ?`, which is FALSE at a measured 0, so the worst night the scale can express got no
   class at all.
   The engine already publishes `gradeClass`, and this helper prefers it. It cannot only read it: the
   `ganglior.node-export` projection carries `score`, `grade` and `components` and NOT `gradeClass`
   (oxydex-dsp.js), so a review rendered from a reloaded export has no class to read, and the
   thresholds must be derivable here. They are derived ONCE.
   `tests/dex-tests.js` ('oxydex · sleep-stability · source-scan') holds this file, the engine and the
   guide against each other, so a fourth copy cannot return silently. */
function stabGradeClass(stab) {
  if (!stab || stab.score == null) return '';
  if (stab.gradeClass) return _oxyAdult(stab.gradeClass, 'neutral');
  if (stab.grade === null) return 'neutral'; // too little was measured for a word (`wMeasured` under 0.5)
  return _oxyAdult(stab.score >= 80 ? 'good' : stab.score >= 60 ? 'warn' : 'bad', 'neutral');
}

/* The KPI strip spells the same three states `ok` / `warn` / `bad`, so the engine's `good` is
   translated here rather than re-derived from a second pair of thresholds. */
function stabKpiClass(stab) {
  var c = stabGradeClass(stab);
  return c === 'good' ? 'ok' : c;
}

// ═══════════════════════════════════════════════════════════════════════════
//  SELF-INGEST · review-mode banner + clinical "bring-to-doctor" summary
//  (SELF-INGEST-2026-06-27-BRIEF §2/§3/§4)
//  ─────────────────────────────────────────────────────────────────────────
//  Rendered ONLY when window._oxyReview is set (an export was reloaded) AND
//  every loaded night is _fromExport (gated in renderAll). All CSS is injected
//  from THIS external module (never the .src.html shell) so the bundle's
//  buildHash stays stable — the brief's re-bundle is external-JS-only.
// ═══════════════════════════════════════════════════════════════════════════
function _oxyInjectSelfIngestCSS() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('oxy-selfingest-css')) return;
  var css =
    '' +
    '.oxy-review-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;' +
    'margin:0 0 18px;padding:13px 18px;border-radius:12px;' +
    'background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.28);' +
    'font-size:13px;color:var(--text2,#9FB0C3);line-height:1.5}' +
    '.oxy-review-banner .orb-tag{display:inline-flex;align-items:center;gap:6px;font-weight:700;' +
    'letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#F59E0B)}' +
    '.oxy-review-banner .orb-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#F59E0B)}' +
    '.oxy-review-banner .orb-meta{color:var(--text3,#5E7187)}' +
    '.oxy-review-banner .orb-meta code{font-family:ui-monospace,monospace;color:var(--text2,#9FB0C3)}' +
    '.oxy-review-banner .orb-spacer{flex:1 1 auto}' +
    '.oxy-review-print{display:inline-flex;align-items:center;gap:7px;cursor:pointer;' +
    'padding:8px 15px;border-radius:9px;border:1px solid rgba(61,224,208,.4);' +
    'background:rgba(61,224,208,.12);color:var(--teal,#3DE0D0);font-size:12.5px;font-weight:700}' +
    '.oxy-review-print:hover{filter:brightness(1.15)}' +
    '.eb-scrub{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text3,#5E7187);' +
    'cursor:pointer;user-select:none;white-space:nowrap}' +
    '.eb-scrub input{accent-color:var(--teal,#3DE0D0);cursor:pointer}' +
    // ── clinical summary card ──
    '.oxy-clinical{margin:0 0 22px;padding:24px 26px;border-radius:14px;' +
    'background:var(--surface,#10151D);border:1px solid var(--border,#1f2e45)}' +
    '.oxy-clinical .ocl-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;' +
    'padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--border,#1f2e45)}' +
    '.oxy-clinical .ocl-title{font-size:19px;font-weight:800;color:var(--text,#E6EDF5)}' +
    '.oxy-clinical .ocl-sub{font-size:13px;color:var(--text3,#5E7187)}' +
    '.oxy-clinical .ocl-prov{flex:1 1 100%;margin-top:6px;font-size:11px;color:var(--text3,#5E7187);' +
    'font-family:ui-monospace,monospace}' +
    '.oxy-clinical .ocl-sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;' +
    'color:var(--text3,#5E7187);margin:18px 0 9px}' +
    '.oxy-clinical .ocl-sec:first-of-type{margin-top:0}' +
    '.oxy-clinical .ocl-impression{font-size:14px;line-height:1.55;color:var(--text2,#9FB0C3)}' +
    '.oxy-clinical .ocl-flags{display:flex;flex-wrap:wrap;gap:7px}' +
    '.oxy-clinical .ocl-flag{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:8px;' +
    'font-size:12px;font-weight:600;border:1px solid var(--border,#1f2e45);background:var(--surface2,#0C0F15)}' +
    '.oxy-clinical .ocl-flag.warn{border-color:rgba(245,158,11,.35);color:var(--status-caution,#F59E0B)}' +
    '.oxy-clinical .ocl-flag.bad{border-color:rgba(248,113,113,.4);color:var(--status-concern,#F87171)}' +
    '.oxy-clinical .ocl-flag.ok{border-color:rgba(45,212,191,.3);color:var(--status-ok,#2DD4BF)}' +
    '.oxy-clinical .ocl-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}' +
    '.oxy-clinical .ocl-kpi{position:relative;padding:12px 14px;border-radius:10px;' +
    'background:var(--surface2,#0C0F15);border:1px solid var(--border,#1f2e45)}' +
    '.oxy-clinical .ocl-kpi .k-lab{display:flex;align-items:center;gap:5px;font-size:11px;' +
    'color:var(--text3,#5E7187);margin-bottom:5px}' +
    '.oxy-clinical .ocl-kpi .k-val{font-size:21px;font-weight:800;color:var(--text,#E6EDF5)}' +
    '.oxy-clinical .ocl-kpi .k-val.warn{color:var(--status-caution,#F59E0B)}' +
    '.oxy-clinical .ocl-kpi .k-val.bad{color:var(--status-concern,#F87171)}' +
    '.oxy-clinical .ocl-kpi .k-val.ok{color:var(--status-ok,#2DD4BF)}' +
    '.oxy-clinical .ocl-kpi .k-note{font-size:10.5px;color:var(--text3,#5E7187);margin-top:3px}' +
    '.oxy-clinical .ocl-tl{display:flex;flex-direction:column;gap:0;border:1px solid var(--border,#1f2e45);' +
    'border-radius:10px;overflow:hidden}' +
    '.oxy-clinical .ocl-tlrow{display:grid;grid-template-columns:84px 1fr auto;align-items:center;gap:10px;' +
    'padding:8px 13px;font-size:12.5px;border-top:1px solid var(--border,#1f2e45)}' +
    '.oxy-clinical .ocl-tlrow:first-child{border-top:none}' +
    '.oxy-clinical .ocl-tlrow .tl-t{font-family:ui-monospace,monospace;color:var(--text3,#5E7187);font-size:12px}' +
    '.oxy-clinical .ocl-tlrow .tl-name{display:flex;align-items:center;gap:6px;color:var(--text,#E6EDF5)}' +
    '.oxy-clinical .ocl-tlrow .tl-meta{color:var(--text3,#5E7187);font-size:11.5px}' +
    '.oxy-clinical .ocl-tlrow .tl-conf{color:var(--text3,#5E7187);font-family:ui-monospace,monospace;font-size:11.5px;text-align:right}' +
    '.oxy-clinical .ocl-tlmore{padding:8px 13px;font-size:11.5px;color:var(--text3,#5E7187);text-align:center}' +
    '.oxy-clinical .ocl-none{font-size:13px;color:var(--text3,#5E7187);font-style:italic}' +
    '.oxy-clinical .ocl-disc{margin-top:20px;padding-top:14px;border-top:1px solid var(--border,#1f2e45);' +
    'font-size:11px;line-height:1.55;color:var(--text3,#5E7187)}' +
    '.oxy-clinical .ocl-disc .ocl-dxl{font-weight:700;color:var(--text2,#9FB0C3)}' +
    // ── greyed raw-only panel placeholder (review mode) ──
    '.oxy-greyed{position:relative;border:1px dashed var(--border,#1f2e45);border-radius:12px;' +
    'padding:22px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.012) 0 10px,transparent 10px 20px);' +
    'color:var(--text3,#5E7187);font-size:12.5px;line-height:1.5;text-align:center}' +
    '.oxy-greyed strong{display:block;color:var(--text2,#9FB0C3);font-size:13px;margin-bottom:4px}' +
    // ── PRINT ISOLATION: a review-mode print shows ONLY the clinical summary (no raw-chart whitespace) ──
    '@media print{' +
    'body.oxy-review #results>*:not(.oxy-clinical){display:none !important}' +
    'body.oxy-review .oxy-clinical{display:block !important;border:none;padding:0;margin:0}' +
    'body.oxy-review #results{padding:0 !important}' +
    '}';
  var st = document.createElement('style');
  st.id = 'oxy-selfingest-css';
  st.textContent = css;
  (document.head || document.documentElement).appendChild(st);
}

// Short, human build stamp for the review banner / clinical header (§2 banner contract).
function _oxyBuildStamp(review) {
  var prov = review && review.provenance;
  var bh = prov && prov.buildHash ? prov.buildHash : (review && review.derivedFrom && review.derivedFrom.buildHash) || null;
  var gen = prov && prov.generated ? prov.generated : (review && review.generated) || null;
  var genShort = '';
  if (gen) {
    try {
      genShort = String(gen).replace('T', ' ').replace(/\..*$/, '').replace(/Z$/, ' UTC');
    } catch (_g) {
      genShort = String(gen);
    }
  }
  return { build: bh, generated: genShort, scrubbed: !!(review && review.scrubbed) };
}

// §2 · the persistent review-mode banner — "Loaded from export · review mode · not recomputed · built X on Y".
function oxyReviewBanner(review) {
  var s = _oxyBuildStamp(review);
  var h = '<div class="oxy-review-banner" role="status">';
  h += '<span class="orb-tag"><span class="orb-dot"></span>Review mode</span>';
  h += '<span>Loaded from export · <strong>not recomputed</strong>' + (s.scrubbed ? ' · <strong>scrubbed for sharing</strong>' : '') + '</span>';
  h += '<span class="orb-meta">' + (s.build ? 'built <code>' + escHTML(s.build) + '</code>' : 'build unknown') + (s.generated ? ' on <code>' + escHTML(s.generated) + '</code>' : '') + '</span>';
  h += '<span class="orb-spacer"></span>';
  h += '<button class="oxy-review-print" type="button" data-act="print">🖨 Save clinical PDF</button>';
  h += '</div>';
  return h;
}

// map an emitted event → the registry label its evidence badge resolves from (mirrors the
// envelope group's tierFor: desat→ODI-3 when shallow else ODI-4; PB→Periodic breathing).
function _oxyEventLabel(e) {
  if (e && e.impulse === 'periodic_breathing') return 'Periodic breathing';
  var depth = e && e.meta && e.meta.depth;
  return depth != null && depth < 4 ? 'ODI-3' : 'ODI-4';
}
function _oxyEventName(e) {
  return e && e.impulse === 'periodic_breathing' ? 'Periodic breathing' : 'Desaturation';
}
function _oxyEventMeta(e) {
  if (!e || !e.meta) return '';
  if (e.impulse === 'periodic_breathing') {
    var cl = e.meta.cycleLen,
      cr = e.meta.crossings;
    return [cl != null ? 'cycle ' + cl + 's' : '', cr != null ? cr + ' crossings' : ''].filter(Boolean).join(' · ');
  }
  var d = e.meta.depth,
    dur = e.meta.duration,
    nad = e.meta.nadir;
  return [d != null ? '−' + d + '%' : '', nad != null ? 'nadir ' + nad + '%' : '', dur != null ? dur + 's' : ''].filter(Boolean).join(' · ');
}

// §4 · the clinical event timeline — chronological ganglior_events[] with evidence badges, capped for print.
function oxyEventTimeline(events, multiNight, t0Ms) {
  var evs = Array.isArray(events) ? events.slice() : [];
  if (!evs.length) return '<div class="ocl-none">No scored events in this export.</div>';
  /* ∅ §6 — `ganglior_events[]` may carry `t` alone, and the former `(a.tMs || 0)` key read that
     absence as 1970-01-01, so an event this view could not place LED a chronological timeline.
     `t0Ms` is the export's own `recording.startEpochMs`, and it is a trailing optional parameter so
     an older caller still compiles. The shared key sorts an unplaceable event last. */
  evs = DexClock.sortEventsByClock(evs, t0Ms);
  var desN = evs.filter(function (e) {
    return e.impulse === 'desat_event';
  }).length;
  var pbN = evs.filter(function (e) {
    return e.impulse === 'periodic_breathing';
  }).length;
  var CAP = 40,
    shown = evs.slice(0, CAP);
  var h = '<div class="ocl-tl">';
  shown.forEach(function (e) {
    var badge = typeof evBadge === 'function' ? evBadge(_oxyEventLabel(e)) : '';
    var when = e.t || (e.tMs != null && typeof fmtTime === 'function' ? fmtTime(new Date(e.tMs)) : '—');
    var datePart = multiNight && e.tMs != null && typeof fmtDate === 'function' ? fmtDate(new Date(e.tMs)).slice(5) + ' ' : '';
    h +=
      '<div class="ocl-tlrow">' +
      '<span class="tl-t">' +
      escHTML(datePart + when) +
      '</span>' +
      '<span class="tl-name">' +
      badge +
      escHTML(_oxyEventName(e)) +
      ' <span class="tl-meta">' +
      escHTML(_oxyEventMeta(e)) +
      '</span></span>' +
      '<span class="tl-conf">conf ' +
      escHTML(e.conf != null ? e.conf : '—') +
      '</span>' +
      '</div>';
  });
  if (evs.length > CAP) h += '<div class="ocl-tlmore">+ ' + (evs.length - CAP) + ' more events · ' + desN + ' desaturations · ' + pbN + ' periodic-breathing total</div>';
  h += '</div>';
  return h;
}

// §4 · the clinical "bring-to-doctor" summary. Findings → KPIs → event timeline (each badged) →
// provenance + intended-use disclaimer + dxl- stamp. Faithfully renders the EXPORT's stored values.
/* OX-6 S3 — `durationMin` is the envelope, first stamp to last. When the night holds less recorded
   time than that (`stats.recordedMin`, written by the DSP beside a coverage block), every summary
   site names it. Returns '' for a contiguous night, so a clean night's page does not change. */
function oxyFmtHm(min) {
  var m = Math.round(min);
  return Math.floor(m / 60) + 'h' + (m % 60 < 10 ? '0' : '') + (m % 60) + 'm';
}
/* ∅ Tern #25706 F2: the Restless Windows count is over the windows that have a motion share, so
   its denominator is the READ windows; an unread window is neither restless nor still, and is named
   beside the count rather than folded into "of N". */
function oxyRestlessOf(mp) {
  var ws = (mp && mp.windows) || [],
    nRead = ws.filter(function (w) {
      return w.motionPct != null;
    }).length,
    nUnread = ws.length - nRead;
  return 'of ' + nRead + ' read (30min)' + (nUnread ? ' · ' + nUnread + ' unread' : '');
}
function oxyRecordedNote(s) {
  if (!s || s.recordedMin == null || !isFinite(s.recordedMin)) return '';
  if (s.durationMin != null && !(s.recordedMin < s.durationMin - 1)) return '';
  return oxyFmtHm(s.recordedMin) + ' recorded';
}

function oxyStruckNote(odi4) {
  /* DESAT-SIDES — the events the two-sides rule removed as a change of level (oxydex-dsp.js
     desatHasTwoSides). A reader must see that the rule removed events; 0 prints nothing. */
  var lc = odi4 ? odi4.levelChangeCount : null;
  var parts = oxyFallsLeftOut(odi4);
  if (lc != null && isFinite(lc) && lc > 0) parts.push(lc + ' removed as a change of level');
  return parts.join(' · ');
}

/* Both indices in one line, for a place that holds more than one of them. */
function oxyOdiNotes(n) {
  var a = n && n.odi4 ? oxyStruckNote(n.odi4) : '',
    b = n && n.odi3 ? oxyFallsLeftOut(n.odi3).join(' · ') : '';
  return [a && 'ODI-4: ' + a, b && 'ODI-3: ' + b].filter(Boolean).join(' · ');
}

/* The trend twin: one legend line that names each night whose point sits below its raw count. */
function oxyStruckLegend(nights) {
  var parts = [];
  for (var i = 0; i < nights.length; i++) {
    var note = oxyStruckNote(nights[i] && nights[i].odi4);
    if (note) parts.push(escHTML(String(nights[i].date || '—')) + ': ' + note);
  }
  return parts.length ? '<div class="legend-item">' + parts.join(' · ') + '</div>' : '';
}

function oxyClinicalSummary(review, nights) {
  var asc = nights.slice().reverse(); // nights is DESC (newest first) → ascending for date range
  var first = asc[0],
    last = asc[asc.length - 1];
  var dateRange = first ? (first.date === (last && last.date) ? first.date : first.date + ' → ' + (last && last.date)) : '—';
  // ∅ a night with no measured duration is not a 0-minute night: the total covers the timed nights and names them
  var timed = nights
    .map(function (n) {
      return n.stats ? n.stats.durationMin : null;
    })
    .filter(function (v) {
      return v != null && isFinite(v);
    });
  var totMin = timed.reduce(function (a, v) {
    return a + v;
  }, 0);
  var durTxt = timed.length
    ? Math.floor(totMin / 60) +
      'h' +
      (Math.round(totMin % 60) < 10 ? '0' : '') +
      Math.round(totMin % 60) +
      'm' +
      (nights.length > 1 ? ' total' : '') +
      (timed.length < nights.length ? ' (' + timed.length + ' of ' + nights.length + ' nights timed)' : '')
    : '';
  // OX-6 S3: the total is the sum of envelopes; name the recorded time when a timed night holds less.
  var _recTot = 0,
    _recLess = false;
  nights.forEach(function (n) {
    var st = n.stats;
    if (!st || st.durationMin == null || !isFinite(st.durationMin)) return;
    var note = oxyRecordedNote(st);
    _recTot += note ? st.recordedMin : st.durationMin;
    if (note) _recLess = true;
  });
  if (durTxt && _recLess) durTxt += ' (' + oxyFmtHm(_recTot) + ' recorded)';
  var recent = nights[0] || {}; // newest night for the headline KPIs

  var h = '<section class="oxy-clinical" aria-label="Clinical summary (from export · review mode)">';
  // ── header ──
  h += '<div class="ocl-head">';
  h += '<span class="ocl-title">OxyDex · Clinical Summary</span>';
  h += '<span class="ocl-sub">' + escHTML(dateRange) + (durTxt ? ' · ' + escHTML(durTxt) : '') + ' · ' + nights.length + ' night' + (nights.length > 1 ? 's' : '') + '</span>';
  h += '</div>';

  // SELF-INGEST-FOLLOWUPS-IV F1: honest empty-nights placeholder. A nights[]-less export (e.g. an
  // events-only reload) carries no per-night clinical KPIs — say so plainly instead of rendering the
  // misleading "No flag raised by the limits of this app" skeleton over zero data. The banner
  // (prepended by reviewView), the "Clinical Summary" header above, the event timeline + the disclaimer
  // all still render, so the review chrome stays intact. (oxyClinicalSummary was already crash-safe on
  // [] via the `first ?` / `nights[0]||{}` guards; this just makes the empty case HONEST.)
  if (!nights.length) {
    h += '<div class="ocl-none">No per-night summary is included in this export — nothing to review here. (An events-only export carries the event timeline below but no clinical KPIs.)</div>';
    var evN0 = (review.events || []).length;
    h += '<div class="ocl-sec">Event timeline, time of the lowest oxygen' + (evN0 ? ' · ' + evN0 + ' events' : '') + '</div>';
    h += oxyEventTimeline(review.events, !!review.multiNight, review.recording && review.recording.startEpochMs);
    h += '<div class="ocl-disc">';
    h +=
      '<span class="ocl-dxl">Tepna · OxyDex</span> — wellness &amp; research tool. ' +
      '<strong>Not a medical device</strong> · does not diagnose or treat · not FDA/CE cleared. ' +
      'This summary reflects values computed at export time and is shared for discussion with a clinician, ' +
      'not for diagnosis. © 2026 Michal Planicka · Apache-2.0.';
    h += '</div></section>';
    return h;
  }

  // ── findings / flags first (headline impression + flags) ──
  h += '<div class="ocl-sec">Findings</div>';
  var imp = (recent.summary && (recent.summary.impression || recent.summary.headline)) || null;
  if (imp) h += '<div class="ocl-impression">' + impressionBlockBadge(recent.summary && recent.summary.impressionCites) + escHTML(typeof imp === 'string' ? imp : imp.text || '') + '</div>';
  // flags across all nights (dedup by code, keep worst severity)
  var flagMap = {};
  nights.forEach(function (n) {
    (n.flags || []).forEach(function (f) {
      var code = typeof f === 'string' ? f : f && f.code;
      if (!code || code === 'OK') return;
      // An imported export carries its own word here, and the word becomes a class. Only the words of this page pass.
      var sev = typeof f === 'object' && /^(?:bad|warn|info|ok)$/.test(f.sev) ? f.sev : 'warn';
      if (!flagMap[code] || sev === 'bad') flagMap[code] = sev;
    });
  });
  var flagCodes = Object.keys(flagMap);
  if (flagCodes.length) {
    h += '<div class="ocl-flags" style="margin-top:9px">';
    flagCodes.forEach(function (code) {
      var sev = flagMap[code];
      h += '<span class="ocl-flag ' + sev + '">' + (typeof evBadge === 'function' ? evBadge(code) : '') + escHTML(flagText(code)) + '</span>';
    });
    h += '</div>';
  } else if (!imp) {
    h += '<div class="ocl-none">No flag raised by the limits of this app.</div>';
  }

  // ── KPIs (basic tier; each carries an inline evidence badge — coverage mandate) ──
  h += '<div class="ocl-sec">Key Measurements' + (nights.length > 1 ? ' · latest night (' + escHTML(recent.date || '') + ')' : '') + '</div>';
  var st = recent.stats || {};
  function kpi(label, val, note, cls) {
    return (
      '<div class="ocl-kpi"><div class="k-lab">' +
      (typeof evBadge === 'function' ? evBadge(label) : '') +
      escHTML(label) +
      '</div>' +
      '<div class="k-val ' +
      (_oxyAdult(cls) || '') +
      '">' +
      escHTML(val) +
      '</div>' +
      (note ? '<div class="k-note">' + escHTML(note) + '</div>' : '') +
      '</div>'
    );
  }
  h += '<div class="ocl-kpis">';
  if (recent.odi4)
    h += kpi(
      'ODI-4',
      (recent.odi4.rate != null ? recent.odi4.rate : '—') + '/hr',
      (recent.odi4.count != null ? recent.odi4.count + ' events' : '') + (oxyStruckNote(recent.odi4) ? ' · ' + oxyStruckNote(recent.odi4) : ''),
      _oxyOdiSev(recent.odi4, 'ok')
    );
  if (st.meanSpo2 != null) h += kpi('Mean SpO₂', st.meanSpo2 + '%', 'min ' + (st.minSpo2 != null ? st.minSpo2 + '%' : '—'), st.meanSpo2 >= 95 ? 'ok' : st.meanSpo2 >= 92 ? 'warn' : 'bad');
  if (st.minSpo2 != null) h += kpi('Min SpO₂', st.minSpo2 + '%', 'lowest reading', st.minSpo2 >= 90 ? 'ok' : st.minSpo2 >= 85 ? 'warn' : 'bad');
  if (st.t90pct != null) h += kpi('T90', st.t90pct + '%', 'time below 90%' + (oxyMeasuredNote(st) ? ' · ' + oxyMeasuredNote(st) : ''), '');
  if (recent.hb && recent.hb.rate != null) h += kpi('Hypoxic Burden', recent.hb.rate + '', '%-min/hr <94%', '' /* no cited band: see OXY-L6 */);
  if (recent.stab && recent.stab.score != null) h += kpi('Sleep Stability', recent.stab.score + '/100', recent.stab.grade || '', stabKpiClass(recent.stab));
  if (recent.mos && recent.mos.mos != null) h += kpi('Oximetry grade', recent.mos.mos + ' of 4', recent.mos.mosLabel || '', '');
  h += '</div>';

  // ── multi-night trend block from the EXPORT's crossNight (show its EMBEDDED evidence — §3) ──
  if (review.crossNight && review.crossNight.metrics) {
    var mks = Object.keys(review.crossNight.metrics);
    if (mks.length) {
      h += '<div class="ocl-sec">Multi-night trend</div><div class="ocl-kpis">';
      mks.slice(0, 6).forEach(function (id) {
        var m = review.crossNight.metrics[id];
        if (!m) return;
        /* OCR-1 (Tern 283 F-1). The export ships the ganglior.crossnight envelope: the mean sits on
           `central.mean` and the trend word on `trend.label`, an object. This card read the legacy
           flat `mean` and printed `trend` whole, so it drew `—` and `[object Object]`. Read the
           envelope first, then the legacy flat arm (`mean`, `trendLabel`). */
        var cm = m.central && typeof m.central === 'object' ? m.central.mean : m.mean;
        var mean = cm != null && isFinite(cm) ? (+cm).toFixed(2) : m.value != null ? m.value : '—';
        var trendWord = m.trend && typeof m.trend === 'object' ? m.trend.label : typeof m.trend === 'string' ? m.trend : m.trendLabel;
        if (trendWord === '—') trendWord = null;
        var trendWhy = m.trend && typeof m.trend === 'object' ? m.trend.labelReason : m.trendLabelReason;
        if (trendWord && window.CrossNightEnvelope) trendWord = window.CrossNightEnvelope.trendText(trendWord, trendWhy);
        /* The stored grade comes first. An export that stores no grade takes the grade of this node's
           registry for the same id. With neither, the card says so and prints no invented grade. */
        var badge = typeof window !== 'undefined' && window.MetricRegistry && m.evidence ? window.MetricRegistry.badge(m.evidence, '') : '';
        if (!badge && mean !== '—') badge = evBadge(id, false) || '<span class="k-note">grade not stored</span> ';
        h +=
          '<div class="ocl-kpi"><div class="k-lab">' +
          badge +
          escHTML(m.label || id) +
          '</div>' +
          '<div class="k-val">' +
          escHTML(mean + '') +
          '</div>' +
          (trendWord ? '<div class="k-note">' + escHTML(String(trendWord)) + '</div>' : '') +
          '</div>';
      });
      h += '</div>';
    }
  }

  // ── event timeline (each event badged) ──
  var evN = (review.events || []).length;
  h += '<div class="ocl-sec">Event timeline, time of the lowest oxygen' + (evN ? ' · ' + evN + ' events' : '') + '</div>';
  h += oxyEventTimeline(review.events, !!review.multiNight, review.recording && review.recording.startEpochMs);

  // ── intended-use disclaimer + dxl- license stamp (§4) ──
  h += '<div class="ocl-disc">';
  h +=
    '<span class="ocl-dxl">Tepna · OxyDex</span> — wellness &amp; research tool. ' +
    '<strong>Not a medical device</strong> · does not diagnose or treat · not FDA/CE cleared. ' +
    'This summary reflects values computed at export time and is shared for discussion with a clinician, ' +
    'not for diagnosis. © 2026 Michal Planicka · Apache-2.0.';
  h += '</div>';

  h += '</section>';
  return h;
}

// Honest greyed placeholder for a panel that NEEDS per-second raw samples (review mode has the
// derived layer but not the firehose). NEVER fabricate a chart from summary stats (§2).
function oxyGreyedPanel(title) {
  return (
    '<div class="oxy-greyed"><strong>' +
    escHTML(title || 'Raw signal not included') +
    '</strong>' +
    'Raw signal is not included in this export — review mode. Re-run the original recording for waveforms.</div>'
  );
}

// F5 (SELF-INGEST-FOLLOWUPS-II): fleet convention — expose the review renderer via the node
// namespace (<Node>.reviewView) like the other five nodes. OxyDex's review view composes
// banner + clinical summary (review, nights DESC); nights defaults to the review's own elements.
// (OxyDex has no standalone renderReview — review render is integrated in renderAll.)
try {
  if (typeof window !== 'undefined' && window.OxyDex) {
    window.OxyDex.reviewView = function (review, nights) {
      return oxyReviewBanner(review) + oxyClinicalSummary(review, nights || (review && review.nights) || []);
    };
  }
} catch (_rvx) {}

// HRV-style chart UID counter (for gradient defs)
var _hrvChartUid = 0;

// Catmull-Rom-to-Bezier smoothing — matches Chart.js tension ~0.35
function _smoothPath(pts) {
  if (pts.length < 2) return '';
  if (pts.length === 2) return 'M ' + pts[0][0] + ' ' + pts[0][1] + ' L ' + pts[1][0] + ' ' + pts[1][1];
  var t = 0.35;
  var d = 'M ' + pts[0][0] + ' ' + pts[0][1];
  for (var i = 0; i < pts.length - 1; i++) {
    var p0 = pts[i - 1] || pts[i];
    var p1 = pts[i];
    var p2 = pts[i + 1];
    var p3 = pts[i + 2] || p2;
    var c1x = p1[0] + ((p2[0] - p0[0]) * t) / 3;
    var c1y = p1[1] + ((p2[1] - p0[1]) * t) / 3;
    var c2x = p2[0] - ((p3[0] - p1[0]) * t) / 3;
    var c2y = p2[1] - ((p3[1] - p1[1]) * t) / 3;
    d += ' C ' + c1x.toFixed(2) + ' ' + c1y.toFixed(2) + ', ' + c2x.toFixed(2) + ' ' + c2y.toFixed(2) + ', ' + p2[0] + ' ' + p2[1];
  }
  return d;
}

// Line/Area chart — multiple series. HRV-parser aesthetic:
// smooth curves, gradient fills, larger canvas, end-value annotation.
// series: [{label, color, values:[y], dashed, fill}]
// xLabels: string[]
function lineChart(series, xLabels, opts) {
  opts = opts || {};
  // Timeline must read LEFT→RIGHT (oldest→newest). The `nights` array is
  // sorted DESC (newest first), so reverse a COPY of the data for display.
  if (!opts.noReverse) {
    xLabels = xLabels.slice().reverse();
    series = series.map(function (s) {
      var c = {};
      for (var k in s) {
        c[k] = s[k];
      }
      c.values = s.values.slice().reverse();
      return c;
    });
  }
  // Apply global trend smoothing (moving average) when enabled
  if (_gcSmooth > 0 && !opts.noSmooth) {
    series = series.map(function (s) {
      var c = {};
      for (var k in s) {
        c[k] = s[k];
      }
      c.values = smoothVals(s.values, _gcSmooth);
      return c;
    });
  }
  // Cache read — skip SVG rebuild if inputs are identical
  try {
    var _ck = JSON.stringify({
      s: series.map(function (s) {
        return { l: s.label, v: s.values };
      }),
      x: xLabels,
      o: opts
    });
    if (_lineChartCache[_ck]) return _lineChartCache[_ck];
  } catch (_ce) {
    var _ck = null;
  }
  var _ckKey = _ck;

  // HRV-style proportions: ~2.55:1, more breathing room
  var W = 460,
    H = 180,
    PL,
    PR,
    PT = 18,
    PB = 30;
  var cW,
    cH = H - PT - PB;
  var allVals = [];
  series.forEach(function (s) {
    allVals = allVals.concat(
      s.values.filter(function (v) {
        return v != null && isFinite(v);
      })
    );
  });
  var yMin = opts.yMin !== undefined ? opts.yMin : allVals.length ? Math.floor(Math.min.apply(null, allVals)) : 0;
  var yMax = opts.yMax !== undefined ? opts.yMax : allVals.length ? Math.ceil(Math.max.apply(null, allVals)) : 1;
  /* A fixed limit gives way to a value beyond it. A point outside the limits drew outside the plot,
     so the legend named a line that no reader could see. */
  if (allVals.length) {
    yMin = Math.min(yMin, Math.floor(Math.min.apply(null, allVals)));
    yMax = Math.max(yMax, Math.ceil(Math.max.apply(null, allVals)));
  }
  if (yMax === yMin) {
    yMax += 1;
  }
  var yText = axisLabels(yMin, yMax, opts.dec);
  PL = axisRoom(yText, 38);
  /* The last value of the first line stands at the right of its dot. Above the dot it lay on the line. */
  var firstVals = series.length
    ? series[0].values.filter(function (v) {
        return v != null && isFinite(v);
      })
    : [];
  var endText = firstVals.length ? axisNum(firstVals[firstVals.length - 1], opts.dec) : '';
  PR = endText ? axisRoom([endText], 18) + 2 : 18;
  cW = W - PL - PR;
  var n = xLabels.length;
  function xp(i) {
    return n === 1 ? PL + cW / 2 : PL + (i / (n - 1)) * cW;
  }
  function yp(v) {
    return PT + cH - ((v - yMin) / (yMax - yMin)) * cH;
  }

  var uid = ++_hrvChartUid;
  var svg = '';

  // ── linear-gradient defs (one per filled series) ──
  /* An area says "this much from zero", so an axis that starts at another value draws the line alone. */
  var filled = function (s) {
    return s.fill && yMin === 0;
  };
  var hasFill = series.some(filled);
  if (hasFill) {
    var defs = '<defs>';
    series.forEach(function (s, si) {
      if (!filled(s)) return;
      defs +=
        '<linearGradient id="lg' +
        uid +
        '-' +
        si +
        '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="' +
        s.color +
        '" stop-opacity="0.28"/>' +
        '<stop offset="100%" stop-color="' +
        s.color +
        '" stop-opacity="0"/>' +
        '</linearGradient>';
    });
    defs += '</defs>';
    svg += defs;
  }

  // ── grid lines + y-axis labels ──
  var ySteps = 4;
  for (var i = 0; i <= ySteps; i++) {
    var yv = yMin + ((yMax - yMin) * i) / ySteps;
    var ypos = PT + cH - ((yv - yMin) / (yMax - yMin)) * cH;
    svg += '<line x1="' + PL + '" y1="' + ypos + '" x2="' + (W - PR) + '" y2="' + ypos + '" stroke="rgba(30,45,66,0.55)" stroke-width="1"/>';
    svg += '<text x="' + (PL - 6) + '" y="' + (ypos + 4) + '" text-anchor="end" fill="var(--cx-axis,#7E97AE)" font-size="13" font-family="\'IBM Plex Mono\',monospace">' + yText[i] + '</text>';
  }
  // ── x labels — first, last + a few evenly-spaced between (readable) ──
  var _maxTicks = 6;
  var _tickIdx = [];
  if (n <= _maxTicks) {
    for (var ti = 0; ti < n; ti++) _tickIdx.push(ti);
  } else {
    var _step = (n - 1) / (_maxTicks - 1);
    for (var ti = 0; ti < _maxTicks; ti++) _tickIdx.push(Math.round(ti * _step));
    _tickIdx = _tickIdx.filter(function (v, ix, a) {
      return a.indexOf(v) === ix;
    });
  }
  _tickIdx.forEach(function (i) {
    var anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    var tx = i === 0 ? PL : i === n - 1 ? W - PR : xp(i);
    svg +=
      '<text x="' +
      tx +
      '" y="' +
      (H - 8) +
      '" text-anchor="' +
      anchor +
      '" fill="var(--cx-axis,#7E97AE)" font-size="13" font-family="\'IBM Plex Mono\',monospace">' +
      shortDate(xLabels[i]) +
      '</text>';
  });

  // ── series ──
  series.forEach(function (s, si) {
    if (!s.values.length) return;
    var pts = s.values.map(function (v, i) {
      return v != null && isFinite(v) ? [xp(i), yp(v)] : null;
    });
    var validPts = pts.filter(function (p) {
      return p !== null;
    });
    if (!validPts.length) return;

    /* §∅ — AN ABSENT NIGHT BREAKS THE LINE. This drew ONE path and ONE fill through `validPts`, so a
       night with no value sat under a stroke that joined its two neighbours, and the chart read as a
       measured trend across it. The points now split into runs at each absent value, as
       `nightTraceSvg` splits its trace, and the fill follows the same runs. The x axis is built from
       `xLabels`, so the absent night keeps its date. */
    var runs = [];
    var run = [];
    pts.forEach(function (p) {
      if (p === null) {
        if (run.length) runs.push(run);
        run = [];
      } else {
        run.push(p);
      }
    });
    if (run.length) runs.push(run);

    // line stroke with draw-in animation.
    // pathLength="1" normalizes the dash math to the path's own length, so the
    // whole line always draws regardless of arc length. (A fixed dasharray like
    // "900" silently truncated long/spiky series — the tail fell in the gap.)
    var dash = s.dashed ? 'stroke-dasharray="5 4"' : '';
    var drawAnim = s.dashed
      ? ''
      : ' pathLength="1" stroke-dasharray="1" stroke-dashoffset="1">' +
        '<animate attributeName="stroke-dashoffset" from="1" to="0" dur="0.8s" calcMode="spline" keySplines="0.4 0 0.2 1" fill="freeze"/>' +
        '</path>';
    runs.forEach(function (rp) {
      // A run of one night has no segment to stroke. Its dot below is its whole mark.
      if (rp.length < 2) {
        if (n > 14) svg += '<circle cx="' + rp[0][0] + '" cy="' + rp[0][1] + '" r="2.5" fill="' + C.bg + '" stroke="' + s.color + '" stroke-width="1.5"/>';
        return;
      }
      var linePath = _smoothPath(rp);
      // gradient area fill
      if (filled(s)) {
        var apath = linePath + ' L ' + rp[rp.length - 1][0] + ' ' + (PT + cH) + ' L ' + rp[0][0] + ' ' + (PT + cH) + ' Z';
        svg += '<path d="' + apath + '" fill="url(#lg' + uid + '-' + si + ')"/>';
      }
      if (s.dashed) {
        svg += '<path d="' + linePath + '" fill="none" stroke="' + s.color + '" stroke-width="2" ' + dash + ' stroke-linejoin="round" stroke-linecap="round"/>';
      } else {
        svg += '<path d="' + linePath + '" fill="none" stroke="' + s.color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"' + drawAnim;
      }
    });

    // endpoint dot + last-value annotation (HRV signature "96.2" style)
    var last = validPts[validPts.length - 1];
    var lastVal = null,
      lastIdx = -1;
    for (var k = s.values.length - 1; k >= 0; k--) {
      if (s.values[k] != null && isFinite(s.values[k])) {
        lastVal = s.values[k];
        lastIdx = k;
        break;
      }
    }
    if (last && lastVal != null) {
      svg += '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="3.5" fill="' + C.bg + '" stroke="' + s.color + '" stroke-width="2"/>';
      // only label primary (first) series — avoid overlap with multi-series
      if (si === 0) {
        var labelY = Math.min(last[1] + 5, H - PB);
        var labelX = last[0] + 8;
        svg +=
          '<text x="' +
          labelX +
          '" y="' +
          labelY +
          '" text-anchor="start" fill="' +
          s.color +
          '" font-size="13" font-weight="600" font-family="\'IBM Plex Mono\',monospace" opacity="0">' +
          endText +
          '<animate attributeName="opacity" from="0" to="1" dur="0.3s" begin="0.7s" fill="freeze"/>' +
          '</text>';
      }
    }
    // subtle inner dots only when chart isn't crowded
    if (n <= 14) {
      pts.forEach(function (p, i) {
        if (p === null || !isFinite(p[1])) return;
        if (i === lastIdx) return; // already drew endpoint
        svg += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="2.5" fill="' + C.bg + '" stroke="' + s.color + '" stroke-width="1.5"/>';
      });
    }
  });

  var _lcOut = makeSVG(W, H, svg);
  try {
    if (_ckKey) _lineChartCache[_ckKey] = _lcOut;
  } catch (_ce3) {}
  return _lcOut;
}

// Bar chart — HRV-parser aesthetic: gradient bars, larger canvas
// series: [{label, color, values:[y]}]
function barChart(series, xLabels, opts) {
  opts = opts || {};
  // Timeline must read LEFT→RIGHT (oldest→newest). `nights` is DESC-sorted,
  // so reverse a COPY of the data for display.
  if (!opts.noReverse) {
    xLabels = xLabels.slice().reverse();
    series = series.map(function (s) {
      var c = {};
      for (var k in s) {
        c[k] = s[k];
      }
      c.values = s.values.slice().reverse();
      return c;
    });
  }
  var W = 460,
    H = 180,
    PL,
    PR = 18,
    PT = 18,
    PB = 30;
  var cW,
    cH = H - PT - PB;
  var allVals = [];
  series.forEach(function (s) {
    allVals = allVals.concat(
      s.values.filter(function (v) {
        return v != null && isFinite(v);
      })
    );
  });
  var yMax = opts.yMax || (allVals.length ? Math.ceil(Math.max.apply(null, allVals) * 1.1) : 0) || 1;
  PL = axisRoom(axisLabels(0, yMax, opts.dec), 38);
  cW = W - PL - PR;
  var n = xLabels.length,
    nS = series.length;
  if (!n || !nS) return '';
  var groupW = cW / n,
    barW = Math.min(groupW / nS - 3, 22);

  var uid = ++_hrvChartUid;
  var svg = '';

  // gradient defs (one per series)
  var defs = '<defs>';
  series.forEach(function (s, si) {
    defs +=
      '<linearGradient id="bg' +
      uid +
      '-' +
      si +
      '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' +
      s.color +
      '" stop-opacity="0.95"/>' +
      '<stop offset="100%" stop-color="' +
      s.color +
      '" stop-opacity="0.55"/>' +
      '</linearGradient>';
  });
  defs += '</defs>';
  svg += defs;

  // grid
  [0, 0.25, 0.5, 0.75, 1].forEach(function (f) {
    var yv = yMax * f,
      ypos = PT + cH - f * cH;
    svg += '<line x1="' + PL + '" y1="' + ypos + '" x2="' + (W - PR) + '" y2="' + ypos + '" stroke="rgba(30,45,66,0.55)" stroke-width="1"/>';
    /* A count axis names whole numbers only, so 0.5 does not print as a second "1". */
    if (f > 0 && (opts.dec || yMax >= 10 || yv % 1 === 0))
      svg +=
        '<text x="' +
        (PL - 6) +
        '" y="' +
        (ypos + 4) +
        '" text-anchor="end" fill="var(--cx-axis,#7E97AE)" font-size="13" font-family="\'IBM Plex Mono\',monospace">' +
        yv.toFixed(opts.dec || 0) + // absence-ok: the number of decimals of an axis, not a value
        '</text>';
  });
  // x labels — first, last + a few evenly-spaced between (readable)
  var _bMaxTicks = 6;
  var _bTickIdx = [];
  if (n <= _bMaxTicks) {
    for (var bti = 0; bti < n; bti++) _bTickIdx.push(bti);
  } else {
    var _bStep = (n - 1) / (_bMaxTicks - 1);
    for (var bti = 0; bti < _bMaxTicks; bti++) _bTickIdx.push(Math.round(bti * _bStep));
    _bTickIdx = _bTickIdx.filter(function (v, ix, a) {
      return a.indexOf(v) === ix;
    });
  }
  _bTickIdx.forEach(function (i) {
    var anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    var gx = i === 0 ? PL : i === n - 1 ? W - PR : PL + i * groupW + groupW / 2;
    svg +=
      '<text x="' +
      gx +
      '" y="' +
      (H - 8) +
      '" text-anchor="' +
      anchor +
      '" fill="var(--cx-axis,#7E97AE)" font-size="13" font-family="\'IBM Plex Mono\',monospace">' +
      shortDate(xLabels[i]) +
      '</text>';
  });
  // bars — enforce minimum 3px visible width
  var barWMin = Math.max(barW, 3);
  series.forEach(function (s, si) {
    s.values.forEach(function (v, i) {
      if (v == null || !isFinite(v)) return;
      var h = Math.max(2, (v / yMax) * cH);
      var gx = PL + i * groupW;
      var bx = gx + (si - (nS - 1) / 2) * (barWMin + 1) + groupW / 2 - barWMin / 2;
      var by = PT + cH - h;
      var delay = (i * 0.025 + si * 0.05).toFixed(2) + 's';
      svg +=
        '<rect x="' +
        bx +
        '" y="' +
        by +
        '" width="' +
        barWMin +
        '" height="' +
        h +
        '" rx="3" fill="url(#bg' +
        uid +
        '-' +
        si +
        ')" opacity="0">' +
        '<animate attributeName="y"       from="' +
        (PT + cH) +
        '" to="' +
        by +
        '" dur="0.45s" begin="' +
        delay +
        '" calcMode="spline" keySplines="0.16 1 0.3 1" fill="freeze"/>' +
        '<animate attributeName="height"  from="0"           to="' +
        h +
        '"  dur="0.45s" begin="' +
        delay +
        '" calcMode="spline" keySplines="0.16 1 0.3 1" fill="freeze"/>' +
        '<animate attributeName="opacity" from="0"           to="1"      dur="0.2s"  begin="' +
        delay +
        '" fill="freeze"/>' +
        '</rect>';
      // Only show value label when bars are wide enough to be readable
      if (v > 0 && barWMin >= 8)
        svg +=
          '<text x="' +
          (bx + barWMin / 2) +
          '" y="' +
          (by - 4) +
          '" text-anchor="middle" fill="' +
          s.color +
          '" font-size="9" font-weight="600" font-family="\'IBM Plex Mono\',monospace" opacity="0">' +
          v +
          '<animate attributeName="opacity" from="0" to="1" dur="0.2s" begin="' +
          (parseFloat(delay) + 0.3).toFixed(2) +
          's" fill="freeze"/>' +
          '</text>';
    });
  });
  return makeSVG(W, H, svg);
}

// Spike timeline — dots on time axis per night
function spikeTimeline(nights) {
  var W = 1000,
    H = Math.max(60, nights.length * 26 + 26),
    PL = 54,
    PR = 16,
    PT = 22,
    PB = 10;
  var cW = W - PL - PR;
  /* The axis is 20:00 to 08:00, and it grows by whole hours to hold each event. The day folds at noon.
     Before, it folded at 20:00, so an event at 19:30 stood at the right edge and read as 08:00. */
  function fold(mfm) {
    return +mfm < 12 * 60 ? +mfm + 24 * 60 : +mfm;
  }
  function desatMfm(ev) {
    if (ev.startTMs == null || !isFinite(ev.startTMs)) return null;
    var d = new Date(ev.startTMs);
    return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
  }
  var tStart = 20 * 60,
    tEnd = 32 * 60;
  nights.forEach(function (n) {
    var desat = n.desat && Array.isArray(n.desat.events) ? n.desat.events.map(desatMfm) : [];
    var spike = Array.isArray(n.spikes)
      ? n.spikes.map(function (sp) {
          return sp.mfm;
        })
      : [];
    desat.concat(spike).forEach(function (mfm) {
      if (mfm == null || !isFinite(mfm)) return;
      tStart = Math.min(tStart, Math.floor(fold(mfm) / 60) * 60);
      tEnd = Math.max(tEnd, Math.ceil(fold(mfm) / 60) * 60);
    });
  });
  function xp(mfm) {
    return PL + ((fold(mfm) - tStart) / (tEnd - tStart)) * cW;
  }

  var svg = '';
  // time axis labels — own row at top, no legend competing
  for (var th = Math.ceil(tStart / 120) * 2; th * 60 <= tEnd; th += 2) {
    var h = th % 24;
    var x = PL + ((th * 60 - tStart) / (tEnd - tStart)) * cW;
    svg += '<line x1="' + x + '" y1="' + PT + '" x2="' + x + '" y2="' + (H - PB) + '" stroke="' + C.grid + '" stroke-width="1" stroke-dasharray="2 3"/>';
    svg += '<text x="' + x + '" y="14" text-anchor="middle" fill="' + C.text + '" font-size="12" font-family="\'IBM Plex Mono\',monospace">' + (h < 10 ? '0' : '') + h + 'h</text>';
  }

  nights.forEach(function (n, ni) {
    var y = PT + 12 + ni * 26;
    svg += '<line x1="' + PL + '" y1="' + y + '" x2="' + (W - PR) + '" y2="' + y + '" stroke="' + C.grid + '" stroke-width="1"/>';
    svg += '<text x="' + (PL - 5) + '" y="' + (y + 4) + '" text-anchor="end" fill="' + C.text + '" font-size="12" font-family="\'IBM Plex Mono\',monospace">' + escHTML(shortDate(n.date)) + '</text>';

    /* ── Desaturation events — transparent blue dots, sized by severity ──
       §∅ — THE TWIN OF THE HR-SPIKE FIX BELOW, over a field no producer ever wrote. This layer read
       `n.spo2Adv.events`, and `computeSpO2Advanced` returns
       `{ wtdsi, spo2IQR, condMeanBelow94, condPctBelow94, condPctN, nadirBins }`: it maps its nadir
       events into the bins and then drops them. So no night ever drew a desaturation dot, while the
       chart title and the legend below kept advertising "blue = desat events".
       The instant was fabricated too. `startTs + startIdx * 1000` assumes one row per second, and
       `oxydex-dsp.js` had already refused that arithmetic beside these very events: parseCSV carries
       absences, so a row INDEX is not a second offset, and DEEP-AUDIT-2026-07-11 §8 measured the worst
       desat of one lossy night landing 422 s / 849 s from its true time through this exact formula.
       The events the night DOES carry are `n.desat.events` — artifact-gated survivors, each stamped by
       `_stampEvent` with `startTMs` from its OWN parsed row, exported as `desatProfile.events` and
       restored on self-ingest. Read the same way as the per-night nadir plot below (`n.desat.events`).
       No stamp ⇒ no honest x ⇒ no dot, as for a spike with no `mfm`. An event whose depth or duration
       is absent draws a HOLLOW ring: present, claiming no magnitude. `(ev.depth || 0)` claimed one —
       a null depth became severity 0 and drew the SMALLEST disc, the mildest desat on the chart. */
    var _desatEv = (n.desat && n.desat.events) || [];
    (Array.isArray(_desatEv) ? _desatEv : []).forEach(function (ev) {
      var evMfm = desatMfm(ev);
      if (evMfm == null) return;
      var x = xp(evMfm);
      // Severity: depth × duration (similar to SBII), capped for visual sanity.
      // Typical event: depth 4–10%, duration 10–60s → severity 40–600.
      var _sevKnown = typeof ev.depth === 'number' && isFinite(ev.depth) && typeof ev.duration === 'number' && isFinite(ev.duration);
      if (!_sevKnown) {
        svg += '<circle cx="' + x.toFixed(1) + '" cy="' + y + '" r="3" fill="none" stroke="' + C.blue + '" stroke-width="1.2" opacity="0.6"/>';
        return;
      }
      var r = Math.max(2.5, Math.min(9, Math.sqrt(ev.depth * ev.duration) / 2.5));
      svg += '<circle cx="' + x.toFixed(1) + '" cy="' + y + '" r="' + r.toFixed(1) + '" fill="' + C.blue + '" opacity="0.35"/>';
    });

    // ── HR spikes — purple/amber/red dots, sized by rise above baseline ──
    (Array.isArray(n.spikes) ? n.spikes : []).forEach(function (sp) {
      /* §∅ — the CHART TWIN of the CSV fix (`oxydex-app.js` §∅ ESCAPE, "null - null === 0 IN JS"). An
         imported spike is restored with `baseline`/`peak`/`mfm` explicitly null (`oxydex-dsp.js`: "null
         stays null, never an index-derived guess"), and `sp.peak - sp.baseline` turned the pair into a
         measured 0 bpm rise whose dot drew at the SMALLEST radius in the mildest colour — the legend's
         "dot size = magnitude" asserting a magnitude nobody measured. `xp(sp.mfm)` was worse than
         cosmetic: `null < tStart` is TRUE, so `null + 1440` placed the spike at 24:00, a fabricated
         instant. No position ⇒ no dot (there is no honest x). Known position, unknown magnitude ⇒ a
         HOLLOW ring: the event is present and claims neither size nor a colour band. */
      if (sp.mfm == null || !isFinite(sp.mfm)) return;
      var x = xp(sp.mfm);
      var _riseKnown = typeof sp.peak === 'number' && isFinite(sp.peak) && typeof sp.baseline === 'number' && isFinite(sp.baseline);
      if (!_riseKnown) {
        svg += '<circle cx="' + x + '" cy="' + y + '" r="3" fill="none" stroke="' + C.purple + '" stroke-width="1.2" opacity="0.55"/>';
        return;
      }
      var rise = sp.peak - sp.baseline;
      var r = Math.max(3, Math.min(8, rise / 8));
      var col = rise > 40 ? C.red : rise > 25 ? C.amber : C.purple;
      svg += '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + col + '" opacity="0.85"/>';
    });
    if (n.osc && n.osc.episodeCount > 0) {
      var opacity = Math.min(0.7, ((n.osc ? n.osc.episodeCount : 0) / 20) * 0.7 + 0.1);
      svg += '<rect x="' + PL + '" y="' + (y + 6) + '" width="' + cW + '" height="3" rx="1" fill="' + C.teal + '" opacity="' + opacity + '"/>';
    }
  });

  return makeSVG(W, H, svg);
  // legend is rendered as HTML by the caller
}

// ═══════════════════════════════════════════
// RENDER
// ═══════════════════════════════════════════
// SpO₂ night-to-night CV = (SD / mean) · 100 percent — hoisted from renderAll's inline tab-4 builder so
// the surfaced hero number is a single TESTABLE function (§RN render-harness). The inline `·100` was
// unreachable by any gate, so a scale slip (·100 → ·10, a 10×-too-small CV that flips its coloring to
// always-good) shipped green.
function oxySpo2NightCV(sd, mean) {
  return +((sd / mean) * 100).toFixed(2);
}

/* The spread from night to night: the rule of the `crossNight` block in the JSON, count less one. The page
   divided by the count of the nights, so with three nights it showed a spread 18 % too small. */
function oxyNightSpread(vals) {
  if (!vals || vals.length < 2) return null;
  var mean =
    vals.reduce(function (a, b) {
      return a + b;
    }, 0) / vals.length;
  return Math.sqrt(
    vals.reduce(function (a, v) {
      return a + (v - mean) * (v - mean);
    }, 0) /
      (vals.length - 1)
  );
}

/* OX-7 S2 — T90 is a share of the MEASURED seconds, and the share alone does not say how many
   seconds that was: 0 % over three measured seconds printed the same green as 0 % over a night.
   The node now publishes `stats.spo2MeasuredSec`, and this note prints it beside the share. */
function oxyMeasuredNote(s) {
  var sec = s ? s.spo2MeasuredSec : null;
  if (sec == null || !isFinite(sec)) return '';
  if (sec < 120) return sec + ' s measured';
  if (sec < 3600) return Math.round(sec / 60) + ' min measured';
  return oxyFmtHm(sec / 60) + ' measured';
}
/* OX-7 S3 — the 7-night rolling mean, with the number of nights each point averaged. `nights` is
   newest first, so the window of night `i` is that night and the six OLDER ones, `i .. i + 6`.
   (The window read `i - 6 .. i`, the six NEWER nights: each point was a mean of the nights after
   it.) A night with no value leaves the mean and the count; a window with none is null and count 0.
   The point is kept at every count, and `oxyRollCountLegend` prints the counts. */
function oxyRoll7(nights, get, round) {
  var values = [],
    counts = [];
  for (var i = 0; i < nights.length; i++) {
    var sum = 0,
      k = 0;
    for (var j = i; j < nights.length && j < i + 7; j++) {
      var v = get(nights[j]);
      if (v != null && isFinite(v)) {
        sum += v;
        k++;
      }
    }
    values.push(k ? round(sum / k) : null);
    counts.push(k);
  }
  return { values: values, counts: counts };
}
/* The counts, oldest first as the chart draws them, with a run of one count folded to `7 ×24`. */
function oxyRollCountLegend(counts) {
  var chrono = counts.slice().reverse(),
    parts = [];
  for (var i = 0; i < chrono.length; ) {
    var j = i;
    while (j < chrono.length && chrono[j] === chrono[i]) j++;
    parts.push(j - i > 1 ? chrono[i] + ' ×' + (j - i) : String(chrono[i]));
    i = j;
  }
  return '<div class="legend-item">Nights averaged per point, oldest first: ' + parts.join(' · ') + '</div>';
}

/* The three cards that compare nights over time read this series. The page holds its nights newest
   first, so a fit over the list index gave a rise the sign of a fall, and it counted a gap of ten
   nights as one step. Here the nights stand oldest first and `x` is the days since the first one.
   A night with no date, or with no value, is left out; the card says how many nights it read. */
function oxyDatedSeries(nights, pick) {
  var out = [];
  nights.forEach(function (n) {
    var v = pick(n);
    var d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(n.date || '');
    if (!d || typeof v !== 'number' || !isFinite(v)) return;
    out.push({ date: n.date, x: Date.UTC(+d[1], d[2] - 1, +d[3]) / 86400000, y: v });
  });
  out.sort(function (a, b) {
    return a.x - b.x;
  });
  var x0 = out.length ? out[0].x : 0;
  out.forEach(function (p) {
    p.x -= x0;
  });
  return out;
}
function oxySignedNum(v) {
  return v > 0 ? '+' + v : v;
}
/* No limit for a slope has a source, so the card takes no colour. */
function oxySlopeCard(label, unit, series) {
  if (series.length < 3) return '';
  var lr = linReg(
    series.map(function (p) {
      return p.x;
    }),
    series.map(function (p) {
      return p.y;
    })
  );
  return lr ? metric(label, oxySignedNum(lr.slope), unit + ' per day · ' + series.length + ' nights', '') : '';
}
function oxyPbTrendCard(nights) {
  return oxySlopeCard(
    'PB Trend',
    'episodes',
    oxyDatedSeries(nights, function (n) {
      return n.osc ? n.osc.episodeCount : null;
    })
  );
}
function oxySolTrendCard(nights) {
  return oxySlopeCard(
    'SOL Trend',
    'min',
    oxyDatedSeries(nights, function (n) {
      return n.sleepArch ? n.sleepArch.solMin : null;
    })
  );
}
function oxyOdi4DeltaCard(nights) {
  var s = oxyDatedSeries(nights, function (n) {
    return n.odi4 ? n.odi4.rate : null;
  });
  if (s.length < 2 || s[0].x === s[s.length - 1].x) return '';
  var a = s[0],
    b = s[s.length - 1],
    card = { odi4Delta: +(b.y - a.y).toFixed(1) }; // keyed by the registry id
  return metric('ODI-4 Δ (first→last)', oxySignedNum(card.odi4Delta), '/hr change · ' + a.date + ' → ' + b.date, '');
}

/* The stability overview of the Multi-Night Summary: Best, Worst, the fit and the trend line.
   HOISTED out of `renderAll` so a test calls it with a night list and reads the string. `nights` is
   the page's list, newest first. Returns the opening of the `.mns-card` block; `renderAll` closes it. */
function oxyMnsOverview(nights) {
  var h = '';
  /* §∅ — THE FIT AND THE TWO EXTREMES READ THE SCORED NIGHTS ONLY. `linReg` refuses under two
     scores and returns `null`; this block read `lr.slope` with no guard, so three nights with no
     stability score replaced the whole page with a Render Error. Each reduction also kept its
     first operand unless BOTH nights carried a score, so an unscored newest night became Best
     (green) and Worst (red). A refused fit now omits the two fit cards and says why. With no
     scored night the page omits Best and Worst, and with one it says so. */
  var mnsScored = nights.filter(function (n) {
    return n.stab && n.stab.score != null && isFinite(n.stab.score);
  });
  /* OX-7 S1 — the fit reads the scored nights by their own dates, over days since the first one, as
     the other trend cards do. The list is newest first, so a fit over its index gave a rise the sign
     of a fall, and it counted a gap of ten nights as one step. No limit for a slope has a source, so
     the card takes no colour and the line says only which way the score goes. */
  var mnsDated = oxyDatedSeries(mnsScored, function (n) {
    return n.stab.score;
  });
  var lr = linReg(
    mnsDated.map(function (p) {
      return p.x;
    }),
    mnsDated.map(function (p) {
      return p.y;
    })
  );
  var mnsFitN = ' · ' + mnsDated.length + ' scored nights';
  var bestNight = mnsScored.length
    ? mnsScored.reduce(function (a, b) {
        return b.stab.score > a.stab.score ? b : a;
      })
    : null;
  var worstNight = mnsScored.length
    ? mnsScored.reduce(function (a, b) {
        return b.stab.score < a.stab.score ? b : a;
      })
    : null;
  var mnsOne = mnsScored.length === 1 ? ' · one scored night' : '';
  h += '<div class="sec-label">Multi-Night Summary</div>';
  h += '<div class="mns-card">';
  // ── Row 1: Best/Worst/R²/Trend ──────────────────────────────
  h += '<div class="mns-row-label">Stability overview</div>';
  h +=
    '<div class="grid">' +
    (bestNight ? metric('Best Night', bestNight.date, 'score ' + bestNight.stab.score + mnsOne, 'good said') : '') +
    (worstNight ? metric('Worst Night', worstNight.date, 'score ' + worstNight.stab.score + mnsOne, 'bad said') : '') +
    (lr ? metric('Stability R²', lr.r2, 'regression fit' + mnsFitN, '') + metric('Trend', oxySignedNum(lr.slope), 'pts/day' + mnsFitN, '') : '') +
    '</div>';
  if (lr) {
    var mnsWay = lr.slope > 0 ? ['📈', 'Rising'] : lr.slope < 0 ? ['📉', 'Falling'] : ['➡', 'Flat'];
    h +=
      '<div class="mns-trend-pill">' +
      '<span class="mns-trend-icon">' +
      mnsWay[0] +
      '</span>' +
      '<span class="mns-trend-txt">' +
      mnsWay[1] +
      ' (' +
      oxySignedNum(lr.slope) +
      ' per day over ' +
      mnsDated.length +
      ' scored nights)</span>' +
      '</div>';
  } else {
    h += '<div class="mns-trend-pill mns-trend-refused" data-refused="too-few-scored-nights"><span class="mns-trend-txt">No trend: fewer than two dates carry a stability score</span></div>';
  }
  return h;
}

/* ∅ MSX-25 (Shrike 2486 A4) — one night's value for a multi-night trend chart. A night that carries no
   such block is null, and both chart builders skip a null. A drawn 0 says "measured, none found". */
function trendVal(n, key) {
  var v = null;
  if (key === 'spikes') v = n.spikes ? n.spikes.length : null;
  else if (key === 'osc') v = n.osc ? n.osc.episodeCount : null;
  else if (key === 'motionPct') v = n.stats ? n.stats.motionPct : null;
  else if (key === 'aai') v = n.cross ? n.cross.autoArousalIdx : null;
  return v != null ? v : null;
}

function renderAll() {
  if (typeof window.UP === 'undefined') window.UP = {};
  try {
    // Each part of the page reads the shown view of a night (oxydex-fusion.js, `oxyShownNight`).
    var nights = Object.values(allNights)
      .map(window.oxyShownNight || Object)
      .sort(function (a, b) {
        return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
      });
    // Apply global View Window (affects trend charts + night list)
    // nights are DESC-sorted (newest first); slice(0, N) keeps the N newest.
    if (_gcWin && _gcWin < 999 && nights.length > _gcWin) nights = nights.slice(0, _gcWin);
    var html = '';

    // ── SELF-INGEST review mode (SELF-INGEST-2026-06-27) ─────────────────────────────────────────────
    // Active ONLY when an export was reloaded (window._oxyReview) AND every loaded night is from that
    // export (a mixed raw+export batch falls back to the normal analysis view). When active: inject the
    // CSS, mark <body> for print isolation, and lead with the review banner + clinical "bring-to-doctor"
    // summary (findings · KPIs · badged event timeline · provenance · disclaimer) + an honest greyed
    // placeholder for the per-second waveform the export does NOT carry. Nothing here recomputes or
    // re-stamps — it renders the export's STORED values verbatim (§2/§3/§4).
    var _review =
      window._oxyReview &&
      nights.length &&
      nights.every(function (n) {
        return n && n._fromExport;
      })
        ? window._oxyReview
        : null;
    try {
      _oxyInjectSelfIngestCSS();
      var _bd = document.body;
      if (_bd) {
        if (_review) _bd.classList.add('oxy-review');
        else _bd.classList.remove('oxy-review');
      }
    } catch (_ri) {}
    if (_review) {
      try {
        html += oxyReviewBanner(_review);
      } catch (_rb) {}
      try {
        html += oxyClinicalSummary(_review, nights);
      } catch (_rc) {
        html += '<div class="render-error-inline">⚠️ Clinical summary error: ' + escHTML(_rc.message) + '</div>';
      }
      try {
        html += '<div style="margin:0 0 22px">' + oxyGreyedPanel('Per-second SpO₂ / HR waveform') + '</div>';
      } catch (_rg) {}
    }

    // ── NIGHT HERO (Section 8 — most recent night) ──────────
    /* The headline is ODI-4, a validated index at Core depth. Recovery Readiness is an experimental
       composite of this suite, so its score, its driver and its training advice sit in one block at
       the Advanced depth (owner ruling 2026-12-23). The block shows the Stability Score when no
       readiness block answered. */
    if (nights[0] && !_oxyAdult(true)) html += '<div class="proj-range" id="oxyAgeLimit">' + escHTML(nights[0].shownLimits.oximetry.text) + '</div>';
    // The night that the pages show. The list is sorted with the newest first, and the newest is the default.
    var last = nights[window.OxyLook ? window.OxyLook.pick(nights) : 0];
    if (last) {
      var rScore = last.karv ? last.karv.readiness : last.stab ? last.stab.score : null;
      var rColor = last.karv ? last.karv.readinessColor : stabGradeClass(last.stab);
      var rTier = last.karv ? last.karv.readinessTier : last.stab ? last.stab.grade : '';
      var rNote = last.karv ? last.karv.trainingNote || '' : '';
      var rName = last.karv || !last.stab ? 'Recovery Readiness' : 'Stability Score · no readiness block';
      var oRate = _oxyHeadOdi(last);
      // ∅ a refused index has no band, so the hero keeps the neutral ink and says so.
      var oBand = _oxyAdult(_oxyOdiShownBand(last.odi4), null);
      var oCls = oBand === 'good' ? 'var(--status-ok)' : oBand === 'warn' ? 'var(--status-caution)' : oBand === 'bad' ? 'var(--status-concern)' : 'var(--text3)';
      var oNote = oxyFallsLeftOut(last.odi4).join(' · ');
      var oText =
        oRate != null && !_oxyAdult(true)
          ? last.shownLimits.oximetry.text
          : oBand == null && oRate != null
            ? 'under 5 events an hour, and more with the falls left out'
            : oBand === 'good'
              ? 'under 5 events an hour'
              : oBand === 'warn'
                ? '5 to 15 events an hour'
                : oBand === 'bad'
                  ? '15 events an hour or more'
                  : 'not scored on this night';
      var s0 = last.stats || {};

      var _ecg = typeof oxyEcgForNight === 'function' ? oxyEcgForNight(last) : null;
      html += '<div id="heroTop">';
      html += '<div class="readiness-hero" id="sec-readiness" style="--readiness-color:' + oCls + '"' + (oBand === 'good' ? ' data-pulse="true"' : '') + '>';
      html += '<div class="readiness-hero-label">ODI-4 · Last Night</div>';
      html += '<div class="readiness-date-badge">' + escHTML(last.date) + '</div>';
      html += '<div class="readiness-score">' + (oRate != null ? escHTML(oRate) + '<span class="rs-unit">/h</span>' : '—') + '</div>';
      html += '<div class="readiness-tier">' + oText + '</div>';
      if (oNote) html += '<div class="readiness-date-badge">' + escHTML(oNote) + '</div>';

      // Mini-metrics row
      html += '<div class="readiness-scores-grid">';
      if (s0.meanSpo2 != null) {
        var spo2Cls = sev(s0.meanSpo2, function (v) {
          return v >= 95 - upSpo2Adj() ? 'ok' : v >= 92 - upSpo2Adj() ? 'warn' : 'bad';
        });
        html += '<div class="readiness-subscore"><div class="rs-val ' + spo2Cls + '">' + evBadge('SpO₂') + escHTML(nzv(s0.meanSpo2, '%')) + '</div><div class="rs-label">SpO₂</div></div>';
      }
      if (last.hrv && last.hrv.hrSdnn != null) {
        html += '<div class="readiness-subscore"><div class="rs-val">' + evBadge('HR-Var') + escHTML(last.hrv.hrSdnn) + '</div><div class="rs-label">HR-Var</div></div>';
      }
      if (s0.durationMin) {
        /* Tern #25706 F3: this tile prints the recording span (registry `duration`), not sleep time,
           so its label is "Recorded" and it carries no sleep grade — the 360 / 300 min bands graded
           a recorded time as if it were sleep. OX-6 S3: the label still names a hole in the envelope.
           N1: `oxyFmtHm` rounds the whole minutes first, so a remainder of 59.5 min never prints "7h60m". */
        var recNote = oxyRecordedNote(s0);
        html +=
          '<div class="readiness-subscore"><div class="rs-val">' +
          evBadge('duration') +
          oxyFmtHm(s0.durationMin) +
          '</div><div class="rs-label">Recorded' +
          (recNote ? ' · ' + recNote : '') +
          '</div></div>';
      }
      if (last.hrv && last.hrv.hrFloor != null) {
        html += '<div class="readiness-subscore"><div class="rs-val">' + evBadge('HR Floor') + escHTML(last.hrv.hrFloor) + ' bpm</div><div class="rs-label">HR Floor</div></div>';
      }
      html += '</div>';

      // Zone 2 chips (if karv available)
      if (last.karv && last.karv.zones && last.karv.zones.z2) {
        var z2 = last.karv.zones.z2;
        html += '<div class="readiness-zones">';
        html += '<div class="readiness-zone-chip ok">' + evBadge('Z2 Window') + 'Z2 ' + escHTML(z2.low) + '–' + escHTML(z2.high) + ' bpm</div>';
        if (last.karv.mafHR) html += '<div class="readiness-zone-chip warn">' + evBadge('MAF HR') + 'MAF ≤' + escHTML(last.karv.mafHR) + ' bpm</div>';
        html += '</div>';
      }

      html += '<div class="readiness-lower" data-tier="secondary">';
      if (last.karv && last.karv.readinessNote) html += '<div class="proj-range">' + escHTML(last.karv.readinessNote) + '</div>';
      if (last.karv && last.karv.zonesRefusedText && last.karv.zonesRefusedText !== last.karv.readinessRefusedText)
        html += '<div class="proj-range">Training zones: ' + escHTML(last.karv.zonesRefusedText) + '</div>';
      html +=
        '<div class="readiness-lower-score">' +
        evBadge(last.karv || !last.stab ? 'Recovery Readiness' : 'Sleep Stability') +
        rName +
        ' <b class="' +
        stsCls(rColor) +
        '">' +
        (rScore != null ? escHTML(rScore) + '%' : '—') +
        '</b>' +
        (rTier ? ' · ' + escHTML(rTier) : '') +
        '</div>';
      if (last.karv && last.karv.readinessDriver) html += '<div class="proj-range">' + escHTML(last.karv.readinessDriver) + '</div>';
      if (rNote) html += '<div class="readiness-note">' + escHTML(rNote) + '</div>';
      html += '</div>';

      // The corner disc grades the headline value, which is ODI-4.
      html += '<span class="ev-corner">' + evBadge('ODI-4') + '</span>';
      html += '</div>'; // .readiness-hero
      try {
        if (typeof oxyHeroBenchCard === 'function') html += oxyHeroBenchCard(last, _ecg);
      } catch (_pae) {}
      html += '</div>'; // #heroTop
      try {
        if (typeof oxyEcgFusionSection === 'function') html += oxyEcgFusionSection(last, _ecg);
      } catch (_efe) {}
    }

    // ── Evidence legend (System-Cohesion §3) — one strip per view ─
    try {
      if (window.MetricRegistry) html += window.MetricRegistry.legend();
    } catch (_evl) {}

    // ── Global controls bar (once above all charts) ──────────────
    html += '<div class="global-controls">';
    html += '<div class="gc-left">';
    html += '<span class="gc-label">View Window:</span>';
    html += '<div class="gc-btn-group">';
    html += '<button class="gc-btn' + (_gcWin === 7 ? ' active' : '') + '" data-act="setGCWindow" data-win="7">7d</button>';
    html += '<button class="gc-btn' + (_gcWin === 14 ? ' active' : '') + '" data-act="setGCWindow" data-win="14">14d</button>';
    html += '<button class="gc-btn' + (_gcWin === 30 ? ' active' : '') + '" data-act="setGCWindow" data-win="30">30d</button>';
    html += '<button class="gc-btn' + (_gcWin >= 999 ? ' active' : '') + '" data-act="setGCWindow" data-win="999">All</button>';
    html += '</div></div>';
    html += '<div class="gc-right">';
    html += '<span class="gc-label">Smoothing:</span>';
    html += '<input type="range" id="gcSmooth" class="gc-range" min="0" max="5" value="' + _gcSmooth + '" data-act-input="oxyGcSmoothInput" data-act-change="setGCSmooth">';
    html += '<span class="gc-range-val" id="gcSmoothVal">' + _gcSmooth + '</span>';
    html += '</div></div>';

    // ── CHARTS (multi or single) ──────────────
    if (nights.length >= 2) {
      var dates = nights.map(function (n) {
        return n.date;
      });

      html += '<div class="sec-label sec-label-lg" id="sec-trends">Trends <span style="color:var(--text3);font-weight:var(--fw-regular);font-size:14px;">· ' + nights.length + ' nights</span></div>';
      html += '<div class="chart-grid">';

      // Chart 1: SpO2 mean
      html += '<div class="chart-wrap">';
      html += chartTitle('Mean SpO₂ % per Night', 'Mean SpO₂');
      html += lineChart(
        [
          {
            label: 'Mean SpO₂',
            color: C.teal,
            fill: true,
            values: nights.map(function (n) {
              return n.stats ? n.stats.meanSpo2 : null;
            })
          }
        ],
        dates,
        { yMin: 90, yMax: 100, dec: 1 }
      );
      html += '<div class="chart-legend">';
      html += '<div class="legend-item"><div class="legend-line" style="background:' + C.teal + '"></div>' + _oxyBadgeById('meanSpo2') + 'Mean SpO₂ %</div>';
      html += '</div></div>';

      // Chart 1b: T95 is a share near 0 to 20 %, so it has an axis of its own
      html += '<div class="chart-wrap">';
      html += chartTitle('T95% Time Below 95% per Night', 'T95');
      html += lineChart(
        [
          {
            label: 'T95%',
            color: C.amber,
            fill: true,
            values: nights.map(function (n) {
              return n.stats ? n.stats.t95pct : null;
            })
          }
        ],
        dates,
        { yMin: 0, dec: 1 }
      );
      html += '<div class="chart-legend">';
      html +=
        '<div class="legend-item"><div class="legend-line" style="background:' + C.amber + '"></div>' + _oxyBadgeById('t95') + '<span title="T95%: time below 95% SpO₂">T95% time below</span></div>';
      html += '</div></div>';

      // Chart 2: HR spikes + oscillation windows
      html += '<div class="chart-wrap">';
      html += chartTitle('HR Spikes · Oscillation Windows per Night', 'HR Spikes');
      html += barChart(
        [
          {
            label: 'HR Spikes',
            color: C.blue,
            values: nights.map(function (n) {
              return trendVal(n, 'spikes');
            })
          },
          {
            label: 'Osc Windows',
            color: C.teal,
            values: nights.map(function (n) {
              return trendVal(n, 'osc');
            })
          }
        ],
        dates,
        { dec: 0 }
      );
      html += '<div class="chart-legend">';
      html += '<div class="legend-item"><div class="legend-dot" style="background:' + C.blue + '"></div>' + _oxyBadgeById('hrSpikes') + 'HR spikes</div>';
      html += '<div class="legend-item"><div class="legend-dot" style="background:' + C.teal + '"></div>' + _oxyBadgeById('oscWindows') + 'Osc windows</div>';
      html += '</div></div>';

      // Chart 3: Min SpO2 trend (tight axis so night-to-night changes are visible)
      html += '<div class="chart-wrap">';
      html += chartTitle('Min SpO₂ % per Night', 'Min SpO₂');
      var minSpo2Vals = nights.map(function (n) {
        return n.stats ? n.stats.minSpo2 : null;
      });
      var minSpo2Defined = minSpo2Vals.filter(function (v) {
        return v !== null;
      });
      var minSpo2Floor = minSpo2Defined.length ? Math.max(80, Math.min.apply(null, minSpo2Defined) - 2) : 90;
      var minSpo2Ceil = minSpo2Defined.length ? Math.min(100, Math.max.apply(null, minSpo2Defined) + 2) : 100;
      html += lineChart([{ label: 'Min SpO₂', color: C.teal, fill: true, values: minSpo2Vals }], dates, { yMin: minSpo2Floor, yMax: minSpo2Ceil, dec: 0 });
      html += '<div class="chart-legend">';
      html += '<div class="legend-item"><div class="legend-line" style="background:' + C.teal + '"></div>' + _oxyBadgeById('minSpo2') + 'Min SpO₂ %</div>';
      html += '</div></div>';

      // Chart 4: ODI-4 rate trend
      html += '<div class="chart-wrap">';
      html += chartTitle('ODI-4 Rate (events/hr) per Night', 'ODI-4');
      html += lineChart(
        [
          {
            label: 'ODI-4',
            color: C.amber,
            fill: true,
            values: nights.map(function (n) {
              return n.odi4 ? n.odi4.rate : null;
            })
          }
        ],
        dates,
        { yMin: 0, dec: 1 }
      );
      html += '<div class="chart-legend">';
      html += '<div class="legend-item"><div class="legend-line" style="background:' + C.amber + '"></div>ODI-4 events/hr</div>';
      html += oxyStruckLegend(nights);
      html += '</div></div>';

      // Chart 5: HRV trend — pNN3 and HR floor
      var haveHrv = nights.some(function (n) {
        return n.hrv;
      });
      if (haveHrv) {
        // Chart A: HR-Var Proxy (SD bpm) — shows night-to-night arousal variation
        html += '<div class="chart-wrap">';
        html += chartTitle('HR-Var Proxy (SD bpm) per Night — relative only', 'HR-Var');
        html += lineChart(
          [
            {
              label: 'HR-Var SD',
              color: C.blue,
              fill: true,
              values: nights.map(function (n) {
                return n.hrv ? n.hrv.hrSdnn : null;
              })
            }
          ],
          dates,
          { yMin: 0, dec: 2 }
        );
        html += '<div class="chart-legend">';
        html +=
          '<div class="legend-item"><div class="legend-line" style="background:' +
          C.blue +
          '"></div><span title="SD of 1Hz HR values (bpm) — higher = more variable night">HR variability (SD)</span></div>';
        html += '</div></div>';

        // Chart B: pNN3 % — HF autonomic proxy
        html += '<div class="chart-wrap">';
        html += chartTitle('pNN3 % per Night (HF autonomic proxy)', 'pNN3');
        html += lineChart(
          [
            {
              label: 'pNN3 %',
              color: C.blue,
              fill: true,
              values: nights.map(function (n) {
                return n.hrv ? n.hrv.pnn3 : null;
              })
            }
          ],
          dates,
          { yMin: 0, dec: 1 }
        );
        html += '<div class="chart-legend">';
        html +=
          '<div class="legend-item"><div class="legend-line" style="background:' + C.blue + '"></div><span title="% consecutive HR pairs ≥3 bpm apart — HF vagal proxy">pNN3 HF proxy</span></div>';
        html += '</div></div>';

        // Chart C: HR Floor (p5 bpm) + HR Slope
        html += '<div class="chart-wrap">';
        html += chartTitle('HR Floor (p5 bpm) per Night', 'HR Floor');
        html += lineChart(
          [
            {
              label: 'HR Floor p5',
              color: C.blue,
              fill: true,
              values: nights.map(function (n) {
                return n.hrv ? n.hrv.hrFloor : null;
              })
            }
          ],
          dates,
          { yMin: 40, yMax: 65, dec: 0 }
        );
        html += '<div class="chart-legend">';
        html +=
          '<div class="legend-item"><div class="legend-line" style="background:' +
          C.blue +
          '"></div><span title="5th-percentile HR during sleep — lower = better parasympathetic tone">HR floor (p5)</span></div>';
        html += '</div></div>';

        // Chart D: HR Slope (bpm/hr) — negative = recovery arc (healthy)
        html += '<div class="chart-wrap">';
        html += chartTitle('HR Slope (bpm/hr) per Night', 'HR Slope');
        html += lineChart(
          [
            {
              label: 'HR Slope',
              color: C.blue,
              fill: false,
              values: nights.map(function (n) {
                return n.hrv ? n.hrv.hrSlope : null;
              })
            }
          ],
          dates,
          { dec: 2 }
        );
        html += '<div class="chart-legend">';
        html +=
          '<div class="legend-item"><div class="legend-line" style="background:' +
          C.blue +
          '"></div><span title="Negative = HR falling overnight (recovery) · Positive = rising (stress/fragmentation)">HR slope overnight</span></div>';
        html += '</div></div>';
      }

      // ── Chart 6: Motion & Restlessness ──────────────────
      html += '<div class="chart-wrap">';
      html += chartTitle('Movement & Restlessness per Night', 'Motion');
      html += barChart(
        [
          {
            label: 'Motion %',
            color: C.purple,
            values: nights.map(function (n) {
              return trendVal(n, 'motionPct');
            })
          },
          {
            label: 'Restless Win%',
            color: C.amber,
            values: nights.map(function (n) {
              return n.motion ? n.motion.arousalIndex : null;
            })
          }
        ],
        dates,
        { dec: 1 }
      );
      html += '<div class="chart-legend">';
      html += '<div class="legend-item"><div class="legend-dot" style="background:' + C.purple + '"></div>Overall motion %</div>';
      html += '<div class="legend-item"><div class="legend-dot" style="background:' + C.amber + '"></div><span title="Restless windows % (≥2% per 30min block)">Restless windows</span></div>';
      html += '</div></div>';

      // ── Chart 7: Hypoxic Burden ──────────────────────────
      html += '<div class="chart-wrap">';
      html += chartTitle('Hypoxic Burden Rate (%-min/hr below SpO₂ 94%)', 'Hypoxic Burden');
      html += lineChart(
        [
          {
            label: 'Hypoxic Burden',
            color: C.red,
            fill: true,
            values: nights.map(function (n) {
              return n.hb ? n.hb.rate : null;
            })
          }
        ],
        dates,
        { yMin: 0, dec: 1 }
      );
      html += '<div class="chart-legend">';
      html += '<div class="legend-item"><div class="legend-line" style="background:' + C.red + '"></div>%-min/hr — flag >25</div>';
      html += '</div></div>';

      // ── Chart 8: Sleep Stability Score ──────────────────
      html += '<div class="chart-wrap">';
      html += chartTitle('Sleep Stability Score (0-100) per Night', 'Sleep Stability');
      html += lineChart(
        [
          {
            label: 'Stability',
            color: C.green,
            fill: true,
            values: nights.map(function (n) {
              return n.stab ? n.stab.score : null;
            })
          }
        ],
        dates,
        { yMin: 0, yMax: 100, dec: 0 }
      );
      html += '<div class="chart-legend">';
      html += '<div class="legend-item"><div class="legend-line" style="background:' + C.green + '"></div>≥80 Good · 60-79 Fair · <60 Poor</div>';
      html += '</div></div>';

      // Move the Readiness chart up here so it sits within the core trend grid,
      // then close the core grid and open a collapsible "Advanced trends" group
      // for the long tail of research charts that follow.
      if (
        nights.some(function (n) {
          return n.karv;
        })
      ) {
        /* Each night keeps its place on the axis, and an absent value breaks the line. */
        var kPct = function (pick) {
          return nights.map(function (n) {
            var k = n.karv,
              v = k && k.hrMax ? pick(k) : null;
            return v == null ? null : Math.round((v / k.hrMax) * 100);
          });
        };
        var kRead = nights.map(function (n) {
          return n.karv ? n.karv.readiness : null;
        });
        var kZ2lo = kPct(function (k) {
          return k.zones && k.zones.z2 ? k.zones.z2.low : null;
        });
        var kZ2hi = kPct(function (k) {
          return k.zones && k.zones.z2 ? k.zones.z2.high : null;
        });
        var kMAF = kPct(function (k) {
          return k.mafHR;
        });
        html += '<div class="chart-wrap" id="sec-karv" data-tier="secondary">';
        html += chartTitle('Readiness &amp; Zone 2 Target per Night (% HRmax)', 'Recovery Readiness');
        html += lineChart(
          [
            { label: 'Readiness', color: C.teal, fill: true, values: kRead },
            { label: 'Z2 Low', color: C.blue, dashed: true, values: kZ2lo },
            { label: 'Z2 High', color: C.blue, values: kZ2hi },
            { label: 'MAF HR', color: C.amber, dashed: true, values: kMAF }
          ],
          dates,
          { yMin: 0, yMax: 100, dec: 0 }
        );
        html += '<div class="chart-legend">';
        html += '<div class="legend-item"><div class="legend-line" style="background:' + C.teal + '"></div>Readiness /100</div>';
        html += '<div class="legend-item"><div class="legend-line" style="background:' + C.blue + '"></div>Zone 2 window (% HRmax)</div>';
        html += '<div class="legend-item"><div class="legend-line" style="background:' + C.amber + ';border-top:2px dashed ' + C.amber + '"></div>MAF ceiling (% HRmax)</div>';
        html += '</div></div>';
      }

      // Close core trend grid, then open the Advanced Trends collapsible.
      // The <details> element gives free expand/collapse without any JS.
      html += '</div>'; // /.chart-grid CORE trends
      html += '<details class="adv-trends" id="sec-trends-advanced">';
      html += '<summary><span class="adv-icon">▶</span> Advanced trends <span class="adv-count">' + 'HRV · motion · hypoxic burden · CVD predictors · rolling means' + '</span></summary>';
      html += '<div class="chart-grid">';

      // ── v18 NEW TREND CHARTS ──

      // Chart: Delta-Index per Night
      html += '<div class="chart-wrap">';
      html += chartTitle('Δ-Index per Night (OSA screening metric)', 'Δ-Index');
      html += lineChart(
        [
          {
            label: 'Δ-Index',
            color: C.orange,
            fill: true,
            values: nights.map(function (n) {
              return n.desat ? n.desat.deltaIndex : null;
            })
          }
        ],
        dates,
        { yMin: 0, dec: 3 }
      );
      html +=
        '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
        C.orange +
        '"></div><span title="Mean 12s SpO₂ diff — ≤1.0 normal · >2.0 elevated">SpO₂ delta</span></div></div></div>';

      // Chart: Autonomic Arousal Index per Night
      html += '<div class="chart-wrap">';
      html += chartTitle('Autonomic Arousal Index (/hr)', 'AAI');
      html += lineChart(
        [
          {
            label: 'AAI',
            color: C.red,
            fill: true,
            values: nights.map(function (n) {
              return trendVal(n, 'aai');
            })
          }
        ],
        dates,
        { yMin: 0, dec: 1 }
      );
      html +=
        '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
        C.red +
        '"></div><span title="(HR spikes + ODI-4 events)/hr — proxy for total arousal burden">Arousal burden</span></div></div></div>';

      // Chart: Sleep Efficiency per Night
      html += '<div class="chart-wrap">';
      html += chartTitle('Sleep Efficiency % per Night', 'Sleep Eff');
      html += lineChart(
        [
          {
            label: 'Sleep Eff',
            color: C.teal,
            fill: true,
            values: nights.map(function (n) {
              return n.motSleep ? n.motSleep.sleepEff : null;
            })
          }
        ],
        dates,
        { yMin: 70, yMax: 100, dec: 1 }
      );
      html += '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' + C.teal + '"></div>% recording with zero motion — ≥90% target</div></div></div>';

      // Chart: 7-day rolling mean SpO2
      if (nights.length >= 3) {
        /* §∅ — `s + null` COERCES TO `s`, so an unmeasured night was dropped from the NUMERATOR
           while `w.length` still counted it in the denominator. One absent night in a 7-night window
           of 97 % plotted as 83 % — a dramatic false DIP on a chart whose whole job is to show
           drift, and the one direction a reader would act on. Reduced coverage ANNOTATES rather than
           refuses (§∅'s 2026-09-17 ruling: the window is sparse, not discontinuous), so the mean is
           taken over the nights that HAVE a value; a window with none is null and the renderer drops
           the point, exactly as the other series do since #2938's chart pass. */
        var _r7s = oxyRoll7(
          nights,
          function (x) {
            return x.stats ? x.stats.meanSpo2 : null;
          },
          function (m) {
            return +m.toFixed(2);
          }
        );
        var roll7spo2 = _r7s.values;
        html += '<div class="chart-wrap">';
        html += chartTitle('7-Day Rolling Mean SpO₂ (%)', 'Mean SpO₂');
        html += lineChart([{ label: '7d SpO₂', color: C.teal, fill: true, values: roll7spo2 }], dates, { yMin: 93, yMax: 100, dec: 2 });
        html +=
          '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
          C.teal +
          '"></div>Chronic drift indicator — flag if trending down</div>' +
          oxyRollCountLegend(_r7s.counts) +
          '</div></div>';
      }

      // Chart: 7-day rolling PB burden (total crossings)
      if (nights.length >= 3) {
        // ∅ a night with no oscillation computation is not a night with 0 crossings — it leaves the mean (cf. 7d SpO₂)
        var _r7p = oxyRoll7(
          nights,
          function (x) {
            return x.osc ? x.osc.totalCrossings : null;
          },
          Math.round
        );
        var roll7pb = _r7p.values;
        html += '<div class="chart-wrap">';
        html += chartTitle('7-Day Rolling PB Burden (avg crossings)', 'PB Episodes');
        html += lineChart([{ label: 'PB Burden', color: C.purple, fill: true, values: roll7pb }], dates, { yMin: 0, dec: 0 });
        html +=
          '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
          C.purple +
          '"></div>Rolling avg oscillation crossings — rising = worsening PB trend</div>' +
          oxyRollCountLegend(_r7p.counts) +
          '</div></div>';
      }

      // Chart: WtDSI per Night
      if (
        nights.some(function (n) {
          return n.spo2Adv;
        })
      ) {
        html += '<div class="chart-wrap">';
        html += chartTitle('WtDSI per Night (custom weighted desat severity)', 'WtDSI');
        html += lineChart(
          [
            {
              label: 'WtDSI',
              color: C.orange,
              fill: true,
              values: nights.map(function (n) {
                return n.spo2Adv ? n.spo2Adv.wtdsi : null;
              })
            }
          ],
          dates,
          { yMin: 0, dec: 3 }
        );
        html +=
          '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
          C.orange +
          '"></div>Σ(depth²×duration)/totalTime — custom depth²×duration index · <1.0 normal</div></div></div>';
      }

      // Chart: Nocturnal Stress Index
      if (
        nights.some(function (n) {
          return n.comp;
        })
      ) {
        html += '<div class="chart-wrap">';
        html += chartTitle('Nocturnal Stress Index (0-100)', 'NSI');
        html += lineChart(
          [
            {
              label: 'NSI',
              color: C.red,
              fill: true,
              values: nights.map(function (n) {
                return n.comp ? n.comp.nsi : null;
              })
            }
          ],
          dates,
          { yMin: 0, yMax: 100, dec: 0 }
        );
        html += '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' + C.red + '"></div>Composite: dip rate + AUC-90 + T95% + AAI</div></div></div>';
      }

      // Chart: RMSSD proxy per Night
      if (
        nights.some(function (n) {
          return n.hrAdv;
        })
      ) {
        html += '<div class="chart-wrap">';
        html += chartTitle('RMSSD Proxy per Night (1Hz HRV)', 'RMSSD');
        html += lineChart(
          [
            {
              label: 'RMSSD',
              color: C.blue,
              fill: true,
              values: nights.map(function (n) {
                return n.hrAdv ? n.hrAdv.rmssd : null;
              })
            }
          ],
          dates,
          { yMin: 0, dec: 2 }
        );
        html +=
          '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
          C.blue +
          '"></div>√(mean diff²) of clean HR — 1Hz proxy only · higher = more HRV variability</div></div></div>';
      }

      // Chart: Sleep Fragmentation Index
      if (
        nights.some(function (n) {
          return n.comp;
        })
      ) {
        html += '<div class="chart-wrap">';
        html += chartTitle('Sleep Fragmentation Index (/hr)', 'SFI');
        html += lineChart(
          [
            {
              label: 'SFI',
              color: C.amber,
              fill: true,
              values: nights.map(function (n) {
                return n.comp ? n.comp.sfi : null;
              })
            }
          ],
          dates,
          { yMin: 0, dec: 1 }
        );
        html += '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' + C.amber + '"></div>(WASO + HR spikes + osc episodes)/hr</div></div></div>';
      }

      // Chart: SBII per Night (CVD mortality predictor — Hui 2024)
      if (
        nights.some(function (n) {
          return n.sbii;
        })
      ) {
        html += '<div class="chart-wrap">';
        html += chartTitle('SBII per Night — CVD Mortality Predictor', 'SBII');
        html += lineChart(
          [
            {
              label: 'SBII',
              color: C.red,
              fill: true,
              values: nights.map(function (n) {
                return n.sbii ? n.sbii.sbii : null;
              })
            }
          ],
          dates,
          { yMin: 0, dec: 3 }
        );
        html +=
          '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
          C.red +
          '"></div>SHHS quintiles: Q1<2.58 · Q2 2.58–6.49 · Q3 6.49–12.8 · Q4 12.8–25.54 · Q5>25.54 (%min²/hr)</div></div></div>';
      }

      // Chart: pRED-3p per Night (CVD morbidity predictor — Hui 2024)
      if (
        nights.some(function (n) {
          return n.pred3p;
        })
      ) {
        html += '<div class="chart-wrap">';
        html += chartTitle('pRED-3p per Night — CVD Morbidity Predictor', 'pRED-3p');
        html += lineChart(
          [
            {
              label: 'pRED-3p',
              color: C.purple,
              fill: true,
              values: nights.map(function (n) {
                return n.pred3p ? n.pred3p.pred3p : null;
              })
            }
          ],
          dates,
          { yMin: 0, dec: 2 }
        );
        html +=
          '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
          C.purple +
          '"></div>SHHS quintiles: Q1<2.78% · Q2 2.78–6.19% · Q3 6.19–10.84% · Q4 10.84–19.04% · Q5>19.04%</div></div></div>';
      }

      // Chart: DesSev per Night
      if (
        nights.some(function (n) {
          return n.desSev;
        })
      ) {
        html += '<div class="chart-wrap">';
        html += chartTitle('DesSev per Night (Kulkas area-based)', 'DesSev');
        html += lineChart(
          [
            {
              label: 'DesSev',
              color: C.orange,
              fill: true,
              values: nights.map(function (n) {
                return n.desSev ? n.desSev.desSev : null;
              })
            }
          ],
          dates,
          { yMin: 0, dec: 2 }
        );
        html +=
          '<div class="chart-legend"><div class="legend-item"><div class="legend-line" style="background:' +
          C.orange +
          '"></div>%-min/hr area under desaturation curve — fully automated, no manual scoring needed</div></div></div>';
      }

      html += '</div>'; // /.chart-grid ADVANCED trends
      html += '</details>'; // /#sec-trends-advanced

      // ── Multi-night Statistical Summary ──
      // Built here but rendered AFTER Spike Timeline (per user request) — captured into a variable.
      var _mnsHtml = '';
      if (nights.length >= 3) {
        _mnsHtml += oxyMnsOverview(nights);

        // v20.3 Tier 4 longitudinal metrics — always runs since we're inside nights.length>=3
        {
          var t4html = '';
          // NSI mean ± SD
          var nsiVals = nights
            .map(function (n) {
              return n.comp ? n.comp.nsi : null;
            })
            .filter(function (v) {
              return v !== null;
            });
          if (nsiVals.length >= 3) {
            var nsiMean = +(
              nsiVals.reduce(function (a, b) {
                return a + b;
              }, 0) / nsiVals.length
            ).toFixed(1);
            var nsiSD = +oxyNightSpread(nsiVals).toFixed(1);
            t4html += metric('NSI Mean', nsiMean, nsiVals.length + 'n · ± ' + nsiSD, '');
          }
          // SpO2 night-to-night CV
          // §∅: `v !== null` passes an undefined meanSpo2, which makes the mean NaN —
          // and `NaN < 0.5` and `NaN < 1` are both false, so an absent night rendered
          // as a red "bad" night-to-night CV.
          var spo2Vals = nights
            .map(function (n) {
              return n.stats ? n.stats.meanSpo2 : null;
            })
            .filter(function (v) {
              return v != null && isFinite(v);
            });
          if (spo2Vals.length >= 3) {
            var spo2Mean =
              spo2Vals.reduce(function (a, b) {
                return a + b;
              }, 0) / spo2Vals.length;
            var spo2CV = oxySpo2NightCV(oxyNightSpread(spo2Vals), spo2Mean);
            t4html += metric('SpO2 Night CV', spo2CV + '%', 'variability', spo2CV < 0.5 ? 'good' : spo2CV < 1 ? 'warn' : 'bad');
          }
          t4html += oxyPbTrendCard(nights);
          // Worst-night recurrence
          /* §∅ — the NUMERATOR excluded nights with no stability score and the DENOMINATOR kept
             them, so every unscored night silently counted as "not poor" and diluted the rate. The
             denominator is now the SCORED nights, and the sub-label states that population rather
             than the night count — a rate whose denominator is not the thing it was measured over is
             not a rate. Coverage annotates (the nights are sparse, not discontinuous); with nothing
             scored there is no rate to publish, so it refuses. */
          var scoredNights = nights.filter(function (n) {
            return n.stab && n.stab.score != null;
          });
          var poorNights = scoredNights.filter(function (n) {
            return n.stab.score < 50;
          }).length;
          var poorPct = scoredNights.length ? +((poorNights / scoredNights.length) * 100).toFixed(0) : null;
          t4html += metric(
            'Poor Nights (<50)',
            poorPct == null ? '—' : poorPct + '%',
            poorPct == null ? 'no night carries a stability score' : poorNights + ' of ' + scoredNights.length + ' scored',
            ''
          );
          t4html += oxyOdi4DeltaCard(nights) + oxySolTrendCard(nights);
          if (t4html) {
            _mnsHtml += '<div class="mns-divider"></div>';
            _mnsHtml += '<div class="mns-row-label">Longitudinal metrics</div>';
            _mnsHtml += '<div class="grid">' + t4html + '</div>';
          }
        } // end tier-4 block

        // ── Robustness layer (shared crossNight() engine, §1c) — ADDITIVE ──
        // Adds Mann–Kendall (τ,p), bootstrap 95% CI & personal-baseline z-scores on top
        // of the existing stats above. Existing rows/numbers are untouched.
        if (window.OXYCross) {
          var _chrono = nights.slice().reverse(); // nights is DESC (newest first) → ascending for trend
          var _rbHtml = '',
            _rbHead = [];
          var _rbDefs = [
            { key: 'odi4', label: 'ODI-4', unit: '/hr' },
            { key: 'meanSpo2', label: 'Mean SpO₂', unit: '%' },
            { key: 't90', label: 'T90', unit: '%' },
            { key: 'nsi', label: 'NSI', unit: '' },
            { key: 'sleepEff', label: 'Sleep Eff', unit: '%' },
            { key: 'meanHr', label: 'Mean HR', unit: 'bpm' }
          ];
          _rbDefs.forEach(function (rd) {
            var def = window.OXYCross.OXY_DEFS[rd.key];
            if (!def) return;
            var ser = _chrono
              .map(function (n, i) {
                /* IN-3 (Tern batch 58) — `nightWeight` answers null for a night that states neither
                   coverage nor an analysed share, and `crossNight` reads a null weight as 1. An
                   unmeasured night then outweighed one measured at 20 %. The card floors the null at
                   0.05, the envelope's `W_FLOOR`, the way `crossNightBlock` does in oxydex-cross.js. */
                var nw = window.OXYCross.nightWeight(n);
                return { x: i, t: window.OXYCross.nightTms(n), v: def.get(n), w: nw == null || !isFinite(nw) ? 0.05 : nw };
              })
              .filter(function (p) {
                return p.v != null && isFinite(p.v);
              });
            if (ser.length < 3) return;
            var st = window.OXYCross.crossNight(ser, { good: def.good });
            var zsev = st.zLatest == null ? '' : Math.abs(st.zLatest) >= DexKernel.K.Z_BAD ? 'bad' : Math.abs(st.zLatest) >= DexKernel.K.Z_WARN ? 'warn' : 'good';
            var ciSig = st.ci && (st.ci[0] > 0 || st.ci[1] < 0) ? ' · Δ sig' : '';
            var sub =
              'τ ' +
              (st.tau == null ? '—' : st.tau) +
              ' · p ' +
              (st.p == null ? '—' : st.p) +
              ' · ' +
              (window.CrossNightEnvelope ? window.CrossNightEnvelope.trendText(st.trendLabel, st.trendLabelReason) : st.trendLabel) +
              ciSig;
            _rbHtml += metric(
              rd.label + ' z',
              st.zLatest == null ? '—' : (st.zSaturated ? (st.zLatest > 0 ? '≥ +' : '≤ −') + Math.abs(st.zLatest) : (st.zLatest > 0 ? '+' : '') + st.zLatest) + 'σ',
              sub,
              zsev
            );
            if (st.zLatest != null && Math.abs(st.zLatest) >= DexKernel.K.Z_HEADLINE)
              _rbHead.push(rd.label + ' ' + (st.zSaturated ? (st.zLatest > 0 ? '≥ +' : '≤ −') + Math.abs(st.zLatest) : (st.zLatest > 0 ? '+' : '') + st.zLatest) + 'σ vs baseline');
          });
          if (_rbHtml) {
            _mnsHtml += '<div class="mns-divider"></div>';
            _mnsHtml +=
              '<div class="mns-row-label">Robustness · personal baseline &amp; non-parametric trend ' +
              '<span style="opacity:.6;font-weight:var(--fw-regular)">shared crossNight() engine — Mann–Kendall τ/p · bootstrap 95% CI · z-scores · coverage-weighted</span></div>';
            _mnsHtml += '<div class="grid">' + _rbHtml + '</div>';
            if (_rbHead.length)
              _mnsHtml += '<div class="mns-trend-pill"><span class="mns-trend-icon">📌</span><span class="mns-trend-txt">Newest night: ' + _rbHead.slice(0, 3).join(' · ') + '</span></div>';
          }
        } // end robustness layer

        _mnsHtml += '</div>'; // /.mns-card — always close (opened at start of nights>=3 block above)
      }
    } // if nights.length >= 2 — end of main chart-grid section

    // ── VO₂max trend graph REMOVED 2026-06-22 (per review) — the per-night
    // VO₂max estimate cards remain; the noisy research-tier trend line is gone.

    // ── Spike Timeline (next chart) ───────────────────────────────────
    if (
      nights.some(function (n) {
        return n.spikes && n.spikes.length > 0;
      })
    ) {
      html += '<div class="chart-grid"><div class="chart-wrap">';
      html += chartTitle('Spike Timeline · dot size = magnitude · teal bar = osc windows · blue = desat events', 'HR Spikes');
      html += spikeTimeline(nights);
      html += '<div class="chart-legend">';
      html += '<div class="legend-item"><div class="legend-dot" style="background:' + C.purple + ';width:6px;height:6px"></div>HR spike mild ≤25 BPM</div>';
      html += '<div class="legend-item"><div class="legend-dot" style="background:' + C.amber + ';width:7px;height:7px"></div>HR med 26–40</div>';
      html += '<div class="legend-item"><div class="legend-dot" style="background:' + C.red + ';width:9px;height:9px"></div>HR major &gt;40</div>';
      html += '<div class="legend-item"><div class="legend-dot" style="background:' + C.blue + ';width:7px;height:7px;opacity:0.5"></div>desat event (size = depth × duration)</div>';
      html += '<div class="legend-item"><div style="width:14px;height:3px;background:' + C.teal + ';border-radius:1px"></div>osc windows</div>';
      html += '</div>';
      html += '</div></div>';
    }

    // ── Multi-Night Summary — rendered AFTER Spike Timeline (per user request) ──
    if (_mnsHtml) html += _mnsHtml;

    // ── SUMMARY TABLE ────────────────────────
    html += '<div class="sec-label sec-label-lg" id="sec-nights">Night Summary</div>';
    // Research-mode night-jump rail — fixed anchors to leap between nights
    // without scrolling the (still long) expanded dumps. Hidden in core/advanced
    // and toggled by syncAccordions().
    html += '<div id="nightJumpRail" aria-label="Jump to night">';
    html += '<div class="njr-title">Nights</div>';
    nights.forEach(function (n, idx) {
      var lbl = typeof shortDate === 'function' ? shortDate(n.date) : escHTML(String(n.date).slice(0, 10));
      html +=
        '<button class="njr-item' +
        (idx === 0 ? ' njr-latest' : '') +
        '" data-act="jumpToNight" data-idx="' +
        idx +
        '" title="' +
        escHTML(n.date) +
        '">' +
        '<span class="njr-idx">' +
        (idx === 0 ? '★' : idx + 1) +
        '</span>' +
        '<span class="njr-date">' +
        escHTML(lbl) +
        '</span>' +
        '</button>';
    });
    html += '</div>';
    html += '<div class="night-table">';
    nights.forEach(function (n, idx) {
      html +=
        '<div class="night-row" aria-label="Night ' +
        escHTML(n.date) +
        ' — click to expand details" aria-expanded="false" data-act="toggleDetail" data-det="det' +
        idx +
        '" role="button" tabindex="0" data-act-keydown="toggleDetailKey">';
      try {
        html += nightRowInner(n);
      } catch (e) {
        html += '<div class="render-error-inline">⚠️ Row error (' + escHTML(n.date) + '): ' + escHTML(e.message) + '</div>';
      }
      html += '</div>';
      // n.date is escaped here exactly as the night-row aria-label and the error inline above do —
      // it arrives verbatim from user JSON in review mode and this attribute was the one site missing it.
      html += '<div class="night-detail" id="det' + idx + '" role="region" aria-label="Details for night ' + escHTML(n.date) + '">';
      try {
        html += nightDetail(n, idx);
      } catch (e) {
        html +=
          '<div class="render-error-detail">⚠️ Detail error (' +
          escHTML(n.date) +
          '): ' +
          escHTML(e.message) +
          '<br><small>' +
          escHTML((e.stack || '').split('\n').slice(1, 3).join(' | ')) +
          '</small></div>';
      }
      html += '</div>';
    });
    html += '</div>';

    // ── FULL METRICS TABLE (ECGDex-style) — most-recent night, all modes ──
    if (last) {
      try {
        if (typeof oxyFrontFullTable === 'function') html += oxyFrontFullTable(last);
      } catch (_fte) {}
    }

    // ── EXPORTS — render into dedicated fixed bar outside #results ──
    var _exportBar = document.getElementById('exportBar');
    if (_exportBar) {
      var _ebHtml = '<span class="eb-label">Export</span>';
      _ebHtml += '<div class="eb-grp">';
      _ebHtml += '<button class="eb-btn eb-json" type="button" data-act="exportJSON">⬇ JSON' + (_review ? ' (derived)' : '') + '</button>';
      _ebHtml += '<button class="eb-btn eb-csv" type="button" data-act="exportCSV">⬇ CSV</button>';
      _ebHtml += '<button class="eb-btn eb-pdf" type="button" data-act="print">' + (_review ? '🖨 Clinical PDF' : '⬇ PDF') + '</button>';
      // SELF-INGEST §5 — "scrub for sharing" toggle (default ON): strips the device serial / filename /
      // input sha256 from the exported JSON while keeping the clinical summary + a coarse build stamp.
      var _scrubOn = !!(typeof window !== 'undefined' && window._oxyScrub);
      _ebHtml +=
        '<label class="eb-scrub" title="Strip device serial / filename / input hash from the exported JSON — keeps the clinical summary, a coarse build stamp and the age behind the heart-rate zones. For sharing with a clinician.">' +
        '<input type="checkbox" ' +
        (_scrubOn ? 'checked ' : '') +
        'data-act-change="oxySetScrub"> Scrub for sharing (your age stays in the file)</label>';
      _ebHtml += '</div>';
      _ebHtml += '<span class="eb-spacer"></span>';
      _ebHtml += '<div class="eb-grp">';
      _ebHtml += '<button class="eb-btn eb-ghost" type="button" data-act="downloadParser">⬇ Parser</button>';
      _ebHtml += '<button class="eb-btn eb-ghost" type="button" data-act="addMoreFiles">+ Add files</button>';
      _ebHtml += '<button class="eb-btn eb-danger" type="button" data-act="clearAll">✕ Clear</button>';
      _ebHtml += '</div>';
      _exportBar.innerHTML = _ebHtml;
      _exportBar.style.display = 'flex';
    }

    setIfPresent('results', 'innerHTML', html);
    safeStyle('results', 'display', 'block');
    try {
      document.dispatchEvent(new Event('renderComplete'));
    } catch (_rce) {}
    // Auto-detect profile from uploaded data
    try {
      profileAutoDetectUpdate(nights);
    } catch (_pe) {}
    if (window.OxyLook) window.OxyLook.draw(nights, _review);
    var _told = document.getElementById('errorMsg');
    if (_told && _told.dataset && _told.dataset.render) {
      delete _told.dataset.render;
      _told.style.display = 'none';
    }
  } catch (e) {
    var errDetail = e.message + (e.stack ? ' @ ' + e.stack.split('\n').slice(1, 3).join(' | ') : '');
    var errEl = document.getElementById('results');
    if (errEl) {
      errEl.innerHTML =
        '<div class="results-error-block card">' +
        '<strong>⚠ Render Error</strong><br><code class="error-code">' +
        escHTML(errDetail) +
        '</code>' +
        '<br><br><button class="btn btn-outline" data-act="clearAll">Clear &amp; try again</button></div>';
      errEl.style.display = 'block';
    }
    /* The block above stands on the page Across Nights, and a page with no result is hidden. So the message also
       stands in the line above all pages, and it goes with the next drawing that ends well. */
    var _tell = document.getElementById('errorMsg');
    if (_tell && typeof showError === 'function') {
      showError('Not all pages were drawn: ' + e.message);
      if (_tell.dataset) _tell.dataset.render = '1';
    }
    console.error('renderAll crash:', e);
  }
}

function renderSmartSummary(n) {
  if (!n.summary) return '';
  var s = n.summary;
  // ∅ a null score is not a good one — `null < 3` is TRUE in JS, which coloured "nothing scoreable" green
  var sc = s.overallScore == null ? 'ss-na' : s.overallScore < 3 ? 'ss-good' : s.overallScore < 6 ? 'ss-warn' : 'ss-bad';
  var st = n.stats,
    h = n.hrv,
    sa = n.sleepArch;

  /* The number takes no colour of its own. It had the limits of the tile a second time, with the
     other side of each edge, so one value had two colours in one tile. The tile keeps the colour. */
  function cv(val, unit) {
    if (val == null) return '<span class="val-null">—</span>';
    return '<span class="cv-neutral">' + escHTML(val) + (unit || '') + '</span>';
  }

  /* §∅ — `Math.floor(null / 60)` is 0, so a night whose duration was never derived rendered
     "0h 00m" and, at the KPI below, was graded **bad** on a measurement nobody made. `durationMin`
     is nulled deliberately upstream (oxydex-dsp.js, the §∅ stats pass). Absent input refuses. */
  var durH = st && st.durationMin != null ? Math.floor(st.durationMin / 60) : null;
  var durM = st && st.durationMin != null ? Math.round(st.durationMin % 60) : null;

  var html = '<div class="smart-summary">';
  html += '<div class="ss-impression ' + sc + '">' + impressionBlockBadge(s.impressionCites) + escHTML(s.impression) + '</div>';

  // ── Three proj-cards side-by-side (no more tabs — all visible) ────
  /* The border of the three cards is neutral. It took the one overall grade, so an oxygen card could
     show red because of the heart rate, and a night with no score got three red cards. */
  html += '<div class="proj-grid">';

  // ── CARD: OXYGEN ───────────────────────────────────────────────
  html += '<div class="proj-card proj-neutral">';
  html += '<div class="proj-header">' + '<span class="cat-tag cat-ox">O₂</span>' + '<span class="proj-title">Oxygen</span>' + '</div>';
  html += '<div class="ss-kpi-grid">';
  if (st) {
    html += ssKPI(
      'Mean SpO₂',
      cv(st.meanSpo2, '%'),
      sev(st.meanSpo2, function (v) {
        return v >= 95 - upSpo2Adj() ? 'good' : v >= 93 - upSpo2Adj() ? 'warn' : 'bad';
      })
    );
    html += ssKPI(
      'Min SpO₂',
      cv(st.minSpo2, '%'),
      sev(st.minSpo2, function (v) {
        return v >= 90 - upSpo2Adj() ? 'good' : v >= 85 - upSpo2Adj() ? 'warn' : 'bad';
      })
    );
    html += ssKPI(
      'T95% Time',
      cv(st.t95pct, '%'),
      sev(st.t95pct, function (v) {
        return v < 5 ? 'good' : v < 15 ? 'warn' : 'bad';
      })
    );
    html += ssKPI('T90% Time', cv(st.t90pct, '%'), 'neutral');
  }
  if (n.odi4) html += ssKPI('ODI-4 Rate', cv(n.odi4.rate, '/hr'), _oxyOdiSev(n.odi4, 'good'));
  // ODI-3 IS NOT GRADED — there is no published ODI-3 severity band to grade it against
  // (REFERENCE-GUIDE-AUDIT dim 3). The guide publishes an ODI-**4** table (AASM <5/5-14.9/15-29.9/>=30)
  // and says of ODI-3 only that it is "more sensitive for mild hypoxemia"; `oxydex-registry.js` carries a
  // definition citation and no thresholds. This site had borrowed ODI-4's bands VERBATIM from the line
  // above; `nightDetail` invented a different ladder. Literature settles it: published ODI-3 numbers are
  // population-specific DIAGNOSTIC cut-offs against AHI (4.3, 10, 12, 13.1, 26 /hr across cohorts), not a
  // severity ladder — and ODI-3 vs AHI concordance is only FAIR (kappa 0.32) with ODI-3 systematically
  // over-classifying, so borrowing ODI-4's ladder is a BIASED approximation, not a neutral one. Neutral,
  // per the ODRI precedent below. Restore a ladder only WITH a citation, in both sites at once.
  if (n.odi3) html += ssKPI('ODI-3 Rate', cv(n.odi3.rate, '/hr'), 'neutral');
  if (n.t88t85) html += ssKPI('T88 Time', cv(n.t88t85.t88Min, 'min'), n.t88t85.t88Min == null ? 'neutral' : n.t88t85.t88Min === 0 ? 'good' : n.t88t85.t88Min < 1 ? 'warn' : 'bad');
  if (n.hypDose) html += ssKPI('HD94/hr', cv(n.hypDose.hd94PerHr, ''), n.hypDose.hd94PerHr < 60 ? 'good' : n.hypDose.hd94PerHr < 200 ? 'warn' : 'bad');
  if (n.odri) html += ssKPI('ODRI', cv(n.odri.odri, ''), 'neutral');
  if (n.spo2Shape) html += ssKPI('SpO₂ Skew', cv(n.spo2Shape.spo2Skew, ''), n.spo2Shape.spo2Skew > -0.5 ? 'good' : n.spo2Shape.spo2Skew > -1 ? 'warn' : 'bad');
  html += '</div>';
  if (oxyOdiNotes(n)) html += '<div class="legend-item">' + escHTML(oxyOdiNotes(n)) + '</div>';
  html += typeof spo2ElevNote === 'function' ? spo2ElevNote() : ''; // #43: disclose the altitude norm-shift where it grades SpO₂
  html += ssIssuesBars(s.top5, 'spo2');
  html += '</div>'; // /.proj-card oxygen

  // ── CARD: CARDIO ───────────────────────────────────────────────
  html += '<div class="proj-card proj-neutral">';
  html += '<div class="proj-header">' + '<span class="cat-tag cat-hr">HR</span>' + '<span class="proj-title">Cardio</span>' + '</div>';
  html += '<div class="ss-kpi-grid">';
  if (st) {
    html += ssKPI(
      'Mean HR',
      cv(st.meanHr, 'bpm'),
      sev(st.meanHr, function (v) {
        return v < 60 ? 'good' : v < 70 ? 'warn' : 'bad';
      })
    );
    html += ssKPI(
      'Min HR',
      cv(st.minHr, 'bpm'),
      sev(st.minHr, function (v) {
        return v >= 40 ? 'good' : v >= 35 ? 'warn' : 'bad';
      })
    );
    html += ssKPI(
      'Max HR',
      cv(st.maxHr, 'bpm'),
      sev(st.maxHr, function (v) {
        return v < 90 ? 'good' : v < 110 ? 'warn' : 'bad';
      })
    );
    // Perfusion index (OXYDEX-PULSE-RESOURCING §4 Phase 1) — rendered ONLY when the capture carried it
    // (Health-Box OXYFRAME). A ViHealth CSV night has meanPi === null and simply omits the card, rather
    // than showing a fabricated 0 or a "—" on every night that never had a PI sensor reading. The badge
    // is auto-wired from the `meanPi` registry entry by label (measured).
    if (st.meanPi != null) html += ssKPI('Perfusion Idx', cv(st.meanPi, '%'), st.meanPi >= 1 ? 'good' : st.meanPi >= 0.4 ? 'warn' : 'bad');
    html += ssKPI(
      'HR Spikes',
      cv(n.spikes && n.spikes.length != null ? n.spikes.length : null, ''),
      !n.spikes || n.spikes.length == null ? 'neutral' : n.spikes.length < 3 ? 'good' : n.spikes.length < 10 ? 'warn' : 'bad'
    );
  }
  if (h) {
    html += ssKPI('RMSSD', cv(h.rmssd, 'bpm*'), 'neutral'); // *1Hz proxy, not true ms
    // The three below are 1 Hz-proxy statistics with NO external ladder, and they were graded here and
    // graded DIFFERENTLY in `nightDetail` (52/60 vs 55/65; 3/2 vs 4/2.5; 0/1 vs 0/1.5) — two ladders means
    // at least one is invented, and a reader saw the same night called two things on two screens. Note the
    // precedent is INSIDE this block: RMSSD (above) and Noc. Dip (below) are already `neutral` for being
    // 1 Hz proxies, and `nightDetail` labels the whole section "(relative comparison only)". These three
    // were the inconsistent members. Neutral until a published band exists — then grade in BOTH sites.
    html += ssKPI('HR-Var SD', cv(h.hrSdnn, 'bpm'), 'neutral');
    html += ssKPI('HR Floor', cv(h.hrFloor, 'bpm'), 'neutral');
    html += ssKPI('HR Slope', cv(h.hrSlope, '/hr'), 'neutral');
    html += ssKPI('Noc. Dip', cv(n.hrnDip ? n.hrnDip.hrnDip : null, '% (intra)'), 'neutral');
  }
  if (n.poincare) {
    html += ssKPI('SD1', cv(n.poincare.sd1, 'bpm*'), 'neutral');
    html += ssKPI('SD1/SD2', cv(n.poincare && n.poincare.sd1sd2Ratio != null ? n.poincare.sd1sd2Ratio : null, ''), 'neutral');
  }
  if (n.karv && n.karv.zones && n.karv.zones.z2) {
    html += ssKPI('Readiness', cv(n.karv.readiness, '%'), escHTML(n.karv.readinessColor || 'neutral'), '', 'secondary');
    html += ssKPI('Z2 Window', '<span class="text-blue">' + escHTML(n.karv.zones.z2.low || '?') + '–' + escHTML(n.karv.zones.z2.high || '?') + ' bpm</span>', 'neutral');
    if (n.karv.mafHR != null) html += ssKPI('MAF HR', '<span class="text-yellow">' + escHTML(n.karv.mafHR) + ' bpm</span>', 'neutral');
  } else if (n.karv && n.karv.readiness != null) html += ssKPI('Readiness', cv(n.karv.readiness, '%'), escHTML(n.karv.readinessColor || 'neutral'), '', 'secondary');
  html += '</div>';
  var limNote = oxyLimitNote(n, ['heartRate', 'hrv']);
  if (limNote) html += '<p class="hrv-proxy-note">' + escHTML(limNote) + '</p>';
  html += '<p class="hrv-proxy-note">* = summary-mode proxy derived from 1Hz HR data, not raw RR intervals. Use for trend tracking only, not clinical HRV comparison.</p>';
  html += ssIssuesBars(s.top5, 'hr');
  html += '</div>'; // /.proj-card cardio

  // ── CARD: SLEEP ────────────────────────────────────────────────
  html += '<div class="proj-card proj-neutral">';
  html += '<div class="proj-header">' + '<span class="cat-tag cat-slp">SL</span>' + '<span class="proj-title">Sleep</span>' + '</div>';
  html += '<div class="ss-kpi-grid">';
  var durStr = durH == null ? null : durH + 'h ' + (durM < 10 ? '0' : '') + durM + 'm';
  html += ssKPI(
    'Duration',
    durStr == null ? '<span class="val-null">—</span>' : '<span class="cv-neutral">' + durStr + '</span>',
    durStr == null ? 'neutral' : durH >= 7 ? 'good' : durH >= 6 ? 'warn' : 'bad'
  );
  if (sa) {
    var _motPct = st ? st.motionPct : null;
    html += ssKPI('SOL', cv(sa.solMin, 'min'), sa.solMin == null ? 'neutral' : sa.solMin < 15 ? 'good' : sa.solMin < 30 ? 'warn' : 'bad');
    html += ssKPI('WASO', cv(sa.wasoMin, 'min'), 'neutral');
    /* §∅ — `motionPct` is DELIBERATELY null when the motion column is stuck or absent (`oxydex-dsp.js`:
       "an explicit null plus the reason"), and the two `!= null` tests only guard the 'good' and 'warn'
       arms — the absence fell through to 'bad', so a channel that was NEVER MEASURED wore the red badge
       beside its own em dash. An absence earns no band. */
    html += ssKPI('Motion', cv(_motPct, '%'), 'neutral');
  } else if (n.motSleep) {
    var ms = n.motSleep;
    if (ms.sleepEff != null) html += ssKPI('Sleep Eff', cv(ms.sleepEff, '%'), '');
    if (ms.wasoPct != null) html += ssKPI('WASO %', cv(ms.wasoPct, '%'), 'neutral');
    if (ms.posShifts != null) html += ssKPI('Pos Shifts', cv(ms.posShifts, ''), ms.posShifts <= 2 ? 'good' : ms.posShifts <= 4 ? 'warn' : 'bad');
  }
  if (n.lcsp) html += ssKPI('Longest still period', cv(n.lcsp.lcspMin, 'min'), 'neutral');
  if (n.stageProxy && n.stageProxy.remProxyMin != null) {
    // DEEP-AUDIT §7: an IMPLAUSIBLE REM proxy (>30% of the recording — the estimator over-firing on quiet
    // sleep) must never render as 'good'. The more minutes it claims, the LESS trustworthy it is, so the
    // old `remProxyMin>=45 ? 'good'` rule graded the failure mode as the healthiest result.
    var _remImplausible = n.stageProxy.plausible === false;
    html += ssKPI(
      'REM ~est',
      cv(n.stageProxy.remProxyMin, 'min'),
      _remImplausible ? 'bad' : n.stageProxy.remProxyMin >= 45 ? 'good' : n.stageProxy.remProxyMin >= 20 ? 'warn' : 'bad',
      _remImplausible ? 'unreliable — see note' : null
    );
    /* No page shows an amount of deep sleep (#29889). The row stays with its reason, and the export keeps the field. */
    html += ssKPI('Deep ~est', '—', 'neutral', 'not shown: this app gives no count of deep sleep');
    if (_remImplausible && n.stageProxy.plausibilityNote) {
      html += '<div class="ss-note" style="grid-column:1/-1;opacity:.85;font-size:.82em;line-height:1.35">⚠ ' + escapeHTML(n.stageProxy.plausibilityNote) + '</div>';
    }
  }
  if (n.stageProxyReason) {
    html += ssKPI('REM ~est', cv(null, 'min'), 'neutral') + ssKPI('Deep ~est', cv(null, 'min'), 'neutral');
    html += '<div class="ss-note" style="grid-column:1/-1;opacity:.85;font-size:.82em;line-height:1.35">' + escHTML(n.shownLimits.hrv.text) + '</div>';
  }
  /* §∅ — `null < 2` is TRUE, so an unexamined channel would have taken the GOOD class. */
  if (n.osc) html += ssKPI('Osc Windows', cv(n.osc.episodeCount, ''), n.osc.episodeCount == null ? 'neutral' : n.osc.episodeCount < 2 ? 'good' : n.osc.episodeCount < 5 ? 'warn' : 'bad');
  if (n.spo2NadirT) html += ssKPI('SpO₂ Nadir', cv(n.spo2NadirT.spo2NadirValue, '%'), 'neutral');
  html += '</div>';
  html += ssIssuesBars(s.top5, 'sleep');
  html += '</div>'; // /.proj-card sleep

  // ── CARD: VO₂MAX ESTIMATE — sits beside Sleep in the same grid ──
  if (n.vo2est && n.vo2est.refusedText) html += _vo2RefusedCard(n.vo2est);
  else if (n.vo2est) {
    var _v = n.vo2est;
    // No colour: the class of a VO₂max depends on age and sex, and the class text beside it holds both.
    html += '<div class="proj-card proj-neutral">';
    html +=
      '<div class="proj-header">' +
      '<span class="cat-tag cat-vo2">VO₂</span>' +
      '<span class="proj-title">' +
      evBadge('vo2est') +
      'VO₂max Estimate</span>' +
      '<span class="proj-badge proj-neutral">' +
      escHTML(_v.vo2Category || '—') +
      '</span>' +
      '</div>';
    html += '<div class="proj-main"><div class="proj-value proj-val-neutral">' + escHTML(_v.vo2est) + '</div><div class="proj-unit">ml/kg/min</div></div>';
    html += _vo2RangeHtml(_v);
    html += '<div class="ss-kpi-grid">';
    var _hrRestSrc = _vo2RestIsEntry(UP) ? 'manual' : 'p5';
    html += ssKPI('HR Rest', '<span class="cv-neutral">' + escHTML(_v.hrRest) + ' bpm</span>', 'neutral', _hrRestSrc);
    html += ssKPI('HR Max', '<span class="cv-neutral">' + escHTML(_v.hrMax) + ' bpm</span>', 'neutral', escHTML(_v.hrMaxSource || 'Tanaka'));
    html += '</div>';
    html += '</div>'; // /.proj-card vo2max
  }

  html += '</div>'; // /.proj-grid
  html += '</div>'; // /.smart-summary
  return html;
}

/* §∅ AN UNREPORTED STANDARD ERROR IS NOT ZERO. Both VO₂max cards printed `(±' + (v.see || 0) + ' SEE)`,
   so a result carrying no `see` read "±0 SEE" — a perfect estimate — beside a range that is ±10.8 wide.
   The two lines contradicted each other in the same sentence. `oxydex-profile.js` reaches that state on
   every profile edit of a night with no earlier `vo2est`: it creates the object, writes `vo2Low` and
   `vo2High`, and never wrote `see`. The SEE clause now appears only for a finite `see`, and names the
   absence otherwise. A measured SEE of 0 still prints, because the test is finiteness, not truthiness.
   ONE body for both cards, local and pure: `tests/dex-tests.js` slices it out of this source and runs it. */
// Why the numbers that count pulse spikes are absent, where the profile refused them.
function _spikeNote(n) {
  var L = n.shownLimits;
  return L && L.hrv.action === 'refuse' ? '<p class="hrv-proxy-note">' + escHTML(L.hrv.text) + '</p>' : '';
}
function _vo2RefusedCard(v) {
  return (
    '<div class="proj-card proj-neutral"><div class="proj-header"><span class="cat-tag cat-vo2">VO₂</span><span class="proj-title">' +
    evBadge('vo2est') +
    'VO₂max Estimate</span><span class="proj-badge proj-neutral">Not shown</span></div><div class="proj-disclaimer">' +
    escHTML(v.refusedText) +
    '</div></div>'
  );
}
function _vo2RangeHtml(v) {
  if (!v || v.vo2Low == null || v.vo2High == null) return '';
  var see = typeof v.see === 'number' && isFinite(v.see) ? '(±' + escHTML(v.see) + ' SEE)' : '(SEE not reported)';
  return '<div class="proj-range">Range: ' + escHTML(v.vo2Low) + ' – ' + escHTML(v.vo2High) + ' ml/kg/min ' + see + '</div>';
}
/* The VO₂max card names the source of its resting rate. `computeVO2maxEstimate` (oxydex-dsp.js) uses
   the entry only when it is above 30 and below 100, and else the 5th percentile of the night. This is
   that same rule, so the card cannot name an entry that the estimate did not use. Before, the card
   read only "above 30", and an entry of 120 printed "manual" beside the night's rate (residue
   2026-12-23-oxydex-names-a-night-rate-as-a-manual-entry-at-100-or-more). */
function _vo2RestIsEntry(up) {
  var e = up && up.hrRestOverride;
  return !!(e && e > 30 && e < 100);
}

function ssKPI(label, valHtml, cls, sublabel, tier) {
  return (
    '<div class="ss-kpi ' +
    (_oxyAdult(cls) || 'neutral') +
    '"' +
    (tier ? ' data-tier="' + tier + '"' : '') +
    '>' +
    '<div class="ss-kpi-label">' +
    evBadge(label) +
    label +
    '</div>' +
    '<div class="ss-kpi-val">' +
    valHtml +
    '</div>' +
    (sublabel ? '<div class="ss-kpi-sub">' + sublabel + '</div>' : '') +
    '</div>'
  );
}
// ── Evidence badge hook (System-Cohesion §3) ───────────────────
// Resolves a non-hue epistemic badge from the metric label via the local
// OXY_REGISTRY (oxydex-registry.js). Zero-touch: any render helper that emits
// a known metric label gets a badge automatically. Safe no-op if unloaded.
function evBadge(label, fallback) {
  try {
    return (window.OxyRegistry && window.OxyRegistry.badgeForLabel(label, fallback !== false)) || '';
  } catch {
    return '';
  }
}

/* §🎫 — ONE DISC FOR A BLOCK OF PROSE, because the prose is one string. The clinical impression is
   built in the DSP (`buildImpression`) and prints metric NUMBERS inside a sentence, so no render site
   can put a disc before each of them (row
   `2026-12-01-oxydex-impression-prose-carries-unbadged-numbers`). The DSP now reports WHICH metrics it
   printed a number for (`summary.impressionCites`), and the block takes the WEAKEST grade among them.
   WEAKEST, never an average and never the lead's own: a disc states how far a reader may trust what it
   sits beside, and a block is only as trustworthy as its least-supported number. CLAUDE.md §🎫 reads
   "badge the series, not the caption" — here the sentence IS the series.
   AN UNRESOLVED CITE RETURNS NO DISC AT ALL. `evBadge`'s `fallback` would hand an unknown label a
   hollow `experimental` disc, which is the right default for a label that names ONE metric and the
   wrong one here: a fabricated tier for one cited metric would silently set the floor for the whole
   block. A missing disc is a visible gap; a guessed one is not (cf. BADGE-COVERAGE-AUDIT). A summary
   that carries no `impressionCites` (a stored summary written before this field) likewise draws
   nothing, because the metrics behind its sentence cannot be recovered from the string. */
function impressionBlockBadge(cites) {
  try {
    var MR = window.MetricRegistry,
      OR = window.OxyRegistry;
    if (!MR || !OR || !cites || !cites.length) return '';
    var order = MR.EVIDENCE_ORDER || [],
      worst = -1,
      named = [],
      i;
    for (i = 0; i < cites.length; i++) {
      var id = OR.idForLabel(cites[i]);
      if (!id) return '';
      var e = MR.entry(window.OXY_REGISTRY, id);
      var rank = order.indexOf(e && e.evidence);
      if (!e || e._missing || rank < 0) return '';
      named.push(cites[i] + ' (' + e.evidence + ')');
      if (rank > worst) worst = rank;
    }
    if (worst < 0) return '';
    return MR.badge(order[worst], 'Weakest grade of the ' + named.length + ' metric(s) this impression states a number for: ' + named.join(', '));
  } catch {
    return '';
  }
}
// Chart cards carry a leading evidence disc keyed to the chart's PRIMARY metric
// (not the title text) — central badge convention, mandate: chart cards are badged.
function chartTitle(title, metricLabel) {
  var b = typeof evBadge === 'function' ? evBadge(metricLabel || title) : '';
  return '<div class="chart-title">' + b + title + '</div>';
}
/* A ranked number names its metric by key. Its label can be a short form that the registry does not know ('T95%',
   'ODI-4/hr'), and that lookup gives the fallback grade. So the key goes first, then the label.
   The summary gives one key, 'waso', to two numbers: the minutes and the share. Each has its own grade. */
function rankBadge(m) {
  var key = m.key === 'waso' && m.label === 'WASO %' ? 'wasoPct' : m.key;
  var d = typeof window !== 'undefined' && window.OXY_REGISTRY ? window.OXY_REGISTRY[key] : null;
  return (d && d.evidence && _oxyBadgeById(key)) || evBadge(m.label);
}
/* The page prints a flag in words. The export, the CSV and the filters keep the code. */
function flagText(code, share) {
  var w = typeof window !== 'undefined' && window.OxyLook && window.OxyLook.flagWords ? window.OxyLook.flagWords(code, share) : null;
  return w ? w.text : String(code);
}
function ssIssuesBars(top5, cat) {
  if (!top5 || !top5.length) return '';
  var items = top5
    .filter(function (m) {
      return !cat || !m.cat || m.cat === cat;
    })
    .slice(0, 5);
  if (!items.length) return '';
  var h = '<div class="ss-rank-label">Top issues:</div><div class="ss-bars">';
  items.forEach(function (m) {
    var barW = Math.round(m.score * 10);
    h +=
      '<div class="ss-row"><div class="ss-label">' +
      rankBadge(m) +
      escHTML(m.label) +
      '</div>' +
      '<div class="ss-bar-wrap"><div class="ss-bar ' +
      escHTML(m.sev) +
      '" style="width:' +
      barW +
      '%"></div></div>' +
      '<div class="ss-val ' +
      escHTML(m.sev) +
      '">' +
      escHTML(m.displayVal) +
      '</div></div>';
  });
  return h + '</div>';
}
function setGCWindow(days, el) {
  _gcWin = days;
  document.querySelectorAll('.gc-btn').forEach(function (b) {
    b.classList.remove('active');
  });
  if (el) el.classList.add('active');
  renderAll();
}
function setGCSmooth(k) {
  _gcSmooth = k && k > 0 ? k : 0;
  renderAll();
}

/* `note` is plain text in a small span after the value. The function writes the span and escapes both,
   so a caller never hands it markup. `noWord` marks a value that no limit grades: the print adds no word to it. */
function nrKpi(label, val, cls, note, noWord) {
  var small = note ? ' <span style="opacity:.65;font-size:.7em">' + escHTML(note) + '</span>' : '';
  return (
    '<div class="nr-kpi"><div class="nr-kpi-label">' +
    evBadge(label) +
    escHTML(label) +
    '</div><div class="nr-kpi-val ' +
    stsCls(cls) +
    (noWord ? ' said' : '') +
    '">' +
    escHTML(val) +
    small +
    '</div></div>'
  );
}
/* §∅ · hunt-record R-11 — `nrKpi` and `nrChip` print the VALUE they are handed, and the CLASS
   comes from a comparison against that same value. So a field-level null inside a PRESENT
   container printed the literal text `null` and graded it: `null < 5` is TRUE, so the ODI-4 KPI
   drew the reassuring green band over an index nobody could compute, and `null >= 4` is FALSE,
   so the HR-Var chip drew the alarm band. The container guard cannot stand in for the field
   guard, because every producer here returns the container WITH null members on purpose
   (`detectODI` refuses under 60 measured samples, `computeSBII` and `computePRED3p` refuse a
   short record, and the self-ingest reload writes each `hrv` member as an explicit null).
   Both halves of the guard already shipped in this file, and the night rows were the surface
   that reached neither: `nzv(v, suffix)` answers the em-dash for the VALUE, and `sev(v, fn)`
   answers '' for the CLASS, which `stsCls` maps to the neutral band. The sites below now route
   through the same two helpers the stat cards use. They name no mechanism, because the renderer
   cannot tell a short record from an absent reload column, and a borrowed reason is its own
   defect. */
function nrChip(label, val, cls, title) {
  // metric chips carry an evidence dot BEFORE the label; flag/alert chips (empty val) stay bare
  var b = val !== '' && val != null && typeof evBadge === 'function' ? evBadge(label) : '';
  /* §∅: `title` is optional and LAST, so every existing call is unchanged. It carries the
     REASON a refused metric gives for its em-dash, which a bare — cannot say on its own. */
  var t = title ? ' title="' + escHTML(title) + '"' : '';
  return '<span class="nr-chip ' + stsCls(cls) + '"' + t + '>' + b + '<span class="chip-label">' + escHTML(label) + '</span> ' + escHTML(val) + '</span>';
}
function nightRowInner(n) {
  var s = n.stats || {};
  /* §∅ — the night-row twin of the KPI above: `|| 0` rendered an unrecorded duration as "0h00m"
     in the row header, which reads as a measured zero-length night rather than an unknown one. */
  var durH = s.durationMin != null ? Math.floor(s.durationMin / 60) : null,
    durM = s.durationMin != null ? Math.round(s.durationMin % 60) : null;
  var durFmt = durH == null ? '—' : durH + 'h' + (durM < 10 ? '0' : '') + durM + 'm';

  // ── Readiness pill ──
  var readScore = n.karv ? n.karv.readiness : n.stab ? n.stab.score : null;
  var readCls = n.karv ? n.karv.readinessColor : stabGradeClass(n.stab);
  /* The pill prints one of two scores, so its disc is the grade of the score that it prints. */
  var readBadge = typeof evBadge === 'function' ? evBadge(n.karv ? 'Recovery Readiness' : 'Sleep Stability') : '';
  var readPill = readScore != null ? '<span class="nr-readiness-pill ' + stsCls(readCls) + '" data-tier="secondary">' + readBadge + '💪 ' + escHTML(readScore) + '</span>' : '';

  /* ── LEFT: date + readiness ──
     The disc goes on the number and never on the em dash, because a badge beside `—` grades a value
     that this night does not hold. `duration` reads `measured` in the node registry: the recording
     span is a direct read of the stamps and not a derived figure. The call sits AT the element, so
     the badge-by-construction guard reads it in the same window as the class. */
  var durBadge = durH == null || typeof evBadge !== 'function' ? '' : evBadge('Duration');
  var leftHtml = '<div class="nr-left">' + '<div class="nr-date-v22">' + escHTML(n.date) + '</div>' + '<div class="nr-dur">' + durBadge + durFmt + '</div>' + readPill + '</div>';

  // ── CENTER: 5 core KPIs ──
  var centerHtml = '<div class="nr-center">';
  var _sAdj = upSpo2Adj();
  if (s.meanSpo2 != null) centerHtml += nrKpi('SpO₂', s.meanSpo2 + '%', s.meanSpo2 >= 95 - _sAdj ? 'g' : s.meanSpo2 >= 92 - _sAdj ? 'w' : 'r');
  if (s.minSpo2 != null) centerHtml += nrKpi('Min O₂', s.minSpo2 + '%', s.minSpo2 >= 90 - _sAdj ? 'g' : s.minSpo2 >= 85 - _sAdj ? 'w' : 'r');
  if (s.t90pct != null) centerHtml += nrKpi('T<90%', s.t90pct + '%', '', oxyMeasuredNote(s));
  if (n.odi4) centerHtml += nrKpi('ODI-4', nzv(n.odi4.rate, '/h'), { good: 'g', warn: 'w', bad: 'r' }[_oxyOdiShownBand(n.odi4)] || '', oxyStruckNote(n.odi4));
  if (n.karv && n.karv.zones && n.karv.zones.z2) centerHtml += nrKpi('Z2', n.karv.zones.z2.low + '–' + n.karv.zones.z2.high, 'g', '', true);
  else if (n.hrv) centerHtml += nrKpi('HR⌊', nzv(n.hrv.hrFloor, ' bpm'), '');
  centerHtml += '</div>';

  // ── RIGHT: removed v22.40 — the chevron button was decorative-only
  //   (onclick was just event.stopPropagation), gave the false impression
  //   of being clickable. The whole night-row is already clickable.
  var rightHtml = '';

  // ── ADVANCED CHIPS (hidden panel, shown in advanced/research mode AND when row expanded) ──
  var chipsArr = [];
  var h = n.hrv;
  if (h) {
    chipsArr.push(nrChip('HR-Var', nzv(h.hrSdnn), ''));
    chipsArr.push(nrChip('pNN3', nzv(h.pnn3, '%'), ''));
    chipsArr.push(nrChip('HRsl', nzv(h.hrSlope == null ? null : (h.hrSlope > 0 ? '+' : '') + h.hrSlope), ''));
  }
  if (n.odi3) chipsArr.push(nrChip('ODI-3', [nzv(n.odi3.rate, '/h')].concat(oxyFallsLeftOut(n.odi3)).join(' · '), ''));
  /* §∅ — `null < 30` is TRUE, so an NSI nobody could compute would have rendered GREEN. */
  if (n.comp && n.comp.nsi != null) chipsArr.push(nrChip('NSI', n.comp.nsi, ''));
  if (n.comp && n.comp.sfi != null) chipsArr.push(nrChip('SFI', n.comp.sfi, ''));
  if (n.motSleep) chipsArr.push(nrChip('SleepEff', n.motSleep.sleepEff + '%', ''));
  if (n.sleepArch && n.sleepArch.wasoMin != null) chipsArr.push(nrChip('WASO', n.sleepArch.wasoMin + 'm', ''));
  /* §∅ — `null >= 2` is FALSE and `null >= 1` is FALSE, so a proxy nobody could compute would have
     rendered RED, with the word "null" as its value. The chip states the refusal and its reason. */
  if (n.hrAdv && n.hrAdv.rmssd != null) chipsArr.push(nrChip('RMSSD', n.hrAdv.rmssd, ''));
  else if (n.hrAdv) chipsArr.push(nrChip('RMSSD', nzv(null), '', n.hrAdv.refusedText || 'no two still, artifact-free heart-rate samples sit one cadence apart in this night'));
  if (n.sbii)
    chipsArr.push(
      nrChip(
        'SBII',
        nzv(n.sbii.sbii),
        sev(n.sbii.sbii, function (v) {
          return v < 2.58 ? 'g' : v < 12.8 ? 'w' : 'r';
        })
      )
    );
  if (n.pred3p)
    chipsArr.push(
      nrChip(
        'pRED',
        nzv(n.pred3p.pred3p, '%'),
        sev(n.pred3p.pred3p, function (v) {
          return v < 2.78 ? 'g' : v < 10.84 ? 'w' : 'r';
        })
      )
    );
  // DEEP-AUDIT-II §2.2 — ONE band set for DesSev: <5 good · <15 warn · else bad. This chip
  // carried {10,25} while the metric card used {5,15} and the score used {5,15,30}, so the
  // same night could read green on the chip and warn on the card beside it. {5,15,30} is
  // canonical: on the corrected 37-night scale (0.24–17.6 %-min/hr) it separates 26 good /
  // 10 warn / 1 high, whereas {10,25} collapses the entire corpus into green-or-warn.
  /* §∅: `null < 5` is TRUE, so a REFUSED desaturation severity painted the reassuring GREEN
     band — the one answer the night had not earned. `computeDesSev` names its refusal
     (`record-too-short`, `no-duration`, `event-seconds-absent`), so the chip shows the em-dash
     under a neutral class and carries that name. A MEASURED 0 keeps its number and its green. */
  if (n.desSev)
    chipsArr.push(
      nrChip(
        'DesSev',
        n.desSev.desSev != null ? n.desSev.desSev : '—',
        n.desSev.desSev == null ? '' : n.desSev.desSev < 5 ? 'g' : n.desSev.desSev < 15 ? 'w' : 'r',
        n.desSev.desSev == null ? 'refused · ' + (n.desSev.desSevReason || 'reason-absent') : ''
      )
    );
  // Research-tier chips
  /* §∅: `null > 0.85` and `null > 0.6` are both FALSE, so a REFUSED DFA fit painted the ALARM
     band — a graded verdict over an absence, and in the alarm direction. `computeDFA` returns
     `alpha1: null` on a degenerate fit (fewer than two scales, or a non-finite log term), which
     is its one null path, so the chip shows the em-dash under a neutral class and names it.
     The producer already ships `dfaLabel: '—'` for the same absence. */
  if (n.dfa)
    chipsArr.push(
      nrChip(
        'DFA',
        n.dfa.alpha1 != null ? n.dfa.alpha1 : '—',
        n.dfa.alpha1 == null ? '' : n.dfa.alpha1 > 0.85 ? 'g' : n.dfa.alpha1 > 0.6 ? 'w' : 'r',
        n.dfa.alpha1 == null ? 'refused · degenerate-fit' : ''
      )
    );
  if (n.ssi) chipsArr.push(nrChip('SSI', n.ssi.ssi, n.ssi.ssi < 0.5 ? 'g' : 'w'));
  if (n.rolling && n.rolling.cdi != null) chipsArr.push(nrChip('CDI', n.rolling.cdi + '/h', n.rolling.cdi < 5 ? 'g' : n.rolling.cdi < 15 ? 'w' : 'r'));
  /* §∅ — `null < 1` is TRUE, so a REFUSED hypoxic load painted the reassuring GREEN band and
     printed the literal text `null`: the same chip a MEASURED 0 renders. `computeHypoxicLoad` nulls
     the member and keeps the object, so `if (n.hypLoad)` cannot stand in for the guard. The em-dash
     carries the reason, in the DFA chip's shape above. */
  if (n.hypLoad)
    chipsArr.push(
      nrChip(
        'HypLoad',
        n.hypLoad.hypoxicLoad != null ? n.hypLoad.hypoxicLoad : '—',
        '', // no cited band exists, so the value carries no colour
        n.hypLoad.hypoxicLoad == null ? 'refused · ' + (n.hypLoad.hlReason || 'no reason given') : ''
      )
    );
  if (n.recIdx) chipsArr.push(nrChip('RecIdx', n.recIdx.recoveryIndex, n.recIdx.recoveryIndex > 1.5 ? 'g' : n.recIdx.recoveryIndex > 0.8 ? 'w' : 'r'));
  if (n.oxyCrash) chipsArr.push(nrChip('OxyCrash', n.oxyCrash.oxyCrashRate + '/h', n.oxyCrash.oxyCrashRate < 2 ? 'g' : n.oxyCrash.oxyCrashRate < 5 ? 'w' : 'r'));
  /* The chip prints the Lapat estimate (oxydex-dsp.js, `computeLapatA2a`), and never `ahiODI4`.
     §∅: `null < 5` is TRUE, so a REFUSED estimate would paint the reassuring GREEN band and print the
     literal text `null`. The container exists on every night, so `if (n.ahiEst)` cannot stand in for the
     guard. The em-dash carries the reason that the estimator gives. The title names the two limits of
     the formula, and it names the span of a night that has less measured signal than the formula assumes. */
  if (n.ahiEst) {
    var lapatAhi = n.ahiEst.ahiLapatA2a != null ? +n.ahiEst.ahiLapatA2a.toFixed(1) : null;
    var lapatHr = n.ahiEst.ahiLapatMeasuredHr;
    chipsArr.push(
      nrChip(
        'AHI',
        lapatAhi != null ? lapatAhi : '—',
        lapatAhi == null ? '' : lapatAhi < 5 ? 'g' : lapatAhi < 15 ? 'w' : 'r',
        lapatAhi == null
          ? 'refused · ' + (n.ahiEst.ahiLapatA2aText || n.ahiEst.ahiLapatA2aReason || 'no reason given')
          : 'Estimate from the 3 % dip rate (Lapat). It estimates the 3 %-or-arousal index, so it reads high against a 4 % index. It also reads high in the mild bands, and low at 30 per hour or more. This estimate uses the count of its own release. That count also has level changes, so it can differ from ODI-3 here.' +
              (lapatHr != null && lapatHr < 2 ? ' The rate of this night uses ' + lapatHr + ' h. The formula assumes at least 2 h.' : '')
      )
    );
  }
  // flags (always show — status-coded, short)
  var flagChips = (n.flags || [])
    .map(function (f) {
      return nrChip(flagText(f.code, f.measuredShare), '', f.sev);
    })
    .join('');

  // Split: show top 8 clinically relevant chips; collapse the rest
  var CHIP_LIMIT = 8;
  var primaryChips = chipsArr.slice(0, CHIP_LIMIT).join('');
  var extraChipsArr = chipsArr.slice(CHIP_LIMIT);
  var extraHtml = '';
  if (extraChipsArr.length > 0) {
    extraHtml =
      '<button class="chip-more-btn" aria-expanded="false"' +
      ' data-act="oxyChipMore" data-count="' +
      extraChipsArr.length +
      '">+' +
      extraChipsArr.length +
      ' more</button>' +
      '<span class="chip-overflow">' +
      extraChipsArr.join('') +
      '</span>';
  }

  var advPanel = chipsArr.length || flagChips ? '<div class="nr-advanced" data-tier="secondary">' + primaryChips + extraHtml + flagChips + '</div>' : '';

  return '<div class="night-row-v22">' + leftHtml + centerHtml + rightHtml + '</div>' + advPanel;
}

function toggleDetail(id) {
  var el = document.getElementById(id);
  if (!el) return;
  // The pages show one night. A click on a row selects that night.
  if (window.OxyLook) return window.OxyLook.open(+id.slice(3));
  el.classList.toggle('open');
  var row = el.previousElementSibling;
  if (row) row.setAttribute('aria-expanded', el.classList.contains('open') ? 'true' : 'false');
  if (window.syncNightRail) window.syncNightRail();
}

// Jump to a night from the research rail: ensure it's expanded, scroll its row
// to the top, and mark the rail item active.
function jumpToNight(idx) {
  var det = document.getElementById('det' + idx);
  if (!det) return;
  if (window.OxyLook) return window.OxyLook.open(idx);
  if (!det.classList.contains('open')) {
    det.classList.add('open');
    var row = det.previousElementSibling;
    if (row) row.setAttribute('aria-expanded', 'true');
  }
  var rowEl = det.previousElementSibling;
  var target = rowEl || det;
  var y = target.getBoundingClientRect().top + window.pageYOffset - 70;
  window.scrollTo({ top: y, behavior: 'smooth' });
  if (window.syncNightRail) window.syncNightRail(idx);
}
// Reflect which nights are open / which is in view on the rail
window.syncNightRail = function (activeIdx) {
  var rail = document.getElementById('nightJumpRail');
  if (!rail) return;
  rail.querySelectorAll('.njr-item').forEach(function (btn, i) {
    var det = document.getElementById('det' + i);
    var open = det && det.classList.contains('open');
    btn.classList.toggle('njr-open', !!open);
    if (activeIdx != null) btn.classList.toggle('njr-active', i === activeIdx);
  });
};

// ── renderProjectionCards: VO₂max projection card (research tier). v22.16
//    Shared by the main dashboard and each night's detail panel so the
//    card is always visible, not buried inside the collapsed night row.
//    BP Projection REMOVED 2026-06-21 (external-review WP-A).
function _oxyNoPulse(n) {
  var s = n && n.hrSeries;
  return !!(
    n &&
    ((n.stats && n.stats.hrColumnAbsent === true) ||
      (Array.isArray(s) &&
        s.length > 0 &&
        s.every(function (v) {
          return v == null;
        })))
  );
}
function renderProjectionCards(n) {
  var html = '<div class="sec-label">Performance Projection</div>';
  if (!n || !n.vo2est) {
    return (
      html +
      '<div class="proj-grid"><div class="proj-card proj-warn">' +
      '<div class="proj-header"><span class="cat-tag cat-vo2">VO₂</span>' +
      '<span class="proj-title">' +
      evBadge('vo2est') +
      'VO₂max Estimate</span>' +
      '<span class="proj-badge proj-warn">No estimate</span></div>' +
      '<div class="proj-disclaimer">⚠️ ' +
      (_oxyNoPulse(n)
        ? 'The file has no pulse value, and this estimate needs the pulse. A longer recording does not change that.'
        : 'Not enough signal to estimate. ' +
          'These need a continuous recording of roughly an hour or more with enough ' +
          'motion-free heart-rate samples. Re-import a full overnight raw O2Ring CSV ' +
          '(JSONL summary imports do not carry these fields).') +
      '</div></div></div>'
    );
  }
  html += '<div class="proj-grid">';
  if (n.vo2est.refusedText) html += _vo2RefusedCard(n.vo2est);
  else {
    var v = n.vo2est;
    html += '<div class="proj-card proj-neutral">';
    html +=
      '<div class="proj-header"><span class="cat-tag cat-vo2">VO₂</span><span class="proj-title">' +
      evBadge('vo2est') +
      'VO₂max Estimate</span><span class="proj-badge proj-neutral">' +
      escHTML(v.vo2Category || '—') +
      '</span></div>';
    html += '<div class="proj-main"><div class="proj-value proj-val-neutral">' + escHTML(v.vo2est) + '</div><div class="proj-unit">ml/kg/min</div></div>';
    html += _vo2RangeHtml(v);
    html += '<div class="proj-waterfall">';
    /* MSX-29 (Tern #17050) — the base and the two adjustments are terms of the vo2est formula, so
       each row carries the vo2est grade. That grade is heuristic, the lowest rung, so no input of a
       term (rmssd experimental, dfaAlpha1 emerging) can grade the term lower. */
    var hrRestSrc = _vo2RestIsEntry(UP) ? 'manual entry' : 'nocturnal p5';
    html += '<div class="proj-factor"><span>' + _oxyBadgeById('hrRest') + 'HR Rest (' + hrRestSrc + ')</span><span class="pf-val">' + escHTML(v.hrRest) + ' bpm</span></div>';
    html += '<div class="proj-factor"><span>' + _oxyBadgeById('hrMaxKpi') + 'HR Max (' + escHTML(v.hrMaxSource || 'Tanaka') + ')</span><span class="pf-val">' + escHTML(v.hrMax) + ' bpm</span></div>';
    if (v.hrMax && v.hrRest)
      html +=
        '<div class="proj-factor"><span>' + _oxyBadgeById('vo2est') + 'Base (15.3 × HRmax/HRrest)</span><span class="pf-val pf-neutral">' + +(15.3 * (v.hrMax / v.hrRest)).toFixed(1) + '</span></div>';
    if (v.dfaAdj)
      html +=
        '<div class="proj-factor"><span>' +
        _oxyBadgeById('vo2est') +
        (v.dfaNote || 'DFA adj') +
        '</span><span class="pf-val ' +
        (v.dfaAdj > 0 ? 'pf-pos' : 'pf-neg') +
        '">' +
        (v.dfaAdj > 0 ? '+' : '') +
        escHTML(v.dfaAdj) +
        '</span></div>';
    if (v.rmssdAdj)
      html +=
        '<div class="proj-factor"><span>' +
        _oxyBadgeById('vo2est') +
        escHTML(v.rmssdNote || 'RMSSD adj') +
        '</span><span class="pf-val ' +
        (v.rmssdAdj > 0 ? 'pf-pos' : 'pf-neg') +
        '">' +
        (v.rmssdAdj > 0 ? '+' : '') +
        escHTML(v.rmssdAdj) +
        '</span></div>';
    html += '<div class="proj-factor proj-total"><span>' + _oxyBadgeById('vo2est') + 'Estimated VO₂max</span><span class="pf-val proj-val-neutral">' + escHTML(v.vo2est) + ' ml/kg/min</span></div>';
    html += '</div>';
    if (v.disclaimer) html += '<div class="proj-disclaimer">⚠️ ' + escHTML(v.disclaimer) + '</div>';
    if (v.formula) html += '<div class="proj-cite">Formula: ' + escHTML(v.formula) + '</div>';
    html += '</div>';
  }
  /* BP Projection card REMOVED 2026-06-21 (external-review WP-A) — cuffless BP
     from oximetry is indefensible as a surfaced metric; deleted, not demoted. */
  html += '</div>';
  return html;
}

/* ACQ-EVIDENCE-CONTRACT Phase C — a compact, READ-ONLY acquisition panel. It surfaces what CAPTURE
   knows about the recording's integrity/completeness/timing (validation, completeness, the duration
   cross-check, clock status) when a `*.meta.json` envelope was dropped alongside the .dat. It is
   DELIBERATELY not an evidence badge: acquisition integrity is a separate dimension from physiological
   evidence (contract §4), so it never touches the science grades and never gates a metric. Absent
   envelope → this renders nothing (§19 back-compat). */
function _o2AcqPanel(ev) {
  if (!ev || typeof ev !== 'object') return '';
  var UNK = 'UNKNOWN';
  var _v = ev.validation || UNK;
  var _c = ev.completeness || UNK;
  var _cls = function (x, ok, bad) {
    return x === ok ? 'good' : x === bad ? 'bad' : 'neutral';
  };
  var _chip = function (label, val, cls) {
    return '<span class="acq-chip acq-' + cls + '"><b>' + label + '</b> ' + escHTML(String(val)) + '</span>';
  };
  var h = '<div class="sec-label">Acquisition <span class="cite-note">· what capture knows about this recording, not a physiological judgement</span></div>';
  h += '<div class="acq-panel">';
  h += _chip('Validation', _v, _cls(_v, 'VALID', 'INVALID'));
  h += _chip('Completeness', _c, _cls(_c, 'COMPLETE', 'PARTIAL'));
  // CRR-5 — only a clock that the device AND the host confirm earns the green chip.
  h += _chip('Clock', ev.clock_status || UNK, ev.clock_status === 'device+host' ? 'good' : 'neutral');
  if (ev.sample_count != null) {
    var _exp = ev.expected_sample_count;
    h += _chip('Samples', ev.sample_count + (_exp != null && _exp !== UNK ? ' / ' + _exp + ' expected' : ' (expected ' + UNK + ')'), 'neutral');
  }
  var dc = ev.duration_check;
  if (dc && (dc.stored_s != null || dc.observed_s != null)) {
    // direction-explicit, never a bare number: delta_s = stored − observed, agrees within ±1 s (ring quantization)
    var _dtxt = dc.stored_s != null ? 'stored ' + escHTML(dc.stored_s) + ' s' : 'stored ' + UNK;
    if (dc.observed_s != null) _dtxt += ' vs observed ' + escHTML(dc.observed_s) + ' s';
    if (dc.agrees === true) _dtxt += ' — agree';
    else if (dc.agrees === false) _dtxt += ' — DIFFER by ' + escHTML(dc.delta_s) + ' s';
    h += _chip('Duration', _dtxt, dc.agrees === false ? 'bad' : 'neutral');
  }
  if (ev.source) h += '<span class="acq-src">source: ' + escHTML(String(ev.source)) + '</span>';
  h += '</div>';
  return h;
}

// ═══════════════════════════════════════════════════════════════════════════
//  NIGHT TRACES — the night's own signals across the recording (render-only).
//  Reads n.spo2Series / n.hrSeries (1 Hz grid, null = no sample), n.tchEpochs (5-min motion) and
//  n.desat.events. One plot column holds the min–max of its seconds, so a nadir stays visible at
//  any zoom. A column with no sample is a GAP in the trace, never a zero (CLAUDE.md §∅).
// ═══════════════════════════════════════════════════════════════════════════
function _ntBuckets(arr, W) {
  var n = arr.length,
    out = [];
  for (var px = 0; px < W; px++) {
    var a = Math.floor((px * n) / W),
      b = Math.max(a + 1, Math.floor(((px + 1) * n) / W)),
      lo = null,
      hi = null;
    for (var i = a; i < b && i < n; i++) {
      var v = arr[i];
      if (v == null) continue;
      if (lo == null || v < lo) lo = v;
      if (hi == null || v > hi) hi = v;
    }
    out.push(lo == null ? null : [lo, hi]);
  }
  return out;
}
function _ntPct(arr, p) {
  var v = [];
  for (var i = 0; i < arr.length; i++) if (arr[i] != null) v.push(arr[i]);
  if (!v.length) return null;
  v.sort(function (x, y) {
    return x - y;
  });
  return v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))];
}
function _ntClock(t0Ms, sec) {
  var d = new Date(t0Ms + sec * 1000),
    h = d.getUTCHours(),
    m = d.getUTCMinutes();
  return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
}
/** opts: { nSec, yMin, yMax, color, refs:[{y,label,color}], spans:[{a,b}], spanColor, bars:[{a,b,v}], intY, unit, H } */
/* On a phone the drawing is narrow and higher, so its letters keep their size and do not collide. */
function _ntPhone() {
  return typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches;
}
function nightTraceSvg(arr, t0Ms, opts) {
  var small = _ntPhone() || opts.small,
    W = small ? 360 : 680,
    H = (opts.H || 130) + (small ? 30 : 0),
    P = { l: 62, r: 10, t: 8, b: 20 },
    pw = W - P.l - P.r,
    ph = H - P.t - P.b,
    nSec = opts.nSec,
    lo = opts.yMin,
    hi = opts.yMax;
  var sx = function (sec) {
    return P.l + (sec / nSec) * pw;
  };
  var sy = function (v) {
    var c = Math.max(lo, Math.min(hi, v));
    return P.t + ph - ((c - lo) / (hi - lo)) * ph;
  };
  var g = '';
  for (var t = 0; t <= 2; t++) {
    var yv = lo + ((hi - lo) * t) / 2;
    g += '<line x1="' + P.l + '" y1="' + sy(yv).toFixed(1) + '" x2="' + (W - P.r) + '" y2="' + sy(yv).toFixed(1) + '" stroke="' + C.grid + '"/>';
    g +=
      '<text x="' +
      (P.l - 5) +
      '" y="' +
      (sy(yv) + 3).toFixed(1) +
      '" fill="' +
      C.text +
      '" font-size="9" text-anchor="end">' +
      (opts.intY || hi - lo >= 4 ? Math.round(yv) : yv === 0 ? 0 : yv.toFixed(hi - lo < 0.1 ? 3 : 2)) +
      '</text>';
  }
  for (var k = 0; k <= 4; k++) {
    var xs = (nSec * k) / 4;
    g +=
      '<text x="' +
      sx(xs).toFixed(1) +
      '" y="' +
      (H - 6) +
      '" fill="' +
      C.text +
      '" font-size="9" text-anchor="' +
      (k === 0 ? 'start' : k === 4 ? 'end' : 'middle') +
      '">' +
      _ntClock(t0Ms, xs) +
      '</text>';
  }
  (opts.spans || []).forEach(function (s) {
    g += '<rect x="' + sx(s.a).toFixed(1) + '" y="' + P.t + '" width="' + Math.max(1, sx(s.b) - sx(s.a)).toFixed(1) + '" height="' + ph + '" fill="' + (opts.spanColor || C.red) + '" opacity=".22"/>';
  });
  (opts.refs || []).forEach(function (r) {
    g += '<line x1="' + P.l + '" y1="' + sy(r.y).toFixed(1) + '" x2="' + (W - P.r) + '" y2="' + sy(r.y).toFixed(1) + '" stroke="' + r.color + '" stroke-dasharray="4 3" opacity=".8"/>';
    g += '<text x="' + (W - P.r - 2) + '" y="' + (sy(r.y) + (r.below ? 10 : -3)).toFixed(1) + '" fill="' + r.color + '" font-size="9" text-anchor="end">' + r.label + '</text>';
  });
  if (opts.bars) {
    opts.bars.forEach(function (b) {
      if (b.v == null) return;
      g +=
        '<rect x="' +
        sx(b.a).toFixed(1) +
        '" y="' +
        sy(b.v).toFixed(1) +
        '" width="' +
        Math.max(1, sx(b.b) - sx(b.a) - 1).toFixed(1) +
        '" height="' +
        (P.t + ph - sy(b.v)).toFixed(1) +
        '" fill="' +
        opts.color +
        '" opacity=".75"/>';
    });
  } else {
    // One closed band per run of columns that hold a sample: the top edge left→right, the bottom right→left.
    var bk = _ntBuckets(arr, pw),
      run = [];
    var flush = function () {
      if (!run.length) return;
      var d = '';
      for (var i = 0; i < run.length; i++) d += (i ? 'L' : 'M') + run[i].x.toFixed(1) + ' ' + sy(run[i].hi).toFixed(1);
      for (var j = run.length - 1; j >= 0; j--) d += 'L' + (run[j].x + 1).toFixed(1) + ' ' + sy(run[j].lo).toFixed(1);
      g += '<path d="' + d + 'Z" fill="' + opts.color + '" stroke="' + opts.color + '" stroke-width="0.8" stroke-linejoin="round"/>';
      run = [];
    };
    for (var px = 0; px < bk.length; px++) {
      if (bk[px] == null) flush();
      else run.push({ x: P.l + px, lo: bk[px][0], hi: bk[px][1] });
    }
    flush();
  }
  return makeSVG(W, H, g);
}
/** The time axis that Asleep / Awake and Sleep Stages share: one left edge, one right edge and one row of labels, so a
    reader can compare the two charts. A night with no start time shows the hours from the start of the file. */
function _ntAxis(t0Ms, nSec, H) {
  var W = _ntPhone() ? 360 : 680,
    l = 62,
    r = 10;
  var sx = function (sec) {
    return l + (Math.min(sec, nSec) / nSec) * (W - l - r);
  };
  var ticks = '';
  for (var k = 0; k <= 4; k++) {
    var xs = (nSec * k) / 4;
    ticks +=
      '<text x="' +
      sx(xs).toFixed(1) +
      '" y="' +
      (H - 6) +
      '" fill="' +
      C.text +
      '" font-size="9" text-anchor="' +
      (k === 0 ? 'start' : k === 4 ? 'end' : 'middle') +
      '">' +
      (t0Ms == null ? (xs / 3600).toFixed(1) + ' h' : _ntClock(t0Ms, xs)) +
      '</text>';
  }
  return { W: W, l: l, r: r, sx: sx, ticks: ticks };
}
/** Asleep/Awake strip on the traces' time axis: two lanes, one bar per run, a null run left blank. */
function sleepWakeSvg(sw, t0Ms, nSec) {
  var H = _ntPhone() ? 90 : 70,
    ax = _ntAxis(t0Ms, nSec, H),
    W = ax.W,
    sx = ax.sx,
    P = { l: ax.l, r: ax.r, t: 6, b: 20 },
    lane = (H - P.t - P.b) / 2,
    g = '';
  var endSec = sw.nEpochs * sw.epochSec;
  [
    ['Awake', 0],
    ['Asleep', 1]
  ].forEach(function (L) {
    var y = P.t + L[1] * lane;
    g += '<line x1="' + P.l + '" y1="' + (y + lane / 2).toFixed(1) + '" x2="' + (W - P.r) + '" y2="' + (y + lane / 2).toFixed(1) + '" stroke="' + C.grid + '"/>';
    g += '<text x="' + (P.l - 5) + '" y="' + (y + lane / 2 + 3).toFixed(1) + '" fill="' + C.text + '" font-size="9" text-anchor="end">' + L[0] + '</text>';
  });
  sw.segments.forEach(function (s, i) {
    if (s.stage == null) return;
    var a = s.tMin * 60,
      b = i + 1 < sw.segments.length ? sw.segments[i + 1].tMin * 60 : endSec,
      wake = s.stage === 'Wake';
    g +=
      '<rect x="' +
      sx(a).toFixed(1) +
      '" y="' +
      (P.t + (wake ? 0 : lane) + 2).toFixed(1) +
      '" width="' +
      Math.max(0.6, sx(b) - sx(a)).toFixed(1) +
      '" height="' +
      (lane - 4).toFixed(1) +
      '" fill="' +
      (wake ? C.amber : C.purple) +
      '" opacity=".85"/>';
  });
  return makeSVG(W, H, g + ax.ticks);
}
/** Minutes at each whole SpO₂ percent, lo..100. An absent second counts in no bin. */
function spo2HistSvg(sp, lo) {
  var W = 360,
    H = 150,
    P = { l: 62, r: 10, t: 8, b: 20 },
    pw = W - P.l - P.r,
    ph = H - P.t - P.b,
    nb = 101 - lo,
    cnt = [],
    i,
    mx = 0,
    g = '';
  for (i = 0; i < nb; i++) cnt.push(0);
  for (i = 0; i < sp.length; i++) {
    var v = sp[i];
    if (v == null) continue;
    var b = Math.round(v) - lo;
    if (b < 0) b = 0;
    if (b >= nb) b = nb - 1;
    cnt[b]++;
  }
  for (i = 0; i < nb; i++) if (cnt[i] > mx) mx = cnt[i];
  if (!mx) return '';
  var bw = pw / nb,
    yTop = mx / 60;
  for (var t = 0; t <= 2; t++) {
    var yv = (yTop * t) / 2,
      y = P.t + ph - (ph * t) / 2;
    g += '<line x1="' + P.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - P.r) + '" y2="' + y.toFixed(1) + '" stroke="' + C.grid + '"/>';
    g += '<text x="' + (P.l - 5) + '" y="' + (y + 3).toFixed(1) + '" fill="' + C.text + '" font-size="9" text-anchor="end">' + (yTop < 4 ? yv.toFixed(1) : Math.round(yv)) + '</text>';
  }
  for (i = 0; i < nb; i++) {
    var pct = lo + i,
      h = (cnt[i] / mx) * ph,
      x = P.l + i * bw,
      col = pct < 88 ? C.red : pct < 90 ? C.amber : C.teal;
    if (cnt[i]) {
      g +=
        '<rect x="' +
        (x + 0.5).toFixed(1) +
        '" y="' +
        (P.t + ph - h).toFixed(1) +
        '" width="' +
        Math.max(1, bw - 1).toFixed(1) +
        '" height="' +
        h.toFixed(1) +
        '" fill="' +
        col +
        '" opacity=".8"><title>' +
        (i === 0 && lo > 0 ? '≤' : '') +
        pct +
        ' % · ' +
        (cnt[i] / 60).toFixed(1) +
        ' min</title></rect>';
    }
    if (pct % 5 === 0 || i === nb - 1) g += '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 6) + '" fill="' + C.text + '" font-size="9" text-anchor="middle">' + pct + '</text>';
  }
  return makeSVG(W, H, g);
}
function _ntBadge(ev, cite) {
  return typeof window !== 'undefined' && window.MetricRegistry ? window.MetricRegistry.badge(ev, cite) : '';
}
/* §🎫 — A BADGE BY REGISTRY ID, so the grade and the cite have ONE home. `_ntBadge` above takes a
   tier the CALLER names, which is a second copy of a node fact that `oxydex-registry.js` already
   states; a renderer that types its own tier drifts from the registry without anything reading the
   difference. This reads the entry and badges what it says. */
function _oxyBadgeById(id) {
  if (typeof window === 'undefined' || !window.MetricRegistry || !window.OXY_REGISTRY) return '';
  var d = window.MetricRegistry.entry(window.OXY_REGISTRY, id);
  return window.MetricRegistry.badge(d.evidence, d.cite);
}
/** The words for the reasons that the stager gives with an epoch of no stage. */
var OXY_NO_STAGE = { 'spo2-unmeasured': 'too few oxygen values', 'no-spo2-block': 'no oxygen signal', 'no-pulse-block': 'no pulse signal' };
function oxyNoStage(reason) {
  return OXY_NO_STAGE[reason] || (reason ? String(reason) : 'no reason given');
}
/** The stages of the night as a step chart: the rows, the colors, the height and the line of the chart in ECGDex. Epochs
    of one stage that follow each other are one bar, so no thin line stands between them.
    §∅ — an epoch with no stage draws no bar. Its time is hatched with its reason, and the line stops there. */
function oxyStageSvg(out, t0Ms) {
  var H = _ntPhone() ? 200 : 230,
    nSec = out.nEpochs * out.epochSec + out.droppedSec,
    ax = _ntAxis(t0Ms, nSec, H),
    top = 24, // the room for the line about the hatching
    foot = H - 32,
    rows = { wake: ['Wake', C.amber], rem: ['REM', C.purple], light: ['Light', C.teal], deep: ['Deep', C.blue] },
    names = Object.keys(rows),
    parts = window.DexParts,
    gid = 'ox' + Math.random().toString(36).slice(2, 7),
    runs = [],
    why = [],
    g = '',
    bars = '',
    line = '',
    hatch = '',
    down = false;
  var yOf = function (name) {
    return top + (names.indexOf(name) / 3) * (foot - top);
  };
  names.forEach(function (name) {
    var y = yOf(name);
    g += '<text x="' + (ax.l - 5) + '" y="' + (y + 3).toFixed(1) + '" fill="' + C.text + '" font-size="9" text-anchor="end">' + rows[name][0] + '</text>';
    g += '<line x1="' + ax.l + '" y1="' + y.toFixed(1) + '" x2="' + (ax.W - ax.r) + '" y2="' + y.toFixed(1) + '" stroke="' + C.grid + '"/>';
  });
  out.epochs.forEach(function (e, i) {
    var name = e.stage == null ? null : String(e.stage).toLowerCase(),
      ok = name != null && !!rows[name],
      reason = ok ? null : oxyNoStage(name == null ? e.reason : 'unknown stage name'),
      last = runs[runs.length - 1];
    if (last && last.name === (ok ? name : null) && last.reason === reason) last.b = i + 1;
    else runs.push({ name: ok ? name : null, reason: reason, a: i, b: i + 1 });
    if (reason && why.indexOf(reason) < 0) why.push(reason);
  });
  runs.forEach(function (r) {
    var x0 = ax.sx(r.a * out.epochSec),
      x1 = ax.sx(r.b * out.epochSec);
    if (r.name == null) {
      hatch += parts.hatchRect(gid, x0, x1, top, foot, 'no stage: ' + escHTML(r.reason));
      down = false;
      return;
    }
    var y = yOf(r.name);
    bars += '<rect x="' + x0.toFixed(1) + '" y="' + (y - 3).toFixed(1) + '" width="' + Math.max(0.6, x1 - x0).toFixed(1) + '" height="6" fill="' + rows[r.name][1] + '" opacity=".85"/>';
    line += (down ? 'L' : 'M') + x0.toFixed(1) + ' ' + y.toFixed(1) + ' L' + x1.toFixed(1) + ' ' + y.toFixed(1) + ' ';
    down = true;
  });
  if (hatch) hatch = '<defs>' + parts.hatchDef(gid) + '</defs>' + hatch + parts.hatchNote(ax.W - ax.r, 'no stage' + (why.length === 1 ? ', ' + escHTML(why[0]) : ''));
  g += hatch + '<path d="' + line + '" fill="none" stroke="' + C.text + '" stroke-opacity=".45" stroke-width="1"/>' + bars + ax.ticks;
  return makeSVG(ax.W, H, g).replace('<svg ', '<svg role="img" aria-label="Sleep stages of the night, ' + out.nEpochs + ' epochs" ');
}
/* THE BUILT-IN NETWORK'S SECTION — the node's one stage source
   (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, units KL-1 and KL-4a). The stager scores a night in
   the background, one member a tick, so this function never runs the network: it draws what the
   night already holds, or a line that says the night is being scored, and the stager calls back to
   redraw this one slot. Every refusal names itself, so a reader who sees no strip reads why.
   NO STAGE MINUTES and no stage share (@kestrel, board #10184 item 3): the deep amount is not
   validated on this device, so the strip shows WHERE the network places each class and the tally
   counts EPOCHS. */
function oxyStageNetInner(n) {
  var out = window.OxyDexStager.netPeek(n);
  /* §🎫 — THE BADGE SITS ON THE SERIES, through the registry id `stageNet`. */
  var h =
    '<div class="chart-wrap"><div class="chart-title">Sleep Stages · 30-s epochs ' + _oxyBadgeById('stageNet') + '<span class="cite-note">scored after the night by a built-in network</span></div>';
  if (!out) return h + '<div class="cite-note">scoring this night…</div></div>';
  if (out.err) return h + '<div class="cite-note">not scored — ' + escHTML(out.err) + '</div></div>';
  h += oxyStageSvg(out, n.t0Ms) + '</div>';
  /* The model line, the counts and the longer limits stand in a fold-out, which the shell opens on paper. */
  var more =
    '<div class="cite-note">' +
    _oxyBadgeById('stageNet') +
    'model <code>' +
    escHTML(String(out.id || 'unnamed')) +
    '</code>' +
    (out.release ? ' · ' + escHTML(String(out.release)) : '') +
    (out.licence ? ' · weights ' + escHTML(String(out.licence)) : '') +
    '</div>';
  var firstReason = null;
  for (var i = 0; i < out.epochs.length && firstReason == null; i++) if (out.epochs[i].reason) firstReason = out.epochs[i].reason;
  /* §🎫 — the tally counts epochs of the same series, so it carries the series badge (Shrike 927). */
  more +=
    '<div class="cite-note">' +
    _oxyBadgeById('stageNet') +
    escHTML(out.scored) +
    ' of ' +
    escHTML(out.nEpochs) +
    ' epochs scored · ' +
    escHTML(out.refused) +
    ' refused' +
    (firstReason ? ' (' + escHTML(oxyNoStage(firstReason)) + ')' : '') +
    '</div>';
  /* ∅ — a feature window is longer than an epoch, so an epoch inside a dropout can keep a stage. The
     owner's rule keeps the value and asks for the covered span beside it (Tern #26883). */
  var bare = out.scoredWithoutSeconds;
  if (out.scored > 0 && bare)
    more +=
      '<div class="cite-note">' +
      _oxyBadgeById('stageNet') +
      'scored epochs with no measured second of their own: SpO₂ ' +
      bare.spo2 +
      ' · pulse ' +
      bare.pulse +
      ' (of ' +
      out.scored +
      '; the network reads the signal around them)</div>';
  if (out.droppedSec > 0) more += '<div class="cite-note">' + _oxyBadgeById('stageNet') + 'the last ' + out.droppedSec + ' s are shorter than one epoch and have no stage</div>';
  /* What the reader must know beside the chart stays in view: the agreement, the deep amount and the use. */
  var lim = (out.limits || []).map(escHTML);
  var keep = function (t) {
    return /kappa|^Deep amount|not a diagnosis/.test(t);
  };
  var rest = lim.filter(function (t) {
    return !keep(t);
  });
  h += '<div class="cite-note">' + lim.filter(keep).join(' ') + '</div>';
  if (rest.length) more += '<div class="cite-note">' + rest.join(' ') + '</div>';
  return h + '<details class="acc-details"><summary class="cite-note">Model, scored epochs and more limits</summary>' + more + '</details>';
}
function oxyStageNetSection(n, idx) {
  if (typeof window === 'undefined' || !window.OxyDexStager || !window.OxyDexStager.netPeek) return '';
  var slot = 'oxStageNet' + idx;
  var key = String(n.key || '');
  if (!window.OxyDexStager.netPeek(n)) {
    window.OxyDexStager.netQueue(n, function () {
      var el = typeof document !== 'undefined' ? document.getElementById(slot) : null;
      if (!el || el.getAttribute('data-night') !== key) return;
      el.removeAttribute('data-late');
      el.innerHTML = oxyStageNetInner(n);
    });
  }
  /* `data-late`: the ring of dex-load.css turns here while the stages of the shown night are awaited. */
  var late = window.OxyDexStager.netPeek(n) ? '' : ' data-late=""';
  return '<div class="sec-section" data-tier="secondary" id="' + slot + '" data-night="' + escHTML(key) + '"' + late + '>' + oxyStageNetInner(n) + '</div>';
}
function nightTraces(n) {
  var sp = n.spo2Series,
    hr = n.hrSeries,
    t0 = n.t0Ms;
  if (t0 == null || !Array.isArray(sp) || sp.length < 60) return '';
  var nSec = sp.length,
    html = '<div class="sec-section" data-tier="primary"><div class="sec-label">Night traces</div>';
  var sw = n.sleepWake;
  if (sw && Array.isArray(sw.segments) && sw.segments.length) {
    var swCite = 'Motion and pulse rate by rule of thumb, 2 states. Like any motion-led detector it reads still, quiet wake as asleep, so it over-counts sleep. Not sleep staging.';
    html += '<div class="chart-wrap"><div class="chart-title">' + _ntBadge('heuristic', swCite) + 'Asleep / Awake · 30-s epochs';
    /* ∅ An epoch with no motion reading is unscored, so the two sums need not fill the night. The rest
       is named, never folded into either state; the clause is absent when nothing was unscored. */
    var swUnscored = isFinite(sw.nEpochs) ? sw.nEpochs / 2 - sw.asleepMin - sw.wakeMin : 0;
    html +=
      ' <span class="cite-note">' +
      Math.round(sw.asleepMin) +
      ' min asleep · ' +
      Math.round(sw.wakeMin) +
      ' min awake' +
      (swUnscored >= 1 ? ' · ' + Math.round(swUnscored) + ' min not scored (no motion reading)' : '') +
      ' · over-counts sleep</span></div>';
    html += sleepWakeSvg(sw, t0, nSec);
    html += '</div>';
  } else if (n.sleepWakeReason) {
    /* ∅ The night refused Asleep / Awake: Wake needs motion, and this night's motion column is absent
       or stuck. Say so where the chart would be, rather than drop the chart in silence. */
    html +=
      '<div class="chart-wrap"><div class="chart-title">Asleep / Awake · <span class="cite-note">not scored — ' +
      (n.sleepWakeReason === 'motion-column-stuck' ? 'the motion column is stuck at one value' : 'the night has no motion column') +
      ', and Wake needs motion</span></div></div>';
  }
  // SpO₂ — fixed top at 100 %, the floor follows the night's own low end so a deep nadir stays on the plot.
  var spLo = _ntPct(sp, 0.002);
  var evs = [];
  if (spLo != null) {
    var yMin = Math.min(85, Math.floor((spLo - 2) / 5) * 5);
    evs = (n.desat && n.desat.events) || [];
    var spans = [];
    evs.forEach(function (e) {
      if (e.startTMs == null || e.endTMs == null) return;
      spans.push({ a: (e.startTMs - t0) / 1000, b: (e.endTMs - t0) / 1000 });
    });
    html += '<div class="chart-wrap"><div class="chart-title">' + _ntBadge('measured', 'SpO₂ per second, as the oximeter recorded it') + 'SpO₂ %';
    if (spans.length) html += ' · ' + _ntBadge('validated', 'AASM 4 % desaturation events — the ODI-4 count') + spans.length + ' desaturations shaded';
    html += '</div>';
    html += nightTraceSvg(sp, t0, {
      nSec: nSec,
      yMin: yMin,
      yMax: 100,
      color: C.teal,
      spans: spans,
      refs: [
        { y: 90, label: '90 %', color: C.amber },
        { y: 88, label: '88 %', color: C.red, below: true }
      ]
    });
    html += '</div>';
  }
  // Desaturations per clock hour, on the traces' time axis. The first and last hours are partial; the bar title gives the covered minutes.
  if (evs.length) {
    var hr0 = Math.floor(t0 / 3600000) * 3600000,
      hb = [],
      hMax = 0;
    for (var hs = hr0; hs < t0 + nSec * 1000; hs += 3600000) hb.push({ a: Math.max(0, (hs - t0) / 1000), b: Math.min(nSec, (hs + 3600000 - t0) / 1000), v: 0 });
    evs.forEach(function (e) {
      var et = e.tMs != null ? e.tMs : e.startTMs;
      if (et == null) return;
      var k = Math.floor((et - hr0) / 3600000);
      if (k >= 0 && k < hb.length) hb[k].v++;
    });
    hb.forEach(function (b) {
      if (b.v > hMax) hMax = b.v;
    });
    html +=
      '<div class="chart-wrap"><div class="chart-title">' +
      _ntBadge('validated', 'AASM 4 % desaturation events, counted per clock hour. The first and last hours are partial.') +
      'Desaturations per hour';
    html += ' <span class="cite-note">first and last hours partial</span></div>';
    html += nightTraceSvg(null, t0, { nSec: nSec, yMin: 0, yMax: Math.max(2, hMax + (hMax % 2)), intY: true, color: C.teal, bars: hb, H: 120, small: true });
    html += '</div>';
  }
  // Time at each SpO₂ level — minutes per whole percent, the floor of the trace above as the lowest bin.
  if (spLo != null) {
    var hist = spo2HistSvg(sp, yMin);
    if (hist) {
      html += '<div class="chart-wrap"><div class="chart-title">' + _ntBadge('measured', 'Minutes the oximeter read each whole SpO₂ percent') + 'Time at each SpO₂ level · minutes';
      html += ' <span class="cite-note">amber below 90 %, red below 88 %</span></div>';
      html += hist + '</div>';
    }
  }
  // Pulse rate — the axis comes from the 0.5–99.5 percentile, so one artifact second cannot flatten the night.
  if (Array.isArray(hr) && hr.length === nSec) {
    var hLo = _ntPct(hr, 0.005),
      hHi = _ntPct(hr, 0.995);
    if (hLo != null && hHi != null) {
      // Periodic-breathing episodes from the SpO₂ oscillation detector, shaded on the pulse trace — the oximetry analogue of ECGDex's cyclic-HR chart.
      // windowSec counts rows; the detector itself reads a row as one second.
      var osc = Array.isArray(n.oscEpisodes) ? n.oscEpisodes : [],
        oSpans = [];
      osc.forEach(function (e) {
        if (e.tMs == null || e.windowSec == null) return;
        var a = (e.tMs - t0) / 1000;
        oSpans.push({ a: a, b: Math.min(nSec, a + e.windowSec) });
      });
      html += '<div class="chart-wrap"><div class="chart-title">' + _ntBadge('measured', 'Pulse rate per second, as the oximeter recorded it') + 'Pulse rate · bpm';
      if (oSpans.length)
        html +=
          ' · ' +
          _ntBadge('emerging', 'Periodic-breathing episodes — OxyDex detector on oximetry alone (no airflow/effort channel)') +
          oSpans.length +
          ' periodic-breathing episode' +
          (oSpans.length === 1 ? '' : 's') +
          ' shaded';
      html += '</div>';
      html += nightTraceSvg(hr, t0, { nSec: nSec, yMin: Math.floor(hLo / 5) * 5 - 5, yMax: Math.ceil(hHi / 5) * 5 + 5, color: C.blue, spans: oSpans, spanColor: C.purple });
      html += '</div>';
    }
  }
  // Motion — the 5-min motion index the node exports (tchEpochs). An epoch with no motion reading draws no bar.
  var ep = Array.isArray(n.tchEpochs) ? n.tchEpochs : [];
  var bars = [],
    mHi = 0;
  ep.forEach(function (e) {
    if (e.motionIndex == null) return;
    bars.push({ a: e.tMin * 60, b: Math.min(nSec, e.tMin * 60 + 300), v: e.motionIndex });
    if (e.motionIndex > mHi) mHi = e.motionIndex;
  });
  if (bars.length) {
    html += '<div class="chart-wrap"><div class="chart-title">' + _ntBadge('measured', 'Mean motion reading per 5-min epoch') + 'Motion · 5-min mean</div>';
    html += nightTraceSvg(null, t0, { nSec: nSec, yMin: 0, yMax: mHi > 0 ? mHi : 1, color: C.purple, bars: bars, H: 90 });
    html += '</div>';
  }
  html += '</div>';
  return html;
}

/* ── WHAT THE SEAM CHANNEL SAYS, AND WHAT IT COST (D17, owner 2026-11-06) ────────────────────────
   `oxydex-dsp.js` honours the 2026-09-17 ruling: a five-minute epoch straddling a recorded clock
   seam publishes no value. The node DROPS that epoch from `tchEpochs` and lists it on
   `night.clockSeamRefusals` with its own token. The motion chart draws one bar per surviving epoch,
   and its own comment reads "An epoch with no motion reading draws no bar" — so a refused epoch and
   an unmeasured one draw the same nothing. #4485 put the channel in the export; no surface read it.

   FOUR STATES, NEVER TWO, each in the node's own vocabulary.
   - A refusal names the count, the series and the node's `reason`, never one this layer picked.
   - A seam that cost no epoch is ANNOTATED, because the whole-night means still cross it.
   - A scan the node could not run states UNKNOWN, under the owner's 2026-11-05 ruling that an
     unexamined channel is not a seam-free one. EVERY refused scan prints here, unlike PulseDex's
     `no-seam-sidecar` (#4494): OxyDex scans the recording's OWN stamps, so a refused scan is an
     anomaly on a raw night rather than the ordinary shape of the input.
   - A MEASURED zero stays silent. A banner on every clean night teaches the reader to skip the line.
   Decision mine under CLAUDE.md §7, posted to the board. */
function _o2SeamNote(n) {
  if (!n || typeof n !== 'object') return '';
  var ref = Array.isArray(n.clockSeamRefusals) ? n.clockSeamRefusals : [];
  if (ref.length) {
    var tok = ref[0] && ref[0].reason ? String(ref[0].reason) : 'clock-seam';
    var mins = ref
      .map(function (r) {
        return r && r.tMin != null ? String(r.tMin) : '?';
      })
      .join(', ');
    return (
      '<div class="sec-section"><div class="metric cite-note">⏱ <b>' +
      ref.length +
      ' five-minute epoch' +
      (ref.length === 1 ? '' : 's') +
      ' refused</b> — <code>' +
      escHTML(tok) +
      '</code>, at minute ' +
      escHTML(mins) +
      '. A recorded clock seam splits the epoch, so it no longer spans one continuous five minutes, and the motion chart draws no bar for it. That blank is a refusal, not a quiet body.' +
      (n.clockSeamScan && typeof n.clockSeamScan.seams === 'number'
        ? ' The scan read ' + escHTML(n.clockSeamScan.seams) + ' seam' + (n.clockSeamScan.seams === 1 ? '' : 's') + ' in this recording.'
        : '') +
      '</div></div>'
    );
  }
  var sc = n.clockSeamScan;
  if (sc && sc.scanned === false) {
    return (
      '<div class="sec-section"><div class="metric cite-note">⏱ The recorded-seam channel reads <b>UNKNOWN</b> — <code>' +
      escHTML(String(sc.reason || 'no-seam-scan')) +
      '</code>. This reading could not examine its own stamps for a clock seam, and an unexamined channel is not a clean one.</div></div>'
    );
  }
  /* A SEAM THAT COST NO EPOCH STILL CROSSES EVERY WHOLE-NIGHT FIGURE. The epoch road refuses what
     straddles a seam; mean SpO2, ODI and T90 are means over the whole recording and keep their
     value. That is the annotation side of the 2026-09-17 ruling, so the reader is told rather than
     left to read a seam-free night. */
  if (sc && sc.scanned === true && typeof sc.seams === 'number' && sc.seams > 0) {
    return (
      '<div class="sec-section"><div class="metric cite-note">⏱ This recording carries <b>' +
      escHTML(sc.seams) +
      ' recorded clock seam' +
      (sc.seams === 1 ? '' : 's') +
      '</b>. No five-minute epoch straddles one, so none refused. The whole-night figures below are means across the seam.</div></div>'
    );
  }
  return '';
}

/* THE SHARED SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7). The slab lives in
   `sq-table.js`, which OxyDex.src.html loads before this module. Two dependencies are real, the badge
   hook and the palette. `lineChart` is a NAMED REFUSAL: this node draws no drift panel, because its
   drift is one rate per night and no profile. */
function _oxySqNoLineChart() {
  throw new Error('OxyDex wires no sqDriftPanels: this node holds one drift rate per night and no profile, so oxydex-render.js passes no lineChart');
}
var _oxySqUi = null;
/* THE TABLE IS COMPUTED HERE FROM A LOCAL RICH BUILD, so the light export stays as it was. A night
   that came back from an export holds no sample census, and the card then prints that reason. */
function oxySqCard(n) {
  if (typeof SQTable === 'undefined') throw new Error('sq-table.js is absent from this page, so the signal-quality table cannot be drawn');
  if (!_oxySqUi) _oxySqUi = SQTable.makeTable({ badge: _oxyBadgeById, lineChart: _oxySqNoLineChart, colors: C });
  var ecg = typeof oxyEcgForNight === 'function' ? oxyEcgForNight(n) : null;
  var F = ecg && typeof oxyComputeFusion === 'function' ? oxyComputeFusion(n, ecg) : null;
  var sq = window.OxyDex.signalQuality(n, { ecgFusion: F && typeof oxyEcgFusionBlock === 'function' ? oxyEcgFusionBlock(F) : null });
  return '<div class="sec-label">Signal Quality</div><div class="oxy-sq">' + _oxySqUi.sqTable(sq, sq ? null : window.OxyDex.SQ_NO_CENSUS) + '</div>';
}

function nightDetail(n, idx) {
  var s = n.stats || {},
    html = '';

  // ── Date header — always shown at top of expanded card ──────────
  var _dh = n.date || '';
  /* `!= null` and not a truthiness test: a night of 0 minutes is a measured zero and it keeps its
     chip, while an unknown span stays absent. The disc rides the same guard as the number. */
  var _dur = s.durationMin != null ? Math.floor(s.durationMin / 60) + 'h' + (Math.round(s.durationMin % 60) < 10 ? '0' : '') + Math.round(s.durationMin % 60) + 'm' : '';
  html += '<div class="night-detail-header">';
  html += '<div class="ndh-date">' + escHTML(_dh) + '</div>';
  var _rec = oxyRecordedNote(s); // OX-6 S3
  if (_dur) html += '<div class="ndh-dur">' + (typeof evBadge === 'function' ? evBadge('Duration') : '') + _dur + (_rec ? ' · ' + _rec : '') + '</div>';
  html += '<div class="ndh-file">📄 ' + sanitizeFname(n.fname) + '</div>';
  html += '</div>';

  // D17 — the recorded-seam channel, and the epochs it cost, stated above every figure below it.
  html += _o2SeamNote(n);

  // The sensor facts stand before every result of the night (owner, 2026-11-14).
  try {
    html += oxySqCard(n);
  } catch (_sqe) {
    // ∅ a table that cannot be drawn says so; it never leaves a silent hole above the results.
    html += '<div class="render-error-inline">⚠️ Signal-quality table error: ' + escHTML(_sqe.message) + '</div>';
  }

  // ACQ-EVIDENCE-CONTRACT Phase C — read-only acquisition panel when a `.meta.json` envelope was paired.
  try {
    html += _o2AcqPanel(n.acquisitionEvidence);
  } catch (_ae) {
    /* a surfacing error must never break the night's science render */
  }

  // Smart Summary — only when computed (raw CSV + summary CSV imports; null for JSONL)
  if (n.summary) {
    html += '<div class="sec-label">Smart Summary</div>';
    (function () {
      try {
        html += renderSmartSummary(n);
      } catch (e) {
        html += '<div class="render-error-inline">⚠️ Summary error: ' + escHTML(e.message) + '</div>';
      }
    })();
    if (n.summary.ranked && n.summary.ranked.length > 5) {
      // De-dup: the three Smart Summary cards already surface every KPI. Here we
      // show ONLY the flagged metrics (warn/bad) ranked worst-first — the unique
      // signal the cards don't convey — instead of repeating the whole list.
      var _sevMap = { g: 'good', w: 'warn', r: 'bad' };
      var _flagged = [];
      // FINISHED-WORK-IMPROVEMENTS §B1 (2026-08-20) — the #1571-class trap: the reassurance branch
      // fired whenever _flagged was empty, so a night with no scored metrics at all (Recovery-index-
      // absent → sev='g' by fallback, or fabricated 0 defaults) satisfied the "all normal" branch by
      // ABSENCE rather than by measurement. The outer `> 5` guard is not enough; count evidence
      // positively. Same fix shape as #1571.
      var _normalCnt = 0;
      for (var _i = 0; _i < n.summary.ranked.length; _i++) {
        var _m = n.summary.ranked[_i];
        var _sevCls = _sevMap[_m.sev] || _m.sev || 'neutral';
        if (_sevCls === 'warn' || _sevCls === 'bad') _flagged.push({ m: _m, sev: _sevCls });
        else if (_sevCls === 'good') _normalCnt++;
      }
      if (_flagged.length) {
        html += '<div class="sec-label mt-sm">Flagged metrics <span class="cite-note">· ranked by severity (' + _flagged.length + ')</span></div>';
        html += '<div class="grid">';
        _flagged.forEach(function (f) {
          var _bw = Math.round(f.m.score * 10);
          html +=
            '<div class="metric metric-secondary ' +
            escHTML(f.sev) +
            '">' +
            '<div class="m-label">' +
            rankBadge(f.m) +
            escHTML(f.m.label) +
            '</div>' +
            '<div class="m-val said ' + // the heading "Flagged metrics" is its word: a card of the night can hold another limit for the value
            escHTML(f.sev) +
            '">' +
            escHTML(f.m.displayVal) +
            '</div>' +
            '<div class="ss-bar-wrap" style="margin-top:5px"><div class="ss-bar ' +
            escHTML(f.sev) +
            '" style="width:' +
            _bw +
            '%"></div></div>' +
            '</div>';
        });
        html += '</div>';
      } else if (_normalCnt > 0) {
        html += '<div class="sec-label mt-sm">Flagged metrics</div>';
        html += '<div class="all-normal-note">✓ All ' + _normalCnt + ' scored metrics within normal range this night.</div>';
      } else {
        // No positive evidence — honest empty, never a green reassurance by absence (see comment above).
        html += '<div class="sec-label mt-sm">Flagged metrics</div>';
        html += '<div class="all-normal-note">— no metrics scored this night.</div>';
      }
    }
  } else {
    html += '<div class="sec-label">Smart Summary</div>';
    html += '<div class="render-error-inline">Smart Summary tabs (Oxygen · Cardio · Sleep) are unavailable for this night.</div>';
  }

  // ── VO₂max + BP Projection — Advanced (secondary) tier ──
  html += '<div class="sec-section" data-tier="secondary">' + renderProjectionCards(n) + '</div>';

  // ── Karvonen Training Zones — shown for ALL import types ──────────
  if (n.karv) {
    var k = n.karv;
    var rColor = escHTML(k.readinessColor);
    // Primary recommended zone drives the Training Zones card headline
    var _recZ = k.recZones && k.recZones.length ? k.recZones[0] : null;
    // Recommended zone color: derive from name or fall back to readiness color
    var _recColor = rColor;

    // The full section is Advanced: its first card is Readiness, and Readiness selects the recommended zone.
    html += '<div class="sec-section" data-tier="secondary">';
    html += '<div class="sec-label">🏋️ Next-Day Training Zones</div>';
    // Both cards live in one proj-grid so they sit side-by-side (matches
    // VO₂max Estimate / BP Projection layout above).
    html += '<div class="proj-grid">';

    // ── CARD 1: Recovery Readiness (proj-card style) ─────────────────
    // Label-value pairs adjacent; per-row pf-prog fills give a visual cue
    // without separating label from value.
    html += '<div class="proj-card proj-' + rColor + '">';
    html +=
      '<div class="proj-header">' +
      '<span class="cat-tag">RDY</span>' +
      '<span class="proj-title">' +
      evBadge('Recovery Readiness') +
      'Recovery Readiness</span>' +
      '<span class="proj-badge proj-' +
      rColor +
      '">' +
      escHTML(k.readinessTier || 'Not scored') +
      '</span>' +
      '</div>';
    html +=
      '<div class="proj-main">' + '<div class="proj-value proj-val-' + rColor + '">' + escHTML(k.readiness != null ? k.readiness : '—') + '</div>' + '<div class="proj-unit">/100</div>' + '</div>';
    html += '<div class="proj-range">' + 'Composite of HRV, SpO₂, sleep architecture, HR floor &amp; nocturnal dip' + '</div>';
    if (k.readinessNote || k.readinessRefusedText) html += '<div class="proj-disclaimer">' + escHTML(k.readinessRefusedText || k.readinessNote) + '</div>';
    html += '<div class="proj-waterfall">';
    // The profile refused the score, so its parts are not shown. "Not measured" would be false here.
    if (k.scores) {
      var _kRows = [
        { label: 'HRV (RMSSD)', v: k.scores.rmssd, max: 30 },
        { label: 'SpO₂ / Hypoxia', v: k.scores.spo2, max: 25 },
        { label: 'Sleep Arch.', v: k.scores.sleep, max: k.scores.sleepMax != null ? k.scores.sleepMax : 20 },
        { label: 'HR Floor', v: k.scores.hrFloor, max: 15 },
        { label: 'Nocturnal Dip', v: k.scores.hrSlope, max: 10 }
      ];
      _kRows.forEach(function (r) {
        // ∅ an unmeasured component is shown as such — never a 0 % "bad" bar labelled "null / 30"
        if (r.v == null || !r.max) {
          html += '<div class="proj-factor pf-prog"><span>' + r.label + '</span><span class="pf-val">not measured</span></div>';
          return;
        }
        var pct = Math.min(100, Math.max(0, (r.v / r.max) * 100));
        var cls = pct >= 70 ? 'ok' : pct >= 40 ? 'warn' : 'bad';
        html +=
          '<div class="proj-factor pf-prog">' +
          '<div class="pf-bg ' +
          cls +
          '" style="width:' +
          pct.toFixed(0) +
          '%"></div>' +
          '<span>' +
          r.label +
          '</span>' +
          '<span class="pf-val">' +
          escHTML(r.v) +
          ' / ' +
          escHTML(r.max) +
          '</span>' +
          '</div>';
      });
    }
    html +=
      '<div class="proj-factor proj-total">' +
      '<span>Total Readiness</span>' +
      '<span class="pf-val proj-val-' +
      rColor +
      '">' +
      (k.readiness != null ? escHTML(k.readiness) + ' / 100' : '—') +
      '</span>' +
      '</div>';
    html += '</div>'; // /.proj-waterfall
    html += '<div class="proj-cite">Method: ' + escHTML(k.method) + '</div>';
    html += '</div>'; // /.proj-card

    // ── CARD 2: Training Zones (proj-card style) ─────────────────────
    // Headline = recommended zone range. Each Z1–Z5 row uses pf-prog with
    // the zone's own colour positioned at its share of HRmax, so the visual
    // pattern mirrors the per-zone bars but sits inside a proj-card frame.
    html += '<div class="proj-card proj-' + _recColor + '">';
    html +=
      '<div class="proj-header">' +
      '<span class="cat-tag cat-vo2">ZON</span>' +
      '<span class="proj-title">' +
      evBadge('Training Zone') +
      'Training Zones</span>' +
      '<span class="proj-badge proj-' +
      _recColor +
      '">' +
      (_recZ ? escHTML(_recZ.name) + ' ★' : k.zones ? 'Recommended' : 'Not shown') +
      '</span>' +
      '</div>';
    html +=
      '<div class="proj-main">' +
      '<div class="proj-value said proj-val-' + // the color is that of the readiness score, and no limit grades a zone
      _recColor +
      '">' +
      (_recZ ? escHTML(_recZ.low) + '–' + escHTML(_recZ.high) : '—') +
      '</div>' +
      '<div class="proj-unit">bpm · recommended zone</div>' +
      '</div>';
    if (!k.zones) html += '<div class="proj-disclaimer">' + escHTML(k.zonesRefusedText || 'No training zones for this night.') + '</div></div></div></div>';
    else {
      html +=
        '<div class="proj-range">' +
        _oxyBadgeById('hrRest') +
        'HRrest ' +
        escHTML(k.hrRest) +
        ' · ' +
        _oxyBadgeById('hrMaxKpi') +
        'HRmax ' +
        escHTML(k.hrMax) +
        ' · HRR ' +
        escHTML(k.hrr) +
        ' · ' +
        (k.mafHR != null ? _oxyBadgeById('mafHr') + 'MAF ' + escHTML(k.mafHR) + ' · ' : '') +
        'LTHR~ ' +
        escHTML(k.lthr) +
        ' bpm' +
        '</div>';
      html += '<div class="proj-waterfall">';
      k.allZones.forEach(function (z) {
        var isRec = k.recZones.some(function (r) {
          return r.name === z.name;
        });
        // Position the colored bar to span this zone's slice of 0–100% HRmax
        var barStart = Math.round((z.low / k.hrMax) * 100);
        var barWidth = Math.round(((z.high - z.low) / k.hrMax) * 100);
        html +=
          '<div class="proj-factor pf-prog">' +
          '<div class="pf-bg" style="background:' +
          escHTML(z.color) +
          ';opacity:0.32;left:' +
          barStart +
          '%;width:' +
          barWidth +
          '%"></div>' +
          '<span><strong style="color:' +
          escHTML(z.color) +
          '">' +
          escHTML(z.name) +
          (isRec ? ' ★' : '') +
          '</strong>' +
          ' <span style="color:var(--text3);font-size:10px">· ' +
          escHTML(z.purpose) +
          '</span></span>' +
          '<span class="pf-val">' +
          escHTML(z.low) +
          ' – ' +
          escHTML(z.high) +
          ' bpm</span>' +
          '</div>';
      });
      html += '</div>'; // /.proj-waterfall
      html += '<div class="proj-cite">' + escHTML(k.lthrNote) + '<br>Method: ' + escHTML(k.method) + '</div>';
      html += '</div>'; // /.proj-card

      html += '</div>'; // /.proj-grid
      html += '</div>'; // /.sec-section
    }
  }

  try {
    html += nightTraces(n);
  } catch (e) {
    html += '<div class="render-error-inline">⚠️ Traces error: ' + escHTML(e.message) + '</div>';
  }
  html += '<div class="sec-section" data-tier="primary">';
  html += '<div class="sec-label">Recording</div>';
  html +=
    '<div class="grid grid-3">' +
    metric('Date', n.date, '', '', 'primary') +
    metric('Duration', s.durationMin, s.recordedMin != null && oxyRecordedNote(s) ? 'min · ' + s.recordedMin + ' min recorded' : 'min', '', 'primary') +
    metric('Start', (s.start || '').substr(0, 5), '→ ' + (s.end || '').substr(0, 5), '', 'primary') +
    '</div>';
  html += '<div class="sec-label">SpO₂</div>';
  html +=
    '<div class="grid">' +
    /* NAME THE METRIC, DON'T ALIAS THE FRAGMENT (DEEP-AUDIT-V §2.3 F1). These passed the bare
       'Mean'/'Min', which resolve to nothing, so both tiles rendered the fabricated `experimental`
       disc while OXY_REGISTRY grades meanSpo2/minSpo2 `measured` — three tiers off, in the same
       four-tile grid as T95/T90 which correctly show `validated`. OXY_LABEL_ALIAS already carries
       'mean spo₂'/'min spo₂'; the render just never used them. Renaming the CALL SITE rather than
       adding bare `mean`/`min` aliases is deliberate: those labels are section-relative and
       `meanHr`/`minHr` have an equal claim on them. It also keeps this render-only, so `computeHash`
       is provably stable and the change is export-inert by construction. */
    metric(
      'Mean SpO₂',
      nzv(s.meanSpo2, '%'),
      'std ' + nzv(s.spo2Std),
      sev(s.meanSpo2, function (v) {
        return v >= 95 ? 'good' : v >= 92 ? 'warn' : 'bad';
      }),
      'primary'
    ) +
    metric(
      'Min SpO₂',
      nzv(s.minSpo2, '%'),
      'max ' + nzv(s.maxSpo2, '%'),
      sev(s.minSpo2, function (v) {
        return v >= 90 ? 'good' : v >= 85 ? 'warn' : 'bad';
      }),
      'primary'
    ) +
    metric(
      'T95',
      nzv(s.t95pct, '%'),
      'time <95%',
      sev(s.t95pct, function (v) {
        return v < 5 ? 'good' : v < 15 ? 'warn' : 'bad';
      }),
      'primary'
    ) +
    metric('T90', nzv(s.t90pct, '%'), 'time <90%' + (oxyMeasuredNote(s) ? ' · ' + oxyMeasuredNote(s) : ''), '', 'primary') +
    '</div>';
  html += '</div>';

  // v18: Extended Analysis Sections
  if (n.desat && n.desat.nadir) {
    var d = n.desat;
    // null-safe display helper for this section
    function _dv(v, u) {
      return v != null ? v + (u || '') : '—';
    }
    function _dc(v, g, w) {
      return v != null ? (v <= g ? 'good' : v <= w ? 'warn' : 'bad') : '';
    }
    var hasNadir = d.nadir.count > 0;
    html += '<div class="sec-section" data-tier="secondary"><div class="sec-label">Desaturation Profile</div>';
    html +=
      '<div class="grid">' +
      metric('Δ-Index', _dv(d.deltaIndex), _oxyAdult('≤1.0 normal'), _dc(d.deltaIndex, 1, 2)) +
      metric('SpO₂ CoV', _dv(d.spo2CoV, '%'), 'SD/mean×100', _dc(d.spo2CoV, 1.5, 2.5)) +
      metric('AUC-90 Rate', _dv(d.auc90Rate), '%-min/hr <90%', d.auc90Rate != null ? (d.auc90Rate === 0 ? 'good' : d.auc90Rate < 0.5 ? 'warn' : 'bad') : '') +
      metric('Dip-3/hr', _dv(d.dip3Rate), 'events/hr', _dc(d.dip3Rate, 2, 5)) +
      metric('Nadir Count', d.nadir.count, 'ODI-4 events', d.nadir.count < 3 ? 'good' : d.nadir.count < 8 ? 'warn' : 'bad') +
      (hasNadir ? metric('Nadir Depth', _dv(d.nadir.meanDepth, '%'), 'mean drop', _dc(d.nadir.meanDepth, 4, 7)) : '') +
      (hasNadir ? metric('Nadir Recov', _dv(d.nadir.meanRecovery, 's'), 'to baseline', _dc(d.nadir.meanRecovery, 30, 60), 'secondary') : '') +
      '</div>';
    html += '</div>';
  }
  if (n.hrProf) {
    var hp = n.hrProf;
    /* ∅ — `metric()` concatenates its value into the HTML, so a null would print the word "null",
       and `null < 2` would paint that cell amber. An unmeasured metric shows an em dash and takes no
       colour at all. The coverage rides on the section label where the pulse was short of the span. */
    var _hpv = function (v) {
      return v != null ? v : '—';
    };
    var _hpCov = hp.hrCoveredN != null && hp.hrSpanN != null && hp.hrCoveredN < hp.hrSpanN ? ' · ' + escHTML(hp.hrCoveredN) + ' of ' + escHTML(hp.hrSpanN) + ' rows carried a pulse' : '';
    html += '<div class="sec-section" data-tier="secondary"><div class="sec-label">HR Profile' + _hpCov + '</div>';
    html +=
      '<div class="grid">' +
      metric('Pulse, end minus start', _hpv(hp.circadianScore), 'bpm, last 60 min minus first 60 min', '') +
      metric('Decel Cap', _hpv(hp.decCapacity), 'bpm drop', hp.decCapacity == null ? '' : hp.decCapacity >= 8 ? 'good' : hp.decCapacity >= 4 ? 'warn' : 'bad') +
      metric('ApEn', _hpv(hp.apEn), 'HR regularity', hp.apEn == null ? '' : hp.apEn >= 0.8 ? 'good' : hp.apEn >= 0.4 ? 'warn' : 'bad') +
      metric('Bradycardia', hp.bradyCount, 'events <40bpm', hp.bradyCount === 0 ? 'good' : 'bad') +
      metric('Tachycardia', hp.tachyCount, 'events >100bpm', hp.tachyCount === 0 ? 'good' : hp.tachyCount < 3 ? 'warn' : 'bad', 'secondary') +
      '</div>';
    html += '</div>';
  }
  if (n.motSleep && n.motSleep.wasoPct != null) {
    var ms2 = n.motSleep;
    html += '<div class="sec-label">Sleep Quality</div>';
    html +=
      '<div class="grid">' +
      metric('Sleep Eff', ms2.sleepEff + '%', 'motion=0 time', '') +
      metric('WASO %', ms2.wasoPct + '%', 'share of 5-minute windows with more than 5 % movement', '') +
      metric('WASO Win', ms2.wasoWindows, '5-min windows', '') +
      metric('Pos Shifts', ms2.posShifts, 'position changes', ms2.posShifts <= 2 ? 'good' : ms2.posShifts <= 4 ? 'warn' : 'bad') +
      '</div>';
  }

  // Sleep Architecture — secondary tier (advanced mode)
  if (n.sleepArch && (n.sleepArch.wasoMin != null || n.sleepArch.solMin != null)) {
    var sla = n.sleepArch;
    html += '<div class="sec-section" data-tier="secondary">';
    html += '<div class="sec-label">Sleep Architecture <span class="cite-note">(HR-valley ultradian proxy)</span></div>';
    html +=
      '<div class="grid">' +
      metric('WASO', sla.wasoMin != null ? sla.wasoMin : '—', 'minutes with movement after the first sleep', '') +
      metric('SOL', sla.solMin != null ? sla.solMin : '—', 'min to sleep onset', sla.solMin == null ? '' : sla.solMin < 15 ? 'good' : sla.solMin < 30 ? 'warn' : 'bad') +
      metric(
        'Ultradian Cycles',
        sla.ultradianCycles != null ? sla.ultradianCycles : '—',
        '~90-min cycles',
        sla.ultradianCycles == null ? '' : sla.ultradianCycles >= 3 ? 'good' : sla.ultradianCycles >= 2 ? 'warn' : 'bad'
      ) +
      metric('HR Valleys', sla.ultradianValleys != null ? sla.ultradianValleys : '—', 'detected nadirs', '') +
      '</div>';
    html += '</div>'; // /.sec-section secondary
  }
  /* ── THE BUILT-IN NETWORK, THE ONE STAGE SOURCE ───────────────────────────────────────────────
     Drawn for every night with no action from the reader. This node carried two more sources until
     unit KL-4a (a loaded control net and a fitted formula behind a switch); both are gone, so one
     section answers the stage question and no second strip can disagree with it. */
  html += oxyStageNetSection(n, idx);
  /* GATE THE SECTION ON THE SECTION, THE TILE ON THE TILE (DEEP-AUDIT-V §2.3 F22).
     This was `if (n.cross && n.cross.crcIdx != null)`, which was harmless only because the DSP could
     never emit a null `crcIdx` — it emitted an un-computed 0 instead. Now that it correctly emits null
     on a recording too short to compute the correlation, the old condition would have hidden the WHOLE
     Cross-Signal section — taking AAI, PB Diverge and Diverge % with it, three measurements that are
     perfectly valid on a short recording. Suppressing three good numbers to hide one absent one trades
     a wrong number for three missing ones. The section shows whenever there is cross-signal data; the
     CRC tile alone renders an em-dash when its own value was not computable. */
  if (n.cross) {
    var cx = n.cross;
    html += '<div class="sec-label">Cross-Signal</div>';
    html +=
      '<div class="grid">' +
      metric(
        'AAI',
        cx.autoArousalIdx != null ? cx.autoArousalIdx : '—',
        '/hr (spikes+ODI4)',
        cx.autoArousalIdx == null ? '' : cx.autoArousalIdx < 2 ? 'good' : cx.autoArousalIdx < 5 ? 'warn' : 'bad'
      ) +
      metric('CRC Index', cx.crcIdx != null ? cx.crcIdx : '—', 'SpO₂-HR coupling', cx.crcIdx != null ? (Math.abs(cx.crcIdx) > 0.4 ? 'warn' : 'good') : '') +
      metric('PB Diverge', cx.divergeCount != null ? cx.divergeCount : '—', 'episodes no HR', cx.divergeCount == null ? '' : cx.divergeCount === 0 ? 'good' : cx.divergeCount < 3 ? 'warn' : 'bad') +
      metric(
        'Diverge %',
        cx.divergePct != null ? cx.divergePct + '%' : '—',
        cx.divergePct != null ? 'blunted arousal' : cx.divergePctReason === 'no pulse' ? 'no pulse value' : 'no period with regular oxygen swings',
        cx.divergePct != null ? (cx.divergePct < 30 ? 'good' : cx.divergePct < 75 ? 'warn' : 'bad') : ''
      ) +
      '</div>' +
      _spikeNote(n);
  }
  // ── Advanced Signal Metrics — research accordion ────────────
  var hasAdvanced = (n.spo2Adv && n.spo2Adv.nadirBins) || (n.hrAdv && (n.hrAdv.hrIQR != null || n.hrAdv.refusedText)) || n.comp;
  if (hasAdvanced) {
    html += '<div class="research-accordion sec-section" data-tier="secondary">';
    html += '<div class="research-accordion-header" data-act="toggleResearchAccordion">';
    html += '<span>📊 Composite · SpO₂ Advanced · HR Advanced</span>';
    html += '<span class="research-accordion-header-line"></span>';
    html += '<span class="research-accordion-chevron">▼</span>';
    html += '</div>';
    html += '<div class="research-accordion-body">';

    if (n.comp) {
      var cp = n.comp;
      html += '<div class="sec-label">Composite Scores</div>';
      html +=
        '<div class="grid">' +
        /* §∅ — the card twin of the chip above: an absent NSI showed as a blank value badged GOOD. */
        metric('NSI', cp.nsi != null ? cp.nsi : '—', '/100 stress load', '', 'secondary') +
        (cp.couplingScore != null ? metric('Coupling', cp.couplingScore + '%', 'desat→HR link', cp.couplingScore >= 50 ? 'good' : cp.couplingScore >= 20 ? 'warn' : 'bad', 'secondary') : '') +
        metric('Frag Index', cp.sfi != null ? cp.sfi : '—', '/hr fragmentation', '', 'secondary') +
        '</div>' +
        _spikeNote(n);
    }
    if (n.spo2Adv && n.spo2Adv.nadirBins) {
      var sa = n.spo2Adv;
      html += '<div class="sec-label">SpO₂ Advanced</div>';
      html +=
        '<div class="grid">' +
        metric('WtDSI', sa.wtdsi, 'weighted severity', sa.wtdsi < 1 ? 'good' : sa.wtdsi < 5 ? 'warn' : 'bad', 'secondary') +
        metric('SpO₂ IQR', sa.spo2IQR != null ? sa.spo2IQR + '%' : '—', 'p75-p25 spread', sa.spo2IQR != null ? (sa.spo2IQR <= 2 ? 'good' : sa.spo2IQR <= 4 ? 'warn' : 'bad') : '', 'secondary') +
        metric('Cond Mean', sa.condMeanBelow94 ? sa.condMeanBelow94 + '%' : '—', 'SpO₂<94 only', sa.condMeanBelow94 ? (sa.condMeanBelow94 >= 91 ? 'warn' : 'bad') : 'good', 'secondary') +
        metric(
          'Cond %',
          sa.condPctBelow94 != null ? sa.condPctBelow94 + '%' : '—',
          'time <94%',
          sa.condPctBelow94 != null ? (sa.condPctBelow94 < 5 ? 'good' : sa.condPctBelow94 < 15 ? 'warn' : 'bad') : '',
          'secondary'
        ) +
        metric('Nadir >91%', sa.nadirBins.above91, 'nadir above 91%', sa.nadirBins.above91 < 3 ? 'good' : 'warn', 'secondary') +
        metric('Nadir 90-91%', sa.nadirBins.b90_91, 'nadir 90-91%', sa.nadirBins.b90_91 === 0 ? 'good' : sa.nadirBins.b90_91 < 3 ? 'warn' : 'bad', 'secondary') +
        metric('Nadir 88-89%', sa.nadirBins.b88_89, 'nadir 88-89%', sa.nadirBins.b88_89 === 0 ? 'good' : 'bad', 'secondary') +
        metric('Nadir <88%', sa.nadirBins.b85_87 + sa.nadirBins.below85, 'nadir below 88%', sa.nadirBins.b85_87 + sa.nadirBins.below85 === 0 ? 'good' : 'bad', 'secondary') +
        '</div>';
    }
    if (n.hrAdv && (n.hrAdv.hrIQR != null || n.hrAdv.refusedText)) {
      var ha = n.hrAdv;
      html += '<div class="sec-label">HR Advanced (HRV)</div>';
      html +=
        '<div class="grid">' +
        metric('RMSSD proxy', ha.rmssd != null ? ha.rmssd : '—', 'bpm (1Hz)', '', 'secondary') +
        metric('HR IQR', ha.hrIQR != null ? ha.hrIQR : '—', 'bpm spread', ha.hrIQR == null ? '' : ha.hrIQR <= 8 ? 'good' : ha.hrIQR <= 15 ? 'warn' : 'bad', 'secondary') +
        (ha.hrPbContrast !== null ? metric('PB HR Δ', ha.hrPbContrast, 'bpm vs non-PB', Math.abs(ha.hrPbContrast) > 4 ? 'warn' : 'good', 'secondary') : '') +
        (ha.meanHRpb ? metric('Mean HR PB', ha.meanHRpb, 'bpm in PB wins', '', 'secondary') : '') +
        (ha.meanHRnonPb ? metric('Mean HR Rest', ha.meanHRnonPb, 'bpm non-PB', '', 'secondary') : '') +
        '</div>' +
        _spikeNote(n);
    }
    html += '</div></div>'; // .research-accordion-body + .research-accordion
  }

  // v20: Literature-validated metrics panel — wrapped in research accordion
  html += '<div class="research-accordion sec-section" data-tier="research">';
  html += '<div class="research-accordion-header" data-act="toggleResearchAccordion">';
  html += '<span>🔬 Clinical Hypoxic Indices &amp; CT Thresholds</span>';
  html += '<span class="research-accordion-header-line"></span>';
  html += '<span class="research-accordion-chevron">▼</span>';
  html += '</div>';
  html += '<div class="research-accordion-body">';
  html += '<div class="sec-label">Clinical Hypoxic Indices <span class="cite-note">(Hui 2024 Respirology · SHHS 4,485pt cohort)</span></div>';
  html += '<div class="grid">';
  if (n.sbii && n.sbii.sbiiQ) {
    html += metric('SBII', nzv(n.sbii.sbii), '%\u00B2\u00B7min/hr', n.sbii.sbiiQ === 'Q1(low)' ? 'good' : n.sbii.sbiiQ === 'Q2' ? 'good' : n.sbii.sbiiQ === 'Q3' ? 'warn' : 'bad', 'research');
    html += metric(
      'SBII Quintile',
      n.sbii.sbiiQ,
      'CVD mortality risk',
      n.sbii.sbiiQ.indexOf('Q1') > -1 || n.sbii.sbiiQ.indexOf('Q2') > -1 ? 'good' : n.sbii.sbiiQ === 'Q3' ? 'warn' : 'bad',
      'research'
    );
  }
  if (n.pred3p && n.pred3p.pred3pQ) {
    html += metric(
      'pRED-3p',
      nzv(n.pred3p.pred3p, '%'),
      '% rec time w/ desat events',
      n.pred3p.pred3pQ.indexOf('Q1') > -1 || n.pred3p.pred3pQ.indexOf('Q2') > -1 ? 'good' : n.pred3p.pred3pQ === 'Q3' ? 'warn' : 'bad',
      'research'
    );
    html += metric(
      'pRED Quintile',
      n.pred3p.pred3pQ,
      'CVD morbidity risk',
      n.pred3p.pred3pQ.indexOf('Q1') > -1 || n.pred3p.pred3pQ.indexOf('Q2') > -1 ? 'good' : n.pred3p.pred3pQ === 'Q3' ? 'warn' : 'bad',
      'research'
    );
  }
  /* §∅: the twin of the chip above — `null < 5` graded a refusal "good". The tile states the
     refusal where the unit would go, so the reason is on the surface and not only in the export. */
  if (n.desSev)
    html += metric(
      'DesSev',
      n.desSev.desSev != null ? n.desSev.desSev : '—',
      n.desSev.desSev != null ? '%-min/hr (Kulkas)' : 'refused · ' + (n.desSev.desSevReason || 'reason-absent'),
      n.desSev.desSev == null ? '' : n.desSev.desSev < 5 ? 'good' : n.desSev.desSev < 15 ? 'warn' : 'bad',
      'research'
    );
  html += '</div>';
  if (n.ctPrec) {
    var cp2 = n.ctPrec;
    html += '<div class="sec-label">CT Thresholds (precise seconds)</div>';
    html +=
      '<div class="grid">' +
      metric(
        'CT<90',
        cp2.ct90m == null ? '—' : cp2.ct90m + 'min',
        cp2.ct90s == null ? 'SpO₂ not measured' : '(' + cp2.ct90s + 's)',
        cp2.ct90s == null ? 'neutral' : cp2.ct90s === 0 ? 'good' : cp2.ct90s < 60 ? 'warn' : 'bad',
        'research'
      ) +
      metric(
        'CT<89',
        cp2.ct89m == null ? '—' : cp2.ct89m + 'min',
        cp2.ct89s == null ? 'SpO₂ not measured' : '(' + cp2.ct89s + 's)',
        cp2.ct89s == null ? 'neutral' : cp2.ct89s === 0 ? 'good' : 'bad',
        'research'
      ) +
      metric(
        'CT<88',
        cp2.ct88m == null ? '—' : cp2.ct88m + 'min',
        cp2.ct88s == null ? 'SpO₂ not measured' : '(' + cp2.ct88s + 's)',
        cp2.ct88s == null ? 'neutral' : cp2.ct88s === 0 ? 'good' : 'bad',
        'research'
      ) +
      metric(
        'CT<85',
        cp2.ct85m == null ? '—' : cp2.ct85m + 'min',
        cp2.ct85s == null ? 'SpO₂ not measured' : '(' + cp2.ct85s + 's)',
        cp2.ct85s == null ? 'neutral' : cp2.ct85s === 0 ? 'good' : 'bad',
        'research'
      ) +
      '</div>';
  }
  html += '</div></div>'; // .research-accordion-body + .research-accordion

  // T-Index + Sleep Stability — paired side-by-side in one proj-grid
  html += '<div class="sec-section">';
  html += '<div class="sec-label">T-Index · Sleep Stability</div>';
  // T90 (clinically most-cited threshold) drives the headline severity
  /* §∅ — `|| { pct: 0 }` and then `null < 1` both read as a PERFECT night: the first fabricates a
     zero for a missing block, the second grades an unmeasured rate as good. T-index is now null when
     no second was measured, so both arms are guarded and the card carries no verdict. */
  var _t90 = (n.tIdx && (n.tIdx[90] || n.tIdx['t90'])) || null;
  var _t90pct = _t90 && _t90.pct != null ? _t90.pct : null;
  html += '<div class="proj-grid"><div class="proj-card proj-neutral">';
  html +=
    '<div class="proj-header">' +
    '<span class="cat-tag cat-ox">TI</span>' +
    '<span class="proj-title">' +
    evBadge('T90') +
    'T-Index — SpO₂ time below threshold</span>' +
    '<span class="proj-badge proj-neutral">T90 ' +
    (_t90pct == null ? '—' : escHTML(_t90pct) + '%') +
    '</span>' +
    '</div>';
  /* THE GUARD EXISTED AND THE TEMPLATE READ PAST IT (residue 2026-11-11). The comment above states
     that `_t90` is null when no second was measured, but both value
     sites dereferenced the raw block instead of the guard, so an unmeasured night threw a TypeError
     here and a measured block with a null percentage printed the word null. Both now read the
     guarded `_t90pct`, and an
     absent T90 is an em dash with no percent sign beside it (∅). */
  html +=
    '<div class="proj-main">' +
    '<div class="proj-value proj-val-neutral">' +
    (_t90pct == null ? '—' : escHTML(_t90pct) + '<span class="proj-unit" style="margin-left:4px">%</span>') +
    '</div>' +
    '<div class="proj-unit">of measured SpO₂ time &lt; 90%</div>' +
    '</div>';
  html += '<div class="proj-range">Lower = better</div>';
  html += '<div class="proj-waterfall">';
  [95, 94, 93, 92, 91, 90, 89, 88, 85, 80].forEach(function (t) {
    var ti = (n.tIdx && (n.tIdx[t] || n.tIdx['t' + t])) || null;
    // ∅ no time-below figure for this threshold is not 0 % of the night below it
    if (!ti || ti.pct == null || !isFinite(ti.pct)) {
      html += '<div class="proj-factor pf-prog"><span>T' + t + ' &lt; ' + t + '%</span><span class="pf-val">not measured</span></div>';
      return;
    }
    // Adaptive width per threshold so the inline fill is visually informative
    var tScale = t >= 93 ? 5 : t >= 90 ? 20 : t >= 88 ? 40 : 100;
    var fillPct = Math.min(100, ti.pct * tScale);
    html +=
      '<div class="proj-factor pf-prog">' +
      '<div class="pf-bg" style="background:var(--text2);width:' +
      fillPct.toFixed(0) +
      '%"></div>' +
      '<span>T' +
      t +
      ' &lt; ' +
      t +
      '%</span>' +
      '<span class="pf-val pf-neutral">' +
      escHTML(ti.pct) +
      ' %</span>' +
      '</div>';
  });
  html += '</div></div>'; // close .proj-waterfall + T-Index .proj-card (keep .proj-grid open)

  // ── Sleep Stability Score — sits beside T-Index in the same grid ──
  if (n.stab && n.stab.components) {
    var st = n.stab,
      sc = st.components;
    var _stabGradeCls = stabGradeClass(st);
    html += '<div class="proj-card proj-' + _stabGradeCls + '">';
    html +=
      '<div class="proj-header">' +
      '<span class="cat-tag cat-slp">SL</span>' +
      '<span class="proj-title">' +
      evBadge('sleepStability') +
      'Sleep Stability Score</span>' +
      '<span class="proj-badge proj-' +
      _stabGradeCls +
      '">' +
      escHTML(st.grade || 'partial') +
      '</span>' +
      '</div>';
    html += '<div class="proj-main">' + '<div class="proj-value proj-val-' + _stabGradeCls + '">' + escHTML(st.score) + '</div>' + '<div class="proj-unit">/100</div>' + '</div>';
    html +=
      '<div class="proj-range">Composite of 6 components — higher = better' +
      (st.grade === null && st.wMeasured != null ? ' · only ' + Math.round(st.wMeasured * 100) + ' % of the scale was measured' : '') +
      '</div>';
    html += '<div class="proj-waterfall">';
    var _stabRows = [
      { label: 'SpO₂ Stability', v: sc.spo2Stab },
      { label: 'PB Windows', v: sc.pb },
      { label: 'Hypoxic Burden', v: sc.hypoxicBurden },
      { label: 'T95%', v: sc.t95 },
      { label: 'Motion', v: sc.motion },
      { label: 'HR Floor', v: sc.hrFloor }
    ];
    _stabRows.forEach(function (r) {
      if (r.v == null) {
        html += '<div class="proj-factor"><span>' + r.label + '</span><span class="pf-val pf-neutral">—</span></div>';
        return;
      }
      var rcls = _oxyAdult(r.v >= 80 ? 'ok' : r.v >= 60 ? 'warn' : 'bad');
      html +=
        '<div class="proj-factor pf-prog">' +
        '<div class="pf-bg ' +
        rcls +
        '" style="width:' +
        escHTML(r.v) +
        '%"></div>' +
        '<span>' +
        r.label +
        '</span>' +
        '<span class="pf-val">' +
        escHTML(r.v) +
        ' / 100</span>' +
        '</div>';
    });
    html += '<div class="proj-factor proj-total">' + '<span>Composite</span>' + '<span class="pf-val proj-val-' + _stabGradeCls + '">' + escHTML(st.score) + ' / 100</span>' + '</div>';
    html += '</div></div>'; // .proj-waterfall + .proj-card
  }

  html += '</div>'; // /.proj-grid
  html += '</div>'; // /.sec-section
  html += '<div class="sec-label">Desaturation · Pulse</div>';
  html +=
    '<div class="grid">' +
    (n.odi4 ? metric('ODI-4', nzv(n.odi4.rate), 'evt/hr · ' + nzv(n.odi4.count) + ' total' + (oxyStruckNote(n.odi4) ? ' · ' + oxyStruckNote(n.odi4) : ''), _oxyOdiSev(n.odi4, 'good')) : '') +
    // ODI-3 ungraded — no published band; see renderSmartSummary for the evidence. This site had shifted
    // ODI-4's ladder one notch; the other borrowed it unchanged. Neither was citable.
    (n.odi3 ? metric('ODI-3', nzv(n.odi3.rate), ['evt/hr', nzv(n.odi3.count) + ' total (ranges not established)'].concat(oxyFallsLeftOut(n.odi3)).join(' · '), '') : '') +
    metric('Mean HR', nzv(s.meanHr), 'bpm', '') +
    metric(
      'HR Range',
      s.minHr == null || s.maxHr == null ? '—' : s.minHr + '–' + s.maxHr,
      'bpm',
      // §∅ — the class needs BOTH ends: with one end absent the value is an em dash, and a warn
      // class on an em dash grades a range nobody measured.
      s.minHr == null || s.maxHr == null ? '' : s.maxHr > 95 ? 'warn' : '',
      undefined,
      undefined,
      // §🎫 — `HR Range` is a recording-fact label to the registry (`_META_DENY`), so it drew no disc
      // over two measured readings. It wears the disc of its ends, `minHr`/`maxHr`: both `measured`.
      'Max HR'
    ) +
    '</div>';

  var hrNote = oxyLimitNote(n, ['heartRate', 'hrv']);
  if (hrNote) html += '<p class="hrv-proxy-note">' + escHTML(hrNote) + '</p>';

  // HRV proxies — secondary tier (advanced mode)
  if (n.hrv) {
    var h = n.hrv;
    html += '<div class="sec-section" data-tier="secondary">';
    html += '<div class="sec-label">HRV · 1Hz proxy <span class="cite-note">(relative comparison only)</span></div>';
    html +=
      '<div class="grid">' +
      // ungraded: the section is already labelled "(relative comparison only)" — a relative measure with a
      // good/warn/bad ladder contradicts its own label, and this ladder disagreed with renderSmartSummary's
      /* DEEP-AUDIT-IV §3-RESULT — an ABSENT hrSdnn used to render `HR-Var SD 0.00 bpm`, a measured
         zero on a metric card where nothing was measured. Same fabricated-absence shape as the
         Recovery-index green light one bullet above it in that brief, and the same fix: require the
         measurement positively, show an em dash otherwise. Render-only ⇒ computeHash is unmoved. */
      metric('HR-Var SD', h.hrSdnn == null || !isFinite(h.hrSdnn) ? '—' : +h.hrSdnn.toFixed(2) + 'bpm', '1Hz SD (rel. only)', '') +
      metric('pNN3-equiv', nzv(h.pnn3, '%'), 'pairs ≥3bpm', '') +
      metric('HR Floor', nzv(h.hrFloor), 'bpm (p5)', '') +
      metric('HR Slope', nzv(h.hrSlope == null ? null : (h.hrSlope > 0 ? '+' : '') + h.hrSlope), 'bpm/hr', '') +
      metric('RSA proxy', h.rsaProxy != null ? h.rsaProxy : '—', 'SpO₂ SD/30s', '') +
      '</div>';
    html += '</div>'; // /.sec-section secondary
  }

  // Respiratory Rate — secondary tier (advanced mode)
  if (n.respRate && n.respRate.respRateBpm != null) {
    var rr = n.respRate;
    var _rb = rr.respRateBpm;
    var _rc = _rb >= 12 && _rb <= 20 ? 'good' : _rb >= 10 && _rb <= 22 ? 'warn' : 'bad';
    html += '<div class="sec-section" data-tier="secondary">';
    html += '<div class="sec-label">Respiratory Rate <span class="cite-note">(RSA spectral proxy)</span></div>';
    html +=
      '<div class="grid">' +
      metric('Breaths/min', _rb, _oxyAdult(rr.respRateLabel || '12–20 normal', 'RSA spectral proxy'), _rc) +
      metric('RSA Peak Freq', rr.rsaPeakFreq != null ? rr.rsaPeakFreq : '—', 'Hz · HF band', '') +
      metric('RSA Power', rr.rsaPeakPow != null ? rr.rsaPeakPow : '—', 'spectral peak', '') +
      '</div>';
    html += '</div>'; // /.sec-section secondary
  }

  // Spikes — core (always visible)
  html += '<div class="sec-label">HR Spikes <span class="sec-count-badge">' + (n.spikes ? n.spikes.length : '—') + '</span></div>';
  if (!n.spikes) {
    html +=
      '<div class="metric"><div class="m-label">' +
      (n.stats && n.stats.meanHr === null ? 'The pulse was not measured, so no spike count exists' : 'This export carries no HR spike data') +
      '</div></div>';
  } else if (!n.spikes.length) {
    html += '<div class="metric"><div class="m-label">No fast pulse rise counted</div></div>';
  } else if (!Array.isArray(n.spikes)) {
    html += '<div class="metric"><div class="m-label">' + n.spikes.length + ' HR spike(s) recorded — per-event detail unavailable in summary import</div></div>';
  } else {
    html += '<div class="spike-list">';
    (n.spikes || []).forEach(function (sp) {
      /* ∅ RG-1: a spike imported with no detail has no peak or baseline. The subtraction would print
         `null → null bpm · +0`; no rise means no bar width, no number and no badge. */
      var rise = sp.peak != null && sp.baseline != null ? sp.peak - sp.baseline : null,
        bw = rise == null ? 0 : Math.min(100, (rise / 60) * 100);
      html +=
        '<div class="spike-item">' +
        '<div class="spike-time">' +
        sp.time.substr(0, 8) +
        '</div>' +
        '<div class="spike-bar-wrap">' +
        '<div class="spike-lbl">' +
        _oxyBadgeById('hrSpikes') +
        nzv(sp.baseline) +
        ' → ' +
        nzv(sp.peak) +
        ' bpm · ' +
        (rise == null ? '—' : '+' + rise) +
        ' · ' +
        nzv(sp.duration, 's') +
        '</div>' +
        '<div class="spike-mini"><div class="spike-fill" style="width:' +
        bw +
        '%"></div></div>' +
        '</div>' +
        '<div>' +
        (rise == null ? '' : '<div class="spike-badge">+' + rise + '</div>') +
        '<div class="spike-spo2">SpO₂ ' +
        nzv(sp.spo2, '%') +
        '</div></div>' +
        '</div>';
    });
    html += '</div>';
    if (n.period && n.period.intervals) {
      html +=
        '<div class="metric info mt-sm">' +
        '<div class="m-label">' +
        evBadge('Periodicity pattern') +
        'Periodicity pattern</div>' +
        '<div class="m-val">' +
        n.period.pattern.replace(/_/g, ' ') +
        ' · avg ' +
        escHTML(n.period.avg) +
        'min</div>' +
        '<div class="m-unit">spread ' +
        escHTML(n.period.spread) +
        'min · intervals: ' +
        n.period.intervals.join(', ') +
        'min</div>' +
        '</div>';
    }
  }

  // Oscillations — core (always visible)
  html += '<div class="sec-label">Periodic Breathing</div>';
  if (!n.osc || n.osc.episodeCount == null) {
    // ∅ no oscillation computation is not a clear night — say it was not measured, with no verdict colour
    html += '<div class="metric"><div class="m-label">' + evBadge('SpO₂ oscillation index') + 'SpO₂ oscillation index</div><div class="m-val">—</div><div class="m-unit">not measured</div></div>';
  } else if (!n.osc.episodeCount) {
    html +=
      '<div class="metric"><div class="m-label">' +
      evBadge('SpO₂ oscillation index') +
      'SpO₂ oscillation index</div><div class="m-val">' +
      'No window flagged' +
      '</div><div class="m-unit">5-minute windows with no overlap</div></div>';
  } else {
    html +=
      '<div class="grid">' +
      metric('Flagged Windows', n.osc.episodeCount, '5-min non-overlapping', n.osc.episodeCount >= 4 ? 'warn' : '') +
      metric('Peak Crossings', n.osc.peakCrossings != null ? n.osc.peakCrossings : '—', 'worst window', n.osc.peakCrossings > 12 ? 'warn' : '') +
      '</div>';
    if (n.osc.first)
      html +=
        '<div class="metric mt-sm"><div class="m-label">' +
        evBadge('Episode range') +
        'Episode range</div><div class="m-val t-caption">' +
        n.osc.first.substr(0, 8) +
        ' → ' +
        n.osc.last.substr(0, 8) +
        '</div></div>';
  }

  // ── Motion Profile — secondary tier (advanced mode) ─────────────
  html += '<div class="sec-section" data-tier="secondary">';
  html += '<div class="sec-label">Movement Profile</div>';
  if (n.motion) {
    var mp = n.motion;
    html +=
      '<div class="grid">' +
      /* §∅ — THE PRODUCER ALREADY EMITTED NULL AND THIS CONSUMER NEVER MIGRATED. oxydex-dsp.js:2796
         sets `stats.motionPct = null` deliberately when the motion column is condemned as stuck or
         absent, and records WHICH fault in `stats.motionColumnAbsent`. Here that null was string-
         concatenated into `null%` and then graded: `null < 0.5` is TRUE, so a night whose motion
         channel was condemned rendered "null%" badged **good** — the fault reported as its own
         absence of fault. `_oxyFmt`/`_oxySev` in oxydex-fusion.js already do the right thing with
         null (— and no severity class), so this site was the odd one out, not the rule.
         The sub-label NAMES the fault rather than borrowing "of recording", because §∅ requires a
         refusal to state the real reason — and it gives `motionColumnAbsent` its first consumer:
         the DSP has been distinguishing "no accelerometer on this device" from "the writer emitted
         a stuck column" and nothing has ever read it. */
      (function () {
        var mp = n.stats ? n.stats.motionPct : null;
        if (mp == null) {
          var why = !n.stats ? 'of recording' : n.stats.motionColumnAbsent ? 'no motion column in this file' : 'motion column condemned as stuck';
          return metric('Motion %', '—', why, '');
        }
        return metric('Motion %', mp + '%', 'of recording', '');
      })() +
      metric('Restless Windows', mp.restlessWindows, oxyRestlessOf(mp), '') +
      (mp.arousalIndex == null ? metric('Arousal Index', '—', 'no motion cell read', '') : metric('Arousal Index', mp.arousalIndex + '%', 'restless blocks', '')) +
      '</div>';
    html += '<div class="sec-label sec-label-xs">30-min Motion Heatmap (darker = more movement)</div>';
    html += '<div class="motion-heatmap-grid">';
    if (mp.windows && mp.windows.length)
      mp.windows.forEach(function (w) {
        /* ∅ Tern #25706 F1: an unread window has no share, so it takes no colour of the ramp —
           intensity 0 is the colour of a STILL window. It draws hollow, and the title names it. */
        var bg;
        if (w.motionPct == null) bg = 'transparent;border:1px dashed var(--text3)';
        else {
          var intensity = Math.min(1, w.motionPct / 5.0);
          bg = 'rgb(' + Math.round(79 + intensity * 176) + ',' + Math.round(148 - intensity * 80) + ',' + Math.round(91 - intensity * 60) + ')';
        }
        html +=
          '<div title="' +
          escHTML(w.start) +
          ': ' +
          (w.motionPct == null ? '— no motion cell read' : escHTML(w.motionPct) + '% motion') +
          '" style="width:22px;height:18px;border-radius:3px;background:' +
          bg +
          ';cursor:default;font-size:8px;display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,0.8)">' +
          escHTML(w.start.substr(0, 2)) +
          '</div>';
      });
    html += '</div>';
  }
  html += '</div>'; // /.sec-section secondary

  // ── Hypoxic Burden — secondary tier ────────────────────────────
  html += '<div class="sec-section" data-tier="secondary">';
  html += '<div class="sec-label">Hypoxic Burden</div>';
  if (n.hb) {
    html += '<div class="grid">' + metric('Total Burden', n.hb.total, '%-min below 94%', 'neutral') + metric('Burden Rate', n.hb.rate, '%-min/hr', 'neutral') + '</div>';
    html +=
      '<div class="metric mt-xs cite-note">Hypoxic burden (AUC below SpO₂ 94%) captures sustained mild desaturation more sensitively than ODI. No published band exists for this fixed-line area, so it carries no colour.</div>';
  }
  html += '</div>'; // /.sec-section secondary

  // Sleep Stability Score now rendered beside T-Index (paired grid above).

  // Flags — core
  html += '<div class="sec-label">Flags</div>';
  html +=
    '<div class="flags-wrap">' +
    (n.flags || [])
      .map(function (f) {
        // Both are carried verbatim from user JSON in review mode: f.sev reaches a class ATTRIBUTE
        // (a quote closes it) and f.code an element body (an angle bracket opens a tag).
        return '<span class="fpill ' + escHTML(f.sev) + '">' + escHTML(f.code) + '</span>';
      })
      .join('') +
    '</div>';

  html += idx === 0 ? '' : renderResearchMetrics(n);
  return html;
}

// ── renderResearchMetrics: a complete, auto-generated dump of every
//    extended metric computed in processNight that is not already shown in a
//    dedicated panel. Research tier only. Keys are read live from each object
//    so field names can never drift out of sync with the compute functions.
function renderResearchMetrics(n) {
  if (!n) return '';
  var GROUPS = [
    [
      'SpO₂ — Extended Signal',
      [
        'spo2Drift',
        'odi2',
        'odiMeanBl',
        'odi1',
        'spo2Over',
        'spo2Ac1',
        'spo2Shape',
        'spo2Pct',
        'condSpo2',
        't88t85',
        'ct94',
        'slopes',
        'desatAsym',
        'nadirTrend',
        'iei',
        'recovCV',
        'spo2NadirT',
        'spo2Ceil',
        'odri',
        'o2hrEff',
        'hypLoad',
        'hypDose',
        'oxyCrash'
      ]
    ],
    ['Heart Rate / HRV — Extended', ['hrFreq', 'respRate', 'hrAsym', 'hrQuart', 'hrCV', 'circHR', 'hrEnt', 'poincare', 'rmssdArc', 'hrNadirT', 'hrnDip', 'ssi', 'dfa', 'hrFlat', 'spo2HRLag']],
    ['HR Spike Kinematics', ['spkDecay', 'spkUnder', 'spkRise', 'spk50Rec']],
    ['Periodic Breathing & Pattern Probability', ['pbMet', 'fft', 'spo2Ent', 'patScore']],
    ['Sleep Architecture — Extended', ['stageProxy', 'lcsp', 'recIdx', 'breathI', 'rolling']],
    ['Derived Indices & Recording QA', ['mos', 'ahiEst', 'extras', 'dataGaps']]
  ];
  function prettify(k) {
    return k
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, function (c) {
        return c.toUpperCase();
      })
      .replace(/\bSpo2\b/g, 'SpO₂')
      .replace(/\bHr\b/g, 'HR')
      .replace(/\bHrv\b/g, 'HRV')
      .replace(/\bOdi\b/g, 'ODI')
      .replace(/\bAhi\b/g, 'AHI');
  }
  /* A READER TABLE IS NOT A JSON DUMP (residue 2026-11-11). Same defect and same cure as
     `oxydex-fusion.js` `_oxyFlatObj`: a threshold-keyed map of scalars printed its braces and quotes
     into a cell. This copy also joined a WHOLE array with no bound, where the fusion copy takes the
     first twelve, so one long series could fill the cell before the length cut saw it. */
  function _oxyRndFlatObj(o) {
    var keys = Object.keys(o),
      out = [];
    for (var i = 0; i < keys.length; i++) {
      var v = o[keys[i]];
      if (v == null || v === '') continue;
      if (typeof v === 'object') return JSON.stringify(o);
      out.push(keys[i] + ' ' + v);
    }
    return out.length ? out.join(' · ') : '—';
  }
  var body = '';
  GROUPS.forEach(function (g) {
    var rows = '',
      shown = 0;
    g[1].forEach(function (key) {
      var obj = n[key];
      if (obj == null || typeof obj !== 'object') return;
      Object.keys(obj).forEach(function (f) {
        var v = obj[f];
        if (v == null || v === '') return;
        if (typeof v === 'object') {
          try {
            v = Array.isArray(v) ? v.slice(0, 12).join(' / ') : _oxyRndFlatObj(v);
          } catch {
            return;
          }
          if (v.length > 80) v = v.slice(0, 77) + '…';
        }
        // Truncate long strings — use data-tip for full text
        var vDisplay = v,
          vTip = '';
        if (typeof v === 'string' && v.length > 48) {
          vDisplay = v.slice(0, 45) + '…';
          vTip = ' title="' + v.replace(/"/g, '&quot;') + '"';
        }
        if (typeof v === 'number' && !isFinite(v)) return;
        // Color coding: zero=muted, negative=amber (notable), positive=blue (default)
        var cls = '';
        if (typeof v === 'number') {
          cls = v === 0 ? 'zero' : v < 0 ? 'warn' : '';
        } else if (typeof v === 'string') {
          // String labels: smaller font to prevent overflow, classify by keyword
          /* A WORD IS NOT A VERDICT (residue 2026-11-11) — the `oxydex-fusion.js` defect in its
             second copy: `No significant difference` matched `significant` and painted a null
             result red. A negation withholds the severe class only. */
          cls = 'lbl';
          var _negLbl = /\b(?:no|not|never|without|insufficient|non)\b/i.test(v);
          if (!_negLbl && /\b(high|severe|abrupt|worsening|critical|significant|leptokurtic)\b/i.test(v)) cls = 'bad lbl';
          else if (/\b(low|normal|stable|mild|none|occasional|regular|symmetric|platykurtic)\b/i.test(v)) cls = 'good lbl';
          else if (/\b(moderate|elevated|variable|mixed|early|blunted)\b/i.test(v)) cls = 'warn lbl';
        }
        if (key === 'stageProxy' && /^nremDeep/.test(f)) rows += metric(prettify(f), '—', 'not shown: this app gives no count of deep sleep', '', 'research', '');
        else rows += metric(prettify(f), vDisplay, prettify(key), cls, 'research', vTip);
        shown++;
      });
    });
    if (shown) body += '<div class="sec-label">' + g[0] + ' <span class="sec-count-badge">' + shown + '</span></div>' + '<div class="grid">' + rows + '</div>';
  });
  if (!body) return '';
  return (
    '<div class="research-accordion sec-section" data-tier="research">' +
    '<div class="research-accordion-header" data-act="toggleResearchAccordion">' +
    '<span>\uD83D\uDCCB Full Metrics Table</span>' +
    '<span class="research-accordion-header-line"></span>' +
    '<span class="research-accordion-chevron">▼</span></div>' +
    '<div class="research-accordion-body">' +
    (typeof buildFullMetricsTable === 'function' ? buildFullMetricsTable(n) : body) +
    '</div></div>'
  );
}

/* §∅ RENDER HELPERS — absence must reach the eye as absence, never as a verdict.
   `cv()` already returns "—" for a null VALUE. What it cannot do is stop the CARD being handed a
   severity class computed separately from the same null, and JS coercion makes that silently wrong in
   BOTH directions: `null >= 90` is false so Min SpO₂ reads **bad**, while `null < 5` is true so T95,
   T90, Mean HR and Max HR all read **good** — a night nobody measured, displayed as a healthy one.
   The flattering direction is the dangerous one and is the same failure as `maxSpo2 || 100`.

   `nzv` guards the VALUE (string concatenation on null yields the literal "null%"), `sev` guards the
   CLASS. Both are deliberately tiny and take the raw value, so a reader can see at each call site
   which quantity is being tested for absence. */
function nzv(v, suffix) {
  return v == null ? '—' : v + (suffix || '');
}
/* The one ODI-4 value of the hero, the sidebar badge and the phone header. An index that is not a
   finite number is absent. A measured 0 stays 0. */
function _oxyHeadOdi(night) {
  var r = night && night.odi4 ? night.odi4.rate : null;
  return typeof r === 'number' && isFinite(r) ? r : null;
}
function _oxyOdiSev(odi, good) {
  var b = _oxyAdult(_oxyOdiShownBand(odi));
  return b === 'good' ? good : b || '';
}
function sev(v, fn) {
  return v == null ? '' : _oxyAdult(fn(v)); // '' → ssKPI/metric fall back to their neutral class
}
function metric(label, value, unit, cls, tier, extraAttr, badgeLabel) {
  /* ∅ RG-1: a refused value prints the em-dash and the coverage word, never `null min` under a disc. */
  if (value == null) {
    value = '—';
    unit = 'not measured';
  }
  cls = _oxyAdult(cls);
  var tc = tier || 'primary';
  var wc = tc === 'hero' ? 'metric-hero' : tc === 'secondary' ? 'metric-secondary' : tc === 'research' ? 'metric-research' : 'metric-primary';
  return (
    '<div class="metric ' +
    wc +
    ' ' +
    (cls || '') +
    '" data-tier="' +
    tc +
    '">' +
    '<div class="m-label">' +
    evBadge(badgeLabel || label) +
    escHTML(label) +
    '</div>' +
    '<div class="m-val ' +
    (cls || '') +
    '"' +
    (extraAttr || '') +
    '>' +
    escHTML(value) +
    '</div>' +
    '<div class="m-unit">' +
    escHTML(unit) +
    '</div>' +
    '</div>'
  );
}
// Three-color status helper
function stsCls(sev) {
  if (!_oxyAdult(true)) return 'neu';
  if (sev === 'g' || sev === 'good' || sev === 'ok') return 'ok';
  if (sev === 'w' || sev === 'warn') return 'warn';
  if (sev === 'r' || sev === 'bad') return 'bad';
  return 'neu';
}

// ESM-MIGRATION deep-3: render is now an ES module — publish the cross-file surface
// (oxydex-dsp/fusion/profile's renderAll reach-in, fusion's evBadge calls, the app/data-act
// GC + detail/night controls). Bare cross-file reads resolve through window at call time.
Object.assign(window, {
  renderAll,
  axisRoom,
  evBadge,
  setGCWindow,
  setGCSmooth,
  toggleDetail,
  jumpToNight,
  metric,
  spikeTimeline, // §∅ render-harness: the desaturation dot layer
  oxySpo2NightCV // §RN render-harness: testable SpO₂ night-CV
});
// FOLLOWUPS-II item 3: inject render's UI hook into the DSP (it no longer reaches it as a bare global).
if (window.OxyDex && window.OxyDex.setHooks) window.OxyDex.setHooks({ renderAll });
