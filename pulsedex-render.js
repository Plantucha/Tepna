/* ════ PulseDex · Render (pulsedex-render.js) ────────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   DOM/SVG builders: context banner, night-trend graphs, KPI strip, ANS bars,
   the full metrics table, the canonical Welltory-format table, and the live
   reRender() used when profile edits change derivations. Declarations only.
   ES module (ESM-MIGRATION deep-3; matches pulsedex-overview.js convention): top-level
   declarations are module-scoped, so the cross-file surface (render* / reRender / evBadge /
   WT_COLS …) is published to window in the block at the end of this file — the classic-style
   consumers (pulsedex-overview / -app) read them as bare globals at call time.
   No external libraries. ════════════════════════════════════════════════════ */
// ESM-MIGRATION Phase 4: explicit DSP-helper imports — destructured from the namespace's
// _bare surface (the app shell sets __DEX_NAMESPACED__, so the bare-global spray no longer
// runs on this page; every DSP helper this module uses is named here, import-style).
const { fmtClock, vo2Adj, altitudeVO2, pdTrendSeries, pdMedianShare, triIdxGrade, pdCutNote } = window.PulseDex._bare;

// ── evidence badge hook (System-Cohesion) — resolves a badge from a rendered
// label via PulseRegistry (pulsedex-registry.js). Zero-touch; safe no-op if the
// registry is unloaded. Global so overview/app can call it too.
/* ∅ A SILENT NO-OP DRAWS AN UNGRADED NUMBER (BD-1, board finding 314). An absent engine and a
   throwing one both answered '', which every caller reads as "no disc belongs on this one" — the
   answer the registry gives a separator. Each of those two states names itself now, in the form
   `integrator-render.js:1511` uses for a slot that carries no disc. A '' that the registry itself
   returns still means what it always meant. */
function _pdEvWords(why) {
  return '<span class="ev-none" title="' + why + '">tier not stated</span>';
}
function evBadge(label, fallback) {
  if (!window.PulseRegistry || !window.MetricRegistry) return _pdEvWords('The evidence engine did not load, so this number carries no tier.');
  try {
    return window.PulseRegistry.badgeForLabel(label, fallback !== false) || '';
  } catch {
    return _pdEvWords('The evidence engine could not resolve this label, so the number carries no tier.');
  }
}

/* M18 (qwen lead triage) — A BADGE WITH AN EXPLICIT TIER, for a number whose label is prose rather
   than a registry metric. `evBadge` resolves a rendered LABEL through the registry; the context
   banner has no labels to resolve — it writes sentences. OxyDex solves the same problem with
   `_ntBadge`, so this is that helper under this node's name: the caller states the tier and the
   cite, and the engine draws the disc, so no surface hardcodes disc CSS. */
function tierBadge(tier, cite) {
  try {
    if (window.MetricRegistry) return window.MetricRegistry.badge(tier, cite || '');
  } catch {
    /* fall through to the words below — a throwing engine is an absent one */
  }
  return _pdEvWords('The evidence engine did not load, so this number carries no tier.');
}

/* SNS/PSNS are NULL when HF = 0 (DEEP-AUDIT-III-FOLLOWUPS §1.3, decided 2026-07-28 — the DSP no longer
   invents a denominator). An absent score must READ as absent: `Math.min(100, null)` is 0, so the old
   markup drew a confident empty bar and printed the word "null" beside it — the two failure modes a null
   exists to prevent. Bar collapses to zero width, value reads "—".
   MODULE SCOPE, not inside renderANS: renderTable needs them too, and declaring them in one function
   while using them in another is a ReferenceError at render time — browser-gates caught exactly that. */
const _ansTxt = (v) => (v == null ? '—' : v);
/* The total is the exact sum of the three bands, so it can carry floating-point dust. Seven figures
   drop the dust and keep each figure that a band states. */
const _tpTxt = (v) => (typeof v === 'number' && isFinite(v) ? +v.toPrecision(7) : v);
const _ansPct = (v) => (v == null ? 0 : Math.min(100, v));
/* 179 S2 — A BAND THE SPECTRUM REFUSED PRINTS AN EM-DASH, NEVER THE WORD "null". The card
   interpolated `r.hf` straight into the template, so a refused spectrum wrote `null` beside a bar
   of width NaN. `_ansTxt` already prints the dash for the two bars above it. */
const _bandPct = (v, tp) => (v == null || !(tp > 0) ? 0 : Math.min(100, (v / tp) * 100));
/* 198 S3 — A VLF BAND SAYS WHAT IT WAS DRAWN OVER WHEN NO CYCLE IN IT RESOLVES. The grid's
   slowest bin sits at 0.003 Hz, whose one cycle runs 333 s, and every bin under 0.04 Hz sums into
   VLF. A shorter span therefore publishes a VLF band that no cycle inside it can resolve, and the
   reader held no number that told it apart from a resolved one. The note annotates and refuses
   nothing, as the owner ruling of 2026-09-17 asks for reduced coverage. */
const VLF_RESOLVE_SEC = 333;
const _vlfSpanNote = (r) =>
  r.vlf != null && r.specSpanSec != null && r.specSpanSec < VLF_RESOLVE_SEC ? ' \u2014 drawn over ' + r.specSpanSec + ' s, under the ' + VLF_RESOLVE_SEC + ' s one cycle of the slowest bin' : '';

/* ── WHY A WHOLE-RECORD FIGURE IS ABSENT (D17, owner 2026-11-06) ──────────────────────────────
   `renderKpiGridPx` prints an em-dash for a refused figure, and an em-dash is the same glyph for a clock
   seam, a short reading and an absent input. The record already carries the reason: the drop road
   writes `hrvReason` and the comment beside it in `pulsedex-app.js` calls an unexplained absence
   "only half of the refusal". No surface read that key, so the reader got the half.

   THREE STATES, NEVER TWO, and the node's own token in every one of them.
   - A refusal names `hrvReason`, which is what `pdSeamVerdict` decided, never a reason this layer
     picked.
   - A sidecar the box wrote and this node could not decide states UNKNOWN, under the owner's
     2026-11-05 ruling that an unexamined channel is not a seam-free one.
   - `no-seam-sidecar` stays OUT of the banner. A hand-dropped RR file carries no sidecar at all, so
     that token would print on nearly every reading and teach the reader to skip the line; the export
     states it for a consumer that needs it. A MEASURED zero stays silent too, for the same reason.
   Decision mine under CLAUDE.md §7, posted to the board. */
function seamContextNote(r) {
  if (!r) return '';
  /* A3 and A9 (Tern batch 69) — ONE BANNER, ONE LINE PER REFUSAL. A record can carry a clock seam
     AND a stretch with no dispersion, so the two lines are independent and both print. The parts
     join in a fixed order, and the UNKNOWN-sidecar line keeps its old precedence: it prints only
     when no refusal already explains the em-dashes below. */
  const parts = [];
  // The words of the cards. With no card file loaded, the code stands as it is.
  const words = (c) => (typeof pxWhy === 'function' ? pxWhy(c) : escapeHTML(String(c)));
  if (r.hrvReason) {
    /* THE SENTENCE MUST MATCH THE TOKEN (PU-1). `PD_REFUSAL` holds one entry for each reason. */
    const _ref = pdRefusalWhy(r.hrvReason);
    parts.push(_ref.glyph + ' <b>No whole-record HRV</b>: ' + words(r.hrvReason) + '. The figures that read “—” are absent for that reason, not low. ' + _ref.why);
    /* A3 — THE REFUSAL COVERS THE RESEARCH ROWS, AND THE BANNER NAMES THE ONES THAT SURVIVE. The
       fragmentation indices, the two PRSA capacities and the triangular index integrate over the
       whole refused series, so they refuse with it. DFA α1 and SampEn read the representative 5-min
       window, which the window pass published, so they stay — and when no window was adopted the
       representative window IS the whole record and they refuse too. */
    if (r.researchReason)
      parts.push(
        'The fragmentation indices, the two PRSA capacities, the triangular index, AMo50 and MxDMn read the whole series, so they refuse with it. ' +
          (r.repSurvives
            ? 'DFA α1 and SampEn stay, and so does the Baevsky SI: they read the representative 5-min window, which the window pass published.' +
              (r.hrvReason === 'ectopic-run' ? '' : ' SDANN, the SDNN index, the breathing rate and the periodic-breathing index read every window, so they refuse.')
            : 'DFA α1 and SampEn refuse too, and so does the Baevsky SI, because ' +
              (r.repReason === 'zero-variance' ? 'every interval in the stretch they read is the same number.' : 'no 5-min window was adopted and the representative window IS the whole record.'))
      );
  }
  /* PR-3 — a record can stand while the one window that these rows read is constant. */
  if (!r.researchReason && r.repReason === 'zero-variance') parts.push('∅ DFA α1, DFA α2, SampEn and the Baevsky SI refuse. Every interval in the representative 5-min window is the same number.');
  /* MSX-32 — REDUCED COVERAGE ANNOTATES. The figures publish over the beats outside the runs, and the line
     states how many beats they did not read. */
  if (!r.hrvReason && r.beatsExcluded > 0 && r.ectopicRuns) {
    const _er = r.ectopicRuns;
    parts.push(
      '∅ <b>' +
        evBadge('Beats left out') +
        r.beatsExcluded +
        ' beat' +
        (r.beatsExcluded === 1 ? '' : 's') +
        ' left out of the whole-record HRV</b> (' +
        _er.runSharePct +
        ' %). The cleaner could not correct ' +
        (_er.runs === 1 ? '1 run' : _er.runs + ' runs') +
        ' of flagged beats, so the figures read the other beats.' +
        (r.freqReason ? ' The spectrum, DFA and SampEn need one unbroken stretch, so they show no value: ' + words(r.freqReason) + '.' : '')
    );
  }
  /* The beat pairs beside an early beat: above one half the figures refuse, and below it the count stands here. */
  if (!r.hrvReason && r.diffsPremature > 0) {
    const n = evBadge('Beat pairs left out') + r.diffsPremature.toLocaleString('en-US') + ' of ' + (r.diffsKept + r.diffsPremature).toLocaleString('en-US') + ' beat pairs';
    parts.push(
      r.diffReason
        ? '∅ <b>No whole-record rMSSD: the rhythm is too irregular</b>. An early beat stands beside ' +
            n +
            '. ' +
            (r.longRec && r.dispRm != null
              ? 'So the whole-record rMSSD, pNN50, SD1 and SD2 show no value. The medians stay: they read only the 5-min windows at or below the same limit' +
                pdMedianShare(r).replace(' · ', ': ') +
                '.'
              : 'So rMSSD, pNN50, SD1, SD2 and the coherence estimate show no value.') +
            ' SDNN and the spectrum read each beat, so they stay, and the early beats are in them.'
        : '∅ ' + n + ' stand beside an early beat, so rMSSD and pNN50 do not read them.'
    );
  }
  /* A9 — a measured zero, named. The scale's endpoint is not a reading about the heart. */
  if (r.scoreReason)
    parts.push(
      '∅ <b>The coherence estimate refused</b>: ' +
        words(r.scoreReason) +
        '. The series holds no dispersion, and this estimate reads the end of its own scale there, 0. The variability rows keep the measured zero, which is a real answer about a real series.'
    );
  const st = r.seamState;
  if (!parts.length && st && (st.seams === null || st.seams === undefined) && st.reason && st.reason !== 'no-seam-sidecar') {
    parts.push(
      '⏱ The recorded-seam channel reads <b>UNKNOWN</b> — <code>' +
        escapeHTML(String(st.reason)) +
        (st.reason === 'seam-sidecar-unreadable'
          ? '</code>. A seam sidecar came with this stream and this reading could not read it: the file has no parameter line, no column header, no final line and no data row. An unexamined channel is not a clean one.'
          : '</code>. The box wrote a seam sidecar for this stream and this reading could not place it, so an unexamined channel is not a clean one.')
    );
  }
  return parts.join(' ');
}

