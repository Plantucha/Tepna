/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   GlucoDex · APP  (glucodex-app.js)
   ────────────────────────────────────────────────────────────────────────
   Glue: CGM ingest (CSV / synthetic) · pipeline orchestration · UI population ·
   the FUSION engine (ingest an ECGDex JSON → autonomic-risk vector →
   autonomic⟷glycemic plot → emit Ganglior events AND write the
   producer-side correlation back for ECGDex's reserved slot) · all exports.
   Depends on window.GLUDSP, window.GLUUI, window.GLUProfile.
   ════════════════════════════════════════════════════════════════════════ */
// ESM-MIGRATION Phase 1: app is the ES-module entry. It imports the render surface (load-bearing) and
// side-effect-imports the profile module (which publishes window.GLUProfile, read below). The DSP +
// registry stay classic globals (co-loaded raw by the orchestrators + both test runners), so DSP is
// still read off window.GLUDSP here.
import { GLUDSP } from './glucodex-dsp.js';
import { GLUUI } from './glucodex-render.js';
import './glucodex-profile.js';

(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const DSP = GLUDSP,
    UI = GLUUI;
  let RESULT = null,
    SCOPE = null,
    ECGJSON = null,
    FUSION = null,
    LASTPARSED = null,
    NUTRITION = null;
  let CORR = { levelSessions: false, deDrift: false };
  let MEALS = [];
  try {
    MEALS = JSON.parse(localStorage.getItem('glucodex_meals') || '[]');
  } catch {
    MEALS = [];
  }
  function saveMeals() {
    try {
      localStorage.setItem('glucodex_meals', JSON.stringify(MEALS));
    } catch {}
  }

  // analyze with the profile's optional lab-A1c sensor-bias calibration folded in:
  // run once uncalibrated to read the true sensor mean, then (if requested) re-run with
  // the offset that aligns sensor mean to the lab-A1c-implied average glucose.
  function analyzeWithProfile(parsed, prog) {
    const baseOpts = { mealMarkers: MEALS, nutrition: NUTRITION, levelSessions: CORR.levelSessions, deDrift: CORR.deDrift };
    let r = DSP.analyze(parsed, prog, baseOpts);
    const p = window.GLUProfile ? window.GLUProfile.getProfile() : null;
    if (p && p.calib && p.a1c > 0) {
      // ∅ with no mean there is no bias to correct
      const bias = r.mean == null ? 0 : Math.round(28.7 * p.a1c - 46.7 - r.mean);
      if (Math.abs(bias) >= 1) {
        r = DSP.analyze(parsed, null, Object.assign({}, baseOpts, { biasOffset: bias }));
      }
    }
    return r;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  INGEST
  // ════════════════════════════════════════════════════════════════════════
  /* THE NEWEST ACT OWNS THE PAGE, whichever read ends last (the `SEQ` pattern of `eegdex-app.js`).
     `SEQ` counts each drop, each synthetic run and each Clear all, and `VIEW_SEQ` is the count of the
     act that owns the page. This page holds one recording, so an older read that ends late writes
     nothing. The chip takes the file name when the figures of that file are on the page, so it never
     names a file above the figures of another. A refused file is named in its own message. */
  let SEQ = 0,
    VIEW_SEQ = 0;
  function loadCSV(file) {
    const seq = ++SEQ;
    progress(6, 'Reading ' + (file.size / 1e6).toFixed(2) + ' MB…');
    const fr = new FileReader();
    fr.onload = (e) => {
      setTimeout(() => {
        if (seq < VIEW_SEQ) return;
        var _txt = e.target.result;
        // SELF-INGEST: a GlucoDex ganglior.node-export among the input → review mode (a faithful VIEW of the
        // stored glucose summary, no recompute); a foreign export shows the redirect message.
        try {
          if (typeof glucoClearReview === 'function') glucoClearReview();
        } catch (_gc) {}
        var _j = null;
        try {
          _j = JSON.parse(_txt);
        } catch (_pe) {}
        if (_j && _j.schema && _j.schema.name === 'ganglior.node-export') {
          var _res = window.GlucoDex && typeof window.GlucoDex.loadOwnExport === 'function' ? window.GlucoDex.loadOwnExport(_j) : null;
          if (_res && _res.ok) {
            VIEW_SEQ = seq;
            showChip(file.name);
            if (typeof glucoRenderReview === 'function') glucoRenderReview(_res);
            showOK('Loaded GlucoDex export \u2014 review mode (not recomputed).');
            progress(0, '');
            $('prog').classList.remove('show');
            return;
          }
          if (_res && _res.reason === 'foreign-node') {
            showErr(_res.message);
            progress(0, '');
            $('prog').classList.remove('show');
            return;
          }
          // not a GlucoDex envelope kind \u2014 fall through to the CSV path (which reports if unreadable).
        }
        let parsed;
        try {
          parsed = DSP.parseCSV(_txt);
          parsed.source = 'file';
        } catch (err) {
          showErr(file.name + ': ' + (err.message || String(err)));
          progress(0, '');
          $('prog').classList.remove('show');
          return;
        }
        VIEW_SEQ = seq;
        runPipeline(parsed, file.name);
      }, 20);
    };
    // An unreadable file names itself (Shrike report 2313 A1); the reader had no error handler.
    fr.onerror = () => {
      if (seq < VIEW_SEQ) return;
      showErr('Could not read ' + file.name + (fr.error && fr.error.message ? ': ' + fr.error.message : '') + '.');
      progress(0, '');
      $('prog').classList.remove('show');
    };
    fr.readAsText(file);
  }
  // Synthetic CGM via the SHARED patient engine (dex-patient-gen.js → SYNTH.renderGlucoAll),
  // so a GlucoDex synthetic patient is the SAME person OxyDex/HRVDex/etc. generate and fuses
  // in the Integrator. 'predm' reuses the baseline-OSA patient with an elevated fasting
  // baseline (glucBaseMmol) so the glycemic readout reads pre-diabetic.
  function genSynthetic() {
    if (!window.DexPatientGen || !window.SYNTH || typeof SYNTH.renderGlucoAll !== 'function') {
      showErr('Synthetic generator unavailable');
      return;
    }
    const sel = $('genScenario').value;
    const daysEl = $('genDays');
    const days = daysEl ? +daysEl.value : 7;
    const profile = sel === 'predm' ? 'baseline' : sel;
    const opts = sel === 'predm' ? { glucBaseMmol: 6.6 } : null;
    const r = DexPatientGen.resolve(profile, days, opts);
    if (!r) {
      showErr('Synthetic generator unavailable');
      return;
    }
    VIEW_SEQ = ++SEQ;
    progress(4, 'Synthesizing ' + days + ' days of CGM…');
    showChip(sel === 'predm' ? 'synthetic · ' + days + '-day · pre-diabetes' : DexPatientGen.chip(r));
    setTimeout(() => {
      try {
        const csv = SYNTH.renderGlucoAll(r.tls);
        const parsed = DSP.parseCSV(csv);
        parsed.source = 'synthetic';
        runPipeline(parsed);
      } catch (err) {
        showErr(err.message || String(err));
        progress(0, '');
        $('prog').classList.remove('show');
      }
    }, 30);
  }

  function runPipeline(parsed, fileName) {
    clearAlerts();
    LASTPARSED = parsed;
    setTimeout(() => {
      let r;
      try {
        r = analyzeWithProfile(parsed, progress);
      } catch (err) {
        showErr(err.message || String(err));
        progress(0, '');
        $('prog').classList.remove('show');
        return;
      }
      RESULT = r;
      if (fileName) showChip(fileName);
      // if a fusion JSON was already loaded, recompute against this recording
      if (ECGJSON) {
        try {
          FUSION = computeFusion(r, ECGJSON);
          r.fusion = FUSION;
        } catch {
          FUSION = null;
        }
      }
      r.events = r.events.concat(FUSION && FUSION.events ? FUSION.events : []);
      renderAll(r);
      document.body.classList.add('has-data');
      $('mealCard').style.display = 'block';
      $('exportBar').classList.add('show');
      showOK(
        'Analyzed ' +
          r.nReadings.toLocaleString() +
          ' readings · ' +
          /* §∅ — `durDays >= 1` is FALSE for a null, and the old else-branch then printed
             `Math.round(null / 60) + ' h'` = `0 h`: a fabricated zero standing in for a day count the
             node withheld. `UI.durText` states the refusal and names the node's token. */
          (r.durDays != null && r.durDays < 1 ? UI.activeText(r) : UI.durText(r)) +
          ' · ' +
          r.pctActive +
          '% sensor active · GMI ' +
          UI.pctText(r.gmi)
      );
      setTimeout(() => {
        $('prog').classList.remove('show');
        $('proc').textContent = '';
      }, 700);
    }, 20);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SELF-INGEST review mode (SELF-INGEST-FOLLOWUPS · GlucoDex enrich-first pass)
  //  Renders GlucoDex's OWN reloaded export as a faithful clinical VIEW from the
  //  stored `glucose` summary block (mean/GMI/CV/TIR/MODD/ADRR/dawn) + events.
  //  No recompute, no re-stamp; the full-resolution per-reading trace is greyed.
  // ════════════════════════════════════════════════════════════════════════
  /* The band of a metric is one row of the registry, so the card and the table cannot disagree. */
  const bandOf = (id, v, of) => window.GlucoRegistry.bandOf(id, v, of);
  /* MODD over less than 2 days compares minutes of overlap, not days. The value and its pair count stay;
     the grade waits for the 2 days. A record of no known length gets no grade. */
  const moddBand = (r) => (r.durDays != null && r.durDays >= 2 ? bandOf('modd', r.modd) : 'neutral');
  const moddCount = (r) => (r.moddPairs == null ? '' : ' · ' + r.moddPairs.toLocaleString() + ' pairs');
  /* `bias` is lab-implied mean less sensor mean, so + means that the sensor reads LOW. A bare "+38" reads
     as the opposite; the words carry the direction. */
  const biasText = (b) => (b === 0 ? '0' : 'reads ' + window.GluDisp.spread(Math.abs(b)) + (b > 0 ? ' low' : ' high'));
  /* GD-1 D2 · under 14 d of wear the GMI reads the registry's short-record label, so it carries the badge `gmiShort`
     holds. The literal stands when the registry is absent. */
  function gmiLabel(r) {
    if (r.gmiDays == null || r.gmiDays >= 14) return 'GMI';
    const R = window.GlucoRegistry;
    return (R && R.REGISTRY && R.REGISTRY.gmiShort && R.REGISTRY.gmiShort.label) || 'GMI (under 14 d)';
  }
  function _gesc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function _glucoFmtGen(g) {
    if (!g) return '';
    try {
      return String(g).replace('T', ' ').replace(/\..*$/, '').replace(/Z$/, ' UTC');
    } catch {
      return String(g);
    }
  }
  function _glucoInjectReviewCSS() {
    if (typeof document === 'undefined' || document.getElementById('gluco-selfingest-css')) return;
    var css =
      '' +
      '#glucoReviewCard{margin:0 0 22px}' +
      '.grv-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.28);font-size:13px;color:var(--text2,#9FB0C3);line-height:1.5}' +
      '.grv-tag{display:inline-flex;align-items:center;gap:6px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#F59E0B)}' +
      '.grv-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#F59E0B)}' +
      '.grv-meta code{font-family:ui-monospace,monospace;color:var(--text2,#9FB0C3)}' +
      '.grv-spacer{flex:1 1 auto}' +
      '.grv-print{display:inline-flex;align-items:center;gap:7px;cursor:pointer;padding:8px 15px;border-radius:9px;border:1px solid rgba(61,224,208,.4);background:rgba(61,224,208,.12);color:var(--teal,#3DE0D0);font-size:12.5px;font-weight:700}' +
      '.grv-card{padding:24px 26px;border-radius:14px;background:var(--surface,#10151D);border:1px solid var(--border,#1f2e45)}' +
      '.grv-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--border,#1f2e45)}' +
      '.grv-title{font-size:19px;font-weight:800;color:var(--text,#E6EDF5)}' +
      '.grv-sub{font-size:13px;color:var(--text3,#5E7187)}' +
      '.grv-sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text3,#5E7187);margin:18px 0 9px}' +
      '.grv-imp{font-size:14px;line-height:1.55;color:var(--text2,#9FB0C3)}' +
      '.grv-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}' +
      '.grv-kpi{padding:12px 14px;border-radius:10px;background:var(--surface2,#0C0F15);border:1px solid var(--border,#1f2e45)}' +
      '.grv-kpi .k-lab{font-size:11px;color:var(--text3,#5E7187);margin-bottom:5px}' +
      '.grv-kpi .k-val{font-size:21px;font-weight:800;color:var(--text,#E6EDF5)}' +
      '.grv-kpi .k-sub{font-size:10.5px;color:var(--text3,#5E7187);margin-top:3px}' +
      '.grv-tl{display:flex;flex-direction:column;border:1px solid var(--border,#1f2e45);border-radius:10px;overflow:hidden}' +
      '.grv-tlrow{display:grid;grid-template-columns:84px 1fr auto;align-items:center;gap:10px;padding:8px 13px;font-size:12.5px;border-top:1px solid var(--border,#1f2e45)}' +
      '.grv-tlrow:first-child{border-top:none}' +
      '.grv-tlrow .tl-t{font-family:ui-monospace,monospace;color:var(--text3,#5E7187);font-size:12px}' +
      '.grv-tlrow .tl-conf{color:var(--text3,#5E7187);font-family:ui-monospace,monospace;font-size:11.5px;text-align:right}' +
      '.grv-none{font-size:13px;color:var(--text3,#5E7187);font-style:italic;padding:6px 2px}' +
      '.grv-greyed{border:1px dashed var(--border,#1f2e45);border-radius:12px;padding:20px;margin-top:4px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.012) 0 10px,transparent 10px 20px);color:var(--text3,#5E7187);font-size:12.5px;text-align:center}' +
      '.grv-greyed strong{display:block;color:var(--text2,#9FB0C3);font-size:13px;margin-bottom:4px}' +
      '.grv-disc{margin-top:20px;padding-top:14px;border-top:1px solid var(--border,#1f2e45);font-size:11px;line-height:1.55;color:var(--text3,#5E7187)}' +
      '.grv-disc .dxl{font-weight:700;color:var(--text2,#9FB0C3)}' +
      /* RC-1 — the print rule read `body.has-data > *:not(#glucoReviewCard)`, but the card sits
         under `.app-shell` and `main`, so the rule hid the card's ancestor and printed none of the
         card. The renderer now marks each ancestor up to body as `.grv-print-keep` and the card as
         `.grv-print-card`, and the rule hides the non-keepers at each level. The HRVDex remedy
         (HV-A1) is the model. */
      '@media print{' +
      'body.grv-reviewing > *:not(.grv-print-keep){display:none !important}' +
      'body.grv-reviewing .grv-print-keep > *:not(.grv-print-keep):not(.grv-print-card){display:none !important}' +
      '#glucoReviewCard .grv-print{display:none !important}}';
    var st = document.createElement('style');
    st.id = 'gluco-selfingest-css';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }
  function glucoReviewTimeline(events, t0Ms) {
    var evs = Array.isArray(events) ? events.slice() : [];
    if (!evs.length) return '<div class="grv-none">No scored events in this export.</div>';
    // Clock Contract §6 + §∅ — the producer ordered these on the rebuilt key already. The former
    // `(a.tMs || 0)` key here sorted a `t`-only event as 1970-01-01 and undid that order, so this view
    // reads the DSP's own function. With no key function reachable the producer's order stands.
    if (DSP && typeof DSP.sortEventsByClock === 'function') evs = DSP.sortEventsByClock(evs, typeof t0Ms === 'number' && isFinite(t0Ms) ? t0Ms : null);
    var CAP = 40,
      shown = evs.slice(0, CAP);
    var nm = function (e) {
      return e.impulse === 'dawn_surge' ? 'Dawn surge' : e.impulse === 'nocturnal_hypo' ? 'Nocturnal hypo' : e.impulse === 'glucose_excursion' ? 'Glucose excursion' : e.impulse || 'event';
    };
    var h =
      '<div class="grv-tl">' +
      shown
        .map(function (e) {
          var when = e.t || '\u2014';
          return (
            '<div class="grv-tlrow"><span class="tl-t">' +
            _gesc(when) +
            '</span><span>' +
            _gesc(nm(e)) +
            '</span><span class="tl-conf">conf ' +
            _gesc(e.conf != null ? e.conf : '\u2014') +
            '</span></div>'
          );
        })
        .join('') +
      '</div>';
    if (evs.length > CAP) h += '<div class="grv-none">+ ' + (evs.length - CAP) + ' more events</div>';
    return h;
  }
  /* THE NINE FIGURES OF THE REVIEW PAGE, FROM EITHER EXPORT (board #31079). The export for the Integrator holds them in
     `glucose`. The JSON button writes `glycemic`, `variability` and `patterns`, with other names. Each figure is { v, why }:
     `why` is null beside a value. A key that is not there and a key that holds null are two different reasons. */
  function glucoReviewFigures(review) {
    var raw = review.raw || {},
      g = review.glucose || raw.glucose || null,
      gly = g || raw.glycemic,
      spread = g || raw.variability,
      ranges = g ? g.tir : gly && gly.timeInRanges,
      dawn = g ? g.dawn : raw.patterns && raw.patterns.dawnPhenomenon;
    var read = function (o, key) {
      var v = o ? o[key] : undefined;
      return Number.isFinite(v) ? { v: v, why: null } : { v: null, why: v === null ? 'not measured' : 'not in this export' };
    };
    // a sum needs both parts: an absent part is not a 0
    var sum = function (a, b) {
      return a.why || b.why ? { v: null, why: a.why || b.why } : { v: +(a.v + b.v).toFixed(1), why: null };
    };
    var range = function (node, button) {
      return read(ranges, g ? node : button);
    };
    var rise = read(dawn, g ? 'medianDelta' : 'medianRiseMgdl');
    return {
      mean: read(gly, 'mean'),
      gmi: read(gly, 'gmi'),
      cv: read(gly, 'cv'),
      tir: range('tir', 'tir_70to180'),
      below: sum(range('tbr1', 'tbr1_54to69'), range('tbr2', 'tbr2_under54')),
      above: sum(range('tar1', 'tar1_181to250'), range('tar2', 'tar2_over250')),
      modd: read(spread, 'modd'),
      adrr: read(spread, 'adrr'),
      // `present: false` is a measured answer: the median rise is under the limit of the app
      dawn: dawn && dawn.present === false ? { v: 'none', why: null, sub: 'the median rise is under 20 mg/dL' } : rise.why ? rise : { v: '+' + rise.v, why: null }
    };
  }
  function glucoReviewView(review) {
    var g = review.glucose || {},
      rec = review.recording || {},
      fig = glucoReviewFigures(review);
    var prov = review.provenance || {},
      bh = prov.buildHash || (review.derivedFrom && review.derivedFrom.buildHash) || null,
      gen = _glucoFmtGen(prov.generated || review.generated);
    var nv = function (f) {
      return f.why ? '\u2014' : f.v;
    };
    var h =
      '<div class="grv-banner" role="status">' +
      '<span class="grv-tag"><span class="grv-dot"></span>Review mode</span>' +
      '<span>Loaded from export \u00b7 <strong>not recomputed</strong>' +
      (review.scrubbed ? ' \u00b7 <strong>scrubbed for sharing</strong>' : '') +
      '</span>' +
      '<span class="grv-meta">' +
      (bh ? 'built <code>' + _gesc(bh) + '</code>' : 'build unknown') +
      (gen ? ' on <code>' + _gesc(gen) + '</code>' : '') +
      '</span>' +
      '<span class="grv-spacer"></span>' +
      '<button class="grv-print" type="button" data-act="print">\ud83d\udda8 Save clinical PDF</button></div>';
    h += '<div class="grv-card">';
    h +=
      '<div class="grv-head"><span class="grv-title">GlucoDex \u2014 CGM review</span>' +
      '<span class="grv-sub">' +
      _gesc(g.tier || rec.tier || rec.source || 'recording') +
      (rec.events != null ? ' \u00b7 ' + _gesc(rec.events) + ' events' : '') +
      '</span></div>';
    h += '<div class="grv-sec">Impression</div>';
    h +=
      '<div class="grv-imp">Mean ' +
      _gesc(nv(fig.mean)) +
      ' mg/dL \u00b7 GMI ' +
      _gesc(nv(fig.gmi)) +
      '% \u00b7 TIR ' +
      _gesc(nv(fig.tir)) +
      '% \u00b7 CV ' +
      _gesc(nv(fig.cv)) +
      '%. Rendered from the export\u2019s stored glycemic summary \u2014 no re-analysis of the raw trace.</div>';
    var kpis = [
      ['Mean glucose', fig.mean, 'mg/dL'],
      ['GMI', fig.gmi, '%'],
      ['Time in Range', fig.tir, '% (70\u2013180)'],
      ['Time Below', fig.below, '% (<70)'],
      ['Time Above', fig.above, '% (>180)'],
      ['CV', fig.cv, '%'],
      ['MODD', fig.modd, 'mg/dL'],
      ['ADRR', fig.adrr, 'risk'],
      ['Dawn rise', fig.dawn, 'mg/dL']
    ];
    h +=
      '<div class="grv-sec">Key metrics</div><div class="grv-kpis">' +
      kpis
        .map(function (k) {
          return (
            '<div class="grv-kpi"><div class="k-lab">' +
            (typeof evBadge === 'function' ? evBadge(k[0]) : '') +
            _gesc(k[0]) +
            '</div><div class="k-val">' +
            _gesc(nv(k[1])) +
            '</div><div class="k-sub">' +
            _gesc(k[1].why || k[1].sub || k[2]) +
            '</div></div>'
          );
        })
        .join('') +
      '</div>';
    var _rvT0 = review.recording && typeof review.recording.startEpochMs === 'number' ? review.recording.startEpochMs : null;
    h += '<div class="grv-sec">Event timeline</div>' + glucoReviewTimeline(review.events, _rvT0);
    h +=
      '<div class="grv-sec">Raw signal</div>' +
      '<div class="grv-greyed"><strong>Full-resolution CGM trace not included</strong>Per-reading glucose samples are not carried in the export \u2014 review mode shows the derived glycemic summary only. Re-run the original CGM file for the full AGP + daily-overlay charts.</div>';
    h +=
      '<div class="grv-disc">' +
      (bh ? 'Provenance \u00b7 build <code>' + _gesc(bh) + '</code>' + (gen ? ' \u00b7 generated ' + _gesc(gen) : '') : 'Provenance \u00b7 build unknown') +
      '<br><span class="dxl">Tepna \u00b7 not a medical device.</span> Computes glycemic patterns for personal self-quantification; does not diagnose, treat, or monitor any condition.' +
      '</div></div>';
    return h;
  }
  /* RC-1 — the print chain. Each ancestor of the card up to body is a keeper, the card is the card,
     and body carries the mode class that arms the print rule. Clear removes every mark. */
  function _glucoMarkPrintChain(host) {
    if (!host || typeof document === 'undefined') return 0;
    _glucoClearPrintChain();
    host.classList.add('grv-print-card');
    var n = host.parentNode;
    var marked = 0;
    while (n && n.nodeType === 1 && n !== document.body) {
      n.classList.add('grv-print-keep');
      marked += 1;
      n = n.parentNode;
    }
    if (document.body) document.body.classList.add('grv-reviewing');
    return marked;
  }
  function _glucoClearPrintChain() {
    if (typeof document === 'undefined') return 0;
    var k = document.querySelectorAll ? document.querySelectorAll('.grv-print-keep,.grv-print-card') : [];
    for (var i = 0; i < k.length; i += 1) {
      k[i].classList.remove('grv-print-keep');
      k[i].classList.remove('grv-print-card');
    }
    if (document.body) document.body.classList.remove('grv-reviewing');
    return k.length;
  }
  function glucoRenderReview(review) {
    if (typeof document === 'undefined' || !review) return;
    _glucoInjectReviewCSS();
    var host = document.getElementById('glucoReviewCard');
    if (!host) {
      host = document.createElement('section');
      host.id = 'glucoReviewCard';
      var anchor = document.getElementById('scopeSection');
      if (anchor && anchor.parentNode) {
        anchor.parentNode.insertBefore(host, anchor);
      } else {
        var m = document.querySelector('main') || document.body;
        m.insertBefore(host, m.firstChild);
      }
    }
    host.innerHTML = glucoReviewView(review);
    host.style.display = '';
    _glucoMarkPrintChain(host);
    try {
      document.body.classList.add('has-data');
    } catch {}
  }
  function glucoClearReview() {
    var h = document.getElementById('glucoReviewCard');
    if (h) {
      h.innerHTML = '';
      h.style.display = 'none';
    }
    _glucoClearPrintChain();
  }
  // F5 (SELF-INGEST-FOLLOWUPS-II): fleet convention — the review renderer is reachable via the node
  // namespace (<Node>.reviewView / .renderReview) so the suite's live review probe (and any global
  // caller) can drive it; the bare names stay IIFE-local.
  try {
    if (typeof window !== 'undefined' && window.GlucoDex) {
      window.GlucoDex.reviewView = glucoReviewView;
      window.GlucoDex.renderReview = glucoRenderReview;
    }
  } catch (_rvx) {}

  // ════════════════════════════════════════════════════════════════════════
  //  RENDER
  // ════════════════════════════════════════════════════════════════════════
  function renderAll(r) {
    $('scopeSection').style.display = 'block';
    if (!SCOPE) {
      SCOPE = new UI.GlucoScope($('gluCanvas'), $('gluMini'));
      SCOPE.onView = updateScopeReadout;
    }
    SCOPE.light = document.body.classList.contains('light');
    SCOPE.setData(r);
    /* The readout converts CELLS to minutes, so it takes the scope's own grid step — `r.cadence`
       is the measurement and is null on an unmeasurable export, which made the span read `NaN`. */
    updateScopeReadout(SCOPE.view, SCOPE.cad, r.series.N, r.series.gT);

    if (window.GLUProfile) window.GLUProfile.render(r); // personalises r + hero (before KPI/table use it)
    renderContext(r);
    renderSensor(r); // the sensor facts stand before every result (owner, 2026-11-14)
    renderKPI(r);
    renderQuality(r);
    renderSessions(r);
    renderAGP(r);
    renderVariability(r);
    renderPatterns(r);
    renderPPGR(r);
    renderNutrition(r);
    renderDaily(r);
    renderFusion(r);
    renderGanglior(r);
    renderTable(r);

    $('sidebarDataCard').style.display = 'block';
    $('sidebarDataInfo').innerHTML =
      (r.source === 'synthetic' ? 'Synthetic CGM' : 'CGM file') +
      '<br>' +
      r.nReadings.toLocaleString() +
      ' readings · ' +
      UI.cadText(r) +
      ' · GMI ' +
      UI.pctText(r.gmi) +
      '<br>' +
      r.pctActive +
      '% sensor active';
  }

  /* `stepMin` is the GRID step (the cell spacing), never the measured cadence: both figures below
     are cell counts converted to time, and the grid exists even when the rate was unmeasurable. */
  function updateScopeReadout(view, stepMin, N, gT) {
    const cad = stepMin;
    const t0 = gT[Math.max(0, Math.floor(view.start))],
      t1 = gT[Math.min(N - 1, Math.floor(view.start + view.span))];
    const spanH = (view.span * cad) / 60;
    const fmt = (ms) => {
      const d = new Date(ms);
      return d.getUTCMonth() + 1 + '/' + d.getUTCDate() + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
    };
    $('scopeReadout').innerHTML =
      `<span>window <b>${fmt(t0)} – ${fmt(t1)}</b></span><span>span ${spanH < 24 ? spanH.toFixed(1) + ' h' : (spanH / 24).toFixed(1) + ' d'}</span><span>${((N * cad) / 1440).toFixed(1)} d total</span>`;
  }

  const sevTIR = (v) => (v == null ? 'neutral' : v >= 70 ? 'ok' : v >= 50 ? 'warn' : 'bad');

  function renderContext(r) {
    const tierColor = { partial: 'warn', 'multi-day': 'ok', agp: 'ok' }[r.tier] || 'neutral';
    let notes = '';
    if (r.tier === 'partial')
      notes = '<div class="ctx-note">⚠ Under 24 h — mean glucose, GMI, SD, CV and basic TIR are valid; MODD, dawn-trend and AGP percentile bands need more days and are withheld or flagged.</div>';
    else if (r.tier === 'multi-day')
      notes =
        '<div class="ctx-note">Full TIR/TAR/TBR, MAGE, CONGA, GVP and dawn-phenomenon are valid at this length. AGP percentile bands shown but firm up at ≥14 days (international consensus).</div>';
    else if (r.tier === 'unknown') notes = '<div class="ctx-note">⚠ Unknown span — the active duration was not measured, so no length tier applies. Read each metric with its own reading count.</div>';
    else notes = '<div class="ctx-note">≥14 days — the AGP reporting standard. Percentile envelope, MODD and a robust GMI are all on solid footing.</div>';
    /* §∅ — the refusal note LEADS the banner, so a withheld rate cannot hide behind the tier prose
       that a measured record shows. It is empty on a measured cadence, by construction. */
    notes = UI.cadNote(r) + notes;
    let calibNote = '';
    if (r.calib) {
      if (r.calib.applied)
        calibNote = `<div class="ctx-note" style="color:var(--green)">🧪 <b>Lab-A1c calibration applied:</b> every reading shifted <b>${r.calib.appliedOffset > 0 ? '+' : ''}${window.GluDisp.delta(r.calib.appliedOffset)} ${window.GluDisp.label()}</b> so the sensor mean matches the ${window.GluDisp.val(r.calib.labEAG)} ${window.GluDisp.label()} average your ${r.profile.a1c}% lab A1c implies (ADAG eAG = 28.7·A1c − 46.7). All metrics below reflect the corrected trace.</div>`;
      else if (r.calib.magnitude !== 'small')
        calibNote = `<div class="ctx-note" style="color:var(--amber)">⚠ <b>Sensor bias detected:</b> your sensor mean (${window.GluDisp.val(r.calib.sensorMean)} ${window.GluDisp.label()}) sits <b>${window.GluDisp.spread(Math.abs(r.calib.bias))} ${window.GluDisp.label()} ${r.calib.bias > 0 ? 'below' : 'above'}</b> the ${window.GluDisp.val(r.calib.labEAG)} ${window.GluDisp.label()} your ${r.profile.a1c}% lab A1c implies — so GMI/eA1c may read ${r.calib.bias > 0 ? 'optimistically' : 'pessimistically'}. Tick <i>Calibrate trace to lab A1c</i> in your profile to correct it.</div>`;
    }
    $('ctxBanner').innerHTML = `<div class="ctx-main">
      <div><div class="ctx-mode">${r.tierLabel} recording</div>
      <div class="ctx-why">${UI.durText(r)} · ${r.nReadings.toLocaleString()} readings${r.nBridged ? ` (${r.nBridged.toLocaleString()} of the analysed cells are bridged across short gaps)` : ''} · ${UI.cadText(r)} · ${r.pctActive}% sensor active${UI.gridText(r)}</div></div>
      <div class="ctx-conf ${tierColor}">${r.tierMsg}</div>
    </div>${notes}${calibNote}`;
    $('ctxBanner').style.display = 'flex';
  }

  /* THE SHARED SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7). The slab lives in
     `sq-table.js`, which GlucoDex.src.html loads before this module. `lineChart` is a NAMED REFUSAL:
     one clock reaches this node, so there is no rate profile to draw. */
  let _sqUi = null;
  function sensorHtml(r) {
    if (typeof SQTable === 'undefined') throw new Error('sq-table.js is absent from this page, so the signal-quality table cannot be drawn');
    if (!_sqUi)
      _sqUi = SQTable.makeTable({
        badge: (id) => {
          const e = window.MetricRegistry.entry(window.GlucoRegistry.REGISTRY, id);
          return window.MetricRegistry.badge(e.evidence, e.cite);
        },
        lineChart: () => {
          throw new Error('GlucoDex wires no drift panel: one clock reaches this node and no rate profile');
        },
        colors: {}
      });
    const sq = window.GLUDSP.signalQuality(r);
    return _sqUi.sqTable(sq, sq ? null : window.GLUDSP.SQ_NO_CENSUS);
  }
  function renderSensor(r) {
    let h;
    try {
      h = sensorHtml(r);
    } catch (e) {
      // ∅ a table that cannot be drawn says so; it never leaves a silent hole above the results
      h = '<div class="q-note">Signal-quality table error: ' + _gesc((e && e.message) || String(e)) + '</div>';
    }
    $('sensorCard').innerHTML = h;
    $('sensorSection').style.display = 'block';
  }

  function renderKPI(r) {
    // ∅ `null + null` is 0, so an absent part gives no sum: the tile prints a dash, never `0%`
    const partSum = (a, b) => (a == null || b == null ? null : a + b);
    const below = partSum(r.tir.tbr1, r.tir.tbr2),
      above = partSum(r.tir.tar1, r.tir.tar2);
    // Metabolic Age REMOVED 2026-06-21 (external-review WP-A)
    const personalized = [
      {
        l: 'Stability Score',
        v: r.stabilityScore == null ? '—' : r.stabilityScore,
        sub: 'TIR+CV+hypo · 0–100',
        s: r.stabilityScore == null ? 'neutral' : r.stabilityScore >= 65 ? 'ok' : r.stabilityScore >= 50 ? 'warn' : 'bad'
      },
      {
        l: gmiLabel(r),
        v: UI.pctText(r.gmi),
        sub: 'lab-A1c proxy' + (r.gmiDays == null ? '' : ' · ' + r.gmiDays + ' d of wear'),
        s: bandOf('gmi', r.gmi, r.mean)
      },
      { l: 'Est. HbA1c', v: UI.pctText(r.ea1c), sub: 'ADAG · differs from GMI', s: bandOf('ea1c', r.ea1c, r.mean) }
    ];
    if (r.gmiCheck)
      personalized.push({ l: 'GMI vs Lab', v: (r.gmiCheck.delta > 0 ? '+' : '') + r.gmiCheck.delta + '%', sub: 'GMI ' + r.gmi + ' vs lab ' + r.gmiCheck.lab, s: r.gmiCheck.agree ? 'ok' : 'warn' });
    if (r.calib) {
      if (r.calib.applied)
        personalized.push({ l: 'Calibrated', v: (r.calib.appliedOffset > 0 ? '+' : '') + window.GluDisp.delta(r.calib.appliedOffset), sub: window.GluDisp.label() + ' · lab-A1c shift', s: 'ok' });
      else if (r.calib.magnitude !== 'small') personalized.push({ l: 'Sensor bias', v: biasText(r.calib.bias), sub: window.GluDisp.label() + ' vs lab A1c', s: 'warn' });
    }
    if (r.fusion && r.fusion.morph && r.fusion.morph.qtc != null)
      personalized.push({
        l: 'QTc (ECGDex)',
        v: r.fusion.morph.qtc,
        sub: r.fusion.morph.hypoQtcRisk === 'elevated' ? '⚠ hypo⟷QTc risk' : 'ms · ' + r.fusion.morph.qtcMethod,
        s: r.fusion.morph.hypoQtcRisk === 'elevated' ? 'bad' : r.fusion.morph.qtcProlonged ? 'warn' : 'ok'
      });
    const items = personalized.concat([
      { l: 'Mean glucose', v: window.GluDisp.val(r.mean), sub: window.GluDisp.label(), s: bandOf('mean', r.mean) },
      { l: 'Time in Range', v: UI.pctText(r.tir.tir), sub: window.GluDisp.range(70, 180) + ' · standard adult goal >70', s: sevTIR(r.tir.tir) },
      { l: 'Tight Range', v: UI.pctText(r.titr), sub: window.GluDisp.range(70, 140) + ' · colour steps are ours', s: UI.gradeOf(r.titr, (v) => (v >= 50 ? 'ok' : v >= 30 ? 'warn' : 'bad')) },
      {
        l: 'Time Below',
        v: UI.pctText(below == null ? null : +below.toFixed(1)),
        /* §∅ (task 32) — the goal of the STATED therapy, or the stricter bound with "therapy not set"
           beside it. Never a therapy goal presented as one this user stated. */
        sub: window.GluDisp.cmp('<', 70) + ' · standard adult goal <' + r.hypoGoalInForce + (r.hypoGoalBasis === 'unstated' ? ' (therapy not set)' : ''),
        s: window.GlucoRegistry.belowBand(r.tir.tbr1, r.tir.tbr2, r.hypoGoalInForce)
      },
      {
        l: 'Time Above',
        v: above == null ? '—' : above.toFixed(1) + '%',
        sub: window.GluDisp.cmp('>', 180) + ' · goal <25',
        s: window.GlucoRegistry.aboveBand(r.tir.tar1, r.tir.tar2)
      },
      { l: 'CV', v: UI.pctText(r.cv), sub: '<36 stable', s: bandOf('cv', r.cv) },
      { l: 'SD', v: window.GluDisp.spread(r.sd), sub: window.GluDisp.label(), s: bandOf('sd', r.sd) },
      {
        l: 'MAGE',
        v: r.mage == null ? '—' : window.GluDisp.spread(r.mage),
        sub: window.GluDisp.label() + ' · excursions',
        s: bandOf('mage', r.mage)
      },
      {
        l: 'GVP',
        v: r.gvp == null ? '—' : r.gvp + '%',
        sub:
          r.gvpPairs == null || r.gvpComparable == null
            ? 'path-length var'
            : 'path-length var · ' + r.gvpPairs + '/' + r.gvpComparable + ' steps' + (r.pathCadenceMin == null ? '' : ' of ' + r.pathCadenceMin + ' min'),
        s: bandOf('gvp', r.gvp)
      },
      ...(r.modd != null ? [{ l: 'MODD', v: window.GluDisp.spread(r.modd), sub: window.GluDisp.label() + ' · day-to-day' + moddCount(r), s: moddBand(r) }] : []),
      { l: 'LBGI', v: r.lbgi == null ? '—' : r.lbgi, sub: 'low-BG risk', s: bandOf('lbgi', r.lbgi) },
      { l: 'HBGI', v: r.hbgi == null ? '—' : r.hbgi, sub: 'high-BG risk', s: bandOf('hbgi', r.hbgi) },
      ...(r.dawn.present ? [{ l: 'Dawn rise', v: '+' + window.GluDisp.val(r.dawn.medianDelta), sub: window.GluDisp.label() + ' · median', s: bandOf('dawnRise', r.dawn.medianDelta) }] : []),
      ...(r.nocturnalHypo && r.nocturnalHypo.length ? [{ l: 'Nocturnal hypo', v: r.nocturnalHypo.length, sub: 'episodes ' + window.GluDisp.cmp('<', 70), s: 'bad' }] : []),
      {
        l: '% Sensor active',
        v: r.pctActive + '%',
        sub: r.nGaps ? r.nGaps + ' gap' + (r.nGaps === 1 ? '' : 's') + ' · ' + (r.gapMin == null ? UI.cadText(r) : r.gapMin + ' min') : 'continuous',
        s: r.pctActive >= 70 ? 'ok' : r.pctActive >= 50 ? 'warn' : 'bad'
      }
    ]);
    $('kpiGrid').innerHTML = items
      .map((k) => `<div class="kpi ${k.s}"><div class="kpi-label">${evBadge(k.l)}${k.l}</div><div class="kpi-val ${k.s}">${k.v}</div><div class="kpi-sub">${k.sub}</div></div>`)
      .join('');
    $('kpiGrid').classList.add('show');
    $('slKPI').style.display = 'flex';
  }

  function renderSessions(r) {
    const card = $('sessionCard');
    if (!card) return;
    const ss = r.sessions || [];
    if (ss.length < 2) {
      card.style.display = 'none';
      return;
    } // only interesting across multiple wears
    card.style.display = 'block';
    const sc = r.sessionCorr || {};
    // a wear with no median carries a null offset: leveling was asked for and could not move it
    const nUnleveled = (sc.offsets || []).filter((o) => o == null).length;
    // DEEP-AUDIT-II §5.3 — single-sourced onto GluDisp.drift() so the KPI below and these rows
    // cannot format the same quantity differently again (see the helper for the value/severity split).
    const driftSev = (d) => window.GluDisp.drift(d).sev;
    const rows = ss
      .map(
        (s) => `<tr>
    <td style="font-family:Inter,sans-serif;color:var(--text2);font-weight:600" title="${s.boundarySource === 'declared' ? 'Opened by a sensor change the file declares' : s.boundarySource === 'gap' ? 'Opened after a data gap of 90 min or more' : s.boundarySource === 'warm-up' ? 'Opened by a sensor warm-up block' : 'First wear in the file'}">#${s.idx}</td>
    <td class="mono">${new Date(s.startMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}–${new Date(s.endMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</td>
    <td class="mono">${s.days == null ? '—' : s.days + 'd'}</td>
    <td class="mono">${s.median == null ? '—' : window.GluDisp.val(s.median)}</td>
    <td class="mono ${driftSev(s.driftPerDay)}">${s.driftPerDay == null ? '—' : (s.driftPerDay > 0 ? '+' : '') + window.GluDisp.spread(s.driftPerDay)}</td>
  </tr>`
      )
      .join('');
    const medians = ss.map((s) => s.median).filter((v) => v != null);
    /* §∅ · FEWER THAN TWO MEDIANS IS NO SPREAD, NEVER A 0 mg/dL SPREAD. One wear with a median
       leaves nothing to take a range over, so the reduction publishes `null` and the tile and the
       prose below name the absence. A measured 0 — two wears with the same median — stays a 0. */
    const spread = medians.length > 1 ? Math.max(...medians) - Math.min(...medians) : null;
    /* §∅ · AN UNFITTED WEAR HAS NO SLOPE. `glucodex-dsp.js` publishes `driftPerDay: null` for a
       wear whose regression never fit, and `Math.abs(null)` is 0, so the old reduction graded that
       wear as a measured 0 /day under an `ok` class. Keep only the fitted wears, and publish `null`
       when none fit: `GluDisp.drift(null)` already answers `{ display: null, sev: 'neutral' }`, the
       same refusal the per-session row above prints as an em-dash. */
    // `driftPerDay` is STORED mg/dL; GluDisp.drift() owns the display-vs-severity split (§5.3).
    const drifts = ss.map((s) => s.driftPerDay).filter((d) => d != null && isFinite(+d));
    const maxDrift = drifts.length ? Math.max(...drifts.map((d) => Math.abs(+d))) : null;
    const maxDriftDisp = window.GluDisp.drift(maxDrift);
    $('sessionBody').innerHTML = `
    <div class="card-h" style="margin-bottom:10px">Sensor sessions &amp; drift <span style="font-size:11px;font-weight:500;color:var(--text3);margin-left:6px">${ss.length} wears detected · v1.2</span></div>
    <div class="q-grid" style="grid-template-columns:repeat(auto-fill,minmax(150px,1fr))">
      <div class="q-stat"><div class="q-val neutral">${evBadge('Sessions')}${ss.length}</div><div class="q-lbl">Sessions</div><div class="q-sub">split on ≥90-min gaps / warm-ups</div></div>
      <div class="q-stat"><div class="q-val ${spread == null ? 'neutral' : spread < 15 ? 'ok' : spread < 30 ? 'warn' : 'bad'}">${spread == null ? '—' : `${window.GluDisp.spread(spread)}<span style="font-size:12px;font-weight:600;color:var(--text3)"> ${window.GluDisp.label()}</span>`}</div><div class="q-lbl">${evBadge('Between-session spread')}Between-session spread</div><div class="q-sub">${spread == null ? 'fewer than two wears carry a median' : 'range of session medians'}</div></div>
      <div class="q-stat"><div class="q-val ${maxDriftDisp.sev}">${maxDriftDisp.display == null ? '—' : `${maxDriftDisp.display}<span style="font-size:12px;font-weight:600;color:var(--text3)"> /day</span>`}</div><div class="q-lbl">${evBadge('Largest drift')}Largest drift</div><div class="q-sub">${maxDriftDisp.display == null ? 'no wear carries a fitted slope' : `${window.GluDisp.label()} per day, within a wear`}</div></div>
    </div>
    <div class="tbl-wrap show" style="margin:10px 0"><table><thead><tr><th>Session</th><th>Dates</th><th>Length</th><th>Median</th><th>Drift /day</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="sess-toggles">
      <label class="sess-tog"><input type="checkbox" id="togLevel" ${CORR.levelSessions ? 'checked' : ''}><span><b>Level sessions</b> — align each wear's median to the global median (${window.GluDisp.val(sc.globalMedian || r.median)} ${window.GluDisp.label()}). Removes step-changes between sensors.</span></label>
      <label class="sess-tog"><input type="checkbox" id="togDrift" ${CORR.deDrift ? 'checked' : ''}><span><b>De-drift</b> — remove the slow linear trend within each wear. <span style="color:var(--amber)">Experimental</span> — can shave real slow physiology, off by default.</span></label>
    </div>
    <div class="q-note" style="margin-top:8px">A multi-week file spans several sensor wears, each with its own factory bias and slow drift. ${spread == null ? 'Fewer than two wears carry a median, so there is no between-session spread to report.' : spread >= 15 ? `<b style="color:var(--amber)">The ${window.GluDisp.spread(spread)} ${window.GluDisp.label()} spread between session medians is large</b> — a between-sensor step, not necessarily physiology.` : 'Session medians are close — little between-sensor step.'} ${maxDrift == null ? 'No wear carries a fitted drift slope, so the largest drift is withheld.' : maxDrift >= 7 ? `<b style="color:var(--amber)">One wear drifts ${window.GluDisp.spread(maxDrift)} ${window.GluDisp.label()}/day</b> — possible sensor aging.` : ''} Corrections re-run the whole pipeline on the adjusted trace. ${sc.leveled || sc.deDrifted ? `<b style="color:var(--green)">Active:</b> ${[sc.leveled ? 'leveling' : null, sc.deDrifted ? 'de-drift' : null].filter(Boolean).join(' + ')}.${nUnleveled ? ` ${nUnleveled} of ${ss.length} wears carry no median, so leveling did not move them.` : ''}` : nUnleveled ? 'Leveling is on, but no wear carries a median, so the metrics reflect the raw sensor.' : 'Both off — metrics reflect the raw sensor.'} <span style="opacity:.7">Reference-free corrections — defensible for leveling, experimental for de-drift; neither is a substitute for fingerstick calibration.</span></div>`;
    const tl = $('togLevel'),
      td = $('togDrift');
    if (tl)
      tl.addEventListener('change', () => {
        CORR.levelSessions = tl.checked;
        reanalyzeMeals(true);
      });
    if (td)
      td.addEventListener('change', () => {
        CORR.deDrift = td.checked;
        reanalyzeMeals(true);
      });
  }

  function renderNutrition(r) {
    const sec = $('nutSection');
    if (!sec) return;
    const n = r.nutrition;
    if (!n) {
      sec.style.display = 'none';
      return;
    }
    sec.style.display = 'block';
    if (n.matchedDays < 3) {
      $('nutBody').innerHTML =
        `<div class="q-note">${n.note || 'Not enough overlapping days between the CGM and nutrition logs.'} <b>${n.matchedDays}</b> shared day${n.matchedDays === 1 ? '' : 's'} found — load logs that cover the same dates.</div>`;
      return;
    }
    const cc = n.corr;
    const carbLbl = n.carbsKey === 'netCarbs' ? 'Net carbs' : 'Carbs';
    /* GLU-L5 · the word and the colour come from the DSP, which gives them only above the 5 % critical r for
       the pair's own day count. A result saved before that field has no word. */
    const st = n.corrStats || {};
    const strength = (v, s) =>
      s && s.word
        ? s.word + (v > 0 ? ' positive' : ' negative') + ' · ' + s.n + ' days'
        : s && s.reason === 'not-distinguishable-from-none'
          ? 'not distinguishable from no relation at ' + s.n + ' days'
          : 'too few days to tell' + (s ? ' · ' + s.n + ' days' : '');
    const sev = (v, invert, s) => {
      if (v == null || !s || !s.word) return 'neutral';
      const a = invert ? -v : v;
      return a > 0.4 ? 'bad' : a > 0.2 ? 'warn' : 'ok';
    };
    const cell = (lbl, v, sub, invert, s) =>
      `<div class="q-stat">${typeof evBadge === 'function' ? evBadge('dietCorr') : ''}<div class="q-val ${sev(v, invert, s)}">${v == null ? '—' : (v > 0 ? '+' : '') + v}</div><div class="q-lbl">${lbl}</div><div class="q-sub">${v == null ? 'insufficient variance' : strength(v, s) + (s && s.word ? ' · ' + sub : '')}</div></div>`;
    // scatter: carbs (x) vs daily mean (y)
    const pts = n.matched.filter((m) => m[n.carbsKey] != null && m.mean != null).map((m) => ({ x: m[n.carbsKey], y: m.mean }));
    const scatter =
      pts.length > 2
        ? UI.lineChart(
            pts.slice().sort((a, b) => a.x - b.x),
            UI.COLORS.amber,
            { W: 680, H: 170, yfmt: window.GluDisp.axis, xfmt: (x) => Math.round(x) + 'g' }
          )
        : '';
    const rows = n.matched
      .slice()
      .sort((a, b) => a.ms - b.ms)
      .map(
        (m) => `<tr>
    <td style="font-family:Inter,sans-serif;color:var(--text2);font-weight:600">${new Date(m.ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</td>
    <td class="mono">${m[n.carbsKey] == null ? '—' : m[n.carbsKey] + 'g'}</td><td class="mono">${m.sugars == null ? '—' : m.sugars + 'g'}</td><td class="mono">${m.fiber == null ? '—' : m.fiber + 'g'}</td>
    <td class="mono">${m.mean == null ? '—' : window.GluDisp.val(m.mean)}</td><td class="mono ${UI.sevHigh(m.tir, 70, 50)}">${m.tir == null ? '—' : m.tir + '%'}</td><td class="mono">${m.cv == null ? '—' : m.cv + '%'}</td></tr>`
      )
      .join('');
    $('nutBody').innerHTML = `
    <div class="q-grid" style="grid-template-columns:repeat(auto-fill,minmax(160px,1fr))">
      ${cell(carbLbl + ' → mean', cc.carbsVsMean, 'higher carbs, higher mean', false, st.carbsVsMean)}
      ${cell(carbLbl + ' → TIR', cc.carbsVsTIR, 'higher carbs, less in-range', true, st.carbsVsTIR)}
      ${cell(carbLbl + ' → CV', cc.carbsVsCV, 'higher carbs, more variability', false, st.carbsVsCV)}
      ${cell('Sugars → mean', cc.sugarsVsMean, 'added/total sugar effect', false, st.sugarsVsMean)}
      ${cell('Fiber → TIR', cc.fiberVsTIR, 'more fiber, more in-range', false, st.fiberVsTIR)}
    </div>
    ${scatter ? `<div class="mini-h" style="margin-top:8px">${evBadge('Mean glucose')}${carbLbl} vs daily mean glucose <span class="mini-sub">${pts.length} shared days · r = ${cc.carbsVsMean == null ? '—' : cc.carbsVsMean}</span></div>${scatter}` : ''}
    <div class="tbl-wrap show" style="margin-top:10px"><table><thead><tr><th>Day</th><th>${carbLbl}</th><th>Sugar</th><th>Fiber</th><th>Mean</th><th>TIR</th><th>CV</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="q-note" style="margin-top:10px">Pearson correlation across <b>${n.matchedDays}</b> days where both logs overlap; each tile states its own day count. A strength word appears from 7 days, and only when chance alone gives an r this large in at most 5 % of records. Real days are not independent, so the true rate is higher. A positive ${carbLbl.toLowerCase()}→mean / negative ${carbLbl.toLowerCase()}→TIR is the expected diet-glucose link; fiber often protects TIR. <b>Directional, n is small, and day-totals can't see meal timing</b> — a day's carbs and its glucose are only loosely coupled without meal-level alignment. For per-meal tagging, export Cronometer's <i>timestamped servings</i> instead and it auto-seeds meal markers. <span style="opacity:.7">Correlation ≠ causation — confounded by activity, sleep, stress.</span></div>`;
  }

  function renderQuality(r) {
    const agpOk = r.pctActive >= 70;
    /* §∅ (board #29542) · with no measured rate each figure in minutes is null: a dash with no grade, and
       the reason of the rate beside it. `null > 0` is false, so the old test graded the absence `ok`. */
    const minGrade = (m) => (m == null ? 'neutral' : m > 0 ? 'warn' : 'ok');
    const minText = (m) => (m == null ? '—' : m + 'm');
    const noMin = (m) => (m == null ? ' · ' + UI.cadText(r) : '');
    $('qualityCard').innerHTML = `
    <div class="q-grid">
      <div class="q-stat">${evBadge('Sensor active')}<div class="q-val ${r.pctActive >= 70 ? 'ok' : r.pctActive >= 50 ? 'warn' : 'bad'}">${r.pctActive}%</div><div class="q-lbl">Sensor active</div><div class="q-sub">AGP needs ≥70%</div></div>
      <div class="q-stat"><div class="q-val neutral">${UI.activeText(r)}</div><div class="q-lbl">${evBadge('Active time')}Active time</div><div class="q-sub">${r.activeMin == null ? UI.cadText(r) + ' · minutes need a measured rate' : `of ${(r.spanMin / 1440).toFixed(1)}d span${r.nGaps ? ` · ${r.nGaps} gap${r.nGaps === 1 ? '' : 's'}` : ''}`}</div></div>
      <div class="q-stat"><div class="q-val ${minGrade(r.warmupMin)}">${minText(r.warmupMin)}</div><div class="q-lbl">${evBadge('Warm-up suppressed')}Warm-up suppressed</div><div class="q-sub">declared sensor starts only${noMin(r.warmupMin)}</div></div>
      <div class="q-stat"><div class="q-val ${minGrade(r.compMin)}">${minText(r.compMin)}</div><div class="q-lbl">${evBadge('Compression lows')}Compression lows</div><div class="q-sub">flagged · not deleted${noMin(r.compMin)}${r.compDayCandidates && r.compDayCandidates.count ? ` · ${r.compDayCandidates.count} daytime candidate${r.compDayCandidates.count === 1 ? '' : 's'}, still counted` : ''}</div></div>
    </div>
    ${r.dayOrderAssumed ? `<div class="q-note" style="color:var(--amber);border:1px solid rgba(255,184,77,.25);background:rgba(255,184,77,.06);border-radius:8px;padding:10px 12px;margin-bottom:10px">⚠ <b>Dates assumed ${r.dayOrderAssumed.order}.</b> No date in this file proves if the day or the month comes first, and ${r.dayOrderAssumed.nStamps} reading${r.dayOrderAssumed.nStamps === 1 ? ' has' : 's have'} a different date in the other order. If the dates on this page are wrong, export the file again with the year first.</div>` : ''}
    ${!agpOk ? `<div class="q-note" style="color:var(--amber);border:1px solid rgba(255,184,77,.25);background:rgba(255,184,77,.06);border-radius:8px;padding:10px 12px;margin-bottom:10px">⚠ <b>Sensor active ${r.pctActive}%</b> — below the 70% AGP-validity floor over this period. Percentile bands and time-in-range are computed on the usable signal only; treat them as indicative.</div>` : ''}
    ${r.clampSat && r.clampSat.detected == null ? `<div class="q-note"><b>Clip check not run.</b> ${r.clampSat.reason === 'no-spread' ? 'Every reading has the same value' : 'The record has too few readings'}, so a pile-up at a device limit cannot be told from the data.</div>` : ''}
    ${r.clampSat && r.clampSat.detected ? `<div class="q-note" style="color:var(--red);border:1px solid rgba(255,107,122,.28);background:rgba(255,107,122,.06);border-radius:8px;padding:10px 12px;margin-bottom:10px">⚠ <b>Clipped export${r.clampSat.vendor === 'lingo' ? ' · Abbott Lingo (55–200 mg/dL)' : ''}.</b> ${r.clampSat.note} The blind metrics below read against the clip, not your true extremes — interpret them as floors, not facts.</div>` : ''}
    ${r.outOfRange && r.outOfRange.below + r.outOfRange.above > 0 ? `<div class="q-note" style="color:var(--amber);border:1px solid rgba(255,184,77,.25);background:rgba(255,184,77,.06);border-radius:8px;padding:10px 12px;margin-bottom:10px">⚠ <b>Outside the sensor range</b> — ${r.outOfRange.below} cell(s) read Low and ${r.outOfRange.above} read High. They count as time below 54 and above 250 mg/dL. They carry no value, so the mean, GMI, SD, CV and percentiles leave them out, and GlucoDex cannot test a Low for a compression artifact.</div>` : ''}
    ${
      r.warmupSuspect && r.warmupSuspect.length
        ? `<div class="q-note" style="color:var(--amber);border:1px solid rgba(255,184,77,.25);background:rgba(255,184,77,.06);border-radius:8px;padding:10px 12px;margin-bottom:10px">⚠ <b>Low first hour, no declared sensor change</b>: ${r.warmupSuspect
            .map(
              (w) =>
                new Date(w.startMs).toISOString().slice(0, 10) +
                ' ' +
                new Date(w.startMs).toISOString().slice(11, 16) +
                ' (' +
                w.lowMin +
                ' min low, ' +
                (w.at === 'file-start' ? 'start of the file' : 'after a signal loss') +
                ')'
            )
            .join('; ')}. These readings count as measured lows. If a new sensor started there, they can be warm-up.</div>`
        : ''
    }
    <div class="q-note"><b>% sensor active</b> = analyzable cells ÷ total timeline (the CGM honesty metric). Warm-up (the first ~1 h of a fresh sensor) is <b>suppressed</b> only where the file declares a sensor change; elsewhere a low opening hour is <b>counted and named</b>; gaps (sensor off / out of range) are <b>flagged & bridged</b> by linear interpolation and greyed on the trace; nocturnal compression lows (sleeping on the sensor) are <b>flagged</b>, not deleted. Excluded spans never enter the distribution metrics, and the <code>conf</code> of every Ganglior event scales with local completeness.</div>`;
    $('qualitySection').style.display = 'block';
  }

  function renderAGP(r) {
    $('tirBody').innerHTML =
      UI.tirBar(r.tir, r.nTir, r.nBridged) +
      `<div class="q-note" style="margin-top:10px"><b>Time in Tight Range (70–140)</b>: <b style="color:${r.titr == null ? 'inherit' : r.titr >= 50 ? 'var(--green)' : r.titr >= 30 ? 'var(--amber)' : 'var(--red)'}">${UI.pctText(r.titr)}</b> — a narrower range than the standard 70–180 (${UI.pctText(r.tir.tir)} there). This page cites no goal for it: the colour steps at 50 and 30 are from this page.</div>` +
      `<div class="q-note" style="margin-top:10px">The goals on this page are the <b>standard adult goals</b> for type 1 and type 2 diabetes (Battelino 2019). Pregnancy, and older or high-risk adults, have other goals.</div>`;
    $('agpBody').innerHTML =
      `<div class="mini-h">Ambulatory Glucose Profile <span class="mini-sub">median (teal) · IQR 25–75 · 10–90 band · ${r.durDays == null ? UI.durText(r) + ',' : r.durDays.toFixed(1) + ' days'} stacked onto one 24-h clock${Array.isArray(r.hourly) ? ' · ' + r.hourly.filter(UI.agpColumnDrawn).length + ' of ' + r.hourly.length + ' half-hour columns hold ' + UI.AGP_MIN_COLUMN_N + '+ readings' : ''}</span></div>` +
      UI.agpChart(r.hourly, { W: 720, H: 230 }) +
      UI.agpLegend(r.hourly) +
      `<div class="q-note" style="margin-top:8px">Every day's readings collapsed onto a single 24-h day: the <b>teal line</b> is the median glucose at each time, the darker band the middle 50% (IQR), the lighter band the 10–90th percentile spread. The green zone is the ${window.GluDisp.range(70, 180)} ${window.GluDisp.label()} target. ${r.tier !== 'agp' ? '<b>Bands shown but provisional</b> — the AGP standard wants ≥14 days; with ' + (r.durDays == null ? UI.durText(r) + ' they cannot be sized' : r.durDays.toFixed(1) + ' days they will tighten as more data accrues') + '.' : '≥14 days — bands meet the AGP reporting standard.'}</div>`;
    $('agpSection').style.display = 'block';
  }

  function renderDaypart(r) {
    const d = r.daypart;
    if (!d) return '';
    const parts = [
      ['overnight', 'Overnight', '00–06h'],
      ['morning', 'Morning', '06–12h'],
      ['afternoon', 'Afternoon', '12–18h'],
      ['evening', 'Evening', '18–24h']
    ];
    const cells = parts
      .map(([k, lbl, win]) => {
        const s = d[k];
        /* GQ-1 (report 240 F2) · the CV and the mean of a daypart come from the cells that fell in its
           window, and the card printed no count: a figure from six cells read like one from a full window. */
        const dpN = (x) => (x && x.n != null ? ' · n ' + x.n.toLocaleString() : '');
        const cv = s && s.cv != null ? s.cv : null;
        const sev = bandOf('cv', cv);
        return `<div class="q-stat"><div class="q-val ${sev}">${evBadge(lbl + ' CV')}${cv == null ? '—' : cv + '<span style="font-size:12px;font-weight:600;color:var(--text3)">%</span>'}</div><div class="q-lbl">${lbl} CV</div><div class="q-sub">${win}${s && s.mean ? ' · mean ' + window.GluDisp.val(s.mean) : ''}${dpN(s)}</div></div>`;
      })
      .join('');
    return `<div class="mini-h" style="margin-top:6px">${evBadge('CV')}Variability by time of day <span class="mini-sub">CV split into dayparts — localises where the swings live · total CV ${d.total}%</span></div>
    <div class="q-grid" style="margin-bottom:10px"><div class="q-stat" style="border-color:rgba(61,224,208,.25)"><div class="q-val neutral">${evBadge('Total CV')}${d.total}<span style="font-size:12px;font-weight:600;color:var(--text3)">%</span></div><div class="q-lbl">Total CV</div><div class="q-sub">whole recording</div></div>${cells}</div>`;
  }

  function renderVariability(r) {
    const eb = (label, val, unit, sub, sev, note) =>
      `<div class="q-stat">${evBadge(label)}<div class="q-val ${sev}">${val == null ? '—' : val}${val != null && unit ? `<span style="font-size:12px;font-weight:600;color:var(--text3)"> ${unit}</span>` : ''}</div><div class="q-lbl">${label}</div><div class="q-sub">${sub}</div></div>`;
    $('variBody').innerHTML = `
    <div class="q-grid">
      ${eb('MAGE', window.GluDisp.spread(r.mage), window.GluDisp.label(), 'mean excursion >1 SD', bandOf('mage', r.mage))}
      ${eb('CONGA-1h', window.GluDisp.spread(r.conga1), window.GluDisp.label(), 'SD of 1-h Δ', 'neutral')}
      ${eb('CONGA-2h', window.GluDisp.spread(r.conga2), window.GluDisp.label(), 'SD of 2-h Δ', 'neutral')}
      ${eb('CONGA-4h', window.GluDisp.spread(r.conga4), window.GluDisp.label(), 'SD of 4-h Δ', 'neutral')}
      ${eb('MODD', window.GluDisp.spread(r.modd), window.GluDisp.label(), 'mean |day-to-day Δ|' + moddCount(r), moddBand(r))}
      ${eb('GVP', r.gvp, '%', 'trace path-length', bandOf('gvp', r.gvp))}
      ${eb('J-index', r.jIndex, '', '0.001·(mean+SD)²', r.jIndex == null ? 'neutral' : bandOf('jIndex', r.jIndex))}
      ${eb('LBGI', r.lbgi, '', 'Kovatchev low-risk', bandOf('lbgi', r.lbgi))}
      ${eb('HBGI', r.hbgi, '', 'Kovatchev high-risk', bandOf('hbgi', r.hbgi))}
      ${eb('MAG', window.GluDisp.spread(r.magRate), window.GluDisp.label() + '/h', 'mean abs rate' + (r.pathCadenceMin == null ? '' : ' · ' + r.pathCadenceMin + '-min steps'), bandOf('mag', r.magRate))}
      ${eb('GRADE', r.grade ? r.grade.score : null, '', 'glycemic risk score', bandOf('grade', r.grade ? r.grade.score : null))}
      ${eb('ADRR', r.adrr, '', 'avg daily risk range', bandOf('adrr', r.adrr))}
    </div>
    ${r.grade ? `<div class="q-note" style="margin:-2px 0 10px">GRADE risk attribution — <b style="color:var(--red)">${r.grade.hypoPct}%</b> from hypo · <b style="color:var(--green)">${r.grade.euPct}%</b> from target · <b style="color:var(--amber)">${r.grade.hyperPct}%</b> from hyper (where your risk score actually comes from).</div>` : ''}
    ${renderDaypart(r)}
    <div class="q-note"><b>MAGE</b> averages swings bigger than one SD (the meal/excursion amplitude). <b>CONGA(n)</b> is the SD of n-hour differences — short-range instability. <b>MODD</b> is mean day-to-day difference at matched clock times (reproducibility; needs ≥2 days). <b>GVP</b> is how much longer the glucose trace is than a flat line, as a %. <b>MAG</b> is the mean absolute rate of change (mg/dL per hour). <b>GRADE</b> &amp; <b>ADRR</b> are recognised single-number glycemic-risk scores — GRADE from a log-log transform of glucose, ADRR from the daily low+high risk extremes. <b>LBGI/HBGI</b> are Kovatchev's asymmetric low/high risk indices — LBGI especially predicts hypoglycemia. ${r.modd == null ? 'MODD withheld — needs ≥2 full days.' : ''}${r.adrr == null ? ' ADRR withheld — needs ≥2 days.' : ''}</div>`;
    $('variSection').style.display = 'block';
  }

  /* The per-day dawn chart. A day's difference is negative when glucose FELL from the 03–06 h nadir
     window to the 06–08 h window. The axis spans the smallest and the largest of 0 and the values, so
     a fall draws below 0 and 0 stays on the axis. `lineChart` keeps its own floor for its other
     callers; the zero line comes from a second call that puts the dashed reference at 0, so the app
     holds no copy of the chart geometry. With no negative value the options and the picture are the
     ones the chart always had. */
  function dawnChart(days, present) {
    const pts = days.map((d, i) => ({ x: i, y: d.delta }));
    const vals = pts.map((p) => p.y).filter((v) => v != null && isFinite(v));
    const color = present ? UI.COLORS.amber : UI.COLORS.teal;
    const opts = { W: 680, H: 130, ymn: Math.min(0, ...vals), ymx: Math.max(0, ...vals), med: 20, yfmt: window.GluDisp.axis, xfmt: (x) => 'd' + (x + 1) };
    const svg = UI.lineChart(pts, color, opts);
    if (!(opts.ymn < 0)) return svg;
    const ref = /<line [^>]*stroke-dasharray="4 4"[^>]*\/>/.exec(UI.lineChart(pts, color, { ...opts, med: 0 }));
    if (!ref) return svg;
    const zero = ref[0]
      .replace(/ stroke="[^"]*"/, ` stroke="${UI.COLORS.dim}"`)
      .replace(/ stroke-dasharray="[^"]*"/, '')
      .replace(/ opacity="[^"]*"/, '');
    return svg.replace('<path d=', zero + '\n    <path d=');
  }

  function renderPatterns(r) {
    // dawn per-day mini-trend
    let dawnHtml = '';
    if (r.dawn.days && r.dawn.days.length) {
      dawnHtml =
        `<div class="mini-h" style="margin-top:4px">${evBadge('Dawn phenomenon')}Dawn rise per day <span class="mini-sub">nadir(03–06h) → pre-breakfast(06–08h) · median ${UI.signedText(r.dawn.medianDelta)} ${window.GluDisp.label()}${r.dawn.present ? ' · flagged ≥' + window.GluDisp.tick(20) : ''}</span></div>` +
        dawnChart(r.dawn.days, r.dawn.present);
    }
    // nocturnal hypos
    // null is a refusal (no measured rate), so it prints as one and never as a count of 0
    const hypos = r.nocturnalHypo;
    const noct = (hypos || [])
      .map(
        (h) =>
          `<div class="gang-ev bad"><span class="ge-t">${DSP.hhmm(h.startMs).slice(0, 5)}</span><span class="ge-imp">nocturnal_hypo</span><span class="ge-meta">${h.min == null ? 'below sensor range' : 'min ' + window.GluDisp.val(h.min)} · ${h.durMin}m</span><span class="ge-conf">&lt;70</span></div>`
      )
      .join('');
    // excursions summary
    const exc = r.excursions || [];
    const nAnn = exc.filter((e) => e.annotated).length;
    const excStream = exc.length
      ? exc
          .slice(0, 40)
          .map((e) => {
            const cat = e.mealCat;
            const catCls = cat === 'heavy' ? 'bad' : cat === 'medium' ? 'surge' : '';
            return `<div class="gang-ev ${catCls}"><span class="ge-t">${DSP.hhmm(e.startMs).slice(0, 5)}</span><span class="ge-imp">${e.annotated ? escapeHTML(e.meal) : 'unannotated'}</span><span class="ge-meta">+${window.GluDisp.val(e.rise)} ${window.GluDisp.label()} · ${UI.rateText(e.rateMgMin)} · peak ${window.GluDisp.val(e.peak)}</span><span class="ge-conf">${e.annotated ? e.mealCat : 'slope'}</span></div>`;
          })
          .join('')
      : '';
    $('patternsBody').innerHTML = `
    <div class="gang-summary">
      <div class="gang-pill" style="border-color:${r.dawn.present ? UI.COLORS.amber : UI.COLORS.dim}"><b>Dawn phenomenon</b> ${r.dawn.present ? 'present · +' + window.GluDisp.val(r.dawn.medianDelta) + ' ' + window.GluDisp.label() : r.dawn.days && r.dawn.days.length ? 'not flagged (' + window.GluDisp.val(r.dawn.medianDelta) + ' ' + window.GluDisp.label() + ')' : '—'}</div>
      <div class="gang-pill" style="border-color:${hypos && hypos.length ? UI.COLORS.red : UI.COLORS.dim}">${r.nocturnalHypo ? evBadge('Nocturnal hypo') : ''}${UI.hypoCountHtml(r)}</div>
      <div class="gang-pill">${r.excursions ? evBadge('Excursions') : ''}${UI.excursionCountHtml(r)}</div>
    </div>
    ${dawnHtml}
    ${excStream ? `<div class="mini-h" style="margin-top:12px">Excursion events <span class="mini-sub">${nAnn ? 'tagged against your meal markers where they line up' : 'slope-detected · add meal markers above to annotate'}</span></div><div class="gang-stream" style="max-height:200px">${excStream}</div>` : ''}
    ${noct ? `<div class="mini-h" style="margin-top:12px">Nocturnal hypoglycemia episodes <span class="mini-sub">00:00–06:00 · ≥15 min &lt;${window.GluDisp.tick(70)} ${window.GluDisp.label()} · high-priority</span></div><div class="gang-stream" style="max-height:170px">${noct}</div>` : ''}
    <div class="q-note" style="margin-top:10px"><b>Dawn phenomenon</b> — the early-morning hepatic glucose rise; flagged when the nadir→pre-breakfast climb exceeds ~${window.GluDisp.tick(20)} ${window.GluDisp.label()}. <b>Nocturnal hypos</b> are time-below-range runs in the 00:00–06:00 window (high-priority — easy to sleep through). <b>Excursions</b> are slope-detected rapid rises; with no meal markers in v1 they're labelled <i>unannotated</i> (likely meals, but not asserted). Each becomes a typed event on the Ganglior bus — <code>dawn_surge</code> / <code>nocturnal_hypo</code> / <code>glucose_excursion</code> — with confidence scaled by local data quality. <span style="opacity:.7">Hypo flags are informational; review timing and symptoms with your clinician — never a dosing instruction.</span></div>`;
    $('patternsSection').style.display = 'block';
  }

  function renderPPGR(r) {
    const sec = $('ppgrSection');
    if (!sec) return;
    const pp = r.postprandial;
    if (!pp) {
      sec.style.display = 'none';
      return;
    }
    sec.style.display = 'block';
    const catCol = { light: UI.COLORS.green, medium: UI.COLORS.amber, heavy: UI.COLORS.red };
    /* THE MEAL NAME CARRIES NO MARK. `m.label` is text of the user (the group column of a food log, or a
       typed marker), so it has no evidence tier: with the fallback on, `badgeForLabel` invented
       `experimental` for it, and a meal named "CV" borrowed the tier of another metric. The four figures
       of the card ask with the registry label of their own statistic (board #30932). The table row and the
       summary CSV ask with the same label as the peak. */
    const cards = pp
      .map((m) => {
        const col = catCol[m.category] || UI.COLORS.teal;
        const sev = m.peakDelta == null || m.peakAbove ? 'neutral' : m.peakDelta < 40 ? 'ok' : m.peakDelta < 70 ? 'warn' : 'bad';
        const ret = m.returnedPct;
        const peakNote = window.GLUDSP.mealPeakNote(m);
        return `<div class="q-stat" style="border-left:3px solid ${col}">
      <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px"><div class="q-lbl" style="margin:0">${escapeHTML(m.label)}</div><span style="font-size:9.5px;color:var(--text4);font-family:'IBM Plex Mono',monospace">${m.basis === 'log' ? m.nDays + (m.nDays === 1 ? ' meal' : ' meals') + ' in the log' : m.nDays + 'd · assumed daily'} · ${m.category}</span></div>
      <div class="q-val ${sev}" style="margin-top:6px">${evBadge('Peak rise after meal')}${m.peakDelta == null ? '—' : '+' + window.GluDisp.val(m.peakDelta)}<span style="font-size:12px;font-weight:600;color:var(--text3)"> ${window.GluDisp.label()} peak</span></div>
      <div class="q-sub" style="margin-top:5px;line-height:1.7">
        ${evBadge('Time to peak after meal')}peak at <b style="color:var(--text2)">${m.timeToPeakMin == null ? '—' : m.timeToPeakMin} min</b> · ${evBadge('2 h delta after meal')}+2 h Δ <b style="color:var(--text2)">${m.delta2h == null ? '—' : (m.delta2h > 0 ? '+' : '') + window.GluDisp.val(m.delta2h)}</b><br>
        ${peakNote ? peakNote + '<br>' : ''}${evBadge('Returned to baseline')}returned to baseline <b style="color:${ret == null ? 'var(--text2)' : ret >= 70 ? 'var(--green)' : ret >= 40 ? 'var(--amber)' : 'var(--red)'}">${ret == null ? '—' : ret + '%'}</b>${m.returnedOf == null ? ' of days' : ' of ' + m.returnedOf} within 3 h
      </div></div>`;
      })
      .join('');
    $('ppgrBody').innerHTML = `
    <div class="q-grid" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">${cards}</div>
    <div class="q-note" style="margin-top:6px">For each meal marker, GlucoDex takes the 30-min pre-meal <b>baseline</b>, then measures the <b>peak rise</b>, <b>time-to-peak</b>, the <b>+2 h delta</b> (how much is still elevated two hours later — the classic postprandial-control number), and how often glucose <b>returned to baseline</b> within 3 h. A lower peak, earlier time-to-peak, small +2 h delta and high return % all signal a well-handled meal. A meal from a food log is scored on the days it was eaten. A marker that you type has no date, so it is <b>assumed daily</b>. <span style="opacity:.7">Directional — depends on your meal markers being roughly accurate; v1 has no carb-quantity input.</span></div>`;
  }

  function renderDaily(r) {
    // build per-day 24h overlay traces from cleaned series
    const days = new Map();
    for (let i = 0; i < r.series.N; i++) {
      const skipped = r.series.gF[i] === r.series.FLAG.WARMUP || r.series.gF[i] === r.series.FLAG.GAP_LONG || !isFinite(r.series.gV[i]); // a Low/High cell has no value
      const d = new Date(r.series.gT[i]);
      const k = d.getUTCFullYear() + '-' + d.getUTCMonth() + '-' + d.getUTCDate();
      if (!days.has(k)) days.set(k, []);
      // A3 · a skipped cell leaves a gap marker, so the overlay breaks its path there and never joins across it.
      days.get(k).push(skipped ? { h: d.getUTCHours() + d.getUTCMinutes() / 60, v: null, gap: true } : { h: d.getUTCHours() + d.getUTCMinutes() / 60, v: r.series.gV[i] });
    }
    const daysCells = [...days.values()].map((pts) => ({ pts: pts.sort((a, b) => a.h - b.h) }));
    const daysDrawn = UI.dayOverlayDrawn(daysCells);
    // distribution values (analyzable)
    // DEEP-AUDIT §5: long-gap cells are interpolation, not measurement — keep them out of the daily distribution.
    const dvals = [];
    let dBridged = 0;
    for (let i = 0; i < r.series.N; i++) {
      if (r.series.gF[i] !== r.series.FLAG.WARMUP && r.series.gF[i] !== r.series.FLAG.COMPRESSION && r.series.gF[i] !== r.series.FLAG.GAP_LONG && isFinite(r.series.gV[i])) {
        dvals.push(r.series.gV[i]);
        if (r.series.gF[i] === r.series.FLAG.GAP) dBridged++;
      }
    }

    /* ∅ — THE TABLE NAMES THE DAYS IT REFUSED (row
       `2026-12-05-glucodex-page-prints-no-refused-day`). `perDay` refuses a day for a clock seam,
       for fewer readings than the floor, or for a day with no time-in-range share, and writes each
       one into `dailyRefused`. The export carried that record and the page did not, so a 4-row
       table over a 6-day record read as a 6-day record with 4 good days. `UI.refusedDays` holds the
       sentence for each reason and states an ABSENT record as absent, never as 0 refused. */
    const refusedBlock = UI.refusedDays(r.dailyRefused, r.daily.length);
    const rows = r.daily
      .map((d) => {
        const s = sevTIR(d.tir);
        return `<tr><td style="font-family:Inter,sans-serif;color:var(--text2);font-weight:600">${new Date(d.startMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</td>
      <td class="mono">${window.GluDisp.val(d.mean)}</td><td class="mono ${s}">${d.tir}%</td><td class="mono ${d.tbr <= r.hypoGoalInForce ? 'ok' : 'warn'}">${d.tbr}%</td><td class="mono">${d.tar}%</td><td class="mono">${d.cv}%</td><td class="mono">${d.gmi}%</td></tr>`;
      })
      .join('');

    $('dailyBody').innerHTML = `
    <div class="ch-grid">
      <div><div class="mini-h">Daily overlay <span class="mini-sub">${daysDrawn === daysCells.length ? daysCells.length + ' days' : daysDrawn + ' of ' + daysCells.length + ' days drawn (the rest hold under 3 measured points)'} · each faint line is one 24-h trace</span></div>${UI.dayOverlay(daysCells, { ymx: Math.max(300, r.max + 20) })}${UI.dayOverlayLegend(daysCells)}</div>
      <div><div class="mini-h">Glucose distribution <span class="mini-sub">all cells with a value · coloured by zone</span></div>${UI.distribution(dvals, { max: r.max + 20 })}${UI.distributionLegend(dvals, dBridged)}</div>
    </div>
    <div class="tbl-wrap show" style="margin-top:12px">
      <table><thead><tr><th>Day</th><th>Mean</th><th>TIR</th><th>TBR</th><th>TAR</th><th>CV</th><th>GMI</th></tr></thead><tbody>${rows}</tbody></table>
    </div>
    ${refusedBlock}`;
    $('dailySection').style.display = 'block';
  }

  // ════════════════════════════════════════════════════════════════════════
  //  FUSION — ingest ECGDex JSON → autonomic-risk vector + handshake
  // ════════════════════════════════════════════════════════════════════════
  // ─── nutrition (Cronometer) ──────────────────────────────────────────────────
  function loadNutrition(file) {
    const fr = new FileReader();
    fr.onload = (e) => {
      clearAlertsExceptInfo(); // an error of the file before this one must not stay beside a good load
      let nut;
      try {
        nut = DSP.parseNutrition(e.target.result);
      } catch (err) {
        showErr('Could not parse nutrition CSV: ' + (err.message || err));
        return;
      }
      // a file that gave no row changes nothing: the page keeps the log it had, and says what was refused
      const status = DSP.nutritionStatus(nut);
      if (!status.ok) {
        showErr(status.text + '.');
        return;
      }
      NUTRITION = nut;
      const st = $('nutStatus');
      st.textContent = status.text;
      st.classList.add('ok');
      $('nutLoad').classList.add('loaded');
      if (nut.shape === 'servings' && nut.mealMarkers && nut.mealMarkers.length) {
        MEALS = nut.mealMarkers.map((m) => ({ minOfDay: m.minOfDay, category: m.category, label: m.label, events: m.events }));
        saveMeals();
        renderMealList();
      }
      if (LASTPARSED) {
        reanalyzeMeals(true);
        const n = RESULT && RESULT.nutrition;
        showOK(
          nut.shape === 'servings'
            ? 'Loaded ' + nut.mealMarkers.length + ' meal markers from Cronometer servings — excursions re-annotated.'
            : n
              ? 'Nutrition log matched ' + n.matchedDays + ' shared days — carbs ⟷ glycemia correlation below.'
              : 'Nutrition log loaded — the match with the CGM record gave no result, so no shared-day count is known.'
        );
      } else showOK('Nutrition log loaded — will correlate once a CGM recording is analyzed.');
    };
    // Shrike report 2313 A2: the nutrition reader had no error handler.
    fr.onerror = () => {
      showErr('Could not read ' + file.name + (fr.error && fr.error.message ? ': ' + fr.error.message : '') + '.');
    };
    fr.readAsText(file);
  }

  function loadECGJSON(file) {
    const fr = new FileReader();
    fr.onload = (e) => {
      let json;
      try {
        json = JSON.parse(e.target.result);
      } catch {
        showErr('Could not parse ECGDex JSON.');
        return;
      }
      /* A FILE FROM ANOTHER NODE IS REFUSED (Shrike report 2313 A4). The branch was empty, so any
         JSON object was marked as a loaded ECGDex export and fused as one. */
      if (!json || typeof json !== 'object' || (json.node !== 'ECGDex' && !(json.schema && json.schema.node === 'ECGDex'))) {
        const from = (json && json.schema && json.schema.node) || (json && json.node) || null;
        showErr(file.name + ' is not an ECGDex export' + (from ? ' (it names the node ' + from + ')' : ' (it names no node)') + ', so it was not loaded.');
        return;
      }
      ECGJSON = json;
      $('ecgJsonStatus').textContent =
        '✅ ' +
        (json.schema ? 'schema ' + json.schema.version : json.version ? 'v' + json.version : 'loaded') +
        (json.recording && json.recording.startEpochMs ? ' · ' + new Date(json.recording.startEpochMs).toLocaleDateString(undefined, { timeZone: 'UTC' }) : '');
      $('ecgJsonStatus').classList.add('ok');
      $('ecgJsonLoad').classList.add('loaded');
      if (RESULT) {
        try {
          FUSION = computeFusion(RESULT, json);
          RESULT.fusion = FUSION;
          RESULT.events = RESULT.events.filter((ev) => ev.node === 'GlucoDex').concat(FUSION.events || []);
          renderKPI(RESULT);
          renderFusion(RESULT);
          renderGanglior(RESULT);
          renderTable(RESULT);
          showOK('Fusion computed — autonomic-risk vector vs glycemic variability cross-validated.');
        } catch (err) {
          showErr('Fusion failed: ' + (err.message || err));
        }
      } else showOK('ECGDex JSON loaded — will fuse once a CGM recording is analyzed.');
    };
    // Shrike report 2313 A3: the ECGDex JSON reader had no error handler.
    fr.onerror = () => {
      showErr('Could not read ' + file.name + (fr.error && fr.error.message ? ': ' + fr.error.message : '') + '.');
    };
    fr.readAsText(file);
  }

  /* A1 · THE SLOPE OF THE WINDOW SD, as `ecgdex-dsp.js` `hrvStability` computes it. The value has the
     name bσ(lnRMSSD) slope (Li & Kiyono 2026): the SD of ln RMSSD in each 30-minute window, then the
     trend of those SDs in ln units per hour. The fallback here fitted ln RMSSD itself against time,
     which is the trend of the LEVEL. A night whose level rose with a constant spread then printed a
     positive slope under this name, and the risk took it with weight 0.6. The level does not enter.
     The floors are the floors of the producer: 12 epochs, 3 epochs in a window, 3 windows. Below a
     floor the answer is null with its reason, so this route cannot give a slope that the producer
     refuses for the same epochs.
     `Number.isFinite` for the time (row 2026-09-28-…-admits-null): `isFinite(null)` is true, so a null
     minute offset entered the fit as minute 0. `tMin` comes from `ecgdex-dsp.js` as a number, so a
     string here is a malformed import and does not enter. */
  function lnRmssdSdSlope(epochs) {
    const refuse = (reason, nWindows) => ({ slope: /** @type {number|null} */ (null), nWindows, reason });
    const timed = (Array.isArray(epochs) ? epochs : []).filter((e) => e && Number.isFinite(e.tMin));
    if (timed.length < 12) return refuse('under-12-timed-epochs', null);
    const groups = [];
    let cur = [],
      wStart = timed[0].tMin;
    for (const e of timed) {
      if (e.tMin - wStart >= 30) {
        if (cur.length >= 3) groups.push({ tMin: wStart, epochs: cur });
        cur = [];
        wStart = e.tMin;
      }
      cur.push(e);
    }
    if (cur.length >= 3) groups.push({ tMin: wStart, epochs: cur });
    const xs = [],
      ys = [];
    for (const g of groups) {
      // an epoch with no RMSSD leaves the window; it is not a 0 in ln units
      const lnR = g.epochs
        .map((e) => e.rmssd)
        .filter((v) => typeof v === 'number' && isFinite(v))
        .map((v) => Math.log(Math.max(1, v)));
      if (lnR.length < 3) continue;
      const m = lnR.reduce((a, b) => a + b, 0) / lnR.length;
      const sd = Math.sqrt(lnR.reduce((a, b) => a + (b - m) * (b - m), 0) / (lnR.length - 1)); // sample SD, as the producer
      xs.push(g.tMin / 60); // hours
      ys.push(sd);
    }
    if (xs.length < 3) return refuse('under-3-windows', xs.length);
    const n = xs.length,
      mx = xs.reduce((a, b) => a + b, 0) / n,
      my = ys.reduce((a, b) => a + b, 0) / n;
    let num = 0,
      den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) * (xs[i] - mx);
    }
    if (den === 0) return refuse('windows-at-one-time', n);
    return { slope: +(num / den).toFixed(4), nWindows: n, reason: /** @type {string|null} */ (null) };
  }
  /* A VALUE OF THE ECGDEX FILE IS A NUMBER, OR IT IS ABSENT (board #31079). The file comes from outside, and the
     card prints its values. `computeFusion` lists each field that holds something else in `notNumbers`. */
  const NOT_A_NUMBER = 'The ECGDex file holds no number here.';
  const SLOPE_WHY = {
    'not-a-number-in-file': NOT_A_NUMBER,
    'under-12-timed-epochs': 'under 12 epochs with a time',
    'under-3-windows': 'under three 30-minute windows',
    'windows-at-one-time': 'windows at one time'
  };

  /* §∅ (Tern batch 134 F1) — the ECG span, read from the export and never invented. `endEpochMs` is
     the clock position of the last sample; `durSec` (`durationSec` on the older shape) is the declared
     length, which bounds the end when the clock end is absent. The basis travels with the number, so a
     reader can tell a measured end from a derived one, and an absent span stays absent. */
  function ecgNightSpan(rec, startMs) {
    const none = { endMs: /** @type {number|null} */ (null), basis: /** @type {string|null} */ (null) };
    if (startMs == null || !rec) return none;
    const endClock = rec.endEpochMs;
    if (typeof endClock === 'number' && isFinite(endClock) && endClock >= startMs) return { endMs: endClock, basis: 'end-clock' };
    const durSec = rec.durSec != null ? rec.durSec : rec.durationSec;
    if (typeof durSec === 'number' && isFinite(durSec) && durSec > 0) return { endMs: startMs + durSec * 1000, basis: 'declared-duration' };
    return none;
  }

  /* §∅ (Tern batch 134 F2) — the nocturnal episodes that intersect the ECG span, with the count this
     scoping dropped. A refusal states WHY: no episode list at all, no ECG start, or no ECG span. An
     episode with no stamps cannot be placed either, so it is counted on its own line.
     (Tern #24048) — `coverage` is `DSP.spanCoverage` of the ECG span. A night with no measured cell holds
     no answer, so it refuses; a partly measured night keeps its count and carries the coverage.
     (Tern #24134) — an episode needs 15 min, so "none" over less measured glucose says nothing and refuses.
     An episode that was found stays: it is a measurement, and it can start before the ECG. */
  function ecgNightHypos(hypos, startMs, endMs, nullReason, coverage) {
    const refuse = (reason) => ({ hypos: /** @type {any[]|null} */ (null), nInEcgNight: null, nOutsideEcgNight: null, nUnstamped: null, coverage: coverage || null, reason });
    if (hypos == null) return refuse(nullReason || 'hypo-cadence-unmeasured');
    if (startMs == null) return refuse('ecg-start-absent');
    if (endMs == null) return refuse('ecg-span-unknown');
    if (coverage && coverage.night.spanMin === 0) return refuse('ecg-outside-night-hours');
    if (coverage && coverage.night.cells === 0) return refuse('no-glucose-on-ecg-night');
    const stamped = hypos.filter((h) => h && typeof h.startMs === 'number' && typeof h.endMs === 'number');
    const kept = stamped.filter((h) => h.endMs >= startMs && h.startMs <= endMs);
    if (coverage && !kept.length && coverage.night.measuredMin < 15) return refuse('ecg-night-glucose-under-15-min');
    return { hypos: kept, nInEcgNight: kept.length, nOutsideEcgNight: stamped.length - kept.length, nUnstamped: hypos.length - stamped.length, coverage: coverage || null, reason: null };
  }

  function computeFusion(r, json) {
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const notNumbers = /** @type {string[]} */ ([]);
    // an absent value stays as it is; a value that is not a finite number becomes null, and its name goes on the list
    const num = (name, v) => {
      if (v == null || Number.isFinite(v)) return v;
      notNumbers.push(name);
      return null;
    };
    // ── pull autonomic-risk inputs (priority order, defensive across schema versions) ──
    const hrvStab = json.hrvStability || null;
    const epochsIn = (json.timeseries && json.timeseries.epochs) || json.epochs || [];
    const epochs = (Array.isArray(epochsIn) ? epochsIn : []).filter((e) => e && typeof e === 'object');
    let slope = num('slope', hrvStab && hrvStab.sigma_lnRMSSD_slope) ?? null;
    let slopeRecomputed = false,
      slopeReason = /** @type {string|null} */ (null),
      slopeWindows = /** @type {number|null} */ (null);
    if (slope == null) {
      const s = lnRmssdSdSlope(epochs);
      slopeWindows = s.nWindows;
      if (s.slope != null) {
        slope = s.slope;
        slopeRecomputed = true;
      } else slopeReason = notNumbers.includes('slope') ? 'not-a-number-in-file' : s.reason;
    }
    const surgeEsc = num('surge', json.apnea && json.apnea.surgeEscalationPct) ?? null;
    /* `couplingStrength` is not read, in no export of any age. Its weights had no source, and a record with no link
       added a high risk from chance alone (#29537, Tern #29580 point 5). */
    const cvhrIdx = json.apnea ? num('cvhr', json.apnea.cvhrIndex) : null;
    const ecgStartMs = num('start', json.recording && json.recording.startEpochMs) || num('start', json.t0Ms) || null;
    /* §∅ (Tern batch 134 F1) — a night verdict needs a SPAN, so the end is read here, beside the
       start, and every consumer below reads the same pair. `recording.endEpochMs` is the clock end the
       producer read from the file; `durSec` is the declared LENGTH, which places a lower bound on the
       end when the clock end is absent. With neither, the span is UNKNOWN: `null` and a named reason,
       never a span this page invented. */
    const ecgSpan = ecgNightSpan(json.recording, ecgStartMs);
    const ecgEndMs = ecgSpan.endMs,
      ecgSpanBasis = ecgSpan.basis;

    // ── ECG MORPHOLOGY (ECGDex 1.1+) — defensive across nestings ──
    const mInt = (json.morphology && json.morphology.intervals) || json.intervals || (json.nonlinear && json.nonlinear.intervals) || null;
    const qtcB = mInt ? num('qtc', mInt.qtcBazett) : null,
      qtcF = mInt ? num('qtc', mInt.qtcFridericia) : null;
    const qtc = qtcB ?? qtcF ?? null;
    const qtcMethod = qtcB != null ? 'Bazett' : qtcF != null ? 'Fridericia' : null;
    const prInt = mInt ? num('pr', mInt.pr) : null,
      qrsDur = mInt ? num('qrs', mInt.qrsDur) : null,
      stLevel = mInt ? num('st', mInt.stLevel) : null;
    const sex = (r.profile && r.profile.sex) || 'M';
    /* §∅ (task 32) — `resolve('sex')` files an unentered sex under origin 'pop', so the sex-specific
       QTc bound was published as though the user had stated the sex it depends on. The identity
       stays the engine's labelled prior (ECG/Ppg read it the same way); the surfaces that print the
       bound say when it was assumed, and an unknown sex keeps the STRICTER male bound so a real
       prolongation is over-flagged rather than silently cleared. */
    // QTc prolongation thresholds (consensus): >450 M / >460 F borderline, >470/>480 prolonged.
    const qtcBorderline = sex === 'F' ? 460 : 450,
      qtcLong = sex === 'F' ? 480 : 470;
    const qtcProlonged = qtc != null && qtc > qtcBorderline;

    // ── HYPOGLYCEMIA ⟷ QTc fusion (the clinically real glucose×morphology link) ──
    //   Nocturnal hypoglycemia prolongs QTc (sympathoadrenal surge + hypokalemia) and is
    //   implicated in the "dead-in-bed" arrhythmia. GlucoDex sees the hypos; ECGDex now
    //   exports QTc. The same-night coincidence is a cross-node signal neither sees alone.
    /* §∅ (Tern batch 134 F2) — the read took EVERY night low of the whole CGM record, so a low from
       a night 34 hours away raised the same-night hypo⟷QTc flag. The episodes are scoped to the ECG
       span first, the dropped count is published, and an unscopable span sends its own reason into the
       reader so the note never borrows the cadence refusal. */
    /* (Tern #24048) — counted once, and read by the hypo scope here and by the alignment verdict below. */
    const glucoseCoverage = DSP.spanCoverage(r.series, ecgStartMs, ecgEndMs);
    const hypoScope = ecgNightHypos(r.nocturnalHypo, ecgStartMs, ecgEndMs, r.nocturnalHypoReason, glucoseCoverage);
    const { nNocturnalHypo, minNightGlucose, hypoQtcRisk, hypoQtcReason, hypoQtcNote } = DSP.hypoQtcRead(hypoScope.hypos, qtc, qtcBorderline, qtcLong, sex, hypoScope);
    const morph = mInt
      ? {
          qtc,
          qtcMethod,
          qtcBorderline,
          qtcLong,
          qtcProlonged,
          pr: prInt,
          qrsDur,
          stLevel,
          pPresent: json.morphology && json.morphology.intervals ? json.morphology.intervals.pWaveResolved : null,
          hypoQtcRisk,
          hypoQtcReason,
          hypoQtcNote,
          hypoPartly: hypoScope.reason == null && glucoseCoverage && !glucoseCoverage.night.full ? glucoseCoverage.night.measuredMin + ' of ' + glucoseCoverage.night.spanMin + ' min covered' : null,
          nNocturnalHypo,
          minNightGlucose,
          nHyposOutsideEcgNight: hypoScope.nOutsideEcgNight,
          nHyposUnstamped: hypoScope.nUnstamped,
          hypoScopeReason: hypoScope.reason,
          hypoScopeBasis: hypoScope.reason == null ? ecgSpanBasis : null
        }
      : null;

    // ── NOCTURNAL QTc TREND ⟷ overnight glucose (ECGDex 1.2+ forward-compat) ──
    //   ECGDex doesn't yet export a per-epoch QTc series — only a summary median beat.
    //   When it does (morphology.qtcTrend[] / timeseries.epochs[].qtc), line each QTc
    //   point up against GlucoDex's measured glucose at that wall-clock and correlate:
    //   a rising QTc that tracks falling glucose is the beat-level hypo⟷repolarisation link.
    if (morph) {
      const mo = json.morphology || {};
      let trend = Array.isArray(mo.qtcTrend) ? mo.qtcTrend : null;
      if (!trend && Array.isArray(epochs) && epochs.some((e) => e.qtc != null || e.qtcBazett != null))
        trend = epochs.filter((e) => e.qtc != null || e.qtcBazett != null).map((e) => ({ tMin: e.tMin, qtc: e.qtc != null ? e.qtc : e.qtcBazett }));
      // glucose at a wall-clock ms (nearest cleaned cell, skip warm-up)
      const gluAt = (ms) => {
        let best = null,
          bd = 1e9;
        const cad = r.series.cadence * 60000;
        const idx = Math.round((ms - r.series.gT[0]) / cad);
        for (let k = Math.max(0, idx - 2); k <= Math.min(r.series.N - 1, idx + 2); k++) {
          // …and skip a long gap, which is a drawn line, and a Low/High cell, which has no value
          if (r.series.gF[k] === r.series.FLAG.WARMUP || r.series.gF[k] === r.series.FLAG.GAP_LONG || !isFinite(r.series.gV[k])) continue;
          const d = Math.abs(r.series.gT[k] - ms);
          if (d < bd) {
            bd = d;
            best = r.series.gV[k];
          }
        }
        return bd <= cad * 3 ? best : null;
      };
      if (trend && trend.length >= 4 && ecgStartMs) {
        const qs = [],
          gs = [],
          pairs = [];
        for (const pt of trend) {
          /* ── A POINT WITH NO TIME HAS NO PLACE ON THE AXIS (§∅, residue 2026-09-24-…-tmin-sentinel) ──
             This read `ecgStartMs + (pt.tMin || 0) * 60000`, so a point whose `tMin` was absent or
             non-numeric was placed AT ECG START — where `gluAt` pairs it with whatever glucose happens to
             sit at t0 and pushes it into the QTc⟷glucose correlation as a real pair. Absence entering a
             correlation as the value 0 is §∅ at the axis rather than at the sample.
             ⚠️ `Number.isFinite`, NOT the bare `isFinite` used at :931, and that is the whole point:
             `isFinite(null)` is **true** and `isFinite([])` is **true** (both coerce to 0), so the loose
             form ADMITS two of the exact shapes this guard exists to reject and re-places them at t0.
             Measured 2026-09-28: null→0, []→0, "12"→720000 under the loose guard; `Number.isFinite`
             rejects all three. A guard must test the type it is about to use, not a coercion of it.
             `qtc` is checked the same way for the same reason: `pt.qtc != null` admits NaN, `[]` and a
             string, and `qs` feeds `DSP.pearson` directly — a non-number there is arithmetic on a shape,
             not a measurement.
             ⚠️ PREVENTIVE, and the PR says so: `trend` is read first from `json.morphology.qtcTrend`, a
             field ECGDex does not yet write (see the block comment above), so no shipped export reaches
             this today. The fallback path builds `tMin` from `ecgdex-dsp.js`'s `+(w0/60).toFixed(1)`,
             always finite. This closes the door before the producer exists rather than after it ships. */
          if (!pt || !Number.isFinite(pt.tMin) || !Number.isFinite(pt.qtc)) continue;
          const ms = ecgStartMs + pt.tMin * 60000;
          const g = gluAt(ms);
          if (g != null) {
            qs.push(pt.qtc);
            gs.push(g);
            pairs.push({ ms, qtc: pt.qtc, glu: Math.round(g) });
          }
        }
        if (qs.length >= 4) {
          morph.qtcTrend = {
            n: qs.length,
            r: DSP.pearson(gs, qs),
            pairs,
            qtcRange: [Math.min(...qs), Math.max(...qs)],
            note: 'Per-epoch QTc lined up against same-clock glucose. A negative r (QTc rises as glucose falls) is the beat-level hypoglycemia⟷repolarisation signature.'
          };
        }
      }
      /* T-wave alternans (µV), if exported. The figure alone (ruling #25187, F2): it is a largest
         difference of two averages, so noise only raises it, and 47 µV has no noise floor here. The
         export keeps the key `abnormal`, and null says that this node judges nothing. */
      const twa = num('twa', mo.twa != null ? mo.twa : mInt && mInt.twa) ?? null;
      if (twa != null)
        morph.twa = {
          uv: twa,
          controlUv: num('controlUv', mo.tWaveAlternans && mo.tWaveAlternans.controlUv) ?? null,
          abnormal: null,
          note: 'T-wave alternans from the ECGDex export, shown as it arrived. `controlUv` is the noise control from the same beats, and null says that the export holds none. The 47 µV limit of the clinical test has no noise floor for this figure, so GlucoDex does not judge it.'
        };
      morph.trendAvailable = !!morph.qtcTrend;
      morph.twaAvailable = twa != null;
    }

    // ── autonomic-risk scalar (slope weighted highest; others corroborate) ──
    const parts = [];
    const w = [];
    let slopeRisk = null;
    if (slope != null) {
      slopeRisk = clamp(0.5 + slope * 4, 0, 1);
      parts.push(slopeRisk);
      w.push(0.6);
    } // rising slope = instability
    let surgeRisk = null;
    if (surgeEsc != null) {
      surgeRisk = clamp(surgeEsc / 60, 0, 1);
      parts.push(surgeRisk);
      w.push(0.2);
    }
    const wsum = w.reduce((a, b) => a + b, 0) || 1;
    const autoRisk = parts.length ? +(parts.reduce((a, b, i) => a + b * w[i], 0) / wsum).toFixed(3) : null;

    // ── glycemic-variability scalar (measured by GlucoDex) ──
    const cvR = clamp((r.cv - 25) / 25, 0, 1),
      // ∅ `present` is three-state. null = no day held both windows, so there is no dawn term; false = measured, no rise = 0.
      dawnR = r.dawn.present == null ? null : clamp((r.dawn.present ? r.dawn.medianDelta : 0) / 60, 0, 1);
    /* ∅ `r.mage || 50` got BOTH kinds of zero wrong, and this score reaches the export, the
       IR band and a ganglior event's confidence.
         • UNCOMPUTED — `mage()` returns null for a record shorter than 4 turning points, and this
           same file renders that as '—' at L514/L702/L1388 while the export note says null means
           not computed. Here it silently became a mid-range 50.
         • NO EXCURSION — with no excursion above 1 SD, `mage()` once returned `round(sd, 0)`, which
           for a flat trace is 0. `0 || 50` then reported the LEAST variable trace possible as
           mid-range variability, inverting the metric it was standing in for. `mage()` now
           returns null there, because no excursion means no mean to take.
       An absent term is dropped and the remaining weights renormalise — over 0.65 without MAGE, 0.8
       without dawn, and CV alone without both. `autoRisk` above already has this shape. When every term
       is present the arithmetic is byte-identical. */
    const mageR = r.mage != null ? clamp((r.mage - 40) / 80, 0, 1) : null;
    let glyVar;
    if (dawnR != null) glyVar = mageR != null ? +(0.45 * cvR + 0.35 * mageR + 0.2 * dawnR).toFixed(3) : +((0.45 * cvR + 0.2 * dawnR) / 0.65).toFixed(3);
    else glyVar = mageR != null ? +((0.45 * cvR + 0.35 * mageR) / 0.8).toFixed(3) : +cvR.toFixed(3);

    // ── concordance: do autonomic instability & glycemic variability point the same way? ──
    const autoHigh = autoRisk != null && autoRisk >= 0.55;
    const glyHigh = glyVar >= 0.4;
    let concordance = autoRisk == null ? 'autonomic-input-missing' : autoHigh === glyHigh ? (autoHigh ? 'concordant-elevated' : 'concordant-low') : 'discordant';

    // ── night alignment honesty ──
    let nightOverlap = /** @type {boolean|null} */ (null),
      alignNote,
      alignReason = /** @type {string|null} */ (null),
      overlapMs = /** @type {number|null} */ (null);
    if (ecgStartMs) {
      /* §5 — NO local-clock midnight on this path. `new Date(ecgStartMs).setHours(0, 0, 0, 0)` stood
         here and was never read: on a floating `tMs` it means midnight in the VIEWER's zone, so the
         moment the next edit reached for it the "same calendar night?" verdict would differ by whole
         hours between two people opening one export, while the date printed below stays UTC. The
         overlap test needs no midnight — it bounds the CGM window against `ecgStartMs` in floating ms. */
      /* §∅ F1 — `gT[0] <= ecgStartMs + 24 h && gT[N-1] >= ecgStartMs − 12 h` was a 60-hour BAND, not an
         overlap: a CGM window that ENDS twelve hours before the ECG begins satisfies both halves, and
         the page printed "Aligned night" over two records that share no second. The verdict is now the
         intersection of the two spans, and it refuses when the ECG span is unknown. */
      if (ecgEndMs == null) {
        alignReason = 'ecg-span-unknown';
        alignNote = 'ECG export declares neither an end timestamp nor a duration, so its overlap with the CGM window is not measured — comparing typical-night profiles (directional).';
      } else {
        const cgmStartMs = r.series.gT[0],
          cgmEndMs = r.series.gT[r.series.N - 1];
        overlapMs = Math.min(cgmEndMs, ecgEndMs) - Math.max(cgmStartMs, ecgStartMs);
        /* (Tern #24048) — the ends of the CGM file do not say that it measured glucose between them.
           Two spans that intersect with no measured cell inside carry no verdict: null, with its reason. */
        const noGlucose = overlapMs > 0 && !(glucoseCoverage && glucoseCoverage.all.cells > 0);
        nightOverlap = noGlucose ? null : overlapMs > 0;
        if (noGlucose) alignReason = 'no-glucose-in-ecg-span';
        alignNote = noGlucose
          ? 'The CGM record holds no glucose reading during the ECG recording (' +
            new Date(ecgStartMs).toLocaleDateString(undefined, { timeZone: 'UTC' }) +
            ') — comparing typical-night profiles, not the same night (directional).'
          : nightOverlap
            ? 'ECG night (' +
              new Date(ecgStartMs).toLocaleDateString(undefined, { timeZone: 'UTC' }) +
              ') overlaps the CGM window by ' +
              Math.round(overlapMs / 60000) +
              ' min — aligned by shared wall-clock' +
              (ecgSpanBasis === 'declared-duration' ? ', the ECG end read from its declared duration.' : '.') +
              (glucoseCoverage && !glucoseCoverage.all.full ? ' Glucose was measured for ' + glucoseCoverage.all.measuredMin + ' of ' + glucoseCoverage.all.spanMin + ' min of the ECG recording.' : '')
            : 'ECG and CGM appear to be different nights — comparing typical-night profiles, not the same night (directional).';
      }
    } else {
      alignReason = 'ecg-start-absent';
      alignNote = notNumbers.includes('start')
        ? 'Start time of the ECG: ' + NOT_A_NUMBER + ' The page compares typical-night profiles.'
        : 'ECG export carries no start timestamp — comparing typical-night profiles.';
    }

    // the spread of the glucose measured DURING this ECG night, never of the whole record's nights (Tern #24204)
    const nightSpread = DSP.ecgNightCV(r.series, ecgStartMs, ecgEndMs);
    const nightCV = nightSpread.cv;

    // ── the producer-side values of this night ──
    // The old `(nightCV || r.cv)` silently substituted the DAYTIME CV when there was no nocturnal coverage,
    // and still surfaced (and emitted) the number as a NOCTURNAL risk. With no night data the risk is
    // UNKNOWN — null — and the nocturnal_glucose_risk event is not emitted at all (DEEP-AUDIT §5 residue).
    const nocturnalGlucoseRisk = nightCV == null ? null : +(0.5 * glyVar + 0.5 * clamp(nightCV / 50, 0, 1)).toFixed(3);
    /* §∅ (Tern #27493 S6) — this field held one of three constants, picked by the concordance word, plus a
       term from the autonomic risk, on a −1..1 scale. One ECG night has no correlation. The word stays in
       `concordance` and in the event; the number is absent, and the reason says why. */
    const glucoseAutonomicCorrelation = null;
    const glucoseAutonomicCorrelationReason = 'one-ecg-night';

    // ── Ganglior events emitted back onto the bus ──
    // The 0.1 is credit for a slope the PRODUCER measured. A recomputed slope does not earn it, and neither does no slope at all.
    const conf = +(0.5 + 0.3 * (r.pctActive / 100) + (slope != null && !slopeRecomputed ? 0.1 : 0)).toFixed(2);
    const t0 = DSP.hhmm(ecgStartMs || r.t0Ms);
    // absolute floating wall-clock ms for the fusion anchor (Clock Contract §6); null when no anchor.
    const t0ms = ecgStartMs || r.t0Ms || null;
    const events = [{ t: t0, tMs: t0ms, impulse: 'glucose_autonomic_correlation', node: 'GlucoDex', conf, meta: { concordance, autoRisk, glyVar } }];
    // Only emit a NOCTURNAL risk when there is nocturnal data behind it (DEEP-AUDIT §5).
    if (nocturnalGlucoseRisk != null) {
      events.push({
        t: t0,
        tMs: t0ms,
        impulse: 'nocturnal_glucose_risk',
        node: 'GlucoDex',
        conf,
        meta: {
          value: nocturnalGlucoseRisk,
          nightCV,
          nightCVMeasuredMin: nightSpread.measuredMin,
          nightCVScope: 'ecg-night',
          glyVar,
          glyVarScope: 'whole-record'
        }
      });
    }
    /* §∅ (Tern batch 134 F3) — the impulse shipped at conf 0.95 beside `nightOverlap: false`, and it
       carried no overlap field of its own, so a consumer read a same-night arrhythmic coincidence off
       two records from different nights. The pattern IS a same-night claim: it is raised only when the
       two spans intersect, and the event states the overlap it rests on. */
    if (morph && morph.hypoQtcRisk === 'elevated' && nightOverlap === true) {
      events.push({
        t: t0,
        tMs: t0ms,
        impulse: 'hypo_qtc_arrhythmia_risk',
        node: 'GlucoDex',
        conf: +Math.min(0.95, conf + 0.05).toFixed(2),
        meta: {
          qtcMs: morph.qtc,
          nocturnalHypos: morph.nNocturnalHypo,
          nadirMgdl: morph.minNightGlucose,
          nightOverlap: nightOverlap,
          overlapMin: overlapMs == null ? null : Math.round(overlapMs / 60000),
          glucoseMin: glucoseCoverage ? glucoseCoverage.all.measuredMin : null,
          ecgSpanBasis: ecgSpanBasis
        }
      });
    }

    return {
      slope,
      slopeRecomputed,
      slopeReason,
      slopeWindows,
      slopeRisk,
      surgeEsc,
      surgeRisk,
      cvhrIdx,
      autoRisk,
      glyVar,
      concordance,
      nightOverlap,
      alignNote,
      alignReason,
      overlapMs,
      glucoseCoverage,
      ecgEndMs,
      ecgSpanBasis,
      hypoScope,
      nightCV,
      nightCVReason: nightSpread.reason,
      nightCVMeasuredMin: nightSpread.measuredMin,
      nightCVSpanMin: nightSpread.spanMin,
      nocturnalGlucoseRisk,
      glucoseAutonomicCorrelation,
      glucoseAutonomicCorrelationReason,
      ecgStartMs,
      morph,
      notNumbers,
      inputs: { usedSlope: slope != null, usedSurge: surgeEsc != null, usedMorphology: morph != null, nEpochs: epochs.length },
      events
    };
  }

  /* What the two halves of `nocturnal_glucose_risk` cover, or why there is no value. */
  function nightRiskNote(f) {
    if (f.nocturnalGlucoseRisk != null) return 'glucose CV of the ECG night (' + f.nightCVMeasuredMin + ' of ' + f.nightCVSpanMin + ' min measured) with the glycemic variability of the whole record';
    return {
      'ecg-start-absent': 'the ECG export carries no start time',
      'ecg-span-unknown': 'the ECG export gives no end time and no duration',
      'no-ecg-cgm-overlap': 'the ECG and the CGM record share no time',
      'no-glucose-in-ecg-span': 'no glucose was measured during the ECG',
      'glucose-night-too-short': 'only ' + f.nightCVMeasuredMin + ' min of glucose during the ECG, and the value needs 180 min'
    }[f.nightCVReason];
  }
  function renderFusion(r) {
    const f = r.fusion;
    if (!f) {
      $('fusionResult').style.display = 'none';
      $('fusionEmpty').style.display = 'block';
      return;
    }
    $('fusionEmpty').style.display = 'none';
    $('fusionResult').style.display = 'block';
    /* The point and the pill have one fixed colour. Their colour came from the risk band that
       board #25122 removed (card 19). A colour here would bring its verdict back. */
    const col = UI.COLORS.blue;
    // a field of the file that held something other than a number: the figure is absent, and its place says why
    const isBad = (name) => (f.notNumbers || []).includes(name);
    const badPill = (label) => `<div class="gang-pill">${label} <b>—</b> · ${NOT_A_NUMBER}</div>`;
    // autonomic vector pills
    const vec = [];
    vec.push(
      `<div class="gang-pill"${f.slope != null ? ` style="border-color:${f.slopeRisk > 0.55 ? UI.COLORS.amber : UI.COLORS.dim}"` : ''}><b>bσ(lnRMSSD) slope</b> ${f.slope != null ? (f.slope > 0 ? '+' : '') + f.slope + '/h' : '—' + (f.slopeReason ? ' · ' + (SLOPE_WHY[f.slopeReason] || f.slopeReason) : '')}${f.slopeRecomputed ? ' · recomputed from ' + f.slopeWindows + ' windows' : ''}</div>`
    );
    if (f.surgeEsc != null) vec.push(`<div class="gang-pill">surge escalation <b>${f.surgeEsc > 0 ? '+' : ''}${f.surgeEsc}%</b></div>`);
    else if (isBad('surge')) vec.push(badPill('surge escalation'));
    vec.push(`<div class="gang-pill" style="border-color:${col};color:${col}"><b>autonomic risk ${f.autoRisk != null ? f.autoRisk : '—'}</b></div>`);

    // 2D plane point (autonomic × glycemic)
    const scatter = UI.fusionScatter([{ x: f.autoRisk, y: f.glyVar, label: 'this night', col }], {
      absentMsg: 'No point drawn — the autonomic risk of this night was not measured, so it has no place on the x axis.',
      xmn: 0,
      xmx: 1,
      ymn: 0,
      ymx: 1,
      xlab: 'autonomic instability →',
      ylab: 'glycemic variability →'
    });

    const concTxt = {
      'concordant-elevated':
        '<b style="color:var(--status-concern)">Concordant — both elevated.</b> ECGDex\'s autonomic instability and GlucoDex\'s glucose variability agree, the stronger cross-node signal neither app sees alone.',
      'concordant-low': '<b style="color:var(--status-ok)">Concordant — both low.</b> Stable autonomics and stable glucose corroborate each other.',
      discordant: '<b style="color:var(--amber)">Discordant.</b> One channel is elevated and the other isn\'t — worth another aligned night before reading into it.',
      'autonomic-input-missing': 'Autonomic input unavailable in this export — showing the glycemic side only.'
    }[f.concordance];

    $('fusionBody').innerHTML = `
    ${f.nightOverlap !== true ? `<div class="q-note" style="color:var(--amber);border:1px solid rgba(255,184,77,.28);background:rgba(255,184,77,.06);border-radius:8px;padding:10px 13px;margin-bottom:12px">${f.nightOverlap == null ? (f.alignReason === 'no-glucose-in-ecg-span' ? '⚠ <b>No glucose during the ECG.</b> ' : '⚠ <b>Overlap not measured.</b> ') + f.alignNote + ' The page states no night alignment it did not measure,' : "⚠ <b>Different nights.</b> This ECG export and the CGM window don't share a calendar night,"} so the readout compares <i>typical-night</i> autonomic profile against <i>average</i> glycemic variability — not the same night. Until a Ganglior <b>Integrator</b> timestamp-aligns the two nodes to one night, treat this comparison as directional. It's the single biggest thing to solve for clinical value, and it's a known v1 limitation — not a modelling error.</div>` : `<div class="q-note" style="color:var(--green);border:1px solid rgba(57,217,138,.25);background:rgba(57,217,138,.06);border-radius:8px;padding:10px 13px;margin-bottom:12px">${UI.alignedText(f.overlapMs, f.ecgEndMs != null && f.ecgStartMs != null ? f.ecgEndMs - f.ecgStartMs : null)}${f.glucoseCoverage && !f.glucoseCoverage.all.full ? ` Glucose was measured for ${f.glucoseCoverage.all.measuredMin} of ${f.glucoseCoverage.all.spanMin} min of the ECG recording.` : ''}</div>`}
    <div>
      <div>
        <div class="mini-h">Autonomic ⟷ Glycemic <span class="mini-sub">ECGDex-predicted instability vs GlucoDex-measured variability</span></div>
        ${scatter}${UI.fusionLegend([{ x: f.autoRisk, y: f.glyVar }])}
        <div class="fx-inputs">CV ${r.cv}% · MAGE ${r.mage == null ? '—' : window.GluDisp.spread(r.mage)} · dawn ${r.dawn.present == null ? '—' : r.dawn.present ? '+' + window.GluDisp.val(r.dawn.medianDelta) : 'none'}${f.autoRisk != null ? ' · autonomic ' + f.autoRisk : ''}</div>
      </div>
    </div>
    <div class="gang-summary" style="margin-top:10px">${vec.join('')}</div>
    ${
      f.morph
        ? (
            () => {
              const m = f.morph;
              const rk = { elevated: 'bad', 'qtc-only': 'warn', 'hypo-only': 'warn', clear: 'ok', none: 'neutral' }[m.hypoQtcRisk ?? 'none'];
              const rc = { bad: UI.COLORS.red, warn: UI.COLORS.amber, ok: UI.COLORS.green, neutral: UI.COLORS.dim }[rk];
              const qtcCol = m.qtc == null ? UI.COLORS.dim : m.qtcProlonged ? UI.COLORS.red : UI.COLORS.green;
              return `<div class="mini-h" style="margin-top:14px">${evBadge('QTc')}ECG morphology ⟷ glucose <span class="mini-sub">ECGDex 1.1 median-beat delineation · single-lead, directional</span></div>
      <div class="gang-summary">
        <div class="gang-pill" style="border-color:${qtcCol};color:${qtcCol}"><b>QTc ${m.qtc == null ? '—' : m.qtc + ' ms'}</b>${m.qtcMethod ? ' · ' + m.qtcMethod : ''}${m.qtcProlonged ? ' · prolonged' : ''}${m.qtc == null && isBad('qtc') ? ' · ' + NOT_A_NUMBER : ''}</div>
        ${m.pr != null ? `<div class="gang-pill">PR <b>${m.pr} ms</b></div>` : isBad('pr') ? badPill('PR') : ''}
        ${m.qrsDur != null ? `<div class="gang-pill">QRS <b>${m.qrsDur} ms</b></div>` : isBad('qrs') ? badPill('QRS') : ''}
        ${m.stLevel != null ? `<div class="gang-pill">ST <b>${m.stLevel > 0 ? '+' : ''}${m.stLevel} µV</b></div>` : isBad('st') ? badPill('ST') : ''}
        <div class="gang-pill" style="border-color:${rc};color:${rc}"><b>hypo⟷QTc ${{ elevated: 'ELEVATED', ['qtc-only']: 'QTc watch', ['hypo-only']: 'hypo only', clear: 'clear', none: '—' }[m.hypoQtcRisk ?? 'none']}</b>${m.hypoPartly ? ' · ' + m.hypoPartly : ''}</div>
      </div>
      ${m.hypoQtcRisk === 'elevated' ? `<div class="q-note" style="color:var(--red);border:1px solid rgba(255,107,122,.3);background:rgba(255,107,122,.06);border-radius:8px;padding:10px 13px">🫀 <b>Hypoglycemia ⟷ QTc-prolongation pattern.</b> ${m.hypoQtcNote}</div>` : `<div class="q-note">🫀 <b>Hypoglycemia ⟷ QTc:</b> ${m.hypoQtcNote} Nocturnal hypoglycemia is a recognised QTc-prolonging trigger (sympathoadrenal + hypokalemia) — GlucoDex measures the hypos, ECGDex 1.1 now exports QTc, so the same-night coincidence becomes a cross-node arrhythmic-risk read neither node makes alone.</div>`}
      ${(() => {
        const t = m.qtcTrend,
          tw = m.twa;
        const twaPill = tw
          ? `<div class="gang-pill"><b>TWA ${tw.uv} µV</b> · ${tw.controlUv != null ? `noise control ${tw.controlUv} µV` : isBad('controlUv') ? 'noise control — · ' + NOT_A_NUMBER : 'no noise control in this export'}</div>`
          : isBad('twa')
            ? badPill('TWA')
            : '';
        if (t) {
          const pts = t.pairs.map((p, i) => ({ x: i, y: p.qtc }));
          const rstr = t.r == null ? '—' : t.r;
          return `<div class="mini-h" style="margin-top:12px">${evBadge('QTc')}Nocturnal QTc ⟷ glucose trend <span class="mini-sub">${t.n} epochs aligned · r = ${rstr}</span></div>
            ${twaPill ? `<div class="gang-summary">${twaPill}</div>` : ''}
            ${UI.lineChart(pts, UI.COLORS.red, { W: 680, H: 140, xfmt: (x) => 'e' + (x + 1) })}
            <div class="q-note"><b>Beat-level coupling:</b> QTc ranged ${t.qtcRange[0]}–${t.qtcRange[1]} ms across the night; correlated against same-clock glucose at <b>r = ${rstr}</b> ${t.r != null && t.r <= -0.3 ? '<b style="color:var(--red)">— QTc rises as glucose falls, the beat-level hypoglycemia⟷repolarisation signature.</b>' : '(a strong negative r would mark glucose-driven repolarisation stress).'} ${t.note}</div>`;
        }
        return `<div class="q-note" style="opacity:.85">📈 <b>Per-epoch QTc trend:</b> this ECGDex export carries a single summary median-beat QTc, not a per-epoch series — so the beat-level QTc⟷glucose correlation can't run yet. GlucoDex is ready to consume <code>morphology.qtcTrend[]</code> (or <code>timeseries.epochs[].qtc</code>)${tw ? '' : ' and <code>morphology.twa</code>'} the moment ECGDex 1.2 exports ${tw ? 'it' : 'them'}. ${tw ? 'T-wave alternans was present and is shown above.' : twaPill ? '' : 'No T-wave alternans in this export either.'}</div>${twaPill ? `<div class="gang-summary">${twaPill}</div>` : ''}`;
      })()}`;
            }
          )()
        : ''
    }
    <div class="gang-summary">
      <div class="gang-pill" style="border-color:${UI.COLORS.blue}"><b>→ nocturnal_glucose_risk</b> ${f.nocturnalGlucoseRisk == null ? '—' : f.nocturnalGlucoseRisk} <span class="ge-meta">${nightRiskNote(f)}</span></div>
      <div class="gang-pill" style="border-color:${UI.COLORS.blue}"><b>→ glucose_autonomic_correlation</b> — · one ECG night gives no correlation</div>
      <div class="gang-pill">producer-side</div>
    </div>
    <div class="q-note" style="margin-top:10px">${concTxt} ${f.alignNote} The autonomic-risk vector weights the <b>bσ(lnRMSSD) slope</b> highest (Li &amp; Kiyono 2026 — rising overnight instability tracks glucose metabolism, |d|&gt;1.1)${f.slopeRecomputed ? ", here <b>recomputed from this export's epochs as the trend of the SD of ln RMSSD in each 30-minute window</b>, because the export carried no slope" : ''}${f.surgeEsc != null ? ', corroborated by late-night CVHR surge escalation' : ''}.
    <b>The handshake is bidirectional:</b> GlucoDex emits <code>nocturnal_glucose_risk</code> and <code>glucose_autonomic_correlation</code> back onto the bus. The second event carries the concordance word and no correlation, because one ECG night has none. <span style="opacity:.7">Directional, not diagnostic — the same honesty bar as ECGDex's est-AHI. No insulin-dosing advice.</span></div>`;
    $('fusionCard').className = 'card';
  }

  function renderGanglior(r) {
    const ev = r.events;
    $('gangCount').textContent = ev.length;
    const byType = (t) => ev.filter((e) => e.impulse === t).length;
    $('gangBody').innerHTML = `
    <div class="gang-summary">
      <div class="gang-pill"><b>${byType('glucose_excursion')}</b> glucose_excursion</div>
      <div class="gang-pill"><b>${byType('dawn_surge')}</b> dawn_surge</div>
      <div class="gang-pill"><b>${byType('nocturnal_hypo')}</b> nocturnal_hypo</div>
      ${r.fusion ? `<div class="gang-pill" style="border-color:${UI.COLORS.blue}"><b>${byType('glucose_autonomic_correlation') + byType('nocturnal_glucose_risk')}</b> fusion</div>` : ''}
      <div class="gang-pill">node <b>GlucoDex</b></div>
    </div>
    <div class="gang-stream">${ev
      .slice(0, 160)
      .map((e) => {
        const cls = e.impulse === 'nocturnal_hypo' || e.impulse === 'hypo_qtc_arrhythmia_risk' ? 'bad' : /correlation|risk/.test(e.impulse) ? 'fusion' : e.impulse === 'dawn_surge' ? 'surge' : '';
        const meta = e.meta
          ? Object.entries(e.meta)
              .filter(([k, v]) => typeof v !== 'object')
              .slice(0, 2)
              .map(([k, v]) => k + ' ' + escapeHTML(v))
              .join(' · ')
          : '';
        return `<div class="gang-ev ${cls}"><span class="ge-t">${e.t}</span><span class="ge-imp">${e.impulse}</span><span class="ge-meta">${meta}</span><span class="ge-conf">conf ${e.conf}</span></div>`;
      })
      .join('')}${ev.length > 160 ? `<div class="gang-more">+ ${ev.length - 160} more in JSON export</div>` : ''}</div>
    <div class="q-note">Canonical bus shape: <code>${ev[0] ? `{ "t":"${ev[0].t}", "impulse":"${ev[0].impulse}", "node":"GlucoDex", "conf":${ev[0].conf} }` : '{ "t":time, "impulse":name, "node":"GlucoDex", "conf":confidence }'}</code>. Glucose values in <code>meta</code> mirror the raw <code>ganglior.node-export</code> — always <b>mg/dL</b>, independent of the display toggle. GlucoDex is both <b>producer</b> (glucose events) and <b>consumer</b> (it ingests ECGDex exports) — the only node in the fleet that closes a bidirectional handshake.</div>`;
    $('gangSection').style.display = 'block';
  }

  function renderTable(r) {
    // GQ-1 (report 240 F2) · the note of a daypart row names the analysed cells behind its CV.
    const dpNote = (x) => (x && x.n != null ? ' · n ' + x.n.toLocaleString() : '');
    const f = r.fusion;
    const rows = [
      ['Source', r.source === 'synthetic' ? 'Synthetic CGM (demo)' : 'CGM file', '—', '—', 'neutral', 'One signal in — glucose'],
      ['Tier', r.tierLabel, '—', '—', 'neutral', r.tierMsg],
      // §∅ — the VALUE cell is the figure or the state word; the note cell names the node's token.
      ['Active duration', r.durDays == null ? UI.activeText(r) : r.durDays.toFixed(1), r.durDays == null ? '—' : 'days', '—', 'neutral', UI.cadText(r)],
      ['Sensor active', r.pctActive, '%', '≥70', r.pctActive >= 70 ? 'ok' : r.pctActive >= 50 ? 'warn' : 'bad', 'AGP validity floor'],
      [
        'Compression flagged',
        r.compMin,
        'min',
        '—',
        r.compMin == null ? 'neutral' : r.compMin > 0 ? 'warn' : 'ok',
        'Positional nocturnal artifact · held out of TBR' + (r.compMin == null ? ' · ' + UI.cadText(r) : '')
      ],
      [
        'Data confidence',
        r.dataQualityConf == null ? '—' : r.dataQualityConf,
        '×',
        '≥0.85',
        r.dataQualityConf == null ? 'neutral' : r.dqLabel === 'high' ? 'ok' : r.dqLabel === 'moderate' ? 'warn' : 'bad',
        'Scales stability-score interpretation'
      ],
      ['Readings', r.nReadings, '—', '—', 'neutral', 'Raw CGM samples ingested'],
      ['— Core glycemic —', '', '', '', 'neutral', 'consensus 2019 ranges'],
      ['Mean glucose', window.GluDisp.val(r.mean), window.GluDisp.label(), window.GluDisp.range(70, 140), bandOf('mean', r.mean), 'Average sensor glucose'],
      [gmiLabel(r), r.gmi == null ? '\u2014' : r.gmi, r.gmi == null ? '' : '%', '<6.0', bandOf('gmi', r.gmi, r.mean), '3.31 + 0.02392·mean — lab-A1c PROXY, not A1c'],
      ['Est. HbA1c', r.ea1c, '%', '<6.0', bandOf('ea1c', r.ea1c, r.mean), '(mean+46.7)/28.7 ADAG — differs from GMI'],
      ['SD', window.GluDisp.spread(r.sd), window.GluDisp.label(), '—', bandOf('sd', r.sd), 'Standard deviation'],
      ['CV', r.cv, '%', '<36', bandOf('cv', r.cv), 'SD/mean — stability threshold'],
      ['TIR 70–180', r.tir.tir, '%', '>70', sevTIR(r.tir.tir), 'Time in target range · standard adult goal'],
      ['TITR 70–140', r.titr, '%', '—', UI.gradeOf(r.titr, (v) => (v >= 50 ? 'ok' : v >= 30 ? 'warn' : 'bad')), 'Time in tight range · the colour steps are from this page'],
      /* the goal is for all time below 70, so this row takes the band of the sum, as the Time Below card does */
      [
        'TBR 54–69',
        r.tir.tbr1,
        '%',
        '<' + r.hypoGoalInForce + ' with ' + window.GluDisp.cmp('<', 54),
        window.GlucoRegistry.belowBand(r.tir.tbr1, r.tir.tbr2, r.hypoGoalInForce),
        'Time below range (low) · the goal is for all time below 70'
      ],
      ['TBR <54', r.tir.tbr2, '%', '<1', bandOf('tbr2', r.tir.tbr2), 'Time below range (very low)'],
      /* the goal is for all time above 180, so this row takes the band of the sum, as the Time Above card does */
      [
        'TAR 181–250',
        r.tir.tar1,
        '%',
        '<25 with ' + window.GluDisp.cmp('>', 250),
        window.GlucoRegistry.aboveBand(r.tir.tar1, r.tir.tar2),
        'Time above range (high) · the goal is for all time above 180'
      ],
      ['TAR >250', r.tir.tar2, '%', '<5', r.tir.tar2 < 5 ? 'ok' : 'bad', 'Time above range (very high)'],
      ['— Variability —', '', '', '', 'neutral', 'full series, not decimated'],
      ['MAGE', r.mage == null ? '—' : window.GluDisp.spread(r.mage), window.GluDisp.label(), '—', bandOf('mage', r.mage), 'Mean amplitude of excursions >1 SD'],
      ['CONGA-1h', r.conga1 == null ? '—' : window.GluDisp.spread(r.conga1), window.GluDisp.label(), '—', 'neutral', 'SD of 1-h differences'],
      ['CONGA-2h', r.conga2 == null ? '—' : window.GluDisp.spread(r.conga2), window.GluDisp.label(), '—', 'neutral', 'SD of 2-h differences'],
      ['CONGA-4h', r.conga4 == null ? '—' : window.GluDisp.spread(r.conga4), window.GluDisp.label(), '—', 'neutral', 'SD of 4-h differences'],
      ['MODD', r.modd == null ? '—' : window.GluDisp.spread(r.modd), window.GluDisp.label(), '—', moddBand(r), 'Mean of daily differences (graded from 2 d)' + moddCount(r)],
      ['GVP', r.gvp == null ? '—' : r.gvp, '%', '—', bandOf('gvp', r.gvp), 'Glucose variability percentage'],
      ...(r.daypart
        ? [
            ['CV · overnight', r.daypart.overnight.cv == null ? '—' : r.daypart.overnight.cv, '%', '<36', bandOf('cv', r.daypart.overnight.cv), '00–06h' + dpNote(r.daypart.overnight)],
            ['CV · morning', r.daypart.morning.cv == null ? '—' : r.daypart.morning.cv, '%', '<36', bandOf('cv', r.daypart.morning.cv), '06–12h' + dpNote(r.daypart.morning)],
            ['CV · afternoon', r.daypart.afternoon.cv == null ? '—' : r.daypart.afternoon.cv, '%', '<36', bandOf('cv', r.daypart.afternoon.cv), '12–18h' + dpNote(r.daypart.afternoon)],
            ['CV · evening', r.daypart.evening.cv == null ? '—' : r.daypart.evening.cv, '%', '<36', bandOf('cv', r.daypart.evening.cv), '18–24h' + dpNote(r.daypart.evening)]
          ]
        : []),
      ['J-index', r.jIndex, '—', '<30', bandOf('jIndex', r.jIndex), '0.001·(mean+SD)²'],
      [
        'MAG',
        r.magRate == null ? '—' : window.GluDisp.spread(r.magRate),
        window.GluDisp.label() + '/h',
        '—',
        bandOf('mag', r.magRate),
        'Mean absolute glucose rate of change' + (r.pathCadenceMin == null ? '' : ' · ' + r.pathCadenceMin + '-min steps')
      ],
      ['GRADE', r.grade ? r.grade.score : '—', '—', '<5', bandOf('grade', r.grade ? r.grade.score : null), 'Glycaemic risk score (Hill 2007)'],
      ['ADRR', r.adrr == null ? '—' : r.adrr, '—', '<20', bandOf('adrr', r.adrr), 'Average daily risk range (needs ≥2 d)'],
      ['LBGI', r.lbgi, '—', '<2.5', bandOf('lbgi', r.lbgi), 'Kovatchev low-BG index'],
      ['HBGI', r.hbgi, '—', '<4.5', bandOf('hbgi', r.hbgi), 'Kovatchev high-BG index'],
      ['— Patterns —', '', '', '', 'neutral', 'event-level → Ganglior'],
      [
        'Dawn phenomenon',
        r.dawn.present === true ? 'Present' : r.dawn.present === false ? 'Not flagged' : '—',
        r.dawn.medianDelta != null ? UI.signedText(r.dawn.medianDelta) + ' ' + window.GluDisp.label() : '—',
        '≥20 flags',
        r.dawn.present == null ? 'neutral' : bandOf('dawnRise', r.dawn.medianDelta),
        'Nadir(03–06h)→pre-breakfast rise'
      ],
      [
        'Nocturnal hypos',
        r.nocturnalHypo ? r.nocturnalHypo.length : r.nocturnalHypoReason === 'no-night-covered' ? 'no night covered' : '—',
        'episodes',
        '0',
        !r.nocturnalHypo ? 'neutral' : r.nocturnalHypo.length ? 'bad' : 'ok',
        '00:00–06:00 ≥15 min <70'
      ],
      ['Excursions', r.excursions ? r.excursions.length : '—', 'events', '—', 'neutral', 'Slope-detected · unannotated'],
      [
        '— Personalised —',
        '',
        '',
        '',
        'neutral',
        /* §∅ (task 32) — the age here is the engine's population prior unless the cascade says the
           user entered it (the ECGDex `ageEnteredIn` rule), and an unstated diabetes status is not
           the word 'none' any more. */
        'vs profile (age ' +
          (r.profile && r.profile._origins && (r.profile._origins.age === 'you' || r.profile._origins.age === 'detected') ? r.profile.age : '—') +
          ' · ' +
          (r.profile && r.profile.diab != null ? r.profile.diab : 'diabetes not set') +
          ')'
      ],
      [
        'Stability score',
        r.stabilityScore == null ? '—' : r.stabilityScore,
        '0–100',
        '≥65',
        r.stabilityScore == null ? 'neutral' : r.stabilityScore >= 65 ? 'ok' : r.stabilityScore >= 50 ? 'warn' : 'bad',
        'TIR + CV + hypo composite'
      ],
      /* Metabolic age row REMOVED 2026-06-21 (external-review WP-A) */
      ...(r.gmiCheck
        ? [
            [
              'GMI vs lab A1c',
              (r.gmiCheck.delta > 0 ? '+' : '') + r.gmiCheck.delta,
              '%',
              '±0.5',
              r.gmiCheck.agree ? 'ok' : 'warn',
              'GMI ' + r.gmi + ' vs your lab ' + r.gmiCheck.lab + ' — they measure differently'
            ]
          ]
        : []),
      ...(r.calib
        ? [
            [
              'Sensor bias vs lab A1c',
              biasText(r.calib.bias),
              window.GluDisp.label(),
              '±' + window.GluDisp.spread(8),
              r.calib.magnitude === 'small' ? 'ok' : 'warn',
              'sensor mean ' +
                window.GluDisp.val(r.calib.sensorMean) +
                ' vs lab-implied eAG ' +
                window.GluDisp.val(r.calib.labEAG) +
                (r.calib.applied ? ' · CALIBRATION APPLIED (' + UI.signedText(r.calib.appliedOffset) + ')' : '')
            ]
          ]
        : []),
      ...(r.postprandial
        ? [
            ['— Postprandial —', '', '', '', 'neutral', 'per meal marker · ' + r.postprandial.length + ' meals'],
            ...r.postprandial.map((m) => [
              'PPGR · ' + m.label,
              m.peakDelta == null ? '—' : '+' + window.GluDisp.val(m.peakDelta),
              window.GluDisp.label() + ' peak',
              '—',
              m.peakDelta == null || m.peakAbove ? 'neutral' : m.peakDelta < 40 ? 'ok' : m.peakDelta < 70 ? 'warn' : 'bad',
              'peak @' +
                (m.timeToPeakMin == null ? '— ' : m.timeToPeakMin) +
                'min · +2h Δ' +
                UI.signedText(m.delta2h) +
                ' · returned ' +
                (m.returnedPct == null ? '— ' : m.returnedPct) +
                '% of ' +
                (m.returnedOf == null ? m.nDays : m.returnedOf) +
                (m.basis === 'log' ? ' logged meals' : 'd, assumed daily') +
                (window.GLUDSP.mealPeakNote(m) ? ' · ' + window.GLUDSP.mealPeakNote(m) : ''),
              'Peak rise after meal' // the registry label: the row name holds text of the user
            ])
          ]
        : []),
      ...(f
        ? [
            ['— Fusion (ECGDex) —', '', '', '', 'neutral', f.alignNote],
            [
              'Autonomic risk',
              f.autoRisk == null ? '—' : f.autoRisk,
              '0–1',
              '—',
              f.autoRisk == null ? 'neutral' : f.autoRisk < 0.45 ? 'ok' : f.autoRisk < 0.6 ? 'warn' : 'bad',
              'slope' + (f.slopeRecomputed ? '(recomputed)' : '') + ' + surge'
            ],
            [
              'bσ(lnRMSSD) slope',
              f.slope == null ? '—' : f.slope,
              '/h',
              '≤0',
              f.slope == null ? 'neutral' : f.slope <= 0 ? 'ok' : 'warn',
              'Li/Kiyono headline signal' + (f.slope == null && f.slopeReason ? ' · no slope: ' + (SLOPE_WHY[f.slopeReason] || f.slopeReason) : '')
            ],
            /* No colour: the figure is a sum with weights of the app, and no study gives it a limit (board #25188). */
            ['Glycemic variability', f.glyVar, '0–1', '—', 'neutral', 'CV+MAGE+dawn composite · full CGM record'],
            ...(f.morph && f.morph.qtc != null
              ? [
                  [
                    'QTc (ECGDex)',
                    f.morph.qtc,
                    'ms',
                    (r.profile && r.profile.sex === 'F' ? '<460' : '<450') +
                      (r.profile && r.profile._origins && (r.profile._origins.sex === 'you' || r.profile._origins.sex === 'detected') ? '' : '*'),
                    f.morph.qtcProlonged ? 'warn' : 'ok',
                    f.morph.qtcMethod +
                      ' · single-lead median beat' +
                      (r.profile && r.profile._origins && (r.profile._origins.sex === 'you' || r.profile._origins.sex === 'detected') ? '' : ' · *sex not set — male bound')
                  ],
                  [
                    'Hypo⟷QTc risk',
                    { elevated: 'Elevated', 'qtc-only': 'QTc watch', 'hypo-only': 'Hypo only', clear: 'Clear', none: '—' }[f.morph.hypoQtcRisk ?? 'none'] +
                      (f.morph.hypoPartly ? ' (' + f.morph.hypoPartly + ')' : ''),
                    '—',
                    'Clear',
                    f.morph.hypoQtcRisk === 'elevated' ? 'bad' : f.morph.hypoQtcRisk === 'clear' ? 'ok' : (f.morph.hypoQtcRisk ?? 'none') === 'none' ? 'neutral' : 'warn',
                    'Nocturnal hypo + prolonged QTc = dead-in-bed pattern'
                  ]
                ]
              : []),
            ['→ nocturnal_glucose_risk', f.nocturnalGlucoseRisk == null ? '—' : f.nocturnalGlucoseRisk, '0–1', '—', 'neutral', nightRiskNote(f)],
            ['→ glucose_autonomic_correlation', '—', '−1..1', '—', 'neutral', 'One ECG night gives no correlation · the event carries the concordance word']
          ]
        : [])
    ];
    window.__summaryRows = rows; // structured source for the tidy CSV export (not a DOM scrape)
    $('tblBody').innerHTML = rows
      .map(
        ([m, v, u, nr, s, n, reg]) => `<tr>
    <td class="fmt-m" style="color:var(--text2);font-weight:600;font-family:Inter,sans-serif">${evBadge(reg || m)}${escapeHTML(m)}</td>
    <td class="${s}">${v == null ? '—' : v}</td><td style="color:var(--text3)">${u}</td><td style="color:var(--text3)">${nr}</td>
    <td class="${s}">${{ ok: '✅ Good', warn: '⚠️ Watch', bad: '❌ Concern', neutral: '—' }[s] || s}</td>
    <td style="color:var(--text3);font-family:Inter,sans-serif;font-size:10px">${n}</td></tr>`
      )
      .join('');
    $('tblWrap').classList.add('show');
    $('slTbl').style.display = 'flex';
  }

  // ════════════════════════════════════════════════════════════════════════
  //  EXPORTS
  // ════════════════════════════════════════════════════════════════════════
  function dl(content, name, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8;' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
  }

  // ── CSV toolkit (mirrored; null≠0, RFC-4180, Excel-safe) ──
  function csvCell(v) {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    v = String(v);
    if (v && '=+-@\t\r'.indexOf(v[0]) !== -1) v = '\t' + v;
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function csvDoc(rows) {
    return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function exportCleanCSV() {
    if (!RESULT) return;
    const r = RESULT,
      s = r.series;
    const fnames = { 0: 'ok', 1: 'warmup', 2: 'gap-interp', 3: 'compression', 4: 'gap-long-interp', 5: 'below-range', 6: 'above-range' };
    const rows = [['timestamp', 'glucose_mgdl', 'flag']];
    // missing reading → blank, NOT Math.round(null)=0 (that would fabricate a real-looking value)
    for (let i = 0; i < s.N; i++) {
      const g = s.gV[i];
      rows.push([new Date(s.gT[i]).toISOString(), g == null || !isFinite(g) ? '' : Math.round(g), fnames[s.gF[i]] || 'unknown']);
    }
    dl(csvDoc(rows), 'glucodex_cleaned_' + new Date(r.t0Ms).toISOString().slice(0, 10) + '.csv', 'text/csv');
    showOK('Cleaned series exported (' + s.N.toLocaleString() + ' rows · warm-up/gap/compression flagged).');
  }

  function exportJSON() {
    if (!RESULT) return;
    const r = RESULT,
      f = r.fusion;
    /* The payload itself lives in `glucodex-dsp.js glucoBuildSummaryExport`. This realm owns only
       the three values a headless caller cannot read, and it hands them in. A committed fixture
       then pins the document, which an app-realm builder could never be held to. */
    const out = GLUDSP.glucoBuildSummaryExport(r, {
      kernel: window.DexKernel || null,
      provenance: window.GangliorProvenance ? GangliorProvenance.stamp() : null
    });
    dl(JSON.stringify(out, null, 2), exportName({ node: 'GlucoDex', t0Ms: r.t0Ms, kind: 'summary', ext: 'json' }), 'application/json;charset=utf-8');
    showOK('Exported AI-readable JSON (all metrics + schema/units/thresholds/weights/formulas' + (f ? ' + fusion handshake' : '') + ').');
  }
  // Export download FILENAMES come from the shared dex-export.js exportName() — recording-anchored
  // (RESULT.t0Ms via getUTC*), viewer-TZ-independent, controlled-vocab (EXPORT-HYGIENE §2); the old
  // local-clock _exportTs() (export-click wall-clock, TZ-dependent) is DELETED (EXPORT-HYGIENE-FOLLOWUPS §1).
  // Tidy summary CSV from the structured table rows: Value is a pure number column, Unit is its
  // own column (no fusing), Status is plain text (no emoji), section dividers marked, missing→blank.
  function _summaryCSV() {
    const rows = window.__summaryRows || [];
    const STAT = { ok: 'Good', warn: 'Watch', bad: 'Concern', neutral: '' };
    const dash = (x) => (x === '—' || x === '–' || x == null ? '' : x);
    const tier = (label) => {
      try {
        const R = window.GlucoRegistry;
        if (!R || !R.idForLabel) return '';
        const id = R.idForLabel(label);
        return (id && R.REGISTRY[id] && R.REGISTRY[id].evidence) || '';
      } catch {
        return '';
      }
    };
    const out = [['Metric', 'Value', 'Unit', 'Normal Range', 'Status', 'Evidence', 'Notes']];
    rows.forEach((row) => {
      const metric = String(row[0] == null ? '' : row[0])
        .replace(/^[\s—–]+|[\s—–]+$/g, '')
        .trim();
      const isSection = (row[1] === '' || row[1] == null) && (row[2] === '' || row[2] == null);
      out.push(
        isSection
          ? [metric, '', '', '', '(section)', '', '']
          : [metric, dash(row[1]), dash(row[2]), dash(row[3]), STAT[row[4]] !== undefined ? STAT[row[4]] : dash(row[4]), tier(row[6] || row[0]), dash(row[5])]
      );
    });
    return csvDoc(out);
  }
  function exportSummaryCSV() {
    if (!RESULT) return;
    dl(_summaryCSV(), exportName({ node: 'GlucoDex', t0Ms: RESULT.t0Ms, kind: 'summary', ext: 'csv' }), 'text/csv');
    showOK('Summary CSV exported (tidy: metric · value · unit · range · status · notes).');
  }

  function resetAll() {
    VIEW_SEQ = ++SEQ;
    document.body.classList.remove('has-data');
    RESULT = null;
    ECGJSON = null;
    FUSION = null;
    ['scopeSection', 'sensorSection', 'qualitySection', 'agpSection', 'variSection', 'patternsSection', 'ppgrSection', 'dailySection', 'gangSection'].forEach((id) => {
      const e = $(id);
      if (e) e.style.display = 'none';
    });
    $('fusionResult').style.display = 'none';
    $('fusionEmpty').style.display = 'block';
    ['slKPI', 'slTbl'].forEach((id) => ($(id).style.display = 'none'));
    $('kpiGrid').classList.remove('show');
    $('kpiGrid').innerHTML = '';
    $('tblWrap').classList.remove('show');
    $('tblBody').innerHTML = '';
    $('ctxBanner').style.display = 'none';
    $('exportBar').classList.remove('show');
    $('sidebarDataCard').style.display = 'none';
    $('gluChip').classList.remove('show');
    $('mealCard').style.display = 'none';
    LASTPARSED = null;
    NUTRITION = null;
    CORR = { levelSessions: false, deDrift: false };
    {
      const ns = $('nutStatus');
      if (ns) {
        ns.textContent = 'No nutrition log';
        ns.classList.remove('ok');
      }
      $('nutLoad').classList.remove('loaded');
    }
    {
      const sec = $('nutSection');
      if (sec) sec.style.display = 'none';
    }
    {
      const sc = $('sessionCard');
      if (sc) sc.style.display = 'none';
    }
    const st = $('ecgJsonStatus');
    if (st) {
      st.textContent = 'No ECGDex JSON';
      st.classList.remove('ok');
    }
    $('ecgJsonLoad').classList.remove('loaded');
    if (window.GLUProfile) window.GLUProfile.hide();
    $('aInfo').classList.add('show');
    clearAlertsExceptInfo();
  }
  function reRenderProfile() {
    if (!RESULT) return;
    if (LASTPARSED) {
      reanalyzeMeals(true);
      return;
    }
    if (window.GLUProfile) window.GLUProfile.render(RESULT);
    renderKPI(RESULT);
    if (RESULT.fusion) renderFusion(RESULT);
    renderTable(RESULT);
  }

  // ── meal markers ───────────────────────────────────────────────────────────────
  function minOfDay(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  }
  function fmtMin(mod) {
    return String(Math.floor(mod / 60)).padStart(2, '0') + ':' + String(mod % 60).padStart(2, '0');
  }
  function renderMealList() {
    const el = $('mealList');
    if (!el) return;
    MEALS.sort((a, b) => a.minOfDay - b.minOfDay);
    el.innerHTML = MEALS.map(
      (m, i) =>
        `<div class="meal-row"><span class="mr-time">${fmtMin(m.minOfDay)}</span><span class="mr-cat ${escapeHTML(m.category)}">${escapeHTML(m.category)}</span><span class="mr-label">${escapeHTML(m.label || '(meal)')}</span><button class="mr-del" data-i="${i}" title="remove">✕</button></div>`
    ).join('');
    el.querySelectorAll('.mr-del').forEach((b) =>
      b.addEventListener('click', () => {
        MEALS.splice(+b.dataset.i, 1);
        saveMeals();
        renderMealList();
        reanalyzeMeals();
      })
    );
  }
  const NO_MEAL_TIME = 'Enter the time of the meal first. No meal was added.';
  function addMeal() {
    // an empty time is not 07:30: a meal the user did not place would move the meal figures
    const t = $('mealTime').value;
    if (!t) {
      showErr(NO_MEAL_TIME);
      $('mealTime').focus();
      return;
    }
    if ($('aErrmsg').textContent === NO_MEAL_TIME) $('aErr').classList.remove('show');
    const cat = $('mealCat').value,
      lbl = $('mealLabel').value.trim();
    MEALS.push({ minOfDay: minOfDay(t), category: cat, label: lbl || { light: 'Snack', medium: 'Meal', heavy: 'Large meal' }[cat] });
    $('mealLabel').value = '';
    saveMeals();
    renderMealList();
    reanalyzeMeals();
  }
  function seedMeals() {
    MEALS = [
      { minOfDay: 7 * 60 + 30, category: 'medium', label: 'Breakfast' },
      { minOfDay: 12 * 60 + 45, category: 'medium', label: 'Lunch' },
      { minOfDay: 19 * 60 + 15, category: 'heavy', label: 'Dinner' }
    ];
    saveMeals();
    renderMealList();
    reanalyzeMeals();
  }
  function reanalyzeMeals(silent) {
    if (!LASTPARSED) return;
    let r;
    try {
      r = analyzeWithProfile(LASTPARSED, null);
    } catch {
      return;
    }
    RESULT = r;
    if (ECGJSON) {
      try {
        FUSION = computeFusion(r, ECGJSON);
        r.fusion = FUSION;
      } catch {}
    }
    r.events = r.events.concat(FUSION && FUSION.events ? FUSION.events : []);
    if (window.GLUProfile) window.GLUProfile.render(r);
    renderKPI(r);
    renderPatterns(r);
    renderVariability(r);
    renderPPGR(r);
    renderNutrition(r);
    renderSessions(r);
    if (r.fusion) renderFusion(r);
    renderGanglior(r);
    renderTable(r);
    if (SCOPE) SCOPE.setData(r);
    if (silent === true) {
      if (r.calib && r.calib.applied)
        showOK('Calibrated to lab A1c — trace shifted ' + (r.calib.appliedOffset > 0 ? '+' : '') + r.calib.appliedOffset + ' mg/dL to match your lab-implied average glucose.');
      return;
    }
    const nAnn = (r.excursions || []).filter((e) => e.annotated).length;
    showOK('Re-analyzed with ' + MEALS.length + ' meal marker' + (MEALS.length === 1 ? '' : 's') + ' — ' + nAnn + ' excursion' + (nAnn === 1 ? '' : 's') + ' now annotated.');
  }

  // alerts / progress
  function progress(pct, msg) {
    $('prog').classList.add('show');
    $('progBar').style.width = pct + '%';
    $('proc').textContent = msg || '';
  }
  function clearAlerts() {
    ['aInfo', 'aOK', 'aErr'].forEach((id) => $(id).classList.remove('show'));
  }
  function clearAlertsExceptInfo() {
    ['aOK', 'aErr'].forEach((id) => $(id).classList.remove('show'));
  }
  function showOK(m) {
    $('aOKmsg').textContent = m;
    $('aOK').classList.add('show');
    setTimeout(() => $('aOK').classList.remove('show'), 6500);
  }
  function showErr(m) {
    $('aErrmsg').textContent = m;
    $('aErr').classList.add('show');
  }

  // ════════════════════════════════════════════════════════════════════════
  //  WIRE UP
  // ════════════════════════════════════════════════════════════════════════
  function init() {
    if (window.GLUProfile) window.GLUProfile.init(reRenderProfile);
    // ── glucose display-unit toggle (DEEP-AUDIT-FIXES §3) — DISPLAY-ONLY: compute + export stay
    //    mg/dL; this only reformats surfaced numbers/thresholds via window.GluDisp. mg/dL default. ──
    (function () {
      const actions = document.querySelector('.topbar-actions');
      if (!actions || !window.GluDisp || document.getElementById('gluUnitToggle')) return;
      if (!document.getElementById('gluUnitToggleCss')) {
        const st = document.createElement('style');
        st.id = 'gluUnitToggleCss';
        st.textContent =
          '.unit-toggle{display:inline-flex;border:1px solid var(--border2,rgba(255,255,255,.14));border-radius:8px;overflow:hidden}' +
          '.unit-btn{font:600 11px/1 "IBM Plex Mono",ui-monospace,monospace;letter-spacing:.02em;padding:6px 9px;background:transparent;color:var(--text3,#6F8096);border:0;cursor:pointer;transition:.14s}' +
          '.unit-btn+.unit-btn{border-left:1px solid var(--border2,rgba(255,255,255,.14))}' +
          '.unit-btn:hover{color:var(--text,#fff)}' +
          '.unit-btn.on{background:var(--teal,#3DE0D0);color:#08131a}';
        document.head.appendChild(st);
      }
      const wrap = document.createElement('div');
      wrap.className = 'unit-toggle';
      wrap.id = 'gluUnitToggle';
      wrap.setAttribute('role', 'group');
      wrap.setAttribute('aria-label', 'Glucose display unit');
      wrap.title = 'Display unit — glucose is stored & computed in mg/dL either way';
      [
        ['mgdl', 'mg/dL'],
        ['mmol', 'mmol/L']
      ].forEach(([u, txt]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = txt;
        b.dataset.u = u;
        b.className = 'unit-btn' + (window.GluDisp.unit === u ? ' on' : '');
        wrap.appendChild(b);
      });
      wrap.addEventListener('click', (e) => {
        const b = e.target.closest('.unit-btn');
        if (!b) return;
        window.GluDisp.set(b.dataset.u);
        wrap.querySelectorAll('.unit-btn').forEach((x) => x.classList.toggle('on', x.dataset.u === window.GluDisp.unit));
        if (RESULT) renderAll(RESULT);
      });
      actions.insertBefore(wrap, actions.firstChild);
    })();
    const tb = $('themeBtn');
    tb.addEventListener('click', () => {
      document.body.classList.toggle('light');
      tb.textContent = document.body.classList.contains('light') ? '🌙 Dark' : '☀️ Light';
      if (SCOPE && RESULT) {
        SCOPE.light = document.body.classList.contains('light');
        SCOPE.draw();
        SCOPE.drawMini();
      }
    });

    const zone = $('gluZone'),
      input = $('gluInput');
    // skip clicks on interactive children (the Choose-File button is now data-act="clickEl";
    // the zone must not also fire input.click() — CSP-strict handler migration).
    zone.addEventListener('click', (e) => {
      if (e.target.closest('button,a,label,select,input')) return;
      input.click();
    });
    input.addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) loadCSV(f);
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('drag');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('drag');
      const f = e.dataTransfer.files[0];
      if (f) loadCSV(f);
    });
    $('genBtn').addEventListener('click', genSynthetic);
    $('replaceBtn').addEventListener('click', () => input.click());
    $('ecgJsonInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) loadECGJSON(f);
    });
    $('nutInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) loadNutrition(f);
    });
    $('mealAdd').addEventListener('click', addMeal);
    $('mealSeed').addEventListener('click', seedMeals);
    $('mealLabel').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addMeal();
    });
    renderMealList();

    $('zoomIn').addEventListener('click', () => SCOPE && SCOPE.zoom(0.7));
    $('zoomOut').addEventListener('click', () => SCOPE && SCOPE.zoom(1.4));
    $('zoomFit').addEventListener('click', () => SCOPE && SCOPE.fitAll());
    $('spanSel').addEventListener('change', (e) => {
      if (SCOPE) SCOPE.setSpanMin(parseFloat(e.target.value));
    });

    $('btnCSV').addEventListener('click', exportCleanCSV);
    $('btnJSON').addEventListener('click', exportJSON);
    if ($('btnSumCSV')) $('btnSumCSV').addEventListener('click', exportSummaryCSV);
    $('btnClear').addEventListener('click', resetAll);

    const navItems = [...document.querySelectorAll('.sb-nav .sb-item')];
    function setActive(id) {
      navItems.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + id));
    }
    navItems.forEach((a) => a.addEventListener('click', () => setActive(a.getAttribute('href').slice(1))));
    const spy = new IntersectionObserver(
      (es) => {
        const vis = es.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: '-18% 0px -72% 0px', threshold: [0, 0.25, 0.5, 1] }
    );
    [
      'sec-input',
      'heroTop',
      'scopeSection',
      'sec-profile',
      'sensorSection',
      'slKPI',
      'qualitySection',
      'agpSection',
      'variSection',
      'patternsSection',
      'dailySection',
      'fusionCard',
      'gangSection',
      'slTbl'
    ].forEach((id) => {
      const e = $(id);
      if (e) spy.observe(e);
    });
    if (navItems[0]) navItems[0].classList.add('active');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