// ─── RENDER CONTEXT BANNER ────────────────────────────────────────────────────
function renderContext(r) {
  const el = document.getElementById('ctxBanner');
  let note = '';
  if (r.mode === 'exercise') note = '⚠ Non-stationary recording — time- and frequency-domain averages are unreliable here; watch the trajectory, not the mean.';
  else if (pdShortReading(r))
    note =
      '⚠ Short reading — the published norms are stated for 5-min records, so no row carries a grade except the duration, the coverage, the artifact load and the rate. SDNN, rMSSD, pNN50, the Poincaré pair (SD1/SD2), VLF, DFA α1, SampEn and every estimate score need ≥5 min; each one names the gate in its note.';
  else if (r.longRec) note = 'Per-window medians are the representative "daily" value; whole-night figures are shown too and feed the long-recording indices (SDANN, SDNN-index).';
  // ── altitude caveats ──
  /* M18 — THE BANNER SURFACES NUMBERS, SO THE BANNER CARRIES BADGES. The elevation and the
     correction factor read as part of a sentence, and prose is not a grade: a reader cannot tell
     from "VO₂max is altitude-corrected (×0.996)" whether that factor is a measurement of this
     person or a population relationship applied to one profile. It is the second. The two tiers
     differ and each number takes its own, as the registry's own `vo2gt` note rules it:
     entered-ness is not a tier, PROVENANCE is.
       elevation  `measured`  — the profile states it, the same shape as the entered laboratory
                               VO₂max that pulsedex-registry.js grades `measured`.
       ×factor    `heuristic` — the published ~1 %-per-300 m relationship above 1500 m, applied to
                               one profile, and it multiplies the `heuristic` VO₂ estimate. */
  const elevBadge = tierBadge('measured', 'Elevation as the profile states it — entered by the user, not measured by PulseDex');
  const factorBadge = tierBadge(
    'heuristic',
    'Altitude VO₂max correction: aerobic capacity falls about 1 % per 300 m above 1500 m (Buskirk; Wehrlin & Hallén 2006). A population relationship applied to one profile, and the published factor is the one that multiplies.'
  );
  let alt = '';
  if (r.elev != null && r.elev >= 2500) {
    alt =
      '🏔 <b>High altitude (' +
      elevBadge +
      r.elev.toLocaleString() +
      ' m).</b> The HRV reference ranges are <b>sea-level norms</b> — chronic hypoxia legitimately lowers HRV, raises HR and shifts LF/HF sympathetic, so red flags here may be adaptive, not pathological. VO₂max is altitude-corrected (' +
      factorBadge +
      '×' +
      r.altFactor +
      ').';
  } else if (r.elev != null && r.elev > 1500) {
    alt = '⛰ <b>Moderate altitude (' + elevBadge + r.elev.toLocaleString() + ' m).</b> VO₂max altitude-corrected (' + factorBadge + '×' + r.altFactor + '); HRV norms still broadly apply.';
  }
  let pbNote = '';
  if (r.pb && r.pb.strong) {
    pbNote =
      '🌬 <b>Periodic-breathing signature detected</b> (low-freq HR cycling, PB index ' +
      /* The same defect in the same banner. The grade is `pbIndex`'s, the OxyDex sibling that is also
         an INDEX: that entry reads `experimental`, and so does `periodicBreathing`, because each one
         is a derived signature with no airflow channel. OxyDex's `pbEpisodes` reads `emerging`, but
         that is a count of detected episodes, and a ratio of band power cannot hold a higher grade
         than the rate it is drawn from (kestrel, board #8883, over oxydex-registry.js on main). */
      tierBadge(
        'experimental',
        'Periodic-breathing index — PulseDex detector on low-frequency heart-rate cycling alone. There is no airflow, effort or oximetry channel in this recording, and no scorer scored it. The grade follows OxyDex pbIndex.'
      ) +
      r.pb.frac +
      '). Common at altitude — it inflates VLF/LF and confounds LF/HF, Resp Rate and the SNS/PSNS split. Treat spectral & composite metrics with caution.';
  }
  const notes = [note, alt, pbNote, seamContextNote(r)]
    .filter(Boolean)
    .map((n) => `<div class="ctx-note">${n}</div>`)
    .join('');
  el.innerHTML = `<div class="ctx-main">
      <div><div class="ctx-mode">${escapeHTML(r.modeLabel)}</div><div class="ctx-why">${escapeHTML(String(r.modeWhy))}${r.overridden ? ' · <span style="color:var(--blue);font-weight:700">manual override</span>' : ''}</div></div>
      <div class="ctx-conf">${r.overridden ? 'OVERRIDE' : 'auto'}</div>
    </div>${notes}`;
  el.style.display = 'block';
}

/* ONE TABLE FOR EACH SURFACE THAT EXPLAINS A REFUSAL (PR-2, Tern #25722): the live banner, the note of a
   reloaded export and the title beside a dash. Each held its own words, so `zero-variance` and
   `record-discontinuous` blamed a clock seam on a reloaded card. A reason is a key here, and a leg reads
   the reasons of `pulsedex-dsp.js` and asks for each of them. `clock-gap` is a token of older exports. */
const PD_REFUSAL = {
  'clock-seam': { glyph: '⏱', why: 'A record carrying a clock seam is not one continuous stretch of signal, so an average over it would span two.' },
  'clock-gap': { glyph: '⏱', why: 'A record carrying a clock gap is not one continuous stretch of signal, so an average over it would span two.' },
  'record-discontinuous': { glyph: '⏱', why: 'A long hole in the beats splits this record, so it is not one continuous stretch of signal and an average over it would span two.' },
  'ectopic-run': {
    glyph: '∅',
    why: 'Runs of flagged beats that the cleaner could not correct hold too much of the record, so an average over the rest would still read them as real variability.'
  },
  'irregular-rhythm': {
    glyph: '∅',
    why: 'Early beats stand beside more than half of the beat pairs, so the rhythm is too irregular for rMSSD.'
  },
  'premature-beats': { glyph: '∅', why: 'Each beat pair stands beside an early beat, so no pair is left for rMSSD to read.' },
  'zero-variance': {
    glyph: '∅',
    why: 'Every interval in this reading is the same number, so the record carries no beat-to-beat variability to summarise, and a 0 would read as a measurement of a heart rather than of the file.'
  }
};
/* A reason with no entry keeps the neutral glyph and gets no cause. */
function pdRefusalWhy(reason) {
  const k = String(reason);
  return Object.prototype.hasOwnProperty.call(PD_REFUSAL, k) ? PD_REFUSAL[k] : { glyph: '∅', why: 'No sentence here explains that reason.' };
}

// ─── RENDER NIGHT-TREND GRAPHS ─────────────────────────────────────────────────
const PX_PAIR_ROWS = ['rMSSD', 'pNN50', 'NN50', 'SD1', 'SD2', 'SD1/SD2', 'Ellipse Area', 'ln(rMSSD)', 'Coherence', 'PNS Effic', 'SNS/PSNS over pNN50'];
/* The window count of the trend caption. With no refused window it reads "36 × 5-min windows", the
   text it always had. With one it reads "34 of 36 × 5-min windows · 2 refused (1 clock-seam,
   1 ectopic-run)", so a reader sees that the line has gaps and why. */
function pdTrendCaption(tr) {
  const irr = tr.tooIrregular || 0, // absence-ok: a tally of windows
    other = tr.noRmssd - irr;
  const bare = (irr ? ' · ' + irr + ' too irregular for rMSSD' : '') + (other > 0 ? ' · ' + other + ' with no rMSSD' : '');
  if (!tr.refused) return tr.published + ' × 5-min windows' + bare;
  const why = Object.keys(tr.byReason)
    .map((k) => tr.byReason[k] + ' ' + escapeHTML(k))
    .join(', ');
  return tr.published + ' of ' + tr.total + ' × 5-min windows · ' + tr.refused + ' refused (' + why + ')' + bare;
}

/** The same caption in the words of the summary. For the page only: the CSV row keeps the text above. */
function pdCaptionWords(text) {
  if (typeof pxLeft !== 'function') return text;
  return text.replace(/(\d+) refused \(([^)]*)\)/, (_, n, why) => {
    const each = why.split(', ').map((w) => w.replace(/^(\d+) (.*)$/, (_w, k, code) => k + ' with ' + pxLeft(code)));
    return n + ' with no values: ' + each.join(', ');
  });
}

function renderGraphs(r) {
  renderNightTrend(r);
  if (window.PulseLook) window.PulseLook.draw(r); // the charts of each page, over the finished result
}
function renderNightTrend(r) {
  const wrap = document.getElementById('graphWrap'),
    sl = document.getElementById('slGraph');
  if (!r.windows || r.windows.length < 3) {
    wrap.classList.remove('show');
    wrap.innerHTML = '';
    sl.style.display = 'none';
    return;
  }
  /* A4: a refused window stays on the axis as a point with no value, so the line breaks there, and
     the caption states the published windows against all of them and names each refusal. */
  const tr = pdTrendSeries(r);
  const plot = (id, title, label, foot) => `<div class="card"><div class="card-h">${title} ${evBadge(label)}</div><div id="${id}"></div>${foot}</div>`;
  /* `pulsedex-look-render.js` draws the four charts into these cards. */
  const html = `<p class="tl-foot px-key"><span><i class="tl-hatch key"></i>no value</span><span>Dashed line: the middle value of the windows. One value for each 5 minutes.</span></p>
    <div class="px-g2">
    ${plot('pxRm', 'rMSSD in ms, each 5 minutes', 'rMSSD', `<p class="tl-foot"><span class="gc-sub">median ${r.dispRm == null ? '—' : `${r.dispRm} ms`} · ${pdCaptionWords(pdTrendCaption(tr))}</span></p>`)}
    ${plot('pxHr', 'Heart rate in bpm, each 5 minutes', 'Mean HR', '')}
    ${plot('pxSd', 'SDNN in ms, each 5 minutes', 'SDNN', '')}
    ${plot('pxPn', 'pNN50 in %, each 5 minutes', 'pNN50', '')}
    </div>`;
  wrap.innerHTML = html;
  wrap.classList.add('show');
  sl.style.display = 'flex';
}

// Tanaka HRmax (Tanaka, Monahan & Seals 2001) — hoisted from reRender's inline copy so it is a
// single, TESTABLE function (§RN render-harness): the render module carried its OWN duplicate of the
// 208−0.7·age formula, drift-prone vs the canonical ECGProfile copy and unpinnable by any gate.
function tanakaHRmax(age) {
  if (age == null || !isFinite(age)) return null; // §∅ — no age entered, so there is no estimate
  return Math.round(208 - 0.7 * age);
}

// ─── RE-RENDER (profile edits update derivations + projections live) ──────────
function reRender() {
  renderProfileDerivedPx();
  if (typeof lastResult !== 'undefined' && lastResult) {
    // profile-dependent values (age · HRmax) recompute live so cards aren't stale
    const r = lastResult;
    const _pp = typeof pxProfile === 'function' ? pxProfile() : {};
    const age = _pp.age == null || !isFinite(_pp.age) ? null : +_pp.age; // §∅ — absent ≠ 40 years
    const tanaka = tanakaHRmax(age);
    const hrmaxIn = _pp.hrmax || 0;
    const rhrIn = _pp.rhr || 0;
    r.rhrEff = rhrIn > 0 ? rhrIn : r.autoRHR || Math.round(r.dispHr);
    const hrmaxValid = hrmaxIn > 0 && hrmaxIn >= 140 && hrmaxIn > r.rhrEff + 45;
    r.hrmaxEff = hrmaxValid ? Math.round(hrmaxIn) : tanaka;
    r.tanaka = tanaka;
    r.hrmaxRejected = hrmaxIn > 0 && !hrmaxValid;
    /* §∅ + ONE ROAD — `altitudeVO2` decides the rounding order for both roads, refuses the VO₂ base
       with no HRmax, and publishes a null factor when no elevation was entered. This road used to
       round the factor first and `pulsedex-app.js` used to round last, so one profile read two
       values (see `pulsedex-dsp.js altitudeVO2`). */
    const alt = altitudeVO2(_pp.elev, r.rhrEff, r.hrmaxEff);
    r.elev = alt.elev;
    r.altFactor = alt.altFactor;
    r.vo2base = alt.vo2base;
    r.vo2adj = r.lnrmssd == null || r.vo2base == null ? null : +vo2Adj(r.vo2base, r.lnrmssd).toFixed(1);
    const gtIn = _pp.vo2gt;
    r.vo2gt = gtIn > 0 ? +Number(gtIn).toFixed(1) : null;
    renderContext(r);
    renderHeroPx(r);
    renderKpiGridPx(r);
    // PR-1: the table and `__summaryRows` (the summary CSV) hold the VO₂ rows, so they follow the profile too.
    renderTable(r);
  }
}

// ─── RENDER ANS BARS ──────────────────────────────────────────────────────────
function renderANS(r) {
  const wrap = document.getElementById('ansWrap');
  /* One row for a band: the bar is its share of the three bands together. */
  const band = (label, name, v, col) =>
    `<div class="bar-row"><div class="bar-lbl">${name} ${evBadge(label)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${_bandPct(v, r.tp)}%;background:var(--${col})"></div></div>
      <div class="bar-v">${_ansTxt(v)}</div></div>`;
  const part = (v, col) => (v > 0 ? `<div style="width:${_ansPct(v)}%;background:var(--${col})">${_ansTxt(v)}</div>` : '');
  wrap.innerHTML = `
  <div class="card">
    <div class="card-h">Power of each band</div>
    ${band('VLF Power', 'VLF', r.vlf, 'text4')}${band('LF', 'LF', r.lf, 'blue')}${band('HF', 'HF', r.hf, 'teal')}
    <p class="tl-foot"><span>In ms². The three bands together hold ${_ansTxt(_tpTxt(r.tp))}${r.tp == null ? '' : ' ms²'} ${evBadge('Total Power')}, and each bar is a share of that.</span></p>
  </div>
  <div class="card">
    <div class="card-h">Sympathetic and parasympathetic score</div>
    <div class="px-two-l"><span>Sympathetic ${evBadge('SNS')} <b>${_ansTxt(r.sns)}</b></span><span>Parasympathetic ${evBadge('PSNS')} <b>${_ansTxt(r.psns)}</b></span></div>
    <div class="px-two" aria-hidden="true">${part(r.sns, 'blue')}${part(r.psns, 'teal')}</div>
    <p class="tl-foot">The sympathetic score, the parasympathetic score and the balance score all come from LF/HF. They are one result in three forms. The app does not measure the activity of a nerve.</p>
  </div>`;
  wrap.classList.add('show');
  document.getElementById('slANS').style.display = 'flex';
}

/* JAY-PULSE-1 · 257 F3 — ONE RULE SAYS WHEN A READING EARNS NO GRADE, and every surface reads it: the
   hero, its two subscores, the bench card, the KPI tiles and the summary table.
   The table alone knew the short-reading rule, so 12 beats printed "73 · Primed · Peak readiness" in
   the hero. The value always stays; only the grade goes. The two quality cuts are the ones PpgDex
   applies to its own HRV (`hrvLowConfidence`): over 20 % of beats corrected, or under 60 % kept. */
const PD_HOLD_CORRECTED_PCT = 20;
const PD_HOLD_KEPT_PCT = 60;
function pdShortReading(r) {
  return (r.mode === 'morning' || r.mode === 'spot') && r.durMin < 5;
}
/* The share of the recording that reached the analysis: the wall-clock coverage where a clock gave
   one, else the share of rows the parser kept. Null when neither was measured (§∅). */
function pdKeptPct(r) {
  if (Number.isFinite(r.coverage)) return r.coverage;
  if (!Number.isFinite(r.nRemoved) || !(r.N > 0)) return null;
  return +((100 * r.N) / (r.N + r.nRemoved)).toFixed(1);
}
function pdGradeHold(r) {
  if (pdShortReading(r)) return { reason: 'short-reading', tier: 'Not graded · this reading is under 5 min', note: 'needs ≥5 min' };
  if (Number.isFinite(r.artifactPct) && r.artifactPct > PD_HOLD_CORRECTED_PCT)
    return { reason: 'corrected-share', tier: 'Not graded · ' + r.artifactPct + ' % of the beats are corrected', note: 'over ' + PD_HOLD_CORRECTED_PCT + ' % of beats corrected' };
  const kept = pdKeptPct(r);
  if (kept != null && kept < PD_HOLD_KEPT_PCT)
    return { reason: 'low-coverage', tier: 'Not graded · ' + kept + ' % of the recording was kept', note: 'under ' + PD_HOLD_KEPT_PCT + ' % of the recording kept' };
  return null;
}
/* 368 B1 — a refusal names ITS OWN cause. The tier did (PU-1) and the sentence below it did not: it
   blamed a clock seam for every refusal, a constant series and an ectopic run included. */
function pdNotScored(reason) {
  if (reason === 'ectopic-run')
    return {
      tier: 'No value · runs of flagged beats hold too much of the recording',
      note: 'Runs of beats that could not be corrected hold too much of this recording, so no whole-record variability stands.'
    };
  if (reason === 'irregular-rhythm' || reason === 'premature-beats') return { tier: 'No value · the rhythm is too irregular', note: pdRefusalWhy(reason).why };
  if (reason === 'zero-variance')
    return { tier: 'No value · every interval in this reading is the same number', note: 'Every interval in this reading is the same number, so there is no variability to report.' };
  if (reason === 'clock-seam')
    return {
      tier: 'No value · the recording is not one continuous stretch',
      note: 'A clock seam splits this recording, so no whole-record variability stands. The 5-min windows clear of the seam keep their own values.'
    };
  if (reason === 'record-discontinuous')
    return { tier: 'No value · the recording is not one continuous stretch', note: 'This recording is not one continuous stretch, so no whole-record variability stands.' };
  return { tier: 'No value · ' + String(reason || 'no value was published'), note: 'No whole-record variability was published for this reading' + (reason ? ' (' + String(reason) + ').' : '.') };
}
/* JAY-PULSE-2 · #19413 — ONE LIMIT PAIR PER METRIC. The hero, the bench card, the tiles and the table
   each held their own literals, so one value took two bands on one page: an SDNN of 32 ms was amber in
   the table and red in the hero. Every surface grades here, and the table prints `norm` from here.
   `up`: ok at or above the first limit, warn at or above the second. `down`: ok at or below the first.
   `in`: ok inside the first pair, warn outside it (no worse band is claimed). */
const PD_BANDS = {
  sdnn: { dir: 'up', ok: 50, warn: 35 },
  rmssd: { dir: 'up', ok: 35, warn: 20 },
  pnn50: { dir: 'up', ok: 15, warn: 5 },
  sdann: { dir: 'up', ok: 50, warn: 30 },
  coherence: { dir: 'up', ok: 50, warn: 30 },
  si: { dir: 'down', ok: 150, warn: 200 },
  resp: { dir: 'in', ok: 12, warn: 20 },
  lfhf: { dir: 'in', ok: 0.5, warn: 2 },
  sd1sd2: { dir: 'in', ok: 0.25, warn: 0.5 }
};
function pdBand(id, v) {
  const b = PD_BANDS[id];
  if (v == null || !Number.isFinite(+v)) return 'neutral';
  if (b.dir === 'in') return v >= b.ok && v <= b.warn ? 'ok' : 'warn';
  if (b.dir === 'down') return v <= b.ok ? 'ok' : v <= b.warn ? 'warn' : 'bad';
  return v >= b.ok ? 'ok' : v >= b.warn ? 'warn' : 'bad';
}
function pdNorm(id) {
  const b = PD_BANDS[id];
  return b.dir === 'in' ? b.ok + '–' + b.warn : (b.dir === 'down' ? '≤' : '≥') + b.ok;
}
/* The Autonomic Balance Score is two-sided: 0 is the balance point, and the tile graded every value
   above 0 as good. */