/* ── PDF/print: render a clean, light, chrome-free page. Leverages the shipped
   light theme (a user-facing feature) + a print-only stylesheet. JS-injected so
   the .src.html skeleton — and thus buildHash + provenance fixtures — stays put.
   Mirrored verbatim across nodes (like the Clock Contract). ── */
(function () {
  if (window.__dexPrintWired) return;
  window.__dexPrintWired = true;
  var st = document.createElement('style');
  st.textContent =
    '@media print{' +
    '@page{margin:12mm}' +
    'html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact;background:#fff!important;color:#0a0e12!important}' +
    '.sidebar,#exportBar,#exportBar.show,#backToTop,#themeToggle,#themeToggleBtn,.theme-toggle,#themeBtn,.mob-bar,#mobBar,.mobile-nav,.mobile-sticky-header,.mode-bar{display:none!important}' +
    '.app-shell{grid-template-columns:1fr!important}' +
    '.main-wrap,.content,.main,main,.app-main,.main-content{margin-left:0!important;max-width:100%!important}' +
    '.kpi,.metric,.chart-wrap,.chart-card,canvas,svg,figure,tr,td,th{break-inside:avoid}' +
    'table{break-inside:auto}thead{display:table-header-group}tfoot{display:table-footer-group}' +
    '}';
  (document.head || document.documentElement).appendChild(st);
  var _added = false;
  function pre() {
    _added = !document.body.classList.contains('light');
    if (_added) document.body.classList.add('light');
  }
  function post() {
    if (_added) {
      document.body.classList.remove('light');
      _added = false;
    }
  }
  window.addEventListener('beforeprint', pre);
  window.addEventListener('afterprint', post);
  if (window.matchMedia) {
    try {
      window.matchMedia('print').addEventListener('change', function (e) {
        e.matches ? pre() : post();
      });
    } catch (_) {}
  }
  // Event-delegation actions (CSP strict script-src — dex-actions.js). print/clickEl are DexActions
  // builtins; the profile toggle/input are GlucoDex globals (glucodex-profile.js).
  if (window.DexActions)
    DexActions.registerAll({
      gluProfileToggle: function () {
        return gluProfileToggle();
      },
      gluProfileInput: function () {
        return gluProfileInput();
      }
    });
})();