function pdAbsGrade(v) {
  return v == null ? 'neutral' : Math.abs(v) <= 0.3 ? 'ok' : Math.abs(v) <= 0.6 ? 'warn' : 'bad';
}
function pdRespGrade(r) {
  return r.respRate != null && r.pb && r.pb.strong ? 'warn' : pdBand('resp', r.respRate);
}
/* JAY-PULSE-4 — THE INTEGRITY VERDICT READS EVERY LOSS, not the corrected beats alone. A record that
   lost 30 % of its rows before the cleaner read "clean signal" and 100 OK in this row. With no clock the
   coverage is null, so the removed rows are the only trace of the loss. */
function pdKeptGrade(r) {
  const kept = pdKeptPct(r);
  return kept == null ? 'neutral' : kept >= 95 ? 'ok' : kept >= 85 ? 'warn' : 'bad';
}
function pdIntegrityGrade(r) {
  const art = !Number.isFinite(r.artifactPct) ? 'neutral' : r.artifactPct < 2 ? 'ok' : r.artifactPct < 8 ? 'warn' : 'bad';
  const rank = ['neutral', 'ok', 'warn', 'bad'];
  const kept = pdKeptGrade(r);
  return art === 'neutral' ? (kept === 'ok' ? 'neutral' : kept) : rank[Math.max(rank.indexOf(art), rank.indexOf(kept))];
}
function pdRemovedNote(r) {
  if (!(r.nRemoved > 0)) return '';
  return r.nRemoved + ' rows removed before the analysis' + (r.N > 0 ? ' (' + ((100 * r.nRemoved) / (r.N + r.nRemoved)).toFixed(1) + '%)' : '');
}
function pdSignalLine(r) {
  const parts = [];
  if (r.nRemoved > 0) parts.push(pdRemovedNote(r));
  if (r.nArtifact > 0) parts.push(r.nArtifact + ' artifacts corrected (' + r.artifactPct + '%)');
  if (Number.isFinite(r.coverage) && r.coverage < 95) parts.push(r.coverage + '% coverage');
  // "Clean" is a claim about losses, so an unmeasured removal count does not support it (§∅).
  if (!parts.length) parts.push(r.nArtifact === 0 && r.nRemoved === 0 ? 'clean signal' : 'no artifacts corrected');
  return parts.join(' · ');
}

/* The green line names the recording in view, so a page with two files never shows the line of the other one. */
function pdOkLine(r) {
  return 'Analyzed ' + (r.fname ? r.fname + ' · ' : '') + r.N + ' beats · ' + r.modeLabel + ' · ' + pdSignalLine(r);
}

/* A long recording has two values for one name: the cards show the middle value of the windows, and these rows
   read the whole recording. So the basis stands beside the value. */
const PD_WHOLE_ROWS = ['HR', 'Mean RR', 'Median RR', 'SDNN', 'rMSSD', 'pNN50', 'NN50', 'SD1', 'SD2', 'SD1/SD2', 'Ellipse Area'];
const PD_WINDOW_ROWS = ['HF Power', 'LF Power', 'LF/HF', 'HF nu', 'LF nu', 'ln(rMSSD)'];
function pdRowBasis(r, name) {
  if (!r.longRec) return '';
  if (PD_WHOLE_ROWS.includes(name)) return 'whole recording';
  if (name !== 'ln(rMSSD)' && r.specBasis !== 'window-median') return '';
  return PD_WINDOW_ROWS.includes(name) ? 'middle value of the windows' : '';
}
/* The note of one row in the result CSV. The page prints the basis beside the value, and the file has the note only. */
function pdCsvNote(r, name, note) {
  return r && r.longRec && PD_WHOLE_ROWS.includes(name) ? note + ' · whole record' : note;
}
/* What the page says for one row: the state in words, its colour and the note. The rows themselves feed the CSV
   file, so this changes none of them. */
function pdRowText(r, row, cards) {
  const name = row[0],
    out = { cls: row[4], state: { ok: 'in range', warn: 'outside the range', bad: 'far outside the range', neutral: '—' }[row[4]] || row[4], note: row[5] };
  if (name === 'Recording') out.note = out.note.replace(String(r.modeWhy), () => escapeHTML(String(r.modeWhy)));
  if (name === 'Duration') out.note = pdCaptionWords(out.note);
  if (name === 'ln(rMSSD)' && pdRowBasis(r, name)) out.note = out.note.replace(' · rep. window', ''); // the value names its basis
  if (name === 'LF/HF' || name === 'SD1/SD2') {
    // The card and the row print one number, so the row takes the grade of the card.
    const k = cards.find((x) => x.l === name);
    const cls = k && !k.none && !k.w ? { good: 'ok', warn: 'warn', bad: 'bad' }[k.c] : '';
    if (cls) Object.assign(out, { cls, state: { ok: 'in range', warn: 'outside the range', bad: 'far outside the range' }[cls] });
  }
  if (name === 'Clean signal' && (row[4] === 'warn' || row[4] === 'bad')) {
    // The number counts the corrected beats only, and the state also reads the part of the recording that was kept.
    const far = row[4] === 'bad' ? 'far ' : '';
    if (pdKeptGrade(r) === row[4]) {
      const cover = Number.isFinite(r.coverage) && pdKeptPct(r) === r.coverage;
      out.state = (cover ? 'coverage ' : 'kept part ') + far + 'below its range';
      out.note += cover ? ` · The status also counts the coverage of ${r.coverage} %.` : ` · The status also counts the kept part of ${pdKeptPct(r)} %.`;
    } else out.state = 'corrected beats ' + far + 'above their range';
  }
  return out;
}

// ─── RENDER FULL TABLE ────────────────────────────────────────────────────────
function renderTable(r) {
  const sc = (v, ok, warn) => (v == null ? 'neutral' : v >= ok ? 'ok' : v >= warn ? 'warn' : 'bad');
  const hrStat = (v) => (v < 35 ? 'bad' : v <= 80 ? 'ok' : v <= 95 ? 'warn' : 'bad'); // low resting/sleep HR is GOOD
  const hold = pdGradeHold(r);
  const sdnnRange = r.longRec ? 'long-rec' : pdNorm('sdnn');
  /* F1 (Tern batch 151) — the window tally the trend caption prints, read here as well. The chart
     section hides below three published windows, and the caption hid with it, so a 54 s reading
     said `2 × 5-min windows` and named no refusal. The Duration row states the same tally whether
     or not the chart draws. */
  const _winTally = pdTrendSeries(r);
  const rows = [
    ['DateTime', r.datetime || '—', '—', '—', 'neutral', 'Measurement timestamp'],
    ['Recording', r.modeLabel, '—', '—', 'neutral', r.modeWhy + (r.overridden ? ' · manual override' : ' · auto')],
    ['Duration', r.durMin, 'min', '—', 'neutral', r.nWindows ? (_winTally ? pdTrendCaption(_winTally) : r.nWindows + ' × 5-min windows') : 'single segment'],
    // §∅ — an absent coverage gets no grade: a verdict about the recording may not come from a number that does not exist.
    [
      'Coverage',
      r.coverage,
      '%',
      '≥95',
      r.coverage == null ? 'neutral' : r.coverage >= 95 ? 'ok' : r.coverage >= 85 ? 'warn' : 'bad',
      (r.coverage == null ? 'No wall clock — coverage not measurable' : 'RR-sum vs wall-clock (dropped-beat check)') + (r.nRemoved > 0 ? ' · ' + pdRemovedNote(r) : '')
    ],
    [
      'Artifacts',
      r.artifactPct + ' (' + r.nArtifact + ')',
      '%',
      '<2',
      r.artifactPct < 2 ? 'ok' : r.artifactPct < 8 ? 'warn' : 'bad',
      'Beats corrected to local median. A low share does not mean a regular rhythm'
    ],
    ['N (beats)', r.N, 'beats', '60–300+', 'neutral', 'Sample size (after cleaning)'],
    ['Mean RR', r.meanRR, 'ms', '700–1100', 'neutral', 'Average RR interval'],
    ['Median RR', r.median, 'ms', '700–1100', 'neutral', '50th percentile RR'],
    ['HR', r.hr, 'bpm', '40–80', hrStat(r.hr), 'Mean HR (lower at rest/sleep is better)'],
    [
      'SDNN',
      r.sdnn,
      'ms',
      sdnnRange,
      r.longRec ? 'neutral' : pdBand('sdnn', r.sdnn),
      r.longRec ? 'Whole-night spread' + (r.sdann == null ? '' : ' — use SDANN / SDNN-index instead') : 'Total HRV spread'
    ],
    ['rMSSD', r.rmssd, 'ms', pdNorm('rmssd'), pdBand('rmssd', r.rmssd), 'Parasympathetic HRV'],
    ['pNN50', r.pnn50, '%', pdNorm('pnn50'), pdBand('pnn50', r.pnn50), 'Beat-to-beat variability'],
    ['NN50', r.nn50, 'count', '—', 'neutral', 'Pairs with |diff|>50ms'],
    ...(r.longRec
      ? [
          ['SDANN', r.sdann == null ? '—' : r.sdann, 'ms', pdNorm('sdann'), pdBand('sdann', r.sdann), 'SD of 5-min mean-RR (long-recording index)'],
          ['SDNN index', r.sdnnIdx == null ? '—' : r.sdnnIdx, 'ms', '≥40', r.sdnnIdx == null ? 'neutral' : sc(r.sdnnIdx, 40, 25), 'Mean of 5-min SDNNs (long-recording index)']
        ]
      : []),
    ['CV', r.cv, '%', '5–12 rest', 'neutral', 'SDNN/MeanRR×100'],
    ['MxDMn', r.mx == null ? '—' : r.mx, 'ms', '—', 'neutral', 'Max−Min RR' + (r.longRec ? ' (whole-night range)' : '')],
    ['Mode', r.mode_ms, 'ms', '≈mean', 'neutral', 'Most common RR bin (±10ms)'],
    ['AMo50', r.amo50 == null ? '—' : r.amo50, '%', '20–50', 'neutral', '% beats within Mode±25ms'],
    ['Min RR', r.min, 'ms', '—', 'neutral', 'Shortest interval (post-clean)'],
    ['Max RR', r.max, 'ms', '—', 'neutral', 'Longest interval (post-clean)'],
    ['Q1 (25th)', r.q25, 'ms', '—', 'neutral', '25th percentile'],
    ['Q3 (75th)', r.q75, 'ms', '—', 'neutral', '75th percentile'],
    ['Total Power', _tpTxt(r.tp), 'ms²', '—', 'neutral', r.specBasis === 'window-median' ? 'VLF + LF + HF power — the sum of the three window medians' : 'VLF + LF + HF power'],
    ['HF Power', r.hf, 'ms²', '≥100', sc(r.hf, 100, 50), 'Lomb–Scargle HF (parasympathetic)'],
    ['LF Power', r.lf, 'ms²', '—', 'neutral', 'Lomb–Scargle LF'],
    ['VLF Power', r.vlf, 'ms²', '—', 'neutral', 'Lomb–Scargle VLF' + _vlfSpanNote(r)],
    // "VLF (night)"/"Total Pwr (night)" rows REMOVED 2026-06-30 (DEEP-AUDIT-FIXES §1): they surfaced
    // the crude spectral() rmssd²-proxy (VLF 4–11× the real LS row) under a borrowed `validated` grade.
    // The LS "VLF Power" row above is the single VLF source; whole-night ULF isn't recoverable from the proxy.
    [
      'LF/HF',
      r.lfhf,
      'ratio',
      '0.5–2.0',
      'neutral',
      'Sympathovagal balance' + (r.specWindows != null && r.specBasis === 'window-median' ? ' — median of ' + r.specWindows + ' window ratios, the same windows the bands above summarise' : '')
    ],
    ['HF nu', r.hfnu, 'nu', '40–60', 'neutral', 'HF normalized units'],
    ['LF nu', r.lfnu, 'nu', '40–60', 'neutral', 'LF normalized units'],
    ['SD1', r.sd1, 'ms', '≥20', sc(r.sd1, 20, 10), 'Poincaré short-axis'],
    ['SD2', r.sd2, 'ms', '≥50', sc(r.sd2, 50, 30), 'Poincaré long-axis'],
    ['SD1/SD2', r.sd1sd2, 'ratio', '0.25–0.5', 'neutral', 'Short vs long-term balance'],
    ['Ellipse Area', r.ellArea, 'ms²', '—', 'neutral', 'π·SD1·SD2 complexity proxy'],
    /* A5 (Tern batch 69) — THE ROW IS NOT THE LOG OF THE rMSSD ROW ABOVE IT. `lnR` reads the
       representative rMSSD (the window median on a long recording), while the rMSSD row prints the
       whole-record value, so on a long recording the two differ and the reader had no way to see
       why. The note names the source, as the Baevsky SI and DFA rows already do. A refused
       representative rMSSD gives a null here, which is the refusal travelling with its source. */
    [
      'ln(rMSSD)',
      r.lnrmssd,
      '—',
      '≥3.5',
      r.lnrmssd == null ? 'neutral' : r.lnrmssd >= 3.5 ? 'ok' : r.lnrmssd >= 3.1 ? 'warn' : 'bad',
      r.lnrmssdReason === 'median-rmssd-zero'
        ? 'Log-RMSSD readiness · no value: the median rMSSD of the windows is 0'
        : r.lnrmssdReason === 'no-window-rmssd'
          ? 'Log-RMSSD readiness · no value: no window holds an rMSSD'
          : 'Log-RMSSD readiness' + (r.longRec ? ' · rep. window' : '') + pdMedianShare(r)
    ],
    [
      'Baevsky SI',
      r.si != null ? r.si : '—',
      'a.u.',
      pdNorm('si'),
      pdBand('si', r.si),
      'Stress index AMo/(2·Mo·MxDMn) · Mo & MxDMn in seconds' + (r.longRec ? ' · rep. window' + (r.siWindowTMin != null ? ' at ' + r.siWindowTMin + ' min' : '') : '')
    ],
    // SBP est / DBP est / HTN Pattern rows REMOVED 2026-06-22 (DEX-SUITE-EXTERNAL-REVIEW-v2 §🔴):
    // HRV→BP has no validity and these rendered unbadged after their registry entries were dropped.
    ['VO₂ base', r.vo2base == null ? '—' : r.vo2base, 'ml/kg/min', '—', 'neutral', 'Uth–Sørensen HR ratio'],
    ['VO₂ adj', r.vo2adj == null ? '—' : r.vo2adj, 'ml/kg/min', '—', 'neutral', 'HRV-adjusted VO₂ proxy'],
    ['VO₂ GT', r.vo2gt || '—', 'ml/kg/min', 'lab', 'neutral', 'Ground truth (if entered)'],
    ['Coherence', r.coherence, '0–100', pdNorm('coherence'), pdBand('coherence', r.coherence), 'Welltory-style estimate' + pdMedianShare(r)],
    ['ANS SNS', _ansTxt(r.sns), '0–100', '<40', r.sns == null ? 'neutral' : r.sns <= 40 ? 'ok' : r.sns <= 60 ? 'warn' : 'bad', 'Sympathetic activation'],
    [
      'ANS PSNS',
      r.satP ? '100 (max)' : _ansTxt(r.psns),
      '0–100',
      '>30',
      r.psns == null ? 'neutral' : r.psns >= 30 ? 'ok' : r.psns >= 15 ? 'warn' : 'bad',
      'Parasympathetic activation' + (r.satP ? ' · saturated (off-scale)' : '')
    ],
    ['SNS bal', _ansTxt(r.snsBal), 'ratio', '<1.5', 'neutral', 'LF/HF-based sympathetic ratio'],
    ['PSNS bal', _ansTxt(r.psnsBal), 'ratio', '>0.7', 'neutral', 'HF/LF-based parasympathetic'],
    ['ABS', r.abs != null ? r.abs : '—', '−1..+1', '~0', pdAbsGrade(r.abs), 'Autonomic Balance Score'],
    ['PNS Effic', r.pnse === null ? '—' : r.pnse, 'a.u.', '<4', r.pnse === null ? 'neutral' : r.pnse < 4 ? 'ok' : r.pnse < 7 ? 'warn' : 'bad', 'rMSSD/(SDNN·pNN50)'],
    // No norm and no verdict: the limits of 8 and 15 had no published source (Tern #25222).
    ['SNS/PSNS over pNN50', r.otr == null ? '—' : r.otr, 'a.u.', '—', 'neutral', '(SNS/PSNS)·(100/pNN50) · no published limit'],
    ['RSA Proxy', r.rsa, 'a.u.', '—', 'neutral', 'HF/MeanRR² RSA proxy'],
    ['— ADVANCED / RESEARCH —', '', '', '', 'neutral', r.longRec ? 'Computed on a representative 5-min window; not Welltory-derived' : 'Single-segment metrics; not Welltory-derived'],
    [
      'Resp Rate',
      r.respRate == null ? '—' : r.respRate,
      'br/min',
      pdNorm('resp'),
      pdRespGrade(r),
      r.respRate != null && r.pb && r.pb.strong
        ? 'From HF spectral peak (RSA) — ⚠ periodic breathing detected: the dominant HR oscillation is sub-HF (PB/CSR), so this RSA-derived resp rate is unreliable'
        : 'From HF spectral peak (RSA frequency)'
    ],
    [
      'DFA α1',
      r.dfa1 === null ? '—' : r.dfa1,
      '—',
      '0.9–1.2',
      r.dfa1 === null ? 'neutral' : r.dfa1 >= 0.9 && r.dfa1 <= 1.2 ? 'ok' : r.dfa1 < 0.75 || r.dfa1 > 1.5 ? 'bad' : 'warn',
      (r.dfa1 !== null && r.dfa1 > 1.2 ? 'Above range (rigid / over-correlated)' : 'Short-term fractal scaling (Peng, box 4–16)') + (r.longRec ? ' · rep. window' : '')
    ],
    [
      'DFA α2',
      r.dfa2 == null ? '—' : r.dfa2,
      '—',
      '—',
      'neutral',
      (r.dfa2 == null ? 'Long-term fractal scaling — not computed: ' + (r.dfa2Reason || 'no basis recorded') : 'Long-term fractal scaling (Peng, box 16–64)') + (r.longRec ? ' · rep. window' : '')
    ],
    [
      'SampEn',
      r.sampen === null ? '—' : r.sampen,
      '—',
      '1.0–2.2',
      r.sampen === null ? 'neutral' : r.sampen >= 1.0 ? 'ok' : r.sampen >= 0.6 ? 'warn' : 'bad',
      'Sample entropy (m=2, r=0.2·SDNN of analyzed window)'
    ],
    [
      'Tri Index',
      r.triIdx,
      '—',
      r.triIdxNorm === true ? '≥15' : '—',
      // ≥15 is the 24 h Holter norm (Task Force 1996), applied only when the analysed series meets
      // that same literature's ≥20 min precondition. An unknown span (legacy stored row) also grades
      // neutral — we cannot assert a norm applies to a recording whose length we cannot measure.
      triIdxGrade(r.triIdx, r.triIdxSpanMin),
      r.triIdxNorm === true
        ? 'HRV triangular index (geometric)'
        : 'HRV triangular index (geometric) — analysed span ' +
          (r.triIdxSpanMin == null ? 'unknown' : r.triIdxSpanMin + ' min') +
          '; under the 20 min the ≥15 norm requires, so the value is shown but not graded'
    ],
    ['TINN', r.tinn == null ? '—' : r.tinn, 'ms', '—', 'neutral', 'Base width of the triangle fitted to the RR histogram (geometric)'],
    ['Decel Cap', r.dc === null ? '—' : r.dc, 'ms', '>4.5', r.dc === null ? 'neutral' : r.dc >= 4.5 ? 'ok' : r.dc >= 2.5 ? 'warn' : 'bad', 'PRSA deceleration capacity (vagal, mortality marker)'],
    ['Accel Cap', r.ac === null ? '—' : r.ac, 'ms', '< −4.5', 'neutral', 'PRSA acceleration capacity (sympathetic)'],
    ['PIP', r.pip === null ? '—' : r.pip, '%', 'no cut-off', 'neutral', 'Fragmentation: % inflection points (informational)'],
    ['IALS', r.ials === null ? '—' : r.ials, '—', 'age-dep', 'neutral', 'Fragmentation: inverse avg segment length (informational)'],
    ['PSS', r.pss === null ? '—' : r.pss, '%', 'age-dep', 'neutral', 'Fragmentation: % NN in short segments (informational)'],
    ['PAS', r.pas === null ? '—' : r.pas, '%', 'age-dep', 'neutral', 'Fragmentation: % NN in alternation segments (informational)'],
    [
      'Clean signal',
      r.health,
      '0–100',
      '≥90 OK',
      pdIntegrityGrade(r),
      'About the data, not your health: 100 − 2×artifact% (' +
        r.artifactPct +
        '% corrected, ' +
        (r.coverage == null ? 'coverage not measurable' : r.coverage + '% coverage') +
        (r.nRemoved > 0 ? ', ' + pdRemovedNote(r) : '') +
        ')'
    ]
  ];
  /* A2 (Tern batch 69) — ONE GATE, NOT FIFTEEN CALL SITES. A 54 s spot reading published fourteen
     concern grades: every variability row, every Welltory-style estimate and the two ANS bars read
     their norm as if the record met it, and only SDNN carried the short-record gate. The norms below
     are stated for 5-min records, so a shorter one earns NO grade — the value still prints, and the
     note names the gate. The rows in the keep list grade honestly on any length: a timestamp, the
     mode, the duration, the coverage, the artifact load, the beat count and the three rate figures
     are properties of the series itself, not readings against a 5-min norm. One pass over the built
     rows covers every row a later unit adds, which is why it is not fifteen `insuf` calls. */
  const PX_SHORT_GRADES = ['DateTime', 'Recording', 'Duration', 'Coverage', 'Artifacts', 'N (beats)', 'Mean RR', 'Median RR', 'HR'];
  /* The same pass serves the two quality holds. There the Clean signal row keeps its grade: it is the row
     that reports the fault. */
  if (hold)
    for (const row of rows) {
      if (row[0] === 'Clean signal' && hold.reason !== 'short-reading') continue;
      if (PX_SHORT_GRADES.indexOf(row[0]) !== -1) continue;
      if (!row[4] || row[4] === 'neutral') continue;
      row[4] = 'neutral';
      row[5] = row[5] + ' · ' + hold.note;
    }
  // A row of the beat-pair family that shows no value names the cause. Both reasons have the one limit.
  if (r.diffReason) for (const row of rows) if (PX_PAIR_ROWS.includes(row[0]) && (row[1] == null || row[1] === '—')) row[5] += ' · no value: early beats stand beside more than half of the beat pairs';
  // MSX-32 — the excluded share stands beside each value that did not read every beat.
  for (const row of rows) if (row[1] != null && row[1] !== '—') row[5] += pdCutNote(r, row[0]);
  window.__summaryRows = rows; // structured source for the tidy CSV export (not a DOM scrape)
  const body = document.getElementById('tblBody');
  /* A row whose value has one value for each window shows it as a small trend. */
  const spark = { rMSSD: 'rmssd', HR: 'hr', 'HF Power': 'hf', 'LF Power': 'lf', 'LF/HF': 'lfhf', 'Resp Rate': 'respRate' };
  const trend = (m) =>
    window.DexParts && _winTally && _winTally.published >= 3 && Object.hasOwn(spark, m) ? window.DexParts.sparkline(_winTally.rows.map((w) => ({ x: w.tMin, y: w[spark[m]] }))) : '';
  const cards = typeof pxKpiList === 'function' ? pxKpiList(r) : [];
  const basis = (m, v) => (v == null || v === '—' || !pdRowBasis(r, m) ? '' : `<small class="px-basis">${pdRowBasis(r, m)}</small>`);
  body.innerHTML = rows
    .map((row) => {
      const [m, v, u, nr] = row,
        t = pdRowText(r, row, cards);
      return `<tr data-old="${escapeHTML(m)}">
    <td class="fmt-m" style="color:var(--text2);font-weight:600;font-family:Inter,sans-serif">${evBadge(m)}${typeof pxName === 'function' ? pxName(m) : m}</td>
    <td class="${t.cls}">${v == null ? '—' : v}${trend(m)}${basis(m, v)}</td>
    <td style="color:var(--text3)">${u}</td>
    <td style="color:var(--text3)">${nr}</td>
    <td class="${t.cls}">${t.state}</td>
    <td style="color:var(--text3);font-family:Inter,sans-serif;font-size:10px">${t.note}</td>
  </tr>`;
    })
    .join('');
  if (window.PulseLook) window.PulseLook.filter(); // a search stays when the table is drawn again
  document.getElementById('tblWrap').classList.add('show');
  document.getElementById('slTbl').style.display = 'flex';
}

// ─── WELLTORY FORMAT (canonical header — feeds HRVDex) ───────────────────────
const WT_COLS = [
  'Date',
  'Time',
  'Stress(HRV)',
  'Energy(HRV)',
  'Focus',
  'ANS balance(SNS)',
  'ANS balance(PSNS)',
  'Coherence index',
  'HRV Score',
  'CV',
  'Measurement HR',
  'Mean RR',
  'SDNN',
  'rMSSD',
  'MxDMn',
  'pNN50',
  'AMo50',
  'Mode',
  'Total power',
  'HF',
  'LF',
  'VLF',
  'Health'
];
// Columns of the vendor header that PulseDex does not compute. The CSV keeps the header with an empty
// cell, and the preview table on the page leaves them out.
const WT_NOT_OURS = ['Stress(HRV)', 'Energy(HRV)', 'Focus', 'HRV Score', 'Health'];
const WT_VIEW_COLS = WT_COLS.filter((h) => !WT_NOT_OURS.includes(h));
// Extra columns PulseDex measures that Welltory never exports (HRVDex reads by
// header name and ignores unknown columns, so these ride along safely):
const EXTRA_COLS = [
  'Recording mode',
  'Duration min',
  'Coverage %',
  'Artifacts %',
  'LF/HF',
  'SD1',
  'SD2',
  'ln(rMSSD)',
  'Baevsky SI',
  'DFA a1',
  'DFA a2',
  'SampEn',
  'Tri Index',
  'TINN',
  'Decel Cap',
  'Accel Cap',
  'PIP %',
  'Resp Rate',
  'SDANN',
  'SDNN index',
  'VO2 adj',
  'HRV basis'
];

/* What the HRV figures of the daily line read. A long recording gives the middle value of its 5-min windows. With
   fewer than three windows there is no such middle value, and the line holds the figures of the whole record. Five
   columns always read the whole record. A refused record leaves those five empty, so its text does not name them. */
function pdHrvBasis(r) {
  const windows = r.longRec && r.nWindows >= 3,
    basis = windows ? '5-min windows' : 'whole record';
  if (r.hrvReason) return basis + '; whole record refused: ' + r.hrvReason;
  return windows ? basis + '; whole record for Tri Index, TINN, Decel Cap, Accel Cap, PIP %' : basis;
}

// One measurement → {col:value}. Long recordings export per-window MEDIANS (the
// representative daily value), with Mode & MxDMn in SECONDS like real Welltory.
function wtRowObj(r) {
  const iso = (r.datetime || '').replace(' ', 'T');
  const useRm = r.longRec ? r.dispRm : r.rmssd,
    useSd = r.longRec ? r.dispSd : r.sdnn,
    useHr = r.longRec ? r.dispHr : r.hr,
    usePn = r.longRec ? r.dispPn : r.pnn50,
    useRR = r.longRec ? r.dispMeanRR : r.meanRR;
  return {
    Date: iso,
    Time: iso,
    // Five columns stay empty. PulseDex does not have these four scores: 'Stress(HRV)' and 'HRV Score'
    // (owner 2026-12-23, #19919), 'Energy(HRV)' and 'Focus' (#19931, D3). 'Health' stays empty
    // too: the vendor column can hold a health score, and the PulseDex figure is about the data
    // (#25157). The header keeps them, because
    // the page appends rows to a vendor log that has these columns.
    'ANS balance(SNS)': r.sns,
    'ANS balance(PSNS)': r.psns,
    'Coherence index': r.coherence,
    CV: r.expCv,
    'Measurement HR': useHr,
    'Mean RR': useRR,
    SDNN: useSd,
    rMSSD: useRm,
    MxDMn: r.expMx == null ? '' : +(r.expMx / 1000).toFixed(3),
    pNN50: usePn,
    AMo50: r.expAmo == null ? '' : r.expAmo,
    Mode: +(r.expMo / 1000).toFixed(3),
    'Total power': _tpTxt(r.tp),
    HF: r.hf,
    LF: r.lf,
    VLF: r.vlf,
    // ── PulseDex extras ──
    'Recording mode': r.mode,
    'Duration min': r.durMin,
    'Coverage %': r.coverage,
    'Artifacts %': r.artifactPct,
    'LF/HF': r.lfhf,
    SD1: r.expSd1,
    SD2: r.expSd2,
    'ln(rMSSD)': r.lnrmssd,
    'Baevsky SI': r.si,
    'DFA a1': r.dfa1 == null ? '' : r.dfa1,
    'DFA a2': r.dfa2 == null ? '' : r.dfa2,
    SampEn: r.sampen == null ? '' : r.sampen,
    'Tri Index': r.triIdx,
    TINN: r.tinn == null ? '' : r.tinn,
    'Decel Cap': r.dc == null ? '' : r.dc,
    'Accel Cap': r.ac == null ? '' : r.ac,
    'PIP %': r.pip == null ? '' : r.pip,
    'Resp Rate': r.respRate,
    SDANN: r.sdann == null ? '' : r.sdann,
    'SDNN index': r.sdnnIdx == null ? '' : r.sdnnIdx,
    'VO2 adj': r.vo2adj,
    'HRV basis': pdHrvBasis(r)
  };
}

// ∅ — the reference caption states WHICH day the row came from, or that no row matched.
// Hoisted so the suite pins it without a DOM: `findWTRow` refuses an unmatched date, and the
// caption is the only place a reader learns that the comparison column is empty for that reason.
function wtRefLabel(dateStr, matched) {
  const d = dateStr || 'an unstamped recording';
  return matched ? '\uD83D\uDCF1 WELLTORY export \u2014 ' + d + ' (matched)' : '\uD83D\uDCF1 WELLTORY export \u2014 no row for ' + d;
}

function renderWTTable(r) {
  const obj = wtRowObj(r);
  const dateStr = (r.datetime || '').slice(0, 10);
  const wtRow = findWTRow(dateStr);
  const baseHdr = welltoryData && welltoryData.header.length ? welltoryData.header : WT_COLS;
  // §🎫 — the header badges each column for both rows. fallback=false: a Welltory column with no
  // PulseDex registry row draws no disc, never a fabricated `experimental` one.
  document.getElementById('wtHead').innerHTML = WT_VIEW_COLS.map((h) => `<th>${evBadge(h, false)}${escapeHTML(h)}</th>`).join('');
  const rawCols = WT_VIEW_COLS.map((h) => (obj[h] === undefined || obj[h] === null ? '—' : obj[h]));
  const wtCols = WT_VIEW_COLS.map((h) => {
    const i = baseHdr.indexOf(h);
    return wtRow && i >= 0 && wtRow[i] !== undefined && wtRow[i] !== '' ? wtRow[i] : '—';
  });
  document.getElementById('wtBody').innerHTML =
    `<tr class="wt-row-label"><td colspan="${WT_VIEW_COLS.length}">📊 PULSEDEX — this measurement${r.longRec ? ' (per-window medians)' : ''}</td></tr>` +
    `<tr class="wt-row-raw">${rawCols.map((c) => `<td>${escapeHTML(c)}</td>`).join('')}</tr>` +
    `<tr class="wt-row-label"><td colspan="${WT_VIEW_COLS.length}">${escapeHTML(wtRefLabel(dateStr, !!wtRow))}</td></tr>` +
    `<tr class="wt-row-wt">${wtCols.map((c) => `<td>${escapeHTML(c)}</td>`).join('')}</tr>`;
  document.getElementById('wtWrap').classList.add('show');
  document.getElementById('slWT').style.display = 'flex';
}

// ═══════════════════════════════════════════════════════════════════════════
//  SELF-INGEST review mode (SELF-INGEST-FOLLOWUPS-2026-07-03 · PulseDex pass)
//  Rendered when a PulseDex ganglior.node-export is dropped: pulseLoadOwnExport
//  (pulsedex-dsp.js) returns the review context; the app calls pulseRenderReview.
//  Reads the export's STORED rich layer (hrv/summary/recording) VERBATIM — no
//  recompute, no re-stamp. Raw-only panels (RR tachogram, Poincaré) are greyed,
//  never faked. CSS injected from THIS external module (never the shell).
// ═══════════════════════════════════════════════════════════════════════════
// NOTE: HTML escaping uses the canonical suite escaper (dex-escape.js) — no local copy.
function _pulseFmtGen(g) {
  if (!g) return '';
  try {
    return String(g).replace('T', ' ').replace(/\..*$/, '').replace(/Z$/, ' UTC');
  } catch {
    return String(g);
  }
}
function _pulseInjectReviewCSS() {
  if (typeof document === 'undefined' || document.getElementById('pulse-selfingest-css')) return;
  var css =
    '' +
    '#pulseReviewCard{margin:0 0 22px}' +
    '.prv-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.28);font-size:13px;color:var(--text2,#9FB0C3);line-height:1.5}' +
    '.prv-tag{display:inline-flex;align-items:center;gap:6px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#F59E0B)}' +
    '.prv-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#F59E0B)}' +
    '.prv-meta code{font-family:ui-monospace,monospace;color:var(--text2,#9FB0C3)}' +
    '.prv-spacer{flex:1 1 auto}' +
    '.prv-print{display:inline-flex;align-items:center;gap:7px;cursor:pointer;padding:8px 15px;border-radius:9px;border:1px solid rgba(61,224,208,.4);background:rgba(61,224,208,.12);color:var(--teal,#3DE0D0);font-size:12.5px;font-weight:700}' +
    '.prv-print:hover{filter:brightness(1.15)}' +
    '.prv-card{padding:24px 26px;border-radius:14px;background:var(--surface,#10151D);border:1px solid var(--border,#1f2e45)}' +
    '.prv-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--border,#1f2e45)}' +
    '.prv-title{font-size:19px;font-weight:800;color:var(--text,#E6EDF5)}' +
    '.prv-sub{font-size:13px;color:var(--text3,#5E7187)}' +
    '.prv-sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text3,#5E7187);margin:18px 0 9px}' +
    '.prv-imp{font-size:14px;line-height:1.55;color:var(--text2,#9FB0C3)}' +
    /* A7 — the refusal note on a reloaded export. It reads as a caveat, not as a metric card. */
    '.prv-refused{margin:10px 0 0;padding:11px 15px;border-radius:10px;background:rgba(245,158,11,.07);border:1px solid rgba(245,158,11,.26);font-size:12.5px;line-height:1.55;color:var(--text2,#9FB0C3)}' +
    '.prv-refused code{font-family:ui-monospace,monospace;color:var(--amber,#F59E0B)}' +
    /* A dash that holds its absence reason in a title must LOOK like it holds one, or no reader
       hovers it. The dotted underline is that affordance, and `cursor:help` is its twin. */
    '.prv-abs{border-bottom:1px dotted var(--text3,#5E7187);cursor:help}' +
    '.prv-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}' +
    '.prv-kpi{padding:12px 14px;border-radius:10px;background:var(--surface2,#0C0F15);border:1px solid var(--border,#1f2e45)}' +
    '.prv-kpi .k-lab{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--text3,#5E7187);margin-bottom:5px}' +
    '.prv-kpi .k-val{font-size:21px;font-weight:800;color:var(--text,#E6EDF5)}' +
    '.prv-kpi .k-sub{font-size:10.5px;color:var(--text3,#5E7187);margin-top:3px}' +
    '.prv-tl{display:flex;flex-direction:column;border:1px solid var(--border,#1f2e45);border-radius:10px;overflow:hidden}' +
    '.prv-tlrow{display:grid;grid-template-columns:84px 1fr auto;align-items:center;gap:10px;padding:8px 13px;font-size:12.5px;border-top:1px solid var(--border,#1f2e45)}' +
    '.prv-tlrow:first-child{border-top:none}' +
    '.prv-tlrow .tl-t{font-family:ui-monospace,monospace;color:var(--text3,#5E7187);font-size:12px}' +
    '.prv-tlrow .tl-conf{color:var(--text3,#5E7187);font-family:ui-monospace,monospace;font-size:11.5px;text-align:right}' +
    '.prv-none{font-size:13px;color:var(--text3,#5E7187);font-style:italic;padding:6px 2px}' +
    '.prv-greyed{border:1px dashed var(--border,#1f2e45);border-radius:12px;padding:20px;margin-top:4px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.012) 0 10px,transparent 10px 20px);color:var(--text3,#5E7187);font-size:12.5px;text-align:center}' +
    '.prv-greyed strong{display:block;color:var(--text2,#9FB0C3);font-size:13px;margin-bottom:4px}' +
    '.prv-disc{margin-top:20px;padding-top:14px;border-top:1px solid var(--border,#1f2e45);font-size:11px;line-height:1.55;color:var(--text3,#5E7187)}' +
    '.prv-disc .dxl{font-weight:700;color:var(--text2,#9FB0C3)}' +
    /* RC-1 — the print rule read `body.has-data > *:not(#pulseReviewCard)`, but the card sits under
       `.app-shell` and `main`, so the rule hid the card's ancestor and printed none of the card. The
       renderer now marks each ancestor up to body as `.prv-print-keep` and the card as
       `.prv-print-card`, and the rule hides the non-keepers at each level. The card is not a keeper,
       so the second selector never reaches inside it. The HRVDex remedy (HV-A1) is the model. */
    '@media print{' +
    'body.prv-reviewing > *:not(.prv-print-keep){display:none !important}' +
    'body.prv-reviewing .prv-print-keep > *:not(.prv-print-keep):not(.prv-print-card){display:none !important}' +
    '#pulseReviewCard .prv-print{display:none !important}}';
  var st = document.createElement('style');
  st.id = 'pulse-selfingest-css';
  st.textContent = css;
  (document.head || document.documentElement).appendChild(st);
}
function pulseReviewTimeline(events, t0Ms) {
  var evs = Array.isArray(events) ? events.slice() : [];
  if (!evs.length) return '<div class="prv-none">No scored events in this export.</div>';
  /* ∅ §6 — a `t`-only event has no `tMs`, and the former key read that absence as 1970-01-01, so
     an unplaceable event LED this timeline. `t0Ms` is the export's `recording.startEpochMs` and
     trails the existing parameter. The shared key sorts an unplaceable event last. */
  evs = DexClock.sortEventsByClock(evs, t0Ms);
  var CAP = 40,
    shown = evs.slice(0, CAP);
  var name = function (e) {
    return e.impulse === 'stress_peak' ? 'Stress peak (score removed)' : e.impulse === 'hrv_drop' ? 'HRV drop' : e.impulse || 'event';
  };
  /* 🎫 A8 (Tern batch 69) — THE DISC STATES THE TIER OF THE THING THE ROW REPORTS. Every row used to
     carry `evBadge('rMSSD')`, so a stress peak wore the tier of a metric it does not report, and the
     card's own KPI tiles disagreed with its timeline about what the same glyph means. Each impulse
     names the metric its detector read: `hrv_drop` falls on a window rMSSD. `stress_peak` stands only
     in an old export, and its score is gone, so it states no tier. An impulse this map does not know states NO tier, rather than
     borrowing one — the same discipline a refusal reason takes. */
  var evKey = { hrv_drop: 'rMSSD' };
  var rowBadge = function (e) {
    var k = evKey[e.impulse];
    return k && typeof evBadge === 'function' ? evBadge(k) : '';
  };
  var h =
    '<div class="prv-tl">' +
    shown
      .map(function (e) {
        var when = e.t || (e.tMs != null && typeof fmtClock === 'function' ? fmtClock(e.tMs) : '—');
        return (
          '<div class="prv-tlrow"><span class="tl-t">' +
          escapeHTML(when) +
          '</span><span>' +
          rowBadge(e) +
          escapeHTML(name(e)) +
          '</span><span class="tl-conf">conf ' +
          (e.conf != null ? escapeHTML(e.conf) : '—') +
          '</span></div>'
        );
      })
      .join('') +
    '</div>';
  if (evs.length > CAP) h += '<div class="prv-none">+ ' + (evs.length - CAP) + ' more events</div>';
  return h;
}
/* ∅ A7 (Tern batch 69) — THE RELOADED CARD STATES THE REASON IT READS. `hrv.time` carries six nulls
   on a refused record, and the card printed six em dashes and named nothing, so a reader could not
   tell a refusal from a reading the device never took. The export now carries `recording.hrvReason`,
   and this note says what that token means, from the one table `PD_REFUSAL`. An export
   written before the key existed carries `undefined` and gets no note — this layer never infers a
   reason the writer did not state. */
function pulseReviewRefusal(rec) {
  var why = rec && rec.hrvReason;
  if (!why) return '';
  var ref = pdRefusalWhy(why);
  return (
    '<div class="prv-refused">' +
    ref.glyph +
    ' <b>Whole-record HRV refused</b> — <code>' +
    escapeHTML(String(why)) +
    '</code>. The figures that read “—” on this card are absent for that reason, not low. ' +
    ref.why +
    '</div>'
  );
}
function pulseReviewView(review) {
  var rec = review.recording || {},
    hrv = review.hrv || {},
    t = hrv.time || {},
    pc = hrv.poincare || {};
  var prov = review.provenance || {},
    bh = prov.buildHash || (review.derivedFrom && review.derivedFrom.buildHash) || null,
    gen = _pulseFmtGen(prov.generated || review.generated);
  /* 🎫∅ 2026-12-02-a-badge-disc-sits-beside-a-null-value-with-no-absence-reason — THE DASH STATES
     WHY IT IS A DASH. Every figure on this card wears an evidence disc on its label, and a refused
     figure printed a bare em dash, so the disc graded a metric the reader could not tell from a
     reading the device never took. The shape is the one board #11508 decided: the disc STAYS on the
     label, because the disc grades the metric and not the value, and the absence reason goes in the
     title beside the dash. Hiding the disc was rejected there — an absent badge reads as a bug.
     THE REASON IS THE EXPORT'S OWN, never one this layer invents. `recording.hrvReason` refuses
     exactly five figures (`pulsedex-dsp.js` nulls sdnn, rmssd, pnn50, sd1 and sd2 under
     `_pdRefuses`); mean HR and mean RR publish THROUGH that refusal, so a null there is a different
     absence and takes no part of its story. A null the export explains nowhere says that much and
     stops — the same discipline the timeline takes with an impulse it cannot grade. */
  var hrvWhy = rec.hrvReason ? 'Absent — the whole-record HRV refused with ' + rec.hrvReason + '. ' + pdRefusalWhy(rec.hrvReason).why : null;
  /* `coveragePct` is null when the stream carried no wall clock, because then the record has no
     envelope for the beats to cover (`pulsedex-dsp.js` ties the two nulls together through
     `spanMin`). That absence is the envelope's, not the HRV refusal's. */
  // The successive-difference figures can refuse alone, with their own reason in `hrv.time`.
  var difWhy = hrvWhy || (t.rmssdReason ? 'Absent — ' + pdRefusalWhy(t.rmssdReason).why : null);
  var covWhy = rec.spanMin == null ? 'Absent — the stream carries no wall clock, so the record has no envelope for its beats to cover.' : null;
  var NO_WHY = 'Absent — the export carries no value for this figure and names no reason for it.';
  var vh = function (v, why) {
    if (v != null && !Number.isNaN(v)) return escapeHTML(String(v));
    var txt = why || NO_WHY;
    return '<span class="prv-abs" role="img" title="' + escapeHTML(txt) + '" aria-label="' + escapeHTML(txt) + '">\u2014</span>';
  };
  var h =
    '<div class="prv-banner" role="status">' +
    '<span class="prv-tag"><span class="prv-dot"></span>Review mode</span>' +
    '<span>Loaded from export · <strong>not recomputed</strong>' +
    (review.scrubbed ? ' · <strong>scrubbed for sharing</strong>' : '') +
    '</span>' +
    '<span class="prv-meta">' +
    (bh ? 'built <code>' + escapeHTML(bh) + '</code>' : 'build unknown') +
    (gen ? ' on <code>' + escapeHTML(gen) + '</code>' : '') +
    '</span>' +
    '<span class="prv-spacer"></span>' +
    '<button class="prv-print" type="button" data-act="print">🖨 Save clinical PDF</button></div>';
  h += '<div class="prv-card">';
  h +=
    '<div class="prv-head"><span class="prv-title">PulseDex — HRV review</span>' +
    '<span class="prv-sub">' +
    escapeHTML(rec.modeLabel || rec.mode || 'recording') +
    (rec.durationMin != null ? ' · ' + Math.round(rec.durationMin) + ' min' : '') +
    (rec.beats != null ? ' · ' + evBadge('N (beats)', false) + rec.beats + ' beats' : '') +
    '</span></div>';
  h += '<div class="prv-sec">Impression</div>';
  h +=
    '<div class="prv-imp">' +
    evBadge('rMSSD') +
    'rMSSD ' +
    vh(t.rmssd, difWhy) +
    ' ms · ' +
    evBadge('SDNN') +
    'SDNN ' +
    vh(t.sdnn, hrvWhy) +
    ' ms · ' +
    evBadge('Mean HR') +
    'mean HR ' +
    vh(t.hr, null) +
    ' bpm' +
    (rec.coveragePct != null ? ' · ' + evBadge('Coverage') + 'coverage ' + escapeHTML(rec.coveragePct) + '%' : '') +
    '. Rendered from the export\u2019s stored values — no waveform recomputation.</div>';
  h += pulseReviewRefusal(rec);
  var kpis = [
    ['rMSSD', t.rmssd, 'ms', difWhy],
    ['SDNN', t.sdnn, 'ms', hrvWhy],
    ['Mean HR', t.hr, 'bpm', null],
    ['Mean RR', t.meanRR, 'ms', null],
    ['SD1', pc.sd1, 'ms', difWhy],
    ['SD2', pc.sd2, 'ms', difWhy],
    ['pNN50', t.pnn50, '%', difWhy],
    ['Coverage', rec.coveragePct, '%', covWhy]
  ];
  h +=
    '<div class="prv-sec">Key metrics</div><div class="prv-kpis">' +
    kpis
      .map(function (k) {
        return (
          '<div class="prv-kpi"><div class="k-lab">' +
          (typeof evBadge === 'function' ? evBadge(k[0]) : '') +
          escapeHTML(k[0]) +
          '</div><div class="k-val">' +
          vh(k[1], k[3]) +
          '</div><div class="k-sub">' +
          escapeHTML(k[2]) +
          '</div></div>'
        );
      })
      .join('') +
    '</div>';
  h += '<div class="prv-sec">Event timeline</div>' + pulseReviewTimeline(review.events, review.recording && review.recording.startEpochMs);
  h +=
    '<div class="prv-sec">Raw signal</div>' +
    '<div class="prv-greyed"><strong>RR tachogram &amp; Poincaré scatter not included</strong>Per-beat RR intervals are not carried in the export — review mode shows the derived HRV layer only. Re-run the original RR/IBI recording for the beat-by-beat charts.</div>';
  h +=
    '<div class="prv-disc">' +
    (bh ? 'Provenance · build <code>' + escapeHTML(bh) + '</code>' + (gen ? ' · generated ' + escapeHTML(gen) : '') : 'Provenance · build unknown') +
    '<br><span class="dxl">Tepna · not a medical device.</span> Computes HRV patterns for personal self-quantification; does not diagnose, treat, or monitor any condition.' +
    '</div></div>';
  return h;
}
/* RC-1 — the print chain. Each ancestor of the card up to body is a keeper, the card is the card,
   and body carries the mode class that arms the print rule. Clear removes every mark. */
function _pulseMarkPrintChain(host) {
  if (!host || typeof document === 'undefined') return 0;
  _pulseClearPrintChain();
  host.classList.add('prv-print-card');
  var n = host.parentNode;
  var marked = 0;
  while (n && n.nodeType === 1 && n !== document.body) {
    n.classList.add('prv-print-keep');
    marked += 1;
    n = n.parentNode;
  }
  if (document.body) document.body.classList.add('prv-reviewing');
  return marked;
}
function _pulseClearPrintChain() {
  if (typeof document === 'undefined') return 0;
  var k = document.querySelectorAll ? document.querySelectorAll('.prv-print-keep,.prv-print-card') : [];
  for (var i = 0; i < k.length; i += 1) {
    k[i].classList.remove('prv-print-keep');
    k[i].classList.remove('prv-print-card');
  }
  if (document.body) document.body.classList.remove('prv-reviewing');
  return k.length;
}
// DOM glue: inject CSS, create/populate the review container, mark body has-data.
function pulseRenderReview(review) {
  if (typeof document === 'undefined' || !review) return;
  _pulseInjectReviewCSS();
  var host = document.getElementById('pulseReviewCard');
  if (!host) {
    host = document.createElement('section');
    host.id = 'pulseReviewCard';
    if (host.setAttribute) host.setAttribute('data-dx-result', ''); // the shell reads this mark: the page is not empty
    // Above the blocks of a loaded recording, so no date and no chart of that recording stands over this card.
    var anchor = document.getElementById('slKPI') || document.getElementById('ctxBanner');
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(host, anchor);
    } else {
      var main = document.querySelector('main') || document.body;
      main.insertBefore(host, main.firstChild);
    }
  }
  host.innerHTML = pulseReviewView(review);
  host.style.display = '';
  _pulseMarkPrintChain(host);
  try {
    document.body.classList.add('has-data');
    if (window.PulseLook) window.PulseLook.state(); // with no recording behind the card, its empty blocks do not show
  } catch {}
}
function pulseClearReview() {
  try {
    window._pulseReview = null;
  } catch {}
  var host = document.getElementById('pulseReviewCard');
  if (host) {
    host.innerHTML = '';
    host.style.display = 'none';
  }
  _pulseClearPrintChain();
}
// F5 (SELF-INGEST-FOLLOWUPS-II): fleet convention — the review renderer is reachable via the node
// namespace (<Node>.reviewView / .renderReview) so the suite's live review probe (and any global
// caller) can drive it. dsp loads first, so window.PulseDex exists here.
try {
  if (typeof window !== 'undefined' && window.PulseDex) {
    window.PulseDex.reviewView = pulseReviewView;
    window.PulseDex.renderReview = pulseRenderReview;
    window.PulseDex.tanakaHRmax = tanakaHRmax; // §RN render-harness: testable Tanaka HRmax
    window.PulseDex.trendCaption = pdTrendCaption; // §RN render-harness: the trend's window count
    window.PulseDex.reviewRefusal = pulseReviewRefusal; // §RN render-harness: A7's reloaded-card note
  }
} catch (_rvx) {}

// ESM-MIGRATION deep-3: render is now an ES module, so its top-level declarations are
// module-scoped. Publish the cross-file surface — pulsedex-overview / -app (and the suite's
// live probes) resolve these as bare globals through window at call time. Mirrors
// pulsedex-overview.js's existing "expose for inline handlers" block.
Object.assign(window, {
  pdGradeHold,
  pdShortReading,
  pdNotScored,
  pdBand,
  pdNorm,
  pdAbsGrade,
  pdRespGrade,
  pdKeptPct,
  pdKeptGrade,
  pdIntegrityGrade,
  pdSignalLine,
  pdOkLine,
  pdCsvNote,
  evBadge,
  _tpTxt,
  tierBadge, // the compare card in pulsedex-app.js calls it by its bare name
  reRender,
  renderContext,
  renderGraphs,
  pdTrendCaption,
  pdCaptionWords,
  renderANS,
  renderTable,
  wtRowObj,
  wtRefLabel,
  renderWTTable,
  pulseRenderReview,
  pulseClearReview,
  WT_COLS,
  EXTRA_COLS
});
